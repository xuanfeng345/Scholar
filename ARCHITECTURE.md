# Scholar 技术架构与立项审查

## 0.1.2-rc.1 的模型与排版边界

- `readingPreferences.ts` 只负责选中候选连接。任务默认、同任务最近使用、最近使用和已测试状态按优先级决定初始选择。自动选择排除离线翻译和回环地址。发送使用明确的服务与配置指纹，失败后不切换目的地。
- `ai.rs` 与 `codex.rs` 读取用户授权的云端模型列表。检索式、问答、研究档案和可选校对复用联网连接。桌面不附带生成式模型。运行时不读取浏览器登录凭据。
- `local_models/` 仅管理英译目标语言包。Rust 负责校验元数据、下载续传、导入和安装，Node 从已校验的本地文件解压。MTranServer 在翻译任务中按需启动，最后一个使用者退出后约 30 秒释放。语言包独立于文献库。
- `questions.rs` 在数字检索时恢复同栏相邻的受保护行，保留原文和坐标并限制总预算。发送按钮只提交确认过的片段。引用可唯一匹配且每行有坐标时，前端截取匹配行，否则保留段落或页定位。
- BabelDOC 完成排版后，按页缓存源段落、排版后的实际字形文本、坐标和样式。核对优先读缓存，旧缓存按坐标只读提取。编辑、预览和写回保持单独的版面安全检查。模型不参与悬停或点选。

## 高级 PDF 排版

选段和全文翻译使用同一个 Scholar 管理的 MTranServer。它随 Windows x64 便携包提供，首次翻译时启动，进程只监听本机地址。已有翻译记录照常显示和导出。

Rust 以文献 ID 解析原件，在文献派生目录中生成副本并启动独立 BabelDOC 进程。适配器保护上游的公式和样式占位符，正文请求发送到 Scholar 管理的本机 MTranServer。PyMuPDF 核验输出可读性、页数、尺寸和旋转，再发布为独立译文 PDF。高级产物复用现有文档句柄、按页同步和导出。句段坐标映射与术语支持属于后续接口工作。

## 模型插件库

ModelRouter 按配置的接入类型选择内置适配器。检索、问答、研究档案与翻译继续使用同一文本入口、路由校验、证据校验及本地缓存。可选模型运行时通过标准输入输出传输文本，使用独立工作目录、超时和取消控制。Windows 子进程由 Job Object 管理。API 密钥沿用本机加密存储。详情见 [模型插件库](docs/MODEL_PLUGINS.md)。

Pi 适配器从程序目录加载打包后的模型 SDK，复用本机翻译组件自带的 Node。Claude API 和 OpenRouter 使用固定服务地址，通过标准输入接收请求并返回文本。模型调用仍受 ModelRouter 的远程发送确认控制。

## 论文发现

结果下载由用户显式触发。arXiv DOI 解析到对应预印本下载地址，其他 DOI 查询 OpenAlex 的开放获取位置。下载限制 HTTPS，校验跳转目标和 DNS 地址，临时写入并检查 PDF 文件头，通过本地导入服务按内容去重。

Google 学术入口把用户选择的检索式和起始年份编码为固定域名的 HTTPS URL，由系统默认浏览器打开。Scholar 不抓取结果页或接触浏览器会话。Crossref 仍负责应用内的元数据、DOI 和重复匹配。

Windows 软件更新由 Rust 通过 Tauri 更新器执行。发布清单的 HTTPS 地址和验证公钥在构建时固定。只有下载后的安装包通过签名及版本校验，才可在用户确认并完成 SQLite 快照之后安装。未配置发布地址的预览不发起更新请求。详见 [发布配置与验收](docs/WINDOWS_UPDATES.md)。

研究问题经已配置的 ModelRouter 改写为最多三条检索式，分别覆盖短核心主题与方法细节；寻找基础论文时也可以提交待核对的题名线索。模型响应须符合仅含检索式数组的契约，过长首条会得到一个额外的短检索式供审阅。用户确认检索式后，由 Rust 请求固定的 Crossref HTTPS 入口，限定期刊论文、会议论文、预印内容、报告及学位论文。记录按 DOI 合并，使用各检索式的排名和精确标题匹配合并排序。DOI 打开和本地同标题匹配使用各自的数据来源。本地 SQLite 全文检索为独立入口。

## 日常启动

Rust 在后台工作线程初始化 SQLite，检查待清理文件，读取设置和解析器状态，最后获取文献列表。Tauri IPC 通道在每个检查点完成后发送序号。React 共用这个序号驱动字标填充和进度条，启动超过 200 ms 才显示动效。库打开失败时可原位重试，旧尝试的进度不再更新界面。Zotero 状态在工作区打开后查询。

首次使用是工作区前的独立分支。SQLite 的 `onboarding.v1` 标记记录待完成或完成，完成或主动跳过时与选定主题一同提交。有文献或已有主要配置的旧库直接进入工作区。向导复用已有模型配置和 Zotero 命令，用户主动选择才会执行其中的网络或本机连接动作。

## 双 PDF 首个实现

译文局部校对优先从 BabelDOC 定位缓存读取原文，旧缓存可按原文坐标提取。Scholar 在本地匹配相关段落，每次最多发送三个补充片段及当前原文和译文，由 ModelRouter 发起一次请求。界面显示模型引用的既有原文，采用建议后沿用手动编辑的预览、保存和撤销。

高级排版在简中译文适配层按机器学习语境应用术语规则。术语校正复用既有翻译缓存，更新的高级译文作为独立版本保存。

高级排版由 BabelDOC 识别文档结构并排版，本机 MTranServer 翻译文本。BabelDOC 的 `typesetting` 快照提供译文字形和样式，Scholar 按段落 ID 将字号、字体、字形起点和绘制指令追加到逐页定位缓存。修订预览根据格式记录查找本地字体，校验字号及行起点，再尝试在原位置绘制译文。旧缓存可从当前译文识别已安装的同款字体。需要重新排版时，修订清单清除上一版的样式记录。

独立译文 PDF 为可版本化的论文派生文件。两个 PDF.js 阅读器分别打开原文和派生文件，使用页面、段落 ID 及各自 PDF 坐标同步。ModelRouter 校验模型给出的可选句对是否按顺序覆盖原译全文。PyMuPDF sidecar 保留图形和公式，定位可安全替换的块、排入译文并记录实际段落及句子字形区域。无法构造可靠句界时仍返回段落区域。产物与坐标清单按源 SHA、缓存内容和排版版本存入文献目录，在 SQLite 原有缓存之上派生。详见 [双 PDF 阅读与分阶段升级](docs/DUAL_PDF_UPGRADE.md)。

## 2026-11-20 双语阅读与外部连接边界

双语对照是 PDF.js 阅读器的独立模式，右侧按页和段落渲染译文。Rust 仍用 PyMuPDF 段落索引、文档 SHA、稳定块 ID 和 PDF 用户坐标作为定位依据；译文来自既有 `ai_results`。选择或点击原文时查内存中的本地映射，同步计算可视定位。对照卷动按页及页内比例同步，可切换到独立滚动。

全文翻译从当前 PDF 的本地段落索引排队。LibreTranslate 和 MTranServer 适配器发送原文数组，通过返回顺序绑定段落 ID，复用现有数字、引文、长度校验和 SQLite 记录。可选随包 MTranServer 由 Scholar 按需启动，使用随机回环端口和会话令牌，以离线模式读取准备好的英译中模型。每次任务可使用一至两路并发。批次缺段时拆为单段重试，成功结果独立落盘。再次发起时跳过已有完整段落译文。远程队列核对 PDF 摘要和服务配置，并要求确认目标。

