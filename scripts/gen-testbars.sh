#!/bin/sh
# 生成 10 秒彩条测试视频（H.264 + HEVC 各一份，带 440Hz 提示音），用来验证 Range、双源、权限，不依赖真实视频。
# 用法：scripts/gen-testbars.sh <输出目录>   （输出 <目录>/h264.mp4 与 <目录>/hevc.mp4；产物不进仓库）
# 远端开发机没有 ffmpeg 也不能联网安装，所以在 Mac 上生成再 rsync 到远端数据目录，见 docs/remote-dev.md。
set -eu
out="${1:?usage: gen-testbars.sh <output dir>}"
mkdir -p "$out"
src="smptehdbars=size=1280x720:rate=30:duration=10"
aud="sine=frequency=440:sample_rate=48000:duration=10"
ffmpeg -v error -y -f lavfi -i "$src" -f lavfi -i "$aud" -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac -b:a 64k -movflags +faststart -shortest "$out/h264.mp4"
ffmpeg -v error -y -f lavfi -i "$src" -f lavfi -i "$aud" -c:v libx265 -preset veryfast -pix_fmt yuv420p -tag:v hvc1 -x265-params log-level=error -c:a aac -b:a 64k -movflags +faststart -shortest "$out/hevc.mp4"
