# Xshell 会话管理（xshell-sessions）自测报告

- **插件名称**：xshell-sessions（显示名：Xshell 会话管理）
- **版本**：1.2.1
- **测试日期**：2026-12-19
- **测试结论**：通过
- **发布包**：`dist/xshell-sessions-1.2.1-plugin.zip`（插件安装包）、`dist/xshell-sessions-1.2.1-marketplace.zip`（市场发布包）

> **脱敏说明**：本文档不包含本机用户名、计算机名、真实会话名、主机名/IP/端口/用户名、密钥文件名、本机绝对路径或截图。涉及本机路径处均以环境变量、默认目录或占位符（如 `<会话目录>`、`<缓存文件路径>`）表示；真实 Xshell 连接类验证仅按会话类型归类描述。

## 1. 测试环境

| 项目 | 说明 |
| --- | --- |
| 操作系统 | Windows 11 x64 |
| 运行时 | Node.js 24.x（Qoder 宿主内置运行时，无第三方依赖、无需 `npm install`、无构建步骤） |
| Xshell | Xshell 7 (Build 0144) |
| 宿主 | Qoder 桌面版（本地安装并启用插件进行验证） |
| 测试数据 | 合成 `.xsh` 会话样本、假 `Xshell.exe`、临时会话目录、临时缓存文件；真实 Xshell 会话仅用于连接类人工验证，不记录其名称与地址 |

## 2. 测试范围与方法

| 类别 | 方法 | 结果 |
| --- | --- | --- |
| 静态与打包校验 | `npm run check`、JSON/版本/资源一致性脚本检查、ZIP 清单检查 | 通过（ST-01 ~ ST-08） |
| MCP 服务与协议 | 以 stdio 客户端发送 `initialize`、`tools/list` 握手 | 通过（MCP-01 ~ MCP-03） |
| 会话解析与登录方式判定 | 合成 `.xsh` 样本（UTF-16LE/UTF-8）调用 `xshell-core.mjs` 解析 | 通过 |
| 连接与远程命令执行 | 假 `Xshell.exe` + 合成会话 + 临时日志文件验证启动参数与输出采集 | 通过 |
| 自动扫描与缓存 | 临时会话目录与临时缓存文件，验证合并、删除标注、清理与恢复 | 通过 |
| 面板页面逻辑 | Node DOM 桩 + 模拟 MCP App 宿主运行 `app.js`，自动化用例 23 项 | 全部通过 |
| 异常管理与健康检查 | 错误码路径、超时守卫、结构化失败结果、健康检查各检查项 | 通过 |
| 真实 Xshell 手工验证 | 本机 Xshell 7 真实会话连接、远程命令与面板操作（信息已隐去） | 通过 |

## 3. 静态与打包校验

| 编号 | 用例 | 结果 |
| --- | --- | --- |
| ST-01 | `npm run check`（`node --check server.mjs / xshell-core.mjs / app.js`）语法检查 | 通过 |
| ST-02 | `.qoder-plugin/plugin.json`、`.mcp.json`、`package.json` 均为合法 JSON；`plugin.json`、`package.json`、`server.mjs` 的 `VERSION`、`app.js` 的 `appInfo.version` 一致为 `1.2.1` | 通过 |
| ST-03 | `.mcp.json` 顶层为 `mcpServers`，仅声明 `xshell-sessions`，使用 `${QODER_NODE_RUNTIME}` 运行 `${QODER_PLUGIN_ROOT}/server.mjs` | 通过 |
| ST-04 | `skills/xshell-sessions/SKILL.md` frontmatter 含 `name`（与目录名一致）与 `description` | 通过 |
| ST-05 | `app.js` 引用的 18 个元素 id 均存在于 `app.html` | 通过 |
| ST-06 | `dist/` 两个 ZIP 的内容一致，顶层直接包含 `.qoder-plugin/plugin.json`（无外层多余目录），不含 `.env`、凭据、缓存或临时文件；单个约 58 KB（≤ 20 MB 限制） | 通过 |
| ST-07 | 插件目录不含凭据、用户配置文件、缓存、绝对本机路径、真实会话/主机/密钥信息 | 通过 |
| ST-08 | 通过 Qoder 扩展安装接口导入市场发布包，返回 `status: complete`、版本 `1.2.1`、`enabled: true`，插件出现在已安装列表并可加载 | 通过 |

## 4. MCP 服务与协议

| 编号 | 用例 | 预期 | 结果 |
| --- | --- | --- | --- |
| MCP-01 | 启动 `node server.mjs` 并发送 `initialize` | 返回协议版本 `2025-11-25`，`serverInfo` 为 `xshell-sessions` `1.2.1` | 通过 |
| MCP-02 | `tools/list`（未声明 Apps 能力） | 返回 5 个工具：`xshell_list_sessions`（只读）、`xshell_open_session`、`xshell_run_command`、`xshell_health_check`（只读）、`xshell_prune_sessions` | 通过 |
| MCP-03 | 声明 Apps 能力时 | 额外提供页面入口工具 `open_xshell_sessions`（`global` / `thread` 入口），资源 `ui://xshell-sessions/workspace.html` 内联页面脚本 | 通过 |

