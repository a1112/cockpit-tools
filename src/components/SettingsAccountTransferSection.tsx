import {
  ChangeEvent,
  Dispatch,
  ReactNode,
  SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Archive, Download, FolderOpen, RefreshCw, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { createPortal } from 'react-dom';
import { save } from '@tauri-apps/plugin-dialog';
import { ExportJsonModal } from './ExportJsonModal';
import { useExportJsonModal } from '../hooks/useExportJsonModal';
import {
  AccountTransferImportProgress,
  AccountTransferImportProgressDetail,
} from '../services/accountTransferService';
import {
  DataTransferConfigStage,
  DataTransferImportResult,
  DataTransferImportSession,
  DataTransferSelection,
  createDataTransferImport,
  exportDataTransferJson,
  getDataTransferFileNameBase,
} from '../services/dataTransferService';
import {
  clearDataTransferCheckpoint,
  DataTransferCheckpoint,
  getDataTransferCheckpoint,
  TransferReviewDecision,
} from '../services/dataTransferCheckpoint';
import {
  AUTO_BACKUP_STATE_CHANGED_EVENT,
  AutoBackupFileEntry,
  AutoBackupMode,
  AutoBackupSettings,
  autoBackupModeToSelection,
  cleanupAutoBackupFiles,
  copyAutoBackupFile,
  createManagedBackup,
  deleteAutoBackupFile,
  extractAutoBackupPlatformJson,
  getAutoBackupSettings,
  getSelectionFromAutoBackupSettings,
  listAutoBackupFiles,
  normalizeAutoBackupPlatforms,
  openAutoBackupDir,
  readAutoBackupFile,
  saveAutoBackupSettings,
  selectionToAutoBackupMode,
} from '../services/scheduledBackupService';
import { ALL_PLATFORM_IDS, PlatformId } from '../types/platform';
import { getPlatformLabel } from '../utils/platformMeta';

type TransferFeedbackTone = 'loading' | 'success' | 'error';

interface TransferFeedback {
  tone: TransferFeedbackTone;
  text: string;
}

interface TransferImportJob {
  source: 'manual' | 'backup';
  fileName?: string;
  session: DataTransferImportSession;
}

// Keep an interrupted import available when either modal or the settings page is closed.
let retainedImportJob: TransferImportJob | null = null;
const subscribeWithoutImport = () => () => {};
const noImportSnapshot = () => null;

const CONFIG_STAGE_LABELS: Record<DataTransferConfigStage, [string, string]> = {
  prepare: ['Resolve account references', '匹配账号引用'],
  userSettings: ['General settings', '通用设置'],
  autoLaunch: ['Launch at login', '开机启动'],
  modelGroups: ['Model groups', '模型分组'],
  accountGroups: ['Antigravity account groups', 'Antigravity 账号分组'],
  codexGroups: ['Codex account groups', 'Codex 账号分组'],
  modelProviders: ['Codex model providers', 'Codex 模型供应商配置'],
  instances: ['Instances', '多开实例'],
  antigravityEnabled: ['Antigravity wake-up preference', 'Antigravity 唤醒开关'],
  antigravityTasks: ['Antigravity wake-up tasks', 'Antigravity 唤醒任务'],
  antigravityScheduler: ['Antigravity scheduler', 'Antigravity 唤醒调度'],
  antigravityVersion: ['Antigravity version setting', 'Antigravity 版本设置'],
  codexRuntime: ['Codex wake-up runtime', 'Codex 唤醒运行环境'],
  codexTasks: ['Codex wake-up tasks', 'Codex 唤醒任务'],
  refreshInterval: ['Account refresh intervals', '账号刷新间隔'],
};

const DEFAULT_TRANSFER_SELECTION: DataTransferSelection = {
  includeAccounts: true,
  includeConfig: true,
};

const BACKUP_FILE_NAME_REGEX =
  /^cockpit_(auto|manual)_backup_(full|accounts|config)_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.(json|zip)$/i;

function normalizeError(error: unknown): string {
  return String(error).replace(/^Error:\s*/, '');
}

function normalizeImportErrorMessage(
  rawError: string,
  fallbackMessage: string,
  t: (key: string, options?: Record<string, unknown>) => string,
  isChinese: boolean,
): string {
  if (rawError === 'transfer_source_mismatch') {
    return t('settings.transfer.receipt.sourceMismatch', { defaultValue: isChinese
      ? '内容摘要与待恢复的导入不一致。请重新选择原文件、粘贴原文或恢复原备份。'
      : 'This content does not match the pending import. Choose the original file, paste the original JSON, or restore the original backup.' });
  }
  if (rawError === 'transfer_review_required') {
    return t('settings.transfer.receipt.reviewRequired', { defaultValue: isChinese
      ? '需要人工核对待确认步骤' : 'Manual verification required' });
  }
  if (rawError.startsWith('transfer_checkpoint_')) {
    return t('settings.transfer.receipt.checkpointError', { defaultValue: isChinese
      ? '无法安全更新导入进度，请重新读取回执后继续。' : 'Import progress could not be updated safely. Reload the receipt before continuing.' });
  }
  if (rawError === 'transfer_selection_required') {
    return t('settings.transfer.errors.selectionRequired');
  }
  if (rawError === 'accounts_section_required') {
    return t('settings.transfer.errors.accountsOnlyFile');
  }
  if (rawError === 'selected_sections_missing') {
    return t('settings.transfer.errors.selectedSectionsMissing');
  }
  if (rawError === 'unsupported_legacy_account_json') {
    return t('settings.transfer.errors.unsupportedLegacyFile');
  }
  if (rawError === 'invalid_bundle_version') {
    return t('settings.transfer.errors.unsupportedVersion');
  }
  if (rawError.startsWith('invalid_')) {
    return fallbackMessage;
  }
  return rawError;
}

function renderToBody(node: ReactNode) {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return null;
  }
  return createPortal(node, document.body);
}

function hasSelection(selection: DataTransferSelection): boolean {
  return selection.includeAccounts || selection.includeConfig;
}

function firstAccountImportError(result: DataTransferImportResult): string | null {
  return result.account_result?.details.find((detail) => detail.error)?.error ?? null;
}

function parseManagedBackupMeta(fileName: string): {
  trigger: 'auto' | 'manual' | null;
  mode: AutoBackupMode | null;
} {
  const match = BACKUP_FILE_NAME_REGEX.exec(fileName);
  if (!match) {
    return {
      trigger: null,
      mode: null,
    };
  }
  const [, trigger, mode] = match;
  return {
    trigger: trigger === 'auto' || trigger === 'manual' ? trigger : null,
    mode: mode === 'full' || mode === 'accounts' || mode === 'config' ? mode : null,
  };
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes >= 10 * 1024 ? 0 : 1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
}

function stripBackupExtension(fileName: string): string {
  return fileName.replace(/\.(json|zip)$/i, '');
}

function buildBackupJsonFileName(fileName: string): string {
  return `${stripBackupExtension(fileName)}.json`;
}

function buildPlatformBackupFileName(fileName: string, platform: PlatformId): string {
  return `${stripBackupExtension(fileName)}_${platform}.json`;
}

