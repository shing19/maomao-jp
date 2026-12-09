#!/usr/bin/env python3
"""Build the public assets from the accepted local learning site."""
import argparse
import json
import posixpath
import shutil
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("destination", type=Path)
args = parser.parse_args()
root = Path(__file__).resolve().parent.parent
dest = args.destination.resolve()
dest.mkdir(parents=True, exist_ok=False)
site = dest / "site"
# 站点文件白名单唯一来源；data/ 开头的从仓库根读取，其余从 public/ 读取。
manifest = root / "deploy/site-files.json"
names = json.loads(manifest.read_text())
if not isinstance(names, list) or not names:
    raise ValueError("site-files.json 必须是非空数组")
for name in names:  # 先整体校验再复制：清单里的 ../ 会把文件写到 site/ 外
    if not isinstance(name, str) or not name or posixpath.normpath(name) != name or name.startswith((".", "/")):
        raise ValueError(f"site-files.json 条目不是规范相对路径：{name!r}")
for name in names:
    source = root / name if name.startswith("data/") else root / "public" / name
    out = site / name
    out.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, out)
for name in ("server.mjs", "range.mjs", "runtime.mjs", "site-files.json"):
    shutil.copyfile(root / "deploy" / name, dest / name)
# 视频地址与 HEVC 检测都在页面脚本里（public/player.js）：播放页先检测浏览器能不能解 HEVC，能才请求 /video/01.mp4；
# 公网的 /video/01.mp4 是 media/hevc.mp4 的别名（deploy/server.mjs）。所以这里不再改写 index.html 或追加脚本，构建产物就是白名单文件的原样复制。
entry = site / "index.html"
html = entry.read_text()
if html.count("<video") != 1 or "<source" in html:
    raise ValueError("播放器标记变了：index.html 里应恰好一个 <video>，且不带 <source>（视频源由脚本在 HEVC 检测通过后设置）")
