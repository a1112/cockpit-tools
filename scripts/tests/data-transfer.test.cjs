const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { createContext, Script } = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '../..');
const sourceEntry = path.join(root, 'src/services/dataTransferService.ts');
const both = { includeAccounts: true, includeConfig: true };
const accountSchema = 'cockpit-tools.account-transfer';
const transferSchema = 'cockpit-tools.data-transfer';
const platformsWithInstances = [
  'antigravity', 'codex', 'github-copilot', 'windsurf', 'kiro', 'cursor',
  'gemini', 'codebuddy', 'codebuddy_cn', 'qoder', 'trae', 'workbuddy',
];
const otherAccountPlatforms = [
  'github-copilot', 'windsurf', 'kiro', 'cursor', 'gemini', 'codebuddy',
  'codebuddy_cn', 'qoder', 'trae', 'workbuddy',
];
const compiledModules = new Map();
const plain = (value) => JSON.parse(JSON.stringify(value));

function loadTransferService(invoke, localStorage) {
  const context = createContext({
    console,
    Event,
    CustomEvent: class extends Event {
      constructor(name, { detail }) {
        super(name);
        this.detail = detail;
      }
    },
    window: new EventTarget(),
    localStorage,
  });
  const modules = new Map();
  function load(filename) {
    if (modules.has(filename)) return modules.get(filename).exports;
    if (!compiledModules.has(filename)) {
      const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        fileName: filename,
        compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
      });
      compiledModules.set(filename, new Script(`(function(exports, require) { ${outputText}\n })`, { filename }));
    }
    const loaded = { exports: {} };
    modules.set(filename, loaded);
    compiledModules.get(filename).runInContext(context)(loaded.exports, (id) => {
      if (id === '@tauri-apps/api/core') return { invoke };
      assert.ok(id.startsWith('.'), `unexpected dependency ${id}`);
      return load(path.resolve(path.dirname(filename), `${id}.ts`));
    });
    return loaded.exports;
  }
  return { ...load(sourceEntry), ...load(path.join(path.dirname(sourceEntry), 'dataTransferCheckpoint.ts')) };
}

function fullFixture() {
  const antigravityRef = { platform: 'antigravity', email: 'alpha@example.invalid' };
  const lostCodexRef = { platform: 'codex', email: 'missing@example.invalid' };
  const otherAccounts = Object.fromEntries(otherAccountPlatforms.map((platform) => [
    platform, [{ id: `${platform}-fixture`, email: `${platform}@example.invalid`, access_token: 'fixture-access' }],
  ]));
  otherAccounts.cursor = { accounts: [...otherAccounts.cursor, { id: 'cursor-second', access_token: 'fixture-cursor' }] };
  return {
    schema: transferSchema,
    version: 1,
    accounts: {
      schema: accountSchema,
      version: 1,
      platforms: {
        antigravity: {
          account_count: 2,
          exported_data: [
            { email: 'alpha@example.invalid', refresh_token: 'fabricated-a' },
            { email: 'beta@example.invalid', refresh_token: 'fabricated-b' },
          ],
        },
        codex: [{ id: 'codex-fixture', email: 'codex@example.invalid', tokens: { access_token: 'fixture-codex' } }],
        zed: {
          account_count: 2,
          exported_data: {
            version: '1.0',
            current_account_id: 'zed-second',
            accounts: [{ id: 'zed-first', access_token: 'fixture-zed-first' },
              { id: 'zed-second', access_token: 'fixture-zed-second' }],
          },
        },
        ...otherAccounts,
      },
    },
    config: {
      user_config: { app_auto_launch_enabled: true, auto_switch_selected_account_refs: [antigravityRef] },
      group_settings: { groupMappings: {}, groupNames: {}, groupOrder: [] },
      account_groups: [{ id: 'test-group', name: 'Fixture', createdAt: 1, accountRefs: [antigravityRef] }],
      codex_account_groups: [],
      codex_model_providers: [],
      instance_stores: Object.fromEntries(platformsWithInstances.map((platform) => [platform, {
        defaultSettings: { followLocalAccount: false, extraArgs: '' },
        instances: [],
      }])),
      antigravity_wakeup: { enabled: false, tasks: [], official_ls_version_mode: 'lt_1_21_6' },
      codex_wakeup: {
        enabled: true,
        tasks: [{
          id: 'fixture-task', name: 'Fixture', enabled: true, account_refs: [lostCodexRef],
          schedule: { kind: 'daily', daily_time: '09:00' }, created_at: 1, updated_at: 1,
        }],
        model_presets: [],
        runtime: { codex_cli_path: '/fixture/codex', node_path: '/fixture/node' },
      },
      current_account_refresh_minutes: { codex: 7 },
    },
  };
}

