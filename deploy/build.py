#!/usr/bin/env python3
"""Build the public assets from the accepted local learning site."""
import argparse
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
files = ["index.html", "app.js", "app.css", "zimu-fullscreen.js", "assets/pet-idle-120.png",
         "assets/pet-sleep-90.png", "data/subs.json", "data/cards.json", "data/zh-top.json"]
for name in files:
    source = root / name if name.startswith("data/") else root / "public" / name
    out = site / name
    out.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, out)
shutil.copyfile(root / "deploy/server.mjs", dest / "server.mjs")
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

