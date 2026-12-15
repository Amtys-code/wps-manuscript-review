#!/bin/bash
set -u
task_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
node_path="$(command -v node || true)"
if [ -z "$node_path" ]; then
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node; do
    if [ -x "$candidate" ]; then node_path="$candidate"; break; fi
  done
fi
if [ -z "$node_path" ] && [ -s "$HOME/.nvm/nvm.sh" ]; then
  set +u
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1
  node_path="$(command -v node || true)"
  set -u
fi
if [ -z "$node_path" ]; then
  echo '未找到 Node.js。请从 https://nodejs.org 安装 24 或更高版本后重试。'
  task_status=1
else
  "$node_path" "$task_dir/scripts/install-mac.mjs" "${1:-}"
  task_status=$?
fi
if [ -t 0 ]; then
  printf '\n按回车关闭此窗口…'
  read -r ignored_input
fi
exit "$task_status"
