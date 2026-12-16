# Scholar

Windows 本地科研论文阅读工作站，Tauri 2 + React + TypeScript + PDF.js + SQLite。

当前源码为 **0.1.2-rc.1 候选版**。支持本地文献管理、联网模型辅助检索、离线翻译、双 PDF 对照、带引文的问答及研究档案草稿。见 [实施状态](STATUS.md)、[联网模型与离线语言包](docs/LOCAL_MODELS.md) 和 [路线图](ROADMAP.md)。

## 直接运行

从 [GitHub Releases 下载 Windows x64 安装器](https://github.com/xuanfeng345/Scholar/releases/latest)。运行 `ScholarSetup.exe`，安装器会下载并校验程序、本机翻译和高级排版组件。已有开发预览版可以手动安装一次，并在 Scholar 里选择原来的文献库。后续更新可通过「设置 → 常规 → 软件更新」检查。

候选版与 GitHub 上已发布的安装包可能不同。开发预览的 `ScholarSetup.exe` 需与同版组件 ZIP 放在一起，或在打包时配置公开 HTTPS 下载地址。`ScholarSetup-Offline.exe` 包含程序、轻量翻译运行时与排版组件。两种安装方式都按需另取翻译语言包，程序不会安装或启动本机聊天大模型。

安装时可选程序目录，首次启动可选文献库目录，新安装默认使用程序目录内的 `Library`。安装和卸载说明见 [安装器与文献库](docs/WINDOWS_SETUP.md)。

便携包 `Scholar-Windows-x64.zip` 完整解压后打开 `Launch-Scholar.cmd`。文献库默认在解压目录的 `Library`，翻译语言包存入 `Models`。需要已有 Microsoft WebView2。

## 当前用法

Windows 安装器提供 BabelDOC、版面模型、字体和嵌入式 Python。准备好所需语言包后，打开论文选择「双 PDF → 高级排版」，由 MTranServer 离线翻译并生成独立译文 PDF。点选对应段落后使用「核对原文」对照数字。便携版可单独安装排版组件。[Windows 安装](docs/WINDOWS_SETUP.md) · [双 PDF 使用](docs/DUAL_PDF_UPGRADE.md)

新文献库首次打开时会进入设置向导。可以预览主题、确认并复制文献库路径、检测 Zotero、配置用于发现论文的模型，以及试用双 PDF 联动。可以随时跳过，之后从「设置 → 常规 → 重新打开首次设置」查看。

在文献库点「发现论文」，输入研究问题并选择已有模型生成检索式。确认或编辑检索式后，点「联网检索」从 Crossref 获取题名、作者、年份和 DOI。也可以直接输入检索式进行联网搜索，或用文献库搜索框在离线库内查找。命中本地同标题文献时可以直接打开。

在 Crossref 结果旁点击「下载 PDF」查找公开全文并导入当前文献库。可通过「打开 DOI」访问出版方或使用学校图书馆提供的全文入口。

切换检索来源为 Google 学术后，可选择一条检索式和起始年份，在默认浏览器查看结果、被引用记录、相关文章及可用版本。支持引号标题和 `author:` 作者语法。Google 学术的网页检索与 Crossref 结构化结果各自保留来源。

普通论文问答完成后，可点建议追问继续同一场对话，或用「查相关论文」「查网页来源」打开带题名和主题的可编辑检索式。Crossref 和 Google 学术用于查学术文献，DeepSeek 网页检索使用已保存的官方 API 配置，确认后显示网页摘要与来源链接。

「设置 → 插件库」集中管理 Codex、OpenAI API、DeepSeek API、DSH、Claude Code、Google Antigravity 和自定义服务的配置。安装要求、认证方式和验收范围见 [模型插件库](docs/MODEL_PLUGINS.md)。

通过“导入 PDF”选择本地文件；列表中双击打开。原版阅读器支持目录、页码、缩放、旋转、文内查找和文字选择。选区工具条可保存高亮或添加笔记；点击“批注”展开右侧笔记栏。笔记点击“保存笔记”或 Ctrl+S 后落盘，保存失败会保留编辑内容。

在批注栏选择“建立全文索引”，会按需运行随包本地解析器；扫描页没有 OCR 时不会伪造文字。索引后可在文献库检索中文、英文与笔记，并定位原文页。Markdown/JSON 导出也在批注栏底部。

回收站右上角可以「清空回收站」，每篇文献旁可以「恢复」或「永久删除」。永久删除需要确认，会删除 Scholar 管理的 PDF 副本、批注与阅读记录，不删除导入来源文件，也不清除已有备份。

选择文献可以编辑标题、作者、年份、集合、标签和阅读状态；移入回收站不会删除导入来源。设置支持系统/浅色/深色主题和数据库快照。数据库快照不包含论文原件；完整备份还需保留 `papers` 目录。

## 双语对照

正文翻译默认由本机组件完成。图表、数学行和版面评估见 [科研 PDF 翻译与版面对照](docs/PDF_LAYOUT_REVIEW.md)。

阅读器顶部选择「双 PDF → 翻译并生成 PDF」。本机引擎会批量补齐尚未翻译的段落，自动生成译文 PDF 并打开对照。也可直接从已有译文生成 PDF。左右或上下对照均可拖动分隔线、调间距、交换位置和设定主阅读侧。可通过原生文件对话框导出独立译文或当前方向的对照 PDF。

译文 PDF 分别显示已替换、因版面保留原文、缺少可写入译文的块数。排版器使用可核对的原生文字区，公式、图表及无法安全排入的文字留在原位。对照模式可在「联动粒度」切换句子和段落。机器初译支持段落联动。重开 PDF、触摸选区或用鼠标定位均查询本地缓存。

在阅读器顶部打开「双语对照」。左侧保留 PDF 原版，右侧按页显示段落译文。鼠标选中已译原文时定位本地译文，点击译文跳回 PDF。关闭「同步滚动」即可分别浏览两侧。

解压 Windows x64 便携包，双击 `Launch-Scholar.cmd` 即可使用。运行需要 WebView2，文献库在当前目录创建。Scholar 自动识别随包的 `translation-engine`，首次翻译时按需启动英译简中。全文翻译复用缓存、可暂停和补译。

开发者可运行 `scripts/prepare-local-translation.ps1 -ScholarDirectory <Scholar.exe 所在目录>` 准备可选组件。准备时需要 Node.js、npm 和网络。预准备好的便携包已包含所需组件。引擎来自 [MTranServer](https://github.com/xxnuo/MTranServer)。

选段翻译无需配置模型。生成的译文可在 Scholar 内手动修订。

缺字页可用「更多 PDF 操作 → DeepSeek OCR 当前页」，双语面板也会在无可提取段落的页面显示识别按钮。在「设置 → 模型连接」保存 DeepSeek API 密钥后可使用。确认后上传原文 PDF 的单页图像，结果带页码和坐标存入本地，问答可定位 OCR 识别区域，全文任务可翻译识别文字。双 PDF 仍使用独立排版流程。

## 选段翻译与总结

1. 打开设置 → 模型连接。选择「Codex 订阅」「OpenAI API」「DeepSeek」或「自定义服务」。Codex 使用本机已登录的 ChatGPT，无需 API Key；OpenAI/DeepSeek 已预填地址和模型，只需填写对应平台的 API Key。自定义服务在高级设置填写 Base URL，程序补齐 `/chat/completions` 路径。保存后可点击「测试连接」，只发送合成短文本，可能消耗少量额度。
2. 在 PDF 中选择文字，点击「翻译选段」即可开始离线翻译。「总结选段」使用已配置的研究模型，可在右侧确认处理目标并选择是否记住。单纯划选文字不会发送请求。一次至多 6000 字符、6 页。
3. 译文按固定选段编号对应；总结必须带可在选段中找到的引文。点页码或引文可定位并标记原文。数字与引用异常会提示核对，结构或证据匹配失败的结果不会保存。
4. 可以本地修订文字；原始模型结果仍保留。重新生成会创建新记录，避免覆盖修订。未保存修订有关闭保护。
5. 「译文与总结」面板可查看本地历史，无需联网；重复选段可命中缓存。取消会终止当前接收，不保存迟到结果，但不能保证远程服务停止计费。重试与重新生成均由用户触发。
6. 面板可导出 Markdown / JSON，包含该文献的笔记、已保存结果、来源锚点及修订。JSON 同时保留模型原始输出和本地修订，不包含模型配置中的 API 密钥。

密钥使用当前 Windows 用户的 DPAPI 加密保存。移动文献库到其他电脑或账户后，需要重新填写密钥。现行 SQLite schema 为 5，受支持的旧库升级时会创建数据库快照。

协议、真实模型与桌面测试结果分别记录在 [实施状态](STATUS.md)。真实 DeepSeek 研究档案仍待质量复测。Codex 由本机 CLI 管理登录。

## 开发

本机环境均按项目脚本设置，不修改全局 PATH。VS Code 负责编辑代码；微软 Build Tools 提供 Tauri/Rust 生成 Windows exe 所需的编译器、链接器和 SDK，没有安装完整 Visual Studio IDE。

```powershell
cd A:\codex\Scholar
./scripts/scholar.ps1 -Action dev
./scripts/scholar.ps1 -Action check
./scripts/scholar.ps1 -Action test
```

首次重建解析器、收集许可证、生成标准包：

```powershell
./scripts/package-parser.ps1
. ./scripts/env.ps1
./.venv/Scripts/python.exe scripts/collect-licenses.py
./scripts/scholar.ps1 -Action build
python scripts/package-preview.py --standard
```

可用 `tauri.offline.conf.json` 对同一发布二进制重新打包 Offline 变体，再将产物复制到对应 offline 文件名。不要把离线包误标成 standard。使用 `python scripts/package-preview.py`（不加 `--standard`）可重新生成便携包与大小清单而不改动标准安装包。

开发库 `.build/dev-library`、自动化库 `.build/qa-*`、UI 截图库 `.build/ui-review` 彼此独立，不随包分发。调试端口只由测试脚本启用，正常便携启动脚本不启用该端口。

## 文档

- [架构与竞品审查](ARCHITECTURE.md)
- [路线图](ROADMAP.md)
- [UI 规范](UI_SPEC.md)
- [实际进度与剩余验收](STATUS.md)
- [环境位置与体积](ENVIRONMENT.md)
- [第三方 notices](THIRD_PARTY_NOTICES.md)

AGPL-3.0-only，见 LICENSE。尚未公开发布到 GitHub。

### Codex 订阅接入

首次选择「Codex 订阅」后点击「检测本机登录」和「获取模型列表」，从当前账号可见的型号中选择，保存并测试。若未登录，先在 Codex 应用登录，或在终端运行 `codex login`。高级设置可指定原生 codex.exe 路径。软件不捆绑 Codex 安装包，也不自动购买额度。

Scholar 调用本机 CLI 的非交互模式，使用独立空工作目录、临时会话、只读沙箱，并禁用 shell、MCP、插件、钩子和多代理能力；只把任务指令与用户选段送给模型。取消会结束该专用子进程，不影响桌面上其他 Codex 会话。服务端可能继续计费，应用不会承诺取消计费。参考 [官方非交互模式](https://learn.chatgpt.com/docs/non-interactive-mode)。

### 轻量阅读界面（2026-11-11）

译文直接显示在侧栏顶部，「翻译 / 总结」可切换；查看原文、来源与校验信息按需展开。历史从侧栏时钟入口查看，模型选择固定在底部，重新生成、导出和快捷处理开关在「更多」中。异常数字/单位等保留可见的待核对提示。

打开翻译时暂时收起目录，关闭后恢复原状态。Ctrl+F 打开文内查找，关闭会清除搜索高亮。旋转与次要工具收进更多菜单，Esc 或点击外部可关闭菜单。现有模型配置、凭据、批注和历史结果无需重新设置。
