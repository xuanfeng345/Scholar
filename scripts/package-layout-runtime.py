"""Assemble the relocatable Windows BabelDOC runtime from tested wheels and assets."""

import argparse
import hashlib
import platform
import shutil
import sys
from importlib.metadata import distribution
from pathlib import Path
from zipfile import ZipFile

from babeldoc import _rust_il
from babeldoc.assets.assets import generate_all_assets_file_list
from packaging.requirements import Requirement
from packaging.utils import canonicalize_name


EMBEDDED_SHA256 = "4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3"


def copy_dependencies(target):
    visited = set()
    copied = set()
    pending = [Requirement("BabelDOC==0.7.1")]
    while pending:
        requirement = pending.pop()
        package = distribution(requirement.name)
        if package.version not in requirement.specifier:
            raise ValueError(f"Unexpected version for {requirement}: {package.version}")
        name = canonicalize_name(requirement.name)
        for extra in {"", *requirement.extras}:
            if (name, extra) in visited:
                continue
            visited.add((name, extra))
            for entry in package.requires or []:
                dependency = Requirement(entry)
                if not dependency.marker or dependency.marker.evaluate({"extra": extra}):
                    pending.append(dependency)
        if name in copied:
            continue
        copied.add(name)
        for relative in package.files or []:
            if relative.is_absolute() or ".." in relative.parts or "__pycache__" in relative.parts:
                continue
            src = package.locate_file(relative)
            output = target / relative
            output.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, output)


def package(embedded, assets, redist, destination):
    if sys.platform != "win32" or sys.version_info[:2] != (3, 12) or platform.machine() != "AMD64":
        raise SystemExit("Use a Windows x64 Python 3.12 build environment.")
    if not _rust_il.stage_capture_enabled():
        raise SystemExit("Build BabelDOC 0.7.1 with the stage-capture feature before packaging.")
    with embedded.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != EMBEDDED_SHA256:
            raise ValueError("Unexpected Python 3.12.10 embeddable package checksum")
    destination.mkdir(parents=True, exist_ok=False)
    with ZipFile(embedded) as source:
        source.extractall(destination)
    for folder, name in (("Microsoft.VC143.CRT", "msvcp140.dll"),
                         ("Microsoft.VC143.CRT", "msvcp140_1.dll"),
                         ("Microsoft.VC143.OpenMP", "vcomp140.dll")):
        shutil.copyfile(redist / folder / name, destination / name)
    (destination / "python312._pth").write_text("python312.zip\n.\nsite-packages\nimport site\n", encoding="ascii")
    copy_dependencies(destination / "site-packages")
    cache = destination / "profile/.cache/babeldoc"
    for category, entries in generate_all_assets_file_list().items():
        (cache / category).mkdir(parents=True)
        for entry in entries:
            src = assets / category / entry["name"]
            with src.open("rb") as stream:
                if hashlib.file_digest(stream, "sha3_256").hexdigest() != entry["sha3_256"]:
                    raise ValueError(f"BabelDOC asset checksum mismatch: {src}")
            shutil.copyfile(src, cache / category / src.name)
    (destination / "THIRD_PARTY_NOTICES.txt").write_text(
        "Embedded Python 3.12.10: https://www.python.org/downloads/release/python-31210/\n"
        "BabelDOC 0.7.1 (stage-capture feature) source and license: https://github.com/funstory-ai/BabelDOC/tree/v0.7.1\n"
        "Microsoft Visual C++ x64 redistributable runtime libraries (Visual Studio 2022).\n"
        "Installed wheel metadata and license files are included under site-packages.\n",
        encoding="utf-8",
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--python-embed", required=True, type=Path)
    parser.add_argument("--assets", required=True, type=Path)
    parser.add_argument("--msvc-redist", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    package(args.python_embed, args.assets, args.msvc_redist, args.output)
