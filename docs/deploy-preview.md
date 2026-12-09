# 视觉方向公网预览（maomao-preview.shing19.cc）

用来让 Shing 在选定视觉方向前，直接在浏览器里点开四个方向比较。**选完方向后要撤掉**（见下面「撤掉预览」）。

- 站点：`https://maomao-preview.shing19.cc/`（只有这一个子域名；四个方向用路径区分）
- 纯静态：不接后端、不接支付、不用动画截图或版权素材（视频区是占位）；价格是示意
- 不让搜索引擎收录：每页 `<meta name="robots" content="noindex,nofollow">`，服务端每个响应带 `X-Robots-Tag: noindex, nofollow`，`/robots.txt` 全站禁止抓取
- 依赖 PR #11（方向 C 与三方评审）：本分支基于 `m2-direction-c`，#11 合并后再合并本 PR

| 路径 | 内容 |
| --- | --- |
| `/` | 四个方向的入口页（每个方向的首页 / 播放页 / 付费墙直达链接） |
| `/a/` | A 朱墙：暗红朱漆 + 金线窗棂，宫廷夜戏氛围最浓 |
| `/b/` | B 药草手帖：暖和纸 + 绿青药柜，花街药铺的手账感 |
| `/c/` | C 本草誌：素白细线的编辑风，长时间精读最清爽 |
| `/d/` | D 推荐方案：C 的骨架与排版 + B 的暖纸底和朱印，可切「日读 / 夜读」深色（记住选择） |

每个方向有三个页面，用 hash 区分：`#home`（选集）、`#watch`（播放页）、`#paywall`（选集锁定 + 购买框，支付方式默认支付宝、可选银行卡）。
每页顶部的预览条显示方向名和一句话特点，并能切到其他方向（停留在同一个页面）。

## 文件

| 路径 | 作用 |
| --- | --- |
| `design/previews/{a,b,c,d}/index.html`、`design/previews/index.html` | 四个方向和入口页（单文件，无外部资源） |
| `design/previews/inject.mjs` | 把预览条、共用 mock 数据（集数标题、方案价格）、支付选择块和交互逻辑写进四个页面（幂等） |
| `design/previews/audit.mjs` | 验收脚本：全新 user-data-dir 的无头 Chrome，四个方向 × 三个页面 × 桌面 1440 / 手机 390 |
| `tools/deploy/preview-serve.mjs` | 生产机上跑的静态服务器（只读、监听 127.0.0.1、带 noindex 响应头） |
| `tools/deploy/maomao-preview.json` | `deploy-site` 配置：子域名 `maomao-preview`、端口 24190、包含 `index.html` 和 `a b c d` |
| `tools/deploy/maomao-preview-sync` | 把静态文件和服务器脚本放到生产机开发容器工作区 `maomao-preview/`（`deploy-site` 从这里取文件） |

## 发布 / 更新

`deploy-site` 在 `~/Projects/stopmo-stickers/tools/deploy/deploy-site`（用法见那个仓库的 `docs/deploy.md` 与脚本文件头注释）。

```bash
node design/previews/inject.mjs                 # 改过共用部分后重新生成（幂等）
tools/deploy/maomao-preview-sync                # 同步到生产机 maomao-preview/ 目录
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
```

检查：HTTP 200、控制台无报错、无横向滚动（1440 / 390）、下拉图标上下居中、预览条链接、支付方式默认支付宝并可切到银行卡、手机端导航可见、D 的夜读切换可用且刷新后保持、`X-Robots-Tag` 与 `meta robots`。

## 撤掉预览（Shing 选完方向后）

```bash
~/Projects/stopmo-stickers/tools/deploy/deploy-site undeploy --config tools/deploy/maomao-preview.json --purge
```

这条命令：删除 `maomao-preview.shing19.cc` 的隧道主机名和 DNS 记录、停止并删除服务、撤掉防火墙放行规则和 include、删除 unit 与 `/opt/ir320/sites/maomao-preview/`。只作用于这个站点自己的东西，不影响 goodsoul.live、maomao.shing19.cc 和其他站点。

`--purge` 之后还留着（无害，可选清理）：

- 生产机开发容器工作区里的源文件 `/home/orca-dev/workspace/maomao-preview/`
- 系统用户 `ir320-maomao-preview`
- Mac 上的备份 `~/.codex/private/deploy-site/maomao-preview/`（隧道配置备份）

## 范围说明

- 本站点只新增了一个子域名 `maomao-preview.shing19.cc`，没有改动 goodsoul.live、maomao.shing19.cc 或其他站点
- `scripts/ci/check-repo.mjs` 的「Linux 本机路径」规则新增了一个窄例外：`/home/orca-dev/workspace/`（生产机开发容器的公开部署路径，写在 `tools/deploy/maomao-preview.json` 里），其他 `/home/<用户>/` 仍会被拦
