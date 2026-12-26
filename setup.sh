#!/bin/sh
# Universal POSIX setup launcher for claude-bridge-mcp
# Compatible with:
#   - Termux (Android, root & non-root)
#   - Kali Linux & Kali NetHunter (root & non-root)
#   - Debian / Ubuntu / Linux Mint / Raspberry Pi OS
#   - Alpine Linux / Alpine terminal (ash/sh)
#   - Stryker terminal / unknown Linux terminals
#   - macOS
#
# Usage:
#   sh setup.sh [options forwarded to setup.mjs]
#   sh setup.sh --repo YOUR_USERNAME/claude-bridge-mcp --target "$HOME/claude-bridge-mcp"
#   sh setup.sh --project-dirs "main=$HOME/projects" --tunnel-run yes

set -eu

REPO="${MCP_REPO:-mashunterbd/claude-bridge-mcp}"
BRANCH="${MCP_BRANCH:-main}"
TARGET_DIR="${MCP_TARGET_DIR:-$HOME/claude-bridge-mcp}"
FORWARD_ARGS=""

while [ $# -gt 0 ]; do
  case "$1" in
    --repo)
      REPO="$2"
      shift 2
      ;;
    --branch)
      BRANCH="$2"
      shift 2
      ;;
    --target|--target-dir)
      TARGET_DIR="$2"
      shift 2
      ;;
    *)
      escaped=$(printf "%s" "$1" | sed "s/'/'\\\\''/g")
      FORWARD_ARGS="$FORWARD_ARGS '$escaped'"
      shift
      ;;
  esac
done

has_cmd() {
  command -v "$1" >/dev/null 2>&1
}

is_termux=0
if [ -n "${TERMUX_VERSION:-}" ] || [ -d "/data/data/com.termux/files/usr/bin" ]; then
  is_termux=1
fi

is_root=0
if [ "$(id -u)" -eq 0 ]; then
  is_root=1
fi

SUDO=""
if [ "$is_root" -eq 0 ] && [ "$is_termux" -eq 0 ] && has_cmd sudo; then
  SUDO="sudo"
fi

install_pkg() {
  pkg_name="$1"
  if [ "$is_termux" -eq 1 ] && has_cmd pkg; then
    pkg install -y "$pkg_name"
  elif has_cmd apk; then
    if [ "$is_root" -eq 1 ] || [ -n "$SUDO" ]; then
      $SUDO apk add --no-cache "$pkg_name"
    else
      echo "[error] Need root/sudo to install '$pkg_name' via apk." >&2
      return 1
    fi
  elif has_cmd apt-get; then
    if [ "$is_root" -eq 1 ] || [ -n "$SUDO" ]; then
      $SUDO apt-get update -y && $SUDO apt-get install -y "$pkg_name"
    else
      echo "[error] Need root/sudo to install '$pkg_name' via apt-get." >&2
      return 1
    fi
  elif has_cmd apt; then
    if [ "$is_root" -eq 1 ] || [ -n "$SUDO" ]; then
      $SUDO apt update -y && $SUDO apt install -y "$pkg_name"
    else
      echo "[error] Need root/sudo to install '$pkg_name' via apt." >&2
      return 1
    fi
  elif has_cmd dnf; then
    $SUDO dnf install -y "$pkg_name"
  elif has_cmd pacman; then
    $SUDO pacman -Sy --noconfirm "$pkg_name"
  elif has_cmd brew; then
    brew install "$pkg_name"
  else
    echo "[error] No supported package manager found to install '$pkg_name'." >&2
    return 1
  fi
}

echo "==> Detecting environment & prerequisites"
echo "    OS/Arch : $(uname -s 2>/dev/null || echo unknown) / $(uname -m 2>/dev/null || echo unknown)"
echo "    Termux  : $is_termux | Root: $is_root"

if ! has_cmd git; then
  echo "==> git not found — attempting install..."
  install_pkg git
fi

if ! has_cmd node || ! has_cmd npm; then
  echo "==> Node.js / npm not found — attempting install..."
  if [ "$is_termux" -eq 1 ] && has_cmd pkg; then
    pkg install -y nodejs-lts || pkg install -y nodejs
  elif has_cmd apk; then
    install_pkg nodejs
    install_pkg npm
  elif has_cmd apt-get || has_cmd apt; then
    install_pkg nodejs
    install_pkg npm
  else
    install_pkg node || install_pkg nodejs
  fi
fi

NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "[error] Node.js >= 18 is required (found $(node -v))." >&2
  exit 1
fi

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if [ -f "$SCRIPT_DIR/setup.mjs" ] && [ -f "$SCRIPT_DIR/package.json" ]; then
  TARGET_DIR="$SCRIPT_DIR"
elif [ ! -f "$TARGET_DIR/package.json" ]; then
  echo "==> Cloning $REPO into $TARGET_DIR"
  mkdir -p "$(dirname -- "$TARGET_DIR")"
  git clone --branch "$BRANCH" "https://github.com/$REPO.git" "$TARGET_DIR"
fi

cd "$TARGET_DIR"
eval "exec node ./setup.mjs $FORWARD_ARGS"
