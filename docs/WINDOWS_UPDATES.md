# Windows 更新渠道

安装版在工作区打开后等待 9 秒检查，保持运行时每 6 小时检查一次。可从「设置 → 常规 → 软件更新」关闭后台检查，手动检查始终可用。安装版有更新时后台下载并校验，用户确认后保存阅读位置、检查运行中的任务、创建并验证数据库快照，再交给 NSIS 安装。快照保存在当前库的 `backups` 中。PDF 文件继续使用原库位置。

便携版使用同一渠道获知新版本，并提供发布页入口。下载完整便携版到新目录后，按实际迁移需求复制文献库，并保留旧目录以便恢复。更新检查不会搬动便携版文献库。

## 构建与发布

公开安装器使用 GitHub Releases。运行 `scripts/package-github-release.ps1 -Repository xuanfeng345/Scholar -SigningKey <现有私钥路径> -NotesFile <版本说明>`，并从安全存储向进程提供 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。脚本为同一个版本构建应用，只将公钥和 HTTPS 更新地址写入程序，生成组件 ZIP、已签名的在线安装器、`latest.json` 与校验清单。每次发布都使用同一签名密钥并提高应用版本。

把 `releases/github-v<版本>` 下的三个组件 ZIP、`ScholarSetup.exe`、`ScholarSetup.exe.sig`、`latest.json` 和 `SHA256SUMS.txt` 先上传到同一草稿 Release，确认齐全后再设为最新公开版本。在线安装器固定组件下载地址和 SHA-256，更新时先校验安装器签名，再验证所下载组件。

独立 Tauri 安装器仍可使用以下构建流程。

1. 确定稳定的 HTTPS 清单地址和发布页。正式密钥由发布负责人生成并保管，私钥进入构建环境的密钥存储。构建时提供公钥内容 `SCHOLAR_UPDATE_PUBLIC_KEY`、`SCHOLAR_UPDATE_FEED` 和 `SCHOLAR_UPDATE_RELEASES_PAGE`。给 Tauri 提供 `TAURI_SIGNING_PRIVATE_KEY`，使用密码时提供 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。
2. 将 Rust 和 Tauri 的应用版本更新为同一个 SemVer，准备适用的解析器与 WebView2 打包工具。运行 `scripts/build-signed-update.ps1 -InstallerBaseUrl <HTTPS 版本资产目录> -NotesFile <版本说明>`。脚本生成 NSIS 安装包、版本绑定的签名和 `latest.json`。
3. 先部署版本资产，再更新稳定地址上的清单。保留上一版安装件、便携包和发布记录。
4. 在隔离 Windows 安装环境从较旧签名构建升级一次。核对关闭后台检查、手动检查、断网、篡改包、版本不匹配、快照完整性、安装失败及恢复旧版。确认便携版跳转到对应资产，安装版本和旧数据库的恢复方式有实测记录。

预览构建可以省略发布参数。省略时软件更新页显示渠道未配置，首次启动及日常离线工作不发起更新请求。快照为 SQLite 快照。完整文献库备份与自动回退仍单独验收。

更新格式及签名机制见 [Tauri Updater](https://v2.tauri.app/plugin/updater/)。

