$ErrorActionPreference='Stop'
. "$PSScriptRoot\env.ps1"
Set-Location -LiteralPath $ScholarRoot
& (Join-Path $ScholarRoot '.venv\Scripts\python.exe') -m PyInstaller --noconfirm --onedir --name scholar-parser --distpath .build/parser --workpath .build/pyinstaller --specpath .build/pyinstaller --collect-all pymupdf sidecars/parser/scholar_parser.py
if ($LASTEXITCODE -ne 0) { throw 'Parser packaging failed' }
