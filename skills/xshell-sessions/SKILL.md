---
name: xshell-sessions
description: 读取本机 Xshell 已保存的连接会话（主机、端口、协议、用户名、登录方式、密钥文件名、分组），在 Xshell 中打开指定会话发起连接，可在连接后自动执行远程命令并返回输出，会话面板支持文件夹/树形两种展示方式，自动扫描会话并缓存到本地文件（新增/修改自动同步、已删除的会话标注后由用户手动清理），并内置服务健康检查与异常处理建议。当用户询问 Xshell 会话列表、查找某个服务器连接、区分密钥登录与账号密码登录的会话、连接已保存的 Xshell 会话、要求“连接某服务器并做某操作/执行命令”、想打开会话面板、要切换面板的文件夹/树形展示方式、要清理已删除的会话缓存，或反馈“Xshell 会话面板打不开/一直加载/卡住/报错”需要排查时使用。
---

# Xshell 会话

通过本插件内置的 MCP 工具读取本机 Xshell 保存的会话，在用户明确要求时通过 `Xshell.exe` 打开对应会话建立连接，并可在连接后自动于该服务器上执行命令、把终端输出带回对话。扫描结果会缓存到本机缓存文件：与 Xshell 会话目录比对时只新增/更新会话，已从 Xshell 删除的会话在缓存中标注为“已删除”，由用户通过面板按钮或工具手动清理。插件服务对每类异常返回结构化的错误码与处理建议，面板自带启动看门狗、诊断与重试；当用户反馈插件异常时，按“异常排查”流程处理。

## 可用工具

- `xshell_list_sessions`：只读（不修改 Xshell 文件），列出或搜索已保存会话，并把扫描结果写入本地缓存文件。可选参数 `query` 匹配会话名、主机、分组、用户名、协议、登录方式、密钥文件名等（空格分隔多个关键字时需全部匹配；可用 `已删除` 筛选被标注删除的缓存会话）。返回 `available`、`total`（Xshell 中现有会话数）、`missingCount`（已从 Xshell 删除、仍保留在缓存中的会话数）、`matched`、`cachePath`、`sessions`（含 `id`、`name`、`title`、`folder`、`protocol`、`host`、`port`、`username`、`userKey`、`hasSavedPassword`、`authType`、`authLabel`、`authDetail`、`description`、`proxy`、`updatedAt`，`updatedAt` 为毫秒时间戳；已删除的会话额外带 `missing: true` 与 `missingAt`，现存会话为 `missing: false`）、`warnings`（无法读取的子目录/会话文件 `{code, path, message}`，结果可能不完整时告知用户）；不可用时返回 `reason` 与 `error: {code, message, hint}`。缓存规则：新增/修改的会话自动同步，扫描中不存在的缓存会话标注为已删除而不是直接丢弃；会话目录读取不完整（存在 `warnings`）时不会标注任何删除。若工具本身不可用（未出现在工具列表或宿主提示被阻止），说明插件的 MCP 服务未连接，请用户确认「Xshell 会话管理」插件已启用后重新加载插件或重启 Qoder。
- `xshell_prune_sessions`：无参数，清理缓存中所有 `missing: true`（已从 Xshell 删除）的会话记录，只改插件本地缓存文件，不触碰 Xshell 会话文件。返回 `removed`（清理数量）与刷新后的会话列表（结构同 `xshell_list_sessions`）。仅在用户明确要求清理已删除会话时调用（面板上的“清理已删除”按钮会自动调用）。
- `xshell_open_session`：以会话名称（如 `prod/web-01`、`web-01`）或唯一关键字打开会话并连接。成功返回 `launched: true` 和会话摘要；失败返回 `isError`、`errorCode`、`hint` 与 `candidates`。
- `xshell_run_command`：打开会话连接并在连接成功后自动执行一条远程命令，等待其结束并返回捕获到的终端输出。参数：
  - `session`（必填）：会话名称或唯一关键字，规则同 `xshell_open_session`。
  - `command`（必填）：要在远程服务器上执行的 shell 命令；单行命令直接执行，多行内容会作为一个 shell 脚本在远程执行。最长 4000 字符。
  - `timeoutSeconds`（可选）：等待命令完成的秒数，范围 5–120，默认 30。连接较慢或命令耗时较长时调大。

  返回的 `structuredContent` 字段：`launched`、`completed`（是否检测到命令执行结束）、`needsPassword`（会话未保存密码/证书，已在 Xshell 窗口打开并等待用户按提示输入密码或选择证书，登录后自动执行）、`timedOut`（超时未检测到结束，`output` 为已捕获的部分输出）、`awaitingInput`（与 `timedOut` 同时出现且全程未产生连接日志：Xshell 尚未连上，可能正在等待用户输入或重新输入密码、选择证书、确认主机密钥，或连接/认证失败）、`session`、`command`、`output`（无输出时为 `null`）、`outputTruncated` 与 `outputTotalChars`（输出超过 16000 字符时截断）。失败时 `isError: true`，`structuredContent` 含 `errorCode`、`hint`、`candidates`。
