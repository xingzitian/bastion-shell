# BastionShell 桌面版更新记录

## 0.9.9（2026-12-24）—— 移除 rsync 目录同步

> 与扩展 **0.4.24** 同步：把 rsync 目录同步**彻底砍掉**（桌面与扩展两边都不再提供）。
> 替代路径已足够：SFTP（直连）、`rz`/`sz`（目录先打 tar/zip）、部署任务 `uploads`、AI 的 `bastion_write`。

### 移除

- 桌面侧「目录同步」入口：`frontend/src/components/SyncDialog.tsx` 删除；`App.tsx` 去掉 import、`showSync` 状态、
  侧栏「⇅ 同步」按钮与弹窗渲染（`title="目录同步（rsync 块级增量）"`）。相邻侧栏按钮与其它弹窗不受影响。
- 适配层/类型：`frontend/public/shim.js` 删除 `syncDirectory` 及导出表项；`frontend/src/shared/types.ts`
  删除 `SyncResult` 与 `BastionApi.syncDirectory`。`statPath` 保留（仅用于拖拽分流判断）。
- 拖拽文件夹不再调用 rsync：`TerminalView.tsx` 改为复用全局 toast **明确提示**（不静默失败）——
  「文件夹不支持直接拖拽（rsync 已移除）：请先把目录打包成 tar/zip 再上传，或用「部署任务」上传目录里的文件」。
  判定先用 `dataTransfer.items` 的目录标记（WebView2/Chromium 拖文件夹时可能只给目录项、或给 size=0 的 File），
  未命中再用 `statPath` 兜底；**文件拖拽 → `rz` 上传路径保持不变**。
- 调查工具：`tools/rsync-probe/` 整个目录删除（`RESULTS.md`、`probes/` 各探针、`run-*.sh`、`reference/engine.ts`）。
- 文档/CI：README、README-给使用者、scripts/README、build.yml 中当前态的 rsync 描述/入口与调查工具引用清理；
  CHANGELOG 0.9.8 及更早历史条目保持原样（其中 rsync 字样是历史记录）。

### 替代路径（怎么传目录 / 大文件）

- **单个文件**：拖文件 / 上传按钮（SFTP 优先，失败回退 `rz`）；AI 用 `bastion_write`。
- **目录**：先本地打包（`tar -czf dir.tgz dir/` 或 zip）→ 当单文件上传 → 目标机解包。
- **部署任务**：阶段 `uploads` 直接上传目录里的文件（多文件 / 多阶段 / 跨档案），与扩展共用同一批任务。

### 为什么砍

- rsync 在**堡垒机（菜单 → 目标机 shell，pty 通道）**下支持很费劲：要在 pty 上桥接 rsync 二进制协议、
  处理版本/选项协商与收尾死锁；大文件传到 **~95% 会停住**的已知问题也一直没定位到应用层。
- 最初「拿 rsync 当 SFTP 替代 + 差分传输」的设想已放弃：SFTP、`rz`/`sz`、部署任务足够覆盖实际用法。

### 版本 / CI / 脚本

- 版本升 **0.9.9**：`version.go`、`wails.json`、`frontend/package.json` 三处 + `frontend/package-lock.json`
  顶层 `version` 与 `packages[""].version`（依赖未动）；`version_test.go` 动态校验通过。
- `.github/workflows/build.yml`：默认扩展 ref `v0.4.23` → **`v0.4.24`**（顶部说明、`extension_ref` input 说明、
  决定 ref 步骤、发布顺序注释同步）；README/资产名规则不变（`BastionShell-<ver>-win-x64`、
  `BastionShell-v<tag>-...`）；README 兜底注释 `0.9.8` → `0.9.9`。
- `scripts/README.md`、`scripts/build-desktop-dist-wsl.sh`、`scripts/smoke-release-zip.ps1` 示例/提示中的
  `0.9.8` → `0.9.9`、默认扩展 ref `v0.4.23` → `v0.4.24`；构建脚本的版本校验/动态读取逻辑未变。

### 验证（2026-12-24，WSL Debian / Node 22.23.4 / Go 1.27.3）

