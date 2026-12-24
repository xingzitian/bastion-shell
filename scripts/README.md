# scripts/ —— 桌面发布包构建

## 一键出发布包（WSL Debian）

```bash
cd "/mnt/c/Users/Administrator/Desktop/DeepSeek Harness/shell_tools/bastion-wails"
bash scripts/build-desktop-dist-wsl.sh
```

产物（默认写到 `shell_tools/dist/`）：

```
dist/BastionShell-<版本>-win-x64/          顶层目录就是发布名（版本从 version.go 读，当前 0.9.9）
  ├── BastionShell.exe                      wails build 产物（保持原名）
  ├── bastion-cli/                          便携 CLI（扩展 npm pack + 生产依赖；约 10MB，不含 Node 运行时）
  ├── README-给使用者.md
  └── CHANGELOG.md
dist/BastionShell-<版本>-win-x64.zip        上面目录的 zip（顶层目录 BastionShell-<版本>-win-x64/）
```

脚本做的事：

1. **版本一致性校验**：`version.go` 的 `const version`、`wails.json` 的 `Info.productVersion`、`frontend/package.json` 的 `version` 三处必须一致（不一致直接失败；`frontend/package-lock.json` 顶层 version 不一致只提示）。
2. **便携 CLI**（扩展仓库，默认 sibling `../bastion-vscode`）：
   - `npm ci`（仅缺 `node_modules` 或 `--fresh` 时；`/mnt/c` 上 npm ci 慢，默认复用）
   - `npm run compile`（会写扩展 `out/`，与其它人共用 `out/` 时注意串行）
   - `node tools/make-portable-cli.mjs <暂存>/bastion-cli`（`npm pack` → 解包 → `npm install --omit=dev --ignore-scripts` → 临时目录跑 `list` 自检）
   - 自检时把 `BASTIONSHELL_SHARED_DIR` 指到临时目录，**不读/不碰真实 `~/.bastionshell`**
3. **桌面前端**：`npm ci`（按需）→ `npm run build`（产出 `frontend/dist`，含 `shim.js`）
4. **桌面包**：`wails build -s -platform windows/amd64 -trimpath -ldflags "-s -w"`（`-s` 跳过前端重复构建）
5. **组装 + zip + 自检**：exe ≥ 5MB、`bastion-cli/out/cli/main.js` 与 `bastion-cli/package.json` 存在、zip 顶层目录正确、zip 必含 exe/README/CHANGELOG/CLI 入口、zip > 60MB 报错（防 node_modules 垃圾）

`README-给使用者.md` 查找顺序：`--readme <路径>` → 环境变量 `README_USER` → `bastion-wails/README-给使用者.md` → `shell_tools/dist/desktop-<版本>/README-给使用者.md` → 都没有则暂用 `README.md` 并告警（zip 里仍叫 `README-给使用者.md`）。
`CHANGELOG.md` 取自 `bastion-wails/CHANGELOG.md`（缺失时从 `dist/desktop-<版本>/` 兜底）。

### 常用选项

```bash
# 只改了 Go/前端、CLI 没变：复用上次的 bastion-cli，快速重打 exe+zip
bash scripts/build-desktop-dist-wsl.sh --skip-cli

# 指定已有 bastion-cli 目录（不重新编译扩展）
bash scripts/build-desktop-dist-wsl.sh --cli-dir /path/to/bastion-cli

# 指定 0.9.9 版 README-给使用者.md
bash scripts/build-desktop-dist-wsl.sh --skip-cli --readme /path/to/README-给使用者.md

# 强制重跑两边 npm ci；构建前先跑 go test ./...
bash scripts/build-desktop-dist-wsl.sh --fresh --with-tests
```

其他参数：`--ext-dir <目录>`（默认 `../bastion-vscode`）、`--dist-root <目录>`（默认 `../dist`）、`--release-name <名字>`、`--skip-frontend-install`、`--skip-frontend-build`、`--skip-zip`、`--help`。
对应环境变量：`EXT_DIR`、`DIST_ROOT`、`README_USER`、`NODE_VERSION`（默认 `v22.23.4`）、`NVM_DIR`、`GO_BIN`、`WAILS_BIN`。

脚本会自己补 PATH（`$HOME/.local/go/bin`、`$HOME/go/bin`、nvm）、设 `CC/CXX` 为 mingw **posix** 变体（与 `build-win.sh` 一致）、`GOPROXY` 默认 `https://goproxy.cn,direct`、`CGO_ENABLED=1`。

## 洁净环境冒烟（Windows / PowerShell 7）

出包后建议跑一遍（模拟普通用户解压即用；全程临时目录 + 隔离 APPDATA/共享目录/端口，不读真实档案、不连任何机器）：

```powershell
cd shell_tools\bastion-wails
pwsh scripts\smoke-release-zip.ps1
```

它做 4 件事：

1. 解压 `dist/BastionShell-<版本>-win-x64.zip` 到临时目录，校验顶层目录 `BastionShell-<版本>-win-x64/`、exe ≥ 5MB、必备文件、CLI 大小（> 40MB 报错）；
2. 用临时 `BASTIONSHELL_SHARED_DIR` + 一条假档案跑包内 `bastion-cli/out/cli/main.js list`；
3. 用临时 `APPDATA`、临时共享目录、端口 18090 + 18099（`BASTIONSHELL_GO_PORT`）+ 39399（`BASTIONSHELL_CLI_MCP_PORT`）headless 起 exe，
   确认日志里「找到 CLI 入口」指向包内 `bastion-cli/out/cli/main.js`、core `/api/profiles` 返回假档案、Go 壳 `/api/shell/endpoint` 有响应；
4. 清理 exe 与包内 CLI 子进程，确认无残留进程/监听端口（有残留则保留工作目录并失败退出）。

选项：`-ZipPath <zip>`、`-WorkDir <目录>`、`-SkipHeadless`（只做结构 + CLI 校验）、`-Keep`（保留解压目录）。
跑前要求 18090 / 18099 空闲；被占用会直接报错（不会去杀别人的进程）。

### 只出 exe（快速迭代）

```bash
bash build-win.sh          # wails build（会按 wails.json 跑前端 npm ci + build）
bash build-win.sh -s       # 已有 frontend/dist，跳过前端构建
```

## GitHub Actions（`.github/workflows/build.yml`）

Windows runner 上：前端 build → `go vet`/`go test` → `wails build -s` → 拉取扩展仓库构建 `bastion-cli` → 组装 zip → 洁净环境冒烟（`scripts/smoke-release-zip.ps1`）→ 上传 artifact。

- 扩展仓库：`xingzitian/bastion-vscode`，checkout 到子目录 `ext-src`（不污染桌面工作区）。
- 扩展 ref 优先级：`workflow_dispatch` input `extension_ref` → 仓库 variable `EXTENSION_REF` → 默认 `v0.4.24`。
- 产物：
  - artifact `BastionShell-windows-amd64`：`BastionShell.exe`
  - artifact `BastionShell-win-x64`：`BastionShell-<ver>-win-x64.zip`（顶层目录 `BastionShell-<ver>-win-x64/`）
  - Release 资产：`BastionShell-v<tag>-windows-amd64.exe`（旧命名习惯）+ `BastionShell-v<tag>-win-x64.zip`（构建产物 zip 在发布 job 里改名）
- **发布顺序**：先把扩展 `v0.4.24` tag 推到远端，再推桌面 `v*` tag（否则 CI 拉不到扩展 ref）。
