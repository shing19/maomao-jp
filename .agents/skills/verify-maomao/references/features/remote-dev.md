# 远端开发环境

后端在 Hostinger 上开发、测试、预览；Mac 的 worktree 只和 GitHub 交换代码。完整做法、命令和故障表见 `docs/remote-dev.md`，这里只列验收要点。

## Sub-features

- 远端用户态 Node 22.12.0（`~/.local/node`，`source ~/dev/maomao/env.sh`），不用 sudo、不动系统包
- 每个里程碑一个克隆 `~/dev/maomao/<m0|m3|…>`；git 通道是 ssh：Mac 里 `git remote add hostinger ssh://hostinger/~/dev/maomao/m0`，推过去用 `updateInstead`，提交后 Mac `git fetch hostinger` 取回再 `git push origin`
- 远端没有 GitHub 令牌或私钥；密钥只放 `~/dev/maomao/.env.*`（chmod 600）
- 长任务在 tmux（会话名 `maomao-` 开头）；开发预览监听 Unix socket `/run/user/<uid>/maomao-<里程碑>.sock`
- 数据目录 `~/dev/maomao/data/`：数据库与 `video/s<季>/e<集>/`，不在仓库

## 入口（用户视角）

Mac 上 `ssh -N -L 14517:/run/user/59915/maomao-m0.sock hostinger`，浏览器打开 `http://127.0.0.1:14517/`。

## 驱动与验证

- `ssh hostinger 'tmux ls'` 看到 `maomao-m0-preview`；`curl --noproxy '*' http://127.0.0.1:14517/api/health` 返回 `ok:true`
- 无头浏览器（新 user-data-dir、`--no-proxy-server`）：首页点播放 `currentTime` 前进；第 2 集 403
- 远端 `npm test` 全绿；`smoke`/`replay`/`e2e` 在远端是「待验」，以 GitHub Actions `ci-gate` 为准

## Gotchas

- M4 预览：`~/dev/maomao/.env.m4`（独立数据目录 `data-m4`），socket `/run/user/59915/maomao-m4.sock`，tmux `maomao-m4-preview`；自带 Router 的演示用 `scripts/mock-router.mjs`（socket `maomao-m4-router.sock`，tmux `maomao-m4-router`），Mac 上两个 `-L` 一起转。
- 远端不能出站，也不能连 `127.0.0.1` 的 TCP（宿主防火墙按服务 UID 放行，是有意的）；Node 和代码都由 Mac 传入，服务和新测试都用 Unix socket。不要用 sudo、不要改防火墙。（2026-12-09，见 decisions D10）
- 非交互 ssh 不加载 PATH：先 `source ~/dev/maomao/env.sh`，否则 `node: command not found`。
- 一次 `ssh … <<EOF` 只放一个 heredoc，结束标记要唯一；多写的内容会在 Mac 本机执行。
- 不要 `pkill -f`：会匹配并杀掉自己的 ssh 命令。
- 无头浏览器经 Mac 系统代理访问 `127.0.0.1` 会失败，加 `--no-proxy-server`。