- `xshell_health_check`：只读自检，无参数。检查 `runtime`（Node 版本）、`xshellExe`（Xshell.exe 定位）、`sessionsDir`（会话目录探测）、`sessionsReadable`（目录可读、会话数量、部分读取警告）、`tempDir`（临时目录可写，仅影响远程命令）、`sessionsCache`（会话缓存文件可写，不可写时为提示级 `CACHE_UNWRITABLE`，不影响查看与连接）、`appAssets`（页面资源完整）。每项为 `{id, status: "ok"|"warn"|"error", message, code?, hint?}`，另返回 `ok`、`summary`、`durationMs`、`serverVersion`。文本结果逐项列出 `[正常|提示|错误]` 与处理建议。
- `open_xshell_sessions`：仅页面入口工具，不需要 Agent 直接调用。

## 错误码与处理

失败结果的 `structuredContent` 含 `errorCode`、`error`、`hint`；文本结果已附“处理建议”。按 `errorCode` 分别处理，不要一律只回显报错：

| errorCode | 含义 | 处理 |
| --- | --- | --- |
| `INVALID_ARGUMENTS` | 参数不符合 inputSchema | 按提示修正参数后重试 |
| `TIMEOUT` | 工具在限定时间内无响应（服务繁忙或卡住） | 调用 `xshell_health_check`；若也超时或报内部错误，说明服务进程可能卡住，按下方“服务无响应”步骤处理 |
| `INTERNAL_ERROR` | 服务内部未预期异常（已写入插件服务 stderr 日志） | 可重试一次；反复出现则重载插件或重启 Qoder |
| `XSHELL_NOT_FOUND` | 未找到 Xshell.exe | 提示用户确认已安装 Xshell，或设置环境变量 `XSHELL_EXE` 为其完整路径 |
| `XSHELL_LAUNCH_DENIED` | 无权限启动 Xshell.exe | 提示检查执行权限，或用普通用户身份重新运行 Qoder |
| `LAUNCH_FAILED` | 启动 Xshell 进程失败 | 提示用户先确认 Xshell 能正常启动后重试 |
| `SESSIONS_DIR_NOT_FOUND` | 未找到会话目录 | 提示确认已保存过会话，或设置 `XSHELL_SESSIONS_DIR` 指向 Xshell 的 `Sessions` 目录 |
| `SESSIONS_DIR_UNREADABLE` | 会话目录无法读取（权限/占用） | 提示检查当前用户对会话目录的读取权限或是否被其他程序独占 |
| `SESSION_NOT_FOUND` | 没有匹配的会话 | 调用 `xshell_list_sessions` 给出相近会话让用户确认 |
| `SESSION_DELETED` | 目标会话已从 Xshell 删除，仅保留在缓存中（`missing: true`），无法连接 | 说明该会话已删除，不再发起连接；如需移除缓存记录，请用户在面板点击“清理已删除”或明确要求后调用 `xshell_prune_sessions` |
| `SESSION_AMBIGUOUS` | 关键字匹配多个会话 | 列出 `candidates` 请用户指定完整名称，不要自行猜测 |
| `EMPTY_SESSION` / `EMPTY_COMMAND` | 未提供会话名或命令 | 补齐参数后重试 |
| `COMMAND_TOO_LONG` | 命令超过 4000 字符 | 建议缩短命令（如先写远程脚本再执行） |
| `UNSAFE_COMMAND_CHARACTERS` | 命令含不支持的控制字符 | 移除控制字符后重试 |
| `UNSUPPORTED_PROTOCOL` | 非 SSH 会话不支持自动执行命令 | 说明仅 SSH 会话支持；可改用 `xshell_open_session` 手动打开 |
| `TEMP_SESSION_FAILED` | 准备临时会话副本失败（临时目录/磁盘） | 提示清理 `%TEMP%` 或检查磁盘空间；仅影响 `xshell_run_command` |

