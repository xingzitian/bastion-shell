# BastionShell 0.9.9 使用说明（Windows 原生窗口版）

> 这是 **0.9.9 全量对齐版**：桌面版把 VS Code 扩展（0.4.24）的能力整套带上 ——
> 多阶段部署与报告、代理、SSH agent、传输历史、`~/.ssh/config` 导入、只读锁、性能监控、
> 连接调试、凭据管理（含先验本人）等。**核心执行与 VS Code 扩展共用同一份代码**，
> 所以两边行为一致、共享同一批档案 / 任务 / 报告 / 历史。
> 0.9.9 同时**彻底移除了 rsync 目录同步**（扩展 0.4.24 / 桌面 0.9.9）：目录/大文件请先打包成
> tar/zip 再上传，或用「部署任务」上传目录里的文件。

## 一、包里有什么

```
BastionShell-0.9.9-win-x64/
├─ BastionShell.exe        ← 双击运行（Windows 原生窗口，WebView2）
├─ bastion-cli/            ← 内置核心（Node CLI 宿主；不要删）
├─ README-给使用者.md       ← 本文件
└─ CHANGELOG.md            ← 更新记录
```

**运行要求**

- Windows 10/11 x64 + WebView2（Win11 自带；Win10 一般也已装，没有会自动提示安装）
- **Node.js ≥ 22**（`node` 在 PATH 里；`bastion-cli/` 已内置，但运行时需要系统 Node）
- 解压到**工作区目录之外**（比如 `C:\Users\你\Desktop\BastionShell-0.9.9-win-x64\`）。
  放在某些工作区/受控目录里启动会因 WebView2 权限报 `800700aa`。

## 二、三步上手

1. **加档案**：左侧「＋」新建连接档案 —— 填主机、端口、用户名、认证方式（密码 / 私钥 / 系统 SSH agent）；
   `代理` 可填 `socks5://127.0.0.1:7890` / `http://127.0.0.1:7891`，写 `direct` 强制直连，留空=直连。
   也可以设环境变量 `BASTIONSHELL_PROXY` 作全局代理（**它优先于档案设置**，包括 `direct`；要按档案分流就别设它）。
   堡垒机档案把模式设为 `bastion`，连上后照常过菜单。
2. **连接**：档案行点 **⚡**（单条）或侧边栏 **🗂**（多条会话组，共用一个 MCP 端点）；也可以点档案卡片直接连。
   密码可勾选「保存到本机」（Windows DPAPI 加密；与 VS Code 扩展共用凭据清单）。
3. **用**：窗口里就是终端（多标签 / 分屏 / 关键词高亮 / OSC52 剪贴板）。
   需要上传就拖文件/上传按钮（SFTP 优先，失败回退 `rz`）；需要部署就点侧栏「部署任务」；
   要让 AI 干活，在「AI 访问」里复制 MCP 配置给外部 AI 客户端。

## 三、能力一览（0.9.8 起对齐，0.9.9 沿用）

**部署任务（多阶段 / 跨档案 / 调用另一个任务）**

- 与 VS Code 扩展**共用同一批任务**：`~/.bastionshell/deploy-tasks/*.jsonc`（扩展里建的任务桌面直接能跑，反之亦然）。
  旧版桌面存在 localStorage 里的任务，第一次打开部署页会自动迁移过来。
- 任务写法：一个任务 = 有序 `stages` 阶段；每阶段自己的 `profile` / `hosts` / `preCommand` / `uploads` / `script`；
  **不同阶段可以是不同档案**（先 A 机档案做一段，成功后再去 B 机档案）；阶段里写 `{ "task": "另一个任务" }`
  可直接调用已有任务（按文件名 id 优先、其次任务名；禁止循环引用）。
- **阶段失败默认拦后续**（后续阶段标「未执行」）；阶段写 `"continueOnError": true` 才继续。
- **失败判定**：连接/菜单失败、命令没等到结束标记、**命令退出码非 0**、上传报错/拒收（按设置跳过同名不算）。
  `sudo -i` 这类交互式命令没有退出码，不算失败。
