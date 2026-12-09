# CI 与自动合并（L0 / L2）

## CI 检查什么

`.github/workflows/ci.yml` 在每个 PR 和每次 push 到 `main` 时运行，只有一个 job：`ci-gate`（它就是 `main` 分支保护里的 required status check，改名要同步改保护规则）。固定 Node 22.12.0、Python 3.12.8，不读本地视频、不用任何密钥、不访问线上站点，约 2 分钟。

| 步骤 | 脚本 | 覆盖 |
| --- | --- | --- |
| 语法与静态检查 | `scripts/ci/check-repo.mjs` | 所有跟踪的 `.js/.mjs/.cjs` 跑 `node --check`；`.py` 跑 `py_compile`；禁止提交视频（mp4/mkv/mov/webm/avi/m4v/ts 等）与超过 2 MB 的文件；扫描本机绝对路径（macOS/Linux/Windows 用户目录）和常见 token/私钥特征（GitHub、`sk-` 类 API key、AWS、Google、Slack、PEM 私钥） |
| 数据完整性 | `scripts/ci/check-data.mjs` | `subs.json`：id 连续、时间有效且有序、片段格式、`plain` 与 `lines` 一致；`cards.json`：字段与类型、id 唯一且等于 `episode-cue`、时间区间、`lines` 与解释行数、`cue` 指向存在的字幕且 `source_line`/起点与之吻合；`zh-top.json`：键是有效 cue、`top < bottom ≤ 1` |
| 黄金样本 / 性质 / 数据契约 | `scripts/ci/{property,contract}.test.mjs` | 性质：`parseRange` 与独立 RFC 9110 参考实现在 2 万个随机 header 上对拍，`segs` 在 1 万个随机行上保持「去掉注音后原文不丢不重」；契约：`app.js` 读取的每个字段缺失 / 类型错误、每条校验规则的反例，`checkData` 都必须拒绝（变异得分：`check-data` 33%→99%，`range.mjs` 82%→94%）；卡片黄金样本的 ffprobe 输入冻结在 `scripts/ci/fixtures/ep01-card-packets.json` |
| 级别标签 / 第 2–24 集样本 | `scripts/ci/check-season.mjs`、`scripts/ci/{jlpt,season}.test.mjs`，`check-data` 的级别闸门 | 每张卡必须有合法 `level`、`level_basis`、非空 `level_ref`；**词表一致性闸门**：`vocab` 的级别必须在 `vocab.tsv` 里、`grammar` 必须等于映射里的级别、`model` 与词表冲突必须有 `level_deviate_reason`；`data/season1/*.cards.json` 的结构、与 rows 一致、**不得含 `source_line`**、视频偏移元数据合法；三条写作静态检查（汉字后括注读音、标题与第 1 行教点一致→报错；重复教点与连续出卡→告警）；`episodeCards` 用第 1 集真实数据对拍；偏移测量用合成音频验证 |
| 后端存储 / 视频权限 | `scripts/ci/{backend,video-access}.test.mjs`（`node --experimental-sqlite`） | 迁移（重复、篡改、失败回滚）、六张表的列与约束、`points_ledger` 只追加（UPDATE/DELETE 被触发器拒绝）、余额不为负、400 步随机序列里余额 = 流水之和且守恒、订单付款确认幂等、激活码与设备上限（并发抢最后一个位置恰好一个成功）、第 1 集免费 / 付费集无权益 403 / 有权益 Range 206·416·HEAD、`..` 路径穿越、cookie 属性、`/api/health` 200·503、`server.mjs` 真实入口。全程 Unix socket，不占 TCP 端口 |
| AI 对话 / 点数 / 自带 Router | `scripts/ci/ai-chat.test.mjs`（`node --experimental-sqlite`） | 上下文前缀（同一分块内逐字节相同、只追加、黄金样本 `fixtures/ai-prefix-golden.json`）；换算与价格配置校验；适配层（SSE 解析、两种 usage 格式、错误映射）；点数不变量（余额 = 流水之和且守恒、不为负、首 token 前失败余额不变、停止与出错只扣已送达且 ≤ 预扣、两台设备抢最后一次额度、清扫幂等、160 步随机序列）；SSE 与鉴权、试看封顶；**日志、响应、数据库里没有 Key**（含真实通道开关，stub `fetch`）；Router 存储、校验、直连、错误信息无 Key；CSP 字典；`ai-usage-report` 的 mock 前后对比 |
| 单元测试 | `scripts/ci/unit.test.mjs`（`node --test`） | `compileSubs(ep01.ja.ass)` 逐字段等于 `data/subs.json`（黄金样本）；`deploy/range.mjs` 的 Range 解析（不可满足 416，语法无效按 RFC 忽略）；`build-cards.mjs` 的纯逻辑能逐字段复现 `data/cards.json`，同 cue 第二张卡报错；`deploy/site-files.json` 每项存在、`public/` 无清单外跟踪文件、`index.html`/`app.js` 引用的资源都在清单里 |
| 构建与核心冒烟 | `scripts/ci/smoke.mjs` | `deploy/build.py` 构建并检查产物恰好等于站点清单（构建不再改写页面；`<video>` 恰好一个且不带 `src` / `<source>`，HEVC 检测在 `player.js`，不再有 h264 / `--h264-only`）；在产物上启动 `deploy/server.mjs`，用几 KB 假 mp4 验证清单内每个文件、Range 206（正文按偏移比对）/416、语法无效 Range 忽略回 200、HEAD 忽略 Range、404、405、CSP 头；启动根目录 `server.mjs` 验证清单内每个文件、视频 Range、越界 416、语法无效回 200、畸形请求目标 400 且服务不崩、路径穿越 404 |
| 运行时护栏 | `scripts/ci/runtime.test.mjs` | `deploy/runtime.mjs`：空串与拼进来的 `"undefined"`/`"null"`/`"NaN"` 不得进入视频路径、socket、知识卡标题/解释；`PORT` 设置了就必须是 1..65535；`compileSubs`/`mergeCards` 遇到坏时间戳或 ffprobe 的 `N/A` 直接报错（以前 `JSON.stringify(NaN)` 会静默写成 `null`）；两个服务配置非法时立即退出 |
| HTTP 录制回放 | `scripts/ci/replay.mjs` + `scripts/ci/fixtures/http-replay.json` | 28 条真实浏览器（Chrome/Safari 探测、拖动、HEAD）、扫描器（路径穿越、`/.env`、残缺编码）、代理（空/超长 Range）请求按原样字节回放到公网包、本机服务、视频缺失的本机服务；比对状态码、`Content-Range`、正文切片，回放后服务必须存活、结构化日志可解析且不带查询串，并用 `doctor` 从日志定位视频缺失。`--case <名字>` 单条复现；`--record <url>` 只读录制线上响应写回 `live` 字段并列出漂移 |
| 浏览器回归（三个脚本，共用 `scripts/ci/e2e-lib.mjs`） | `scripts/ci/e2e.mjs`、`e2e-paywall.mjs`、`e2e-ai.mjs` | 都用系统 Google Chrome；视频是 ffmpeg 现生成的 25 分钟灰屏 H.264，CI 的 Chrome 解不了 HEVC，所以测播放与控件时 `newPage({hevc:'play'})` 把 HEVC 检测桩成「能解」，提示卡另用 `hevc:'block'` 测。**`e2e.mjs`（播放页与界面，本机 `server.mjs` 与 `build.py` 产物各一遍）**：数据加载、级别徽章 / 筛选 / 折叠 / 视频偏移、两套播放控件同步、快捷键与逐句按钮、更多菜单、倍速记忆、点卡跳播与进度轨标记、`#jpl-now` 对外契约（含在页面里执行伴读扩展 `snapshot()` 的消费方副本）；**字幕跟随**（自动滚动、点击跳转、真实滚轮手动滚动暂停与 5 秒恢复、拖进度条恢复、↑↓ 与 Enter、关闭跟随）；首页药柜与季目录；HEVC 提示卡（不支持 / 解码出错 / 仍然尝试）；视觉规范（日读夜读 × 桌面 1440 / 手机 390：无横向滚动、`box-shadow:none`、下拉箭头居中、聚焦环、触控目标）；手机布局（面板占满剩余高度、页面不滚）；无 console 错误（含 CSP 拦截）。**`e2e-paywall.mjs`**：带 SQLite 与 mock 支付的真实 `server.mjs`，药柜与「即将推出」、购买框与支付方式、支付宝二维码与 Stripe 跳转、刷新恢复订单、发码与解绑、买点数、领取响应丢失与码被领走、断网。**`e2e-ai.mjs`**：自带 Router（本机与公网包）、站内点数全链路（试看、流式、扣点、刷新对账、停止、失败与过滤退款、无 done 断线、流水页核对、余额不足、购买点数、改用自己的 Router、换服务商不沿用旧 Key）、引用四种状态与冻结、三处「问」、设置弹窗、手机输入框；Router 用 `scripts/mock-router.mjs` |