选段校对发送当前记录的原文与译文，结果保存在新的翻译记录中并继续参与段落映射。PDF 产物记录参与排版的段落数，可单独显示版面保留原文和缺少可写入译文的数量。PDF 的触摸和笔选区从所属阅读器的 `selectionchange` 事件解析，坐标联动查询本地缓存。

Windows x64 下，本机翻译从程序同目录检测。组件齐全时自动提供稳定的本机引擎条目，首次使用才启动服务，随 Scholar 退出。此条目不占用户模型配置名额，也不写个人凭据。便携版使用路径无关的组件目录，保留既有手工配置和译文引用。

「翻译并生成 PDF」串接全文任务、映射刷新和现有译文 PDF 构建。原位置索引、译文记录和排版快照分别复用，已缓存的段落无须重译。普通论文问答使用独立提示词版本，支持无原文调用，模型知识段携带空引文列表。论文结论、基于论文的推断、公式和研究档案仍经过原文证据验证。

普通问答模型返回至多四条追问。追问重新预览证据与对话历史。相关论文和网页检索共用发现论文面板，网页检索通过官方 DeepSeek Search 发送用户确认的单条查询。页级 OCR 将 PDF.js 渲染的原文单页上传至固定 DeepSeek HTTPS 端点，结果保存在按文献与页码索引的独立表，坐标映射通过原页视口完成。读取段落时优先原生文字并去重，OCR 片段保留单独来源，PDF 替换仍要求原生版面校验。

规划中的 Scholar Connect 采用独立进程和现有 Rust 业务服务边界，沿用活动文献库、身份、段落 ID 与权限。计划以本地只读 MCP 为首个可验收切片，再加入认证 HTTPS、账号向导和经同意的写入。离线入口继续直接使用现有业务服务。交付门槛见 [路线图](ROADMAP.md)。

状态：方案已确认，已进入第一阶段开发预览。原始审查日期：2026-11-07；实施更新：2026-11-08（Asia/Shanghai）。实际实现与验证范围见 [STATUS.md](STATUS.md)。

以下环境检查和竞品审查保留立项时点的证据；其中“本轮未安装／未编码”描述的是当时的立项审查。当前工具链已经安装并成功构建，包体已实测，不应继续将下文的早期预算或计划模块视为当前状态。

本文中的“已核实”指本机只读检查或实际读取上游仓库文件；“建议”是工程决策；“目标／估算”均未通过 Scholar 构建或运行验证。没有安装工具链、运行竞品、上传论文或创建 GitHub 仓库。

## 2026-11-11 增量架构（当前实现）

稳定 PDF.js 阅读器继续复用。Rust 增加固定回环地址的 Zotero 只读客户端、外部附件引用和会话式 PDF 句柄；页面只接收不透明令牌，不接收附件绝对路径。独立导入仍保存 Scholar 自己的原件副本，外部附件删除仅解除关联。

SQLite 当前 schema 5：schema 3 管 Zotero 来源、稳定库身份、对象版本和外部文件；schema 4 管原 PDF 坐标及完整段落索引；schema 5 管问答对话、不可变发送预览和分析结果。升级保留快照。译文映射从现有翻译记录派生，不重写旧缓存。

AI 的本地检索与模型调用分离。原文坐标、doc SHA 和 block ID 由本地解析器生成；模型只返回证据 ID、逐字引文、答案及其依据类别。问答、公式与研究档案共用 ModelRouter、取消/缓存、DPAPI 与 Markdown 导出，模型不可用不阻断阅读。

详细边界与验证分别见 [Zotero](docs/ZOTERO_INTEGRATION.md)、[双语定位](docs/BILINGUAL_LINKS.md)、[论文辅助](docs/PAPER_ASSISTANT.md)。下文继续保留立项时点的架构取舍。

## 1. 建议结论

采用 **Tauri 2 + React + TypeScript + PDF.js + Rust/rusqlite + SQLite FTS5**。PyMuPDF 通过按需启动、随包携带的 Python Sidecar 提供本地解析。MinerU 作为后续可选解析扩展，不进入启动路径与第一阶段默认安装包。

建立 Scholar 自己的应用边界、数据模型和视觉系统，复用成熟底层组件；优先评估 MIT 许可的 Tauri Papercut 中可独立抽取的小模块。PaperQuay 用于研究论文工作流，不整体移植 Electron 主进程和应用状态。二期 ModelRouter 独立于阅读器和文献库，第一阶段不调用模型。

“Windows 原生桌面”在本方案中指 Windows 安装程序、原生窗口、系统文件选择、凭据存储和本地进程集成；React 界面由 WebView2 渲染，并不是 WinUI/WPF 原生控件。首发验证 Windows 11 x64；Windows 10 22H2 x64 列为兼容性目标，须另行实测，不承诺 ARM64 或旧版 Windows。

## 2. Windows 开发环境实查

本次执行了命令发现、版本查询、常见安装路径检查、WebView2 注册表与目录检查、磁盘查询，以及 Python SQLite 内存建表探针。

| 项目 | 实查结果 | 判断与后续动作 |
| --- | --- | --- |
| 系统 | Windows 内核 10.0.26200，X64 | 系统版本与 Win11 系列相符；没有以此推断具体 SKU |
| Node.js | v22.19.0，`E:\222\node.exe` | 满足本次查阅 Vite 文档的 22.12+ 门槛；正式锁版本时再审 engines 与安全更新 |
| npm / pnpm | 10.9.3 / 11.25.0 | pnpm 当前来自 Codex runtime fallback；项目应锁定 packageManager，不能依赖这个私有路径 |
| Git | 2.55.0.windows.3 | 可用 |
| Python | 3.12.3，系统 Python312 目录 | 可作开发候选；项目使用专属环境，发行包自带运行时 |
| SQLite（Python） | 3.45.1，实际建立 FTS5 虚拟表成功 | 仅证明此 Python 的 SQLite 可用；不能代替 Rust 发行二进制的 FTS5 验证 |
| PyMuPDF / MinerU / Docling | 当前 Python 均未安装 | 本次未安装；现有 `pypdf 6.21.1` 不视为已满足 PyMuPDF 需求 |
| Rust | PATH 无 rustc / cargo / rustup；用户常见 `.cargo\bin` 路径无对应 exe | Tauri 原生构建前置阻塞；自定义安装位置未做全盘扫描 |
| MSVC / SDK | PATH 无 cl/link/cmake；常见 Visual Studio、vswhere、Windows Kits Include 路径不存在 | 未发现可用 C++ 工具链；不能宣称已验证缺少所有自定义位置安装 |
| WebView2 | 注册表版本 156.0.4314.58，Application 目录发现对应版本 | 已发现安装；尚未用 Tauri 窗口实际加载验证 |
| A 盘可用空间 | 26,292,563,968 bytes，约 24.49 GiB | 可用于源码和部分缓存，但完整工具链与构建增长需预算 |
| C 盘可用空间 | 354,402,304 bytes，约 338 MiB | 严重不足；即使工具链装到其他盘，系统 TEMP/安装缓存也需要空间 |

限制：CIM 操作系统信息查询被当前环境拒绝，因此使用 RuntimeInformation 获取内核与架构。包注册表的直连只读请求受到沙箱网络限制；在线资料改由联网查询工具与 GitHub 连接器读取。没有实际测量依赖下载总量。磁盘数字是本次瞬时值。