- 前端：`npx tsc --noEmit` **0 错**；`npm test` **25/25 通过**；`npm run build` 成功
  （`dist/index.html` 2.13 kB、CSS 45.49 kB、JS 664.57 kB；`dist/index.html` 仍含 `script-src 'self' 'unsafe-inline'`；
  `dist/shim.js` 与 bundle 中 `syncDirectory` 命中 0）。
- Go：`go vet ./...` **0 错**；`go test -count=1 ./...` **全绿**（含 `TestVersionMatchesWailsJSON`）。
- grep 审计：`frontend/src`、`frontend/public`、`*.go`、`scripts/`、`.github/` 中已无 `SyncDialog` / `syncDirectory` /
  `SyncResult` 的实现、导出、按钮或弹窗；`rsync` / `目录同步` 仅剩「已移除」说明（README / README-给使用者 /
  本 0.9.9 条目 / 拖拽提示文案）与 0.9.8 及更早历史；0.9.9 当前态里不再有 `tools/rsync-probe/` 引用。
- 未做（交接）：本任务不改扩展仓库、不 `git commit/push/tag`、不重打最终发布包；
  桌面 0.9.9 的 exe / zip 由 Lead/构建同学用包内脚本重打，扩展 0.4.24 由扩展侧同学发布。

## 0.9.8（2026-12-24）—— 全量对齐 VS Code 扩展 0.4.22 / 0.4.23

> 版本号直接从 0.9.3 跳到 0.9.8（0.9.4–0.9.7 未发布）：这一版把 0.9.3 之后所有改动
> （薄壳化/统一核心、凭据与先验本人、代理/agent、部署/报告/导入/历史/只读/监控/调试）
> 和**发行打包**一次收齐；目标就是「桌面版不再落后于扩展」。

### 架构：Go 壳 + 同一份 core（0.9.3 之后一直在做，0.9.8 收口）

- 终端 / 会话 / 执行 / 文件传输 / 端口转发 / MCP / **部署执行与报告** / 传输历史 / 监控采样
  全部由**扩展仓库的 CLI 宿主**（`src/cli` + `src/core` + `src/engine`）提供；`BastionShell.exe`
  只管窗口、WebView2、DPAPI、系统文件对话框、共享配置读写、拉起并守护 core。
- 发行包**内置 `bastion-cli/`**（从 `bastion-vscode` 的 `v0.4.23` 构建；CI 自动拉取构建，
  脚本 `scripts/build-desktop-dist-wsl.sh` 本地也能出包）。GitHub Release 同时上传
  `BastionShell-v0.9.8-windows-amd64.exe` 与 `BastionShell-v0.9.8-win-x64.zip`（zip 含 exe + bastion-cli + README-给使用者 + CHANGELOG）。

### 修复：`--proxy` 撞名导致桌面 UI 会话连不上（0.4.13 起的回归）

- 0.4.13 给所有 CLI 命令加「本地 SSH 代理 `--proxy`」后，桌面薄壳仍用 `ui --proxy http://127.0.0.1:18091`
  传 Go 壳反向代理地址 → core 把 Go 壳端口当成 SSH 代理，桌面 UI 开的所有会话都去 Go 壳端口做 CONNECT（HTTP 502）。
- 0.9.8 / 扩展 0.4.23：**`--proxy` 统一为本地 SSH 代理**（`ui` 也生效）；Go 壳反向代理地址改 **`--shell-base`**
  （`shell_cli.go` 已改）。`serve` 参数解析也不再会把 `--proxy`/`--host-key`/`--known-hosts` 的值当档案名。

### 新增 / 对齐的能力

- **部署任务（与扩展共用同一批）**：任务放 `~/.bastionshell/deploy-tasks/`（旧桌面 localStorage 任务首次打开部署页自动迁移）；
  支持 `stages` 多阶段 / 跨档案（先 A 档案做一段、成功后再去 B 档案）/ 引用另一个任务（`{task:"..."}`，禁止循环）；
  阶段失败默认拦后续（`continueOnError: true` 才继续）；失败判定含**命令退出码非 0 / 没等到结束标记 / 上传失败**；
  同一 (档案, 主机) 跨阶段复用会话；停止 = 跑完当前这台；高危命令确认。