`xshell_health_check` 的检查项错误码另含：`RUNTIME_UNSUPPORTED`（Node 版本过低，升级 Qoder）、`SESSIONS_PARTIAL`（提示级：部分子目录/会话文件无法读取，不影响其余会话）、`TEMP_DIR_UNWRITABLE`（临时目录不可写，仅影响远程命令，可清理 `%TEMP%` 或查磁盘空间）、`CACHE_UNWRITABLE`（提示级：会话缓存文件不可写，不影响查看与连接，但扫描缓存与已删除标记无法持久化，可检查写入权限或设置 `XSHELL_SESSIONS_CACHE`）、`APP_ASSETS_MISSING`（插件文件缺失，需在「扩展 → 已安装」删除后重新安装）、`CHECK_TIMEOUT` / `CHECK_FAILED`（该项检查超时或失败，按 hint 重试或重载插件）。

## 工作流程

1. **查看或查找会话**：调用 `xshell_list_sessions`，将结果整理成 Markdown 表格（列：会话名、协议、地址、用户名、登录方式、分组、说明）。登录方式直接使用工具返回的字段，不要自行猜测：
   - `authType: "key"` → 写“密钥登录”，可附 `authDetail`（如“密钥 id_ed25519”，仅为密钥文件名）。
   - `authType: "password"` → 写“账号密码登录”，可附 `authDetail`（“已保存密码”或“连接时输入密码”）。
   - `authType: "key+password"` → 写“密钥 + 密码”，可附 `authDetail`。
   - 用户按登录方式筛选时（例如“哪些是用密钥的”“哪些是账号密码登录的”），可把 `密钥`、`账号密码`、`已保存密码`、`连接时输入密码` 作为 `query` 传入，再按返回结果作答。
   - 有 `proxy` 时可在说明中补充“代理 <名称>”。
   - 带 `missing: true` 的会话已从 Xshell 删除，仅保留在缓存中：在表格中标注“已删除（仅缓存，不可连接）”，`total` 只统计现存会话，`missingCount` 为已删除数量；不要尝试连接它们。
   - 若返回的 `warnings` 非空，在表格后补一句：有 N 处目录或会话文件无法读取（列出路径与原因），列表可能不完整。
2. **无结果时**：
   - 返回 `matched: 0` 且 `query` 非空：说明没有匹配的会话，可建议去掉关键字或先列出全部会话。
   - `available: false`：根据 `error.code`（`SESSIONS_DIR_NOT_FOUND` 或 `SESSIONS_DIR_UNREADABLE`）和 `error.hint` 说明原因与处理方式，不要只说“未找到”。