- **同一 (档案, 主机) 跨阶段复用会话**：`cd` / `sudo -i` / `export` 状态跨阶段保留。
- 部署页：任务列表（配置错误会标 ⚠️ 并写明原因）、新建/编辑（JSON 编辑 + 校验 + 选本地文件插入 `uploads`）、
  删除、运行 / 批量运行、停止（跑完当前这台再停）、进度（阶段 / 主机 / 完成数）、
  高危命令确认（`rm -rf /` 之类按共享 `dangerRules.jsonc`）、**报告自动打开**。
- **报告**与扩展同一套：按 `阶段 → 主机 → 步骤` 分组、每条命令输出、退出码、未执行原因；
  「重跑这台」= 重跑该主机出现的所有阶段。报告落在 `~/.bastionshell/deploy-reports/`
  （扩展里也能打开同一份；`last.json` 指针同步）。

**连接相关**

- **本地代理**：档案级 `proxy`（SOCKS5 / HTTP CONNECT）；`BASTIONSHELL_PROXY` 环境变量作全局覆盖；
  写 `direct` 强制直连。桌面 UI 的会话也走它（`--proxy` 语义已统一，旧的 Go 壳地址改用 `--shell-base`）。
- **SSH agent**：密钥认证档案的私钥路径留空（或填成 `.pub`）= 走系统 SSH agent（1Password / OpenSSH / Pageant）。
- **连接调试**：启动前设环境变量 `BASTIONSHELL_DEBUG=1|2|3|v|vv|vvv`（`-v` 阶段时间线 + 等待心跳、
  `-vv` 细节、`-vvv` ssh2 协议级日志）；桌面会把它映射成 `-v/-vv/-vvv` 传给 core 与 ⚡ 终端宿主，
  日志落 `%APPDATA%\bastionshell\bastionshell.log`（`[core-ui]` = 界面后端、`[cli-serve]` = ⚡ 终端）。
- **`~/.ssh/config` 导入**：侧栏「导入 ~/.ssh/config」→ 预览多选（同名默认不勾、可覆盖；
  ProxyJump/ProxyCommand 跳过并列出原因）→ 批量写入共享档案。
- **传输历史**：侧栏「传输历史」→ 看最近上传/下载（方法 SFTP/rz/sz、大小、耗时、成败与原因、档案/远端路径），
  可刷新/清空；与扩展共用 `transferHistory.jsonc`。
- **只读锁**：会话工具栏「只读」——开启后拦住人工键盘输入（MFA / 上传 / AI 不受影响），防手滑。
- **性能监控条**：会话区小条（直连 Linux）：CPU% / 内存% / 网络速率；阈值黄/红提醒；非直连或采样失败自动隐藏。

**凭据与安全（0.9.3 之后已补齐、0.9.8 起正式发布，0.9.9 沿用）**

- 「🔑 凭据」弹窗：每个档案的密码/私钥口令**存没存、存在哪边（桌面 DPAPI / 扩展钥匙串）、何时存**；
  可设置/替换/查看/删除、清孤儿；查看或修改前先验本人（Windows Hello → 系统密码对话框 → 本地 PIN；
  与扩展共用 `vault-lock.json`，连续错 5 次冷却 30 秒）。
- 删除/改名档案时按身份迁移或清理 DPAPI 密码（与扩展 `profileSecretMigration` 同一套规则）。
- AI 访问 / MCP：**15 个工具**（新增 `bastion_read` 原样读远端文件、`bastion_write` 内容走传输通道写文件），
  与扩展同一份实现；令牌/绑定/端点见「AI 访问」页；MCP 默认 `127.0.0.1:39311`，与扩展冲突时自动退让到随机端口。

## 四、共享文件（与 VS Code 扩展共用）