const accountWrites = [
  'import_from_json:alpha', 'import_from_json:beta', 'import_codex_from_json:codex-fixture',
  'import_zed_from_json:zed-first', 'import_zed_from_json:zed-second', 'data_transfer_restore_zed_selection',
  ...otherAccountPlatforms.flatMap((platform) => {
    const command = `import_${platform.replace('-', '_')}_from_json`;
    const first = `${command}:${platform}-fixture`;
    return platform === 'cursor' ? [first, `${command}:cursor-second`] : [first];
  }),
];
const totalAccounts = accountWrites.length - 1; // Zed's selection write is an index setting.
const configWrites = [
  'data_transfer_apply_user_config', 'data_transfer_apply_auto_launch', 'save_group_settings',
  'save_account_groups', 'save_codex_account_groups', 'save_codex_model_providers',
  ...platformsWithInstances.map((platform) => `data_transfer_replace_instance_store:${platform}`),
  'storage:agtools.wakeup.enabled', 'storage:agtools.wakeup.tasks', 'wakeup_sync_state',
  'storage:agtools.wakeup.official_ls_version_mode', 'codex_wakeup_update_runtime_config',
  'codex_wakeup_save_state', 'storage:agtools.current_account_refresh_minutes.v1',
];
const allWrites = [...accountWrites, ...configWrites];

