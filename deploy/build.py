#!/usr/bin/env python3
"""Build the public assets from the accepted local learning site."""
import argparse
import json
import posixpath
import shutil
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("destination", type=Path)
parser.add_argument("--h264-only", action="store_true")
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
entry = site / "index.html"
html = entry.read_text()
if html.count('src="/video/01.mp4" ') != 1 or html.count("playsinline></video>") != 1:
    raise ValueError("Review the current player markup before replacing its source")
sources = '<source src="/video/h264.mp4" type="video/mp4">'
if not args.h264_only:
    sources = """<source src="/video/hevc.mp4" type='video/mp4; codecs="hvc1.1.6.L120.90, mp4a.40.2"'>""" + sources
entry.write_text(html.replace('src="/video/01.mp4" ', "").replace("playsinline></video>", "playsinline>" + sources + "</video>"))
app = site / "app.js"
with app.open("a") as out:
    out.write('\nv.addEventListener("loadedmetadata", () => { document.querySelector("#c-dl").href = v.currentSrc; });\n')