3. **仅发起连接**：用户明确要求连接某个会话（如“连接 prod/web-01”“打开 web-01”）时调用 `xshell_open_session`。
4. **连接并执行操作**：用户要求连接某服务器并做某些操作/执行命令（如“连接 web-01 看下磁盘”“连上 web-01 执行 df -h”）时：
   - 直接把用户描述的目标作为 `session`、要执行的操作转成 shell 命令作为 `command`，调用 `xshell_run_command`；不必先调 `xshell_list_sessions`，除非需要确认目标是否存在或有多个候选。命令会新开一个 Xshell 窗口，不会干扰用户已有的会话。
   - 把用户的自然语言操作翻译为等价命令（只读诊断优先，例如“看磁盘” → `df -h`、“看内存” → `free -h`、“看 top/负载” → `top -bn1 | head -n 25`）；命令要非交互、可自行结束（`top`、`less`、`watch` 等交互命令必须加批处理参数并限制行数）。多步骤操作可用多行脚本，或在单行中用 `&&` / `;` 连接。
   - 若不确定用户意图或操作会修改/删除远程数据、重启服务、变更配置等，先向用户确认命令内容再调用；用户只是让你“看看/查一下”时只执行只读命令。
   - 命令可能较慢时（如安装、构建、大批量查询）在调用前把 `timeoutSeconds` 调大（最多 120）。
5. **处理 `xshell_run_command` 结果**：
   - 成功且 `completed: true`：如实转述输出内容（必要时整理成表格/要点），不要编造输出中不存在的信息。工具不返回退出码，若输出中看不出成败，可再执行一条带 `echo RC=$?` 或 `...; echo "exit=$?"` 的命令确认，不要仅凭“无输出”判断成功。
   - `outputTruncated: true`：说明只显示了前 16000 个字符（共 `outputTotalChars` 个），可建议用户查看 Xshell 窗口，或用 `| tail -n 50`、`| head` 等缩小输出后重查。
   - `timedOut: true` 且 `awaitingInput: true`：说明在限定时间内尚未建立连接，Xshell 窗口可能正在等待用户在弹窗中输入密码、重新输入已失效的保存密码、选择证书或确认主机密钥，也可能是网络/认证失败。请用户在 Xshell 窗口中按提示完成；连接成功后该命令会自动执行、结果可在 Xshell 窗口查看，也可届时重新运行本命令获取输出。提醒用户：在 Xshell 弹窗中输入的密码只作用于该窗口，不会写回会话文件；如需免提示，需用户在 Xshell 会话属性中自行保存密码（插件不修改会话）。不要断言命令失败或已完成。
   - `timedOut: true`（无 `awaitingInput`）：说明已建立连接但限定时间内未检测到命令结束（命令较慢或需要交互输入），展示已捕获的部分输出，告知用户可在 Xshell 窗口查看后续进展，不要断言命令失败或已完成。
   - `needsPassword: true`：说明该会话未保存登录凭据，已在 Xshell 窗口打开；Xshell 会弹窗或在窗口内提示输入密码，也可能需要选择证书。请用户在 Xshell 窗口中按提示完成验证，连接成功后命令会自动执行，执行结果可在 Xshell 窗口中查看（如希望下次直接在对话中拿到输出，可在本次凭据生效后重新调用，或建议用户在 Xshell 会话属性中保存密码）。
   - 失败（`isError`）：按上方“错误码与处理”表处理；`SESSION_AMBIGUOUS` 时列出候选请用户确认，不要自行猜测。
