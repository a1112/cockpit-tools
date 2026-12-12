# Cockpit CLI 账户状态接口 v1

第三方程序可以在 Cockpit Tools 桌面端关闭时，通过现有 `cockpit-cli` 进程读取 Cursor、Gemini、GitHub Copilot 的本地脱敏账号元数据和 CLI 能力。每次调用返回一个本地索引快照。

## 调用

从仓库根目录构建 CLI，或把含 `status` 子命令的二进制路径交给客户端。

```sh
cargo build --locked -p cockpit-cli
target/debug/cockpit-cli status cursor --api-version 1
target/debug/cockpit-cli status copilot --api-version 1 --require switch
python3 crates/cockpit-cli/examples/account_status_client.py --cli target/debug/cockpit-cli gemini --require list
```

平台值为 `cursor`、`gemini`、`copilot`，大小写无关。`github_copilot` 和 `github-copilot` 也可用于 Copilot。`--api-version` 默认为 `1`，集成程序应明确传入预期的版本。`--require list|switch|quota` 会先检查能力，通过后返回同一份只读快照。

| 平台 | `list` | `switch` | `quota` |
| --- | --- | --- | --- |
| `cursor` | true | true | false |
| `gemini` | true | true | false |
| `copilot` | true | false | false |

`switch` 表示既有本地 CLI 命令具备向对应客户端存储注入的能力，当前 CLI 的能力表和实际本机授权是两项检查。执行已有 `switch` 仍需原生账号标识或邮箱、完整账号记录，以及可写的对应客户端存储。`status` 和 `--require` 始终只读，`quota` 在三个平台的 CLI 中均不可用。

## 响应

业务响应写入 stdout，每次一行 UTF-8 JSON。成功退出码为 `0`。

```json
{"schema":"cockpit-tools.account-status","api_version":1,"status":"ok","platform":"cursor","capabilities":{"list":true,"switch":true,"quota":false},"accounts":[{"account_ref":"c74d3c4511e8f6d9818702c752a91fcf5d8ee6c1d8a84a181e7dfe22d30b0fd1","plan":"pro"}]}
```

- `schema` 和 `api_version` 标识响应契约。客户端可忽略同一版本内新增的字段。
- `account_ref` 是 64 位小写十六进制的脱敏引用。同一平台和原生账号标识在 v1 内可关联。请在已授权的集成范围内使用这个引用。旧 `switch` 仅接受原生账号标识或邮箱。
- `plan` 来自本地索引缓存，值为 `free`、`free_trial`、`pro`、`pro_plus`、`ultra`、`business`、`enterprise`、`individual` 或 `null`。缺失和未知套餐均为 `null`。账号数组可为空。
- 每条记录只返回 `account_ref` 和 `plan`。账号邮箱、登录名、标签、原生标识、文件路径和凭据保留在本机。

业务错误有稳定的 `error.code`。`error.message` 供展示，`error.capability` 仅随 `unsupported_operation` 返回。版本或平台无法识别时省略 `platform`。

```json
{"schema":"cockpit-tools.account-status","api_version":1,"status":"error","platform":"copilot","error":{"code":"unsupported_operation","message":"The requested capability is unavailable in this CLI.","capability":"switch"}}
```

| 退出码 | 错误代码 | 触发条件 |
| --- | --- | --- |
| `2` | `unsupported_version` | 请求的整数版本超出 v1 支持范围 |
| `2` | `unsupported_platform` | 请求的平台不可用 |
| `2` | `unsupported_operation` | 该平台的 CLI 缺少 `--require` 指定能力 |
| `3` | `access_denied` | 当前本机用户无权读取账号索引 |
| `4` | `store_unavailable` | 账号索引读取失败 |
| `4` | `invalid_store` | 索引指向非普通文件或索引内容无效 |

命令语法错误由 CLI 参数解析器写入 stderr，退出码为 `2`。集成程序先读取 stdout 并核对契约，再以退出码与 `error.code` 处理业务错误。

## 授权和存储

调用方在已获准的本机 OS 用户上下文中启动 CLI，进程沿用该用户的原生资料目录及文件访问权限。在 Unix 上，打开的索引文件还必须属于进程的有效 UID。请用受控用户上下文运行集成，用 OS 账户隔离用户资料。接口通过本地 stdout 提供数据，凭据继续由平台原生存储处理。

`status` 仅读账号索引。缺少索引时返回空数组，损坏时返回可识别的错误。目录初始化、索引修复、账号详情和服务端数据刷新仍由原生流程管理。既有 `list`、`switch`、`quota` 继续使用各自的 CLI 入口。

## 隔离验收

使用 Python 3 运行独立进程测试。macOS 或 Linux 下，测试创建临时 HOME，为三个平台生成虚构索引，通过同一二进制检查状态和错误，并读回原生 Cursor SQLite 与 Gemini 文件切换结果。macOS 夹具通过 `PATH` 中的替代程序模拟 Keychain 不可用。

```sh
python3 crates/cockpit-cli/tests/account_status_process.py --cli target/debug/cockpit-cli
```

R-SDK 若增加消费入口，可由本机授权的适配器子进程调用 `cockpit-cli status <platform> --api-version 1`，以 JSON 契约和退出码映射结果。适配器需要本机安装带 `status` 的 CLI 和目标用户的索引读取权限。