function fakeStore() {
  const attempted = [];
  const committed = [];
  const values = new Map();
  const accounts = new Map();
  const checkpoints = [];
  let checkpoint = null;
  let checkpointFault;
  let failing;
  let losing;
  let nextImportEmpty = false;

  function write(name, value, apply = () => {}) {
    attempted.push(name);
    if (name === failing) {
      failing = undefined;
      throw new Error(`fixture failure at ${name}`);
    }
    committed.push(name);
    values.set(name, value);
    apply();
    if (name === losing) {
      losing = undefined;
      throw new Error(`fixture reply lost after ${name}`);
    }
  }

  async function invoke(command, incoming) {
    const args = incoming === undefined ? undefined : plain(incoming);
    if (command === 'data_transfer_import_digest') return createHash('sha256').update(args.content).digest('hex');
    if (command === 'data_transfer_get_import_checkpoint') return plain(checkpoint);
    if (command === 'data_transfer_set_import_checkpoint') {
      assert.deepEqual(args.expected, checkpoint);
      const loseReply = checkpointFault?.(checkpoint, args.checkpoint);
      checkpoint = args.checkpoint;
      checkpoints.push(checkpoint);
      if (loseReply) throw new Error('fixture checkpoint reply lost');
      return;
    }
    if (command.startsWith('list_')) {
      if (failing === command) {
        failing = undefined;
        throw new Error('fixture registry failure');
      }
      return accounts.get(command) ?? [];
    }
    if (command.startsWith('export_')) {
      const list = command.replace(/^export_/, 'list_');
      const records = (accounts.get(list) ?? []).filter((record) => args.accountIds.includes(record.id));
      if (command === 'export_accounts') {
        return JSON.stringify(records.map(({ email, refresh_token }) => ({ email, refresh_token })));
      }
      if (command === 'export_zed_accounts') {
        return JSON.stringify({ version: '1.0', accounts: records });
      }
      return JSON.stringify(records);
    }
    if (command.startsWith('import_')) {
      const body = JSON.parse(args.jsonContent);
      const batch = Array.isArray(body) ? body : body.accounts ?? body.items ?? [body];
      assert.equal(batch.length, 1, 'native batch must contain one record');
      const account = { ...batch[0], id: batch[0].id ?? batch[0].email.split('@')[0] };
      if (nextImportEmpty) {
        nextImportEmpty = false;
        return [];
      }
      const list = command.replace(/^import_/, 'list_').replace(/_from_json$/, '_accounts');
      const listCommand = command === 'import_from_json' ? 'list_accounts' : list;
      write(`${command}:${account.id}`, body, () => {
        const prior = (accounts.get(listCommand) ?? []).filter((item) => item.id !== account.id);
        accounts.set(listCommand, [...prior, account]);
      });
      return [account];
    }
    if (failing === command && !allWrites.includes(command)) {
      failing = undefined;
      throw new Error(`fixture read failure at ${command}`);
    }
    switch (command) {
      case 'wakeup_set_official_ls_version_mode':
        values.set(command, args.mode);
        return;
      case 'data_transfer_user_config_matches':
        return JSON.stringify(args.config) === JSON.stringify(values.get('data_transfer_apply_user_config')?.config);
      case 'data_transfer_instance_store_matches':
        return JSON.stringify(args.store) === JSON.stringify(values.get(`data_transfer_replace_instance_store:${args.platform}`)?.store);
      case 'data_transfer_get_auto_launch':
        return values.get('data_transfer_apply_auto_launch')?.enabled ?? false;
      case 'data_transfer_get_zed_selection':
        return values.get('data_transfer_restore_zed_selection')?.accountId ?? null;
      case 'load_account_groups':
      case 'load_codex_account_groups':
      case 'load_codex_model_providers':
        return values.get(command.replace(/^load_/, 'save_'))?.data ?? '[{"id":"previous"}]';
      case 'data_transfer_read_config_store': {
        const stages = {
          modelGroups: 'save_group_settings', antigravityScheduler: 'wakeup_sync_state',
          codexRuntime: 'codex_wakeup_update_runtime_config', codexTasks: 'codex_wakeup_save_state',
        };
        assert.ok(stages[args.stage], `unexpected durable config stage ${args.stage}`);
        return values.get(stages[args.stage]) ?? null;
      }
    }
    const key = command === 'data_transfer_replace_instance_store' ? `${command}:${args.platform}` : command;
    assert.ok(allWrites.includes(key), `unexpected IPC ${command}`);
    write(key, args);
    if (command === 'data_transfer_apply_user_config') return true;
    if (command === 'codex_wakeup_update_runtime_config') return { available: true };
    if (command === 'codex_wakeup_save_state') return { enabled: args.enabled, tasks: [] };
  }

  const localStorage = {
    setItem: (key, value) => write(`storage:${key}`, value),
    getItem: (key) => values.get(`storage:${key}`) ?? null,
  };
  return {
    attempted, committed, values, accounts, checkpoints,
    ...loadTransferService(invoke, localStorage),
    restart: () => loadTransferService(invoke, localStorage),
    failAt: (name) => { failing = name; },
    loseAt: (name) => { losing = name; },
    faultCheckpoint: (fault) => { checkpointFault = fault; },
    checkpoint: () => plain(checkpoint),
    emptyNextImport: () => { nextImportEmpty = true; },
  };
}

async function resumeUnwritten(session) {
  const result = await session.run();
  return session.getSnapshot().review ? session.run('notApplied') : result;
}

