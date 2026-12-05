"""Assemble explicit runtime inputs only. Never zip a library, cache or toolchain."""
from pathlib import Path
import shutil
import zipfile
import json
import hashlib
import sys
ROOT=Path(__file__).resolve().parents[1]
RELEASES=ROOT/'releases';RELEASES.mkdir(exist_ok=True)
sources=[(ROOT/'src-tauri/target/release/scholar.exe','Scholar.exe'),(ROOT/'.build/parser/scholar-parser','parser'),(ROOT/'licenses','licenses'),(ROOT/'LICENSE','LICENSE'),(ROOT/'THIRD_PARTY_NOTICES.md','THIRD_PARTY_NOTICES.md')]
runtime_files=[]
preview=ROOT/'.build/ready-preview' if '--stage' in sys.argv else RELEASES/'Scholar-0.1.0-preview'
destinations=[preview]
if '--qa' in sys.argv:destinations.append(ROOT/'.build/qa-release')
for destination in destinations:
    destination.mkdir(parents=True,exist_ok=True)
    assert destination.resolve().is_relative_to(ROOT)
    for source,name in sources:
        target=destination/name
        if source.is_dir():shutil.copytree(source,target,dirs_exist_ok=True)
        else:shutil.copyfile(source,target)
    (destination/'启动Scholar.cmd').write_bytes(b'@echo off\r\nstart "" "%~dp0Scholar.exe" --portable\r\n')
    (destination/'README.txt').write_text('Scholar 0.1.0\n\n双击「启动Scholar.cmd」打开。\n\n阅读：导入 PDF，使用目录、查找、高亮和笔记。\n翻译：划选文字后点击翻译；已有译文支持双向定位。\n公式：划选公式或其中的符号，点击解释；相关原文会自动补充，推导可展开。\n提问：在阅读器点击提问，可生成研究档案并导出 Markdown。\nZotero：在左侧连接本机文献库，使用 Zotero 附件阅读。\n模型：在设置中选择服务并填写相应的登录或 API 信息。\n\n便携模式的数据位于 Library，浏览器缓存位于 WebView2。更换版本时请保留这两个文件夹。\n许可证见 LICENSE 与 THIRD_PARTY_NOTICES.md。\n',encoding='utf-8')

for source,name in sources:
    target=preview/name
    runtime_files.extend([f for f in target.rglob('*') if f.is_file()] if target.is_dir() else [target])
runtime_files += [preview/'启动Scholar.cmd',preview/'README.txt']
with zipfile.ZipFile(RELEASES/'Scholar-0.1.0-preview.zip','w',compression=zipfile.ZIP_DEFLATED,compresslevel=6) as archive:
    for file in runtime_files:archive.write(file,Path('Scholar-0.1.0-preview')/file.relative_to(preview))
if '--stage' in sys.argv:
    (preview/'update-manifest.json').write_text(json.dumps([{'path':str(f.relative_to(preview)).replace('\\','/'),'sha256':hashlib.sha256(f.read_bytes()).hexdigest()} for f in runtime_files],ensure_ascii=False,indent=2),encoding='utf-8')
setup=ROOT/'src-tauri/target/release/bundle/nsis/Scholar_0.1.0_x64-setup.exe'
if setup.exists() and '--standard' in sys.argv:shutil.copyfile(setup,RELEASES/'Scholar_0.1.0_x64-standard-setup.exe')
report={'portable_runtime_bytes':sum(f.stat().st_size for f in runtime_files),'artifacts':[]}
for file in RELEASES.iterdir():
    if file.is_file() and file.suffix in ['.zip','.exe']:
        report['artifacts'].append({'name':file.name,'bytes':file.stat().st_size,'sha256':hashlib.sha256(file.read_bytes()).hexdigest()})
(RELEASES/'ARTIFACTS.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(report,ensure_ascii=False,indent=2))
