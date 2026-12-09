# 远端开发方式（Hostinger）

猫猫教室的后端（SQLite、API、付费视频）在 Hostinger 上开发和测试；Mac 上的 worktree 只用来和 GitHub 交换代码，不在 Mac 上跑服务、不在 Mac 上写业务代码。M3、M4 的 worker 照本文做，所有命令都可以原样复制。

## 先看这几条事实（2026-12-09 实测）

| 事实 | 后果 |
| --- | --- |
| `ssh hostinger`（用户 `shing`，uid 59915）已配 ControlMaster，免密 | 所有远端操作走 `ssh hostinger '<命令>'`；长任务放远端 tmux |
| **远端不能出站**：DNS 解析失败，443 超时（宿主 nft `output` 链默认丢弃，只按服务 UID 放行，`shing` 不在名单里） | 远端不能 `git clone` GitHub、不能下 Node、不能 `npm install`。Node、代码、视频都由 Mac 经 ssh 传过去 |
| **远端连 `127.0.0.1` 的 TCP 也被丢弃**（自己监听的端口自己连不上，`ping 127.0.0.1` 丢包） | 远端跑不了任何用 TCP 回环的东西：开发预览改听 **Unix socket**，浏览器经 `ssh -L 本地端口:socket路径` 访问；见下文「预览」 |
| `unshare -rn`（用户命名空间绕过）被 apparmor 拒绝 | 没有绕过办法，也**不要**用 sudo、改防火墙或换服务账户（宿主管理员 Fairy 2026-12-09 明确：默认拒绝、按服务 UID 授权是有意的） |
| 远端没有 ffmpeg，也没有 node（系统层面） | Node 装在 `~/.local/node`（用户态）；彩条测试视频在 Mac 上用 ffmpeg 生成再传 |

所以和任务书「远端从 GitHub https 匿名克隆」不同：**仓库由 Mac 经 git over ssh 推到远端**，提交后再由 Mac 取回、推 GitHub 开 PR。远端始终没有任何 GitHub 令牌或私钥。

## 一次性搭建（M0 已做完；新里程碑只需要第 2 步和第 3 步）

### 1. 远端用户态 Node（版本对齐 CI 的 22.12.0）

在 **Mac** 上下载并校验，再传到远端解压：

```bash
V=22.12.0
cd "$(mktemp -d)" && curl -fsSLO https://nodejs.org/dist/v$V/node-v$V-linux-x64.tar.xz \
  && curl -fsSL https://nodejs.org/dist/v$V/SHASUMS256.txt | grep linux-x64.tar.xz | shasum -a 256 -c -
ssh hostinger 'mkdir -p ~/dev/maomao ~/.local'
rsync -a node-v$V-linux-x64.tar.xz hostinger:.local/
ssh hostinger "cd ~/.local && tar -xJf node-v$V-linux-x64.tar.xz && ln -sfn node-v$V-linux-x64 node && rm node-v$V-linux-x64.tar.xz"
ssh hostinger 'cat > ~/dev/maomao/env.sh' <<'ENV'
# source ~/dev/maomao/env.sh —— 远端用户态 Node（~/.local/node），不改系统包
export PATH="$HOME/.local/node/bin:$PATH"
ENV
```

非交互的 `ssh hostinger '…'` 不读 `.profile`，所以**每条涉及 node/npm 的远端命令都要先 `source ~/dev/maomao/env.sh`**（本文后面的命令都带了）。核对：`ssh hostinger 'source ~/dev/maomao/env.sh && node -v'` 应输出 `v22.12.0`。

Node 22.12 的 `node:sqlite` 需要 `--experimental-sqlite`（22.13 起不需要，带着也无害）。`npm test`、`npm run migrate`、`scripts/dev-preview.sh` 都已带好参数。

### 2. 每个里程碑一个远端克隆，git 通道是 ssh

远端仓库设成「推送时同步工作区」（`updateInstead`），Mac 把它加成一个 git remote：