test('the full backup resumes after every account and configuration write boundary', async (t) => {
  for (const [index, boundary] of allWrites.entries()) {
    await t.test(boundary, async () => {
      const storage = fakeStore();
      storage.failAt(boundary);
      const session = storage.createDataTransferImport(JSON.stringify(fullFixture()), both);
      const first = await session.run();
      const paused = session.getSnapshot();
      assert.equal(first.incomplete, true);
      assert.equal(paused.running, false);
      assert.deepEqual(storage.committed, allWrites.slice(0, index));
      if (index < accountWrites.length) {
        assert.equal(first.account_result.platform_failed_count, 1);
        assert.ok(paused.config.every((receipt) => receipt.status === 'pending'));
      } else {
        assert.equal(first.imported_account_count, totalAccounts);
        assert.equal(first.config_result.applied, false);
        const failed = paused.config.findIndex((receipt) => receipt.status === 'failed');
        assert.equal(failed, index - accountWrites.length + 1); // configuration preparation is read-only
        assert.match(paused.config[failed].error, /fixture failure/);
        assert.ok(paused.config.slice(0, failed).every((receipt) => receipt.status === 'success'));
        assert.ok(paused.config.slice(failed + 1).every((receipt) => receipt.status === 'pending'));
      }

      const resumed = await resumeUnwritten(session);
      assert.equal(resumed.incomplete, false);
      assert.equal(resumed.imported_account_count, totalAccounts);
      assert.equal(resumed.config_result.applied, true);
      assert.equal(resumed.config_result.needs_restart, true);
      assert.equal(resumed.config_result.unresolved_account_ref_count, 1);
      assert.equal(resumed.config_result.disabled_task_count, 1);
      assert.deepEqual(storage.attempted, [...allWrites.slice(0, index), boundary, ...allWrites.slice(index)]);
      assert.deepEqual(storage.committed, allWrites);
      assert.equal(storage.values.get('data_transfer_restore_zed_selection').accountId, 'zed-second');
      assert.equal(storage.values.get('data_transfer_apply_user_config').config.auto_switch_selected_account_ids[0], 'alpha');
      assert.equal(storage.values.get('data_transfer_apply_auto_launch').enabled, true);
      assert.equal(storage.values.get('wakeup_sync_state').requirePersistence, true);
      assert.equal(storage.values.get('wakeup_sync_state').runStartupTasks, false);
      assert.equal(storage.values.get('codex_wakeup_save_state').tasks[0].enabled, false);
      assert.equal(JSON.parse(storage.values.get('storage:agtools.current_account_refresh_minutes.v1')).codex, 7);
      assert.equal(await session.run(), resumed);
      assert.deepEqual(storage.committed, allWrites);
    });
  }
});

test('a configuration preparation error retains account receipts without writing any settings', async () => {
  const storage = fakeStore();
  storage.failAt('list_accounts');
  const session = storage.createDataTransferImport(JSON.stringify(fullFixture()), both);
  const first = await session.run();
  assert.equal(first.incomplete, true);
  assert.equal(first.imported_account_count, totalAccounts);
  assert.equal(session.getSnapshot().config[0].status, 'failed');
  assert.deepEqual(storage.committed, accountWrites);
  const restored = await session.run();
  assert.equal(restored.incomplete, false);
  assert.deepEqual(storage.committed, allWrites);
});

test('duplicate clicks share one attempt and successful receipts remain immutable on retry', async () => {
  const storage = fakeStore();
  storage.failAt('import_from_json:beta');
  const session = storage.createDataTransferImport(JSON.stringify(fullFixture()), both);
  const snapshots = [];
  const unsubscribe = session.subscribe(() => snapshots.push(session.getSnapshot()));
  const pending = session.run();
  assert.equal(session.run(), pending);
  await pending;
  const paused = session.getSnapshot();
  assert.equal(paused.accounts.details[0].imported_count, 1);
  assert.equal(paused.accounts.details[0].status, 'failed');
  assert.ok(snapshots.some((snapshot) => snapshot.running));
  unsubscribe();
  await resumeUnwritten(session);
  assert.equal(paused.accounts.details[0].imported_count, 1);
  assert.equal(paused.accounts.details[0].status, 'failed');
  assert.deepEqual(storage.committed, allWrites);
});

test('older raw account arrays and account-only bundles use the same resumable import', async () => {
  for (const format of ['legacy_account_json', 'account_bundle']) {
    const storage = fakeStore();
    storage.failAt('import_from_json:beta');
    const { accounts } = fullFixture();
    const records = accounts.platforms.antigravity.exported_data;
    const source = format === 'legacy_account_json'
      ? records
      : { ...accounts, platforms: { antigravity: records } };
    const session = storage.createDataTransferImport(JSON.stringify(source), both);
    const first = await session.run();
    assert.equal(first.detected_format, format);
    assert.equal(first.imported_account_count, 1);
    assert.equal(first.warnings[0], 'config_section_missing');
    assert.equal((await resumeUnwritten(session)).imported_account_count, 2);
    assert.deepEqual(storage.committed, accountWrites.slice(0, 2));
  }
});

