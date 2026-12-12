import { invoke } from '@tauri-apps/api/core';
import { ALL_PLATFORM_IDS, PlatformId } from '../types/platform';
import { matchesTransferValue, TransferCheckpointWriter, TransferReviewHandler, TransferWriteReadback } from './dataTransferCheckpoint';
import * as accountService from './accountService';
import * as codexService from './codexService';
import * as githubCopilotService from './githubCopilotService';
import * as windsurfService from './windsurfService';
import * as kiroService from './kiroService';
import * as cursorService from './cursorService';
import * as geminiService from './geminiService';
import * as codebuddyService from './codebuddyService';
import * as codebuddyCnService from './codebuddyCnService';
import * as qoderService from './qoderService';
import * as traeService from './traeService';
import * as workbuddyService from './workbuddyService';
import * as zedService from './zedService';

type AccountWithId = { id: string };

interface TransferAdapter {
  listAccounts: () => Promise<AccountWithId[]>;
  exportAccounts: (accountIds: string[]) => Promise<string>;
  importFromJson: (jsonContent: string) => Promise<unknown[]>;
}

const PLATFORM_ADAPTERS: Record<PlatformId, TransferAdapter> = {
  antigravity: {
    listAccounts: accountService.listAccounts,
    exportAccounts: accountService.exportAccounts,
    importFromJson: accountService.importFromJson,
  },
  codex: {
    listAccounts: codexService.listCodexAccounts,
    exportAccounts: codexService.exportCodexAccounts,
    importFromJson: codexService.importCodexFromJson,
  },
  zed: {
    listAccounts: zedService.listZedAccounts,
    exportAccounts: zedService.exportZedAccounts,
    importFromJson: zedService.importZedFromJson,
  },
  'github-copilot': {
    listAccounts: githubCopilotService.listGitHubCopilotAccounts,
    exportAccounts: githubCopilotService.exportGitHubCopilotAccounts,
    importFromJson: githubCopilotService.importGitHubCopilotFromJson,
  },
  windsurf: {
    listAccounts: windsurfService.listWindsurfAccounts,
    exportAccounts: windsurfService.exportWindsurfAccounts,
    importFromJson: windsurfService.importWindsurfFromJson,
  },
  kiro: {
    listAccounts: kiroService.listKiroAccounts,
    exportAccounts: kiroService.exportKiroAccounts,
    importFromJson: kiroService.importKiroFromJson,
  },
  cursor: {
    listAccounts: cursorService.listCursorAccounts,
    exportAccounts: cursorService.exportCursorAccounts,
    importFromJson: cursorService.importCursorFromJson,
  },
  gemini: {
    listAccounts: geminiService.listGeminiAccounts,
    exportAccounts: geminiService.exportGeminiAccounts,
    importFromJson: geminiService.importGeminiFromJson,
  },
  codebuddy: {
    listAccounts: codebuddyService.listCodebuddyAccounts,
    exportAccounts: codebuddyService.exportCodebuddyAccounts,
    importFromJson: codebuddyService.importCodebuddyFromJson,
  },
  codebuddy_cn: {
    listAccounts: codebuddyCnService.listCodebuddyCnAccounts,
    exportAccounts: codebuddyCnService.exportCodebuddyCnAccounts,
    importFromJson: codebuddyCnService.importCodebuddyCnFromJson,
  },
  qoder: {
    listAccounts: qoderService.listQoderAccounts,
    exportAccounts: qoderService.exportQoderAccounts,
    importFromJson: qoderService.importQoderFromJson,
  },
  trae: {
    listAccounts: traeService.listTraeAccounts,
    exportAccounts: traeService.exportTraeAccounts,
    importFromJson: traeService.importTraeFromJson,
  },
  workbuddy: {
    listAccounts: workbuddyService.listWorkbuddyAccounts,
    exportAccounts: workbuddyService.exportWorkbuddyAccounts,
    importFromJson: workbuddyService.importWorkbuddyFromJson,
  },
};

export const ACCOUNT_TRANSFER_SCHEMA = 'cockpit-tools.account-transfer';
export const ACCOUNT_TRANSFER_VERSION = 1;

export interface AccountTransferPlatformPayload {
  account_count: number;
  exported_data: unknown;
}

