"""Package clean Windows x64 previews from built Scholar and a prepared engine."""

import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]


def add_tree(archive, folder, prefix, skip=lambda path: False):
    for item in sorted(folder.rglob("*")):
        relative = item.relative_to(folder)
        if item.is_file() and not item.is_symlink() and not skip(relative):
            archive.write(item, f"{prefix}/{relative.as_posix()}")


def windows_engine_file(relative):
    path = relative.as_posix()
    if path.startswith("onnxruntime-node/bin/napi-v6/"):
        return path.startswith("onnxruntime-node/bin/napi-v6/win32/x64/")
    return not path.startswith("mtranserver/dist/ort/darwin/") and relative.suffix != ".cmd"


def source_archive(destination):
    with ZipFile(destination, "w", ZIP_DEFLATED, compresslevel=3) as archive:
        for name in (
            "package.json", "pnpm-lock.yaml", ".npmrc", "LICENSE",
            "THIRD_PARTY_NOTICES.md", "README.md", "index.html", "tsconfig.json",
            "vite.config.ts", "STATUS.md", "ROADMAP.md", "ARCHITECTURE.md", "CHANGELOG.md",
        ):
            archive.write(ROOT / name, name)
        for name in (
            "src", "public", "scripts", "sidecars", "tests", "licenses", "installer",
            "src-tauri/src", "src-tauri/capabilities", "src-tauri/migrations",
            "src-tauri/prompts", "src-tauri/icons",
        ):
            add_tree(
                archive, ROOT / name, name,
                lambda path: any(part in {"__pycache__", "node_modules"} for part in path.parts)
                or path.suffix in {".log", ".pyc", ".pdf"},
            )
        for name in ("Cargo.lock", "Cargo.toml", "build.rs", "tauri.conf.json", "tauri.offline.conf.json"):
            archive.write(ROOT / "src-tauri" / name, f"src-tauri/{name}")
        layout_notes = ROOT / "docs/PDF_LAYOUT_REVIEW.md"
        if layout_notes.is_file():
            archive.write(layout_notes, "docs/PDF_LAYOUT_REVIEW.md")
        archive.write(ROOT / "docs/DUAL_PDF_UPGRADE.md", "docs/DUAL_PDF_UPGRADE.md")
        archive.write(ROOT / "docs/MODEL_PLUGINS.md", "docs/MODEL_PLUGINS.md")


PORTABLE_README = """Scholar Windows x64 便携预览

完整解压后双击 Launch-Scholar.cmd。使用当前目录下的 Library 存放自己的数据。
运行需要 Microsoft Edge WebView2 Runtime。请选择 Windows x64 的可写目录。
模型连接可跳过。按需连接自己的模型，用于辅助论文检索和问答。
本包附有对应源码 Scholar-source.zip。

本机英译简中随包提供。首次翻译时 Scholar 自动启动翻译引擎。
可直接使用选段翻译、「双语对照 → 翻译全文」和「双 PDF → 翻译并生成 PDF」。
高级版面翻译需另外安装 BabelDOC，使用附带的 prepare-advanced-pdf.ps1。
"""
MODEL_NOTICE = """Scholar offline translation component

MTranServer 5.4.6 (Apache-2.0): https://github.com/xxnuo/MTranServer
Official package and published source: https://www.npmjs.com/package/mtranserver/v/5.4.6
Node.js license: see NODE-LICENSE.txt in this directory. Release source: https://nodejs.org/en/download/archive/v22.19.0
Dependency licenses are retained in node_modules.

The English-to-Simplified-Chinese Mozilla Firefox Translations model files are under MPL-2.0.
License and original model source distribution: https://github.com/mozilla/translations#models
Weight license clarification: https://github.com/mozilla/translations/issues/1434
The original Mozilla Remote Settings collection and artifact revisions are identified
in models/en_zh-Hans/manifest.json and config/records.json. Baseline ONNX is prepared
from those source assets by MTranServer 5.4.6. The corresponding prepared sources and
reproduction procedure are available through the upstream links and the bundled
Scholar-source.zip (scripts/prepare-local-translation.ps1).
"""


def package(destination, source, engine, mpl, pi_runtime):
    parser = ROOT / ".build/parser/scholar-parser"
    if not (pi_runtime / "worker.mjs").is_file() or not (pi_runtime / "PI-LICENSE.txt").is_file():
        raise ValueError("Build the Pi runtime before packaging Scholar")
    with ZipFile(destination, "w", ZIP_DEFLATED, compresslevel=3) as archive:
        archive.write(ROOT / "src-tauri/target/release/scholar.exe", "Scholar.exe")
        archive.write(ROOT / "LICENSE", "LICENSE")
        archive.write(ROOT / "THIRD_PARTY_NOTICES.md", "THIRD_PARTY_NOTICES.md")
        archive.write(source, "Scholar-source.zip", compress_type=0)
        archive.writestr("Launch-Scholar.cmd", '@echo off\r\nstart "" "%~dp0Scholar.exe" --portable\r\n')
        archive.writestr("README.txt", "\ufeff" + PORTABLE_README)
        archive.write(ROOT / "scripts/prepare-advanced-pdf.ps1", "prepare-advanced-pdf.ps1")
        add_tree(archive, ROOT / "licenses", "licenses")
        add_tree(archive, parser, "parser")
        add_tree(archive, pi_runtime, "pi-engine")
        for name in ("node.exe", "NODE-LICENSE.txt", "package-lock.json", "config/records.json"):
            archive.write(engine / name, f"translation-engine/{name}")
        add_tree(archive, engine / "node_modules", "translation-engine/node_modules",
                 lambda path: not windows_engine_file(path))
        add_tree(archive, engine / "models/en_zh-Hans", "translation-engine/models/en_zh-Hans",
                 lambda path: path.name.startswith("native-ssru-"))
        archive.writestr("translation-engine/THIRD_PARTY_NOTICES.txt", MODEL_NOTICE)
        archive.write(mpl, "translation-engine/MOZILLA-MPL-2.0.txt")


def main():
    arguments = argparse.ArgumentParser(description=__doc__)
    arguments.add_argument("--engine", type=Path, required=True)
    arguments.add_argument("--mpl", type=Path, required=True)
    arguments.add_argument("--pi-runtime", type=Path, default=ROOT / ".build/pi-engine")
    arguments.add_argument("--output", type=Path, required=True)
    options = arguments.parse_args()
    options.output.mkdir(parents=True, exist_ok=True)
    source = options.output / "Scholar-source.zip"
    source_archive(source)
    portable = options.output / "Scholar-Windows-x64.zip"
    package(portable, source, options.engine, options.mpl, options.pi_runtime)
    results = {}
    for artifact in (portable, source):
        with artifact.open("rb") as stream:
            results[artifact.name] = {"bytes": artifact.stat().st_size, "sha256": hashlib.file_digest(stream, "sha256").hexdigest()}
    (options.output / "checksums.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