test('configuration-only selection skips accounts and empty account receipts remain retryable', async () => {
  const configOnly = fakeStore();
  const bundle = fullFixture();
  const restore = configOnly.createDataTransferImport(JSON.stringify(bundle), { includeConfig: true });
  assert.equal((await restore.run()).config_result.applied, true);
  assert.deepEqual(configOnly.committed, configWrites);

  const accountsOnly = fakeStore();
  accountsOnly.emptyNextImport();
  const session = accountsOnly.createDataTransferImport(JSON.stringify(bundle.accounts), { includeAccounts: true });
  assert.equal((await session.run()).incomplete, true);
  assert.equal(session.getSnapshot().accounts.details[0].error, 'no_accounts_imported');
  assert.equal((await resumeUnwritten(session)).imported_account_count, totalAccounts);
  assert.deepEqual(accountsOnly.committed, accountWrites);
});

test('a standalone Zed export retries its saved selection without reimporting the accounts', async () => {
  const storage = fakeStore();
  const source = { version: '1.0', current_account_id: 'zed_first', accounts: [{ id: 'zed_first' }] };
  const session = storage.createDataTransferImport(JSON.stringify(source), { includeAccounts: true });
  storage.failAt('data_transfer_restore_zed_selection');
  const paused = await session.run();
  assert.equal(paused.legacy_account_platform, 'zed');
  assert.equal(paused.incomplete, true);
  assert.equal(paused.imported_account_count, 1);
  assert.equal((await session.run()).incomplete, false);
  assert.deepEqual(storage.committed, ['import_zed_from_json:zed_first', 'data_transfer_restore_zed_selection']);
});

test('repeated errors at one step leave earlier receipts and pending operations intact', async () => {
  const storage = fakeStore();
  const bundle = fullFixture();
  assert.throws(() => storage.createDataTransferImport(JSON.stringify({ ...bundle, version: 99 }), both), /invalid_bundle_version/);
  assert.deepEqual(storage.attempted, []);
  const session = storage.createDataTransferImport(JSON.stringify(bundle), both);
  const boundary = 'save_group_settings';
  const index = allWrites.indexOf(boundary);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    storage.failAt(boundary);
    assert.equal((await session.run()).incomplete, true);
    assert.deepEqual(storage.committed, allWrites.slice(0, index));
  }
  assert.equal((await session.run()).incomplete, false);
  assert.deepEqual(storage.attempted, [...allWrites.slice(0, index), boundary, boundary, ...allWrites.slice(index)]);
});

test('a new session reads persisted results after the response is lost at every write boundary', async (t) => {
  for (const [index, boundary] of allWrites.entries()) {
    await t.test(boundary, async () => {
      const storage = fakeStore();
      const original = JSON.stringify(fullFixture());
      storage.loseAt(boundary);
      const beforeExit = storage.createDataTransferImport(original, both);
      assert.equal((await beforeExit.run()).incomplete, true);
      assert.deepEqual(storage.committed, allWrites.slice(0, index + 1));
      assert.ok(storage.checkpoint().pending);
      assert.equal(Object.keys(storage.checkpoint().completed).length, index);

      const afterExit = storage.restart().createDataTransferImport(original, both);
      const result = await afterExit.run();
      assert.equal(result.incomplete, false);
      assert.equal(result.imported_account_count, totalAccounts);
      assert.equal(afterExit.getSnapshot().review, null);
      assert.deepEqual(storage.committed, allWrites);
      assert.deepEqual(storage.attempted, allWrites);
      assert.equal(storage.checkpoint().finished, true);
      assert.equal(storage.checkpoint().pending, null);
    });
  }
});

