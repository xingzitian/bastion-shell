# BastionShell（Wails 原生窗口版）

<!-- 第一行动态（数字/版本自己更新）；第二行是平台与技术栈，属固定事实 -->
[![Build](https://github.com/xingzitian/bastion-shell/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/xingzitian/bastion-shell/actions/workflows/build.yml)
[![license](https://img.shields.io/github/license/xingzitian/bastion-shell?color=blue)](LICENSE)
[![last commit](https://img.shields.io/github/last-commit/xingzitian/bastion-shell)](https://github.com/xingzitian/bastion-shell/commits/main)
[![go version](https://img.shields.io/github/go-mod/go-version/xingzitian/bastion-shell?logo=go&logoColor=white)](go.mod)

[![平台](https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Windows%20x64-0078D6?logo=windows&logoColor=white)](#构建debian-wsl交叉编译到-windows)
[![WebView2](https://img.shields.io/badge/%E4%BE%9D%E8%B5%96-WebView2-0078D6?logo=windows&logoColor=white)](https://developer.microsoft.com/microsoft-edge/webview2/)
[![Node](https://img.shields.io/badge/%E8%BF%90%E8%A1%8C%E6%97%B6-Node%20%E2%89%A5%2022-339933?logo=nodedotjs&logoColor=white)](#运行)
[![Wails](https://img.shields.io/badge/Wails-v2-DF0000?logo=wails&logoColor=white)](https://wails.io/)
[![React](https://img.shields.io/badge/React-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![xterm.js](https://img.shields.io/badge/xterm.js-4B5563?logo=xtermjs&logoColor=white)](https://xtermjs.org/)

> 仓库：<https://github.com/xingzitian/bastion-shell> ·
> 问题反馈：<https://github.com/xingzitian/bastion-shell/issues> ·
> 第三方组件与许可：见 [THIRD-PARTY.md](THIRD-PARTY.md) ·
> **给使用者看的说明**：[README-给使用者.md](README-给使用者.md)

BastionShell 的 Wails 壳：Go 后端 + 内嵌 React 前端，打包成 Windows 原生窗口程序（WebView2）。
**0.9.8 起是「Go 壳 + 同一份内核」**：窗口里的终端 / 会话 / 执行 / 上传 / 转发 / MCP / 部署执行与报告 /
传输历史 / 监控采样都由 **`bastion-vscode` 的 CLI 宿主**（`src/cli` + `src/core` + `src/engine`）提供，
本仓库只负责窗口、WebView2、DPAPI、系统文件对话框、共享配置读写、拉起并守护 core。
**桌面 0.9.9 已全量对齐扩展 0.4.24**；**rsync 目录同步已彻底移除**（0.4.24 / 0.9.9 两边都不再提供）：
目录/大文件请走 SFTP / `rz` / 部署任务，目录先打包成 tar/zip。

> 完整能力对照与边界：[`bastion-vscode/docs/two-flavors.md`](https://github.com/xingzitian/bastion-vscode/blob/main/docs/two-flavors.md)
> （那份文档正文的"两套独立实现"是 2026-09 的历史记录；顶部有 2026-12-24 的现状说明）。

## 0.9.9 能力一览（对齐扩展 0.4.24，同一份 core）

| 能力 | 现状 |
|---|---|
| 终端 / 多标签 / 分屏 / 高亮规则 / OSC52 | ✅ 桌面独有形态（React + xterm.js；窗口内） |
| MCP 出口 / 15 个工具 | ✅ 同一份实现（含 `bastion_read` / `bastion_write`、`bastion_connect`、push/pull/wait/job/cancel…） |
| 命令执行语义 / 传文件 / 代理 / SSH agent / 连接调试 | ✅ 同一份 `core` + `engine`（`--proxy` 本地代理、`--shell-base` Go 壳地址） |
| **部署任务（多阶段 / 跨档案 / 引用 / 失败拦后续 / 报告 / 重跑）** | ✅ 共享 `~/.bastionshell/deploy-tasks`、`deploy-reports`；桌面部署页 + 报告弹窗（同一套计划/判定/报告 + CLI 引擎） |
| 传输历史 | ✅ 共享 `transferHistory.jsonc`；桌面弹窗（WS 上传/下载、CLI push/pull/read/write 都记） |
| `~/.ssh/config` 导入 | ✅ 桌面对话框（预览多选/同名跳过/覆盖/跳过原因） |
| 凭据管理 + 先验本人 | ✅ 共享 `credentials.json` / `vault-lock.json`；DPAPI + Windows Hello/系统密码/本地 PIN |
| 只读锁 / 性能监控条 | ✅ 桌面形态（会话工具栏「只读」；直连 Linux 监控条） |
| 档案代理 / SSH agent | ✅ 档案编辑里填 `proxy`；key 认证私钥路径留空或 `.pub` → 系统 agent |
| rsync 目录同步 | ❌ 已移除（0.4.24 / 0.9.9）：目录请打包成 tar/zip 走 `rz`/SFTP，或用部署任务（见文末） |
| VS Code 外壳专属 | 不照搬：多窗口 MCP 主导、选中内容发给 AI、VSCode 命令/设置/侧边栏形态 |

**共享文件**（`~/.bastionshell/`，和 VS Code 扩展同一份；`BASTIONSHELL_SHARED_DIR` 可覆盖目录）：

| 文件/目录 | 内容 |
|---|---|
| `profiles.jsonc` | 连接档案（主机/端口/用户/认证方式/私钥路径/模式/代理） |
| `habits.jsonc` / `dangerRules.jsonc` / `menuHints.jsonc` | 个人习惯 / 高危命令规则 / 堡垒机菜单识别 |
| `credentials.json` / `vault-lock.json` | 凭据元数据清单 / 先验本人的 PIN 与冷却 |
| `transferHistory.jsonc` | 传输历史 |
| `deploy-tasks/*.jsonc` | 部署任务（`stages` 多阶段/跨档案/`{task}` 引用；扩展/桌面共用） |
| `deploy-reports/` | 部署报告（`deploy-*.md` + `.json` 副本 + `last.json`） |

桌面自己的运行文件在 `%APPDATA%\bastionshell\`：`mcp.json`、`bastionshell.log`、窗口/Token 等；
`BASTIONSHELL_PROXY`（全局代理）、`BASTIONSHELL_DEBUG=1|2|3|v|vv|vvv`（连接调试，日志进 `bastionshell.log`）。

## 架构

```
原生窗口 (Wails / WebView2)
  └─ 前端 React (frontend/dist，含 shim.js)
       ├─ WebSocket → ws://127.0.0.1:18090/ws    (SSH 连接/会话/上传/转发/zmodem)
       └─ HTTP      → http://127.0.0.1:18090/api  (档案/部署/传输历史/ssh-config/监控/上传预处理)
          └─ 部分壳能力反代 → Go 壳 (127.0.0.1:18091)：DPAPI(/api/secret,/api/credentials,/api/verify-user)、
             文件落临时(/api/upload,/api/pick-files)、转发规则/快捷命令/档案写

core CLI 宿主（node <内置 bastion-cli>/out/cli/main.js ui --port 18090 --shell-base http://127.0.0.1:18091）
  ├─ src/cli       uiServer(HTTP+WS) / host(会话+MCP) / mcp / termServer / deployRoutes / miscRoutes / monitor
  ├─ src/engine    connect(SSH/代理/agent/known_hosts) / session(exec 哨兵+退出码) / sftp / bastionNav / zmodemUpload / deployEngine
  ├─ src/core      deployPlan/deployStore/deployReport/deployReportView、transferHistory、transferPath、sftpTransfer、
  │                proxyTunnel、menu、danger、habits、connectionDebug、sshConfig、sysMonitor、mcpTools…
  └─ MCP 端点     http://127.0.0.1:39311/mcp（Bearer token；与扩展共用 mcp.json 约定，冲突自动退让）

BastionShell.exe（Go）：
  main.go / app.go             Wails 入口、窗口
  server.go / shell_routes.go  Go 壳 HTTP（18091）：secret/credentials/verify-user/upload/pick-files/... + CORS
  shell_cli.go / shell_cli_*.go 找并拉起 core（--shell-base）、守护父进程、⚡/🗂 会话、--passwords-stdin
  profile.go / shared_config.go / shared_rules.go / jsonc.go   共享 profiles 与规则读写（只改认识的字段，保留未知字段）
  credential_index.go / credential_routes.go / user_verify.go / vault_lock.go / secrets*.go  凭据清单、先验本人、DPAPI
  danger.go / termtext.go / tailbuf.go / version.go    规则/文本/缓冲/版本
```

> 后端「会话 / 执行 / MCP / 上传 / 转发 / 部署执行」已全部在 core（0.9.3 之后删掉了 Go 里那套旧实现）；
> Go 壳只保留上面这些壳能力。`frontend/public/shim.js` 把旧 `window.bastion.*` 翻译成 core 的 HTTP/WS
> （以及新增的部署/杂项方法），所以界面只认 `window.bastion` 一层。

## 前端

界面是 React + TypeScript（xterm.js 做终端），源码就在本仓库：

| 目录 | 是什么 |
|---|---|
| `frontend/src/` | 界面源码（`App.tsx`、`components/`、`store/`、`lib/`；`shared/types.ts` 类型；`global.d.ts` 声明 `window.bastion`） |
| `frontend/public/shim.js` | **适配层**：`window.bastion.*` → core 的 HTTP/WS（含 `deploy*`/`transferHistory`/`monitorSample`/`sshConfigCandidates`）；被 vite 原样复制进 `dist/`，在 bundle 之前加载 |
| `frontend/index.html` | 入口页（CSP 的 `connect-src` 要放开 `ws://127.0.0.1:18090`） |
| `frontend/dist/` | 构建产物（**不入库**；`npm run build` 生成，`go:embed` 嵌进 exe） |

部署相关组件：`DeployPage.tsx`（任务列表/运行/进度/旧任务迁移）、`DeployTaskEditor.tsx`（JSON 编辑/校验/插入 uploads）、
`DeployReportDialog.tsx`（iframe 渲染 `/api/deploy/report/latest` 的 desktop HTML + 监听 `rerunHost` postMessage）；
`lib/deployRun.ts`、`lib/deployMigration.ts`、`lib/reportHtml.ts`。
其它组件（0.9.8 引入、0.9.9 沿用）：`MonitorBar.tsx`、`SshConfigImportDialog.tsx`、`TransferHistoryDialog.tsx`、`ConfirmDialog.tsx`、`store/readOnly.ts`。
旧的 `DeployDialog.tsx`（localStorage + sleep/writeSession 的部署）已移除。

单独改界面调试：

```bash
cd frontend
npm ci
npm run build            # 产出 frontend/dist（WSL/Windows 均可；Node ≥ 22）
```

> ⚠️ 不要单独跑 `go build`：`main.go` 有 `//go:embed all:frontend/dist`，dist 不存在会编译失败。用 `wails build`。

## 构建（Debian WSL，交叉编译到 Windows）

本机/CI 的工具链：Go 1.27（或 ≥1.25）、Wails CLI、mingw-w64（posix 线程模型）、Node ≥ 22、gcc。
当前 WSL Debian 已就绪（`~/.local/go/bin/go`、`~/go/bin/wails`、`x86_64-w64-mingw32-gcc`、nvm Node 22）。

**出完整发布包（exe + 内置 `bastion-cli/` + README + CHANGELOG + zip）**——推荐：

```bash
# 在 Debian WSL 里执行；默认从 sibling ../bastion-vscode 构建 CLI（可用 --ext-dir 指定）
bash scripts/build-desktop-dist-wsl.sh
# 快速重打（复用已构建的 CLI；改 Go/前端时用）：加 --skip-cli
# 只出 exe（不打包 CLI/zip）：bash build-win.sh
```

产物：`../dist/BastionShell-0.9.9-win-x64/`（`BastionShell.exe`、`bastion-cli/`、`README-给使用者.md`、`CHANGELOG.md`）
与 `../dist/BastionShell-0.9.9-win-x64.zip`（顶层目录 `BastionShell-0.9.9-win-x64/`）。
脚本会校验三处版本一致（`version.go`/`wails.json`/`frontend/package.json`）、构建扩展 CLI（`npm run compile` +
`tools/make-portable-cli.mjs`）、构建前端 + `wails build -s -platform windows/amd64`、组装、自检（exe ≥5MB、zip 必备条目、体积上限）。
选项与细节见 [`scripts/README.md`](scripts/README.md)。

**洁净冒烟**（解压 zip → 临时共享/APPDATA/端口 → headless 起 exe → 确认用包内 CLI）：

```powershell
pwsh scripts/smoke-release-zip.ps1
```

**CI**（`.github/workflows/build.yml`）：Windows runner 构建前端 + Go + exe，并 checkout
`xingzitian/bastion-vscode`（ref 优先级：`workflow_dispatch` 的 `extension_ref` → repo variable `EXTENSION_REF` → 默认 `v0.4.24`）
构建 `bastion-cli` → 组装 zip → 冒烟 → artifact；`v*` tag 时 Release 同时上传
`BastionShell-v<tag>-windows-amd64.exe` 与 `BastionShell-v<tag>-win-x64.zip`。
**发布顺序：先推扩展 `v0.4.24` tag，再打桌面 `v0.9.9` tag**（否则 CI 拉不到扩展 ref）。

构建要点：
- mingw 用 **posix** 变体（`x86_64-w64-mingw32-gcc-posix`），win32 变体不支持 cgo 的 `-mthreads`；
- `wails build -s` 跳过它自己的前端构建（我们已 `npm run build`）；`frontend:install/build` 在 `wails.json` 里保持默认；
- `baseline` 构建（WSL）：`wails build -s -platform windows/amd64 -trimpath -ldflags "-s -w"` 约 20–50s。

## 运行

双击 `BastionShell-0.9.9-win-x64\BastionShell.exe`。程序启动后：
隐藏拉起 core（`node <包内>/bastion-cli/out/cli/main.js ui --port 18090 --shell-base http://127.0.0.1:18091 …`），
Go 壳占 18091，窗口加载 React 界面；需系统 **Node ≥ 22**。
放到**工作区目录之外**再启动（某些受控目录会因 WebView2 权限报 `800700aa`）。

## 目录

```
main.go / app.go        Wails 入口、窗口、initLog（%APPDATA%\bastionshell\bastionshell.log）
server.go               Go 壳 HTTP（18091）路由/CORS
shell_routes.go         壳能力：/api/upload、/api/pick-files 等
shell_cli.go / *_*.go   找/拉起 core（--shell-base/--parent-pid/--passwords-stdin）、⚡/🗂 会话、--proxy 透传
profile.go              共享 profiles.jsonc 读写（保留未知字段、DPAPI 密码迁移）
shared_config.go / shared_rules.go / jsonc.go   共享配置/规则/JSONC 读写
credential_index.go / credential_routes.go      共享 credentials.json + /api/credentials
user_verify.go / vault_lock.go / secrets*.go    先验本人（Hello/CredUI/PIN）、DPAPI
danger.go / termtext.go / tailbuf.go            高危规则、文本整理、滚动缓冲
version.go               程序版本（三处一致，version_test.go 盯着）
assets.go / assets/      图标等嵌入资源
frontend/                React 源码 + shim.js + dist（构建产物）
scripts/                 build-desktop-dist-wsl.sh / smoke-release-zip.ps1 / README.md
build-win.sh             只出 exe 的旧脚本（PATH/CC 已补，仍可用）
build/                   图标 + Windows 资源 + 产物（build/bin）
```

## 测试

```bash
# Go 单测（WSL 里；不需要外部环境）
export PATH=$HOME/.local/go/bin:$HOME/go/bin:$PATH
go vet ./... && go test ./...
```

- 桌面契约/真机 e2e 脚本在**扩展仓库** `tools/`：`shell-ui-contract-e2e.mjs`、`desktop-core-ui-e2e.mjs`、
  `desktop-smoke-e2e.mjs`、`desktop-verify-user-e2e.mjs`、`desktop-session-e2e.mjs`、`desktop-zmodem-e2e.mjs`；
  跑前先按脚本顶部说明准备（临时共享目录/测试台；默认针对 `build/bin/BastionShell.exe` 或发布副本）。
- 本地测试台（真 SSH）：扩展仓库 `tools/ssh-testbed/`（WSL 里起 sshd `127.0.0.1:2222`，用户 `bastiontest`，
  只允许密钥 `%LOCALAPPDATA%\Temp\bastion-e2e\id_ed25519_2222`；WSL 里装了 lrzsz）。扩展侧
  `C:/Temp/deploy-engine-e2e.cjs` / `misc-control-e2e.cjs` 用它验证部署引擎（SFTP/rz/多阶段/失败拦后续/停止/报告）、
  `~/.ssh/config` 候选、传输历史、监控、WS key/agent 连接。
- **真实堡垒机**没有自动化测试环境：`bastionNav`（headless 菜单自动走）用假 `ShellChannel` 的抓屏样本单测覆盖；
  真实测试台只有直连 sshd。某家堡垒机菜单认不出来时，按扩展 README 在 `menuHints.jsonc` 加提示语（两边共用）。

## 目录 / 大文件怎么传 & 为什么砍掉 rsync

**rsync 目录同步已彻底移除**（扩展 0.4.24 / 桌面 0.9.9）：桌面侧入口、类型/shim 与调查工具全部删除；
拖拽文件夹不再尝试同步，而是明确提示改用下面的替代路径。

- **单个文件**：拖文件 / 上传按钮（SFTP 优先，失败回退 `rz`）；AI 用 `bastion_write`（内容走传输通道写单文件）。
- **目录**：先在本地打包（`tar -czf dir.tgz dir/` 或 zip），再当单文件上传，到目标机解包。
- **部署任务**：阶段里的 `uploads` 直接上传目录里的文件（多文件 / 多阶段 / 跨档案），与 VS Code 扩展共用同一批任务。

为什么砍：rsync 在堡垒机（菜单 → 目标机 shell，pty 通道）下的支持很费劲——本地测试台虽能端到端跑通，
但要在 pty 上桥接 rsync 二进制协议、处理版本/选项协商与收尾死锁；而且**大文件传到 ~95% 会停住**的已知问题
一直没定位到应用层。最初「拿 rsync 当 SFTP 替代 + 差分传输」的设想也随之放弃：SFTP、`rz`/`sz` 与部署任务已够用。
历史调查记录保留在 git 历史与 0.9.8 及更早的 CHANGELOG 中。
