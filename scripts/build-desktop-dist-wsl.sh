#!/usr/bin/env bash
# =============================================================================
# BastionShell 桌面版发布包构建脚本（在 Debian WSL 里执行）
#
# 产出（默认写到 shell_tools/dist/）：
#   dist/BastionShell-<版本>-win-x64/          未压缩目录（顶层目录即发布名）
#     ├── BastionShell.exe                     桌面 exe（wails build 产物）
#     ├── bastion-cli/                         便携 CLI（扩展 npm pack + 生产依赖）
#     ├── README-给使用者.md
#     └── CHANGELOG.md
#   dist/BastionShell-<版本>-win-x64.zip       上面目录的 zip（顶层目录同名）
#
# 流程：
#   1) 校验版本号三处一致（version.go / wails.json / frontend/package.json）
#   2) 在扩展仓库（默认 sibling ../bastion-vscode）：
#        npm ci（仅缺 node_modules 或 --fresh）→ npm run compile →
#        node tools/make-portable-cli.mjs <暂存>/bastion-cli
#   3) 桌面 frontend：npm ci（按需）→ npm run build
#   4) wails build -s -platform windows/amd64 -trimpath -ldflags "-s -w"
#   5) 组装目录 → zip → 自检（exe 大小、zip 关键条目）→ 打印大小与 sha256
#
# 常用：
#   bash scripts/build-desktop-dist-wsl.sh                 # 完整构建
#   bash scripts/build-desktop-dist-wsl.sh --skip-cli      # 复用已有 bastion-cli，快速重打 exe+zip
#   bash scripts/build-desktop-dist-wsl.sh --fresh         # 强制重跑两边 npm ci
#   bash scripts/build-desktop-dist-wsl.sh --with-tests    # 先跑 go test ./...
#   bash scripts/build-desktop-dist-wsl.sh --help
#
# 注意：
#   - 不修改扩展版本号，不 commit/push；扩展 `out/` 与其它人共用，会跑 `npm run compile`；
#   - make-portable-cli 自检（list）时把 BASTIONSHELL_SHARED_DIR 指到临时目录，不碰真实 ~/.bastionshell；
#   - 不传 --fresh 时，node_modules 已存在就复用（/mnt/c 上 npm ci 慢）；CI 走独立 workflow 步骤。
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"

# ---------- 默认值（可用环境变量或参数覆盖） ----------
EXT_DIR="${EXT_DIR:-$(cd -- "$REPO_DIR/.." && pwd)/bastion-vscode}"
DIST_ROOT="${DIST_ROOT:-$(cd -- "$REPO_DIR/.." && pwd)/dist}"
README_USER="${README_USER:-}"
NODE_VERSION="${NODE_VERSION:-v22.23.4}"
NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
FRESH=0
SKIP_CLI=0
SKIP_FRONTEND_INSTALL=0
SKIP_FRONTEND_BUILD=0
SKIP_ZIP=0
WITH_TESTS=0
CLI_DIR_OVERRIDE=""
RELEASE_NAME_OVERRIDE=""
ONLY_STAGE=0

usage() {
  awk 'NR==1{next} /^#/{sub(/^# ?/,""); print; next} {exit}' "${BASH_SOURCE[0]}"
  cat <<'EOF'

选项：
  --skip-cli               复用 <dist>/<发布名>/bastion-cli（或 --cli-dir 指定的目录），不重新打包 CLI
  --cli-dir <目录>         指定已有的 bastion-cli 目录（隐含 --skip-cli；读取后复制进包）
  --ext-dir <目录>         扩展仓库路径（默认 ../bastion-vscode；环境变量 EXT_DIR）
  --dist-root <目录>       产物根目录（默认 ../dist；环境变量 DIST_ROOT）
  --readme <文件>          README-给使用者.md 路径（默认按顺序自动查找；环境变量 README_USER）
  --release-name <名字>    发布目录/zip 名（默认 BastionShell-<版本>-win-x64）
  --fresh                  强制重跑扩展与桌面的 npm ci
  --skip-frontend-install  跳过桌面 npm ci（缺 node_modules 时仍会报错）
  --skip-frontend-build    跳过 npm run build（复用现有 frontend/dist）
  --skip-zip               只组装目录，不打 zip
  --with-tests             构建前跑 go test ./...（WSL 里）
  --only-stage             只打印即将使用的发布名后退出（内部/调试用）
  -h, --help               显示本帮助

环境变量：EXT_DIR DIST_ROOT README_USER NODE_VERSION NVM_DIR GO_BIN WAILS_BIN
EOF
}

