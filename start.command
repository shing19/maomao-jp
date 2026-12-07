#!/bin/bash
# 双击或运行：启动（若未运行）并用默认浏览器打开猫猫陪你学日语。仅回环地址。
cd "$(dirname "$0")"
if ! curl --noproxy "*" -sf -o /dev/null http://127.0.0.1:4517/; then nohup node server.mjs >/tmp/jp-learn-video.log 2>&1 & sleep 1; fi
open http://127.0.0.1:4517/
