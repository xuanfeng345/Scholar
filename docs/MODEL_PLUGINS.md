# Scholar 模型插件库

在「设置 → 模型连接」选择已保存的连接或点「添加连接」。可分别指定默认检索模型和默认问答模型，也可在对应任务里临时切换。「保存并测试」会保存配置并发送一条示例短文本，显示连接结果和耗时。英译简中选段和全文使用专用机器翻译，双 PDF 可选择其他目标语言。见[联网模型与离线语言包](LOCAL_MODELS.md)。

| 接入 | 所需配置 | 验收范围 |
| --- | --- | --- |
| Codex 订阅 | 本机官方 Codex CLI，已通过 ChatGPT 登录 | 沿用既有登录探测和真实论文检索验证 |
| OpenAI API / GPT | OpenAI API 密钥和账号有权使用的模型标识 | 沿用既有 API 路由 |
| Claude API（Pi） / OpenRouter（Pi） | 对应平台的 API 密钥和模型标识 | 组件加载、本机模拟回包与真实服务测试分别记录。真实服务需要对应平台的有效密钥 |
| DSH · DeepSeek Harness | DSH Desktop 目录，内置组件 `@deepseek-ai/dsh-llm-deepseek` 版本 `0.1.5-rc.2`，以及 DeepSeek API 密钥 | 已安装组件可用本机模拟流响应验收，真实 DeepSeek 请求需用户密钥 |
| Claude Code | 官方 Windows `claude.exe`，在 Claude Code 完成本机登录；需支持 `--safe-mode` | 适配器已加入，尚需在已安装且已登录的环境验证真实调用 |
| Google Antigravity | 单独 Python 环境安装 `google-antigravity`，填写该环境的 `python.exe`、Gemini API 密钥和模型标识 | SDK 可独立探测；真实模型请求需用户密钥 |
| DeepSeek API、自定义服务 | 平台 API 密钥，或已启动的本机兼容服务 | 沿用既有 API 路由 |
| Gemini、Kimi、通义千问、智谱 GLM、MiniMax | 选预设后填写对应平台的 API 密钥。不同账号地域或工作空间可在高级设置修改地址及模型标识 | OpenAI 兼容文本接口，具体账号权限以连接测试为准 |

## 浏览器授权

选择「Codex 订阅」或「Claude Code」，点击「在浏览器登录」。Scholar 启动本机安装的官方 CLI，由它打开授权并管理登录状态。授权结束后可以检测登录、保存并测试模型连接。安装路径自定义时，可用设置里的程序选择器。需要设备码或终端输入时，也可直接在官方 CLI 完成授权，再回 Scholar 检测。[Codex 登录](https://learn.chatgpt.com/docs/auth) · [Claude Code 命令](https://code.claude.com/docs/en/cli-reference)

## Pi

Scholar 内置 [Pi 的模型 SDK](https://github.com/earendil-works/pi/tree/main/packages/ai)，复用随包提供的 Node 运行时。Claude API 与 OpenRouter 分别使用自己的 API 密钥。OpenRouter 的一个密钥可用于该账号有权使用的多家模型。接入用于文本检索规划和论文问答，继续使用 Scholar 的远程发送确认。可以在设置中先检测 Pi 组件，再保存并测试云端连接。

## DSH 验收

1. 在插件库选 DSH，留空可以检测本机的常见 Windows 安装目录。自定义安装时点「选择安装目录」，打开包含 `resources` 的文件夹，再点「检测运行时」。Codex、Claude Code 和 Antigravity 自定义运行时可用「选择程序」定位。
2. 在 Scholar 单独填写 DeepSeek API 密钥并保存，点「测试连接」。测试只发送固定短文本，可能产生少量额度消耗。
3. 从「发现论文」选择保存的 DSH 模型，生成并核对检索式，再用 Crossref 或 Google 学术查询。
4. 本机回归使用 `SCHOLAR_DSH_TEST_ROOT` 指向安装目录并执行 `node tests/model-plugins-dsh.mjs`。生产路由固定为 DeepSeek HTTPS，不接受本机模拟服务地址。

## 其他运行时验收

Claude Code 可先在官方客户端登录，再填写或自动检测 `claude.exe`。Google Antigravity 可在独立 Python 环境中安装经验证能加载的 `google-antigravity==0.1.24`，再选择该环境的 `python.exe`、填写 Gemini API 密钥与所需模型。每个插件先通过「检测运行时」，再保存配置并进行短文本「测试连接」。测试通过后，核对「发现论文」能选择该配置并生成符合格式的检索式。

DSH 接入只复用本机已安装的模型组件，以固定的文本协议连接 DeepSeek。Claude Code 使用官方安全模式、关闭工具和会话持久化。Antigravity 使用官方 SDK，在一次性工作区里移除文件、网络工具和子任务能力，只保留 SDK 的输出终结工具。显式的远程发送确认、取消、缓存与文献证据检查由 Scholar 继续执行。

这版插件库随程序提供内置适配器，运行时由用户按需配置。第三方插件分发、签名和更新机制属于后续工作。

路径和加密凭据与当前机器环境有关。便携目录换到另一台电脑后，路径失效时清空以自动检测，或使用本机文件对话框重新选取，自带模型密钥需在新账号环境重新保存。程序自身随包查找 PDF 解析器。

相关官方资料见 [DeepSeek Harness 模型组件](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/llm/llm-deepseek)、[Claude Code CLI](https://code.claude.com/docs/en/cli-reference) 和 [Google Antigravity SDK](https://antigravity.google/docs/sdk/overview/)。