die() { echo "❌ $*" >&2; exit 1; }
log() { echo; echo "==> $*"; }
info() { echo "    $*"; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-cli) SKIP_CLI=1 ;;
    --cli-dir) [[ $# -ge 2 ]] || die "--cli-dir 需要参数"; CLI_DIR_OVERRIDE="$2"; SKIP_CLI=1; shift ;;
    --ext-dir) [[ $# -ge 2 ]] || die "--ext-dir 需要参数"; EXT_DIR="$2"; shift ;;
    --dist-root) [[ $# -ge 2 ]] || die "--dist-root 需要参数"; DIST_ROOT="$2"; shift ;;
    --readme) [[ $# -ge 2 ]] || die "--readme 需要参数"; README_USER="$2"; shift ;;
    --release-name) [[ $# -ge 2 ]] || die "--release-name 需要参数"; RELEASE_NAME_OVERRIDE="$2"; shift ;;
    --fresh) FRESH=1 ;;
    --skip-frontend-install) SKIP_FRONTEND_INSTALL=1 ;;
    --skip-frontend-build) SKIP_FRONTEND_BUILD=1 ;;
    --skip-zip) SKIP_ZIP=1 ;;
    --with-tests) WITH_TESTS=1 ;;
    --only-stage) ONLY_STAGE=1 ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数：$1（--help 看用法）" ;;
  esac
  shift
done

# ---------- 工具链 PATH（WSL Debian：Go / nvm / wails） ----------
if [[ -d "$HOME/.local/go/bin" ]]; then PATH="$HOME/.local/go/bin:$PATH"; fi
if [[ -d "$HOME/go/bin" ]]; then PATH="$HOME/go/bin:$PATH"; fi
if [[ -n "${GO_BIN:-}" ]]; then PATH="$(dirname -- "$GO_BIN"):$PATH"; fi
if [[ -n "${WAILS_BIN:-}" ]]; then PATH="$(dirname -- "$WAILS_BIN"):$PATH"; fi
export PATH

if [[ -s "$NVM_DIR/nvm.sh" ]]; then
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh"
  if command -v nvm >/dev/null 2>&1; then
    nvm use "$NODE_VERSION" >/dev/null 2>&1 || info "nvm use $NODE_VERSION 失败，用当前 node：$(command -v node || echo 无)"
  fi
fi

command -v node >/dev/null 2>&1 || die "找不到 node（先装 nvm/Node ≥ 22，或设置 NVM_DIR/NODE_VERSION）"
command -v npm  >/dev/null 2>&1 || die "找不到 npm"
command -v wails >/dev/null 2>&1 || die "找不到 wails（应装在 \$HOME/go/bin，或设置 WAILS_BIN）"
command -v go >/dev/null 2>&1 || die "找不到 go（应装在 \$HOME/.local/go/bin 或 \$HOME/go/bin）"
command -v zip >/dev/null 2>&1 || [[ "$SKIP_ZIP" == 1 ]] || die "找不到 zip 命令（apt-get install zip）"

# 交叉编译到 Windows 用 mingw **posix** 变体（与 build-win.sh 一致；win32 变体 cgo 不行）。
# ⚠️ 只在 wails build 的子 shell 里设 CC/CXX/CGO_ENABLED=1：
# `go test ./...` 是本机 linux/amd64，用系统 gcc（go env CC=gcc）；全局设成 mingw 会让
# cgo 测试编译失败（实测报错：gcc_clearenv.c implicit declaration / sys/mman.h 不存在）。
MINGW_CC="${CC:-}"
if [[ -z "$MINGW_CC" ]]; then
  if command -v x86_64-w64-mingw32-gcc-posix >/dev/null 2>&1; then
    MINGW_CC=x86_64-w64-mingw32-gcc-posix
  elif command -v x86_64-w64-mingw32-gcc >/dev/null 2>&1; then
    MINGW_CC=x86_64-w64-mingw32-gcc
  fi
