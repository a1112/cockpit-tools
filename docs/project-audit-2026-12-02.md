# Cockpit Tools 全量审计

2026-12-02 核查本地 `main` 的 `424009aab89f`，应用版本 `0.23.4`。开始时工作树已有上轮 P3 验收笔记，其余路径干净。本轮改动均在当前工程。历史对比以浅克隆中可见的 `922bc94` 为边界，补丁范围包括 Vite/Tauri 开发端口、桌面窗口、资源监控和 Claude 兼容草案。三项账户端到端验收仍按上轮记录执行。 [上轮验收记录](p3-upstream-acceptance.md) · [应用版本](../package.json#L4)

目录包含 React/Vite 前端、Tauri 桌面应用、`cockpit-core`、`cockpit-cli` 和独立 Swift Package `MacosNativeMenuSwift`。Cargo 离线元数据识别到三个工作区成员，输出目录在仓库根目录 `target`，Git 索引中没有子模块。CLI、Core 和 Swift 目录已出现在可见合并基线中。同 HEAD 的目录外稀疏备份有本地删除标记，当前证据采用工作副本。 [Cargo 工作区](../Cargo.toml#L1) · [CLI](../crates/cockpit-cli/Cargo.toml) · [Core](../crates/cockpit-core/Cargo.toml) · [原生菜单](../src-tauri/native/macos-native-menu/Package.swift)

## 已处理并复测

| 优先级 | 模块与原问题 | 当前状态和证据 | 仍需条件 |
| --- | --- | --- | --- |
| P1 | Claude 草案的三个类型错误阻断所有前端预检 | 在全局平台表之外使用独立标题和本地选中账号，草案保留。原 `TS2322`×2 和 `TS2345`×1 已消失。锁定依赖下的完整 `npm run typecheck` 通过。合成存储用例确认现有平台继续发四条同步事件，独立草案仅更新本地状态。 [页面](../src/pages/ClaudeAccountsPage.tsx#L199) · [状态](../src/stores/useClaudeAccountStore.ts#L28) · [共享逻辑](../src/stores/createProviderAccountStore.ts#L265) | 独立于草案接入决策。PR 和远端分支仍使用各自的提交。 |
| P1 | 更新设置损坏导致更新检查和版本变更提示反复中断 | 历史 Windows 日志有 79 次 `get_update_settings` 和 1 次 `check_version_jump` 失败，合成坏文件复现旧错误。现在原子写入并保留损坏原件，优先恢复有效备份，无有效备份时关闭自动检查和安装。支持 UTF-8 BOM。隔离 Rust 检查通过 11 项，含恢复及原子写入。 [日志首处故障](../tauri-dev.out#L60) · [恢复逻辑](../src-tauri/src/modules/update_checker.rs#L344) | 用 Windows/macOS 制品验证更新 UI、签名清单和复启后的设置。 |
| P1 | Antigravity 唤醒页取消和结束清理调用缺少 Tauri 注册 | 前端在取消与 `finally` 调用的两个现有命令已注册。扫描 411 个字符串调用，未匹配的 12 个仅来自 Claude 草案。另核对 11 个实例平台模板生成的 99 个命令名均已注册。 [取消调用](../src/pages/WakeupTasksPage.tsx#L946) · [清理调用](../src/pages/WakeupTasksPage.tsx#L1539) · [命令表](../src-tauri/src/lib.rs#L401) | 安装版可用后验证点取消会终止已开始的测试，再次打开可重新运行。 |
| P2 | Codex 的新配置重复打印缺失索引警告 | 旧日志中有 42,734 条涉及索引缺失的记录。Desktop 和 Core 的文件样本确认空目录无需警告，损坏详情仍报警，有合法详情仍会重建索引。 [历史日志](../tauri-dev.out#L48) · [桌面端](../src-tauri/src/modules/codex_account.rs#L1504) · [Core](../crates/cockpit-core/src/modules/codex_account.rs#L1240) | 下次用新建 macOS/Windows 用户目录观察安装版重复刷新与日志量。 |
| P2 | CLI 把失败和未实现命令当作成功，邮箱参数直接交给按 ID 查找的底层 | CLI 对未知平台、损坏索引、切换失败及未实现操作返回非零。用户可以通过唯一的邮箱切换 Cursor/Gemini，同邮箱多账号时提示用 ID。CLI 入口用合成 Core 数据比较修改前后，8 个场景通过。 [命令入口](../crates/cockpit-cli/src/main.rs#L47) · [邮箱定位](../crates/cockpit-cli/src/main.rs#L149) | 工作区 CLI 原生二进制仍需完整依赖与隔离的 Cursor/Gemini 配置。 |
| P2 | 备份写入成功后，过期清理失败使整次备份被报成失败并漏记执行时间 | 备份写入后先登记成功时间。手动操作会显示已保存路径与清理错误，自动操作记录清理错误。合成样本验证清理失败、成功、跳过登记和写入失败四条路径。 [备份服务](../src/services/scheduledBackupService.ts#L243) · [设置反馈](../src/components/SettingsAccountTransferSection.tsx#L657) · [自动任务](../src/App.tsx#L1595) | 仍需安装版备份目录权限故障和归档恢复验证。 |
| P1 | 迁移中途失败只显示整体失败，进程退出或写入后丢回执会使下次导入重复写入 | 设置中的 JSON 文件、粘贴与备份恢复共用持久回执。重选来源核对摘要，跳过已确认写入。待确认写入优先读回存储，无法确认的步骤由用户核对。42 个写入边界分别验证了写前失败、写后丢回执两种情况，覆盖 13 个账号平台和 12 个实例配置。 [设置入口](../src/components/SettingsAccountTransferSection.tsx#L481) · [本地进度](../src-tauri/src/modules/data_transfer_checkpoint.rs#L139) · [丢回执用例](../scripts/tests/data-transfer.test.cjs#L416) | 各平台安装版和真实供应商账户另需实测。受限条件和恢复步骤见下方。 |
| P2 | 发布脚本和 Build Matrix 上传使用旧 `src-tauri/target` 路径，校验工具漏掉 Linux 安装包 | 六条 CI 上传路径和本地发布脚本改用工作区 `target`。合成 DMG 通过发布脚本 dry-run，`.dmg`、`.AppImage`、`.deb` 和 `.rpm` 四类文件均通过 `shasum -a 256 -c`。 [矩阵路径](../.github/workflows/build-matrix.yml#L54) · [校验脚本](../scripts/release/gen_checksums.cjs#L7) · [DMG 定位](../scripts/release/publish_github_release_and_cask.cjs#L187) | 托管矩阵需要可用的签名密钥、安装包和构建器，以确认真实上传。自定义构建目录可显式传入脚本。 |
| P2 | 发布预检和发布脚本忽略被信号终止的子进程 | 预检样本从成功、非零、终止分别返回 `0/1/0` 改为 `0/1/1`。发布脚本用假 `npm` 复现终止后仍暂存旧制品，修复后报 `SIGTERM` 并在暂存之前退出。 [预检](../scripts/release/preflight.cjs#L16) · [发布子进程](../scripts/release/publish_github_release_and_cask.cjs#L126) | 需在目标发布环境复验失败的构建和自动化状态。 |
| P2 | Release 发布工作可与 SHA256 清单上传并行，公众可能先看到缺少校验文件的 Release | 工作流依赖改为生成更新清单、上传 SHA256、公开 Release、更新 Cask。YAML 依赖检查通过。合成清单覆盖 15 个预期键和安装类型回退，缺少签名时退出非零。 [清单脚本](../scripts/release/build_merged_latest_json.cjs#L106) · [工作流](../.github/workflows/release.yml#L260) | 发布账号和制品就绪后验证公开下载、SHA256 与 Cask 同步。 |
| P2 | Windows 调试预处理仅识别旧下划线文件名，Cargo 当前二进制为 `cockpit-tools` | 为本工作区的两种 Windows Debug 文件名生成精确路径匹配。模拟 PowerShell 调用核对了筛选、路径和单引号转义，未启动进程。 [Cargo 元数据入口](../src-tauri/Cargo.toml#L1) · [启动准备](../scripts/prepare-tauri.cjs#L8) | Windows 实机用当前仓和另一工作区的调试进程验证筛选范围。 |
| P3 | 用户文档的 Gemini Quota/多实例、WorkBuddy 数量、Node 版本与发布入口已有偏差 | 双语 README 对齐 Pro/Flash、终端启动、多账号平台数和锁文件中的 Node 版本。发行文档指向仓内实际脚本和当前产物类型，补全 `cargo test --lib` 步骤。18 份语言文件的既有检查通过，每份 3,441 键。 [README](../README.md#L139) · [Vite 锁定版本](../package-lock.json#L3203) · [发布流程](release-process.md#L19) |

## 尚待处理的问题和条件

| 优先级 | 模块与证据 | 当前状态及可先做的工作 |
| --- | --- | --- |
| P1 | Codex 切号先写托管账号，再写官方 App 速度设置，速度写入报错时客户端可能已换号，默认实例与界面可能尚未同步。 [切换入口](../src-tauri/src/commands/codex.rs#L141) · [托管切换](../src-tauri/src/modules/codex_account.rs#L3315) · [速度文件](../src-tauri/src/modules/codex_speed.rs#L140) | 源码确认两个写入边界。可先用临时状态目录模拟后一步写失败并定义切换结果，复验需要匹配版本的官方客户端。 |
| P2 | Claude 仍是接入候选，服务层有 12 个未注册命令，主导航也没有入口。缓存 `origin/codex/claude-compatibility` 距共同基线有旧集成差异。 [导航入口](../src/App.tsx#L3163) · [Claude 服务](../src/services/claudeService.ts) · [后端草案](../src-tauri/src/commands/claude.rs) | 本轮处理构建阻断。启用前需要在当前基线上审计账号存储、当前账号解析、导出迁移和路由，再以授权 Claude 测试账户做读写回归。 |
| P2 | CLI 的 `quota`、Copilot 切换、无平台 `list`、结构化输出、`launch` 和 `config` 尚未完成，二进制当前名为 `cockpit-cli`。Core 虽与桌面访问近似的数据格式，GUI 无 Core 依赖，62 对同名 Rust 模块中有 39 对内容不同。 [CLI 设计待办](superpowers/specs/2026-04-16-cli-implementation-design.md#L21) · [CLI 子命令](../crates/cockpit-cli/src/main.rs#L13) · [GUI 依赖](../src-tauri/Cargo.toml#L17) | 可先以临时目录制作 Cursor/Gemini/Copilot 共用 I/O 样本，比较列表、索引、写入顺序与错误输出。设计中的共享业务逻辑和打包交付仍需分阶段迁移。 |
| P2 | MFA 记录与历史将可用于生成验证码的秘密写入 WebView `localStorage`，还会读取旧存储键。 [读取旧记录](../src/components/MfaVaultManager.tsx#L203) · [本地保存](../src/components/MfaVaultManager.tsx#L286) | 源码确认存储方式。可先用合成旧记录核对迁移与删除行为，跨平台安全存储、旧记录迁移和备份兼容需先确定交付策略。 |
| P2 | fork 的更新程序和仓内 Cask 仍指向 `jlcodes99/cockpit-tools`，而发布工作流按当前 GitHub 仓生成下载链接。 [更新源](../src-tauri/tauri.conf.json#L78) · [Cask 来源](../Casks/cockpit-tools.rb#L5) · [工作流仓名](../.github/workflows/release.yml#L222) | 未切换渠道。若决定发布 fork，先用现成签名制品验证更新源、Cask URL 和 release repo 三者一致。 |
| P2 | Antigravity 官方 LS 扩展对未知方法记录警告后返回空 `200`。 [行为](../src-tauri/src/modules/wakeup_gateway.rs#L1216) | 源码确认兼容兜底。先准备脱敏的请求方法与期望响应列表，实际版本的调用顺序和对空响应的处理需官方 LS 测试环境。 |
| P3 | macOS 菜单回退还调用过时的 `popUpMenu`。资源监控仅有进程树 CPU/内存/IO，GPU 字段当前为空。 [菜单回退](../src-tauri/native/macos-native-menu/Sources/MacosNativeMenuSwift/NativeMenuPopoverController.swift#L314) · [采样输出](../src-tauri/src/project_resource_monitor.rs#L97) | Swift 完整类型检查通过并提示一条废弃 API 警告，合成 JSON 解码确认选中账号回退与配额颜色。资源采样的两个现有测试在隔离模块中通过。实际菜单点击、浮卡显示、DWM/圆角及后台采样频率需桌面制品。 |
| P3 | 已提交的 `tauri-dev.out` 约 11 MB，主要记录早期 Windows 启动、无账号索引和损坏的更新设置。 [启动记录](../tauri-dev.out#L22) · [重复报错起点](../tauri-dev.out#L48) | 可新增短版故障复现记录，保留原始日志的来源。历史日志没有可验收的当前制品与账号流程回执。 |

## PR #1 启动窗口与几何恢复

远端开放 PR #1 当前 HEAD 为 `64266328ec3a69cbf3048c06d0446c5243cef1c0`，基线为 `424009aab89fc365f044f1da4de0999189ac59ef`。四个变更文件仅涉及 `lib.rs`、新增 `window_geometry.rs`、新增 `window_placement.rs` 和 Tauri 窗口配置。远端工作流与审阅均按提交核对。 [PR #1](https://github.com/a1112/cockpit-tools/pull/1) · [当前差异](https://github.com/a1112/cockpit-tools/pull/1/files)

| 优先级 | 归因 | 当前证据与建议 |
| --- | --- | --- |
| P1 | 真实基线代码问题，CI 归因与 Claude 构建阻断重复 | 当前 HEAD 的 Build Matrix Preflight 在第 7 步 Typecheck 退出 2，原始日志报 `ClaudeAccountsPage.tsx:202`、`useClaudeAccountStore.ts:33/35`。Checkout、Node 安装、依赖和 locales 均成功，矩阵构建因 Preflight 失败而跳过。三条诊断能在本地原基线复现，且文件未出现在 PR 差异中。本轮基线修复已通过完整前端检查。PR 需后续使用修复后的基线重跑。 [失败任务](https://github.com/a1112/cockpit-tools/actions/runs/38838577565/job/116773143566) |
| P1 | PR 自身 Windows 混合 DPI 时序回归，旧审阅指出的问题在当前 HEAD 仍存在 | 审阅来自旧 `a22d1fc`。当前 `window_placement.rs:140–162` 仍对 `ScaleFactorChanged` 立即调用 `snapshot()`、`apply()` 和 `save()`。锁定的 Tao `0.34.8` 先写新 DPI 并发事件，再调用 `SetWindowPos`。用旧物理 `1080×720` 除新比例 `2` 会得到 `540×360`，之后的布局可能被错误收缩或保存。应使用事件的 `new_inner_size`，或等后续 resize 再读写，并复验 Windows 100%↔200% 移动与重启恢复。 [当前事件处理](https://github.com/a1112/cockpit-tools/blob/64266328ec3a69cbf3048c06d0446c5243cef1c0/src-tauri/src/window_placement.rs#L137) · [旧审阅](https://github.com/a1112/cockpit-tools/pull/1#discussion_r4290134598) · [Cargo 锁定](../Cargo.lock#L5218) |
| P2 | 已验证的候选改动及平台条件 | 以当前 HEAD 的 `window_geometry.rs` 内容核对 blob `7114642c` 后，在临时目录用 `rustc --test` 跑通 8 项。覆盖紧凑默认、有效尺寸恢复、断开屏幕和尺寸约束。Windows/Linux 真实窗口、混合 DPI 时序和浮动卡仍需运行版。 [几何测试](https://github.com/a1112/cockpit-tools/blob/64266328ec3a69cbf3048c06d0446c5243cef1c0/src-tauri/src/window_geometry.rs#L107) |
| P3 | 基础设施、权限与旧记录 | 此次远端失败有编译诊断，未见 runner、权限或签名错误。CodeQL 的 Rust 与 JS/TS 两项均成功，旧审阅摘要仅覆盖 `a22d1fc`。缺少的是新基线上的矩阵运行和 Windows 混合 DPI 现场，现有结果只能作为对应检查的证据。 [CodeQL 当前运行](https://github.com/a1112/cockpit-tools/actions/runs/38838577578) · [旧审阅摘要](https://github.com/a1112/cockpit-tools/pull/1#issuecomment-6206301829) |

## 桌面入口和跨工程合同的实测条件

当前工作树已核对端口 `16030` 用于 Vite/Tauri 开发、`16031` 用于指定宿主的热更新、`17004` 用于预览。Codex OAuth 的 `1455` 和本机插件 WebSocket 首选端口 `19528` 各自配置独立。下次运行前需要先确认端口可用。 [Vite](../vite.config.ts#L55) · [Tauri](../src-tauri/tauri.conf.json#L5) · [OAuth](../src-tauri/src/modules/codex_oauth.rs#L196) · [插件端口](../src-tauri/src/modules/config.rs#L11)

| 入口 | 已核对的合同 | 下次验收所需条件 |
| --- | --- | --- |
| Dashboard、侧栏、浮动卡、设置与手册 | 13 个账户平台有路由。聚合页面与原生菜单有各自的展示数据入口。 [平台表](../src/types/platform.ts#L18) · [路由](../src/App.tsx#L3133) · [浮动卡](../src/pages/FloatingCardWindow.tsx#L192) | 同一组测试账号逐入口对照当前账号、配额和刷新，观察退出、重开及状态同步。 |
| Antigravity、指纹和唤醒验证 | 账号、实例、指纹、唤醒及验证有桌面入口。 [账号与实例路由](../src/App.tsx#L3163) · [指纹](../src/pages/FingerprintsPage.tsx#L18) · [唤醒验证](../src/pages/WakeupVerificationPage.tsx#L186) | 授权账号、匹配的 IDE/官方 LS 和独立用户目录，用于验证正常授权、取消、重试及不同实例状态。 |
| Codex | OAuth、配额、客户端切换、会话 SQLite 与本地 API 有实现。上游日志记录了 provider 配置和会话可见性修复。 [P3 实测方案](p3-upstream-acceptance.md) · [版本记录](../CHANGELOG.zh-CN.md#L10) · [本地 API](../src-tauri/src/modules/codex_local_access.rs#L3675) | 版本可追溯的制品和两个授权账号。核对正式授权、配额和 `A → B → A`，使用会话副本验恢复，再用隔离环境对照网关和代理状态。 |
| Cursor、Gemini、GitHub Copilot | 这三项有桌面页及 CLI 列表。Gemini 的配额与终端启动独立，Copilot 的 GUI 和 CLI 切换能力不同。 [路由](../src/App.tsx#L3165) · [Gemini 实例](../src/pages/GeminiInstancesPage.tsx#L33) · [CLI 行为](../crates/cockpit-cli/src/main.rs#L47) | 先用隔离文件核对 Cursor/VS Code 的 SQLite、Gemini 目录与 Keychain 规则，再验证已授权账户及实际客户端版本的读写。 |
| Windsurf、Kiro、CodeBuddy、Qoder、Trae、Zed | 桌面账户页与服务端注册已核对。不同平台分别有使用量、订阅、受管实例或本地认证入口。 [平台与路由](../src/App.tsx#L3165) · [后端注册](../src-tauri/src/lib.rs#L497) | 各选一套对应官方的测试账户与客户端。先准备刷新、重置时间、未授权和配置缺失的脱敏固定样本，再验证读写和实际进程。 |
| CodeBuddy CN ↔ WorkBuddy | 两个方向的同步处理器和界面已定位，本机配置契约独立。这里的 WorkBuddy 指客户端供应方。 [CN→WorkBuddy](../src-tauri/src/commands/codebuddy_cn.rs#L427) · [WorkBuddy→CN](../src-tauri/src/commands/workbuddy.rs#L344) | 已授权的配对测试账号与各客户端版本，验同账号去重、项目目录和配置独立性。 |
| 插件 WebSocket、外部导入、OpenCode 与 OpenClaw | WebSocket 消息、本机导入协议、Codex 凭据同步和 OpenCode 的 Copilot 条目均有本仓实现。 [WebSocket](../src-tauri/src/modules/websocket.rs#L18) · [导入协议](../src-tauri/src/modules/external_import.rs#L292) · [OpenCode](../src-tauri/src/modules/opencode_auth.rs#L181) · [OpenClaw](../src-tauri/src/modules/openclaw_auth.rs#L861) | 下次使用版本固定的消费端与隔离配置副本，先对照协议版本与字段，再验证端到端实际消费结果。 |

本轮执行了完整前端静态类型检查、既有窗口 JS 12 项测试、更新模块与原子写入 11 项隔离测试、资源采样 2 项隔离测试、PR 几何 8 项测试、Swift 类型检查与合成快照、CLI 8 项合成入口、备份失败注入、发布脚本及工作流结构复测。Cargo 全工作区离线依赖解析缺少 `minisign-verify`，没有全量 Cargo 构建、正式签名制品、真实账户或实机窗口验收结果。

## 数据迁移续跑验收

每个写入先持久化待确认状态，确认后记录结果。本地文件 `data_transfer_import_checkpoint.json` 仅含格式版本、修订号、原始 JSON 文本的 SHA-256、原勾选范围、步骤名与顺序位置、计数或状态。账号记录用稳定标识定位，并核对持久化记录中的导入字段。Antigravity 的精简导出用唯一邮箱与同一刷新令牌核对。配置使用文件、系统自启动状态或 WebView 设置读回。Antigravity 恢复期间，应用启动会跳过原先的偏好写回和启动触发，保留原生调度器从文件加载的状态。 [持久化](../src-tauri/src/modules/data_transfer_checkpoint.rs#L139) · [账号核对](../src/services/accountTransferService.ts#L333) · [配置核对](../src/services/dataTransferService.ts#L1007) · [启动同步](../src/App.tsx#L1564)

### 恢复步骤

1. 重开应用后，在设置选择「恢复导入」。重新选择原 JSON、粘贴完全相同的文本，或从备份管理选回原备份。受管 ZIP 使用其中导入 JSON 的摘要。摘要一致才会按原勾选项继续，修改文本内容或空白会使验证失败。 [来源检查](../src/services/dataTransferCheckpoint.ts#L80) · [设置提示](../src/components/SettingsAccountTransferSection.tsx#L1068)
2. 已确认的写入会跳过。待确认项读回一致时直接记为成功，能够安全重置为同一值的配置可以重试。提示人工核对时，先对照原内容的账号平台与记录序号或配置项目检查目标存储。确认完整写入后选「已核对，已写入」，确认尚未写入后选「已核对，未写入，重试此步」。仍有疑问时可重新读取存储或稍后提供原件。 [设置回执](../src/components/SettingsAccountTransferSection.tsx#L1081)
3. 完成后会保留最近一次回执。再次提交同一来源与勾选范围会取回回执。确实要再次应用同一份数据时，可在完成后点「清除已完成回执」，再重新导入。

### 验证及剩余条件

- **离线验证**　`node --test scripts/tests/data-transfer.test.cjs` 通过 101 项。42 个边界各注入一次写前失败和一次写后丢回执。重建导入会话后，后一组断言目标各写一次。额外覆盖摘要不符、同 ID 的轮换凭据、读回失败、进度写入本身丢回执、进程启动同步和旧格式。Chromium 的 4 个设置页场景覆盖文件、粘贴、受管备份，以及跨入口恢复与中文人工核对。小型 Rust 隔离程序通过 7 项，其中用两个独立的子进程验证落盘后立即退出和重新读取回执。完整前端类型检查通过。 [自动化用例](../scripts/tests/data-transfer.test.cjs#L416) · [Rust 用例](../src-tauri/src/modules/data_transfer_checkpoint.rs#L209)
- **适配器和平台**　Antigravity 或 Codex 的令牌交换、旧格式缺少稳定标识、账号详情与索引部分写入、Codex 唤醒任务被运行环境归一化，或系统拒绝读回时，可能需要人工核对。续跑依赖同一用户数据目录和 WebView 存储。缺少原文字节等价的 JSON 时需找回原件。macOS、Windows 和 Linux 安装版的进程重启、自启动权限及实际 WebView 持久化仍待验证。
- **真实账号和供应商切换**　需匹配的 Tauri 制品、获准测试账号和隔离用户目录。另测正式授权、配额与目标 IDE 切换。Zed 此流程写入的是 Cockpit Tools 的本地选择记录。
- **事务**　已完成阶段会保留。适配器内部、第三方状态与跨阶段回滚的产品决策另列。
