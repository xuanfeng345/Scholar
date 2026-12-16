# Windows 安装与卸载

双击安装器并选择一个可写的程序目录。安装器校验程序、轻量翻译运行时和高级排版三个组件的 SHA-256 后安装。高级排版包含嵌入式 Python、BabelDOC、版面模型和字体。首次使用从「设置 → 离线翻译」按需下载或导入[语言包](LOCAL_MODELS.md)，然后打开论文并使用「双 PDF → 高级排版」。需要 WebView2 时，安装器会调用经过签名验证的微软安装程序。

开发预览的 `ScholarSetup.exe` 从同目录读取 Core、Translation 和 Layout 三个组件 ZIP。`ScholarSetup-Offline.exe` 内含三个组件。目标电脑已有 WebView2 时，可以全程离线安装。

安装完成后，Windows 桌面会出现 Scholar 快捷方式，指向所选安装目录。

Core 随包提供 Pi 模型 SDK，复用 Translation 组件中的 Node 22.19.0。使用 Node 22.19.0 或更新版本构建 Pi 组件，再生成便携包和安装包。

```powershell
npm ci --ignore-scripts --prefix sidecars/pi-runtime
node sidecars/pi-runtime/build.mjs .build/pi-engine
./scripts/prepare-local-translation.ps1 -RuntimeDirectory .build/mtranserver-5.7.1
python scripts/package-portable-translation.py --engine .build/mtranserver-5.7.1 --mpl .build/mozilla-translation-MPL-2.0.txt --output output/Scholar-Local-Translation-Windows-x64
```

公开发布时，用 `scripts/package-setup.py --mirror` 指定托管组件 ZIP 的 HTTPS 目录。发布目录需要有组件清单列出的三个 ZIP。发布前需要完成签名与使用实际服务器的验收。

先在 Windows x64 Python 3.12 环境准备 BabelDOC 0.7.1 的依赖和离线资源。用官方 0.7.1 源码生成启用 `stage-capture` 的 wheel。编译需有 MSVC、Rust 工具链和 PATH 中可执行的 `python3`，然后在同一个 Python 3.12 环境安装 wheel。该功能用于读取高级排版前后的段落 ID 和字形位置。[Python 嵌入包](https://www.python.org/downloads/release/python-31210/) · [BabelDOC](https://github.com/funstory-ai/BabelDOC)

```powershell
$env:MATURIN_PEP517_ARGS = '--features stage-capture --locked'
python -m pip wheel --no-deps --wheel-dir .build/babeldoc-stage-wheel 'C:\构建资源\BabelDOC-0.7.1'
python -m pip install --force-reinstall --no-deps (Get-ChildItem .build/babeldoc-stage-wheel/babeldoc-0.7.1-*.whl | Select-Object -First 1 -ExpandProperty FullName)
```

Windows 上如果 `freetype-sys` 找不到 `zlib.h`，将 Cargo 缓存中 `libz-sys-1.1.31/src/zlib` 的绝对路径加入 `INCLUDE` 后重试。

封装时，以解包后的 `babeldoc` 缓存目录为 `--assets`，以 Visual Studio 2022 的 VC Redistributable x64 目录为 `--msvc-redist`。嵌入式 Python 和排版资产在封装时均校验哈希。

```powershell
python scripts/package-layout-runtime.py `
  --python-embed 'C:\构建资源\python-3.12.10-embed-amd64.zip' `
  --assets 'C:\构建资源\babeldoc' `
  --msvc-redist 'C:\构建资源\VC Redist\x64' `
  --output .build/layout-for-setup
.venv\Scripts\python.exe scripts/package-setup.py `
  --portable output/Scholar-Local-Translation-Windows-x64/Scholar-Windows-x64.zip `
  --layout .build/layout-for-setup `
  --output output/Scholar-Windows-Setup --offline
```

新安装的默认库在程序目录下的 `Library`。首次启动在「文献库」步骤点「选择文件夹」可打开另一目录。确认后 Scholar 重启并载入所选库。已有库原地打开。早期安装版已经建立的历史默认库会继续使用，重新进入首次设置可选择其他目录。

工作区左下角的「本地文献库」可以在 Windows 资源管理器中打开当前使用的库。

卸载可从 Windows「已安装的应用」或运行程序目录内的 `Uninstall.exe`。卸载按清单删除程序文件、组件、桌面和开始菜单快捷方式及注册项。默认 `Library`、自选文献库和其他未托管文件会保留。