test('after restart the same input and section selection are required, with no source data in any checkpoint', async () => {
  const storage = fakeStore();
  const original = `\n${JSON.stringify(fullFixture())}\n`;
  storage.failAt('import_from_json:beta');
  assert.equal((await storage.createDataTransferImport(original, both).run()).incomplete, true);
  const { createDataTransferImport } = storage.restart();
  await assert.rejects(createDataTransferImport(original.trim(), both).run(), /transfer_source_mismatch/);
  await assert.rejects(createDataTransferImport(original, { includeAccounts: true }).run(), /transfer_source_mismatch/);
  assert.deepEqual(storage.attempted, accountWrites.slice(0, 2));
  const resumed = createDataTransferImport(original, both);
  assert.equal((await resumed.run()).incomplete, true);
  assert.deepEqual(plain(resumed.getSnapshot().review), { kind: 'account', platform: 'antigravity', position: 2 });
  assert.deepEqual(storage.attempted, accountWrites.slice(0, 2));
  assert.equal((await resumed.run('notApplied')).incomplete, false);
  for (const checkpoint of storage.checkpoints) {
    const metadata = JSON.stringify(checkpoint);
    assert.deepEqual(Object.keys(checkpoint).sort(), ['completed', 'digest', 'finished', 'includeAccounts',
      'includeConfig', 'pending', 'revision', 'version']);
    assert.equal(checkpoint.digest, createHash('sha256').update(original).digest('hex'));
    assert.doesNotMatch(metadata, /example\.invalid|fabricated|fixture-codex|zed-second|fixture\/|accountId|token|config_error/i);
  }
  const completed = storage.restart().createDataTransferImport(original, both);
  assert.equal((await completed.run()).imported_account_count, totalAccounts);
  assert.deepEqual(storage.committed, allWrites);
});

test('a matching stable ID with rotated credentials waits for a human decision before advancing', async () => {
  const storage = fakeStore();
  const original = JSON.stringify(fullFixture());
  const codex = 'import_codex_from_json:codex-fixture';
  storage.loseAt(codex);
  assert.equal((await storage.createDataTransferImport(original, both).run()).incomplete, true);
  storage.accounts.get('list_codex_accounts')[0].tokens.access_token = 'fixture-rotated';
  const recovered = storage.restart().createDataTransferImport(original, both);
  assert.equal((await recovered.run()).incomplete, true);
  assert.deepEqual(plain(recovered.getSnapshot().review), { kind: 'account', platform: 'codex', position: 1 });
  assert.equal((await recovered.run()).incomplete, true);
  assert.deepEqual(storage.attempted, accountWrites.slice(0, 3));
  assert.equal((await recovered.run('applied')).incomplete, false);
  assert.deepEqual(storage.committed, allWrites);
  assert.equal(storage.accounts.get('list_codex_accounts')[0].tokens.access_token, 'fixture-rotated');
});

test('a readback error requires verification even for a configuration setter', async () => {
  const storage = fakeStore();
  const original = JSON.stringify(fullFixture());
  storage.loseAt('data_transfer_apply_auto_launch');
  assert.equal((await storage.createDataTransferImport(original, both).run()).incomplete, true);
  storage.failAt('data_transfer_get_auto_launch');
  const recovered = storage.restart().createDataTransferImport(original, both);
  assert.equal((await recovered.run()).incomplete, true);
  assert.deepEqual(plain(recovered.getSnapshot().review), { kind: 'config', step: 'autoLaunch' });
  assert.deepEqual(storage.attempted, [...accountWrites, ...configWrites.slice(0, 2)]);
  assert.equal((await recovered.run()).incomplete, false); // A second read proves that it was applied.
  assert.deepEqual(storage.committed, allWrites);
});

test('an unconfirmed journal write never allows the account adapter to run', async () => {
  const storage = fakeStore();
  const original = JSON.stringify(fullFixture());
  storage.faultCheckpoint((previous, next) => !previous?.pending && !!next?.pending);
  const beforeExit = storage.createDataTransferImport(original, both);
  assert.equal((await beforeExit.run()).incomplete, true);
  assert.deepEqual(storage.attempted, []);
  assert.equal(storage.checkpoint().pending, 'account:antigravity:1');
  storage.faultCheckpoint(undefined);
  const recovered = storage.restart().createDataTransferImport(original, both);
  assert.equal((await recovered.run()).incomplete, true);
  assert.deepEqual(storage.attempted, []);
  assert.equal((await recovered.run('notApplied')).incomplete, false);
  assert.deepEqual(storage.committed, allWrites);
});

