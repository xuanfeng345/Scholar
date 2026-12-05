# Zotero 只读集成与后续回写设计

2026-11-19 附件实机验收：在隔离的 Zotero 10.0.8 和 Scholar 测试库中，用《Attention Is All You Need》验证通过。Scholar 从 Zotero 列表刷新并原位打开 PDF，本地保存下划线和笔记。关闭测试 Zotero、重新加载 Scholar 后，从缓存条目打开同一附件，原文和两种标记均可读。Scholar 未创建 PDF 副本，Zotero 附件的 SHA-256 一致。此次使用扫描范围明确的公开样本，真实库切换和嵌套集合仍沿用已有协议测试结果。实际记录在 `.build/qa/zotero-attachment-result.json`。

2026-11-18 实机补充：已安装并运行签名有效的 Zotero 10.0.8。先验证真实 403 的 `disabled` 指引；用户开启后，Scholar Rust 后端连接实际 API v3 / schema 44，确认 server ID、只读同步、本地缓存与连续增量刷新。实际个人库返回 0 文献、0 集合，所以这只证明空库连接/刷新，非空文献、集合、附件和库切换仍需继续实机验收。没有直接访问用户 Zotero 数据库、写入测试论文或申请写入权限。记录在 `.build/qa/zotero-installed-result.json`，后续以此及 STATUS.md 为准。

更新：2026-11-11。当前实现只读本地集成，不包含云端 Zotero API Key、Zotero 数据库访问或双向写入。

## 已实现的边界

- Rust 固定访问 `http://127.0.0.1:23119/api/`；只构造 GET 请求，禁用代理与自动重定向，不向前端开放任意 HTTP 请求。
- 先检测实际 API、schema 和 server ID。API 未开启的 403 与断线分别提示；只有 API v3 且提供可靠 server ID 时才建立持久关联。旧版缺少身份标识时明确限制，不猜测数据库身份。
- 个人库、集合与子集合、标题、作者、年份、DOI、摘要、标签及 PDF 附件元数据保存在 Scholar。支持父集合包含子集合、缓存检索、最近刷新状态。
- 首次和手动刷新读取对象版本列表，仅拉取变化对象；完整性复核通过后事务提交。消失条目标记移除，不删除 Scholar 笔记；同一 server ID 版本回退也按“不相等”重新读取。
- 数据库身份变化按分区重新读取；读取中变化、412 或断线不提交半份结果。没有把旧版本号带入另一数据库。
- 打开 PDF 时才通过官方 `/file/view/url` 取得附件位置并校验。拒绝远程/共享/设备地址、备用数据流、链接/目录联接、非 PDF 和无效文件头；不扫描 Zotero 目录。
- 附件默认原位读取，内容 SHA 用于文件去重和缓存复用；来源身份仍由 server ID、库范围、item key、attachment key 决定，不按标题合并。
- 外部文件改变后拒绝沿用旧坐标，重新打开时建立对应新内容记录。相同 PDF 的不同条目共享 Scholar 文档与缓存，但来源关联分别保存。
- 可创建独立副本、解除关联、打开 Zotero 原始条目。解除关联保留文档、批注、翻译；永久删除只操作 Scholar 管理目录和数据库，外部文件路径不进入清理代码。
- 前端只接收临时 PDF 文档 token；实际路径留在 Rust/SQLite。读取通道是应用内自定义协议，限制来源，支持字节范围和会话释放，没有新增本机文件 HTTP 服务器。
- 对话框改为应用内异步确认；Escape 和取消不会被误当作允许解除或放弃编辑。

个人库使用官方 `users/0` 本机别名作为库范围，并缓存 API 原始 `library` 信息；身份完整分区为 `(server_id, library_scope)`。此轮不承诺群组库、旧版无 server ID 的持久关联或所有 Zotero 版本兼容。

## 数据结构与兼容

schema 3 增加 `zotero_libraries`、`zotero_objects`、`zotero_links` 和 `external_files`。来源元数据与 Scholar 自身 annotations、reading、ai_results 分开保存。刷新只更新外部文献的元数据镜像，不覆盖批注、阅读状态、Scholar 集合或翻译缓存。

从 schema 2 升级前创建 SQLite 快照。schema 1 的原有快照升级路径保留。较旧程序将拒绝打开较新 schema，不能只替换旧 exe 来降级数据库。

## 实际测试结果

本机检测时未运行 Zotero，官方端口连接拒绝。因此 **真实 Zotero 客户端连通、真实库、真实条目 URI 跳转尚未验收**；没有把协议样本服务当作 Zotero 应用。

已完成：29 项 Rust 测试通过、1 项真实收费模型探测按既有策略跳过；5 项 Node 检查通过。Windows 发布程序使用隔离库、自制两页真实 PDF、官方接口形状的回环协议服务和假模型完成 20 项检查：连接不可用启动、403 指引、个人库/集合、元数据检索、原位读取、文件去重、缓存复用、增量更新、源删除状态、数据库切换、离线重启、独立库、解除/取消保护和删除源文件保护。

记录：`.build/qa/zotero-interaction-result.json`、`zotero-fixture-requests.json`；截图：[文献库](screenshots/20-zotero-library-fixture.png)、[离线阅读](screenshots/21-zotero-offline-fixture.png)。模型只请求本机假服务一次；复用缓存没有增加请求。源 PDF SHA-256 在流程前后相同。测试退出后关闭自有协议服务，释放官方端口；未读取私人论文、Zotero 数据目录或真实凭据。

安装/升级包在最终阶段统一生成校验；完整干净机器与真实 Zotero 版本矩阵不是本轮已通过项。

## 后续：用户确认后回写研究笔记（本轮仅设计）

1. 在 Scholar 生成并本地保存研究档案草稿：完整 11 节结构、原文页/段引用、作者结论与 AI 推断、未报告项。生成不等于自动回写，也不自动发送整篇论文。
2. 用户选目标条目，读取当前 server ID、条目/笔记版本，展示目标库、原条目、将新增或更新的笔记及逐项差异。保存原远端笔记和本地草稿快照。
3. 用户确认本次变更后才调用官方写入授权接口；该授权与模型的云端发送授权分离。仅在支持的 API 能力上实现，持久授权凭据使用现有 DPAPI 保护，不复用云端 Key，不读取 Zotero 认证文件。
4. 按官方 server ID 和对象版本前置条件提交。遇到身份变化、401/403/412/428、离线或取消，保留本地草稿并停止，不用强制覆盖解决错误。
5. 以“上次同步内容 / 本地草稿 / 最新 Zotero 笔记”三份内容检测冲突。双方均修改时展示差异，允许另存新笔记或用户手动合并；不覆盖用户在 Zotero 中写的内容。
6. 记录本地 archive ID ↔ Zotero note key、版本与内容 hash，防止重复创建。重试先核对已提交结果；不删除 PDF，不同步模型凭据，不直接写 zotero.sqlite。

## 独立用户与交换格式

独立 PDF 文献库保留原入口。BibTeX/RIS 后续通过独立来源适配器导入元数据与可确认的附件关联，允许无 Zotero 使用；不自动信任文献交换文件中的任意本机路径。统一研究档案和 Markdown/JSON 导出不依赖 Zotero 回写。

依据：[官方 Local API](https://www.zotero.org/support/dev/web_api/v3/local_api)、[API v3 Basics](https://www.zotero.org/support/dev/web_api/v3/basics)。

2026-11-11 最终回归：含双语映射、问答、公式和报告的同一发布程序再次通过 20 项只读协议/桌面检查。真实 Zotero 客户端仍未验证，以上协议样本结论不扩展为真实版本兼容承诺。