用户最终指定：全部集中放在当前 A 盘工程目录。工具链、项目依赖、随包资源、下载缓存和构建产物统一以 `A:\codex\Scholar` 为根目录，不再安排 D/F/G 多盘部署。本次复查 A 盘约有 24.39 GiB 可用空间；实际安装和构建时按选定组件测量占用，不将此前保守预算视为必然占用。

建议的分配如下，仅更新部署计划，尚未在这些盘创建目录或安装软件：

| 位置 | 计划用途 | 配置方式／注意事项 |
| --- | --- | --- |
| `A:\codex\Scholar` | 源码、方案与项目依赖 | 沿用现有工程位置，node_modules 留在项目中 |
| `A:\codex\Scholar\.venv` | Scholar 专属 Python 开发环境 | 不移动现有系统 Python，不改变其他工程虚拟环境；不将整个开发环境直接当作发行包 |
| `A:\codex\Scholar\.build` | 随包运行时、Sidecar 暂存、安装器下载与打包临时目录 | 构建生成、不提交 Git；仅携带运行所需文件 |
| `A:\codex\Scholar\.cache`、`A:\codex\Scholar\src-tauri\target` | 项目缓存和 Rust 构建产物 | 保持集中，持续统计体积；空间实际不足时再考虑转移 |
| `A:\codex\Scholar\.tools\rustup`、`A:\codex\Scholar\.tools\cargo` | 编译时调用的 Rust 工具链与 Cargo 缓存 | 配置 RUSTUP_HOME、CARGO_HOME，避免默认下载到用户目录；优先单一 stable 工具链与 minimal profile |
| `A:\codex\Scholar\.tools\BuildTools`、`.tools\WindowsSDK` | MSVC C++ Build Tools、一个必要 Windows SDK | 在安装器支持范围内指定到此；先查看实际占用，不能手工搬移或保证系统组件全部可重定位 |
| `A:\codex\Scholar\.build\temp` | 本项目可重定向的临时文件 | 项目进程配置 TEMP/TMP，不全局改变其他工程环境 |

只选择 x64 MSVC 与一个必要 Windows SDK，不安装完整 Visual Studio IDE、多个工具链、可选 ARM/旧 SDK 或 MinerU。先用安装器显示的总量判断，不将缓存和长期构建增长误当作工具链本体大小。若实测空间不足，先报告具体组件和实际缺口，不自行改用其他盘或删除已有文件。

