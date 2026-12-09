# 猫猫陪你学日语

![猫猫陪你学日语](./docs/cover-16x9.jpg)

> 在喜欢的作品场景里学日语（JLPT N4 – N1）  
> 线上体验：[https://maomao.shing19.cc/](https://maomao.shing19.cc/) · 产品说明计划书：[docs/product-plan.md](./docs/product-plan.md)

## 项目简介

过去学日语往往对着课本和单词表死记硬背，但日语有十几种动词活用形态、终助词和省略主语，脱离真实语境很难真正掌握。**猫猫陪你学日语**把学习入口换成你喜欢的动画与内容场景：

- **双语假名字幕**：支持可开关的日文假名注音（Ruby）、上一句 / 下一句 / 重听本句与倍速精听。
- **时间轴知识卡**：按真实台词语境拆解词义、动词活用与表达，点击卡片直接跳回原声。
- **未来规划（AI 场景对话）**：随时暂停提问「这里为什么用这种用法/动词形态」，AI 结合当前台词上下文实时解答并沉淀为个人复习卡。

## 本地运行

本仓库不包含视频源文件，本地运行时请通过环境变量 `VIDEO` 指定本地视频路径（默认读取 `./video/01.mp4`）：

```bash
VIDEO=/path/to/episode01.mp4 node server.mjs
```

启动后访问 `http://127.0.0.1:4517/`。

## 开发与 CI

提交前本机运行 `npm run ci`（语法、隐私与大文件、数据完整性、构建与服务冒烟）。PR 分层规则：L0（Bug 修复/测试/重构/文档）CI 全绿可自动合并；L2（公网部署、付费 API、重大交互设计）须 Shing 确认，不得自动合并。详见 [docs/ci-and-automerge.md](./docs/ci-and-automerge.md)。

后端（SQLite、`/api/health`、付费视频权限）在 Hostinger 上开发与预览，做法见 [docs/remote-dev.md](./docs/remote-dev.md)；本机想带上 API 运行：`MAOMAO_DATA_DIR=/某目录 node --experimental-sqlite server.mjs`（不设置则和以前一样，只有静态页与第 1 集视频）。

出问题先跑 `node scripts/doctor.mjs`（加 `--url https://maomao.shing19.cc` 核对线上静态文件与 Range 行为是否和当前代码一致；带参数时不要用 `npm run`，npm 会把参数原样回显）；单条复现线上异常请求用 `npm run replay -- --case <名字>`。