- **部署页重写**：任务列表（配置错误 ⚠️）、新建/编辑（JSON 编辑 + 校验 + 选本地文件插入阶段 `uploads`）、删除、
  运行/批量、进度（阶段/主机/done）、停止、失败自动打开报告；报告与扩展同款（`阶段 → 主机 → 步骤`、输出/退出码/未执行原因），
  「重跑这台」按该主机出现的阶段重跑；报告落 `~/.bastionshell/deploy-reports/`（扩展也看同一份，`last.json` 同步）。
- **连接**：档案级**代理**（`socks5://` / `http://` / `direct` 强制直连；`BASTIONSHELL_PROXY` 全局覆盖），桌面 UI 会话生效；
  **SSH agent**（key 认证私钥路径留空或填 `.pub` → 走 1Password/OpenSSH/Pageant）；
  **连接调试**（环境变量 `BASTIONSHELL_DEBUG=1|2|3|v|vv|vvv`，日志落 `%APPDATA%\bastionshell\bastionshell.log`）。
- **`~/.ssh/config` 导入**：预览多选、同名默认不勾、可覆盖、ProxyJump/ProxyCommand 跳过并说明，批量写共享档案。
- **传输历史**：桌面「传输历史」弹窗（SFTP/rz/sz、方向、大小、耗时、成败原因、档案/远端路径；刷新/清空）；
  WS 上传/下载、CLI push/pull/read/write 都记进共享 `transferHistory.jsonc`。
- **只读锁**：会话工具栏一键只读（只拦人工键盘；MFA/上传/AI 不受影响），醒目标识。
- **性能监控条**：会话区小条（仅直连 Linux）：CPU%/内存%/网络；阈值黄/红；不支持/失败自动隐藏。
- **凭据**（0.9.3 之后补齐、0.9.8 正式发布）：🔑 凭据弹窗（密码/私钥口令存没存、哪边存、何时存；设置/替换/查看/删除/清孤儿）；
  查看/修改前先验本人（Windows Hello → 系统密码对话框 → 本地 PIN，与扩展共用 `vault-lock.json`）；
  删/改名档案时按身份迁移或清理 DPAPI 密码。
- **AI / MCP**：15 个工具（新增 `bastion_read` 原样读远端文件、`bastion_write` 内容走传输通道写文件 + sha256/chmod）；
  与扩展同一份实现、同一份 `mcp.json` 约定；端口冲突自动退让。
- **AI 新建连接**（`bastion_connect`）：密码经 stdin（DPAPI 现取）交给 core；支持密码/密钥/agent 档案。
- **前端**：新增部署页/报告弹窗/任务编辑器/导入/历史/监控条/只读/确认弹窗；旧 `DeployDialog` 移除；`global.d.ts` 补 `window.bastion` 类型。

### 打包 / 工程

- 桌面版本三处同步：`version.go`、`wails.json`、`frontend/package.json`（+ lock 顶层），新增 `version_test.go` 校验。
- `scripts/build-desktop-dist-wsl.sh`：WSL 一键构建扩展 CLI + 桌面前端 + exe + zip（支持 `--skip-cli` 快速重打、`--with-tests` 等）；
  `scripts/smoke-release-zip.ps1`：洁净目录解压→临时共享/HOME→headless 起 exe→确认用包内 `bastion-cli`、core/Go 壳响应正常→清理；
  `scripts/README.md` 写清用法/CI/发布顺序。
- `.github/workflows/build.yml`：CI 拉取可配置 ref（`extension_ref`/`EXTENSION_REF`，默认 `v0.4.23`）的扩展构建 `bastion-cli` → 组装 zip → 洁净冒烟 → artifact；Release 同时附 exe + zip。
- **发布顺序**：先推扩展 `v0.4.23` tag，再推桌面 `v0.9.8` tag。
- 构建环境：Debian WSL（Go 1.27.3 / wails / Node 22.23.4 / gcc-mingw-w64）；`go test ./...`、`go vet ./...` 全绿。

