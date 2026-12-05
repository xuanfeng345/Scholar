"""Collect installed dependency license texts and inventories without copying code."""
from pathlib import Path
import importlib.metadata
import json
import shutil
import subprocess
import sys
ROOT=Path(__file__).resolve().parents[1]
DEST=ROOT/'licenses';DEST.mkdir(exist_ok=True)
records=[]
def collect(kind,name,version,base,license_name):
    directory=DEST/kind/f'{name.replace("/","_").replace("@","")}-{version}'
    paths=[]
    for f in base.iterdir():
        if f.is_file() and f.name.upper().startswith(('LICENSE','LICENCE','COPYING','NOTICE','COPYRIGHT')):
            directory.mkdir(parents=True,exist_ok=True);shutil.copyfile(f,directory/f.name);paths.append(str((directory/f.name).relative_to(ROOT)).replace('\\','/'))
    records.append({'ecosystem':kind,'name':name,'version':version,'declared_license':license_name,'license_files':paths})

metadata=json.loads(subprocess.check_output([str(ROOT/'.tools/cargo/bin/cargo.exe'),'metadata','--manifest-path',str(ROOT/'src-tauri/Cargo.toml'),'--format-version','1','--locked','--offline','--filter-platform','x86_64-pc-windows-msvc'],text=True,encoding='utf-8'))
for package in metadata['packages']:
    if package['name']=='scholar':continue
    collect('rust',package['name'],package['version'],Path(package['manifest_path']).parent,package.get('license'))
virtual=ROOT/'node_modules/.pnpm'
seen=set()
for pattern in ['*/node_modules/*/package.json','*/node_modules/@*/*/package.json']:
    for package in virtual.glob(pattern):
        data=json.loads(package.read_text(encoding='utf-8'));key=(data.get('name','unknown'),data.get('version','unknown'))
        if key in seen:continue
        seen.add(key);collect('npm',key[0],key[1],package.parent,data.get('license'))
for dist in importlib.metadata.distributions():
    name=dist.metadata['Name'];version=dist.version
    if name.lower() not in ['pymupdf','pyinstaller']:continue
    directory=DEST/'python'/f'{name}-{version}';directory.mkdir(parents=True,exist_ok=True);copied=[]
    for f in dist.files or []:
        source=Path(dist.locate_file(f))
        if source.is_file() and source.name.upper().startswith(('LICENSE','LICENCE','COPYING','NOTICE','COPYRIGHT')):
            target=directory/source.name
            if not target.exists():shutil.copyfile(source,target)
            copied.append(str(target.relative_to(ROOT)).replace('\\','/'))
    records.append({'ecosystem':'python','name':name,'version':version,'declared_license':dist.metadata.get('License'),'license_files':copied})
python_license=Path(sys.base_prefix)/'LICENSE.txt'
if python_license.exists():
    (DEST/'python/CPython').mkdir(parents=True,exist_ok=True)
    shutil.copyfile(python_license,DEST/'python/CPython/LICENSE.txt')
(DEST/'DEPENDENCIES.json').write_text(json.dumps({'scope':'Windows build inputs including development/build-time dependencies; superset of distributed runtime','packages':records},ensure_ascii=False,indent=2),encoding='utf-8')
print(f'Collected license inventory for {len(records)} dependencies')