6. **交互式面板**：告诉用户可以通过 Qoder 左侧「更多 → Xshell 会话」打开全局面板，或在会话右侧栏「+ → 应用」中打开同一面板。面板仿照 Xshell 的会话对话框：工具栏可切换“文件夹 / 树形”两种展示方式（选择保存在本地存储中）——文件夹方式按文件夹逐级浏览（“所有会话”下双击文件夹或选中后点“打开”进入，顶部面包屑可返回上级）；树形方式一次性按层级展示全部文件夹与会话，默认全部展开，点击文件夹箭头或双击 / 回车 / “折叠”“展开”按钮 / 键盘 ←→ 可逐级收起或展开，子项按层级缩进，文件夹后的数字为其下会话总数，搜索时两种方式都显示跨全部文件夹的平铺结果列表。列表中显示名称、主机、端口、协议、用户名、登录方式（密钥登录 / 账号密码登录及详情徽标）、说明、修改时间；选中会话后点击“连接(C)”或双击 / 回车即可在 Xshell 中打开；搜索框可跨全部文件夹筛选。面板只负责列出与发起连接，不执行命令。面板打开期间会自动扫描会话目录并缓存到本地文件：每 8 秒轮询一次，窗口重新获得焦点或页面恢复可见时也会立即静默重扫；新保存或修改的会话会自动同步到列表，数据未变化时不打断当前浏览与选中状态，状态栏显示“最近扫描 时:分:秒，已同步共 N 个已保存会话。”，底部显示操作说明、数据来源目录、缓存文件路径与隐私提示；也可点击“刷新”立即重扫。从 Xshell 删除的会话不会从列表中消失，而是保留并标注“已删除”（灰色删除线、不可连接），顶部出现“清理已删除 (N)”按钮，由用户点击后手动清理缓存记录（对应 `xshell_prune_sessions`）。自动扫描失败时保持当前列表不变，手动点击“刷新”失败时会提示错误。
7. **清理已删除的会话缓存**：用户明确要求“清理已删除的会话/清掉已删除记录”时，调用 `xshell_prune_sessions`（或在对话中指引用户点击面板上的“清理已删除 (N)”按钮），并如实汇报清理数量；该操作只删除插件缓存中的已删除记录，不会改动 Xshell 中的任何会话。

## 异常排查（用户反馈“面板打不开 / 一直加载 / 卡住 / 报错”时）

1. **先问清现象与时机**：是停在“正在加载应用…”，还是页面已打开但列表/连接报错？点击打开时对话是否还在生成回复或执行任务？
2. **对话仍在生成回复时打开面板卡住**：Qoder 在对话回合进行中可能无法加载 MCP App 页面（宿主侧 `McpAppCatalog` 的线程目录请求失败，日志显示 `phase failed, errorCode UNKNOWN`），此时插件服务本身通常是正常的。告诉用户：等当前回复结束后重新打开面板即可；不要归咎于插件服务，也不要声称已重启服务。
3. **调用 `xshell_health_check` 获取事实**：
   - 工具不可用或被宿主阻止：插件未启用或 MCP 服务未连接 → 请用户在「扩展 → 已安装 → Xshell 会话管理」确认已启用，停用再启用或重新加载插件；仍无效则重启 Qoder。
   - 返回 `TIMEOUT` / `INTERNAL_ERROR` 或工具调用本身超时：插件服务可能繁忙或卡住 → 请用户在「扩展 → 已安装 → Xshell 会话管理」停用再启用（或重新加载插件）；仍无效则重启 Qoder。插件无法自行重启由宿主托管的服务进程，只能给出上述操作指引。
   - 返回 `ok: true` 但面板仍卡住：服务端正常，问题在页面与宿主的连接/宿主侧 → 等回复结束重开面板、重载插件或重启 Qoder。
   - 返回 `ok: false`：逐条读出 `status: "error"` 检查项的 `message`、`code` 与 `hint`，按 hint 处理（如 `XSHELL_NOT_FOUND` 设置 `XSHELL_EXE`、`SESSIONS_DIR_*` 处理目录、`APP_ASSETS_MISSING` 重新安装插件、`TEMP_DIR_UNWRITABLE` 清理临时目录）。
   - 只有 `warn`（如 `SESSIONS_PARTIAL`）：说明其余功能可用，仅提示用户哪些路径无法读取及原因。
4. **面板自带的保护**（向用户说明即可）：启动超过 30 秒未完成会显示“无法启动插件面板”及处理步骤，并提供“重试连接”和“检查服务”按钮；单个请求 15 秒无响应即超时并给出可操作提示，首次读取失败时页面提供“重试”与“检查服务”；服务端对每个工具调用有超时守卫（查询/打开/检查 15 秒，执行命令为 `timeoutSeconds` + 20 秒），超时返回 `errorCode: "TIMEOUT"` 与处理建议，不会永久挂起。
5. **如实汇报**：只陈述健康检查与工具返回的事实，不编造服务已重启、端口状态或日志内容。

## 隐私与安全约束