### 验证（2026-12-24，本地 WSL 测试台 + headless）

- Go：`go vet ./...` 0 错；`go test -count=1 ./...` 全绿（含新增 profile proxy/agent、serve/ui 参数、调试级别映射、版本一致等 13 条）。
- 前端：`npx tsc --noEmit` **0 错**（原有 96 条历史类型错误清零）；`npm test` 25/25；`npm run build` 通过（`dist/index.html` 2.13 kB、CSS 45.49 kB、JS 666.51 kB）。
- headless Edge（CDP，真实构建产物 + mock shim，真实计时）**53/53**：
  - 主流程 38/38：侧栏入口 → 部署页（列表/阶段/错误/旧 localStorage 迁移/最近报告）→ 新建/编辑（模板/插入 uploads 保留注释/保存/校验）→ 报告 iframe srcDoc 渲染 → **报告内脚本 postMessage → 「重跑主机」确认 → deployRerun → 轮询 → 报告刷新** → 无报告空态 → SSH 导入（已存在默认不勾/跳过原因/写 profile 字段）→ 传输历史（列表/失败原因/清空）。
  - 会话 15/15：监控条（CPU/内存/网络、阈值、非直连占位）→ 只读锁（开关/键盘拦截/按会话隔离/标识清理）。
- 真实 `shim.js` + 真实 CLI `ui`（WSL 临时共享目录，测试档案指向 `127.0.0.1:1`，无真实连接）：task CRUD/plan errors/needConfirm 形状/finished 形状/报告 desktop html/rerun/stop/ssh-config/transfer/monitor 契约联调通过；`T3` 的 `lastReport` 修复已包含在最终 CLI 构建。
- 发布包：`scripts/build-desktop-dist-wsl.sh` 全量构建成功 → `dist/BastionShell-0.9.8-win-x64/` + zip；`scripts/smoke-release-zip.ps1` 洁净冒烟通过（解压→临时共享/HOME/端口→headless 起 exe→确认用包内 `bastion-cli`、core `/api/profiles`、Go 壳 endpoint 正常→0 残留进程/端口）。
- 配套扩展 `bastion-vscode` 0.4.23：`npm test` 1172/1150/0 fail/22 skipped；部署引擎 e2e 70/70、zmodem 上传 14/14、扩展部署 e2e 64/64、deploy API 冒烟 21/21、杂项/控制报文 11/11（均用本地 WSL sshd 测试台 `127.0.0.1:2222` / `bastiontest` / key-only；`66.85.92.49` 当天网络不通）。
- **未做（如实说明）**：没有人工目视最终 exe 的窗口/布局（界面逻辑用 headless DOM + 真实 core 契约验证；用户按 README-给使用者 的验收路径走一遍即可）；真实堡垒机环境仍不可用（菜单自动走只单测）。

### 已知限制

- **rsync 目录同步**仍不含（扩展侧也是实验性未完成；桌面入口保持明确提示）。
- 部署的**堡垒机菜单自动走**与扩展共用 `menuHints.jsonc` 与核心纯函数，但桌面 0.9.8 只用假屏幕单测覆盖，
  **没有真实堡垒机环境做 e2e**（真实测试台是直连 sshd）；某家菜单认不出来时按扩展 README 在 `menuHints.jsonc` 加提示语。
- 桌面版仍需系统 **Node ≥ 22**（内置 `bastion-cli/`，但不含 Node 运行时）。
- VS Code 外壳专属（多窗口 MCP 主导、选中发给 AI、命令面板/设置形态）不照搬。

## 0.9.3（2026-11-23）

这一版**界面没动**，改的是后端与打包：桌面窗口里的 React 界面和以前一样，新增能力都是"背后的"。

### 新增：CLI 宿主入口（后端）

桌面后端多了 5 条路由，用来让 CLI 宿主（同一份 `src/core`）为界面提供终端：