本机跑同一套：`npm run ci`；浏览器回归另需 `npm i --no-save playwright-core@1.65.2` 后 `node scripts/ci/e2e.mjs`、`e2e-paywall.mjs`、`e2e-ai.mjs`（需要 ffmpeg 与 Google Chrome，`E2E_CHANNEL=chromium` 可改用 Playwright 自带浏览器——它解不了 HEVC，播放类断言靠桩，提示卡类断言照常）。`BASE=http://127.0.0.1:<端口> node scripts/ci/e2e-paywall.mjs` 可对远端预览（`ssh -L`）跑付费墙回归。

已知边界：CI 只看 PR 最终的文件树，不审 PR 中间提交的历史；隐私扫描是特征匹配，不能代替提交前自查。

## 出事先跑自检

`node scripts/doctor.mjs`（带参数时不走 `npm run`，npm 会回显参数）：代码版本与未提交改动、站点清单文件是否齐、数据条数与最近生成时间、视频在不在、本机服务首页与视频首字节、`/tmp/jp-learn-video.log` 里最近一次结构化启动与之后的异常事件。`node scripts/doctor.mjs --url https://maomao.shing19.cc` 再加线上核对：逐文件 sha256 对比当前代码的构建包，并用 `HEAD + Range` 探针判断线上服务端是不是旧版本。只输出计数、文件名、大小、时间和哈希，不输出字幕原文与本机绝对路径。

