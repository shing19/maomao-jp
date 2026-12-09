# 自定义 Router

用户在设置里填 Base URL、Model、API Key，提问由**浏览器直接**请求用户填的地址（OpenAI 兼容 `/chat/completions`），不经猫猫后端、不扣点、失败不回退到站内点数。方案 `docs/ai-chat-design.md` §4。

## Sub-features

- 入口：设置弹窗「AI 对话 → 回答来源」分段控件（切到「自己的 Router」而没配置时直接打开配置弹窗）和「配置 Router」`#set-router`；AI 面板顶栏 ⚙ 打开设置；余额不足提示里的「改用自己的 Router」
- 配置弹窗（`#modal`，标题 `#rt-title`）：Base URL `#rt-base`、Model `#rt-model`、API Key `#rt-key`（`type=password`）、「仅本次会话」开关 `#rt-session`（`role=switch`）、测试连接 `#rt-test`、保存并使用 `#rt-save`、清除 Key `#rt-clear`、取消 `#rt-cancel`、结果 `#rt-msg`；上方写清存储方式（只存本浏览器、不经猫猫服务器、清缓存或换设备要重填、iPhone Safari 约 7 天清除、公用电脑勾选仅本次会话）
- 存储：键 `jpl.router`，默认 `localStorage`，勾选「仅本次会话」改存 `sessionStorage`；不写 Cookie；界面只显示后 4 位；日志、错误信息不含 Key 和对方响应正文
- 保存前校验：必须 `https://`（`localhost`、`127.0.0.1` 的 `http` 例外，**不含 `[::1]`**，与 CSP 一致）、不带用户名密码与 `?#`、不能是猫猫自己的域名
- 请求：`credentials: 'omit'`、`referrerPolicy: 'no-referrer'`，只发给 `<Base URL>/chat/completions`，`stream_options.include_usage=true`；上下文与站内路径逐字节相同（共用 `public/ai-context.js`）
- 状态栏 `#ai-mode`：「使用自己的 Router · 不扣点（host · model）」；消息尾「自己的 Router · 不扣点」
- 错误翻译：网络/跨域/证书 → 「连不上这个地址，或被浏览器拦截…（CORS）」；401/403/404/429/5xx 各有一句人话，没有对方响应正文
- CSP（L2，PR 单列）：播放页 `connect-src 'self' https: http://localhost:* http://127.0.0.1:*`，**其余页面与 `/api/*` 是 `connect-src 'self'`**；`script-src` 仍只有 `'self'`。本机服务和公网包共用 `deploy/runtime.mjs` 的 `cspFor()`；`check-repo` 禁止 `public/` 出现 `innerHTML`、`eval` 等危险汇点
- 开发工具 `scripts/mock-router.mjs`：假的 Router（CORS、可设 `MOCK_ROUTER_KEY` 校验、`/__seen` 回报收到过的 Key 后 4 位），后面是同一个 mock 模型

## 入口（用户视角）

设置（顶栏 ⚙ 或 AI 面板 ⚙）→「AI 对话」→「配置 Router」。

## 驱动与验证

- 远端预览：`MOCK_ROUTER_SOCKET=/run/user/59915/maomao-m4-router.sock node scripts/mock-router.mjs`（tmux），Mac 上 `ssh -L 14541:<socket> hostinger`，Base URL 填 `http://127.0.0.1:14541/v1`
- 无头 Chrome：填表 → 测试连接「连接成功」→ 保存 → 发送；断言：状态栏、回答含当前句、`/api/ai/state` 余额与 `/api/credits` 条数不变、**没有任何 `/api/ai/chat` 请求**、发往本站的请求里没有 Key 也没有 `Authorization` 头、Router 侧 `/__seen` 有 Key 后 4 位与页面 origin、`localStorage.jpl.router` 有 Key 而 Cookie 没有
- 故意填错 Key：提示 401，余额不变，仍没有 `/api/ai/chat` 请求（这一条会让浏览器记一条 401 的 console 资源错误，属预期）
- CSP 反例：页面里 `fetch('http://192.0.2.1/x')` 触发 `securitypolicyviolation`，`violatedDirective === 'connect-src'`
- 自动：`ai-chat.test.mjs`（存储、校验、直连、错误信息无 Key、CSP 字典）；`node scripts/ci/e2e-ai.mjs` 的 `aiPanel`（本机与公网包各一遍，CI 里 Router 是同机的 mock-router）与 `aiCredits`

## Gotchas

- 换了服务商（Base URL 的协议+主机+端口变了）而密码框留空，不会沿用旧 Key：测试连接与保存都提示「请填写 API Key」，也不会向新地址发任何请求（e2e 覆盖）。同源不同路径才可以留空沿用。
- `R.test()` 要求 200 且返回 JSON 含 `choices` 数组；返回网页（登录门户、写错的地址）不算连接成功。
- 给 `public/` 加富文本渲染（例如把 AI 回复渲染成 Markdown）之前先看 `check-repo` 的危险汇点规则：Key 在 `localStorage`、`connect-src` 又放行 https，一处 XSS 就等于静默外发 Key。
- Router 路径里不能出现 `/api/`、余额或 `loadState`：测试按 `public/ai.js` 里 `sendRouter` 函数体做静态检查（缩进、函数顺序是检查的锚点），注释写在函数外面，否则注释里的 `/api/` 会让检查误报。
- 站点脚本能读到 Key（同一 XSS 面）。靠 CSP 的 `script-src 'self'` 与不加载第三方脚本约束；不要给页面加内联脚本或外部脚本。
- 对方不放行跨域（例如 Ollama 默认）时浏览器只给 `Failed to fetch`，我们只能翻译成「可能是跨域」；本地 Router 要设 `OLLAMA_ORIGINS`。
- 非回环的局域网 `http://192.168.x.x` 会被保存校验和 CSP 同时拒绝；本机 `http://localhost` 在 HTTPS 页面里靠 Chrome 的回环例外，**Safari 与 Firefox 没有实测**。
- Anthropic 原生 `/v1/messages` 预检不放行跨域，且不是 OpenAI 协议，不支持（见设计文档 §4.2）。
- 清除 Key 同时清 `localStorage` 与 `sessionStorage`；若当前来源是 Router，会自动切回站内点数。