```bash
# 远端：建仓库（M0 示例；M3 把 m0 换成 m3）
ssh hostinger 'git init -q -b seed ~/dev/maomao/m0 && cd ~/dev/maomao/m0 \
  && git config receive.denyCurrentBranch updateInstead \
  && git config user.name shing19 && git config user.email kk1903@qq.com'
# Mac：在自己的 worktree 里加远端、推第一份代码
git remote add hostinger ssh://hostinger/~/dev/maomao/m0
git push hostinger HEAD:refs/heads/seed
# 远端：切到和 Mac 同名的分支，删掉 seed
ssh hostinger 'cd ~/dev/maomao/m0 && git checkout -q -b <分支名> seed && git branch -D seed'
```

`ssh://hostinger/~/...` 里的 `~` 由 git 在远端展开成家目录，文档里不用写绝对路径。想省一次全量推送，可以在远端从已有克隆本地克隆：`ssh hostinger 'git clone -q ~/dev/maomao/m0 ~/dev/maomao/m3'`，再在 m3 里同样配 `receive.denyCurrentBranch` 与 `user.*`。

### 3. 数据目录与环境文件

视频、数据库放在仓库之外的 `~/dev/maomao/data/`，布局：

```
~/dev/maomao/data/
  maomao.sqlite                      # 数据库（默认路径，MAOMAO_DB 可覆盖）
  video/s<季>/e<两位集号>/hevc.mp4     # 每集只有这一份（HEVC，CRF 28）；例：video/s1/e02/hevc.mp4
```

环境文件（只在远端、`chmod 600`、不进仓库；现在没有真实密钥，支付和模型一律 mock）：

```bash
ssh hostinger 'umask 077; printf "MAOMAO_DATA_DIR=$HOME/dev/maomao/data\nVIDEO=$HOME/dev/maomao/data/video/s1/e01/hevc.mp4\n" > ~/dev/maomao/.env.m0; chmod 600 ~/dev/maomao/.env.m0'
```

以后真实密钥（支付宝应用私钥与支付宝公钥、Stripe secret 与 webhook secret、模型 API Key）也只放 `~/dev/maomao/.env.*`，不要写进命令行参数、日志、PR 或聊天。

### 4. 视频与测试彩条

真实视频在 Mac 上，用 rsync 传到数据目录（**非仓库**；单集约 900 MB，M0 实测约 4 分钟一集）：

```bash
ssh hostinger 'mkdir -p ~/dev/maomao/data/video/s1/e0{1,2,3,4}'
# 正式视频只有 HEVC：把已压好的 hevc 文件传到 hevc.mp4（压制与上传由 #614 负责）
rsync -a --partial --inplace <本机 HEVC 文件> hostinger:dev/maomao/data/video/s1/e01/hevc.mp4
```

早期 M0 回归用的 `~/Downloads/影/01–03.mp4` 是 H.264，已按旧布局传成了 `h264.mp4`，**现在服务端不认它**（h264 路径 404）。这几份旧文件先留在数据目录里，由 #614 清理，不要手动删，也不要改名当 hevc 用（播放器会因为解不了而显示提示卡）。

远端没有 ffmpeg，彩条在 Mac 上生成再传（10 秒 HEVC，约 130 KB）：

```bash
D=$(mktemp -d) && scripts/gen-testbars.sh "$D" && rsync -a "$D"/hevc.mp4 hostinger:dev/maomao/data/video/s1/e04/
```

M0 的开发数据目录里：第 4 集 `e04/hevc.mp4` 是彩条（权限、Range、播放都能用它验）；第 1–3 集目前只有旧的 `h264.mp4`，等 #614 补上真实 HEVC。

## 日常循环：Mac ↔ 远端 ↔ GitHub

