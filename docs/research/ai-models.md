# 国产模型通道调研（2026-12-09）

M4-a 的调研部分。方法与边界：**所有价格读自官方页面或公开接口，查询日期 2026-12-09**；没有可用的 API Key（见 §5），所以**没有做任何模型调用，日语讲解质量没有实测**；没有注册账号、没有付费。凡是推断都标「推断」。技术方案见 [../ai-chat-design.md](../ai-chat-design.md)，决策见 [../decisions.md](../decisions.md)。

## 0. 结论（暂定）

| 角色 | 推荐 | 一句话理由 |
| --- | --- | --- |
| **默认** | **通义千问 qwen3.8-flash，百炼新加坡（国际）接入点** | 标价最低（北京价 ¥0.8 / ¥2.7 每百万，约为 DeepSeek V4.1 Flash 高峰价 ¥2 / ¥8 的 2/5 与 1/3；新加坡 International 为 $0.15 / $0.47，见 §1.2、§2）；唯一有**官方海外接入点、独立海外账号体系、99.9% SLA 文档**的一家，直接回答「服务器在海外怎么合规调用」；自动（隐式）缓存零配置。弱点：命中价没公布具体数字，日语讲解质量未测。 |
| **备选 1** | DeepSeek V4.1 Flash（`deepseek-flash`），官方 API | 缓存机制与命中价最清楚（命中 ¥0.04/M，是输入价的 2%）；协议最简单；是 M3 点数换算的基准模型。弱点：海外账号的实名/手机号要求我没能从官方文档确认（第三方文章互相矛盾）。 |
| **高质量档** | Kimi K3.1 Pro（`kimi-k3.1-pro`），官方 API | 综合能力最强的一档，但单次问答成本约为 flash 类的 9–20 倍（输出 ¥68/M）；国内版充值要个人实名认证；适合作为用点数更多的「精讲」选项，不做默认。 |
| **应急通道** | OpenRouter | 一个 Key 能调三家全部模型、卡支付、浏览器直连 CORS 开放；但多出 5.5% 充值手续费，价格因上游不同差别极大，缓存命中取决于路由。只作故障备份或用户自带 Router 的推荐目标，不作站内主通道。 |
| 不推荐站内主通道 | 硅基流动 | 价格与官方持平或更高（DeepSeek V4.1 Flash 同价，千问系列多为较小型号），多一层中转无价格优势；账号体系面向国内（注册与实名要求我没有确认）。 |

**这个推荐的前提与风险**：

1. 两个模型的日语讲解质量**没有对比数据**。适配层只依赖 OpenAI 兼容协议，所以默认模型是**一行配置**，不是架构决定；M4 实现后用 §5 的方案花几块钱实测，结果不同就改配置，不改代码。
2. 「服务器在海外」的合规结论没有法律依据（§4.3），只有技术可行性与各平台的公开说明。
3. 从 Hostinger 服务器到各 API 的网络延迟与连通性没有测（§7 有命令）。

---

## 1. 官方 API：价格、缓存、限制

人民币，每百万 token。「输入」指缓存未命中。

### 1.1 DeepSeek 官方

出处：[模型 & 价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing)，2026-12-09 读取。Base URL `https://api.deepseek.com`（OpenAI 格式）、`https://api.deepseek.com/anthropic`（Anthropic 格式）。

| 模型 | 输入 | 命中 | 输出 | 上下文 | 并发上限 |
| --- | --- | --- | --- | --- | --- |
| `deepseek-flash`（DeepSeek-V4.1-Flash-1017） | 高峰 2 / 空闲 1 | 高峰 0.04 / 空闲 0.02 | 高峰 8 / 空闲 4 | 1M | 2,500 |
| `deepseek-v4-pro`（DeepSeek-V4-Pro-0813） | 高峰 9 / 空闲 4.5 | 高峰 0.30 / 空闲 0.15 | 高峰 27 / 空闲 13.5 | 1M | 500 |