| 路由 | 作用 |
|---|---|
`GET /api/shell/cli?profile=<档案>` | 起 CLI 宿主（单条会话），302 跳到它的网页终端 |
`GET /api/shell/cli?profiles=a,b` | 会话组：多条会话共用一个 MCP 端点 |
`POST /api/shell/cli/start` | 带密码启动（密码经子进程 **stdin**，不进 argv、不落盘） |
`POST /api/shell/cli/stop` | 收掉 CLI 子进程 |
`GET /api/shell/endpoint` | 当前薄壳状态：termUrl / mcpUrl / token / **pid** / writeError |
`GET /api/shell/fs-probe` | 诊断用：从应用进程视角逐个目录试写（排查权限问题） |

界面上对应两个入口：档案行的 **⚡**（单条）、侧边栏的 **🗂 组**（多条）。
顶栏会显示 MCP 地址，并支持"复制客户端配置"。

### 新增：headless 模式

`BASTIONSHELL_HEADLESS=1` 时只起后端 + MCP，不开窗口 —— 用于没有桌面环境时验证 HTTP 链路。

### 修复

- **子进程不再抖黑窗**：spawn CLI 时使用 `HideWindow + CREATE_NO_WINDOW`
  （之前每点一次 ⚡ / 每次起会话组会闪一个控制台窗口）。
- **不再留孤儿 node**：CLI 带 `--parent-pid`，桌面被强杀后 5 秒内自行退出
  （之前强杀桌面会留下一堆 `node out/cli/main.js serve`）。
- **CLI 入口自动探测**：环境变量 → exe 同级 `bastion-cli/out/cli/main.js` → 往上 3 层找仓库。
  找不到时报错会**列出试过的每个路径**。
- **主机指纹校验**（CLI 侧）：默认按 `known_hosts` 的 TOFU 语义，指纹不一致直接拒绝连接。

### 统一核心收口：Go 只剩「壳」

这一版的收尾动作是**删代码**：终端/会话/执行/上传/端口转发/MCP 都只在 `src/core` 里实现一份，
Go 侧那套（约 6.6k 行）全部删掉。删完 Go 只剩做不到交给 Node 的事：

- 窗口 / WebView2（Wails 本体）
- **DPAPI 存密码**（`/api/secret`）
- **系统文件对话框**（`/api/pick-files`）
- 把界面读到的文件字节落成**本地临时文件**（`/api/upload`，core 的 SFTP 需要真实路径）
- 隐藏拉起 core 的界面后端（18090）并替它写 `mcp.json`
- 档案/快捷命令/转发规则的共享文件读写（`/api/profiles` 的写操作、`/api/quick-commands`、`/api/forwards`）

`server.go` 从 368 行降到 80 行：`/ws`、连接池、MFA 交互、终端会话全部删除。
「AI 访问」页的数据改由 core 出（`/api/ai-access`，字段名与旧版一致，界面不用改）。

### 修复（收口时暴露出来的三个真问题）

- **点 ⚡ 会杀掉界面后端**：核心界面后端和 ⚡ 终端原来共用同一个进程句柄，
  而「换一组档案」会先杀旧进程 —— 于是点 ⚡ 就把 18090 杀了。现在分成两个句柄。
- **界面能看不能改档案**：`/api/profiles` 的 POST/DELETE 落在代理名单之外 → 404。
- **刚强杀过的桌面要等几秒才能再开**：18090 被上一个进程短暂占住时，core 现在会重试 12 次（每 500ms），
  并且不再有「退回 Go 后端」这条假退路（Go 已经没有 `/ws` 了，退回去只会更糊涂）。

### 补齐三处和扩展不一样的地方（2026-11-23 晚）

统一核心之后有三处「工具在、能力不在」的坑，这一版补掉：

- **AI 新建连接（`bastion_connect`）在桌面能用了。**
  之前桌面这条链路建 `CliHost` 时没注入 `connectSession`，调用会回「宿主没有开启这个能力」。
  现在 Go 启动核心后端时，把 DPAPI 里存过的**档案密码**经 **stdin** 传给它（与 ⚡ 那条
  `--passwords-stdin` 同一套：不进 argv、不落盘），`ui` 模式也注入了连接回调。
  密钥认证的档案直接能连；密码档案要有存过的密码（先在桌面里用 ⚡ 连一次就会存）。
