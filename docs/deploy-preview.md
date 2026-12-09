# 设计预览（maomao-preview.shing19.cc）

视觉已定为 B 药草手帖（扁平按钮版，见 `docs/visual-spec.md`）。这个子域名保留，用来放 **B 的视觉展示页**和**完整功能原型**，供 Shing 确认产品设计。**确认并进入正式开发后要撤掉**（见下面「撤掉预览」）。

- 站点：`https://maomao-preview.shing19.cc/`（只有这一个子域名；用路径区分页面）
- 纯静态：不接后端、不接支付；视频区是彩条占位，不使用动画截图或版权素材；价格为示意
- 不让搜索引擎收录：每页 `<meta name="robots" content="noindex,nofollow">`，服务端每个响应带 `X-Robots-Tag: noindex, nofollow`，`/robots.txt` 全站禁止抓取
- 依赖 PR #11（方向 C 与三方评审）：本分支基于 `m2-direction-c`，#11 合并后再合并本 PR

| 路径 | 内容 |
| --- | --- |
| `/` | 入口页 |
| `/design/` | **完整功能原型**：真实第 1 集字幕与知识卡；点字幕跳转、知识卡挂在字幕下、跟随与暂停跟随、AI 对话、付费墙 / 激活码 / 找回 / 解绑、我的权益、点数流水、设置、日读夜读；桌面与手机。页面顶部「演示状态」可一键进入「已解锁」「点数 1」「下一次 AI 失败」「浏览器不支持 HEVC」等状态（占位彩条视频本身是 H.264，HEVC 提示是模拟的；`#/watch?hevc=0` 直达该状态） |
| `/b/` | B 药草手帖 · 视觉定稿展示页（扁平按钮） |

`/design/` 里的路由：`#/`（选集）、`#/watch`、`#/watch?tab=ai`、`#/watch?t=162`（跳到某秒）、`#/watch?filter=card`、`#/paywall`、`#/code`、`#/recover`、`#/settings`、`#/router`、`#/rights`、`#/credits`。

## 文件

| 路径 | 作用 |
| --- | --- |
| `design/previews/index.html` | 入口页 |
| `design/previews/b/index.html` | 视觉定稿展示页 |
| `design/previews/inject.mjs` | 把预览条、共用 mock 数据和支付块写进 `b/index.html`（幂等） |
| `design/previews/design/{index.html,app.css,app.js}` | 完整功能原型（无框架，原生 JS） |
| `design/previews/design/data/{subs,cards}.json` | 真实第 1 集字幕（`data/subs.json`）与知识卡（main 上带 `level` 字段的 `data/cards.json`）的快照 |
| `design/previews/design/gen-testbars.sh` | 用 ffmpeg 生成 22:52 的彩条占位视频 `video/testbars.mp4`（约 0.5MB，**不进仓库**，`.gitignore` 已忽略 `video/`） |
| `design/previews/audit.mjs` | `/b/` 验收脚本 |
| `design/previews/audit-design.mjs` | `/design/` 验收脚本：1440 与 390 下全部页面与弹窗、点字幕跳转、跟随与暂停跟随、AI 点数、付费墙、夜读、聚焦环、手机布局 |
| `tools/deploy/preview-serve.mjs` | 生产机上跑的静态服务器（只读、监听 127.0.0.1、noindex 响应头、支持视频 Range） |
| `tools/deploy/maomao-preview.json` | `deploy-site` 配置：子域名 `maomao-preview`、端口 24190、包含 `index.html`、`b`、`design` |
| `tools/deploy/maomao-preview-sync` | 生成彩条视频，并把静态文件和服务器脚本放到生产机开发容器工作区 `maomao-preview/`（`deploy-site` 从这里取文件） |

## 发布 / 更新

`deploy-site` 在 `~/Projects/stopmo-stickers/tools/deploy/deploy-site`（用法见那个仓库的 `docs/deploy.md` 与脚本文件头注释）。

```bash
node design/previews/inject.mjs                 # 改过 b 页的共用部分后重新生成（幂等）
tools/deploy/maomao-preview-sync                # 生成彩条视频 + 同步到生产机 maomao-preview/ 目录
DS=~/Projects/stopmo-stickers/tools/deploy/deploy-site
$DS deploy --config tools/deploy/maomao-preview.json --infra   # 首次：同时写隧道主机名和 DNS（仅 maomao-preview.shing19.cc）
$DS deploy --config tools/deploy/maomao-preview.json           # 之后的更新（不碰 Cloudflare）
$DS status --config tools/deploy/maomao-preview.json
$DS rollback --config tools/deploy/maomao-preview.json         # 回到上一个版本
```

失败时脚本按本次记下的改动逐项回滚；不要手工改 Cloudflare 或防火墙。

验收（用新 user-data-dir 的无头 Chrome，不碰个人浏览器）：

```bash
PW=<playwright-core 入口> node design/previews/audit.mjs https://maomao-preview.shing19.cc [--shots <目录>]
PW=<playwright-core 入口> node design/previews/audit-design.mjs https://maomao-preview.shing19.cc [--shots <目录>]
```

## 撤掉预览（产品设计确认、进入正式开发后）

```bash
~/Projects/stopmo-stickers/tools/deploy/deploy-site undeploy --config tools/deploy/maomao-preview.json --purge
```

这条命令：删除 `maomao-preview.shing19.cc` 的隧道主机名和 DNS 记录、停止并删除服务、撤掉防火墙放行规则和 include、删除 unit 与 `/opt/ir320/sites/maomao-preview/`。只作用于这个站点自己的东西，不影响 goodsoul.live、maomao.shing19.cc 和其他站点。

`--purge` 之后还留着（无害，可选清理）：

- 生产机开发容器工作区里的源文件 `/home/orca-dev/workspace/maomao-preview/`
- 系统用户 `ir320-maomao-preview`
- Mac 上的备份 `~/.codex/private/deploy-site/maomao-preview/`（隧道配置备份）

## 范围说明

- 本站点只有一个子域名 `maomao-preview.shing19.cc`，没有改动 goodsoul.live、maomao.shing19.cc 或其他站点
- `scripts/ci/check-repo.mjs` 的「Linux 本机路径」规则有一个窄例外：`/home/orca-dev/workspace/`（生产机开发容器的公开部署路径，写在 `tools/deploy/maomao-preview.json` 里），其他 `/home/<用户>/` 仍会被拦
- 这一版（A/C/D 删除、/design/ 新增）之后，旧的 `/a/`、`/c/`、`/d/` 路径不再存在