fi
MINGW_CXX="${CXX:-}"
if [[ -z "$MINGW_CXX" ]]; then
  if command -v x86_64-w64-mingw32-g++-posix >/dev/null 2>&1; then
    MINGW_CXX=x86_64-w64-mingw32-g++-posix
  elif command -v x86_64-w64-mingw32-g++ >/dev/null 2>&1; then
    MINGW_CXX=x86_64-w64-mingw32-g++
  fi
fi
# 本机已验证能走 goproxy.cn 下载；已有 module cache 时不会联网
export GOPROXY="${GOPROXY:-https://goproxy.cn,direct}"
export GOFLAGS="${GOFLAGS:--mod=mod}"

# ---------- 版本号校验：version.go / wails.json / frontend/package.json ----------
log "校验版本号（三处必须一致）"
VERSION="$(sed -n 's/^const version = "\([^"]*\)".*/\1/p' "$REPO_DIR/version.go" | head -n1)"
[[ -n "$VERSION" ]] || die "没能从 version.go 解析 const version"
WAILS_VERSION="$(node -e 'const c=require(process.argv[1]);console.log((c.Info&&c.Info.productVersion)||"")' "$REPO_DIR/wails.json")"
PKG_VERSION="$(node -e 'console.log(require(process.argv[1]).version||"")' "$REPO_DIR/frontend/package.json")"
LOCK_VERSION="$(node -e 'const c=require(process.argv[1]);console.log(c.version||"")' "$REPO_DIR/frontend/package-lock.json")"
info "version.go            = $VERSION"
info "wails.json            = $WAILS_VERSION"
info "frontend/package.json = $PKG_VERSION"
info "package-lock.json     = $LOCK_VERSION"
[[ "$VERSION" == "$WAILS_VERSION" ]] || die "版本不一致：version.go=$VERSION vs wails.json=$WAILS_VERSION"
[[ "$VERSION" == "$PKG_VERSION" ]] || die "版本不一致：version.go=$VERSION vs frontend/package.json=$PKG_VERSION"
[[ "$VERSION" == "$LOCK_VERSION" ]] || info "⚠️ package-lock.json 顶层 version=$LOCK_VERSION 与 $VERSION 不同（仅提示，不影响构建）"

RELEASE_NAME="${RELEASE_NAME_OVERRIDE:-BastionShell-${VERSION}-win-x64}"
STAGE_DIR="$DIST_ROOT/$RELEASE_NAME"
ZIP_PATH="$DIST_ROOT/$RELEASE_NAME.zip"
WORK_ROOT="$DIST_ROOT/.build-tmp"
WORK_DIR="$WORK_ROOT/$RELEASE_NAME"
if [[ "$ONLY_STAGE" == 1 ]]; then
  echo "$RELEASE_NAME"
  exit 0
fi

info "发布名      = $RELEASE_NAME"
info "扩展仓库    = $EXT_DIR"
info "产物根目录  = $DIST_ROOT"
info "暂存目录    = $WORK_DIR"

mkdir -p "$DIST_ROOT" "$WORK_ROOT"
rm -rf "$WORK_DIR"
mkdir -p "$WORK_DIR"

# ---------- 1) 便携 CLI：扩展 npm run compile + tools/make-portable-cli.mjs ----------
if [[ "$SKIP_CLI" == 1 ]]; then
  log "跳过 CLI 构建（复用已有 bastion-cli）"
  if [[ -n "$CLI_DIR_OVERRIDE" ]]; then
    [[ -f "$CLI_DIR_OVERRIDE/out/cli/main.js" ]] || die "--cli-dir 里没有 out/cli/main.js：$CLI_DIR_OVERRIDE"
    cp -a "$CLI_DIR_OVERRIDE" "$WORK_DIR/bastion-cli"
    info "来源（--cli-dir）：$CLI_DIR_OVERRIDE"
  else
    [[ -f "$STAGE_DIR/bastion-cli/out/cli/main.js" ]] || \
      die "--skip-cli 需要已有的 $STAGE_DIR/bastion-cli（先完整跑一次，或用 --cli-dir 指定）"
    cp -a "$STAGE_DIR/bastion-cli" "$WORK_DIR/bastion-cli"
    info "来源（上次产物）：$STAGE_DIR/bastion-cli"
  fi
  info "bastion-cli 大小：$(du -sh "$WORK_DIR/bastion-cli" | cut -f1)"
else
  log "构建便携 CLI（扩展仓库）"
  [[ -d "$EXT_DIR" ]] || die "找不到扩展仓库：$EXT_DIR（用 --ext-dir 指定）"
  [[ -f "$EXT_DIR/tools/make-portable-cli.mjs" ]] || die "扩展仓库里没有 tools/make-portable-cli.mjs：$EXT_DIR"
  (
    cd "$EXT_DIR"
    if [[ "$FRESH" == 1 || ! -d node_modules ]]; then
      info "npm ci（扩展）…"
      npm ci --no-audit --no-fund
    else
      info "复用扩展 node_modules（需要重装加 --fresh）"
    fi
    info "npm run compile（扩展，会写 out/）…"
    npm run compile
    info "node tools/make-portable-cli.mjs → $WORK_DIR/bastion-cli"
    # 自检 `list` 用临时共享目录，避免读/碰真实 ~/.bastionshell。
    # `list` 在没有任何档案时会 exit 1，所以放一条假档案（只读，不连接任何机器）。
    SMOKE_SHARED="$(mktemp -d "${TMPDIR:-/tmp}/bs-build-smoke-XXXXXX")"
    trap 'rm -rf "${SMOKE_SHARED:-}"' EXIT
    printf '%s\n' '[{"name":"smoke","host":"127.0.0.1","port":22,"username":"smoke","authMethod":"password","mode":"direct"}]' \
      > "$SMOKE_SHARED/profiles.jsonc"
    BASTIONSHELL_SHARED_DIR="$SMOKE_SHARED" node tools/make-portable-cli.mjs "$WORK_DIR/bastion-cli"
    rm -rf "$SMOKE_SHARED"
    trap - EXIT
  )
  [[ -f "$WORK_DIR/bastion-cli/out/cli/main.js" ]] || die "CLI 产物缺失：$WORK_DIR/bastion-cli/out/cli/main.js"
  [[ -f "$WORK_DIR/bastion-cli/package.json" ]] || die "CLI 产物缺失：$WORK_DIR/bastion-cli/package.json"
  info "bastion-cli 大小：$(du -sh "$WORK_DIR/bastion-cli" | cut -f1)"
fi

# ---------- 2) 桌面前端 + Go 测试（可选） ----------
cd "$REPO_DIR"

if [[ "$WITH_TESTS" == 1 ]]; then
  log "go test ./...（含 TestVersionMatchesWailsJSON；本机 linux/amd64，用系统 gcc，不套 mingw CC）"
  # 清掉可能从外部继承的 CC/CXX（例如有人先在 shell 里 export 了 mingw），让 go 用 go env 的默认 gcc
  ( unset CC CXX; go test ./... )
fi

if [[ "$SKIP_FRONTEND_BUILD" == 1 ]]; then
  log "跳过前端构建（复用现有 frontend/dist）"
  [[ -f "$REPO_DIR/frontend/dist/index.html" ]] || die "frontend/dist/index.html 不存在，不能 --skip-frontend-build"
else
  log "构建桌面前端（frontend）"
  (
    cd "$REPO_DIR/frontend"
    if [[ "$SKIP_FRONTEND_INSTALL" == 1 ]]; then
      [[ -d node_modules ]] || die "--skip-frontend-install 但 frontend/node_modules 不存在"
      info "跳过 npm ci（--skip-frontend-install）"
    elif [[ "$FRESH" == 1 || ! -d node_modules ]]; then
      info "npm ci（桌面前端）…"
      npm ci --no-audit --no-fund
    else
      info "复用前端 node_modules（需要重装加 --fresh）"
    fi
    npm run build
  )
  [[ -f "$REPO_DIR/frontend/dist/index.html" ]] || die "前端没有产出 frontend/dist/index.html"
  [[ -f "$REPO_DIR/frontend/dist/shim.js" ]] || die "shim.js 没有进 frontend/dist（必须由 public/ 复制）"
  info "前端产物就绪"
fi

# ---------- 3) wails build → 桌面 exe ----------
log "wails build（windows/amd64，交叉编译）"
(
  cd "$REPO_DIR"
  # 交叉编译到 Windows 才用 mingw posix 变体（只在子 shell 里生效，不影响上面的 go test）
  if [[ -n "$MINGW_CC" ]]; then export CC="$MINGW_CC"; fi
  if [[ -n "$MINGW_CXX" ]]; then export CXX="$MINGW_CXX"; fi
  export CGO_ENABLED=1
  # -s：跳过前端构建（上面已单独构建，避免重复 npm ci）
  wails build -s -platform windows/amd64 -trimpath -ldflags "-s -w"
)
EXE_SRC="$REPO_DIR/build/bin/BastionShell.exe"
[[ -f "$EXE_SRC" ]] || die "wails 未产出 $EXE_SRC"

# ---------- 4) 组装发布目录 ----------
log "组装 $RELEASE_NAME"
cp -f "$EXE_SRC" "$WORK_DIR/BastionShell.exe"

# README-给使用者.md：--readme / README_USER → 桌面根 → dist/desktop-<ver>/ → README.md 兜底（告警）
README_SRC=""
README_FALLBACK=0
for cand in \
  "${README_USER:-}" \
  "$REPO_DIR/README-给使用者.md" \
  "$DIST_ROOT/desktop-$VERSION/README-给使用者.md" \
  "$REPO_DIR/../dist/desktop-$VERSION/README-给使用者.md"; do
  if [[ -n "$cand" && -f "$cand" ]]; then README_SRC="$cand"; break; fi
done
if [[ -z "$README_SRC" ]]; then
  if [[ -f "$REPO_DIR/README.md" ]]; then
    README_SRC="$REPO_DIR/README.md"
    README_FALLBACK=1
    echo "⚠️  没找到 README-给使用者.md，暂用 README.md 兜底（收尾发布前请由 Lead 提供 0.9.8 版 README-给使用者.md）" >&2
  else
    die "找不到 README-给使用者.md / README.md，无法组装"
  fi
fi
cp -f "$README_SRC" "$WORK_DIR/README-给使用者.md"
info "README ← $README_SRC$([[ "$README_FALLBACK" == 1 ]] && echo '（兜底，非正式 README-给使用者.md）')"

# CHANGELOG.md：桌面根（缺失时从 dist/desktop-<ver> 兜底）
CHANGELOG_SRC=""
for cand in "$REPO_DIR/CHANGELOG.md" "$DIST_ROOT/desktop-$VERSION/CHANGELOG.md"; do
  if [[ -f "$cand" ]]; then CHANGELOG_SRC="$cand"; break; fi
done
[[ -n "$CHANGELOG_SRC" ]] || die "找不到 CHANGELOG.md（桌面根与 dist/desktop-$VERSION 都没有）"
cp -f "$CHANGELOG_SRC" "$WORK_DIR/CHANGELOG.md"
info "CHANGELOG ← $CHANGELOG_SRC"

# 清理可能混进来的垃圾（例如 npm pack 带上的 downloads/、.cache）
rm -rf "$WORK_DIR/bastion-cli/downloads" "$WORK_DIR/bastion-cli/.npm" 2>/dev/null || true
find "$WORK_DIR/bastion-cli" -maxdepth 3 -name '*.tgz' -delete 2>/dev/null || true

# 替换发布目录（保留旧目录直到新目录就绪）
rm -rf "$STAGE_DIR"
# /mnt/c（DrvFs）上目录 rename 偶发 "Permission denied"（Windows 侧刚写完/扫描时持有句柄），
# 失败就退回 cp -a 复制（含点文件）；两种方式结果一致。
if ! mv "$WORK_DIR" "$STAGE_DIR" 2>/dev/null; then
  info "mv 到发布目录失败（/mnt/c 上偶发），改用 cp -a 复制…"
  rm -rf "$STAGE_DIR"
  mkdir -p "$STAGE_DIR"
  cp -a "$WORK_DIR/." "$STAGE_DIR/"
  rm -rf "$WORK_DIR"
fi
rmdir "$WORK_ROOT" 2>/dev/null || true

# ---------- 5) 自检 + zip ----------
log "自检发布目录"
EXE_SIZE="$(stat -c '%s' "$STAGE_DIR/BastionShell.exe")"
EXE_MB="$(awk -v b="$EXE_SIZE" 'BEGIN{printf "%.2f", b/1048576}')"
CLI_SIZE="$(du -sb "$STAGE_DIR/bastion-cli" | cut -f1)"
CLI_MB="$(awk -v b="$CLI_SIZE" 'BEGIN{printf "%.2f", b/1048576}')"
info "BastionShell.exe : $EXE_MB MB（$EXE_SIZE 字节）"
info "bastion-cli/     : $CLI_MB MB"
info "README-给使用者.md: $(stat -c '%s' "$STAGE_DIR/README-给使用者.md") 字节"
info "CHANGELOG.md      : $(stat -c '%s' "$STAGE_DIR/CHANGELOG.md") 字节"
[[ "$EXE_SIZE" -ge 5242880 ]] || die "BastionShell.exe 只有 $EXE_MB MB（< 5MB），构建可疑"
[[ -f "$STAGE_DIR/bastion-cli/out/cli/main.js" ]] || die "发布目录缺 bastion-cli/out/cli/main.js"
[[ -f "$STAGE_DIR/bastion-cli/package.json" ]] || die "发布目录缺 bastion-cli/package.json"
[[ -f "$STAGE_DIR/bastion-cli/node_modules/.package-lock.json" ]] || info "⚠️ bastion-cli/node_modules 里没有 .package-lock.json（生产依赖可能没装上？）"

if [[ "$SKIP_ZIP" == 1 ]]; then
  log "跳过 zip（--skip-zip）"
else
  log "打 zip：$ZIP_PATH"
  rm -f "$ZIP_PATH"
  (
    cd "$DIST_ROOT"
    # 顶层目录 = 发布名（解压出来就是 BastionShell-<ver>-win-x64/）
    zip -r -q -9 "$ZIP_PATH" "$RELEASE_NAME" -x '*.DS_Store' '*/Thumbs.db'
  )
  [[ -f "$ZIP_PATH" ]] || die "zip 没生成：$ZIP_PATH"
  ZIP_ENTRIES="$(unzip -Z1 "$ZIP_PATH")"
  for must in \
    "$RELEASE_NAME/BastionShell.exe" \
    "$RELEASE_NAME/README-给使用者.md" \
    "$RELEASE_NAME/CHANGELOG.md" \
    "$RELEASE_NAME/bastion-cli/out/cli/main.js" \
    "$RELEASE_NAME/bastion-cli/package.json"; do
    grep -qxF "$must" <<<"$ZIP_ENTRIES" || die "zip 里缺条目：$must"
  done
  if grep -qE '^[^/]+/(BastionShell\.exe|bastion-cli/)' <<<"$ZIP_ENTRIES" && ! grep -q '^BastionShell-' <<<"$ZIP_ENTRIES"; then
    die "zip 顶层目录不对（应只有 $RELEASE_NAME/）"
  fi
  # 防止 node_modules 垃圾把 zip 撑爆：总大小超过 60MB 或 CLI 超过 40MB 就告警/失败
  ZIP_SIZE="$(stat -c '%s' "$ZIP_PATH")"
  ZIP_MB="$(awk -v b="$ZIP_SIZE" 'BEGIN{printf "%.2f", b/1048576}')"
  info "zip              : $ZIP_MB MB（$ZIP_SIZE 字节，$(wc -l <<<"$ZIP_ENTRIES") 个条目）"
  [[ "$ZIP_SIZE" -le 62914560 ]] || die "zip 超过 60MB（${ZIP_MB}MB），疑似把不该打包的东西带进去了"
fi

# ---------- 6) 摘要 ----------
log "完成"
EXE_SHA="$(sha256sum "$STAGE_DIR/BastionShell.exe" | cut -d' ' -f1)"
echo "发布目录 : $STAGE_DIR"
echo "exe      : $(stat -c '%s' "$STAGE_DIR/BastionShell.exe") 字节  sha256=$EXE_SHA"
if [[ "$SKIP_ZIP" != 1 ]]; then
  ZIP_SHA="$(sha256sum "$ZIP_PATH" | cut -d' ' -f1)"
  echo "zip      : $(stat -c '%s' "$ZIP_PATH") 字节  sha256=$ZIP_SHA"
fi
if [[ "$README_FALLBACK" == 1 ]]; then
  echo "⚠️  README-给使用者.md 当前是 README.md 兜底版本；正式发版前请提供 0.9.8 版 README-给使用者.md 后重跑（--skip-cli 很快）。"
fi
echo "提示：只改了 Go/x 需要快速重打时用 --skip-cli（复用本轮已构建的 bastion-cli）。"