```bash
# 1) Mac → 远端：把 Mac worktree 当前提交推过去（远端工作区必须干净，否则 git 会拒绝）
git push hostinger HEAD:<分支名>

# 2) 在远端改代码、跑测试、提交（用 VS Code Remote-SSH，或在 ssh 里写文件；不要在 Mac 上改业务代码）
ssh hostinger 'cd ~/dev/maomao/m0 && source ~/dev/maomao/env.sh && npm test'
ssh hostinger 'cd ~/dev/maomao/m0 && git add -A && git commit -q -m "feat: …

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"'

# 3) 远端 → Mac：取回提交，从 Mac 推 GitHub、开 PR
git fetch hostinger <分支名> && git merge --ff-only FETCH_HEAD
git push origin HEAD && gh pr create …
```

约定：

- 同一时刻**只在一边改**同一分支。Mac 上只做取回、合并、推送、开 PR、看 CI；如果必须在 Mac 上改文档，改完先 `git push hostinger` 再继续。
- 远端分支和 Mac 的分支同名；`git push hostinger` 被拒说明远端工作区有未提交改动，先去远端提交，或 `git stash push -u -m <标记>`（不要用裸 `git stash`）。
- 提交信息末尾带 `Co-Authored-By: …`，PR 描述末尾带 `🤖 Generated with [Claude Code](https://claude.com/claude-code)`。
- 远端 `git` 没有也不需要 GitHub 凭据；要同步 `origin/main` 的新提交，在 Mac 上 `git fetch origin` 后 `git push hostinger origin/main:refs/heads/main`，再到远端 `git merge main`。
- 通过 `ssh hostinger '…'` 写文件时，一次调用只放**一个** heredoc，结束标记要唯一（文件内容里出现同名标记会提前结束），标记后不要再接命令；否则 heredoc 之后的内容会被本机 shell 执行（M0 踩过：文件写到了 Mac 工作区）。

## 测试：哪些能在远端跑，哪些不能

| 命令 | 远端 | 说明 |
| --- | --- | --- |
| `node scripts/ci/check-repo.mjs`、`check-data.mjs` | ✅ | 静态检查与数据校验，与网络无关 |
| `npm test` | ✅ | 单元 / 性质 / 契约 / 运行时 / **后端存储 / 视频权限**；新测试全程走 Unix socket，不占端口 |
| `node scripts/ci/smoke.mjs`、`replay.mjs`、`e2e.mjs` | ❌ 待验 | 它们用 TCP 回环起服务再请求，远端会卡住直到超时。**完整 `npm run ci` 以 GitHub Actions 的 `ci-gate` 为准** |
| 真实外部 API（支付宝、Stripe、模型）的联调 | ❌ 待验 | 远端不能出站；M0 一律 mock |

写新测试时：要起 HTTP 服务就监听 Unix socket（见 `scripts/ci/video-access.test.mjs` 里的 `fetch` shim），不要监听 TCP 端口，这样远端和 CI 都能跑。

## 长时间运行的东西放 tmux

会话名一律以 `maomao-` 开头（`maomao-m0-preview`、`maomao-m3-test` …），不要把开发服务或长测试挂在单次 ssh 命令上。

```bash
ssh hostinger 'tmux ls'                                        # 看有哪些会话
ssh hostinger 'tmux new -d -s maomao-m0-test "cd ~/dev/maomao/m0 && source ~/dev/maomao/env.sh && npm test 2>&1 | tee ~/dev/maomao/m0-test.log"'
ssh hostinger 'tail -n 30 ~/dev/maomao/m0-test.log'            # 读输出
ssh hostinger 'tmux kill-session -t maomao-m0-test'            # 收尾
```

**不要**用 `pkill -f <关键字>`：它会匹配到你自己的 ssh 命令行，把当前连接杀掉（M0 踩过）。结束服务用 `tmux kill-session` 或精确的 pid。

## 预览：开发服务 + Mac 上访问

开发服务监听 Unix socket `/run/user/59915/maomao-<里程碑>.sock`（`$XDG_RUNTIME_DIR` 下，目录权限 700，只有 `shing` 能进），**不监听任何 TCP 端口**。启动：