用于解释空间的初步估算（安装后占用，尚未实测）：最小目标 MSVC + 一个 Windows SDK 约 6–12 GB；单个 Rust minimal 工具链约 1–3 GB；项目 Python 环境含 PyMuPDF 约 0.3–1 GB；前端依赖约 0.3–1.5 GB；Cargo/构建缓存初期另约 3–10+ GB，随着版本和构建配置增长。前两项为编译工具链，其余不应合并描述为“几个工具链”。微软官方仅给出按组件变化的 Build Tools 总范围 2.3–60 GB，不能据此声称本项目必需几十 GB；精确数字以本次选项的安装器和完成后磁盘测量为准。依据：[Build Tools 系统要求](https://learn.microsoft.com/en-us/visualstudio/releases/2022/system-requirements)、[安装位置限制](https://learn.microsoft.com/en-us/visualstudio/install/change-installation-locations?view=visualstudio)。

原先 C 盘 10–15 GiB 是保守预留建议，并非必须满足的固定门槛。虽然可配置位置全部指定 A 盘，微软安装器或 Windows 强制放在系统盘的组件仍可能占用 C 盘；按安装器显示的实际需求判断，不承诺系统盘零写入。不自动清理或搬迁现有文件，不全局重设其他工程的环境变量。

安装 MSVC C++ 桌面工作负载、Windows SDK、Rust MSVC x64 工具链；项目使用固定 pnpm 和 Python 环境。优先 NSIS，MSI 的额外工具与 VBScript 前置条件单独检查。依据：[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)、[Vite requirements](https://vite.dev/guide/)。

## 3. 现有 Codex 目录检查

检查范围为 `A:\codex` 顶层、工程清单文件搜索、相关阅读工程 README 和部分架构文档；没有读取认证文件、私钥、签名备份内容，也没有扫描用户整盘论文。

| 已有目录 | 发现 | 对 Scholar 的处理 |
| --- | --- | --- |
| `文字阅读/KOReader-StudyNotes` | Android KOReader 插件；README 标识 AGPL-3.0-or-later；已有本地摘录、笔记与阅读进度工作流 | 可参考用户习惯；Lua/Android 与目标栈不兼容，不直接复制代码或迁移用户数据 |
| `weiyang` | Kotlin/Gradle Android 工程，有独立架构文档 | 保持独立，不作为 Scholar 基础 |
| `mechanics-visualizer`、`english` | 含 package.json 的现有前端工程 | 本次未发现适合直接沿用的 Tauri 壳；不共用 node_modules 或构建配置 |
| `tools/JLC_EDA-MCP` 等 | 工具服务工程 | 非论文阅读器，排除复用 |
| `work` | 发现迁移记录 | 不作为新工程根目录 |
| `outputs`、`releases`、各类 backup 目录 | 已有产物与备份 | 不覆盖、不整理、不读取敏感备份内容 |

没有发现已有 Scholar 工程，也未发现 `A:\AGENTS.md`、`A:\codex\AGENTS.md`。嵌套其他工程中的 AGENTS.md 不适用于新建 Scholar 目录。本次只在 `A:\codex\Scholar` 创建三份立项文档，不初始化应用或 Git 仓库。

## 4. 竞品仓库审查

### 4.1 仓库身份、维护与 Windows 证据

“Papercut”存在同名项目。本轮同时审查下面两个相关实现；iOS 的 `rajatady/Papercut` 仅用于消歧，不列为 Windows 代码候选。维护状态依据默认分支提交、release 页面与 CI 配置，不能用 stars 或仓库更新时间代替提交活动。

| 仓库 | 默认分支审查快照 | 许可证实读 | 技术、维护与 Windows 证据 | 结论 |
| --- | --- | --- | --- | --- |
| [WangQrkkk/PaperQuay](https://github.com/WangQrkkk/PaperQuay) | `1d65fdbfe0eb7ef33c57cf8b9d87b6afdb5f06bf`；提交 2026-09-02 UTC | LICENSE 为 AGPLv3 文本；package.json 指明 AGPL-3.0-only；另有 TRADEMARKS.md | package 0.1.25；Electron 42、React 18、react-pdf 9.2.1、PDF.js 4.8.69、sql.js、sqlite-vec、Tiptap。release 流程含 Windows x64、NSIS/MSI；页面有 app-v0.1.25（2026-08-11）。距审查约两个月无默认分支提交，尚未归档 | 强工作流参考；壳与目标不同，整体迁移代价高；不复用名称、图标或品牌 |
| [muhannadnouri/papercut.io](https://github.com/muhannadnouri/papercut.io) | `8504bb8b326f4f80514bb23fbd9bf0ae4c57a506`；提交 2026-11-06 UTC | LICENSE.md 为 MIT；THIRD_PARTY_NOTICES 单列第三方条款 | package 1.10.0；Tauri 2、React 19、PDF.js 6.2.108、rusqlite bundled。CI/release 含 windows-2022、MSI、NSIS，页面有 v1.10.0（2026-10-27）。近期有提交；API 元数据表明 issue 功能关闭、PR 限协作者，外部协作能力有限 | 最接近技术栈；优先评估小模块；OCR/TTS/传输等附带功能不进入 Scholar 核心 |
| [OxO-106/Papercut](https://github.com/OxO-106/Papercut) | `144c8f05b7e2bf1150fc8cbc7d1f0a5e8199730c`；提交 2026-10-27 UTC；仓库 pushed_at 为 2026-10-31 | LICENSE 为 MIT，requirements 的依赖需分别审查 | Python 3.12、FastAPI、Docling、PyMuPDF、Ollama/Qwen，原生 JS/CSS PWA。README 有 Windows PowerShell/tray 启动方式；无公开 release，工作流目录请求返回 404。不能因此推断已提供 Windows 原生安装包 | 参考段落定位、解析质量与任务恢复；不引入其服务器、强制模型与重排版阅读主路径 |

本轮是文档、清单与关键源码审查，没有下载执行竞品、运行其测试或核验 GitHub Actions 历史结果。因此表中的 Windows 证据表示“声明／配置存在”，不等于“本机验证通过”。API 的 pushed_at 可受其他分支影响，上表另列实际默认分支提交日期。发行页来自网页检索，可能与实时 API 存在缓存差异；正式抽取代码时重新固定 commit 和文件哈希。

### 4.2 实际读取的源码与复用边界

Tauri Papercut 的以下路径已读取；链接固定到本轮默认分支 commit，实施前复核该 commit 的文件内容与许可证。

| 文件／模块 | 审查发现 | Scholar 决策 |
| --- | --- | --- |
| [src/pdf/pdfJs.ts](https://github.com/muhannadnouri/papercut.io/blob/8504bb8b326f4f80514bb23fbd9bf0ae4c57a506/src/pdf/pdfJs.ts) | PDF worker 本地 URL、延迟加载 display/viewer、稳定错误映射；密码 PDF 被标为不支持 | 优先抽取资源定位与加载适配思路；Scholar 自己实现密码输入及中文错误状态 |
| [src/viewers/pdfBookmark.ts](https://github.com/muhannadnouri/papercut.io/blob/8504bb8b326f4f80514bb23fbd9bf0ae4c57a506/src/viewers/pdfBookmark.ts) | 使用 PDF 页坐标保存／恢复位置，订阅 updateviewarea | 优先评估小型坐标适配函数及相关回归用例；须适配 Scholar 阅读状态契约 |
| [src/viewers/PdfViewer.tsx](https://github.com/muhannadnouri/papercut.io/blob/8504bb8b326f4f80514bb23fbd9bf0ae4c57a506/src/viewers/PdfViewer.tsx) | 复用 PDF.js viewer、文本层、既有 annotation layer；加载本地字体/WASM；与 OCR/TTS 深度耦合 | 参考集成与销毁生命周期，不整文件复制；不能将 annotationMode.ENABLE 视为已具备用户批注编辑器 |
| [document_uploads/store.rs](https://github.com/muhannadnouri/papercut.io/blob/8504bb8b326f4f80514bb23fbd9bf0ae4c57a506/src-tauri/src/document_uploads/store.rs) | rusqlite、WAL、busy timeout、事务迁移与 FTS5；默认 porter/unicode61 | 参考持久化可靠性；Scholar 自建 schema，不复制长篇存储模块；该 tokenizer 不足以解决中文检索 |
| [document_uploads/search.rs](https://github.com/muhannadnouri/papercut.io/blob/8504bb8b326f4f80514bb23fbd9bf0ae4c57a506/src-tauri/src/document_uploads/search.rs) | FTS 检索结合 section/document，部分职责已拆分 | 参考命中证据与定位结构；不移植其拼写、语义搜索和 OCR 耦合 |
| [OxO app/jobs.py](https://github.com/OxO-106/Papercut/blob/144c8f05b7e2bf1150fc8cbc7d1f0a5e8199730c/app/jobs.py) | 未完成任务落盘，服务重启恢复 | 参考恢复语义；Scholar 使用统一 SQLite jobs 与显式取消状态 |
| [OxO app/export.py](https://github.com/OxO-106/Papercut/blob/144c8f05b7e2bf1150fc8cbc7d1f0a5e8199730c/app/export.py) | 使用解析时页矩形通过 PyMuPDF 导出高亮与注释 | 参考坐标与原文关联；第一阶段仅实现 Markdown/JSON 导出，PDF 回写留待后续 |

底层直接复用 PDF.js 的 display/viewer、文本层、目录 API、查找能力，而不是自造 PDF 渲染内核。Scholar 负责领域逻辑、UI、SQLite 数据与注释叠加。每个实际复制的小模块都必须记录仓库、commit、原路径、作者/许可证、修改点和验证结果，保留版权与 LICENSE/NOTICE；MIT 不覆盖项目附带的全部第三方资产。

### 4.3 许可证与开源路径

| 组件 | 当前核查／计划 | 工程处置 |
| --- | --- | --- |
| PaperQuay | AGPL-3.0-only；品牌另有限制 | 本轮不复制实现。未来如采用代码，先做逐文件与衍生作品义务审查；Scholar 使用自己的品牌 |
| Tauri Papercut / OxO Papercut | 项目代码 MIT | 可作为小模块候选；保留版权，独立审查字体、图标、模型和传递依赖 |
| PDF.js | 主许可证 Apache-2.0 | 分发许可证与适用 NOTICE；不能假设所有附带资源都是 Apache，Papercut notice 已列出一个 MPL-2.0 SVG |
| PyMuPDF / MuPDF | 官方文档确认 AGPL 与商业许可两条路径 | **建议 Scholar 首发采用 AGPL-3.0-only 路线**，保留通知、构建脚本并提供对应源代码；随包 Sidecar 不能被当作自动豁免许可证的边界 |
| MinerU | 本次 master LICENSE.md 是 Apache-2.0 基础加附加条款 | 不标作纯 Apache-2.0。包含商业规模阈值及在线服务署名要求；后续按固定版本复核代码、模型权重和依赖后再接入 |
| Tauri / React / Rust crates / SQLite / Python | 每个锁定版本及二进制重分发条款仍需在实施中生成清单 | 初步按常见 MIT/Apache、SQLite public domain、Python PSF 路线规划，不以此替代 SBOM 和传递依赖审计 |

上述是工程许可选型建议，不是对任意商业组合的法律结论。如果用户希望更宽松的 Scholar 项目许可证，应在打包 PyMuPDF 前改选商业授权或替代解析实现；不能一边默认携带 AGPL 依赖一边承诺整包无条件 MIT。最终许可证在确认方案时定案。MinerU 可选扩展分发前单独审查兼容性，不默认与 AGPL 发行包合并。

依据：[PaperQuay LICENSE](https://github.com/WangQrkkk/PaperQuay/blob/main/LICENSE)、[package](https://github.com/WangQrkkk/PaperQuay/blob/main/package.json)、[商标说明](https://github.com/WangQrkkk/PaperQuay/blob/main/TRADEMARKS.md)、[Papercut MIT](https://github.com/muhannadnouri/papercut.io/blob/main/LICENSE.md)、[第三方 notices](https://github.com/muhannadnouri/papercut.io/blob/main/THIRD_PARTY_NOTICES.md)、[OxO MIT](https://github.com/OxO-106/Papercut/blob/main/LICENSE)、[PyMuPDF 官方许可](https://pymupdf.readthedocs.io/en/latest/about.html)、[MinerU 实际许可证](https://github.com/opendatalab/MinerU/blob/master/LICENSE.md)。

## 5. 技术选型对比与 ADR

| 决策 | 候选比较 | 建议 |
| --- | --- | --- |
| 桌面壳 | Tauri 2 复用 WebView2、Rust 边界清晰，但需 MSVC/SDK；Electron 生态成熟但附带 Chromium/Node；WinUI/WPF 更原生但 React/PDF.js 集成工作明显增加 | Tauri 2，符合指定方向；不从 PaperQuay Electron 整体迁移 |
| PDF UI | 直接 PDF.js viewer primitives 可复用查找、文本层与渲染调度；React-PDF 包装便捷但专业阅读仍需额外能力；完整 iframe viewer 集成快但状态与批注跨边界控制复杂 | 自建轻薄 React 适配层，内部复用 PDF.js display/viewer，不依赖未封装的深层私有对象 |
| 解析 | PDF.js 文本足够基础搜索但复杂阅读顺序有限；PyMuPDF 提供页/块/字坐标；MinerU 复杂版面与公式能力更强但资源和许可证复杂 | PDF.js 保证立即可读，PyMuPDF 后台解析，MinerU 可选 |
| 数据层 | rusqlite 可将事务和文件一致性放在 Rust；Tauri SQL 插件便捷但不应让前端任意写 SQL；sql.js 需要额外处理 WASM 数据落盘 | Rust Repository + bundled SQLite；前端只能调用领域命令 |
| 搜索 | FTS5 本地快速；Pagefind 适合静态站点；向量数据库增加模型与索引成本 | FTS5，第一阶段不引入向量检索、Pagefind 或 embedding 模型 |
| Python 通信 | stdio 协议无需常驻端口；localhost HTTP 便于调试但引入端口/鉴权/防火墙；直接嵌入 Python 增加 Rust ABI 和发行复杂度 | Rust 管理子进程，JSON Lines 经 stdio，结构化错误与取消 |
| 状态管理 | React 局部状态 + 小型 store 足够；大型全局状态框架会增加同步路径 | 组件局部状态 + Zustand 候选；SQLite 为持久化事实来源 |
| UI 基础 | CSS tokens + 可访问无样式组件可控制密度；直接套用管理后台组件库容易变成表单后台 | CSS variables、轻量 primitives；图标/字体逐项许可，不引入重型主题套件 |

版本策略：Tauri 固定 2.x，React 19.x、TypeScript、Vite 采用同批兼容稳定版并锁文件；不直接复制竞品的所有版本范围。PDF.js 官网在本次读取时列出稳定版 v6.5.438，仅作为候选，不视为已通过 WebView2/Node/worker 测试。Rust toolchain、pnpm、Python 和 Sidecar 依赖均显式固定。精确补丁版在第一阶段技术验证通过后记录至 lockfile；本轮不生成虚假的已验证锁定版本。依据：[PDF.js layers/发行说明](https://mozilla.github.io/pdf.js/getting_started/)。

## 6. 模块边界与数据流

```mermaid
flowchart TD
    UI[React 工作站界面] --> Bridge[类型化领域命令桥]
    UI --> Reader[PDF.js 阅读适配层]
    Reader --> Assets[随包 Worker / CMaps / 字体 / WASM]
    Reader --> LocalPDF[受限本地 PDF 协议]
    Bridge --> Core[Rust Application Services]
    Core --> Repo[Repository / 迁移 / FTS5]
    Repo --> DB[(本地 SQLite)]
    Core --> Vault[本地文献库 / 原件 / 导出]
    Core --> Jobs[任务与取消管理]
    Jobs --> Parser[按需 Python Sidecar / PyMuPDF]
    Jobs -. 二期 .-> Router[独立 ModelRouter]
    Router -. 用户触发 .-> Providers[学校 API / 本地模型 / 云提供商]
```

前端没有通用 shell、数据库 SQL、任意路径访问或凭据读取能力。Rust 通过 paper_id 查找被管理的文件，用 capability 限定的资源协议向阅读器提供字节；路径不作为前端随意可读的入口。大 PDF 优先验证支持范围读取的本地协议，避免反复通过 invoke 传输 base64 全文。协议须验证 URL 解码、目录穿越、Windows junction/reparse point 及 Range 边界。

第一阶段 Rust services：LibraryService、AnnotationService、ReadingStateService、SearchService、ExportService、JobService、ParserSupervisor。ModelRouter 及 ProviderAdapter 仅定义契约和不支持状态，不启动网络客户端。

### 6.1 导入、阅读与恢复

1. 用户经文件选择或拖放明确选择 PDF；不做启动整盘扫描。Rust 校验文件类型、PDF 文件头、大小、可读性和剩余空间。
2. 将原件流式复制到文献库同卷 staging，计算 SHA-256；重复哈希复用已有条目并提示。不移动或覆盖来源文件。
3. 完成文件 flush 后同卷原子重命名到内容寻址路径，再用 DB 事务建立 paper/attachment/导入状态。文件系统与 SQLite 不能共享事务，依靠 import journal、幂等重试与启动 reconcile 修复中断，不假装跨介质原子提交。
4. PDF.js 优先打开原始副本；页数、目录、文本与封面按需加载。PyMuPDF 后台提取块/坐标，逐页提交可恢复结果。解析失败时仍允许原版阅读与有文本页面的选择。
5. 文本、元数据、注释与 FTS 在受控事务中更新。索引可由原始本地文本重建；不在启动时重建整个库。
6. 阅读进度节流保存，失焦/切换文献/正常退出时 flush；异常进程终止允许最多丢失最近约 1 秒位置。用户批注只有 DB commit 成功后显示“已保存”。

扫描 PDF 仍可阅读，但无 OCR 时不能选择不存在的文字；提供页级笔记与“此页没有可选择文字”。不得自动调用云 OCR。第一阶段不承诺表格/公式结构识别或无目录 PDF 的 AI 目录重建。

### 6.2 存储位置与数据库草案

推荐默认文献库为 `%LOCALAPPDATA%\Scholar\Library`，首次可在导入前选择其他本地目录；本机 C 盘空间不足时必须引导选择有足够空间的库。应用配置在独立 `%LOCALAPPDATA%\Scholar`，不放在安装目录或源码目录。第一阶段库迁移通过关闭应用后的备份/恢复流程，不承诺在线无停机搬库。

```text
Library/
  scholar.sqlite                 # 事务数据与迁移版本，WAL/SHM 由 SQLite 管理
  papers/<sha256>/original.pdf    # 不可变原件副本
  derived/<sha256>/<parser-id>/   # 可重建块/预览资产
  cache/                         # 可清理的缩略图等，采用容量上限
  staging/                       # 未完成导入，恢复后清理
  backups/                       # 保留策略明确的本地备份
  exports/                       # 仅用户主动导出时生成
```

| 表／索引 | 核心字段与约束 |
| --- | --- |
| schema_migrations | version、checksum、applied_at；迁移前可恢复备份，禁止失败后创建空库掩盖问题 |
| papers | id UUID、title、authors_json、year、doi nullable、status、created_at、updated_at、deleted_at |
| attachments | id、paper_id、sha256 UNIQUE、relative_path、byte_size、page_count、import_state；MVP 每篇一个原版 PDF |
| collections / paper_collections / tags / paper_tags | 显式外键与联合唯一约束；集合不等于磁盘文件夹 |
| pages / text_blocks | attachment_id、page_index、page_label、width_pt、height_pt、rotation、block_id、reading_order、text、quads_json、parser_version |
| annotations | id、attachment_id、page_index、kind、color、quads_json、quote_exact、quote_prefix/suffix、body_markdown、revision、timestamps；跨页选区一条用户操作拆为共享 group_id 的页锚点 |
| reading_state | attachment_id UNIQUE、page_index、PDF 坐标、zoom_mode/value、rotation、last_opened_at |
| jobs | id、kind、input_hash、state、stage、completed_units、total_units nullable、attempt、cancel_requested、error_code、timestamps |
| settings | 主题/窗口/库路径等非秘密配置；凭据只存系统引用 |
| FTS5 | 元数据、原文块、笔记三个可按来源过滤的索引；携带 paper/page/block 定位，删除同步更新 |
| 二期 ai_cache / conversations / messages | 二期迁移新增，不在第一阶段写入空聊天或示例 AI 结果 |

Rust 单写入队列、短事务、foreign_keys=ON、WAL 与 busy_timeout；后台解析不能持有长写锁。所有 SQL 参数绑定；FTS 查询表达式经解析和转义，不直接拼接原始用户输入。云盘/网络盘上的活动 WAL 数据库不列为支持目标。

备份使用 SQLite backup API 或经检查点的一致性快照，再打包必要原件及清单；不能只复制正在写入的 `.sqlite`。第一阶段至少提供完整 JSON 导出和备份恢复说明；自动备份保留最近 3 份数据库快照，迁移前额外保留一份。数据库快照不等于完整论文库备份，界面与文档应明确区别。

### 6.3 注释坐标与 PDF 阅读实现

采用 PDF.js 文本层负责选择，canvas 负责原版页面，独立 Scholar 注释层负责用户高亮与笔记交互。既有 PDF annotation layer 用于显示原文件批注，不与 Scholar 新增注释混为一个事实来源。

数据库统一存储未旋转 PDF 页面坐标，单位 point，页索引从 0 开始，显示页码从 1 开始；页标签如 roman numeral 单独保存。使用 PDF.js viewport 正反变换与 PDF.js/PyMuPDF 坐标适配器处理 CropBox、MediaBox、旋转和非零页原点，禁止只以屏幕像素存位置。双栏选择保存多个 quad 而不是一块覆盖整页的大矩形。quote/context/hash 用于修复诊断，不能在 PDF 被替换后静默将批注贴到疑似新位置。

原版 PDF 在深色 UI 中默认保持原色；不通过全局 invert 滤镜改变图片、图表和高亮。第一阶段修改仅进入 SQLite 与 Markdown/JSON，原件保持不变。可编辑导出 PDF 和外部 PDF 批注往返同步为后续独立需求。

### 6.4 FTS5 与英中检索

英文正文采用 unicode61，词干策略在语料验证后决定；中英文混合不能照搬 Papercut 的 porter。中文方案优先在 Rust 提供稳定分词后写入独立 unicode61 FTS 字段，并保存原文映射。选定分词库和字典需记录许可证、版本及包体预算。

第一阶段验证单字、两字词、混排、连字符断词与公式附近文字；原文按 NFC 等确定性规则规范化，并保留原始文本用于摘录。中文短词可使用受限范围 LIKE 回退。trigram 可作为子串检索候选，但少于 3 字符的查询需要其他路径，不能宣称自动解决所有中文搜索。结果摘要与页定位必须来自本地证据，扫描页标识“未建立文字索引”。依据：[SQLite FTS5 官方文档](https://www.sqlite.org/fts5.html)。

### 6.5 Sidecar 与二期接口契约

第一阶段 Sidecar 随标准包分发、按任务启动，不要求用户安装 Python。推荐 onedir 冻结／独立运行时目录，避免 onefile 每次自解压拖慢首个任务；具体工具及重分发清单在打包验证后锁定。二进制按 Tauri externalBin 与 target triple 管理，Rust 直接启动固定可执行文件，无用户 shell 命令拼接。依据：[Tauri sidecar](https://v2.tauri.app/develop/sidecar/)。

stdio 协议消息包含 protocol_version、job_id、request_id、method、params；响应为 progress/result/error。stdout 只输出协议，stderr 写脱敏诊断；有大小上限、超时、并发上限和背压。取消先发协作信号，超时由 Rust 终止整个子进程树，清理未提交输出；已成功提交的页可用于显式重试。Sidecar 不写主 SQLite，结果经 Rust 校验后入库。

| 二期契约 | 输入／输出与边界 |
| --- | --- |
| DocumentParser | parse(local_document_id, options, cancel) → 有版本的块、页锚点、资源与质量状态；PyMuPDF/MinerU adapter 互换 |
| TranslationService | translate(block_refs, language_pair, glossary_revision, route, cancel) → 双语段落及原文锚点 |
| PaperQA / FormulaExplanation | 显式原文选区或检索块 → 回答、页码与 block_id 引用、无证据状态 |
| ReadingReport / Comparison | 明确文献集合、任务范围 → 可追溯段落、报告与比较项；按文档 hash 失效缓存 |
| ModelRouter | resolve(task_kind, policy, capabilities) → ProviderAdapter；业务层不写厂商模型名 |
| ProviderAdapter | list_models / capabilities / stream / cancel；覆盖文本、视觉、结构化输出、context 限制与计费元数据 |
| SchoolApiAdapter | 明确学校 endpoint、鉴权与配额；不假设都兼容同一种协议 |
| LocalModelAdapter | 用户配置本机地址/进程；不可用时如实报错，不自动转发至云 |
| WorkflowAdapter | Codex 等外部工作流；默认 unavailable/unverified，独立于 API provider |

AI 任务状态为 queued → running → succeeded / failed / canceled；崩溃中的 running 标为 interrupted，由用户决定重试。重试使用新 attempt 与同一逻辑任务键，防止重复结果。取消标记先于异步结果提交，迟到结果不得覆盖 canceled。云取消只能尽力中断本地请求，不能保证提供商不再计费。

缓存键至少含文档 hash、块 hash、任务类型、prompt/schema 版本、源/目标语言、模型与 provider 标识、参数及词表版本。缓存仅本地保存，可按文献清除。失败鉴权不重试；429/暂时服务错误有上限退避；不自动切换到不同云提供商。

**Codex 订阅接入：未测试，不宣称支持。** 第一阶段没有登录按钮或接入承诺。后续须确认官方允许的接入机制，再分别验证 Windows 可用性、鉴权、订阅权益、任务取消和数据边界；不得读取或复制用户 Codex 认证文件，也不得将订阅等同于通用模型 API 额度。

## 7. 隐私、凭据与离线边界

默认无遥测、无云同步、无自动上传、无后台模型请求。字体、PDF worker、CMaps、标准字体、WASM 和图标均随包提供，不使用 CDN。启动不得等待 DNS、登录、更新、模型列表或 Python 健康检查。

第一阶段不存 API 密钥。二期通过 Windows Credential Manager 或经验证的 DPAPI 后端保存秘密，只将 credential_ref 持久化；前端收到连接状态而非明文凭据，不用 localStorage/JSON/.env 保存生产秘密。删除配置应清除系统凭据；JSON、Markdown、日志与诊断包排除密钥、访问令牌和认证文件。

云处理必须由用户点击明确触发；提交前展示提供商、目的地、任务、将发送选区/段落/图片还是全文、缓存与保留提示。授权绑定本次范围；云失败不能自动上传更多上下文，离线队列不能在联网后静默补传。第一阶段的“在线协同”仅保留这些边界，不等于多人同步或云笔记库。

生产 CSP 最小化，禁止远程脚本和 PDF 内脚本；默认禁用 PDF actions/launch/任意远程资源。外链交给受限系统 opener，只允许明确安全协议并显示目的地。HTML/Markdown 需转义和清洗；未来模型输出按不可信文档处理，不能直接触发 Rust 工具或自动上传。

本地保存不代表文件已加密。MVP 依赖用户 Windows 账户权限和系统磁盘保护；不宣称 SQLite/PDF 全盘加密。卸载默认保留文献库，删除数据必须单独明确执行。未来开源仓库排除 Library、数据库、PDF、导出、日志、凭据、签名材料和本地配置；样本仅使用获准重分发的文档。

## 8. 目录结构（计划，尚未生成代码）

```text
Scholar/
  ARCHITECTURE.md
  ROADMAP.md
  UI_SPEC.md
  package.json / pnpm-lock.yaml
  src/
    app/                         # 窗口、启动编排、快捷键、路由
    features/
      library/ reader/ annotations/ search/ export/ settings/
    components/                  # 可访问基础组件与布局
    platform/                    # 类型化 Tauri bridge，隔离浏览器测试适配
    contracts/                   # 与 Rust/Sidecar 共享的版本化 DTO
    theme/                       # tokens、浅深色、动效
  public/pdfjs/                  # 同版本 CMaps/标准字体/WASM，本地资源
  src-tauri/
    Cargo.toml / Cargo.lock / tauri.conf.json
    capabilities/                # 每窗口最小权限
    src/
      commands/ services/ domain/ repositories/ security/
      db/migrations/             # 版本化、不可变迁移
      jobs/ parsing/ providers/  # providers 仅二期契约
    binaries/                    # 构建生成的目标架构 Sidecar，不提交大二进制
  sidecars/parser/
    pyproject.toml / dependency lockfile
    scholar_parser/               # PyMuPDF adapter 与 stdio 协议
  tests/
    fixtures/                    # 许可明确的小样本与清单
    integration/ e2e/ security/   # 含真实 Windows 壳与离线测试
  scripts/                       # 环境诊断、打包、资源校验、体积报告
  docs/                          # ADR、协议、验收记录、复用来源
  licenses/                      # 第三方许可与 notices
  .github/workflows/             # 确认后再建立 Windows 构建和检查
  .gitignore / LICENSE / THIRD_PARTY_NOTICES.md
```

代码目录尽量保持单工程；暂不采用多包 monorepo、独立服务部署或微服务。用户文献库永不放进上述源码树。

## 9. 依赖体积与安装包组成

**下表是容量规划，不是 Scholar 实测包体。** 除明确标为上游文件数据/官方参考外，其余为待验证估算；压缩方式、PDF.js 资产范围、PyMuPDF 版本、Python 冻结工具和运行时都会改变结果。单位 MB 为十进制近似；开发磁盘预算用 GiB。

| 组成 | 压缩分发预算 | 说明 |
| --- | --- | --- |
| Scholar Rust exe + SQLite + UI/PDF.js 本地资源 + notices | 20–50 MB | 预算估算，含 React 与必要 CMaps/WASM/字体，不含 Python/WebView2 |
| Python 运行时 + PyMuPDF Sidecar | 70–150 MB 增量 | 估算，需审查 PyMuPDF 可选布局/ONNX 等依赖；不自动包含 OCR、Docling 或 CUDA |
| PyMuPDF 上游单个 Windows wheel | **63.0 MB，上游文件数据** | 本次 PyPI 页面列 `pymupdf-2.1-cp311-abi3-win_amd64.whl`；这不是 Sidecar 大小，也不是最终锁定版本 |
| WebView2 Evergreen 离线安装器 | 官方文档约 +127 MB；预算预留 +120–170 MB | 不重复安装已满足版本的 runtime；实际下载版本另计 SHA-256 |
| WebView2 fixed runtime | 官方文档约 +180 MB | 本期不选；否则需自行及时维护安全更新 |
| MinerU 及模型 | 可选环境预留 2–10+ GB，待选 tier 实测 | 后端、模型和加速栈不同，不能给一个确定包体；不随核心包分发 |
| 本地 LLM / embedding / OCR | 第一阶段 0 MB | 二期用户另行选择；模型可从数 GB 到数十 GB，不在默认预算内 |

依据：[PyMuPDF 官方 PyPI 文件](https://pypi.org/project/pymupdf/#files)、[Tauri Windows 安装器](https://v2.tauri.app/distribute/windows-installer/)、[MinerU 当前部署说明](https://github.com/opendatalab/MinerU)。PyMuPDF 最新版本有 API/依赖变化风险，不为追求版本号直接升级。

建议提供两个 NSIS x64 发行变体，功能一致：

| 变体 | 预计安装程序 | 适用条件 |
| --- | --- | --- |
| Standard | 90–200 MB | 带 Python/PyMuPDF；使用已有 WebView2，缺失时允许在线安装 runtime；不能称为完整离线安装包 |
| Offline | 210–370 MB | Standard 组成 + WebView2 offlineInstaller；须在无网络且无预装 runtime 的干净 VM 实测首次安装、启动、阅读 |

估算安装后 Scholar 自有文件 200–500 MB，另需共享 WebView2 运行时空间；论文、索引、缓存和备份另计。安装临时空间至少预留 1–2 GB，须实测峰值。首次版本可能调整预算，不能将“安装程序压缩大小”当作“磁盘占用”。开发环境另预算 MSVC/SDK 8–15 GiB、Rust/registry/target 8–20 GiB、前端与 Python 环境 2–5 GiB，均为规划区间、存在重叠和增长。

包内应有 Scholar.exe、前端本地 assets、PDF.js worker/资源、Parser Sidecar 与 Python/PyMuPDF 运行时、许可证和 notices、必要的卸载资源；不包含 Rust、MSVC、Node、npm、完整开发虚拟环境、CUDA、模型权重、用户论文、凭据和示例私人数据。代码签名与更新签名分开处理，密钥只在受控签名环境；首个公开版签名状态必须如实标注。自动更新不是离线启动前置条件。

## 10. 主要风险与验证门槛

| 风险 | 等级 | 缓解／验证 |
| --- | --- | --- |
| C 盘不足、缺 Rust/MSVC/SDK | 阻塞 | 先解决空间与工具链；不在本轮自动安装或清理 |
| PyMuPDF/上游代码/模型许可证组合 | 高 | 固定依赖、明确 AGPL 路线、逐文件 notices、SBOM；MinerU 独立审查 |
| PDF 文本层与旋转/CropBox 下高亮错位 | 高 | 双栏、多页、旋转和 100/125/150/200% DPI 的坐标往返与截图验证 |
| PDF.js 升级破坏 viewer 或 worker | 高 | 封装 adapter；主包/worker/资产同版本；WebView2 真机回归 |
| 恶意/损坏 PDF、内存耗尽 | 高 | 资源上限、懒加载、解析独立进程、超时；无脚本/无通用执行；明确非完整 OS 沙箱 |
| 中断导入造成文件与数据库不一致 | 高 | staging/journal/reconcile、注入中断、磁盘满与权限失败验证 |
| WAL/迁移/备份数据丢失 | 高 | 单写入、事务、backup API、迁移前快照、失败不重置、恢复演练 |
| Sidecar 打包、杀毒误报、超时退出 | 高 | onedir、目标架构固定、进程树清理、Defender/干净系统实测 |
| 中文搜索质量与短词性能 | 中高 | 中英分词对照语料、短词回退、页证据验证，不直接沿用 porter |
| 原生桌面验证被浏览器测试替代 | 高 | Windows 安装包上实际验证文件选择、拖放、协议、DPI、离线、升级 |
| 大文件/大量文献卡顿 | 中高 | 有界 PDF 渲染缓存、列表虚拟化、后台索引、性能基线与内存报告 |
| 竞品维护依赖单一作者 | 中 | 只抽小模块并本地维护，不把竞品当作运行依赖 |
| 云处理或日志泄露论文/秘密 | 高（二期） | 默认无网络、任务范围授权、凭据系统存储、脱敏与外发观测 |
| Codex 权益与接入机制不确定 | 未验证（二期） | 默认关闭；取得官方机制并实测后再改变支持声明 |
| GitHub 公开发行与签名 | 中 | 公开前做凭据/论文/版权检查，发布用户确认后执行 |

下一步任务及每项验收标准见 [ROADMAP.md](ROADMAP.md)，界面布局和真实加载语义见 [UI_SPEC.md](UI_SPEC.md)。本文件中的方案须用户确认后才进入正式编码。

## 已实现补充：桌面外框与永久删除（2026-11-09）

前端 WindowChrome 通过受 main 窗口权限约束的 Tauri Window API 控制最小化、最大化、拖动和关闭。没有新增浏览器通用文件系统、Shell 或网络权限。关闭仍经过未保存批注检查和阅读进度提交。

`purge_papers(ids)` 仅接受回收站中的记录。与解析任务注册共用 jobs 锁，存在解析任务时拒绝删除；SQLite IMMEDIATE 事务保证删除前校验整组目标。文件先从 `Library/papers/<sha>` 移到同卷 `Library/.purge/<uuid>/<sha>`，同步写入日志后再提交 SQL 删除。FK 级联移除批注、页索引和阅读记录；FTS5 行显式删除。提交后移除暂存副本，启动时根据数据库记录恢复未提交的移动或继续清理已提交副本。绝对路径边界、SHA 与符号链接/Windows reparse point 均在移动与递归清理前检查。文件占用会保留日志供重试；不读取或删除导入来源文件。

删除是应用层永久删除，不承诺物理安全擦除，也不会删除用户另存的导出、数据库快照或系统备份。回收站修订本身不改变原有 schema；后续选段功能将迁移到 schema 2。

## 已实现补充：选段 ModelRouter（2026-11-09）

实现位于 `src-tauri/src/ai.rs`、`credentials.rs`、`src/components/AiPanel.tsx` 与 `ModelSettings.tsx`。Rust router 管理路由、取消、结果校验和缓存；第一个适配器是可配置 Chat Completions 协议，不写死服务商或模型名。现阶段本机模型亦通过该兼容协议接入，没有自动下载模型或接入学校认证/Codex 订阅。

- 选段在本机携带文献 SHA、0 基页码、PDF 坐标和原文。编号由文献、页码、原文与约 2 pt 的位置区间派生；精确矩形独立保存用于原文标记。缓存身份不依赖易受缩放影响的原始浮点矩形。
- 请求只包含选段编号和文字；客户端固定显示并校验预期 endpoint / model，配置变化要求重新确认。后台允许 HTTPS，以及仅限回环的 HTTP；禁止 URL 内认证/查询参数、跨址重定向和自动代理。证书使用 Windows 系统信任。当前没有代理设置界面。
- 提示词单独保存于 `src-tauri/prompts/selection-*.txt`，版本 `selection-v1`。原文作为 JSON 数据传入，区分翻译与总结输出 schema。提示约束不是语义正确保证。
- 校验翻译完整编号集合、重复/未知编号、空内容、长度、数字、部分常用单位及引用；总结每条至少一个可在对应选段中匹配的连续引文。结构和证据错误不入库；数字和术语差异可保存但明确标记待核对。
- HTTP 超时 120 s，响应上限 1 MiB，取消通过 CancellationToken 丢弃网络 future，错误不包含服务响应正文或密钥。取消先于注册的竞态有预取消记录；应用退出取消全部模型任务。远程服务可能仍继续计算，不能承诺取消计费。
- schema 1 → 2 先做 SQLite 一致性快照，再事务创建 `ai_results` 与缓存/文献索引。结果 FK 级联删除，存储来源、模型、提示版本、原始输出、校验提示及可选本地修订。缓存包含模型配置、任务种类、提示版本和选段身份；重新生成创建新的 UUID，历史修订不被覆盖。
- 凭据单独以 DPAPI 当前用户密文保存在本地 settings；JS 只得到 has_credential。没有把密钥写入模型消息、结果、浏览器存储或导出。数据库备份仍含受 Windows 账户保护的密文，因此更换电脑/账户需要重填密钥。
- Markdown / JSON 导出包含该文献已保存的 AI 结果，JSON 保留原始/修订双版本；主进程没有暴露通用 SQL、Shell 或任意 HTTP 命令给前端，CSP 不增加云地址白名单。

协议设计参考：[DeepSeek JSON Output](https://api-docs.deepseek.com/guides/json_mode/)、[Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/)；凭据保护参考：[Microsoft CryptProtectData](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata)。引用这些协议文档不表示已验证对应厂商服务或获得订阅访问能力。

## Codex CLI 适配器与服务预设

Provider 新增有默认值的 transport/codex_path，不改变 schema 2；已有 API 配置默认 chat_completions。Codex 使用专用 codex://local 标识并按远程处理，仍要求用户明确发送选段。主进程只执行独立进程，不把 API 密钥交给 Codex，不打开 auth.json；先只读检查 ChatGPT 登录，再约束该次调用的认证方式，避免误用 API Key。工作目录为本地库内空的 codex-work，CLI 临时会话、忽略用户配置、禁用工具/MCP/插件/钩子/多代理；JSONL 单事件限制 1 MiB、总输出 4 MiB、120 秒超时、CancellationToken 与 Windows Job Object 管理生命周期。

Codex、API、缓存、原文锚点和校验器共享同一路由入口；只接受完整成功的最终 agent message，工具操作结果拒绝保存。该功能不是 OAuth token 转发或 app-server，不应照搬 app-server token 文档的凭据流程。Windows 用户自己在 Codex 中登录，Scholar 只检测结果；官方非交互机制见 [Codex 非交互模式](https://learn.chatgpt.com/docs/non-interactive-mode)。API 预设参考 [DeepSeek 首次调用](https://api-docs.deepseek.com/guides/codex) 与 [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)。

## 阅读交互偏好（2026-11-11）

本轮不改变 Rust 路由、模型适配器、数据库 schema 或凭据存储。`readingPreferences.ts` 在本机 WebView localStorage 保存常用 provider ID，以及最多 24 个用户明确选择的快捷处理路由键（provider ID + transport + endpoint + model），不保存密钥。存储不可用或数据无效时按未授权处理。

前端每个选段操作有唯一 nonce，记住路由后仅由用户点击翻译/总结入口触发一次请求；单纯划选、打开历史、切换模型不会自动发送。后端继续核对预期 endpoint/model 并校验范围、编号与证据。请求取消、缓存、修订与 FK 数据清理沿用已有机制。
