# 开发环境实装记录

2026-11-08，Windows x64。本记录替代立项阶段的容量估算；数值为本机文件逻辑长度统计，硬链接与缓存复用会影响实际磁盘增量，不应简单相加。

| 组件 | 实际位置／版本 | 实测体积 |
| --- | --- | --- |
| MSVC Build Tools | `.tools/BuildTools`，Visual Studio Build Tools 2022 17.14.44；无完整 IDE | 约 1,671 MiB |
| Windows SDK | **`A:\Windows Kits\10`**，10.0.26100；位置由微软安装器处理 | 约 1,708 MiB |
| Rust | `.tools/rustup`，rustc/cargo 1.99.1，含 minimal 工具链与后加的 rustfmt | 约 605 MiB |
| Cargo 下载/源码缓存 | `.tools/cargo` | 约 825 MiB |
| 项目 pnpm 与包存储 | `.tools/pnpm`，pnpm 12.18.0 | 约 644 MiB，和 node_modules 存在复用 |
| Python 专属环境 | `.venv`，Python 3.12.3、PyMuPDF 1.28.0、PyInstaller 6.16.0 | 约 80 MiB |
| Rust 编译输出与打包工具 | `src-tauri/target` | 一次测量约 3,341 MiB，后续构建会变化 |
| 最终便携运行文件 | `releases/Scholar-0.1.0-preview` | 约 86.6 MiB；不包含上述开发工具链 |

Node.js 沿用原有 22.19.0，没有重装。Rust 安装采用 `--no-modify-path`；通过 scripts/env.ps1 对当前项目进程设置环境。MSVC、Cargo、Node 包、Python 环境、WebView2 开发缓存与构建产物均在 A 盘；微软安装器自身及少量系统组件仍使用系统盘。SDK 实际落在 A 盘标准 Windows Kits 目录，没有手工搬移系统组件。

安装器下载已核对 Rust 上游 SHA-256 和微软 Authenticode 签名，记录在 `.build/downloads/verified.json`；微软安装结果 exit_code=0。MSVC 安装仅选择 x64/x86 工具与一个 Windows SDK，没有安装完整 Visual Studio、额外架构 SDK 或 MinerU。

VS Code 与这些工具分工不同：编辑器无需更换，Build Tools 负责原生编译和链接。产品用户无需安装 Build Tools 或 Rust。

前端使用 pnpm-lock.yaml，Rust 使用 Cargo.lock，Python 构建依赖见 sidecars/parser/requirements-build.lock。未来重建脚本固定 Rust 1.99.1；当前本机最初安装的是当日 stable（同为 1.99.1）。
