#!/bin/sh
# 开发预览：加载 ~/dev/maomao/.env.<里程碑> 后启动 server.mjs，监听 Unix socket（远端禁止 TCP 回环，见 docs/remote-dev.md）。
# 在远端 tmux 里跑：tmux new -d -s maomao-m0-preview 'scripts/dev-preview.sh m0'
# 环境文件只放远端、chmod 600、不进仓库；至少需要 MAOMAO_DATA_DIR，可选 VIDEO（旧路径 /video/01.mp4 指向哪个文件）。
set -eu
cd "$(dirname "$0")/.."
name="${1:?usage: dev-preview.sh <m0|m3|...>}"
env_file="$HOME/dev/maomao/.env.$name"
[ -f "$env_file" ] || { echo "missing $env_file" >&2; exit 1; }
[ "$(stat -c %a "$env_file")" = 600 ] || { echo "$env_file must be chmod 600" >&2; exit 1; }
. "$HOME/dev/maomao/env.sh"
set -a; . "$env_file"; set +a
export MAOMAO_SOCKET="${MAOMAO_SOCKET:-${XDG_RUNTIME_DIR:?}/maomao-$name.sock}"
umask 077
exec node --experimental-sqlite --disable-warning=ExperimentalWarning server.mjs
