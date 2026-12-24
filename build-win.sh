#!/usr/bin/env bash
# BastionShell (Wails) 快速构建 exe：交叉编译到 Windows，在 Debian WSL 里执行。
#
# 只产出 build/bin/BastionShell.exe（wails build 会按 wails.json 先跑前端 npm ci + build）。
# 要出完整发布包（exe + 便携 bastion-cli + README-给使用者.md + CHANGELOG.md + zip）：
#   bash scripts/build-desktop-dist-wsl.sh
#
# 已有 frontend/dist、想跳过前端重装时：bash build-win.sh -s
set -euo pipefail
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Go / wails（Go 可能在 ~/.local/go，wails 在 ~/go/bin）
export PATH="$HOME/.local/go/bin:$HOME/go/bin:$PATH"

# nvm：wails 会按 wails.json 跑 npm ci / npm run build 构建前端
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [[ -s "$NVM_DIR/nvm.sh" ]]; then
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh"
  nvm use "${NODE_VERSION:-v22.23.4}" >/dev/null 2>&1 || true
fi

export GOPROXY="${GOPROXY:-https://goproxy.cn,direct}"
export GOFLAGS="${GOFLAGS:--mod=mod}"

# cgo 交叉编译用 mingw posix 变体（win32 变体不支持 cgo 的 -mthreads）
if [[ -z "${CC:-}" ]] && command -v x86_64-w64-mingw32-gcc-posix >/dev/null 2>&1; then
  export CC=x86_64-w64-mingw32-gcc-posix
fi
if [[ -z "${CXX:-}" ]] && command -v x86_64-w64-mingw32-g++-posix >/dev/null 2>&1; then
  export CXX=x86_64-w64-mingw32-g++-posix
fi
export CGO_ENABLED=1

wails build -platform windows/amd64 -trimpath -ldflags "-s -w" "$@"