两个服务都只在异常时写一行 JSON（`start` 启动自检、`http` 非 404 的 4xx/5xx、`stream_error`、`video_missing`）：只记方法、已知路由名（未知路径只记长度）、处理时实际得到的 Range 类别（`single`/`unsatisfiable`/`ignored`/`not_applied`）与长度，不记路径或 Range 原文、UA、IP、正文；护栏报错也不回显被拒绝的原值。线上用 `journalctl --user -u <服务名> | grep '"event"'` 看。

## 分层规则

- **L0：可以自动合并。** 纯 Bug 修复、测试、重构、文档、CI 本身的小改动。开 PR 后执行 `gh pr merge --auto --squash --delete-branch`，`ci-gate` 全绿即自动合入，分支自动删除。
- **L2：必须 Shing 确认，不得开自动合并。** 涉及公网部署（Hostinger、`deploy/` 的上线行为、域名/隧道）、付费 API（模型、TTS、存储等会产生费用或需要密钥的调用）、重大交互设计（播放器、字幕、知识卡的主要交互或视觉改版）。PR 描述写明 `L2`，等 Shing 明确同意后再手动合并。

拿不准就按 L2 处理。

## 开发 PR 的直接合并规则（Shing 已授权）

授权日期 2026-12-09；来源：Shing 经 10x PM 主聊天的原话「可以的，你直接合，不需要问过我。」

**适用范围**：开发 PR（功能、修复、测试、文档、抽检报告等）。满足下面全部条件，负责合并的 agent 可以直接合进 `main`，不必再问 Shing：

1. `ci-gate` 全绿，且 `gh pr view <n> --json mergeable,statusCheckRollup` 显示可合并。
2. 经过**独立复核**：复核者必须是**另一家厂商的模型**（例如 Claude 写的由 Gemini / Codex 等复核）。同厂商开新会话复核只算降级复核，**不满足**本条件。复核结论要留在 PR 或关联的抽检报告 PR 里。
3. **必须修问题清零**：复核提出的「必须修」项都已修完；PR 之后又有实质改动（如改变支付方案）的，改动部分需重新复核。