test('a lost checkpoint completion response is recovered from the durable receipt', async () => {
  const storage = fakeStore();
  const original = JSON.stringify(fullFixture());
  storage.faultCheckpoint((previous, next) => previous?.pending === 'account:antigravity:2' && !next?.pending);
  const beforeExit = storage.createDataTransferImport(original, both);
  assert.equal((await beforeExit.run()).incomplete, true);
  assert.deepEqual(storage.attempted, accountWrites.slice(0, 2));
  assert.equal(storage.checkpoint().completed['account:antigravity:2'], 1);
  const recovered = storage.restart().createDataTransferImport(original, both);
  assert.equal((await recovered.run()).incomplete, false);
  assert.deepEqual(storage.attempted, allWrites);
});

test('a finished import can recover its final receipt without reapplying the source', async () => {
  const storage = fakeStore();
  const original = JSON.stringify(fullFixture());
  storage.faultCheckpoint((previous, next) => !!next?.finished && !previous?.finished);
  await assert.rejects(storage.createDataTransferImport(original, both).run(), /fixture checkpoint reply lost/);
  assert.equal(storage.checkpoint().finished, true);
  const { createDataTransferImport, clearDataTransferCheckpoint } = storage.restart();
  assert.equal((await createDataTransferImport(original, both).run()).incomplete, false);
  assert.deepEqual(storage.attempted, allWrites);
  await clearDataTransferCheckpoint(storage.checkpoint());
  assert.equal(storage.checkpoint(), null);
});

test('a second session cannot start its own writes during an active attempt', async () => {
  const storage = fakeStore();
  const original = JSON.stringify(fullFixture());
  const active = storage.createDataTransferImport(original, both).run();
  await assert.rejects(storage.createDataTransferImport(original, both).run(), /transfer_import_busy/);
  assert.equal((await active).incomplete, false);
  assert.deepEqual(storage.attempted, allWrites);
});

test('startup defers wake-up persistence only while the import could leave browser preferences partial', async () => {
  const storage = fakeStore();
  const original = JSON.stringify(fullFixture());
  const session = storage.createDataTransferImport(original, both);
  assert.equal(await storage.shouldDeferWakeupStartupSync(), false);
  storage.failAt('save_group_settings');
  assert.equal((await session.run()).incomplete, true);
  assert.equal(await storage.shouldDeferWakeupStartupSync(), false);

  storage.loseAt('storage:agtools.wakeup.official_ls_version_mode');
  assert.equal((await session.run()).incomplete, true);
  const newProcess = storage.restart();
  assert.equal(await newProcess.shouldDeferWakeupStartupSync(), true);
  assert.equal(storage.values.has('wakeup_set_official_ls_version_mode'), false);
  assert.equal((await newProcess.createDataTransferImport(original, both).run()).incomplete, false);
  assert.equal(await newProcess.shouldDeferWakeupStartupSync(), false);
  assert.equal(storage.values.get('wakeup_set_official_ls_version_mode'), 'lt_1_21_6');
  assert.deepEqual(storage.committed, allWrites);
});

test('a native wake-up task run between restart and recovery does not cause schedule replacement', async () => {
  const storage = fakeStore();
  const bundle = fullFixture();
  bundle.config.antigravity_wakeup.tasks = [{ id: 'wakeup-fixture', name: 'fixture', enabled: false,
    lastRunAt: null, schedule: { repeatMode: 'daily', selectedAccountRefs: [] } }];
  const original = JSON.stringify(bundle);
  storage.loseAt('wakeup_sync_state');
  assert.equal((await storage.createDataTransferImport(original, both).run()).incomplete, true);
  storage.values.get('wakeup_sync_state').tasks[0].lastRunAt = 500;
  const resumed = storage.restart().createDataTransferImport(original, both);
  assert.equal((await resumed.run()).incomplete, false);
  assert.equal(storage.values.get('wakeup_sync_state').tasks[0].lastRunAt, 500);
  assert.deepEqual(storage.attempted, allWrites);
});
