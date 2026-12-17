#!/bin/zsh
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

find_node() {
  local candidates=(
    "$HOME/.local/share/mise/shims/node"
    "$HOME/.volta/bin/node"
    "/opt/homebrew/bin/node"
    "/usr/local/bin/node"
  )
  for p in "${candidates[@]}"; do
    if [ -x "$p" ]; then
      echo "$p"
      return 0
    fi
  done

  # Fallback: latest mise installed node
  local mise_node
  mise_node=$(ls -1 "$HOME/.local/share/mise/installs/node/"*/bin/node 2>/dev/null | sort -V | tail -n 1)
  if [ -n "$mise_node" ] && [ -x "$mise_node" ]; then
    echo "$mise_node"
    return 0
  fi

  # Fallback: nvm installed node
  local nvm_node
  nvm_node=$(ls -1 "$HOME/.nvm/versions/node/"*/bin/node 2>/dev/null | sort -V | tail -n 1)
  if [ -n "$nvm_node" ] && [ -x "$nvm_node" ]; then
    echo "$nvm_node"
    return 0
  fi

  command -v node
}

NODE_BIN="$(find_node)"
exec "$NODE_BIN" "$SCRIPT_DIR/app.mjs" "$@"