```bash
ssh hostinger 'tmux new -d -s maomao-m0-preview "cd ~/dev/maomao/m0 && scripts/dev-preview.sh m0 2>&1 | tee ~/dev/maomao/m0-preview.log"'
ssh hostinger 'curl -s --unix-socket /run/user/59915/maomao-m0.sock http://x/api/health'     # 远端自测
```

Mac 上把本地端口转到这个 socket（OpenSSH 支持 `-L 端口:socket路径`），然后用浏览器打开 <http://127.0.0.1:14517/>：

```bash
ssh -N -L 14517:/run/user/59915/maomao-m0.sock hostinger        # 前台；加 -f 放后台；用完 kill 掉
curl --noproxy '*' http://127.0.0.1:14517/api/health
```

页面里：第 1 集（`/video/01.mp4`，指向 `VIDEO`；开发数据目录第 1 集还没有 HEVC 时，把 `VIDEO` 指到 `e04/hevc.mp4` 彩条）直接播放；`/video/s1/e02/hevc.mp4` 之类的付费集没有权益返回 403。要看有权益的样子，在远端发一个测试码并从页面请求激活（库里只存哈希，明文只显示这一次）：

```bash
ssh hostinger 'cd ~/dev/maomao/m0 && source ~/dev/maomao/env.sh && set -a && . ~/dev/maomao/.env.m0 && set +a \
  && node --experimental-sqlite --disable-warning=ExperimentalWarning server/admin.mjs issue --seasons 1'
# 浏览器控制台或脚本里： fetch('/api/activate', {method:'POST', body: JSON.stringify({code:'XXXX-XXXX-XXXX-XXXX'})})
```

无头浏览器验证用**新的 user-data-dir**（不碰 Shing 的浏览器），并加 `--no-proxy-server`（Mac 上的系统代理会截走 127.0.0.1 请求）。M0 的验证思路：Playwright `launchPersistentContext(临时目录, {channel:'chrome', headless:true, args:['--no-proxy-server']})` → 打开首页点播放，`currentTime` 前进且 `paused===false`；再在页面里 `fetch` 与 `<video>` 请求第 2 集，期望 403 与 `video.error.code===4`；激活后同一请求得到 206。

## M3 预览：付费墙与 mock 支付

M3 的预览用独立的环境文件与数据目录（视频软链到 M0 的 `~/dev/maomao/data/video`，数据库另放，不污染 M0）：

```bash
ssh hostinger 'umask 077; mkdir -p ~/dev/maomao/data-m3 && ln -sfn ~/dev/maomao/data/video ~/dev/maomao/data-m3/video
printf "MAOMAO_DATA_DIR=$HOME/dev/maomao/data-m3\nVIDEO=$HOME/dev/maomao/data/video/s1/e01/h264.mp4\nMAOMAO_PAYMENT=mock\nMAOMAO_PUBLIC_URL=http://mock.invalid\n" > ~/dev/maomao/.env.m3; chmod 600 ~/dev/maomao/.env.m3'
ssh hostinger 'tmux new -d -s maomao-m3-preview "cd ~/dev/maomao/m3 && scripts/dev-preview.sh m3 2>&1 | tee ~/dev/maomao/m3-preview.log"'
ssh -N -f -L 14527:/run/user/59915/maomao-m3.sock hostinger        # Mac：http://127.0.0.1:14527/
```

`MAOMAO_PAYMENT=mock` 让结账框里有支付宝与银行卡（Stripe）两种方式，付款框里多一个「模拟支付成功」按钮（支付宝），Stripe 路径会跳到本站的假付款页 `/api/dev/stripe/<订单号>`（进程内假支付宝 / 假 Stripe，走真实的签名、验签、入账路径）。真实通道的密钥（`ALIPAY_*`、`STRIPE_*`）只放 `.env.*` 或 `*_FILE` 指向的 600 权限密钥文件，见 [payments.md](payments.md)；**生产不要设 mock**。

