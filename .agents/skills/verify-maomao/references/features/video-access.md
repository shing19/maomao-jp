# 视频权限（付费集拦截与 Range）

每季第 1 集免费，其余集必须有该季权益才能取视频；服务端校验，不靠前端隐藏。设计见 `docs/state-charts/content-access.md`、决策见 `docs/decisions.md` D14、D15。

## Sub-features

- 免费集：每季第 1 集（`config.freeEpisode`）任何人可看，缓存 `private, max-age=3600`
- 付费集：请求带 `maomao_device` cookie → 设备 → 激活码 → 本季权益（`active`，或通票预付 `prepaid` 且该季已上线）才放行；缓存 `private, no-cache`
- 缺文件：有权益（或免费集）但数据目录里没有该集的 `hevc.mp4` → 明确的 404（正文 `video file not available`，日志 `video_missing`）；没权益的人先得到 403，不泄露文件有没有
- 拒绝：没权益一律 **403**（无 cookie、伪造 cookie、没买这一季、权益退款、码被吊销），`private, no-store`，正文只有一句提示；未上线的季、超出集数、非法路径是 404
- 路由：`/video/s<季>/e<两位集号>/hevc.mp4`，**每集只有 HEVC 一份**（Shing 2026-12-09 决定，D18），没有 h264 路径（404）；本机 `server.mjs` 的旧地址 `/video/01.mp4` 仍指向 `VIDEO` 环境变量那个文件
- Range：放行后与旧视频一致（`deploy/range.mjs`）：206 + `Content-Range`、越界 416、语法无效忽略回 200、HEAD 忽略 Range
- 激活：`POST /api/activate {code}` → 200 + `Set-Cookie`（HttpOnly、SameSite=Lax）；无效码 400（不区分不存在与失效）；设备已满 409 且不发设备 cookie；限速 429（M3）；`GET /api/me` 看当前权益；`GET /api/catalog` 列季、集、哪集免费、价目配置

## 入口（用户视角）

浏览器请求某集视频（`<video>` 的 `src`、下载链接、直接开地址）。M3 起页面有选集（见 [paywall](paywall.md)）；直接验证仍然走 `/video/s1/e02/hevc.mp4` 这类地址和页面里 `fetch`。

## 驱动与验证

- 自动：`npm test` 里的 `scripts/ci/video-access.test.mjs`（免费集、403 矩阵、有权益的 Range 内容与偏移、权益状态变化、激活与设备上限、cookie 属性、`server.mjs` 真实入口）与 `backend.test.mjs`
- 手工（远端预览，见 `docs/remote-dev.md`）：新 user-data-dir 的 Google Chrome 打开预览，点播放看 `#v.currentTime` 前进；页面里 `fetch('/video/s1/e02/hevc.mp4')` 得 403，`<video src=…e02…>` 得 `error.code===4`；`POST /api/activate` 后同一请求得 206
- 取证：只用文件名和状态码，不把激活码、cookie 值写进 PR 或日志

## Gotchas

- 状态图要求「不依赖前端隐藏」：测试必须直接请求视频地址，不能只看页面上有没有锁图标。
- 路径里的 `..`、`%2e%2e` 会先被规范化再判权限；想借免费集路径绕过去，拿到的仍是目标集的 403。改路由匹配时保留这两条测试。
- 通票把未上线的季记为 `prepaid`，该季在 `config.json` 里 `status` 变成 `live` 才可看；未上线季的第 1 集同样 404。
- 免费集允许 `max-age=3600`，付费集不能，否则别的会话可能从浏览器或中间缓存拿到已鉴权的响应；`Vary: Cookie` 不能删。
- 数据目录里可能还留着旧的 `h264.mp4`（#614 清理前），服务端不认它；别把 H.264 文件改名成 `hevc.mp4`，会在不支持的浏览器上被提示卡拦下或播不出。
- 日志只记已知路由名和状态码，不记 cookie、激活码；被拒请求会在 `http` 事件里留一行 403（测试里检查了日志不含 cookie 名与路径）。
- 远端开发机不能用 TCP 回环，测试用 Unix socket；见 `remote-dev.md`。
