# 猫猫教室 · 视觉（M2，#609）

**视觉已定稿：B 药草手帖（扁平按钮版）。** 正式规范见 [`docs/visual-spec.md`](../docs/visual-spec.md)；决定记录见 [`docs/decisions.md`](../docs/decisions.md)（2026-12-09 两条）。
A 朱墙、C 本草誌、D 推荐方案的原型、说明、截图已删除（需要时从 git 历史找回：PR #9、#11、#22 的早期提交）。

| 位置 | 内容 |
| --- | --- |
| [`directions/yakusou.md`](directions/yakusou.md) | B 的原始方向说明（PR #9）：北极星、情绪关键词、风险 |
| [`critique.md`](critique.md) | 三方评审（A / B / C，PR #11）：选择依据与逐项问题，保留作历史证据 |
| [`prototypes/yakusou/index.html`](prototypes/yakusou/index.html) | B 的原始原型（PR #9，带阴影的按钮）；截图在 `prototypes/shots/` |
| [`previews/b/index.html`](previews/b/index.html) | B 定稿的组件展示页（扁平按钮），公网 `/b/` |
| [`previews/design/`](previews/design/) | 完整功能原型（公网 `/design/`）：真实第 1 集字幕与知识卡，桌面与手机，见 [`docs/product-design/`](../docs/product-design/features.md) |
| [`previews/audit.mjs`](previews/audit.mjs)、[`previews/audit-design.mjs`](previews/audit-design.mjs) | 公网验收脚本（全新 user-data-dir 的无头 Chrome，1440 与 390） |

公网预览部署与撤除见 [`docs/deploy-preview.md`](../docs/deploy-preview.md)。

## 版权与素材边界

动画截图只用来提炼色板、质感、字体气质和构图规则，**只存在本机仓库外目录，不进仓库、不上正式站**。仓库里只有文字结论；原型里的画面全是 CSS 占位或 ffmpeg 生成的彩条，页面上写明「占位画面」。字体用系统字体栈回退；定稿后再选开源网页字体（候选：Noto Serif SC、霞鹜文楷 LXGW WenKai，均 OFL）。

## 风格提炼（来自第 1–3 集抽帧，保留作为 visual-spec 的依据）

每集在 5%…90% 处取 10 帧，共 30 帧，拼成接触印样后读图（本机私有目录，不入库）。可观察的结论：

- **色彩**：宫廷戏是朱红漆柱（约 `#6C2632`）配金黄琉璃瓦（`#B58647`）；药铺与日常戏是绿青墙和草药绿（约 `#8D9976`，衣装的青绿）；夜景蓝黑（`#221F36`）；肤色/纸色偏暖（`#F4DECB`、`#F5DDC3`）。**B 取药铺那一半。**
- **纹样**：窗棂 / 冰裂 / 回纹格栅反复出现，都是细线几何。B 只留纸张纤维与药签，不用回纹。
- **质感**：背景是写实绘景，人物是平涂赛璐珞加细描线。没有金属拉丝或玻璃质感。
- **字体气质**：片内字幕是黑体；标题/卡面的气质是宋体/明朝系的细腻衬线。
- **构图**：大量框中框；竖向的红柱把画面分段。

## 验收约定

- 下拉图标与文字上下居中（Shing 的硬性要求）：`.sel` 用 `inline-flex; align-items:center`，图标固定 16×16、`display:block`、`flex-shrink:0`。验收脚本量几何，差值必须为 0。
- 触控目标 ≥ 36px（小按钮）/ 44px（主按钮、输入）；`prefers-reduced-motion` 下关掉动效；两个视口都没有横向滚动。
- 按钮：无阴影、无粗边框；聚焦只用 outline（详见 visual-spec §7–§8）。