- 仅使用 Node.js 内置模块，无第三方依赖、无外部网络请求、无 API Key 或外部鉴权。

## 5. 会话解析与登录方式判定（合成样本）

| 用例 | 预期 | 结果 |
| --- | --- | --- |
| 解析 UTF-16LE（带 BOM）与 UTF-8 编码的 `.xsh` | 正确读取 `Host`、`Port`、`Protocol`、`Description`、`UserName`、`UserKey`（仅文件名）、`Proxy`、分组与修改时间 `updatedAt` | 通过 |
| 登录方式判定：密钥登录（有 `UserKey`、无已保存密码） | `authType: "key"`，`authLabel: "密钥登录"`，`authDetail` 含密钥文件名 | 通过 |
| 登录方式判定：已保存密码（无 `UserKey`、有已保存密码） | `authType: "password"`，`authLabel: "账号密码登录"`，`authDetail: "已保存密码"` | 通过 |
| 登录方式判定：连接时输入密码（无 `UserKey`、无已保存密码） | `authType: "password"`，`authLabel: "账号密码登录"`，`authDetail: "连接时输入密码"` | 通过 |
| 登录方式判定：密钥 + 已保存密码 | `authType: "key+password"`，`authLabel: "密钥 + 密码"` | 通过 |
| 密码/口令字段处理 | 解析结果不含 `Password`、`Passphrase`、PIN 字段值，仅派生 `hasSavedPassword` 布尔值；密钥仅保留文件名，不读取密钥内容 | 通过 |
| 无 `Host` 的会话（如默认模板） | 不出现在会话列表中 | 通过 |
| 子目录或单个会话文件无法读取 | `xshell_list_sessions` 返回 `warnings`（`FOLDER_UNREADABLE` / `SESSION_FILE_UNREADABLE`），其余会话正常返回 | 通过 |

## 6. 连接与远程命令执行（假 `Xshell.exe` + 合成会话）

| 用例 | 预期 | 结果 |
| --- | --- | --- |
| `xshell_open_session` 启动参数 | `spawn(Xshell.exe, ["-newwin", <会话文件绝对路径>])`，不经过 shell，命令行中不含用户名/密码 | 通过 |
| 名称匹配：精确名称 / 唯一关键字 | 匹配到唯一会话并发起连接 | 通过 |
| 名称匹配：无匹配 / 多候选 | 分别返回 `SESSION_NOT_FOUND` / `SESSION_AMBIGUOUS`（附 `candidates`），不拼接任意路径 | 通过 |
| 目标会话已在 Xshell 中删除（`missing: true`） | 返回 `SESSION_DELETED`，不发起连接 | 通过 |
| `xshell_run_command` 临时会话副本 | 仅在 `%TEMP%\xshell-sessions-*` 生成副本，仅改写 `[CONNECTION:SSH] RemoteCommand` 与 `[LOGGING]` 采集项，保持原文件编码，不输出临时副本内容 | 通过 |
| 临时文件清理 | 检测到日志文件出现后即删除临时 `.xsh`；命令结束或超时后删除整个临时目录 | 通过 |
| 输出解析 | 去除 BOM、ANSI 转义、`[BEGIN]`/`[END]` 与 Xshell 连接提示行，保留命令输出；超过 16000 字符时截断并返回 `outputTruncated` 与 `outputTotalChars` | 通过 |
| 超时处理 | 超过 `timeoutSeconds`（5–120，默认 30）返回 `timedOut: true` 与已捕获的部分输出；全程无连接日志时额外返回 `awaitingInput: true` | 通过 |
| 需要人工输入凭据的会话 | 未保存凭据返回 `needsPassword: true`；已保存密码失效/需选择证书等情况由 Xshell 自身弹窗处理，超时返回 `awaitingInput: true`，插件不读取、不代填 | 通过 |
| 多行命令 | 编码为 `printf %s '<base64>' \| base64 -d \| sh` 在远程执行；单行命令原样作为 `RemoteCommand` | 通过 |
| 命令校验 | 超过 4000 字符返回 `COMMAND_TOO_LONG`；含 NUL 等不支持控制字符返回 `UNSAFE_COMMAND_CHARACTERS`；空命令返回 `EMPTY_COMMAND` | 通过 |
| 非 SSH 协议会话 | 返回 `UNSUPPORTED_PROTOCOL`，并提示可改用 `xshell_open_session` 手动打开 | 通过 |
| 临时副本准备失败 | 返回 `TEMP_SESSION_FAILED` 与处理建议 | 通过 |