- **上传落到 shell 当前目录。** SFTP 没有 cwd 的概念（`realpath('.')` 只会给 home），
  所以「`cd /opt/app` 再拖文件」会传错地方。现在上传前先问一次会话的 `pwd`，
  文件就落在用户当前所在目录 —— 和旧版 rz 的行为一致。部署上传走同一条路径，一起修好。
- **终端里的 `rz`/`sz` 回来了。** 桌面终端以前靠 Go 内嵌的 trzsz，⑤ 删传输层时一起没了。
  现在 core 的 `ZmodemSessionController`（扩展侧一直在用的那个）接在 WS 会话上：
  远端 `sz 文件` 会自动收下来存到 `~/Downloads/BastionShell`，进度显示在界面的传输面板里。
  上传请用「上传」按钮（走 SFTP，更快也更稳）；在终端里手敲 `rz` 没有选文件的入口，会明确说明并中止。

### 顺带：凭据弹窗 + 清单（和扩展共用）

**查看 / 修改凭据前要先验本人**：Windows 上调 Windows Hello（WinRT，PowerShell 执行，不用打包
原生 exe）；这台机器没配 Hello（真机实测返回 `DeviceNotPresent`）就用**本地 PIN** ——
弹窗里可以直接设（只存 scrypt 哈希到 `~/.bastionshell/vault-lock.json`，和 VS Code 扩展**共用同一个 PIN**），
连续错 5 次冷却 30 秒，验过 5 分钟内不再问。

> 门禁不是加密：密码仍在 DPAPI 里，只是"读出来"之前要过一道本人确认。

桌面侧边栏多了 **🔑 凭据**：一个表，列出每个档案的
`密码 / 私钥口令` 是否已存、存在哪边（桌面 DPAPI / 扩展钥匙串）、什么时候存的，
可以设置 / 替换 / 查看 / 删除**桌面自己**那份；下面单独一区是**孤儿凭据**
（改名/删除档案后留下的），能看见并清掉。

数据来自两边共写的 `<共享目录>/credentials.json`（`key / kind / owner / updatedAt`，
**不含明文也不含密文**）。桌面存/删密码时会自动维护它，所以扩展的「凭据管理」面板
和这里的表看到的是同一份事实。

另外：**桌面删档案时会顺手处理它的密码** —— 如果还有同一台机器（host/port/用户名/私钥一致）
的档案接手，密码搬过去（改名场景）；没有接手者就清掉；分不清（同身份多条）则原样留着，
变成一个可见的孤儿，由你在弹窗里决定。清单坏了只影响显示，不影响密码本身。

### 打包

桌面发行包内置 `bastion-cli/`（约 10MB，**不含 Node 运行时**），换台机器只需 Node ≥ 22。
`npm pack` 出来的 CLI 包约 396KB，可 `npm install -g` 当命令用。

### 已知限制

- `bastion_connect` 需要**密码已存过**（DPAPI）：桌面没存过密码的密码档案连不上，
  报错会直说「先在桌面里用 ⚡ 连一次」。密钥认证的档案不受影响。
- 桌面终端里的 `rz` 没有交互式选文件的入口（上传走「上传」按钮 / SFTP）；`sz` 正常。
- 桌面原有功能（多标签 / 分屏 / SFTP / 部署 / 端口转发）现在**全部跑在 core 上**，
  界面与行为未变；代价是这些能力依赖本机 Node ≥ 22（发行包已内置 CLI，但仍需系统 Node）。
- ⚡/🗂 走的是 CLI 宿主，与桌面原会话是两条独立通道（原会话也在 core 上，只是另一条连接）。
- 从**工作区目录内**启动本 GUI 会因 WebView2 权限问题报 `800700aa`（详见开发文档），
  发行副本请放在工作区之外。

## 0.9.2（2026-10-22）

- 同步 elicitation 门槛（没声明的客户端不给 InputRequiredResult）。