export interface AccountTransferBundle {
  schema: typeof ACCOUNT_TRANSFER_SCHEMA;
  version: typeof ACCOUNT_TRANSFER_VERSION;
  exported_at: string;
  summary: {
    platform_count: number;
    account_count: number;
  };
  platforms: Record<PlatformId, AccountTransferPlatformPayload>;
}

export interface AccountTransferPlatformImportDetail {
  platform: PlatformId;
  imported_count: number;
  skipped: boolean;
  error?: string;
}

export interface AccountTransferImportResult {
  imported_count: number;
  platform_success_count: number;
  platform_failed_count: number;
  platform_skipped_count: number;
  details: AccountTransferPlatformImportDetail[];
}

export type AccountTransferImportPlatformStatus =
  | 'pending'
  | 'running'
  | 'success'
  | 'failed'
  | 'skipped';

export interface AccountTransferImportProgressDetail {
  platform: PlatformId;
  status: AccountTransferImportPlatformStatus;
  expected_count: number;
  imported_count: number;
  error?: string;
}

export interface AccountTransferImportProgress {
  total_platforms: number;
  completed_platforms: number;
  total_accounts: number;
  processed_accounts: number;
  imported_accounts: number;
  current_platform: PlatformId | null;
  details: AccountTransferImportProgressDetail[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJsonOrThrow(json: string, errorCode: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    throw new Error(errorCode);
  }
}

function normalizeAccountIds(accounts: AccountWithId[]): string[] {
  return accounts
    .map((account) => account.id)
    .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
}

function resolvePlatformPayload(rawSection: unknown): AccountTransferPlatformPayload | null {
  if (rawSection === undefined) return null;
  if (rawSection === null) {
    return {
      account_count: 0,
      exported_data: [],
    };
  }

  if (isRecord(rawSection)) {
    const isWrappedPayload = 'account_count' in rawSection || 'exported_data' in rawSection;
    if (isWrappedPayload) {
      const wrapped = rawSection as {
        account_count?: unknown;
        exported_data?: unknown;
        data?: unknown;
        accounts?: unknown;
      };
      const exportedData =
        wrapped.exported_data ?? wrapped.data ?? wrapped.accounts ?? [];
      const accountCount =
        typeof wrapped.account_count === 'number' && Number.isFinite(wrapped.account_count)
          ? Math.max(0, Math.floor(wrapped.account_count))
          : Array.isArray(exportedData)
            ? exportedData.length
            : 0;
      return {
        account_count: accountCount,
        exported_data: exportedData,
      };
    }
  }

  return {
    account_count: Array.isArray(rawSection) ? rawSection.length : 0,
    exported_data: rawSection,
  };
}

async function exportPlatformPayload(platform: PlatformId): Promise<AccountTransferPlatformPayload> {
  const adapter = PLATFORM_ADAPTERS[platform];
  const accounts = await adapter.listAccounts();
  const accountIds = normalizeAccountIds(accounts);

  if (accountIds.length === 0) {
    return {
      account_count: 0,
      exported_data: [],
    };
  }

  const exportedJson = await adapter.exportAccounts(accountIds);
  const exportedData = parseJsonOrThrow(exportedJson, `invalid_export_json:${platform}`);
  const accountCount = Array.isArray(exportedData) ? exportedData.length : accountIds.length;

  return {
    account_count: accountCount,
    exported_data: exportedData,
  };
}

export async function buildAccountTransferBundle(): Promise<AccountTransferBundle> {
  const entries = await Promise.all(
    ALL_PLATFORM_IDS.map(async (platform) => {
      const payload = await exportPlatformPayload(platform);
      return [platform, payload] as const;
    }),
  );

  const platforms = entries.reduce<Record<PlatformId, AccountTransferPlatformPayload>>(
    (acc, [platform, payload]) => {
      acc[platform] = payload;
      return acc;
    },
    {} as Record<PlatformId, AccountTransferPlatformPayload>,
  );

  const accountCount = entries.reduce((sum, [, payload]) => sum + payload.account_count, 0);

  return {
    schema: ACCOUNT_TRANSFER_SCHEMA,
    version: ACCOUNT_TRANSFER_VERSION,
    exported_at: new Date().toISOString(),
    summary: {
      platform_count: ALL_PLATFORM_IDS.length,
      account_count: accountCount,
    },
    platforms,
  };
}

export async function exportAllAccountsTransferJson(): Promise<string> {
  const bundle = await buildAccountTransferBundle();
  return JSON.stringify(bundle, null, 2);
}

function parseAccountTransferBundle(parsed: unknown): Record<string, unknown> {
  if (!isRecord(parsed)) {
    throw new Error('invalid_bundle_root');
  }

  if (parsed.schema !== ACCOUNT_TRANSFER_SCHEMA) {
    throw new Error('invalid_bundle_schema');
  }

  if (parsed.version !== ACCOUNT_TRANSFER_VERSION) {
    throw new Error('invalid_bundle_version');
  }

  if (!isRecord(parsed.platforms)) {
    throw new Error('invalid_bundle_platforms');
  }

  return parsed.platforms;
}

function isSimpleAccountCollection(payload: Record<string, unknown>): boolean {
  return Object.keys(payload).every((key) => ['accounts', 'items', 'version', 'schema', 'exported_at'].includes(key));
}

function accountImportBatches(platform: PlatformId, payload: unknown): {
  batches: unknown[];
  zedSelection?: string;
} {
  if (payload == null) return { batches: [] };
  if (Array.isArray(payload)) return { batches: payload.map((item) => [item]) };
  if (!isRecord(payload)) return { batches: [payload] };

  if (platform === 'zed' && typeof payload.version === 'string' && Array.isArray(payload.accounts)) {
    return {
      batches: payload.accounts.map((item) => [item]),
      zedSelection: payload.accounts.length > 0 && typeof payload.current_account_id === 'string'
        ? payload.current_account_id
        : undefined,
    };
  }

  // These collection wrappers can contain multiple independent account writes.
  // Preserve objects with their own account fields as an opaque legacy payload.
  const collection = Array.isArray(payload.accounts) ? payload.accounts : payload.items;
  if (Array.isArray(collection) && collection.length > 0 && isSimpleAccountCollection(payload)) {
    const listKey = Array.isArray(payload.accounts) ? 'accounts' : 'items';
    return { batches: collection.map((item) => ({ ...payload, [listKey]: [item] })) };
  }

  return { batches: [payload] };
}

function accountRecords(payload: unknown): Record<string, unknown>[] {
  const records = Array.isArray(payload) ? payload : isRecord(payload)
    ? (payload.accounts ?? payload.items ?? [payload]) : [];
  return Array.isArray(records) ? records.filter(isRecord) : [];
}

function accountCanBeCompared(account: Record<string, unknown>): boolean {
  return ['access_token', 'refresh_token', 'openai_api_key', 'OPENAI_API_KEY', 'copilot_token',
    'windsurf_api_key', 'token', 'tokens', 'auth_user_info_raw'].some((key) => {
    const value = account[key];
    return typeof value === 'string' ? value.trim().length > 0 : isRecord(value) && Object.keys(value).length > 0;
  });
}

async function readBackAccount(platform: PlatformId, batch: unknown): Promise<TransferWriteReadback> {
  if (isRecord(batch) && (Array.isArray(batch.accounts) || Array.isArray(batch.items)) && !isSimpleAccountCollection(batch)) {
    return 'review';
  }
  const expectedRecords = accountRecords(batch);
  if (expectedRecords.length !== 1) return 'review';
  const [expected] = expectedRecords;
  if (!accountCanBeCompared(expected)) return 'review';
  const adapter = PLATFORM_ADAPTERS[platform];
  const accounts = await adapter.listAccounts();
  const id = typeof expected.id === 'string' && expected.id.trim() ? expected.id : null;
  const email = expected.email;
  const simpleAntigravity = platform === 'antigravity' && typeof email === 'string' &&
    typeof expected.refresh_token === 'string' && Object.keys(expected).every((key) => key === 'email' || key === 'refresh_token');
  const candidates = accounts.filter((account) => id ? account.id === id :
    simpleAntigravity && 'email' in account && account.email === email);
  if (candidates.length !== 1 || !candidates[0].id?.trim()) return 'review';
  const returned = accountRecords(JSON.parse(await adapter.exportAccounts([candidates[0].id])));
  const comparable = Object.fromEntries(Object.entries(expected).filter(([key]) =>
    !['created_at', 'last_used', 'updated_at'].includes(key)));
  if (returned.length !== 1 || !matchesTransferValue(comparable, returned[0], true)) return 'review';
  return 1;
}

export function createAccountTransferImport(input: unknown, legacyPlatform?: PlatformId) {
  const rawPlatforms = legacyPlatform ? null : parseAccountTransferBundle(input);
  const platforms = legacyPlatform ? [legacyPlatform] : ALL_PLATFORM_IDS;
  const entries = platforms.map((platform) => {
    const data = rawPlatforms ? resolvePlatformPayload(rawPlatforms[platform])?.exported_data : input;
    const { batches, zedSelection } = accountImportBatches(platform, data);
    const detail: AccountTransferImportProgressDetail = {
      platform,
      status: batches.length ? 'pending' : 'skipped',
      expected_count: batches.length,
      imported_count: 0,
    };
    return { detail, batches, zedSelection, nextBatch: 0 };
  });

  return async function runAccounts(
    onProgress: (progress: AccountTransferImportProgress) => void,
    checkpoint: TransferCheckpointWriter,
    onReview: TransferReviewHandler,
  ): Promise<AccountTransferImportResult> {
    const emitProgress = (currentPlatform: PlatformId | null) => {
      const details = entries.map(({ detail }) => ({ ...detail }));
      onProgress({
        total_platforms: details.length,
        completed_platforms: details.filter((item) => item.status === 'success' || item.status === 'skipped').length,
        total_accounts: details.reduce((sum, item) => sum + item.expected_count, 0),
        processed_accounts: entries.reduce((sum, entry) => sum + entry.nextBatch, 0),
        imported_accounts: details.reduce((sum, item) => sum + item.imported_count, 0),
        current_platform: currentPlatform,
        details,
      });
    };

    emitProgress(null);
    for (const entry of entries) {
      const { detail, batches, zedSelection } = entry;
      if (detail.status === 'success' || detail.status === 'skipped') continue;
      detail.status = 'running';
      delete detail.error;
      emitProgress(detail.platform);

      try {
        while (entry.nextBatch < batches.length) {
          const position = entry.nextBatch + 1;
          const id = `account:${detail.platform}:${position}`;
          const batch = batches[entry.nextBatch];
          detail.imported_count += await checkpoint.write(
            id,
            async () => {
              const imported = await PLATFORM_ADAPTERS[detail.platform].importFromJson(JSON.stringify(batch));
              if (!Array.isArray(imported) || imported.length === 0) throw new Error('no_accounts_imported');
              return imported.length;
            },
            () => readBackAccount(detail.platform, batch),
            (revision) => onReview(id, { kind: 'account', platform: detail.platform, position }, 1, revision),
          );
          entry.nextBatch += 1;
          emitProgress(detail.platform);
        }
        if (zedSelection !== undefined) {
          const id = 'account:zed:selection';
          await checkpoint.write(id, async () => {
            await invoke('data_transfer_restore_zed_selection', { accountId: zedSelection });
            return 0;
          }, async () => (await invoke('data_transfer_get_zed_selection')) === zedSelection ? 0 : 'retry',
          (revision) => onReview(id, { kind: 'zedSelection' }, 0, revision));
        }
        detail.status = 'success';
        batches.length = 0;
        emitProgress(null);
      } catch (error) {
        detail.status = 'failed';
        detail.error = String(error).replace(/^Error:\s*/, '') || 'account_import_failed';
        emitProgress(null);
        break;
      }
    }

    return {
      imported_count: entries.reduce((sum, { detail }) => sum + detail.imported_count, 0),
      platform_success_count: entries.filter(({ detail }) => detail.status === 'success').length,
      platform_failed_count: entries.filter(({ detail }) => detail.status === 'failed').length,
      platform_skipped_count: entries.filter(({ detail }) => detail.status === 'skipped').length,
      details: entries.map(({ detail }) => ({
        platform: detail.platform,
        imported_count: detail.imported_count,
        skipped: detail.status === 'skipped',
        error: detail.error,
      })),
    };
  };
}