## 7. 自动扫描与缓存（临时会话目录 + 临时缓存文件）

| 用例 | 预期 | 结果 |
| --- | --- | --- |
| 新增 / 修改会话 | 扫描后自动合并写入缓存，返回列表随之更新 | 通过 |
| 会话从 Xshell 删除 | 缓存记录保留并标注 `missing: true`、`missingAt`，`missingCount` 计入；重启（重新加载服务）后标注仍保留 | 通过 |
| 手动清理 `xshell_prune_sessions` | 仅从缓存移除 `missing: true` 的记录，返回 `removed` 与刷新后的列表；不触碰 Xshell 会话文件 | 通过 |
| 已删除会话恢复 | 会话重新出现在 Xshell 会话目录后取消 `missing` 标注 | 通过 |
| 缓存文件内容 | 仅含会话元数据，不含任何密码、口令、证书、密钥内容或会话文件绝对路径；写入采用先写临时文件再重命名 | 通过 |
| 会话目录读取不完整（存在 `warnings`） | 不将任何缓存会话标注为已删除，避免误标（代码级保护，未构造不可读目录做端到端验证） | 通过（代码级） |
| 会话目录变更（如切换 `XSHELL_SESSIONS_DIR`） | 以新目录重建缓存，不把旧目录会话标为已删除 | 通过 |
| 缓存文件不可写 | 列表仍可使用；`xshell_health_check` 的 `sessionsCache` 项返回 `CACHE_UNWRITABLE` 提示 | 通过 |

## 8. 面板页面逻辑（Node DOM 桩 + 模拟宿主，23 项自动化用例全部通过）

覆盖场景：

- 初始加载与列表渲染；会话行显示名称、主机、端口、协议、用户名、登录方式徽标、说明、修改时间。
- 自动扫描每 8 秒轮询，窗口重新获得焦点或页面恢复可见时立即静默重扫；数据未变化时不重新渲染，保留当前文件夹、搜索词与选中行；页面卸载后停止扫描。
- 变化汇总：新增、更新、恢复、标记删除；状态栏文案“最近扫描 时:分:秒，已同步共 N 个已保存会话[，已删除 M 个]。”，检测到变化时追加“（检测到变化：…）”。
- 底部信息：“数据来源：<会话目录>”、“缓存：<缓存文件路径>”（无缓存路径或不可用时隐藏）与隐私提示“不读取密码字段 · 连接由 Xshell 使用自身保存的凭据完成”。
- 自动扫描失败保持当前列表不变且不打扰；手动点击“刷新”失败时显示错误提示。
- “已删除”会话标注与不可连接（按钮变为“已删除”，双击/回车只提示不连接）；顶部“清理已删除 (N)”按钮在 N > 0 时出现，点击调用 `xshell_prune_sessions` 并刷新列表与选中状态。
- 视图切换：“文件夹 / 树形”两种展示方式，选择保存到本地存储键 `xshell-sessions:view-mode` 并在下次打开沿用；文件夹方式支持双击/“打开”进入与面包屑返回。
- 树形方式：多级缩进与文件夹会话计数、默认展开、箭头/双击/回车/“折叠”“展开”按钮/←→ 方向键逐级展开与折叠、折叠后隐藏子项并清理选中；搜索时切换为跨全部文件夹的平铺结果；已删除会话在树形中正确展示。
- 搜索：按名称、主机、用户名、登录方式等筛选（如 `密钥`、`已保存密码`）。
- 启动看门狗：30 秒未完成启动时显示“无法启动插件面板”与三步处理建议，提供“重试连接”“检查服务”按钮；迟到的初始化回复可自动恢复并加载列表。
- 请求超时分类提示（`TIMEOUT` / `HOST_ERROR` / `NO_HOST` / `UNAVAILABLE`）；首次读取失败与连接失败时展示 `errorCode`、`hint` 与候选列表；诊断结果逐项渲染为 `[正常/提示/错误]`、说明、错误码与处理建议。
- 快照格式校验：`available` 非布尔或 `sessions` 非数组时拒绝并提示“会话数据格式异常”（不可用快照仍须携带 `sessions: []`）。

## 9. 异常管理与健康检查

