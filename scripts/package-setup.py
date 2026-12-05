"""Build a small NSIS setup and versioned, hash-pinned component archives."""

import argparse
import hashlib
import json
import shutil
import subprocess
from pathlib import Path, PurePosixPath
from urllib.parse import urlsplit
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]


def quote_nsis(text):
    if '"' in text or '\r' in text or '\n' in text:
        raise ValueError("Unsupported character in installer input")
    return text.replace("$", "$$")


def component_info(artifact, label, mirror):
    with artifact.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    return {"file": artifact.name, "label": label, "bytes": artifact.stat().st_size,
            "sha256": digest, "url": f"{mirror.rstrip('/')}/{artifact.name}" if mirror else None}


def package(portable, layout, destination, mirror, qa, offline):
    manifest = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
    version = manifest["version"]
    product = "Scholar Setup QA" if qa else "Scholar"
    key = r"Software\Microsoft\Windows\CurrentVersion\Uninstall" + "\\" + product
    if mirror:
        base = urlsplit(mirror)
        if base.query or base.fragment or base.username or base.password or not (
            base.scheme == "https" and base.hostname or qa and base.scheme == "http" and base.hostname == "127.0.0.1"
        ):
            raise ValueError("A public HTTPS component directory is required")
    destination.mkdir(parents=True, exist_ok=True)
    scratch = ROOT / ".build/setup" / destination.name
    scratch.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(ROOT / "installer/ScholarSetup.nsi", scratch / "ScholarSetup.nsi")
    helper = (ROOT / "installer/install-components.ps1").read_text(encoding="utf-8")
    (scratch / "install-components.ps1").write_text(helper, encoding="utf-8-sig")

    names = []
    size = 0
    components = []
    with ZipFile(portable) as source:
        for group, label in (("Core", "Scholar 程序"), ("Translation", "本机英译简中")):
            filename = f"Scholar-{version}-x64-{group}.zip"
            artifact = destination / filename
            with ZipFile(artifact, "w", ZIP_DEFLATED, compresslevel=3) as archive:
                for entry in source.infolist():
                    path = entry.filename
                    if entry.is_dir() or (path.startswith("translation-engine/") != (group == "Translation")):
                        continue
                    if path in {"Scholar.exe", "Launch-Scholar.cmd", "README.txt", "Scholar-source.zip"}:
                        continue
                    archive.writestr(path, source.read(entry))
                if group == "Core":
                    archive.write(ROOT / "src-tauri/target/release/scholar.exe", "Scholar.exe")
                names.extend(entry.filename for entry in archive.infolist())
                size += sum(entry.file_size for entry in archive.infolist())
            components.append(component_info(artifact, label, mirror))

    if not (layout / "python.exe").is_file() or not (layout / "profile/.cache/babeldoc/models/doclayout_yolo_docstructbench_imgsz1024.onnx").is_file():
        raise ValueError("Prepare the embedded layout runtime before packaging setup")
    artifact = destination / f"Scholar-{version}-x64-Layout.zip"
    with ZipFile(artifact, "w", ZIP_DEFLATED, compresslevel=3) as archive:
        for file in sorted(layout.rglob("*")):
            relative = file.relative_to(layout)
            if file.is_file() and "__pycache__" not in relative.parts and not file.name.startswith("cache.v1.db"):
                archive.write(file, f"layout-engine/{relative.as_posix()}")
        names.extend(entry.filename for entry in archive.infolist())
        size += sum(entry.file_size for entry in archive.infolist())
    components.append(component_info(artifact, "高级 PDF 排版", mirror))

    (scratch / "components.json").write_text(json.dumps({"version": version, "components": components}, ensure_ascii=False), encoding="utf-8")
    defines = {"PRODUCT": product, "VERSION": version, "UNINSTALL_KEY": key,
               "APP_ICON": str(ROOT / "src-tauri/icons/icon.ico"), "INSTALL_KIB": size // 1024,
               "CORE_ARCHIVE": str(destination / components[0]["file"]),
               "TRANSLATION_ARCHIVE": str(destination / components[1]["file"]),
               "LAYOUT_ARCHIVE": str(destination / components[2]["file"])}
    (scratch / "setup-build.nsh").write_text("\n".join(f'!define {name} "{quote_nsis(str(value))}"' for name, value in defines.items()), encoding="utf-8")
    directories = set()
    removal = []
    for name in sorted(names):
        path = PurePosixPath(name)
        if path.is_absolute() or ".." in path.parts or path.parts[0].lower() == "library":
            raise ValueError(f"Invalid payload path {name}")
        if name != "Scholar.exe":
            removal.append(f'  Delete "$INSTDIR\\{quote_nsis(str(path).replace("/", chr(92)))}"')
        directories.update(p for p in path.parents if p.parts)
    removal.append(r'  Delete "$INSTDIR\translation-engine\models\en_zh-Hans\native-ssru-*.onnx*"')
    for suffix in ("", "-wal", "-shm", "-journal"):
        removal.append(f'  Delete "$INSTDIR\\layout-engine\\profile\\.cache\\babeldoc\\cache.v1.db{suffix}"')
    for directory in sorted(directories, key=lambda p: (-len(p.parts), str(p))):
        removal.append(f'  RMDir "$INSTDIR\\{quote_nsis(str(directory).replace("/", chr(92)))}"')
    (scratch / "remove-components.nsh").write_text("\n".join(removal), encoding="utf-8")
    checks = []
    for directory in sorted(directories, key=lambda p: (len(p.parts), str(p))):
        checks.append(f'  Push "$INSTDIR\\{quote_nsis(str(directory).replace("/", chr(92)))}"\n  Call un.CheckPlainDirectory')
    (scratch / "check-components.nsh").write_text("\n".join(checks), encoding="utf-8")
    makensis = ROOT / "src-tauri/target/.tauri/NSIS/makensis.exe"
    command = [str(makensis), "-INPUTCHARSET", "UTF8", "-V2"]
    subprocess.run([*command, "ScholarSetup.nsi"], cwd=scratch, check=True)
    shutil.copyfile(scratch / "ScholarSetup.exe", destination / "ScholarSetup.exe")
    if offline:
        name = "ScholarSetup-Offline.exe"
        subprocess.run([*command, "-DEMBED_COMPONENTS", f"-DSETUP_FILE={name}", "ScholarSetup.nsi"], cwd=scratch, check=True)
        shutil.copyfile(scratch / name, destination / name)
    (destination / "组件清单.json").write_text(json.dumps(components, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"ScholarSetup.exe: {(destination / 'ScholarSetup.exe').stat().st_size:,} bytes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--portable", type=Path, required=True)
    parser.add_argument("--layout", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--mirror", default="")
    parser.add_argument("--qa", action="store_true")
    parser.add_argument("--offline", action="store_true")
    options = parser.parse_args()
    package(options.portable.resolve(), options.layout.resolve(), options.output.resolve(), options.mirror, options.qa, options.offline)