### M4：AI 对话的环境变量

全部写进远端 `~/dev/maomao/.env.m4`（chmod 600）：`MAOMAO_AI_REAL`（默认不设 = 全部 mock）、各家 Key（`DASHSCOPE_API_KEY`、`DEEPSEEK_API_KEY`、`MOONSHOT_API_KEY`）、`MAOMAO_AI_MODEL`、`MAOMAO_TRUST_PROXY`（上线放在 cloudflared 后面必须设 `cloudflare`；开发预览走 Unix socket，不设）。

## M5：前端重做（猫猫教室 #609）的预览与验收

M5-a 在新克隆 `~/dev/maomao/m5`（Mac 里 `git remote add hostinger-m5 ssh://hostinger/~/dev/maomao/m5`，分支同名推送）开发，预览用独立的环境文件与数据目录（不污染 M0/M3/M4）：

```bash
ssh hostinger 'umask 077; D=$HOME/dev/maomao/data-m5
for e in 01 02 03 04; do mkdir -p $D/video/s1/e$e; cp $HOME/dev/maomao/data/video/s1/e04/hevc.mp4 $D/video/s1/e$e/hevc.mp4; done   # 四集都用彩条 HEVC
printf "MAOMAO_DATA_DIR=$D\nVIDEO=$D/video/s1/e01/hevc.mp4\nMAOMAO_PAYMENT=mock\nMAOMAO_PUBLIC_URL=http://mock.invalid\n" > $HOME/dev/maomao/.env.m5; chmod 600 $HOME/dev/maomao/.env.m5'
ssh hostinger 'tmux new -d -s maomao-m5-preview "cd ~/dev/maomao/m5 && scripts/dev-preview.sh m5 2>&1 | tee ~/dev/maomao/m5-preview.log"'
ssh -N -f -L 14551:/run/user/59915/maomao-m5.sock hostinger      # Mac：http://127.0.0.1:14551/
```

- 前端文件（`public/`）每次请求都重新读盘，改完 `git push hostinger-m5` 刷新页面即可；**新增前端文件要改 `deploy/site-files.json`，这时要重启预览**（清单在启动时读一次：`tmux kill-session -t maomao-m5-preview` 后重起）。
- 彩条是 HEVC（`gen-testbars.sh`），所以 **Mac 的 Chrome / Safari 里能真实播放**；Playwright 自带 Chromium 与 CI 的 Linux Chrome 解不了 HEVC，会看到提示卡（预期）。
- 对远端预览跑付费墙回归：`BASE=http://127.0.0.1:14551 node scripts/ci/e2e-paywall.mjs`（脚本不再起新服务；它会真的买一单 mock 订单，用的是预览库）。
- 浏览器、截图验收用新的 user-data-dir、`--no-proxy-server`；验收截图放 `~/Downloads/maomao-m5/`，不进仓库。

## 不要碰

- `/opt/ir320/sites/*`、现有 systemd 服务、cloudflared 配置、其他站点和其他用户的目录。
- 宿主防火墙、其他服务账户。不用 sudo。
- Cloudflare 与支付后台。
- 不把视频、数据库、`.env.*`、原始字幕、截图提交进仓库（`check-repo` 会拦视频与密钥特征，数据库文件靠 `.gitignore`）。

## 常见故障