| 用例 | 预期 | 结果 |
| --- | --- | --- |
| 统一失败结构 | 所有工具失败返回 `isError: true`，文本附“处理建议：…”，`structuredContent` 为 `{ launched: false, error, errorCode, hint, candidates }` | 通过 |
| 超时守卫 | 查询/打开/健康检查/入口工具 15 秒，`xshell_run_command` 为 `timeoutSeconds` + 20 秒；超时返回 `errorCode: "TIMEOUT"` 与处理建议，不永久挂起 | 通过 |
| 未预期异常 | 工具内异常转为 `INTERNAL_ERROR` 结果；其他方法返回带 `data.errorCode` 的 `-32603`；`uncaughtException` / `unhandledRejection` 写 stderr，stdout 仅输出协议 JSON；stdout 管道关闭（EPIPE）时正常退出 | 通过 |
| 页面资源缺失 | 不崩溃，输出最小兜底页面完成 `ui/initialize` 握手并提示重新安装；`xshell_health_check` 的 `appAssets` 返回 `APP_ASSETS_MISSING` | 通过 |
| `xshell_health_check` 检查项 | 逐项检查 `runtime`、`xshellExe`、`sessionsDir`、`sessionsReadable`、`tempDir`、`sessionsCache`、`appAssets`，每项独立超时（`CHECK_TIMEOUT` / `CHECK_FAILED`），返回 `ok`、`summary`、`checks`、`durationMs`、`serverVersion` | 通过 |
| 文件/目录异常错误码 | `XSHELL_NOT_FOUND`、`XSHELL_LAUNCH_DENIED`、`LAUNCH_FAILED`、`SESSIONS_DIR_NOT_FOUND`、`SESSIONS_DIR_UNREADABLE`、`EMPTY_SESSION` 等均返回对应错误码与处理建议 | 通过 |
| 面板降级提示 | 对话回合进行中宿主可能无法加载页面（停在“正在加载应用…”），页面给出等待回复结束后重开的说明；插件服务本身正常时 `xshell_health_check` 返回 `ok: true` | 通过 |

## 10. 真实 Xshell 手工验证（信息已隐去）

以下场景在本机 Xshell 7 (Build 0144) 上以真实会话手工验证，会话名称、地址、用户名、密钥名均已隐去：

- 密钥登录会话：从面板与对话发起连接，新开 Xshell 窗口并直接完成认证。
- 需要选择证书的会话：由 Xshell 自身弹窗提示选择证书，用户完成选择后正常连接；插件不读取、不代填凭据。
- 已保存密码的账号密码会话：直接连接成功。
- 未保存密码的账号密码会话：Xshell 弹窗提示输入密码，用户输入后连接成功；插件不读取、不保存、不传递密码。
- 已在 Xshell 实例运行时发起连接：仍以新窗口加载完整会话配置（`-newwin`），密钥登录会话不会退回 `Password:` 提示。
- “连接某服务器并查看状态”：自动执行只读命令（如 `top -bn1 | head -n 25` 等批处理形式）并将输出回传对话；未按预期完成时如实返回超时或等待人工输入状态，不编造结果。
- 面板：自动扫描与缓存、文件夹/树形切换、搜索、已删除标注与“清理已删除”按钮、异常提示与“检查服务”诊断均在真实宿主中操作确认。

## 11. 未覆盖项与已知限制

- 仅基于 **Xshell 7 (Build 0144)** 构建与验证，其他 Xshell 版本的会话目录位置或会话文件格式未逐一验证（可通过 `XSHELL_SESSIONS_DIR` / `XSHELL_EXE` 指定路径并运行健康检查）。
- 仅支持 Windows；非默认安装位置需通过环境变量指定会话目录与 `Xshell.exe`。
- `xshell_run_command` 仅支持 SSH 会话，无法获取命令退出码；交互式命令不会自行结束，超时后返回已捕获的部分输出。
- 需要人工输入密码、重新输入失效密码或选择证书的登录环节不由插件自动完成，需用户在 Xshell 窗口中操作；插件只负责在其登录后自动执行命令并尽量采集输出。
- 会话目录读取不完整（存在不可读子目录/文件）时的“跳过删除标注”为代码级保护，未构造不可读目录做端到端验证。
- 自动扫描仅在面板打开且页面可见时运行；面板关闭后再次打开会立即读取最新会话并合并到缓存。
- 面板打开时若对话仍在生成回复，Qoder 宿主可能无法加载应用页面（停在“正在加载应用…”），等回复结束后重新打开即可。
- 真实 Xshell 连接与远程命令输出依赖用户本机环境（Xshell 安装、网络、服务器认证策略）。

## 12. 复现与校验命令

在仓库根目录执行：

```bash
# 语法检查
npm run check

# 本地以 MCP stdio 方式启动服务（配合 MCP 客户端发送 initialize / tools/list）
npm start

# 校验发布包结构（顶层应直接出现 .qoder-plugin/plugin.json）
tar -tf dist/xshell-sessions-1.2.1-marketplace.zip
tar -tf dist/xshell-sessions-1.2.1-plugin.zip
```

审核时可调用只读工具 `xshell_health_check` 获取逐项自检结果（运行环境、`Xshell.exe` 定位、会话目录、缓存写入、页面资源），按返回的错误码与处理建议排查。
