# 公开部署与视频直出

公开站 `https://maomao.shing19.cc/` 匿名可看第 1 集。`deploy/build.py` 把本机站打包成发布目录，`deploy/server.mjs` 只按显式路由提供文件，视频由服务器直接输出并支持 HTTP Range。浏览器优先 HEVC，不支持时回退 H.264。

## Sub-features

- 打包：`python3 deploy/build.py <新目录> [--h264-only]`，按 `deploy/site-files.json` 复制站点文件（连同 `server.mjs`、`range.mjs`、`site-files.json` 一起放进发布包），把 `<video src="/video/01.mp4">` 换成两个 `<source>`，并在 `app.js` 末尾追加「下载链接跟随 `currentSrc`」
- 编码选择：`<source src="/video/hevc.mp4" type='video/mp4; codecs="hvc1.1.6.L120.90, mp4a.40.2"'>` 在前，`/video/h264.mp4` 在后
- 显式路由：`deploy/server.mjs` 读取发布包里的 `site-files.json` 名单 + `/`、`/ep01`、两个视频，`/video/01.mp4` 指向 H.264；其他路径一律 404，只允许 GET/HEAD
- Range 直出：视频返回 206 和 `Content-Range`（规则同本机版，见下），缓存 `private, max-age=3600`；页面和数据 `no-cache`
- 安全头：CSP（`script-src 'self'`；M4 起播放页 `connect-src 'self' https: http://localhost:* http://127.0.0.1:*`，给自带 Router 浏览器直连用，L2；其余页面与 `/api/*` 仍是 `connect-src 'self'`）、`nosniff`、`Referrer-Policy: same-origin`。CSP 在 `deploy/runtime.mjs` 的 `cspFor(pathname)`，公网与本机共用，本机同样带 `nosniff` 与 `Referrer-Policy`
- 本机版：`server.mjs` 只监听 127.0.0.1:4517，同样只提供 `deploy/site-files.json` 里的文件，`data/*` 从 `data/` 读取，其余从 `public/` 读取；Range 与公网共用 `deploy/range.mjs`（RFC 9110：越界 416；语法无效、多段、非 bytes 单位一律忽略并返回整文件 200；单位大小写不敏感）；畸形请求目标返回 400

## 入口（用户视角）

浏览器打开 `https://maomao.shing19.cc/` 或 `/ep01`。

## 驱动与验证

- 一致性：`python3 deploy/build.py <临时目录>`，再把线上 `/index.html`、`/app.js`、`/app.css`、`/zimu-fullscreen.js`、`/data/*.json` 与打包结果逐个 diff，应完全一致（2026-12-07 实测一致）。
- Range：`curl -r 0-1023 -D - -o /dev/null https://maomao.shing19.cc/video/hevc.mp4` 应得 206、`content-range: bytes 0-1023/131051791`；H.264 为 `/196552169`。
- 编码：在新 user-data-dir 的 Google Chrome 里读 `v.currentSrc` 应为 `hevc.mp4`；拦截 `**/video/hevc.mp4` 后刷新，应为 `h264.mp4` 且 `readyState ≥ 3`，`#c-dl` 的 `href` 跟着变。
- 公开交互冒烟：计数、播放、拖到 08:49.62 看注音、点卡跳播、全屏、倍速、刷新保留倍速，宽屏和 390 宽各一遍。
- 未列入路由的文件（如 `/server.mjs`）应返回 404。

## Gotchas

- 公开站没有后端（`/api/*` 404）：AI 面板只能用自带 Router，站内点数显示「暂不可用」。新增的 `ai-*.js`、`credits.html/js` 都在 `deploy/site-files.json` 里，会被打进发布包；上线接 API 层是另一件事（L2）。
- Playwright 自带的 Chromium / headless shell 不支持 HEVC（`canPlayType` 为空），会悄悄选 H.264。用它测「能播放」只证明了回退路径，HEVC 主路径必须用 Google Chrome 测（2026-12-07 两种浏览器对照实测）。
- HEVC 的 `type` 必须写完整的 codecs 串。发布过程中先只写了 `codecs="hvc1"`，随后改为声明 Main 档 Level 4 与 AAC（发布源 commit b16c0319）。改 `build.py` 时保持完整串，并重测回退。
- 线上不是仓库文件原样：`index.html` 与 `app.js` 经 `build.py` 改写，直接拿 `public/` 和线上 diff 会显示不同。比对对象是打包结果。
- 新增或删除站点文件只改 `deploy/site-files.json` 一处。本机、打包、公网路由和 CI 都读这一份；`public/` 下有清单外的跟踪文件，或 `index.html` 引用了清单外的资源，CI 单元测试会直接失败。
- CSP 禁止内联脚本。任何 `<script>` 内联代码在本机能跑，线上会被拦截；内联 `style` 允许。
- `build.py` 会核对播放器标记恰好出现一次，`index.html` 里的 `<video>` 写法变了会直接报错，要同步改脚本，不要绕过检查。
- 本机经代理访问时，`curl -D -` 的第一行可能是代理的 `200 Connection established`，第二个状态行才是站点的 206。本机站用 `--noproxy '*'`。
- 公开发布的正式版本和部署清单不在本仓库：`deploy/manifest.json` 被 gitignore，只在发布机器本地，记录发布 commit、回滚点和证书。重新发布或回滚走 `hostinger-cloudflare-tunnel-deploy` skill，验收时只读线上。
- iPhone 真机 Safari 播放没有取得证据（事项 #556：设备需解锁），移动端结论来自 iOS 模拟器和 390 宽视口。不要把模拟器结果写成真机通过。
