import { invoke } from '@tauri-apps/api/core';
import type { PlatformId } from '../types/platform';

export interface DataTransferSelection {
  includeAccounts: boolean;
  includeConfig: boolean;
}

export type DataTransferConfigStage =
  | 'prepare' | 'userSettings' | 'autoLaunch' | 'modelGroups' | 'accountGroups'
  | 'codexGroups' | 'modelProviders' | 'instances' | 'antigravityEnabled'
  | 'antigravityTasks' | 'antigravityScheduler' | 'antigravityVersion'
  | 'codexRuntime' | 'codexTasks' | 'refreshInterval';

export interface DataTransferCheckpoint extends DataTransferSelection {
  version: 1;
  revision: number;
  digest: string;
  completed: Record<string, number>;
  pending: string | null;
  finished: boolean;
}

export type TransferWriteReadback = number | 'retry' | 'review';
export type TransferReviewDecision = 'applied' | 'notApplied';

export type TransferReviewLocation =
  | { kind: 'account'; platform: PlatformId; position: number }
  | { kind: 'zedSelection' }
  | { kind: 'config'; step: Exclude<DataTransferConfigStage, 'prepare'>; platform?: PlatformId };

export type TransferReviewHandler = (
  id: string, location: TransferReviewLocation, confirmedReceipt: number, revision: number,
) => void;

export function getDataTransferCheckpoint(): Promise<DataTransferCheckpoint | null> {
  return invoke('data_transfer_get_import_checkpoint');
}

export async function shouldDeferWakeupStartupSync(): Promise<boolean> {
  const checkpoint = await getDataTransferCheckpoint();
  const firstWakeupWrite = 'config:antigravityEnabled';
  return !!checkpoint && !checkpoint.finished &&
    (checkpoint.pending === firstWakeupWrite || checkpoint.completed[firstWakeupWrite] !== undefined);
}

function setCheckpoint(expected: DataTransferCheckpoint | null, checkpoint: DataTransferCheckpoint | null) {
  return invoke<void>('data_transfer_set_import_checkpoint', { expected, checkpoint });
}

export async function clearDataTransferCheckpoint(checkpoint: DataTransferCheckpoint) {
  if (!checkpoint.finished && (checkpoint.pending || Object.keys(checkpoint.completed).length > 0)) {
    throw new Error('transfer_checkpoint_pending');
  }
  await setCheckpoint(checkpoint, null);
}

async function importDigest(content: string): Promise<string> {
  if (!globalThis.crypto?.subtle) return invoke('data_transfer_import_digest', { content });
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function matchesTransferValue(expected: unknown, actual: unknown, allowExtraKeys = false): boolean {
  if (Object.is(expected, actual)) return true;
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length &&
      expected.every((item, index) => matchesTransferValue(item, actual[index], allowExtraKeys));
  }
  if (!expected || typeof expected !== 'object' || !actual || typeof actual !== 'object' || Array.isArray(actual)) {
    return false;
  }
  const stored = actual as Record<string, unknown>;
  const fields = Object.entries(expected);
  return (allowExtraKeys || fields.length === Object.keys(stored).length) &&
    fields.every(([key, value]) => Object.prototype.hasOwnProperty.call(stored, key) &&
      matchesTransferValue(value, stored[key], allowExtraKeys));
}

export async function openDataTransferCheckpoint(content: string, selection: DataTransferSelection) {
  const [stored, digest] = await Promise.all([getDataTransferCheckpoint(), importDigest(content)]);
  const includeAccounts = selection.includeAccounts === true;
  const includeConfig = selection.includeConfig === true;
  const sameSource = stored?.digest === digest && stored.includeAccounts === includeAccounts &&
    stored.includeConfig === includeConfig;
  if (stored && !stored.finished && !sameSource) throw new Error('transfer_source_mismatch');

  // Refresh the durable version on every run. A journal update may itself have lost its reply.
  let current: DataTransferCheckpoint;
  if (stored && sameSource) {
    current = stored;
  } else {
    current = {
      version: 1, revision: (stored?.revision ?? 0) + 1, digest, includeAccounts, includeConfig,
      completed: {}, pending: null, finished: false,
    };
    await setCheckpoint(stored, current);
  }
  const change = async (checkpoint: Omit<DataTransferCheckpoint, 'revision'>) => {
    const replacement = { ...checkpoint, revision: current.revision + 1 };
    await setCheckpoint(current, replacement);
    current = replacement;
  };
  const complete = (id: string, receipt: number) => change({
    ...current,
    completed: { ...current.completed, [id]: receipt },
    pending: null,
  });
  return {
    async write(
      id: string,
      apply: () => Promise<number> | number,
      readback: () => Promise<TransferWriteReadback> | TransferWriteReadback,
      onReview: (revision: number) => void,
    ): Promise<number> {
      const recorded = current.completed[id];
      if (recorded !== undefined) return recorded;
      if (current.finished || (current.pending && current.pending !== id)) {
        throw new Error('transfer_checkpoint_incompatible');
      }
      if (current.pending) {
        let outcome: TransferWriteReadback;
        try {
          outcome = await readback();
        } catch {
          outcome = 'review';
        }
        if (outcome === 'review') {
          onReview(current.revision);
          throw new Error('transfer_review_required');
        }
        if (outcome !== 'retry') {
          await complete(id, outcome);
          return outcome;
        }
      } else {
        await change({ ...current, pending: id });
      }
      const receipt = await apply();
      await complete(id, receipt);
      return receipt;
    },
    async review(id: string, decision: TransferReviewDecision, receipt: number, revision: number) {
      if (current.pending !== id || current.revision !== revision) throw new Error('transfer_checkpoint_changed');
      if (decision === 'applied') await complete(id, receipt);
      else await change({ ...current, pending: null });
    },
    async finish() {
      if (current.pending) throw new Error('transfer_checkpoint_pending');
      if (!current.finished) await change({ ...current, finished: true });
    },
  };
}

export type TransferCheckpointWriter = Awaited<ReturnType<typeof openDataTransferCheckpoint>>;