| 路径 | 内容 |
|---|---|
| `~/.bastionshell/profiles.jsonc` | 连接档案（主机/端口/用户/认证方式/私钥/模式/代理） |
| `~/.bastionshell/habits.jsonc` / `dangerRules.jsonc` / `menuHints.jsonc` | 个人习惯 / 高危规则 / 堡垒机菜单识别 |
| `~/.bastionshell/credentials.json` / `vault-lock.json` | 凭据元数据清单 / 先验本人的 PIN 与冷却状态 |
| `~/.bastionshell/transferHistory.jsonc` | 传输历史（扩展/桌面/CLI 都记） |
| `~/.bastionshell/deploy-tasks/*.jsonc` | 部署任务（扩展/桌面共用） |
| `~/.bastionshell/deploy-reports/` | 部署报告（md + 结构化 json + `last.json`） |
| `%APPDATA%\bastionshell\mcp.json` | MCP 端点与令牌（当前生效的那份） |
| `%APPDATA%\bastionshell\bastionshell.log` | 桌面后端日志（连接调试也写这里） |

> 桌面自己的东西（MCP token、窗口状态、日志）在 `%APPDATA%\bastionshell`；上面的共享目录给两个客户端共用。
> `BASTIONSHELL_SHARED_DIR=<目录>` 可整体改写共享目录（便携/测试用；扩展也认）。

## 五、和 VS Code 扩展的差别

- **同一份内核**：终端/执行/传文件/MCP/代理/菜单识别/部署执行与报告/传输历史/监控采样都来自同一份 CLI 宿主。
- **桌面独有**：分屏 / 多标签、终端关键词高亮、OSC52 剪贴板、原生窗口、独立监控条。
- **扩展独有（不照搬）**：部署任务树与 VS Code 编辑器集成、命令面板/设置页、多窗口 MCP 主导权切换、把选中内容发给 AI。
- **rsync 目录同步两边都已移除**（0.9.9 / 扩展 0.4.24）：不再提供；目录/大文件请先打包成 tar/zip 再上传，或用「部署任务」。
- 桌面和扩展**不要同时开同一个 MCP 端口**：后启动的会自动换端口并在 `mcp.json` 写明（`portFallback`）。

## 六、已知限制 / 排障

- **需要 Node ≥ 22**：`node -v` 确认；没有的话装 LTS 后重开。
- **窗口打不开 / `800700aa`**：把整个目录移到工作区之外再启动。
- **连不上 / 卡住**：启动前设 `BASTIONSHELL_DEBUG=vvv` 再复现，把 `%APPDATA%\bastionshell\bastionshell.log` 里
  带 `[core-ui]` 的尾部发给维护者；`-v` 会打印「▶ 连接 / ▶ 等 SSH 握手 / ⏳ 仍在等 X（已 Ns）」时间线。
- **堡垒机部署**：菜单自动走与扩展用同一套 `menuHints.jsonc` 规则；桌面部署的堡垒机路径目前主要靠
  共享纯函数 + 假屏幕单测覆盖（没有真堡垒机可自动化 e2e）。如果遇到某家菜单认不出来，按扩展 README
  「堡垒机菜单识别」在 `menuHints.jsonc` 里加提示语即可（两边共用）。
- **rsync 目录同步**：已彻底移除（0.9.9 / 扩展 0.4.24）：目录/大文件请先打包成 tar/zip 再上传，或用「部署任务」上传目录里的文件。

## 七、从旧版升级

- 0.9.3/旧桌面：覆盖 exe 即可；档案/凭据/转发/快捷命令/习惯都兼容。
- **旧版桌面部署任务**（存在 localStorage）→ 第一次打开「部署任务」页时自动迁移到
  `~/.bastionshell/deploy-tasks/` 并清理旧数据（会提示迁移了几个）。
- **旧扩展部署任务/报告**：VS Code 扩展（0.4.23 起）首次启动时自动复制到共享目录（旧文件保留）；
  桌面直接看到同一批任务/最近报告。
