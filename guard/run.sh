#!/usr/bin/env bash
# usage-guard 入口：找 node 再執行 usage-guard.mjs。
# 找不到 node 時一律放行（不擋工作），狀態列模式則印一行提示。
set -uo pipefail
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
runtime=""
if command -v node >/dev/null 2>&1; then runtime=node
else
  for c in /usr/local/bin/node /usr/bin/node /opt/homebrew/bin/node "$HOME/.local/bin/node" \
           "/c/Program Files/nodejs/node.exe" "$HOME/AppData/Roaming/nvm/current/node.exe"; do
    [ -x "$c" ] && { runtime="$c"; break; }
  done
fi
if [ -z "$runtime" ]; then
  [ "${1:-}" = "statusline" ] && echo "usage-guard: 找不到 node"
  exit 0
fi
exec "$runtime" "$here/usage-guard.mjs" "$@"
