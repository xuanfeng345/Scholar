# Scholar 产品升级与体验设计

Scholar 面向理工科科研人员。基础包保持轻量、本地优先、完全开源，支持离线阅读和自带模型。现有架构、双 PDF、文献批注和研究档案作为迭代基础。真机、真实论文和真实模型的记录分别进入验收矩阵，每一阶段以适用的真实流程验收完成为进入下一阶段的条件。

## 体验与发布验收

| 范围 | 设计与验收 |
| --- | --- |
| 品牌 | 从独立字标提炼图标。在 Windows 任务栏、标题栏、安装器和启动画面核对不同尺寸、缩放和主题。默认浅色，深色可选。统一字形、颜色、间距和控件状态。借鉴参考软件的密度、动效节制和操作反馈，图形与界面自行设计。 |
| 首次启动 | 欢迎 → 语言及主题 → 文献库 → Zotero → 模型 → 交互阅读教程。后四项中用户可采用默认文献库并跳过连接与教程。配置可在设置重开，取消连接不阻塞离线工作区。用全新库和已有库分别验证，教程使用明确标识的示例论文。 |
| 日常启动 | 浅色为新用户默认。使用同一个初始化检查点驱动字标填充与进度条。短启动直接进入工作区，慢启动显示居中字标。真实错误提供重试，减少动态效果时取消过渡。检查冷/热启动、慢盘、锁占用、错误恢复、深色偏好和首次绘制。 |
| 日常工作区 | 读 PDF 和解析按需进行。文献列表进入分页与虚拟化前，先建立真实大库基线。核对滚动、搜索、选中项、键盘焦点和库切换。耗时任务展示真实进度、取消和可复用结果。以高分辨率和低性能桌面核对空白帧、布局跳动与离线缓存。 |
| 正式更新 | 安装版使用已配置正式渠道和固定签名公钥的更新流程。先后台下载并校验签名，再显示版本并由用户确认安装。允许手动检查及关闭自动检查。安装前验证快照可读并保留恢复所需旧版本。便携版按整个版本目录准备新程序，保留文献库与旧版本供回退。覆盖断网、签名错误、不同渠道、占用、升级中断和迁移后的恢复。签名密钥、正式地址及恢复演练齐备后启用。 [Tauri 更新器](https://v2.tauri.app/plugin/updater/) |

首次启动的视觉改版采用居中的单任务卡片。欢迎页让大标题和原创干涉波场插图成为焦点，后续页面沿用固定的操作位置，并以可交互预览说明主题和双语阅读。欢迎页插图可用 `scripts/render-welcome-art.py` 复现。参考页面见 [Apple Mac](https://www.apple.com/mac/)、[Microsoft Windows 11](https://www.microsoft.com/en-us/windows/windows-11)、[Linear](https://linear.app/) 和 [Notion](https://www.notion.com/product)。

## 补充依赖审查

双 PDF 的 PaperLab、Interline、ParaRead、Z-Transplit、BabelDOC 和 PDFMathTranslate-next 检查见 [双 PDF 技术方案](DUAL_PDF_UPGRADE.md)。本次补充以下项目。

| 项目 | 审查结论 |
| --- | --- |
| MinerU | 上游现行主分支使用基于 Apache 2.0 增加条件的 MinerU Open Source License，依运行模式引入不同推理后端。作为用户可选解析模块候选，确定版本后逐项核对许可及权重，再验证 CPU/GPU、安装体积与页坐标。 [源码与许可证](https://github.com/opendatalab/MinerU#license-information) |
| Docling | 代码为 MIT，权重另有许可。候选用途是结构化表格、公式、阅读顺序和 OCR。通过现有解析接口试验，单独测量 Windows 首次下载和离线重开。 [源码与许可证](https://github.com/docling-project/docling#license) |
| PaperQA2 | Apache-2.0。参考科学问答检索、证据引用和评测。代码级候选先定位检索与评估接口并检验依赖，核心证据继续走 Scholar 本地服务。 [源码与许可证](https://github.com/Future-House/paper-qa) |
| Better BibTeX | MIT。参考稳定引用键、冲突处理和 BibTeX/BibLaTeX 往返行为。以 Zotero 实际导出做兼容试验，逐个源文件评估是否复用。 [源码及功能](https://github.com/retorquere/zotero-better-bibtex) · [许可证](https://github.com/retorquere/zotero-better-bibtex/blob/master/LICENSE) |

引入前固定发行版或提交，按文件核对许可、署名、依赖图、模型和字体分发权、冷启动和安装体积。外部模型通过可选 Scholar Connect 负责联网检索与综合分析，Scholar 管理文献、原文证据和授权后的研究成果写入。

## 当前顺序

1. 完成双 PDF 阶段。延续共享翻译缓存、段落定位和独立 PDF，补句级联动、术语与跨段上下文，并跑复杂版式矩阵。
2. 完成证据核验、公式推导、实验数据提取和可追溯的多论文/CSV 对比图表。
3. 完成 Zotero 与 BibTeX/RIS 往返、整库备份恢复、Scholar Connect 与真实客户端协同。
4. 按上方验收表完善体验和发布。品牌、首次引导、列表性能和自动更新分别验收，安装与便携版分别测试。维护源码记录、许可证清单、演示与公开验收材料。

日常启动作为共享基础随当前阶段回归。仓库尚无已确认字标的可用源文件，填充动效暂用本机字体排出的 Scholar 字样。首次设置已提供 Windows 便携预览，语言切换和自选文献库存放位置仍待实现。签名更新有独立发布门槛。
