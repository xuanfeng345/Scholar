# 本轮交付与修改清单

用户范围统一为：独立 PDF / Zotero 只读关联 → 双语段落联动 → 原文证据问答 → 公式解释 → 研究档案草稿。研究笔记写回 Zotero、BibTeX/RIS 交换列入后续阶段；本轮没有实现双向写入。

## 实际可用与验证边界

| 功能 | 本轮结果 | 边界 |
| --- | --- | --- |
| 既有阅读器、标注、翻译与独立文献库 | 保留，回归通过 | 未重写 PDF.js 阅读器 |
| Zotero 只读、集合、版本刷新、原位 PDF | 实现，20 组协议/桌面流程通过 | 本机 Zotero 未运行，真实客户端与条目 URI 仍需验证；旧客户端无可靠 server ID 时明确限制，不猜库身份 |
| 双语稳定映射及侧栏调宽 | 实现，11 组桌面流程通过 | 歧义范围让用户选择；低置信度只跳页；未增加 OCR |
| 整篇检索/选段问答、追问、引用跳转 | 实现，真实公开 PDF 桌面检查通过 | 词项检索与意图扩展，不等于完整语义检索或读完全文 |
| 公式解释 | 实现，真实注意力公式页检查通过 | 需划选和原式核对；识别不可靠时标不确定，不保证数学证明正确性 |
| 研究档案 | 实现，11 节和引文/推断校验通过 | 用户触发的待核对草稿，不自动上传/写回 |
| 本地保存、取消、失败重试、Markdown | 实现，桌面重开和原生导出检查通过 | 重试需重新准备证据；不会自动重复计费 |

37 项 Rust、7 项 Node、3 项 Python 检查通过；1 项真实付费模型探针跳过。三组 Windows 原生流程共 51 个检查组通过，无页面异常。公开 PDF 为 Attention Is All You Need，自制样本含双栏、裁剪旋转和扫描页。模型是确定性回环协议样本，没有消耗用户真实额度；这些结果不代表真实模型质量评测。

## 修改文件

| 范围 | 文件 |
| --- | --- |
| 只读来源与外部文件 | `src-tauri/src/zotero.rs`、`zotero/tests.rs`、`documents.rs`、`migrations/003-zotero.sql` |
| 段落与译文定位 | `src-tauri/src/anchors.rs`、`migrations/004-anchors.sql`、`sidecars/parser/scholar_parser.py`、`src/bilingual.ts`、`components/ReadingSidebar.tsx` |
| 问答/公式/档案 | `src-tauri/src/questions.rs`、`questions/tests.rs`、`migrations/005-questions.sql`、`prompts/question.txt`、`formula.txt`、`report.txt`、`src/questions.ts`、`components/QuestionPanel.tsx`、`questions.css` |
| 原模块衔接 | `src-tauri/src/main.rs`、`store.rs`、`ai.rs`、`src/App.tsx`、`Reader.tsx`、`AiPanel.tsx`、`main.tsx`、`tauri.conf.json`、相关样式及图标 |
| Zotero 界面 | `src/zotero.ts`、`components/ZoteroWorkspace.tsx`、`zotero.css` |
| 真实取消与确认 | `components/ConfirmationHost.tsx`；修复异步确认被误当布尔值，并统一后台取消 |
| 测试 | `tests/*-interaction.mjs`、对应 `start/run-*-review.ps1`、`ai-fixture-server.py`、`zotero-fixture-server.py`、`seed_bilingual.py`、相关 Node/Python 检查 |
| 构建文档 | `scripts/package-preview.py`、`package-offline-cached.ps1`、`ARCHITECTURE.md`、`ROADMAP.md`、`UI_SPEC.md`、`STATUS.md`、本目录的审查/集成/定位/辅助说明及截图 |

## 测试记录与后续设计

原始结果位于 `.build/qa/zotero-interaction-result.json`、`bilingual-result.json`、`questions-result.json`；测试进程、临时数据库和模型服务均隔离，不作为发行内容。

[Zotero 集成与双向同步设计](ZOTERO_INTEGRATION.md)明确了未来写入所需的用户确认、差异预览、备份、对象版本前置条件、冲突处理和防重复记录。写入前必须再核实真实客户端 API 能力，不直接改 Zotero SQLite。BibTeX/RIS 将通过独立适配器导入元数据和用户确认的附件路径，无需安装 Zotero。

发布包仅包含程序、PDF.js 资源、冻结解析器和许可证；不包含 Library、测试 PDF、浏览器缓存、认证文件或 API 密钥。程序、解析器在 A 盘的现有项目内，未再安装工具链。

## 发行与更新验证

便携 ZIP 38.22 MiB、标准安装包 28.40 MiB、离线安装包 242.07 MiB；展开运行文件约 91.62 MiB。`releases/ARTIFACTS.json` 保存实际字节数与 SHA-256。便携 ZIP CRC、全部更新清单文件与发行文件哈希均检查通过；Library/WebView2/私人 PDF/凭据均未进入包。

离线打包的在线运行时地址查询出现 EOF，未重复下载或安装环境。备用脚本使用本地微软签名 Valid 的 WebView2 安装文件，复用当前 CLI 生成的 Tauri NSIS 脚本，仅改运行时模式、运行时文件位置及压缩方式。保留 Tauri 的已安装检测、错误处理和安装流程；依据见 [Tauri 打包逻辑](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-bundler/src/bundle/windows/nsis/mod.rs)与[安装脚本](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi)。签名、原运行时、生成脚本和离线包哈希记录于 `.build/logs/offline-package.json`。

更新器在隔离目录验证：校验后替换运行文件，保留 Library/WebView2，备份旧程序。实际应用时检测目标进程，运行中的用户窗口不会被强制关闭。安装包没有在干净 Windows 虚拟机安装测试，不能据打包成功宣称完成环境兼容性矩阵。