- 高峰：北京时间周一至周五（不含法定节假日）9:00–12:00、14:00–18:00；其余时间价格减半。
- 思考模式默认开启，可切换；旧模型名 `deepseek-v4-flash` 仍可调用但按 Flash 价格计费。
- 费用从充值余额或赠送余额扣，先扣赠送。
- 缓存：自动，见 [ai-chat-design §5.2](../ai-chat-design.md)；文档：[上下文硬盘缓存](https://api-docs.deepseek.com/zh-cn/guides/kv_cache)。

### 1.2 通义千问（阿里云百炼）

出处：中国站 [模型调用价格](https://help.aliyun.com/zh/model-studio/model-pricing)（人民币，北京地域）与国际站 [Model pricing](https://www.alibabacloud.com/help/en/model-studio/model-pricing)（美元，新加坡地域），2026-12-09 读取。**阶梯计费按单次请求的输入 token 总量**，下表只列 ≤256K 的一档（我们的请求远低于此）。

| 模型 | 北京（元） 输入 / 输出 | 新加坡（美元） 输入 / 输出 | 备注 |
| --- | --- | --- | --- |
| `qwen3.8-flash` | 0.8 / 2.7 | International $0.15 / $0.47；Global $0.113 / $0.382 | 1M 上下文；北京页同价 $0.113/$0.382 |
| `qwen3.7-flash` | 0.2 / 0.8（≤32K），0.6 / 2.4（≤256K） | — | 上一代，价格随输入长度分档 |
| `qwen3.7-plus` | 2 / 8（页面写「原价 2 元（限时 8 折）」） | International $0.4 / $1.6（标限时 20% 折扣）；Global $0.276 / $1.101 | 实际折扣以账单为准，**这里按原价计** |
| `qwen3.8-max` / `qwen4-max` | 价格更高，未列入 | — | 非本场景所需 |

- 缓存：**隐式**（自动，命中通常为输入价的 20%）与**显式**（`cache_control`，创建 125%、命中 10%），最小 1,024 token，互斥；**qwen3.8-flash 的比例不是通用值，页面没给数字**（「创建缓存的价格不是 125%、命中也不是 10%，且不同地域比例不同」）。文档：[上下文缓存](https://help.aliyun.com/zh/model-studio/context-cache)。
- 新加坡接入点：`https://dashscope-intl.aliyuncs.com/compatible-mode/v1`（OpenAI 兼容），也有按工作空间的专用域名 `{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com`；DashScope 域名 SLA 99.9%、请求超时 600 秒；**新加坡与北京的 API Key、域名、模型列表互不通用**。部署范围分「International（不含中国大陆节点）」与「Global（含大陆节点）」。出处：[新加坡区域](https://www.alibabacloud.com/help/en/model-studio/singapore-regional-access-information)、[区域与部署范围](https://www.alibabacloud.com/help/en/model-studio/regions/)。
- 免费额度：仅限对应地域，新开通后 90 天内约 100 万 token（页面表中），**是否面向我们的账号，要实际开通后看**。
- 与 pricing.md §4.1 的差异：那里写的 `qwen3.7-plus ¥2/¥8（8 折）` 是一个较贵的型号，2026-12-09 页面上已有价格低得多的 `qwen3.8-flash`；点数配置要换。

### 1.3 Kimi（月之暗面）

出处：[价格页](https://platform.kimi.com/pricing/chat)（渲染后的表格，页面文档版 `docs/pricing/chat` 的表格由脚本生成，不在 Markdown 里）、[上下文缓存最佳实践](https://platform.kimi.com/docs/guide/context-caching.md)，2026-12-09 读取。

| 模型 | 输入 | 缓存写入 | 命中 | 输出 | 上下文 |
| --- | --- | --- | --- | --- | --- |
| `kimi-k3.1-pro` | 13 | 13（5m）/ 26（1h） | 1.3 | 68 | 1M |
| `kimi-k3.1-pro-highspeed` | 26 | 26 | 1.3 | 136 | 1M，约 2–3 倍输出速度 |
| `kimi-k3` | 20 | 20 | 2.0 | 100 | 1M |

- 批量推理（Batch）为标准价的 60%，异步，不适合实时对话。
- K2 系列新用户已不开放，12 月底计划下线，不考虑。
- 国内充值：**先个人实名认证**，微信/支付宝扫码，最低 ¥10；新用户实名后赠 ¥15 代金券（可用于 K3.1 Pro，不可用于高速版）；速率限制按累计充值分档。出处：[账号与财务](https://platform.kimi.com/docs/guide/account-and-payments.md)、[充值与限速](https://platform.kimi.com/docs/pricing/limits.md)。
- 国际域名 `https://api.moonshot.ai/v1` 存在（预检请求有响应，见 CORS 表），但**国际站的注册、支付与实名要求没有查到官方说明**，不作结论。

---

## 2. 一次问答的成本对比

假设与 [ai-chat-design §5.3](../ai-chat-design.md) 相同：输入 6,600（命中 6,300 / 未命中 300）、输出 600、关闭思考；官方高峰价；点数 = 成本 ÷ ¥0.007。命中价：DeepSeek、Kimi 用官方价；千问 flash 的命中价按 OpenRouter 转载的阿里价格反推约 12%（**推断**）；千问 plus 用文档写的隐式 20%。

| 模型 | 无缓存 ¥ | 有缓存 ¥ | 点数（有缓存） |
| --- | --- | --- | --- |
| qwen3.8-flash（北京价） | 0.0069 | 约 0.0025（推断） | 约 0.35 |
| deepseek-flash（高峰） | 0.0180 | 0.0057 | 0.81 |
| deepseek-flash（空闲） | 0.0090 | 0.0028 | 0.40 |
| qwen3.7-plus | 0.0180 | 0.0079 | 1.13 |
| deepseek-v4-pro（高峰） | 0.0756 | 0.0208 | 2.97 |
| kimi-k3.1-pro（不含写入费） | 0.1266 | 0.0529 | 7.56 |

新加坡 International 价格比北京高约 33%（$0.15 对 $0.113），换算成人民币需要汇率，本文**不假设汇率**；点数配置建议用可配置的汇率与上浮系数。

---

## 3. 中转与聚合

### 3.1 OpenRouter

- 出处：[模型列表接口](https://openrouter.ai/api/v1/models)、各模型 `/endpoints` 接口（公开，无需 Key，2026-12-09 读取）；[FAQ](https://openrouter.ai/docs/faq)。
- **费用**：不加价转发上游价格；买额度时信用卡收 5.5%（最低 $0.80），加密货币 5%；手续费加在购买额度上，不从额度里扣。
- **价格差异极大**：同一个模型 id 下有多个上游，价格与量化不同。例：`deepseek/deepseek-v4.1-flash` 有约 30 个上游，输入 $0.05–$0.58、输出 $0.18–$2.4 每百万，量化从 mxfp4/fp4/fp8 到未知；**官方 DeepSeek 不在列表中**。`moonshotai/kimi-k3.1-pro` 有「Moonshot AI」上游（输入 $2.0 / 输出 $10.0 / 命中 $0.20）和十几家第三方（$0.25–$4.6）。`qwen/qwen3.8-flash` 只有阿里一个上游（$0.113 / $0.382 / 命中 $0.014，写入 $0.177）。
- 含义：用 OpenRouter 要**固定上游**（`provider` 偏好或 `only`），否则质量与缓存命中都不稳定；千问与 Kimi 可以回到原厂上游，价格与官方一致。
- 稳定性：接口给出各上游「最近 30 分钟可用率」，这一刻多数为 100%，只是**快照**，不是历史 SLA。
- 访问：国内外都用卡支付，不需要中国实名；CORS 预检开放 `allow-origin: *`，允许 `HTTP-Referer`、`X-Title` 头（见 ai-chat-design §4.2）。
- 结论：**应急备份**。主通道直接用原厂，省 5.5%，也不会因为路由漂移改变缓存行为。

### 3.2 硅基流动（SiliconFlow）

- 出处：[价格页](https://www.siliconflow.cn/pricing)（2026-12-09 读取）、[计费规则](https://docs.siliconflow.com/cn/faqs/billing-rules)。
- 价格（元 / 百万）：

| 模型 | 输入 | 输出 | 缓存命中 | 备注 |
| --- | --- | --- | --- | --- |
| DeepSeek-V4.1-Flash | 2（0–2 点、8–24 点）/ 1（2–8 点） | 8 / 4 | 0.04 / 0.02 | 分时段，与官方同价，但**低价窗口是北京时间 2–8 点**，官方是周末与非高峰 |
| DeepSeek-V4-Pro | 12 | 24 | 1.00 | 比官方 v4-pro 高峰价贵 |
| Qwen3.8-27B | 3 | 12 | — | 开源型号，非 flash 同级 |
| Kimi-K2.7-Code / K2.6 Pro | 6.5 | 27 | 1.3 / 1.1 | 旧代，页面上**没有 K3.1 Pro** |
| GLM-5.3-Flash | 0.8 | 2.8 | 0.23 | 参考 |

- 优点：国内支付与合规体系成熟、一个 Key 多家模型；缺点：没有价格优势，页面上看不到千问 3.8 flash 与 Kimi K3.1 Pro，**账号实名要求没有查到**。海外服务器是否会被限制，没有信息。
- 结论：不选。

### 3.3 其他

TokenPlus（硅基流动旗下，页面横幅称「主流模型 4.2 折起」）、各种国内中转站：**没有调研**，原因是价格口径与合规都没有官方可核对的出处；折扣型中转的稳定性与数据去向无法评估。

---

## 4. 稳定性与合规

### 4.1 稳定性（能查到的）

| 通道 | 已有信息 | 缺口 |
| --- | --- | --- |
| DeepSeek 官方 | 价格页写并发 flash 2,500、pro 500；文档站导航里有「API 服务状态」入口（未读历史） | 没有查历史故障次数与高峰时段表现；高峰价提示高峰时段负载大 |
| 百炼新加坡 | 文档写 DashScope 域名与专用域名 SLA 99.9%，专用域名是推荐的生产方式（更高并发、网络隔离）；有 RPM/TPM 限额，按主账号汇总 | 实际延迟与可用率没测 |
| Kimi | 速率限制按累计充值分档；负载过高时「可能采取临时限流」；风控触发后限速**无法解除** | 新账号的 RPM/TPM 具体数字在脚本渲染的表里，没读到 |
| OpenRouter | 多上游可自动回退 | 上游漂移（见 §3.1） |

**设计对应**：适配层配置里放「主通道 + 备用通道」，主通道 429/5xx/超时一次后，在**首个 token 之前**切备用（不改计费方式，按实际使用的模型价格结算）；首个 token 之后不切换（避免重复内容和重复扣费）。

### 4.2 技术上海外服务器能不能调

- 三家官方 API 的聊天端点都是公网 HTTPS，国内外同域名；本机预检均正常响应（ai-chat-design §4.2）。**从 Hostinger 出发的连通性和延迟没有测**（§7）。
- 百炼明确有面向海外的区域（新加坡、美国弗吉尼亚、德国法兰克福、香港），与北京区**密钥与域名分离**：海外服务器用海外区域最直接。
- Kimi、DeepSeek 都没有在官方文档里按「海外服务器」专门说明；Kimi 的实名认证条款是针对国内充值（微信/支付宝）。

### 4.3 实名与备案：已知与未知

| 问题 | 已核实 | 未核实/需要人判断 |
| --- | --- | --- |
| 调用模型 API 需要备案吗 | ICP 备案针对**在大陆境内提供网站服务**；我们的站点在海外服务器，调用外部 API 不属于备案对象。 | 这是我的常识性理解，**没有官方出处，不作结论**。 |
| 平台要求实名吗 | Kimi 国内版：充值前要**个人实名认证**（[账号与财务](https://platform.kimi.com/docs/guide/account-and-payments.md)）。百炼国际站是独立的海外账号体系，文档里的「Account verification」指向阿里云账号验证，具体要求没读到。DeepSeek：官方文档没有写；网上第三方文章说法互相矛盾（有的说要国内手机号、有的说国际用户无限制），**不采信**。 | 开通任何账号前，Shing 要自己确认由谁实名、用什么主体。 |
| 面向中国大陆用户的 AI 对话服务本身是否需要备案或评估 | 没有查。 | **《生成式人工智能服务管理暂行办法》等规定是否适用于「接入已备案模型的下游应用、服务器在境外、用户在境内」，我没有法律依据，不作结论。** 现实的缓解思路：只用已备案的境内厂商官方 API（DeepSeek/千问/Kimi 都是）、不自训模型、对问题加内容安全提示与举报入口——这些是产品思路，不是合规保证。需要 Shing 或法务确认。 |
| 数据出境 | 我们不收邮箱手机（M3 D1），发给模型的是字幕、知识卡与用户问题，不含个人身份信息。 | 用户问题可能含个人信息，隐私说明里要写清「问题会发给第三方模型服务商」。 |
| 内容安全 | DeepSeek 官方有「模型内容安全」文档页入口；百炼与 Kimi 都有自己的过滤。 | 对话内容被厂商过滤时返回什么错误，要在适配层映射成可读提示，并**全额退回点数**。 |

---

## 5. 日语讲解质量：测试方案（未执行）

**没有执行的原因**：任务要求每个模型调用前先确认有没有可用的 Key；我检查了这台机器的环境变量（`DEEPSEEK_*`、`DASHSCOPE_*`、`MOONSHOT_*`/`KIMI_*`、`OPENROUTER_*`、`SILICONFLOW_*`、`QWEN_*`），**一个都没有**；按要求没有注册账号、没有付费，也没有去翻其他配置文件找别人的 Key。所以本节只给出可以直接执行的方案，质量排名**空缺**。

### 5.1 样本

第 1 集前 3 张卡（`data/cards.json`，`S01E01-5`、`-6`、`-7`，对应字幕第 5、6、7 句）：

| 卡 | 台词 | 知识点 |
| --- | --- | --- |
| S01E01-5 | 緑青館に薬を届けてくれないか | 「届けてくれないか」否定疑问式请求的语气 |
| S01E01-6 | うん 分かった おやじ | 「分かった」た形表示已接受 |
| S01E01-7 | 最近 女狩りが多い から 気をつけて行くんだよ | 「行くんだよ」のだ＋よ的叮嘱语气 |

### 5.2 提问与输入

- 每张卡用**同一个问题**：「请讲解划线部分「{phrase}」：形态、说话人的语气和关系、与相近说法的区别，各举一个例句。」
- 输入按 [ai-chat-design §5.1](../ai-chat-design.md) 的顺序构造：系统提示（§1.5 改写版）+ 到当前块末尾的字幕与知识卡 + 当前句与前后各 3 句。**把本卡自己的现成讲解从输入中去掉**，否则模型会抄答案。
- 每个模型、每张卡各调用 3 次（看波动），`temperature` 取默认；关闭思考模式（站内默认）；再对 flash 类各加一轮开思考的对照。

### 5.3 评分

由 Shing（或能读日语的人）**盲评**，模型名隐藏，顺序随机；每项 0–2 分：形态说明正确、语气与说话人关系正确、相近说法区别准确、例句自然、简洁（比知识卡长太多算扣分）、没有编造剧情。同时把知识卡现成讲解作为「参考答案」，只对照，不让评分者先看。可附一个独立大模型当评委，**仅作辅助，不替代人评**。

### 5.4 成本与前置条件

约 5 个模型 × 3 卡 × 3 次 ≈ 45 次调用，按 §2 的数字总计约 ¥1–2（Kimi 约 ¥0.05–0.13/次，占大头）。**前置条件**：Shing 提供限额的测试 Key（或批准注册账号）；用完作废。结果回填到本文 §0 与 decisions。

---

## 6. 推荐的默认模型与备选（含理由与触发条件）

| 角色 | 模型与通道 | 触发改用的条件 |
| --- | --- | --- |
| 默认 | qwen3.8-flash，百炼新加坡 | 日语讲解质量在 §5 的盲评中明显低于 DeepSeek（例如平均少于 1 分）；或新加坡接口从 Hostinger 的延迟/可用率不达标 |
| 备选 1 | deepseek-flash，DeepSeek 官方 | 同上反向；或 DeepSeek 账号的实名问题确认可行且缓存命中率明显更高 |
| 高质量档 | kimi-k3.1-pro，Kimi 官方 | 仅在用户选择「精讲」时使用，按 ai-chat-design §3.1 的公式多扣点（约 8 点一次对话） |
| 应急 | OpenRouter，固定上游为原厂 | 主通道连续失败 |

**为什么默认不是 DeepSeek**：M3 的点数换算用 deepseek-flash 作基准，延续它最省事，我的数字也是以它为基准算的。但我的推荐是千问，原因是 (1) 同口径成本约为 DeepSeek 高峰价的 0.4–0.5 倍（缓存后，命中价是推断）；(2) 官方海外接入点与 SLA 有出处；(3) 实名问题上，海外区域是独立体系。反过来，如果 Shing 更看重已确认的缓存机制和更低的输出价，也可以选 DeepSeek；改配置即可，点数公式不变（ai-chat-design §3.1）。

---

## 7. 待验证清单（执行人：M0/M4 或 Shing）

1. **连通性**（只读，不需要 Key）：在 Hostinger 上对各端点发 `HEAD`/`GET`，期望 401/404 之类的「到了对方」而不是超时：
   ```
   for u in https://api.deepseek.com/models https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models https://api.moonshot.cn/v1/models https://api.moonshot.ai/v1/models https://openrouter.ai/api/v1/models; do
     curl -sS -o /dev/null -m 15 -w "%{http_code} connect=%{time_connect}s ttfb=%{time_starttransfer}s $u\n" "$u"
   done
   ```
2. 开通百炼新加坡账号所需主体、支付方式与实名要求（由 Shing 决定谁来开）。
3. DeepSeek 国际注册与实名要求（官方文档没写，要实际看注册流程；不注册就只能标未知）。
4. 千问 qwen3.8-flash 的缓存命中价与写入价：百炼控制台或首次计费账单。
5. DeepSeek 与 Kimi 的最小可缓存长度：用 3 个不同长度的固定前缀各发两次，看 `usage` 里的命中数。
6. §5 的日语质量盲评。
7. 合规：面向大陆用户的 AI 对话服务（含接入境内已备案模型）是否需要额外手续——需要懂法的人回答。

## 8. 出处汇总（均 2026-12-09 读取）

- DeepSeek：[模型 & 价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing)、[上下文硬盘缓存](https://api-docs.deepseek.com/zh-cn/guides/kv_cache)、[Token 用量计算](https://api-docs.deepseek.com/zh-cn/quick_start/token_usage)
- 百炼：[模型调用价格（中国站）](https://help.aliyun.com/zh/model-studio/model-pricing)、[Model pricing（国际站）](https://www.alibabacloud.com/help/en/model-studio/model-pricing)、[上下文缓存](https://help.aliyun.com/zh/model-studio/context-cache)、[新加坡区域](https://www.alibabacloud.com/help/en/model-studio/singapore-regional-access-information)、[区域与部署范围](https://www.alibabacloud.com/help/en/model-studio/regions/)
- Kimi：[价格页](https://platform.kimi.com/pricing/chat)、[价格说明](https://platform.kimi.com/docs/pricing/chat.md)、[上下文缓存最佳实践](https://platform.kimi.com/docs/guide/context-caching.md)、[账号与财务](https://platform.kimi.com/docs/guide/account-and-payments.md)、[充值与限速](https://platform.kimi.com/docs/pricing/limits.md)
- OpenRouter：[模型接口](https://openrouter.ai/api/v1/models)、[FAQ](https://openrouter.ai/docs/faq)
- 硅基流动：[价格页](https://www.siliconflow.cn/pricing)、[计费规则](https://docs.siliconflow.com/cn/faqs/billing-rules)
- CORS 预检：本机 `curl -X OPTIONS`，无 Key，2026-12-09。