**两个例外，必须先问 Shing，即使上面条件都满足**：

- 把新功能部署到公网正式站点；
- 接通真实收款。

合并本身不等于部署：合进 `main` 不会上线，上线仍按 L2 流程等 Shing 同意。

**2026-12-09 补充决定：这批 PR 跳过跨厂商复核。** Shing 经 10x PM 主聊天决定，#10、#16、#17、#18、#19、#22 及之后的集成分支不再要求上面第 2 条的跨厂商复核。这批 PR 的合并条件改为：`ci-gate` 全绿，且已知必须修的评审问题清零（#20、#21 列出的阻塞项已在 #18、#19 修完并复检）。上面的两个例外不变：部署到公网正式站点、接通真实收款之前仍必须先问 Shing。这条只适用于上述 PR 与其集成分支，之后新开的 PR 仍按第 1–3 条。

**合并顺序与方式**：

- 按依赖顺序合并：被依赖的 PR 先合，抽检报告紧随其被检查的 PR。
- 每合一个，都要用 `gh run list --branch main` 找到这次合并触发的 CI，`gh run watch` 等它结束；`main` 上全绿才合下一个。`main` 变红就停止，先报告，不继续合。
- 合并方式用 merge commit：`gh pr merge <n> --merge`，**不要 squash**。这批 PR 是叠着的，squash 会改写提交，让后面的 PR 冲突。合并后若后一个 PR 因此冲突，在它的分支上 rebase 或合并 `main`，只解决冲突、不改内容，推送并等 CI 全绿再合。
- 本节只约束开发 PR 的直接合并；上一节 L0 的 `--auto --squash` 仅适用于互不叠加的独立小改动。

**被替代的旧 PR**：被新设计替代而要关闭的 PR，关闭前必须在该 PR 里留言写明原因（被哪个 PR / 哪个设计替代、为什么），再关闭。

## 仓库设置（本仓库已开）

- Settings → General：开启 Allow auto-merge、Automatically delete head branches。
- `main` 分支保护：Required status check = `ci-gate`；不要求审批人数（单人仓库要求审批会让自动合并永远卡住）；不要求分支与 main 同步（`strict: false`，减少自动合并卡在“需要更新分支”）；不对管理员强制（`enforce_admins: false`），出事故时管理员仍可直接 hotfix。

取舍：非管理员无法绕过 CI；管理员保留逃生口，代价是管理员身份的直接 push 不受 CI 约束，所以日常改动一律走 PR。

## 复制到其他仓库的极简模板

1. 拷文件：`.github/workflows/ci.yml`，以及 `scripts/ci/check-repo.mjs`（通用，可原样复用）。`check-data.mjs` 和 `smoke.mjs` 是本项目专用，换成目标仓库自己的数据校验和冒烟脚本；在 `package.json` 加 `"ci"` 脚本串起来。
2. 本机先跑通：`npm run ci`（或依次 `node scripts/ci/<脚本>.mjs`）。
3. 走 PR 合入 CI 配置，等 `ci-gate` 在 GitHub 上至少跑过一次。
4. 开设置并加保护（把 `OWNER/REPO` 换掉）：

```bash
gh api -X PATCH repos/OWNER/REPO -F allow_auto_merge=true -F delete_branch_on_merge=true
gh api -X PUT repos/OWNER/REPO/branches/main/protection --input - <<'JSON'
{
  "required_status_checks": { "strict": false, "checks": [{ "context": "ci-gate", "app_id": 15368 }] },
  "enforce_admins": false,
  "required_pull_request_reviews": null,
  "restrictions": null
}
JSON
# 回读确认
gh api repos/OWNER/REPO --jq '{allow_auto_merge, delete_branch_on_merge}'
gh api repos/OWNER/REPO/branches/main/protection --jq '{checks: .required_status_checks.checks, strict: .required_status_checks.strict, enforce_admins: .enforce_admins.enabled}'
```

`app_id: 15368` 是 GitHub Actions，限定只认 Actions 报的 `ci-gate`。

5. 日常 L0 PR：

```bash
git switch -c fix/xxx && git commit -am "fix: ..." && git push -u origin HEAD
gh pr create --fill
gh pr merge --auto --squash --delete-branch
gh pr checks --watch
```
