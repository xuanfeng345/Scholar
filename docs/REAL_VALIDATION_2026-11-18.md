# 公开论文真实模型验收与 Zotero 安装准备

日期：2026-11-18。此次延续现有 Scholar，未重做阅读器、翻译面板或数据模型。没有发布到 GitHub。

## 实际范围

使用原有 ModelRouter 及用户已配置的 DeepSeek `deepseek-flash`，在隔离文献库中测试两篇公开论文：[Attention Is All You Need](https://arxiv.org/abs/1706.03762)、[Adam](https://arxiv.org/abs/1412.6980)。共 9 次真实请求，此后仅本地重放和模拟服务回归，不继续消耗额度。原用户库仅只读读取模型配置及加密凭据以准备隔离测试，未读取或上传私人论文，也未更改用户原库。

## 真实结果与缺失项

| 功能 | 实际结果 | 限制 |
| --- | --- | --- |
| 选段翻译 | 摘要译文成功，旧缓存可离线复用 | 少量术语保留英文，不代表全篇翻译质量通过 |
| 实验问答 | BLEU 问题成功，有可核对原文引用 | 论文自身摘要/表格为 41.8、正文另一处为 41.0，模型指出差异；不能把 PDF 自身矛盾当成解析修复 |
| 追问 | 训练时长/硬件问答成功，修复 P100 被误作数值后的误拒后，本地恢复原答复 | 原答复区分两个翻译任务，没有继续发模型请求 |
| 公式解释 | 四节结构和原文引用成功，说明缩放与符号含义 | 少量推断文字混入 source 段，语义分类仍需改进；未建立统计幻觉率 |
| Adam 问答 | 偏差修正解释成功；默认参数证据最初检索不足，未编造缺失参数 | 已本地修复可读低置信版面段落与复合问题证据覆盖；真实模型未重跑 |
| 11 节研究档案 | 提高输出预算后完整返回 11 节，避免此前截断 | 仍不通过真实质量验收：复现节提到 WMT 2014，却未给该节相应数据集引文。结果保留失败状态，没有作为有效档案接受 |

引文逐字检查及数字检查只能发现部分错误，不能证明引用支持全部语义。此次不宣称所有 AI 功能已验收，也不降低证据门槛以得到“全部通过”。

## 修复

- 保留校验失败的原始模型响应，仍标失败且不当作有效结论展示；规则修复后可按相同缓存键重新校验，避免仅为格式问题重复请求。取消任务不保留迟到响应。
- 引文仅规范可验证的换行、行末连字符及确实与源行匹配的双重转义换行；不使用模糊匹配补造引文。
- 区分 P100 等型号与实验数值；未知型号仍拒绝。允许 million/万、k/千等同值计数及 twelve/12；改动数值和错误单位倍率仍拒绝。年份仍必须有该节引用支持。
- 允许文本可读但版面置信度低的算法段落进入检索，并维持按页定位；损坏字符不混入证据。默认参数复合问题为默认设置保留证据位置。
- 模型设置高级项增加输出长度。自动预算为普通任务 8192、报告 16384；显式配置范围 256–32768。保持通用适配，不写死厂商。未设置时序列化省略字段，保留旧配置的翻译缓存键。
- 报告提示收紧章节和引文长度，减少重复原文；截断与过滤返回独立错误，不保存半篇档案为成功。

## Zotero

官方安装器已下载至 `A:\Zotero\Zotero-Windows-x64-setup.exe`，109,546,480 字节，Authenticode 为 Valid，发布者 Corporation for Digital Scholarship。SHA-256：`1BA5D091FD24B50DB1159C71650F55303D99C82E66494DC09EDDAB76A4179D73`。

**尚未安装。Windows 管理策略阻止安装器启动，需要系统管理员放行官方安装器。没有尝试绕过策略。** 已准备安装目录配置及说明：程序 `A:\Zotero\App`、数据 `A:\Zotero\Data`、配置 `A:\Zotero\Profile`。安装成功后才可验证实际客户端版本、接口能力及 Scholar 原位附件阅读。当前不能声称真实 Zotero 兼容性验收完成。

官方依据：[Local API](https://www.zotero.org/support/dev/web_api/v3/local_api)、[官方下载](https://www.zotero.org/download/)。只读集成继续使用回环地址，不读取或修改 Zotero 数据库。

## 最终本地验证

- Rust：41 项通过，1 项真实 Codex 探针按原设置跳过；没有为此次任务再调用 Codex。
- Node：7 项通过；TypeScript 与前端生产构建通过。
- Python：3 项实际 PDF 解析检查通过。
- Windows 原生问答/公式/报告回归：21 组检查通过，服务为本机模拟协议。包括取消、失败重试、伪造证据拒绝、报告完整性、缓存、离线历史、Markdown 导出和原始 PDF 哈希不变。
- 真实答复本地复用：`allow_remote=false` 命中已有问答缓存，点击引用跳转并高亮 PDF 原段，原生 Markdown 导出成功，不含密钥或机器路径。真实请求总数仍为 9。
- 隔离测试应用退出后，删除临时复制的加密凭据行，执行安全删除、WAL checkpoint 与 VACUUM；核对测试库不再持有 `ai.secret.*`。用户原模型配置不变。

已生成便携 ZIP（约 38.26 MiB）、标准安装包（约 28.42 MiB）和离线安装包（约 242.11 MiB）。更新清单、运行文件哈希、ZIP CRC、隐私排除和发行哈希检查通过。

上述“本机模拟回归通过”与“真实报告质量未通过”分别记录，不能混作全面验收结论。安装包的干净机器安装、离线 WebView2 首装仍未在此次覆盖。

## 修改文件

- 模型与校验：`src-tauri/src/ai.rs`、`src-tauri/src/ai_tests.rs`、`src-tauri/src/questions.rs`、`src-tauri/src/questions/tests.rs`、`src-tauri/prompts/report.txt`。
- 设置界面：`src/ai.ts`、`src/components/ModelSettings.tsx`、`src/components/QuestionPanel.tsx`。
- 隔离验收：`tests/start-live-review.ps1`、`tests/restart-live-review.ps1`、`tests/seed_live_review.py`、`tests/live-paper-review.mjs`、`tests/live-repair-review.mjs`、`tests/live-final-review.mjs`、`tests/live-local-revalidate.mjs`、`tests/cleanup_live_review.py`。
- 状态文档：本文、`STATUS.md`、`ROADMAP.md`。实际测试记录在忽略目录 `.build/qa/live-review`，不进入分发包。

## 后续顺序

1. 管理员放行后完成真实 Zotero 安装、API 启闭/重启/库身份、原位 PDF 与缓存验收。
2. 改进报告逐节证据覆盖与公式 source/inference 分离；先用保存的公开输出和本地样本验收，再安排有额度上限的真实复测。
3. BibTeX/RIS 独立文献交换。保持无 Zotero 也能使用。
4. 用户核对档案后再实现笔记回写：预览、显式授权、备份、版本前置条件、冲突处理。此轮不写 Zotero。

现有双向同步设计见 [Zotero 集成说明](ZOTERO_INTEGRATION.md)。