export function SettingsAccountTransferSection() {
  const { t, i18n } = useTranslation();
  const isChinese = i18n.language?.toLowerCase().startsWith('zh') ?? false;
  const importFileInputRef = useRef<HTMLInputElement | null>(null);
  const progressListRef = useRef<HTMLDivElement | null>(null);

  const [showExportOptionsModal, setShowExportOptionsModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showBackupManagerModal, setShowBackupManagerModal] = useState(false);
  const [importJob, setImportJob] = useState(() => retainedImportJob);
  const [checkpoint, setCheckpoint] = useState<DataTransferCheckpoint | null>(null);
  const [clearingCheckpoint, setClearingCheckpoint] = useState(false);
  const checkpointRequest = useRef(0);
  const importSnapshot = useSyncExternalStore(
    importJob?.session.subscribe ?? subscribeWithoutImport,
    importJob?.session.getSnapshot ?? noImportSnapshot,
    noImportSnapshot,
  );
  const importing = importSnapshot?.running ?? false;
  const importProgress = importSnapshot?.accounts ?? null;
  const importNeedsRetry = !!importJob && !importing &&
    (importSnapshot?.result?.incomplete ?? retainedImportJob === importJob);
  const [jsonInput, setJsonInput] = useState('');
  const [feedback, setFeedback] = useState<TransferFeedback | null>(null);
  const [backupFeedback, setBackupFeedback] = useState<TransferFeedback | null>(null);
  const [exportSelection, setExportSelection] = useState<DataTransferSelection>({
    ...DEFAULT_TRANSFER_SELECTION,
  });
  const [importSelection, setImportSelection] = useState<DataTransferSelection>({
    ...DEFAULT_TRANSFER_SELECTION,
  });
  const recovery = checkpoint && !checkpoint.finished ? checkpoint : null;
  const effectiveImportSelection = recovery ?? importSelection;
  const canClearCheckpoint = !!checkpoint && (checkpoint.finished ||
    (!checkpoint.pending && Object.keys(checkpoint.completed).length === 0));
  const [backupSettings, setBackupSettings] = useState<AutoBackupSettings | null>(null);
  const [backupFiles, setBackupFiles] = useState<AutoBackupFileEntry[]>([]);
  const [backupLoading, setBackupLoading] = useState(true);
  const [backupSaving, setBackupSaving] = useState(false);
  const [backupRunning, setBackupRunning] = useState(false);
  const [backupDeletingFile, setBackupDeletingFile] = useState<string | null>(null);
  const [backupImportingFile, setBackupImportingFile] = useState<string | null>(null);
  const [backupDownloadingFile, setBackupDownloadingFile] = useState<string | null>(null);
  const [backupDownloadingPlatform, setBackupDownloadingPlatform] = useState<string | null>(null);
  const [backupPlatformFilter, setBackupPlatformFilter] = useState<PlatformId | 'all'>('all');
  const [backupRetentionInput, setBackupRetentionInput] = useState('15');

  const setExportFailed = useCallback(
    (error: unknown) => {
      setFeedback({
        tone: 'error',
        text: t('messages.exportFailed', {
          error: normalizeError(error),
        }),
      });
    },
    [t],
  );

  const exportModal = useExportJsonModal({
    exportFilePrefix: 'cockpit_data_backup',
    exportJsonByIds: async () => exportDataTransferJson(exportSelection),
    onError: setExportFailed,
  });

  const toggleSelection = useCallback(
    (
      current: DataTransferSelection,
      setSelection: Dispatch<SetStateAction<DataTransferSelection>>,
      key: keyof DataTransferSelection,
    ) => {
      setSelection({
        ...current,
        [key]: !current[key],
      });
    },
    [],
  );

  const handleExport = useCallback(() => {
    setFeedback(null);
    setShowExportOptionsModal(true);
  }, []);

  const closeExportOptionsModal = useCallback(() => {
    if (exportModal.preparing) return;
    setShowExportOptionsModal(false);
  }, [exportModal.preparing]);

  const handleConfirmExport = useCallback(async () => {
    if (!hasSelection(exportSelection)) {
      setFeedback({
        tone: 'error',
        text: t('settings.transfer.errors.selectionRequired'),
      });
      return;
    }
    setFeedback(null);
    setShowExportOptionsModal(false);
    await exportModal.startExport(['data'], getDataTransferFileNameBase(exportSelection));
  }, [exportModal, exportSelection, t]);

  const closeImportModal = useCallback(() => {
    if (importing) return;
    setShowImportModal(false);
    setJsonInput('');
    setFeedback(null);
  }, [importing]);

  const closeBackupManagerModal = useCallback(() => {
    if (importing || backupSaving || backupRunning || backupImportingFile || backupDeletingFile) return;
    setShowBackupManagerModal(false);
  }, [backupDeletingFile, backupImportingFile, backupRunning, backupSaving, importing]);

  const calcProgressPercent = useCallback((progress: AccountTransferImportProgress | null) => {
    if (!progress || progress.total_platforms <= 0) {
      return 0;
    }
    return Math.round((progress.completed_platforms / progress.total_platforms) * 100);
  }, []);

  const getDetailStatusText = useCallback(
    (status: AccountTransferImportProgressDetail['status']) => {
      if (status === 'running') return t('common.shared.import.progress.statusRunning');
      if (status === 'success') return t('common.success');
      if (status === 'failed') return t('common.failed');
      if (status === 'pending') return t('common.shared.import.progress.statusPending');
      return t('common.shared.import.progress.statusSkipped');
    },
    [t],
  );

  const formatDetailLine = useCallback(
    (detail: AccountTransferImportProgressDetail) => {
      const platformLabel = getPlatformLabel(detail.platform, t);
      if (detail.status === 'running') {
        return `⏳ ${platformLabel} ${t('common.shared.import.progress.statusRunning')}`;
      }
      if (detail.status === 'failed') {
        const error = detail.error === 'no_accounts_imported'
          ? t('modals.import.noAccountsFound')
          : detail.error && normalizeImportErrorMessage(detail.error, t('messages.jsonRequired'), t, isChinese);
        const suffix = error ? ` (${error})` : '';
        return `❌ ${platformLabel} ${detail.imported_count}/${detail.expected_count}${suffix}`;
      }
      if (detail.status === 'success') {
        return `✅ ${platformLabel} ${detail.imported_count}/${detail.expected_count}`;
      }
      if (detail.status === 'pending') {
        return `🕒 ${platformLabel} ${t('common.shared.import.progress.statusPending')}`;
      }
      return `➖ ${platformLabel} ${t('common.shared.import.progress.statusSkipped')}`;
    },
    [isChinese, t],
  );

  const buildImportFeedback = useCallback(
    (result: DataTransferImportResult): TransferFeedback => {
      const parts: string[] = [];
      const rawAccountError = firstAccountImportError(result);
      const accountError = rawAccountError && normalizeImportErrorMessage(rawAccountError,
        t('messages.jsonRequired'), t, isChinese);

      if (result.imported_account_count > 0) {
        parts.push(
          t('settings.transfer.feedback.accountsImported', {
            count: result.imported_account_count,
          }),
        );
      }

      if (result.config_result?.applied) {
        parts.push(t('settings.transfer.feedback.configImported'));
      }

      if (result.warnings.includes('accounts_section_missing')) {
        parts.push(t('settings.transfer.feedback.accountsSectionMissing'));
      }

      if (result.warnings.includes('config_section_missing')) {
        parts.push(t('settings.transfer.feedback.configSectionMissing'));
      }

      if (result.config_result?.applied && result.config_result.unresolved_account_ref_count > 0) {
        parts.push(
          t('settings.transfer.feedback.unresolvedRefs', {
            count: result.config_result.unresolved_account_ref_count,
          }),
        );
      }

      if (result.config_result?.applied && result.config_result.disabled_task_count > 0) {
        parts.push(
          t('settings.transfer.feedback.disabledTasks', {
            count: result.config_result.disabled_task_count,
          }),
        );
      }

      if (result.config_result?.needs_restart) {
        parts.push(t('settings.transfer.feedback.restartRequired'));
      }

      if (accountError) {
        parts.push(
          t('settings.transfer.feedback.partialAccountFailure', {
            error: accountError === 'no_accounts_imported' ? t('modals.import.noAccountsFound') : accountError,
          }),
        );
      }

      if (result.incomplete) {
        parts.push(t('settings.transfer.receipt.paused', isChinese ? '导入已暂停' : 'Import paused'));
      }

      if (parts.length === 0) {
        parts.push(t('common.success'));
      }

      return {
        tone: result.incomplete ? 'error' : 'success',
        text: parts.join('；'),
      };
    },
    [isChinese, t],
  );

  const refreshTransferCheckpoint = useCallback(async () => {
    const request = ++checkpointRequest.current;
    const stored = await getDataTransferCheckpoint();
    if (checkpointRequest.current === request) setCheckpoint(stored);
    return stored;
  }, []);

  useEffect(() => {
    void refreshTransferCheckpoint().catch(() => {});
  }, [refreshTransferCheckpoint]);

  const executeImportJob = useCallback(
    async (job: TransferImportJob, decision?: TransferReviewDecision) => {
      const setTargetFeedback = job.source === 'manual' ? setFeedback : setBackupFeedback;
      setTargetFeedback({
        tone: 'loading',
        text: t('common.shared.import.importing'),
      });

      try {
        const result = await job.session.run(decision);
        if (result.incomplete) {
          setTargetFeedback(buildImportFeedback(result));
          return;
        }
        if (retainedImportJob === job) retainedImportJob = null;
        if (!result.config_result?.applied && result.imported_account_count === 0) {
          setTargetFeedback({
            tone: 'error',
            text: t('modals.import.noAccountsFound'),
          });
          return;
        }
        setTargetFeedback(buildImportFeedback(result));
        if (job.source === 'manual') setJsonInput('');
      } catch (error) {
        const code = normalizeError(error);
        if (code === 'transfer_source_mismatch' || code === 'transfer_import_busy') {
          if (retainedImportJob === job) retainedImportJob = null;
          setImportJob((current) => current === job ? null : current);
        }
        setTargetFeedback({
          tone: 'error',
          text: t('common.shared.import.failedMsg', {
            error: normalizeImportErrorMessage(code, t('messages.jsonRequired'), t, isChinese),
          }),
        });
      } finally {
        await refreshTransferCheckpoint().catch(() => {});
      }
    },
    [buildImportFeedback, isChinese, refreshTransferCheckpoint, t],
  );

  const executeImportContent = useCallback(
    async (content: string, selection: DataTransferSelection, source: TransferImportJob['source'], fileName?: string) => {
      if (retainedImportJob) return;
      const setTargetFeedback = source === 'manual' ? setFeedback : setBackupFeedback;
      setImportJob(null);
      const trimmed = content.trim();
      if (!trimmed) {
        setTargetFeedback({ tone: 'error', text: t('common.shared.token.empty') });
        return;
      }
      try {
        const stored = await refreshTransferCheckpoint();
        if (retainedImportJob) return;
        const chosen = stored && !stored.finished ? stored : selection;
        const session = createDataTransferImport(content, {
          includeAccounts: chosen.includeAccounts,
          includeConfig: chosen.includeConfig,
        });
        const job = { source, fileName, session };
        retainedImportJob = job;
        setImportJob(job);
        await executeImportJob(job);
      } catch (error) {
        setTargetFeedback({
          tone: 'error',
          text: t('common.shared.import.failedMsg', {
            error: normalizeImportErrorMessage(normalizeError(error), t('messages.jsonRequired'), t, isChinese),
          }),
        });
      }
    },
    [executeImportJob, isChinese, refreshTransferCheckpoint, t],
  );

  const detachInterruptedImport = useCallback(() => {
    if (importJob?.session.getSnapshot().running) return;
    if (retainedImportJob && retainedImportJob === importJob) retainedImportJob = null;
    setImportJob(null);
    setJsonInput('');
    setFeedback(null);
    setBackupFeedback(null);
  }, [importJob]);

  const clearImportReceipt = useCallback(async () => {
    if (!checkpoint || !canClearCheckpoint || importing || clearingCheckpoint) return;
    setClearingCheckpoint(true);
    const setTargetFeedback = showBackupManagerModal ? setBackupFeedback : setFeedback;
    try {
      await clearDataTransferCheckpoint(checkpoint);
      detachInterruptedImport();
    } catch (error) {
      setTargetFeedback({ tone: 'error', text: normalizeImportErrorMessage(normalizeError(error), '', t, isChinese) });
    } finally {
      await refreshTransferCheckpoint().catch(() => {});
      setClearingCheckpoint(false);
    }
  }, [canClearCheckpoint, checkpoint, clearingCheckpoint, detachInterruptedImport, importing, isChinese, refreshTransferCheckpoint,
    showBackupManagerModal, t]);

  const handleImportContent = useCallback(
    async (content: string, fileName?: string) => {
      await executeImportContent(content, importSelection, 'manual', fileName);
    },
    [executeImportContent, importSelection],
  );

  const handlePickImportFile = useCallback(() => {
    importFileInputRef.current?.click();
  }, []);

  const handleImportFileChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      try {
        await handleImportContent(await file.text(), file.name);
      } catch (error) {
        setFeedback({
          tone: 'error',
          text: t('common.shared.import.failedMsg', { error: normalizeError(error) }),
        });
      }
    },
    [handleImportContent, t],
  );

  const renderSelectionControls = useCallback(
    (
      selection: DataTransferSelection,
      setSelection: Dispatch<SetStateAction<DataTransferSelection>>,
      disabled: boolean,
    ) => (
      <div className="settings-transfer-selection-group">
        <div className="settings-transfer-selection-title">{t('settings.transfer.selectionTitle')}</div>
        <label className="settings-transfer-selection-item">
          <input
            type="checkbox"
            checked={selection.includeAccounts}
            onChange={() => toggleSelection(selection, setSelection, 'includeAccounts')}
            disabled={disabled}
          />
          <div className="settings-transfer-selection-copy">
            <div className="settings-transfer-selection-name">
              {t('settings.transfer.accountsOptionTitle')}
            </div>
            <div className="settings-transfer-selection-desc">
              {t('settings.transfer.accountsOptionDesc')}
            </div>
          </div>
        </label>
        <label className="settings-transfer-selection-item">
          <input
            type="checkbox"
            checked={selection.includeConfig}
            onChange={() => toggleSelection(selection, setSelection, 'includeConfig')}
            disabled={disabled}
          />
          <div className="settings-transfer-selection-copy">
            <div className="settings-transfer-selection-name">
              {t('settings.transfer.configOptionTitle')}
            </div>
            <div className="settings-transfer-selection-desc">
              {t('settings.transfer.configOptionDesc')}
            </div>
          </div>
        </label>
      </div>
    ),
    [t, toggleSelection],
  );

  const loadAutoBackupState = useCallback(
    async (silent = false) => {
      if (!silent) {
        setBackupLoading(true);
      }
      try {
        const [settings, files] = await Promise.all([getAutoBackupSettings(), listAutoBackupFiles()]);
        setBackupSettings(settings);
        setBackupFiles(files);
        setBackupRetentionInput(String(settings.retention_days));
      } catch (error) {
        setBackupFeedback({
          tone: 'error',
          text: t('settings.transfer.backup.feedback.loadFailed', {
            error: normalizeError(error),
          }),
        });
      } finally {
        if (!silent) {
          setBackupLoading(false);
        }
      }
    },
    [t],
  );

  useEffect(() => {
    void loadAutoBackupState();
  }, [loadAutoBackupState]);

  useEffect(() => {
    const handleStateChanged = () => {
      void loadAutoBackupState(true);
    };
    window.addEventListener(AUTO_BACKUP_STATE_CHANGED_EVENT, handleStateChanged);
    return () => {
      window.removeEventListener(AUTO_BACKUP_STATE_CHANGED_EVENT, handleStateChanged);
    };
  }, [loadAutoBackupState]);

  const openBackupManagerModal = useCallback(() => {
    setBackupFeedback(null);
    setShowBackupManagerModal(true);
    void loadAutoBackupState();
  }, [loadAutoBackupState]);

  const persistAutoBackupSettings = useCallback(
    async (nextSettings: {
      enabled: boolean;
      selection: DataTransferSelection;
      retentionDays: number;
    }) => {
      setBackupSaving(true);
      try {
        const saved = await saveAutoBackupSettings(nextSettings);
        setBackupSettings(saved);
        setBackupRetentionInput(String(saved.retention_days));
        setBackupFeedback(null);
        const files = await listAutoBackupFiles();
        setBackupFiles(files);
      } catch (error) {
        setBackupFeedback({
          tone: 'error',
          text: t('settings.transfer.backup.feedback.saveSettingsFailed', {
            error: normalizeError(error),
          }),
        });
      } finally {
        setBackupSaving(false);
      }
    },
    [t],
  );

  const handleBackupEnabledChange = useCallback(
    async (enabled: boolean) => {
      if (!backupSettings) return;
      await persistAutoBackupSettings({
        enabled,
        selection: getSelectionFromAutoBackupSettings(backupSettings),
        retentionDays: backupSettings.retention_days,
      });
    },
    [backupSettings, persistAutoBackupSettings],
  );

  const handleBackupModeChange = useCallback(
    async (mode: AutoBackupMode) => {
      if (!backupSettings) return;
      await persistAutoBackupSettings({
        enabled: backupSettings.enabled,
        selection: autoBackupModeToSelection(mode),
        retentionDays: backupSettings.retention_days,
      });
    },
    [backupSettings, persistAutoBackupSettings],
  );

  const commitBackupRetentionDays = useCallback(
    async (rawValue: string) => {
      if (!backupSettings) return;
      const parsed = Number.parseInt(rawValue.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 365) {
        setBackupRetentionInput(String(backupSettings.retention_days));
        setBackupFeedback({
          tone: 'error',
          text: t('settings.transfer.backup.errors.invalidRetention'),
        });
        return;
      }

      await persistAutoBackupSettings({
        enabled: backupSettings.enabled,
        selection: getSelectionFromAutoBackupSettings(backupSettings),
        retentionDays: parsed,
      });

      try {
        const deletedFiles = await cleanupAutoBackupFiles(parsed);
        if (deletedFiles.length > 0) {
          setBackupFeedback({
            tone: 'success',
            text: t('settings.transfer.backup.feedback.cleanupDone', {
              count: deletedFiles.length,
            }),
          });
        }
        const files = await listAutoBackupFiles();
        setBackupFiles(files);
      } catch (error) {
        setBackupFeedback({
          tone: 'error',
          text: t('settings.transfer.backup.feedback.cleanupFailed', {
            error: normalizeError(error),
          }),
        });
      }
    },
    [backupSettings, persistAutoBackupSettings, t],
  );

  const handleRunBackupNow = useCallback(async () => {
    if (!backupSettings) return;
    const selection = getSelectionFromAutoBackupSettings(backupSettings);
    setBackupRunning(true);
    setBackupFeedback({
      tone: 'loading',
      text: t('settings.transfer.backup.feedback.running'),
    });
    try {
      const result = await createManagedBackup({
        trigger: 'manual',
        selection,
        retentionDays: backupSettings.retention_days,
        markAsLastRun: true,
      });
      await loadAutoBackupState(true);
      const feedbackKey =
        result.deleted_files.length > 0
          ? 'settings.transfer.backup.feedback.runSuccessWithCleanup'
          : 'settings.transfer.backup.feedback.runSuccess';
      const savedMessage = t(feedbackKey, {
        path: result.path,
        count: result.deleted_files.length,
      });
      setBackupFeedback({
        tone: result.cleanup_error === null ? 'success' : 'error',
        text: result.cleanup_error === null
          ? savedMessage
          : `${savedMessage} ${t('settings.transfer.backup.feedback.cleanupFailed', { error: result.cleanup_error })}`,
      });
    } catch (error) {
      setBackupFeedback({
        tone: 'error',
        text: t('settings.transfer.backup.feedback.runFailed', {
          error: normalizeError(error),
        }),
      });
    } finally {
      setBackupRunning(false);
    }
  }, [backupSettings, loadAutoBackupState, t]);

  const handleDeleteBackup = useCallback(
    async (fileName: string) => {
      const confirmed = window.confirm(
        t('settings.transfer.backup.deleteConfirm', {
          name: fileName,
        }),
      );
      if (!confirmed) return;
      setBackupDeletingFile(fileName);
      try {
        await deleteAutoBackupFile(fileName);
        await loadAutoBackupState(true);
        setBackupFeedback({
          tone: 'success',
          text: t('settings.transfer.backup.feedback.deleteSuccess'),
        });
      } catch (error) {
        setBackupFeedback({
          tone: 'error',
          text: t('settings.transfer.backup.feedback.deleteFailed', {
            error: normalizeError(error),
          }),
        });
      } finally {
        setBackupDeletingFile(null);
      }
    },
    [loadAutoBackupState, t],
  );

  const handleImportBackup = useCallback(
    async (fileName: string) => {
      if (retainedImportJob) return;
      setBackupImportingFile(fileName);
      try {
        const content = await readAutoBackupFile(fileName);
        await executeImportContent(content, DEFAULT_TRANSFER_SELECTION, 'backup', fileName);
      } catch (error) {
        setBackupFeedback({
          tone: 'error',
          text: t('common.shared.import.failedMsg', {
            error: normalizeError(error),
          }),
        });
      } finally {
        setBackupImportingFile(null);
      }
    },
    [executeImportContent, t],
  );

  const handleDownloadBackupJson = useCallback(
    async (fileName: string) => {
      setBackupDownloadingFile(`${fileName}:json`);
      try {
        const content = await readAutoBackupFile(fileName);
        const savedPath = await exportModal.saveJsonFile(content, buildBackupJsonFileName(fileName));
        if (savedPath) {
          setBackupFeedback({
            tone: 'success',
            text: t('settings.transfer.backup.feedback.downloadSuccess', {
              path: savedPath,
            }),
          });
        }
      } catch (error) {
        setBackupFeedback({
          tone: 'error',
          text: t('settings.transfer.backup.feedback.downloadFailed', {
            error: normalizeError(error),
          }),
        });
      } finally {
        setBackupDownloadingFile(null);
      }
    },
    [exportModal, t],
  );

  const handleDownloadBackupZip = useCallback(
    async (fileName: string) => {
      setBackupDownloadingFile(`${fileName}:zip`);
      try {
        const defaultPath = await exportModal.resolveDefaultExportPath(fileName);
        const targetPath = await save({
          defaultPath,
          filters: [{ name: 'ZIP', extensions: ['zip'] }],
        });
        if (!targetPath) return;
        const savedPath = await copyAutoBackupFile(fileName, targetPath);
        setBackupFeedback({
          tone: 'success',
          text: t('settings.transfer.backup.feedback.downloadSuccess', {
            path: savedPath,
          }),
        });
      } catch (error) {
        setBackupFeedback({
          tone: 'error',
          text: t('settings.transfer.backup.feedback.downloadFailed', {
            error: normalizeError(error),
          }),
        });
      } finally {
        setBackupDownloadingFile(null);
      }
    },
    [exportModal, t],
  );

  const handleDownloadBackupPlatform = useCallback(
    async (fileName: string, platform: PlatformId) => {
      setBackupDownloadingPlatform(`${fileName}:${platform}`);
      try {
        const content = await readAutoBackupFile(fileName);
        const platformJson = extractAutoBackupPlatformJson(content, platform);
        const savedPath = await exportModal.saveJsonFile(
          platformJson,
          buildPlatformBackupFileName(fileName, platform),
        );
        if (savedPath) {
          setBackupFeedback({
            tone: 'success',
            text: t('settings.transfer.backup.feedback.downloadSuccess', {
              path: savedPath,
            }),
          });
        }
      } catch (error) {
        setBackupFeedback({
          tone: 'error',
          text: t('settings.transfer.backup.feedback.downloadFailed', {
            error: normalizeError(error),
          }),
        });
      } finally {
        setBackupDownloadingPlatform(null);
      }
    },
    [exportModal, t],
  );

  const handleOpenBackupDir = useCallback(async () => {
    try {
      await openAutoBackupDir();
    } catch (error) {
      setBackupFeedback({
        tone: 'error',
        text: t('settings.transfer.backup.feedback.openFolderFailed', {
          error: normalizeError(error),
        }),
      });
    }
  }, [t]);

  const backupSelection = backupSettings
    ? getSelectionFromAutoBackupSettings(backupSettings)
    : DEFAULT_TRANSFER_SELECTION;
  const backupMode = selectionToAutoBackupMode(backupSelection);
  const backupControlsDisabled =
    importing ||
    backupSaving ||
    backupRunning ||
    backupImportingFile !== null ||
    backupDeletingFile !== null ||
    backupDownloadingFile !== null ||
    backupDownloadingPlatform !== null;
  const backupPlatformOptions = useMemo(() => {
    const present = new Set<PlatformId>();
    for (const file of backupFiles) {
      for (const item of normalizeAutoBackupPlatforms(file.platforms)) {
        present.add(item.platform);
      }
    }
    return ALL_PLATFORM_IDS.filter((platform) => present.has(platform));
  }, [backupFiles]);
  const visibleBackupFiles = useMemo(() => {
    if (backupPlatformFilter === 'all') {
      return backupFiles;
    }
    return backupFiles.filter((file) =>
      normalizeAutoBackupPlatforms(file.platforms).some(
        (item) => item.platform === backupPlatformFilter,
      ),
    );
  }, [backupFiles, backupPlatformFilter]);

  useEffect(() => {
    if (backupPlatformFilter === 'all') return;
    if (backupPlatformOptions.includes(backupPlatformFilter)) return;
    setBackupPlatformFilter('all');
  }, [backupPlatformFilter, backupPlatformOptions]);

  const formatBackupTime = useCallback((value: string | number | null | undefined) => {
    if (value == null) {
      return t('settings.transfer.backup.lastRunNever');
    }
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) {
      return t('settings.transfer.backup.lastRunNever');
    }
    return new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  }, [t]);

  const getBackupModeLabel = useCallback(
    (mode: AutoBackupMode | null) => {
      if (mode === 'accounts') return t('settings.transfer.backup.typeAccounts');
      if (mode === 'config') return t('settings.transfer.backup.typeConfig');
      return t('settings.transfer.backup.typeFull');
    },
    [t],
  );

  const getBackupSourceLabel = useCallback(
    (trigger: 'auto' | 'manual' | null) =>
      trigger === 'auto'
        ? t('settings.transfer.backup.sourceAuto')
        : t('settings.transfer.backup.sourceManual'),
    [t],
  );

  const feedbackNode = feedback ? (
    <div className={`add-feedback ${feedback.tone}`}>{feedback.text}</div>
  ) : null;
  const backupFeedbackNode = backupFeedback ? (
    <div className={`add-feedback ${backupFeedback.tone}`}>{backupFeedback.text}</div>
  ) : null;
  const progressPercent = calcProgressPercent(importProgress);
  const visibleProgressDetails = importProgress
    ? importProgress.details.filter(
        (detail) =>
          detail.expected_count > 0 ||
          detail.imported_count > 0 ||
          detail.status === 'running' ||
          detail.status === 'failed',
      )
    : [];
  const currentImportPlatform = importProgress?.current_platform ?? null;
  const configReceipts = importSnapshot?.config ?? [];
  const configStageLabel = (receipt: (typeof configReceipts)[number]) => {
    const label = t(`settings.transfer.receipt.stages.${receipt.stage}`, CONFIG_STAGE_LABELS[receipt.stage][isChinese ? 1 : 0]);
    return receipt.platform ? `${getPlatformLabel(receipt.platform, t)} · ${label}` : label;
  };
  const failedConfig = configReceipts.find((step) => step.status === 'failed');
  const activeConfig = configReceipts.find((step) => step.status === 'running');
  const configStatus = failedConfig ?? activeConfig;
  const receiptTitle = t('settings.transfer.receipt.title', isChinese ? '导入回执' : 'Import receipt');
  const review = importSnapshot?.review;
  let reviewTarget = '';
  if (review?.kind === 'account') {
    reviewTarget = t('settings.transfer.receipt.reviewAccount', {
      platform: getPlatformLabel(review.platform, t), position: review.position,
      defaultValue: isChinese ? '{{platform}} 第 {{position}} 条导入记录' : '{{platform}} import record {{position}}',
    });
  } else if (review?.kind === 'zedSelection') {
    reviewTarget = t('settings.transfer.receipt.reviewZedSelection', isChinese ? 'Zed 的本地选择记录' : 'Zed local selection');
  } else if (review?.kind === 'config') {
    reviewTarget = configStageLabel({ stage: review.step, platform: review.platform, status: 'failed' });
  }
  const clearReceiptButton = checkpoint && canClearCheckpoint && !importing && (
    <button className="btn btn-secondary" disabled={clearingCheckpoint} onClick={() => void clearImportReceipt()}>
      {checkpoint.finished
        ? t('settings.transfer.receipt.clearFinished', isChinese ? '清除已完成回执' : 'Clear completed receipt')
        : t('settings.transfer.receipt.end', isChinese ? '结束本次导入' : 'End import')}
    </button>
  );
  const recoveryNotice = !importJob && recovery && (
    <section className="settings-transfer-progress-wrap" aria-label={receiptTitle}>
      <div className="settings-transfer-import-desc" role="status">
        {t('settings.transfer.receipt.chooseOriginal', isChinese
          ? '有一项导入待恢复。请重新选择原文件、粘贴原文或恢复原备份。内容摘要一致后，应用会按原勾选项恢复。'
          : 'An import is waiting to resume. Choose the original file, paste the original JSON, or restore the original backup. The original section selection applies after the content is verified.')}
      </div>
      {clearReceiptButton && <div className="settings-transfer-modal-actions">{clearReceiptButton}</div>}
    </section>
  );
  const importReceiptNode = importSnapshot && importJob && (
    <section className="settings-transfer-progress-wrap" aria-label={receiptTitle}>
      <div className="settings-transfer-progress-title">
        {receiptTitle}{importJob.fileName && ` · ${importJob.fileName}`}
      </div>
      {importNeedsRetry && (
        <>
          <div className="settings-transfer-import-desc" role="status">
            {t('settings.transfer.receipt.resumeHelp', isChinese
              ? '继续时会跳过已确认写入，并读回待确认步骤。'
              : 'Resuming skips confirmed writes and checks the pending step against storage.')}
          </div>
          {review && (
            <div className="settings-transfer-import-desc" role="alert">
              {t('settings.transfer.receipt.manualHelp', { target: reviewTarget, defaultValue: isChinese
                ? '无法从存储确认「{{target}}」。请先在目标账号或配置页面核对是否已完整写入，再选择下方结果。若结果仍不明确，请稍后继续。'
                : 'Storage could not confirm “{{target}}”. Check the destination account or configuration before choosing an outcome. Resume later if the outcome is still unclear.' })}
              <div className="settings-transfer-modal-actions">
                <button className="btn btn-secondary" onClick={() => void executeImportJob(importJob, 'applied')}>
                  {t('settings.transfer.receipt.confirmApplied', isChinese ? '已核对，已写入' : 'Verified as applied')}
                </button>
                <button className="btn btn-secondary" onClick={() => void executeImportJob(importJob, 'notApplied')}>
                  {t('settings.transfer.receipt.confirmNotApplied', isChinese ? '已核对，未写入，重试此步' : 'Verified as unwritten, retry this step')}
                </button>
              </div>
            </div>
          )}
          <div className="settings-transfer-modal-actions">
            <button className="btn btn-secondary" onClick={detachInterruptedImport}>
              {t('settings.transfer.receipt.resumeLater', isChinese ? '稍后提供原件' : 'Provide the original later')}
            </button>
            {clearReceiptButton}
            <button className="btn btn-primary" onClick={() => void executeImportJob(importJob)}>
              <RefreshCw size={16} />
              {review ? t('settings.transfer.receipt.checkAgain', isChinese ? '重新读取存储' : 'Check storage again')
                : t('settings.transfer.receipt.retry', isChinese ? '继续未完成步骤' : 'Resume unfinished steps')}
            </button>
          </div>
        </>
      )}
      {importSnapshot.result && !importSnapshot.result.incomplete && clearReceiptButton && (
        <div className="settings-transfer-modal-actions">{clearReceiptButton}</div>
      )}
      {importProgress && (
        <>
          <div className="settings-transfer-progress-title">{t('common.shared.import.progress.platformDetailsTitle')}</div>
          <div className="settings-transfer-progress-bar">
            <div className="settings-transfer-progress-fill" style={{ width: `${progressPercent}%` }} />
          </div>
          <div className="settings-transfer-progress-main">
            {t('common.shared.import.progress.overallLine', {
              percent: progressPercent,
              completedPlatforms: importProgress.completed_platforms,
              totalPlatforms: importProgress.total_platforms,
              processedAccounts: importProgress.processed_accounts,
              totalAccounts: importProgress.total_accounts,
            })}
          </div>
          <div ref={progressListRef} className="settings-transfer-progress-list">
            {visibleProgressDetails.map((detail) => (
              <div
                key={detail.platform}
                data-platform={detail.platform}
                className={`settings-transfer-progress-item settings-transfer-progress-item--${detail.status}`}
              >
                <div className="settings-transfer-progress-item-line">{formatDetailLine(detail)}</div>
              </div>
            ))}
          </div>
        </>
      )}
      {configReceipts.length > 0 && (
        <>
          <div className="settings-transfer-progress-title">
            {t('settings.transfer.receipt.config', isChinese ? '配置写入' : 'Configuration writes')}
          </div>
          {configStatus && (
            <div className={`settings-transfer-progress-item settings-transfer-progress-item--${configStatus.status}`} role="status">
              <div className="settings-transfer-progress-item-line">
                {`${configStageLabel(configStatus)} · ${getDetailStatusText(configStatus.status)}`}
                {configStatus.error && ` · ${normalizeImportErrorMessage(configStatus.error, t('messages.jsonRequired'), t, isChinese)}`}
              </div>
            </div>
          )}
          <div className="settings-transfer-progress-list">
            {configReceipts.filter((step) => step !== configStatus).map((step) => (
              <div
                key={`${step.stage}:${step.platform ?? ''}`}
                className={`settings-transfer-progress-item settings-transfer-progress-item--${step.status}`}
              >
                <div className="settings-transfer-progress-item-line">
                  {`${configStageLabel(step)} · ${getDetailStatusText(step.status)}`}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );

  useEffect(() => {
    if (!importProgress) return;
    if (!currentImportPlatform) return;
    const list = progressListRef.current;
    if (!list) return;
    const target = list.querySelector<HTMLElement>(`[data-platform="${currentImportPlatform}"]`);
    if (!target) return;
    target.scrollIntoView({ block: 'nearest' });
  }, [currentImportPlatform, importProgress]);

  return (
    <>
      <div className="group-title">{t('settings.general.accountManagement')}</div>
      <div className="settings-group">
        <div className="settings-row settings-row--align-start">
          <div className="row-label">
            <div className="row-title">{t('settings.transfer.backup.title')}</div>
            <div className="row-desc">{t('settings.transfer.backup.desc')}</div>
            <div className="settings-backup-inline-meta">
              {backupLoading && !backupSettings
                ? t('common.loading')
                : `${backupSettings?.enabled
                    ? t('settings.transfer.backup.statusEnabled')
                    : t('settings.transfer.backup.statusDisabled')} · ${t(
                    'settings.transfer.backup.lastRunLabel',
                    {
                      time: formatBackupTime(backupSettings?.last_backup_at),
                    },
                  )}`}
            </div>
          </div>
          <div className="row-control">
            <button
              className="btn btn-secondary"
              onClick={openBackupManagerModal}
              disabled={backupRunning || backupSaving || backupImportingFile !== null || backupDeletingFile !== null}
            >
              {backupLoading ? <RefreshCw size={16} className="loading-spinner" /> : <FolderOpen size={16} />}
              {t('common.open')}
            </button>
          </div>
        </div>

        {!showBackupManagerModal && backupFeedbackNode && (
          <div className="settings-transfer-feedback-wrap">{backupFeedbackNode}</div>
        )}

        <div className="settings-row">
          <div className="row-label">
            <div className="row-title">{t('settings.transfer.exportTitle')}</div>
            <div className="row-desc">{t('settings.transfer.exportDesc')}</div>
          </div>
          <div className="row-control">
            <button
              className="btn btn-secondary"
              onClick={handleExport}
              disabled={exportModal.preparing}
            >
              {exportModal.preparing ? <RefreshCw size={16} className="loading-spinner" /> : <Download size={16} />}
              {t('common.shared.export.title')}
            </button>
          </div>
        </div>

        <div className="settings-row">
          <div className="row-label">
            <div className="row-title">{t('settings.transfer.importTitle')}</div>
            <div className="row-desc">{t('settings.transfer.importDesc')}</div>
          </div>
          <div className="row-control">
            <button
              className="btn btn-secondary"
              onClick={() => {
                setFeedback(null);
                setShowImportModal(true);
              }}
              disabled={importing}
            >
              {importing ? <RefreshCw size={16} className="loading-spinner" /> : <FolderOpen size={16} />}
              {importNeedsRetry
                ? t('settings.transfer.receipt.view', isChinese ? '查看导入回执' : 'View import receipt')
                : recovery ? t('settings.transfer.receipt.resume', isChinese ? '恢复导入' : 'Resume import')
                  : t('common.shared.import.label')}
            </button>
          </div>
        </div>

        {!showImportModal && !showExportOptionsModal && feedbackNode && (
          <div className="settings-transfer-feedback-wrap">{feedbackNode}</div>
        )}
      </div>

      {showExportOptionsModal &&
        renderToBody(
          <div className="modal-overlay" onClick={closeExportOptionsModal}>
            <div className="modal settings-transfer-modal" onClick={(event) => event.stopPropagation()}>
              <div className="modal-header">
                <h2>{t('settings.transfer.exportTitle')}</h2>
                <button
                  className="modal-close"
                  onClick={closeExportOptionsModal}
                  aria-label={t('common.close')}
                >
                  <X />
                </button>
              </div>

              <div className="modal-body settings-transfer-modal-body">
                <p className="settings-transfer-modal-desc">
                  {t('settings.transfer.exportModalDesc')}
                </p>

                {renderSelectionControls(exportSelection, setExportSelection, exportModal.preparing)}

                <div className="settings-transfer-modal-actions">
                  <button
                    className="btn btn-secondary"
                    onClick={closeExportOptionsModal}
                    disabled={exportModal.preparing}
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    className="btn btn-primary"
                    onClick={() => {
                      void handleConfirmExport();
                    }}
                    disabled={exportModal.preparing || !hasSelection(exportSelection)}
                  >
                    {exportModal.preparing ? (
                      <RefreshCw size={16} className="loading-spinner" />
                    ) : (
                      <Download size={16} />
                    )}
                    {t('settings.transfer.exportConfirm')}
                  </button>
                </div>
              </div>
            </div>
          </div>,
        )}

      {showImportModal &&
        renderToBody(
          <div className="modal-overlay" onClick={closeImportModal}>
            <div className="modal settings-transfer-modal" onClick={(event) => event.stopPropagation()}>
              <div className="modal-header">
                <h2>{t('settings.transfer.importTitle')}</h2>
                <button className="modal-close" onClick={closeImportModal} aria-label={t('common.close')}>
                  <X />
                </button>
              </div>

              <div className="modal-body settings-transfer-modal-body">
                {(importJob?.source === 'manual' || importNeedsRetry || importing) && importReceiptNode}
                {recoveryNotice}
                {importJob?.source === 'backup' && (importNeedsRetry || importing) ? backupFeedbackNode : feedbackNode}
                {!importing && !importNeedsRetry && (
                  <>
                    <p className="settings-transfer-modal-desc">
                      {t('settings.transfer.importModalDesc')}
                    </p>

                    {renderSelectionControls(effectiveImportSelection, setImportSelection, !!recovery || clearingCheckpoint)}

                    <div className="settings-transfer-import-block">
                      <div className="settings-transfer-import-title">
                        {t('settings.transfer.fromFileTitle')}
                      </div>
                      <div className="settings-transfer-import-desc">
                        {t('settings.transfer.fromFileDesc')}
                      </div>
                      <button
                        className="btn btn-secondary"
                        onClick={handlePickImportFile}
                        disabled={clearingCheckpoint || !hasSelection(effectiveImportSelection)}
                      >
                        <FolderOpen size={16} />
                        {t('common.shared.import.pickFile')}
                      </button>
                      <input
                        ref={importFileInputRef}
                        type="file"
                        accept="application/json,.json"
                        hidden
                        onChange={(event) => void handleImportFileChange(event)}
                      />
                    </div>

                    <div className="settings-transfer-json-title">{t('modals.import.orJson')}</div>
                    <textarea
                      className="export-json-textarea settings-transfer-json-input"
                      spellCheck={false}
                      value={jsonInput}
                      onChange={(event) => setJsonInput(event.target.value)}
                      placeholder={t('settings.transfer.jsonPlaceholder')}
                    />

                    <div className="settings-transfer-modal-actions">
                      <button className="btn btn-secondary" onClick={closeImportModal}>
                        {t('common.cancel')}
                      </button>
                      <button
                        className="btn btn-primary"
                        onClick={() => void handleImportContent(jsonInput)}
                        disabled={clearingCheckpoint || !jsonInput.trim() || !hasSelection(effectiveImportSelection)}
                      >
                        <Download size={16} />
                        {t('modals.import.importBtn')}
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>,
        )}

      {showBackupManagerModal &&
        renderToBody(
          <div className="modal-overlay" onClick={closeBackupManagerModal}>
            <div
              className="modal settings-transfer-modal settings-backup-modal"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="modal-header">
                <h2>{t('settings.transfer.backup.title')}</h2>
                <button className="modal-close" onClick={closeBackupManagerModal} aria-label={t('common.close')}>
                  <X />
                </button>
              </div>

              <div className="modal-body settings-transfer-modal-body settings-backup-modal-body">
                <p className="settings-transfer-modal-desc">
                  {t('settings.transfer.backup.modalDesc')}
                </p>
                {(importJob?.source === 'backup' || importNeedsRetry || importing) && importReceiptNode}
                {recoveryNotice}
                {importJob?.source === 'manual' && (importNeedsRetry || importing) ? feedbackNode : backupFeedbackNode}

                <div className="settings-backup-manager-card">
                  <div className="settings-backup-manager-head">
                    <div className="settings-backup-manager-copy">
                      <div className="settings-backup-manager-title">
                        {t('settings.transfer.backup.autoTitle')}
                      </div>
                      <div className="settings-backup-manager-desc">
                        {t('settings.transfer.backup.autoDesc')}
                      </div>
                    </div>
                    <div className="settings-backup-primary-actions">
                      <label className="switch" aria-label={t('settings.transfer.backup.autoTitle')}>
                        <input
                          type="checkbox"
                          checked={backupSettings?.enabled ?? true}
                          onChange={(event) => {
                            void handleBackupEnabledChange(event.target.checked);
                          }}
                          disabled={backupControlsDisabled || !backupSettings}
                        />
                        <span className="slider" />
                      </label>
                      <button
                        className="btn btn-secondary"
                        onClick={() => {
                          void handleRunBackupNow();
                        }}
                        disabled={backupControlsDisabled || !backupSettings}
                      >
                        {backupRunning ? (
                          <RefreshCw size={16} className="loading-spinner" />
                        ) : (
                          <Download size={16} />
                        )}
                        {backupRunning
                          ? t('settings.transfer.backup.running')
                          : t('settings.transfer.backup.runNow')}
                      </button>
                    </div>
                  </div>
                  <div className="settings-backup-inline-meta">
                    {backupLoading && !backupSettings
                      ? t('common.loading')
                      : `${backupSettings?.enabled
                          ? t('settings.transfer.backup.statusEnabled')
                          : t('settings.transfer.backup.statusDisabled')} · ${t(
                          'settings.transfer.backup.lastRunLabel',
                          {
                            time: formatBackupTime(backupSettings?.last_backup_at),
                          },
                        )}`}
                  </div>
                </div>

                <div className="settings-backup-manager-grid">
                  <div className="settings-backup-manager-card">
                    <div className="settings-backup-manager-title">
                      {t('settings.transfer.backup.typeTitle')}
                    </div>
                    <div className="settings-backup-manager-desc">
                      {t('settings.transfer.backup.typeDesc')}
                    </div>
                    <select
                      className="settings-select"
                      value={backupMode}
                      onChange={(event) => {
                        void handleBackupModeChange(event.target.value as AutoBackupMode);
                      }}
                      disabled={backupControlsDisabled || !backupSettings}
                    >
                      <option value="full">{t('settings.transfer.backup.typeFull')}</option>
                      <option value="accounts">{t('settings.transfer.backup.typeAccounts')}</option>
                      <option value="config">{t('settings.transfer.backup.typeConfig')}</option>
                    </select>
                  </div>

                  <div className="settings-backup-manager-card">
                    <div className="settings-backup-manager-title">
                      {t('settings.transfer.backup.retentionTitle')}
                    </div>
                    <div className="settings-backup-manager-desc">
                      {t('settings.transfer.backup.retentionDesc')}
                    </div>
                    <div className="settings-inline-input settings-backup-retention-input">
                      <input
                        type="number"
                        min={1}
                        max={365}
                        className="settings-select settings-select--input-mode settings-select--with-unit"
                        value={backupRetentionInput}
                        onChange={(event) =>
                          setBackupRetentionInput(event.target.value.replace(/[^\d]/g, ''))
                        }
                        onBlur={() => {
                          void commitBackupRetentionDays(backupRetentionInput);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            void commitBackupRetentionDays(backupRetentionInput);
                          }
                        }}
                        disabled={backupControlsDisabled || !backupSettings}
                      />
                      <span className="settings-input-unit">
                        {t('settings.transfer.backup.retentionUnit')}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="settings-backup-manager-card">
                  <div className="settings-backup-manager-head">
                    <div className="settings-backup-manager-copy">
                      <div className="settings-backup-manager-title">
                        {t('settings.transfer.backup.directoryTitle')}
                      </div>
                      <div className="settings-backup-manager-desc">
                        {t('settings.transfer.backup.directoryDesc')}
                      </div>
                    </div>
                    <button
                      className="btn btn-secondary"
                      onClick={() => {
                        void handleOpenBackupDir();
                      }}
                      disabled={backupControlsDisabled}
                    >
                      <FolderOpen size={16} />
                      {t('settings.transfer.backup.openFolder')}
                    </button>
                  </div>
                  <div className="settings-backup-path">{backupSettings?.directory_path ?? '-'}</div>
                </div>

                <div className="settings-backup-manager-card">
                  <div className="settings-backup-manager-title">
                    {t('settings.transfer.backup.listTitle')}
                  </div>
                  <div className="settings-backup-manager-desc">
                    {t('settings.transfer.backup.listDesc')}
                  </div>

                  {backupPlatformOptions.length > 0 && (
                    <div className="settings-backup-platform-filter">
                      <span>{t('settings.transfer.backup.platformFilterLabel')}</span>
                      <select
                        className="settings-select"
                        value={backupPlatformFilter}
                        onChange={(event) =>
                          setBackupPlatformFilter(event.target.value as PlatformId | 'all')
                        }
                        disabled={backupControlsDisabled}
                      >
                        <option value="all">{t('settings.transfer.backup.platformFilterAll')}</option>
                        {backupPlatformOptions.map((platform) => (
                          <option key={platform} value={platform}>
                            {getPlatformLabel(platform, t)}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="settings-backup-list-wrap">
                    {backupLoading ? (
                      <div className="settings-backup-empty">
                        <RefreshCw size={16} className="loading-spinner" />
                        <span>{t('common.loading')}</span>
                      </div>
                    ) : backupFiles.length === 0 ? (
                      <div className="settings-backup-empty">
                        <div className="settings-backup-empty-title">
                          {t('settings.transfer.backup.emptyTitle')}
                        </div>
                        <div className="settings-backup-empty-desc">
                          {t('settings.transfer.backup.emptyDesc')}
                        </div>
                      </div>
                    ) : visibleBackupFiles.length === 0 ? (
                      <div className="settings-backup-empty">
                        <div className="settings-backup-empty-title">
                          {t('settings.transfer.backup.platformEmptyTitle')}
                        </div>
                        <div className="settings-backup-empty-desc">
                          {t('settings.transfer.backup.platformEmptyDesc')}
                        </div>
                      </div>
                    ) : (
                      <div className="settings-backup-list">
                        {visibleBackupFiles.map((file) => {
                          const meta = parseManagedBackupMeta(file.file_name);
                          const isDeleting = backupDeletingFile === file.file_name;
                          const isImportingBackup = backupImportingFile === file.file_name;
                          const platformEntries = normalizeAutoBackupPlatforms(file.platforms);
                          const archiveFileName = file.archive_file_name ?? (
                            file.file_kind === 'zip' ? file.file_name : null
                          );
                          const isDownloadingJson = backupDownloadingFile === `${file.file_name}:json`;
                          const isDownloadingZip = archiveFileName
                            ? backupDownloadingFile === `${archiveFileName}:zip`
                            : false;
                          return (
                            <div key={file.file_name} className="settings-backup-item">
                              <div className="settings-backup-item-head">
                                <div className="settings-backup-item-name">{file.file_name}</div>
                                <div className="settings-backup-item-tags">
                                  <span className="settings-backup-tag">
                                    {getBackupSourceLabel(meta.trigger)}
                                  </span>
                                  <span className="settings-backup-tag">
                                    {getBackupModeLabel(meta.mode)}
                                  </span>
                                  {archiveFileName && (
                                    <span className="settings-backup-tag">
                                      {t('settings.transfer.backup.archiveTag')}
                                    </span>
                                  )}
                                </div>
                              </div>
                              <div className="settings-backup-item-meta">
                                <span>
                                  {t('settings.transfer.backup.fileTime', {
                                    time: formatBackupTime(file.modified_at_ms),
                                  })}
                                </span>
                                <span>
                                  {t('settings.transfer.backup.fileSize', {
                                    size: formatFileSize(file.size_bytes),
                                  })}
                                </span>
                                {file.archive_size_bytes ? (
                                  <span>
                                    {t('settings.transfer.backup.archiveSize', {
                                      size: formatFileSize(file.archive_size_bytes),
                                    })}
                                  </span>
                                ) : null}
                              </div>
                              {platformEntries.length > 0 && (
                                <div className="settings-backup-platforms">
                                  <div className="settings-backup-platforms-title">
                                    {t('settings.transfer.backup.platformsTitle')}
                                  </div>
                                  <div className="settings-backup-platform-list">
                                    {platformEntries.map((item) => {
                                      const isDownloadingPlatform =
                                        backupDownloadingPlatform === `${file.file_name}:${item.platform}`;
                                      return (
                                        <button
                                          key={item.platform}
                                          type="button"
                                          className="settings-backup-platform-pill"
                                          onClick={() => {
                                            void handleDownloadBackupPlatform(file.file_name, item.platform);
                                          }}
                                          disabled={backupControlsDisabled}
                                          title={t('settings.transfer.backup.platformDownloadAction')}
                                        >
                                          {isDownloadingPlatform ? (
                                            <RefreshCw size={13} className="loading-spinner" />
                                          ) : (
                                            <Download size={13} />
                                          )}
                                          <span>{getPlatformLabel(item.platform, t)}</span>
                                          <span className="settings-backup-platform-count">
                                            {item.account_count}
                                          </span>
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              )}
                              <div className="settings-backup-item-actions">
                                <button
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => {
                                    void handleDownloadBackupJson(file.file_name);
                                  }}
                                  disabled={backupControlsDisabled || isDeleting}
                                >
                                  {isDownloadingJson ? (
                                    <RefreshCw size={14} className="loading-spinner" />
                                  ) : (
                                    <Download size={14} />
                                  )}
                                  {t('settings.transfer.backup.downloadJsonAction')}
                                </button>
                                {archiveFileName && (
                                  <button
                                    className="btn btn-secondary btn-sm"
                                    onClick={() => {
                                      void handleDownloadBackupZip(archiveFileName);
                                    }}
                                    disabled={backupControlsDisabled || isDeleting}
                                  >
                                    {isDownloadingZip ? (
                                      <RefreshCw size={14} className="loading-spinner" />
                                    ) : (
                                      <Archive size={14} />
                                    )}
                                    {t('settings.transfer.backup.downloadZipAction')}
                                  </button>
                                )}
                                <button
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => {
                                    void handleImportBackup(file.file_name);
                                  }}
                                  disabled={backupControlsDisabled || isDeleting || importNeedsRetry || clearingCheckpoint}
                                >
                                  {isImportingBackup ? (
                                    <RefreshCw size={14} className="loading-spinner" />
                                  ) : (
                                    <FolderOpen size={14} />
                                  )}
                                  {t('settings.transfer.backup.importAction')}
                                </button>
                                <button
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => {
                                    void handleDeleteBackup(file.file_name);
                                  }}
                                  disabled={backupControlsDisabled || isImportingBackup}
                                >
                                  {isDeleting ? (
                                    <RefreshCw size={14} className="loading-spinner" />
                                  ) : (
                                    <Trash2 size={14} />
                                  )}
                                  {t('settings.transfer.backup.deleteAction')}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                <div className="settings-transfer-modal-actions">
                  <button
                    className="btn btn-secondary"
                    onClick={closeBackupManagerModal}
                    disabled={backupControlsDisabled}
                  >
                    {t('common.close')}
                  </button>
                </div>
              </div>
            </div>
          </div>,
        )}

      {exportModal.showModal &&
        renderToBody(
          <ExportJsonModal
            isOpen={exportModal.showModal}
            title={`${t('common.shared.export.title')} JSON`}
            jsonContent={exportModal.jsonContent}
            hidden={exportModal.hidden}
            copied={exportModal.copied}
            saving={exportModal.saving}
            savedPath={exportModal.savedPath}
            canOpenSavedDirectory={exportModal.canOpenSavedDirectory}
            pathCopied={exportModal.pathCopied}
            onClose={exportModal.closeModal}
            onToggleHidden={exportModal.toggleHidden}
            onCopyJson={exportModal.copyJson}
            onSaveJson={exportModal.saveJson}
            onOpenSavedDirectory={exportModal.openSavedDirectory}
            onCopySavedPath={exportModal.copySavedPath}
          />,
        )}
    </>
  );
}
