# 视觉融合、操作反馈与 DeepSeek 能力评估

## 此轮实现

在已有 UI 上增量调整，不重构 PDF、数据库、ModelRouter、翻译缓存或标注。参考用户给出的 DSH 视觉和官方组件设计，使用统一表面、轻描边、同组控件、渐进展开及清晰状态；没有复制 DSH 源码，也没有添加 DSH 运行时或新依赖。

- 暖灰浅色与中性深色主题；蓝色从大面积正文和底色中退出。PDF 原色保留。
- 输入区、模型选择及发送操作形成同一表面；分隔线和重复容器弱化。
- 按钮和菜单提供悬停、按下、禁用、键盘焦点反馈；系统减少动画设置受尊重。
- 问答准备与发送保留两步，入口文字简化为“准备回答”和“发送”，快捷键 Ctrl+Enter 同样遵循此流程。
- 原文和历史上下文默认折叠，仍可查看、勾选、定位；页码引用横向排列，点击直接回到 PDF，展开可看逐字引文。
- 删除每节重复的“论文证据”徽章，保留 AI 推断、证据不足，防止将推测伪装成论文结论。
- 失败原因简洁呈现、详细诊断折叠；引用和数字不合格的结果依然拒绝。未隐藏真正缺证据或认证失败。
- 问答增加复制操作，保留引用页码与原文；已有本地保存、取消、重试、Markdown 导出继续使用原实现。

修改文件：`src/comfort.css`、`src/main.tsx`、`src/components/TaskFeedback.tsx`、`src/components/QuestionPanel.tsx`、`src/components/AiPanel.tsx`、`tests/questions-interaction.mjs`、`UI_SPEC.md` 及状态文档。

## 实际验证

TypeScript / 前端生产构建和 7 项 Node 检查通过。最终 Windows 发布程序的问答、公式、报告及新增 UI 交互共 26 组检查通过；双语侧栏原生回归通过。新增检查覆盖暖灰/深色切换、Ctrl+Enter 只本地准备、默认折叠原文、复制与引用页码、悬停/按下/键盘焦点。失败原始原因可展开查看，证据不足和伪造引文拒绝仍通过。

另以已保存的真实 DeepSeek 公开论文答复验证离线缓存、引用跳转和原生 Markdown 导出，均通过；本轮没有新增模型请求，隔离库不持有临时 API 密钥副本。此次后端、解析器未改动，不将此前真实报告未通过的问题算作已解决。

便携 ZIP、标准和离线安装包已重建；更新清单、运行文件、ZIP CRC/隐私排除及发行哈希检查通过。旧预览通过保留数据更新器替换运行文件，用户 SQLite 文献库更新前后 SHA-256 一致。干净机器安装矩阵尚待独立验收。

正文与次要文字相对面板的对比度：浅色 11.87:1 / 4.64:1，深色 12.38:1 / 6.54:1。这只是指定文字色检查，不代替所有控件的完整无障碍验收。

原生截图：[浅色文献库](screenshots/29-comfort-library-light.png)、[真实历史答复与引用定位](screenshots/30-comfort-real-answer.png)、[深色交互样本](screenshots/31-comfort-dark-fixture.png)。第三张的回答来自本机协议样本，不代表真实模型回答质量。

## DSH 与新 API 的不同作用

已查阅 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)、[实际 MIT 许可](https://github.com/deepseek-ai/deepseek-harness/blob/master/LICENSE)、官方 `ui-theme`、`Button` 与 `DisclosureRow` 实现。可学习其颜色层级、半透明交互态、统一圆角、低干扰展开控件。Scholar 保持自己的 Tauri/Rust 和本地证据体系，不整体引入插件宿主。

用户提到的“全家桶”对应 [2026-11-13 官方发布](https://api-docs.deepseek.com/news/news261113/)：搜索、文件输入、链接读取、OCR、ASR、TTS 等接口，同时发布开源前端演示。开源演示和 Harness 不代表云端 API 免费，也不等于这些云服务的全部后端已经开源。

| 能力 | Scholar 可获益的工作流 | 接入取舍 |
| --- | --- | --- |
| Search / Fetch | 补查相关工作、论文主页、代码与数据集、复现说明 | 优先候选；单独 SearchProvider/FetchProvider，明确开启联网，网页证据与本篇论文分开标识 |
| OCR / 文件输入 | 扫描 PDF、难读表格和公式的可选识别 | 继续以本地解析为默认；仅明确选择的页允许发送；结果仍需锚点与低置信回退，不能直接替换 PDF 坐标 |
| ASR / TTS | 语音提问、听论文或译文 | 后续辅助；当前先改善阅读、引用与笔记主链路 |
| Harness / chat-demo | 控件一致性、会话呈现、折叠任务细节等设计参考 | 已参考交互原则；本轮不把通用 Agent 或服务器运行时装入 Scholar |

依据：[Search & Fetch](https://api-docs.deepseek.com/guides/search/)、[Fetch](https://api-docs.deepseek.com/api/fetch/)。云端扩展工具另行计费，此轮只审查文档，没有调用这些 API 或上传论文。接入后应保留提供商可替换、显式授权、取消、缓存和额度上限，不改变现有离线阅读。

## 仍需补齐的产品体验

1. 报告逐节证据覆盖、公式作者结论与 AI 推断分离：此前真实报告质量问题仍待解决，视觉调整不代表质量验收完成。
2. Zotero 真实客户端验收：已确认 `A:\Zotero\zotero.exe` 为 10.0.8；检查时回环 API 未监听，尚未完成真实附件/库切换验收。
3. 窗口与布局记忆、完整快捷键提示、模态焦点管理、多 DPI/窄窗口语料验收。
4. 备份恢复、更新回退、干净 Windows 安装/卸载、签名分发。
5. BibTeX/RIS、用户确认后的 Zotero 笔记回写，继续按原路线分批实施。

这些是产品完善项，不在界面摆放不可用按钮或虚假状态。本轮没有宣称“企业级全量验收完成”。