- 不读取、不解密、不输出任何 `Password`、`Passphrase` 或 PIN 字段值；只能使用工具返回的 `hasSavedPassword` 布尔标记和密钥文件名。用户索要保存的密码时，说明本插件不提供密码读取，连接由 Xshell 使用自身保存的凭据完成。
- **保留 Xshell 自身的账号密码/证书交互**：不索取、不转述、不在命令行或参数中传递密码、口令或证书选择。会话未保存凭据、保存的密码失效、或服务器要求选择证书/确认主机密钥时，一律由 Xshell 在它自己的窗口中弹窗提示用户输入或选择（`needsPassword: true` / `awaitingInput: true`），插件不绕过、不代替用户完成该步骤，也不读取用户在弹窗中输入的内容；用户重输的密码仅作用于该 Xshell 窗口，不会写回原始会话文件。若连接时报“密码错误/认证失败”，如实说明并请用户在 Xshell 窗口中重新输入（或先在 Xshell 会话属性中更正并保存密码），不要尝试猜测或重试密码。
- 不读取密钥文件（`.pri` 等）内容，不修改原始会话文件或 Xshell 任何配置。`xshell_run_command` 只在系统临时目录创建原会话的临时副本并仅改写远程命令与日志采集项，命令结束或超时后立即删除；不要在对话中复述临时文件内容。
- 本地会话缓存文件只保存会话元数据（名称、分组、地址、端口、协议、用户名、密钥文件名、登录方式、是否已保存密码的布尔值、说明、代理、修改时间及已删除标记），不保存任何密码、口令、证书或密钥内容；默认位于 `%LOCALAPPDATA%\xshell-sessions\sessions-cache.json`（可用环境变量 `XSHELL_SESSIONS_CACHE` 覆盖）。`xshell_prune_sessions` 只删除缓存中标注为已删除的记录。
- 发起连接、执行远程命令都会产生外部可见操作：不要在用户未要求时调用 `xshell_open_session` 或 `xshell_run_command`；目标有歧义时先确认。
- 具有破坏性或会改变远程状态的操作（删除/覆盖文件、停止或重启服务、修改配置、安装/卸载软件、重启/关机等）必须先向用户确认具体命令，除非用户已明确给出该命令并要求执行。

## 已知限制

- 仅适用于 Windows 上安装了 Xshell 并保存过会话的环境；没有主机地址的会话（如默认模板）不会列出。
- `xshell_run_command` 仅支持 SSH 协议会话；依赖 Xshell 的“连接后执行远程命令”与日志采集，无法获取命令退出码；交互式命令（如 `vim`、`top`、需要输入确认的命令）不会自行结束，会在超时后返回部分输出，需用户在 Xshell 窗口中操作。读取 `top` 状态时应使用非交互形式（如 `top -bn1 | head -n 25`）。
- 需要人工交互的登录不会由插件自动完成：未保存凭据的会话返回 `needsPassword: true`，已保存密码失效/需要选择证书/确认主机密钥的会话在超时后返回 `timedOut: true` 与 `awaitingInput: true`；两者都需要用户在 Xshell 窗口中操作，插件只负责把命令排在其后自动执行。
- 插件服务进程由 Qoder 宿主托管，插件自身不能重启它；服务卡住时的恢复方式是重载插件（停用再启用）或重启 Qoder。
- 打开面板时若对话仍在生成回复，Qoder 宿主可能无法加载应用页面（停在“正在加载应用…”）；请等回复结束后重新打开。
- 面板的自动扫描仅在面板打开且页面可见时运行；面板关闭后不再扫描，再次打开时会立即重新读取最新会话。缓存的合并规则在服务端执行：重启 Qoder 或重新打开面板后，后台静默扫描只新增/更新会话，已删除的会话会一直保留在标注状态，直到用户在面板点击“清理已删除”或明确要求清理；会话目录读取不完整（存在不可读子目录/文件）时不会把缓存中的会话标注为已删除。缓存文件不可写时列表仍可使用，但更改不会持久化（`xshell_health_check` 的 `sessionsCache` 项会给出 `CACHE_UNWRITABLE` 提示）。