| 现象 | 原因与处理 |
| --- | --- |
| `bash: node: command not found` | 非交互 ssh 没加载 PATH，命令前加 `source ~/dev/maomao/env.sh &&` |
| `fetch failed` / `ConnectTimeoutError … 127.0.0.1` / `curl: (28)` 连 `127.0.0.1` | 远端 TCP 回环被宿主防火墙丢弃；改用 Unix socket，见上文 |
| `Could not resolve host` | 远端不能出站；依赖由 Mac 传入 |
| `git push hostinger` 报 `Working directory has unstaged changes` | 远端工作区不干净；先到远端提交，或 `git stash push -u -m <标记>` |
| 预览起不来，日志里 `EADDRINUSE` | 同名会话已在运行：`tmux ls`，`tmux kill-session -t <会话>` 后重起（残留的 socket 文件 `server.mjs` 启动时会自动删） |
| `ssh -L … socket` 后浏览器打不开 | 远端预览没起（`tmux ls`），或本地端口被占，换一个本地端口 |
| `ExperimentalWarning: SQLite` | 预期内；脚本里已用 `--disable-warning=ExperimentalWarning` 压掉 |

## 上线时的网络需求（供 Shing 确认、宿主维护人配置）

M0 只在开发机上跑，不上线、不改任何宿主配置。正式上线时猫猫后端会作为一个**专用服务 UID**（建议 `maomao-web`，与 `shing`、其他站点的账户互不相同）运行，需要宿主维护人配置下面这些，格式参考 stopmo 的 egress 清单。主机名是占位，**待 Shing 确认**后再交给宿主维护人；调用位置按目前设计，M3、M4 实现时按代码再核对一遍。

**入站（谁来连我们）**

| 方式 | 说明 |
| --- | --- |
| 推荐：Unix socket，如 `/run/maomao/web.sock`，属主 `maomao-web`，组为隧道账户所在的共享组，权限 `0660` | cloudflared 的 ingress 写 `service: unix:/run/maomao/web.sock`，**不需要**任何回环 nft 放行，也不占端口。`server.mjs`（`MAOMAO_SOCKET`）与 `deploy/server.mjs`（同名变量）都已支持 |
| 备选：`127.0.0.1:<端口>` | 需要宿主新增 `ip daddr 127.0.0.1 tcp dport <端口> meta skuid <隧道 uid> accept`（隧道到服务）；若服务自己要连回环（本机探活）还需要对服务 uid 的放行 |
| 支付宝异步通知 `POST /pay/alipay/notify`、Stripe webhook `POST /pay/stripe/webhook`（M3） | 入站，走隧道，不需要出站规则 |

**出站（我们去连谁，全部 tcp 443，服务不做 DNS）**

| 外部服务（占位，待确认） | 调用位置（计划） | 进程 | 集合 / 规则 |
| --- | --- | --- | --- |
| 支付宝开放平台 `openapi.alipay.com` | `createPayment`（precreate）、`queryOrder`（回调兜底查单）、`refund`、`cancel` | web | `maomao_alipay` → web |
| Stripe `api.stripe.com` | `createPayment`（Checkout Session）、`queryOrder`、`refund`、`cancel` | web | `maomao_stripe` → web |
| 阿里云百炼 新加坡 `dashscope-intl.aliyuncs.com` | M4 AI 对话上游（若默认模型走百炼） | web | `maomao_dashscope` → web |
| DeepSeek `api.deepseek.com` | M4 AI 对话上游（deepseek-flash） | web | `maomao_deepseek` → web |

- DNS：和 stopmo 一样由宿主侧脚本把解析结果写进服务专用的 hosts 文件，服务不直接访问 `127.0.0.53`；不在名单里的域名解析不了，按 IP 直连也会被 policy drop 拦下。
- 用户自带 Router 的请求由**浏览器**直接发出，不经过服务器，不需要出站规则（见 `docs/state-charts/ai-credits.md`）。
- 数据目录需要 `maomao-web` 可写（SQLite 与 WAL 文件），视频目录只读即可；密钥放 `EnvironmentFile`，不进仓库。
- 现状：公网包 `deploy/` 还没有装配 API 层（API 在 `server/`，目前由本机 `server.mjs` 在配了 `MAOMAO_DATA_DIR` 时挂载）。把它接进公网包、改 `deploy/build.py` 和 systemd 单元属于上线动作（L2），不在 M0 范围。
