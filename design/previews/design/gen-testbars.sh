#!/bin/sh
# 生成 22:52（1372.07 秒）的低码率彩条占位视频，用来验证播放、跳转、倍速；不是动画画面，产物不进仓库。
# 用法：design/previews/design/gen-testbars.sh   → design/previews/design/video/testbars.mp4
set -eu
cd "$(dirname "$0")"
mkdir -p video
[ -s video/testbars.mp4 ] && { echo "已存在 video/testbars.mp4"; exit 0; }
ffmpeg -v error -y -f lavfi -i "smptehdbars=size=640x360:rate=5,format=yuv420p" -t 1372.07 \
  -c:v libx264 -preset veryfast -crf 34 -g 25 -pix_fmt yuv420p -movflags +faststart video/testbars.mp4
ls -la video/testbars.mp4
