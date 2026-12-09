# 公开部署与视频直出

公开站 `https://maomao.shing19.cc/` 匿名可看第 1 集。`deploy/build.py` 把本机站打包成发布目录，`deploy/server.mjs` 只按显式路由提供文件，视频由服务器直接输出并支持 HTTP Range。**视频只有 HEVC（CRF 28）一份**（Shing 2026-12-09 决定），没有 H.264 回退；浏览器不能解码时，`public/hevc-gate.js` 在视频区显示提示卡，字幕和知识卡照常可用。

## Sub-features

- 打包：`python3 deploy/build.py <新目录>`（已没有 `--h264-only`），按 `deploy/site-files.json` 复制站点文件（连同 `server.mjs`、`range.mjs`、`site-files.json` 一起放进发布包），把 `<video src="/video/01.mp4">` 换成两个 `<source>`，并在 `app.js` 末尾追加「下载链接跟随 `currentSrc`」
- 单一 HEVC 源：`<source src="/video/hevc.mp4" type='video/mp4; codecs="hvc1.1.6.L120.90, mp4a.40.2"'>`，build.py 只写这一个；`public/hevc-gate.js` 用 `video.canPlayType` 与 `MediaSource.isTypeSupported` 探测 hvc1 / hev1，不认就盖一张提示卡（建议 Safari、新版 Chrome / Edge），视频加载出错（`error` 捕获）也盖一张；提示卡只在声明了 HEVC `<source>` 的公网包里做事前判断，本机 `<video src>` 版等真的报错才显示
- 显式路由：`deploy/server.mjs` 读取发布包里的 `site-files.json` 名单 + `/`、`/ep01`、`/video/hevc.mp4`，`/video/01.mp4` 指向 hevc.mp4；**没有 `/video/h264.mp4`（404）**；其他路径一律 404，只允许 GET/HEAD
- Range 直出：视频返回 206 和 `Content-Range`（规则同本机版，见下），缓存 `private, max-age=3600`；页面和数据 `no-cache`
- 安全头：CSP（`script-src 'self'`；M4 起播放页 `connect-src 'self' https: http://localhost:* http://127.0.0.1:*`，给自带 Router 浏览器直连用，L2；其余页面与 `/api/*` 仍是 `connect-src 'self'`）、`nosniff`、`Referrer-Policy: same-origin`。CSP 在 `deploy/runtime.mjs` 的 `cspFor(pathname)`，公网与本机共用，本机同样带 `nosniff` 与 `Referrer-Policy`
- 本机版：`server.mjs` 只监听 127.0.0.1:4517，同样只提供 `deploy/site-files.json` 里的文件，`data/*` 从 `data/` 读取，其余从 `public/` 读取；Range 与公网共用 `deploy/range.mjs`（RFC 9110：越界 416；语法无效、多段、非 bytes 单位一律忽略并返回整文件 200；单位大小写不敏感）；畸形请求目标返回 400

## 入口（用户视角）

浏览器打开 `https://maomao.shing19.cc/` 或 `/ep01`。

## 驱动与验证

- 一致性：`python3 deploy/build.py <临时目录>`，再把线上 `/index.html`、`/app.js`、`/app.css`、`/zimu-fullscreen.js`、`/data/*.json` 与打包结果逐个 diff，应完全一致（2026-12-07 实测一致）。
- Range：`curl -r 0-1023 -D - -o /dev/null https://maomao.shing19.cc/video/hevc.mp4` 应得 206、`content-range: bytes 0-1023/131051791`（线上在重新发布前可能仍有 h264.mp4，以后只验 hevc）。
- 编码与提示卡：新 user-data-dir 的 Google Chrome（Mac）读 `v.currentSrc` 应为 `hevc.mp4` 且能播；用 Playwright 自带 Chromium（解不了 HEVC）或在页面加载前把 `HTMLMediaElement.prototype.canPlayType` 打桩成空串、`window.MediaSource` 置空，应出现 `#hevc-card`（`data-kind=unsupported`），同时 `#timeline` 与知识卡照常渲染；自动版见 `scripts/ci/hevc-gate.test.mjs` 与 `e2e.mjs` 的 `hevcGate()`。
- 公开交互冒烟：计数、播放、拖到 08:49.62 看注音、点卡跳播、全屏、倍速、刷新保留倍速，宽屏和 390 宽各一遍。
- 未列入路由的文件（如 `/server.mjs`）应返回 404。

## Gotchas

- 公开站没有后端（`/api/*` 404）：AI 面板只能用自带 Router，站内点数显示「暂不可用」。新增的 `ai-*.js`、`credits.html/js` 都在 `deploy/site-files.json` 里，会被打进发布包；上线接 API 层是另一件事（L2）。
- Playwright 自带的 Chromium / headless shell 与 CI 的 Linux Chrome 都解不了 HEVC（`canPlayType` 为空）：公网包页面在它们里会显示提示卡而不是播放。以前这里会悄悄回退 H.264，现在没有回退。要在这类浏览器里测播放器控件（e2e 就是这样），得把 `<source>` 的 type 改成普通 mp4 并喂一份 H.264 灰屏；要测真实 HEVC 播放只能用 Mac 上的 Google Chrome / Safari。
- HEVC 的 `type` 必须写完整的 codecs 串。发布过程中先只写了 `codecs="hvc1"`，随后改为声明 Main 档 Level 4 与 AAC（发布源 commit b16c0319）。改 `build.py` 时保持完整串；`hevc-gate.js` 靠 `type` 里的 `hvc1|hev1` 判断「这页声明了 HEVC」，改写法要同步改它和 e2e。
- 提示卡文案和样式是先简单实现（`app.css` 末尾的 `.hevc-card`），正式样式等 PR #22 的设计稿统一；不要在它后面再加「回退到 H.264」的逻辑，Shing 决定不再有 H.264。
- 提示卡是盖在 `.frame` 上的绝对定位层：不支持时 `loadeddata` 不会收起它，只有「加载失败」类的提示会在后来成功加载时收起；改播放器 DOM 时核对它还盖得住视频区。
- 线上不是仓库文件原样：`index.html` 与 `app.js` 经 `build.py` 改写，直接拿 `public/` 和线上 diff 会显示不同。比对对象是打包结果。
- 新增或删除站点文件只改 `deploy/site-files.json` 一处。本机、打包、公网路由和 CI 都读这一份；`public/` 下有清单外的跟踪文件，或 `index.html` 引用了清单外的资源，CI 单元测试会直接失败。
- CSP 禁止内联脚本。任何 `<script>` 内联代码在本机能跑，线上会被拦截；内联 `style` 允许。
- `build.py` 会核对播放器标记恰好出现一次，`index.html` 里的 `<video>` 写法变了会直接报错，要同步改脚本，不要绕过检查。
- 本机经代理访问时，`curl -D -` 的第一行可能是代理的 `200 Connection established`，第二个状态行才是站点的 206。本机站用 `--noproxy '*'`。
- 公开发布的正式版本和部署清单不在本仓库：`deploy/manifest.json` 被 gitignore，只在发布机器本地，记录发布 commit、回滚点和证书。重新发布或回滚走 `hostinger-cloudflare-tunnel-deploy` skill，验收时只读线上。
- iPhone 真机 Safari 播放没有取得证据（事项 #556：设备需解锁），移动端结论来自 iOS 模拟器和 390 宽视口。不要把模拟器结果写成真机通过。
