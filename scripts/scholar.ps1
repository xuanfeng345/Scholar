param([ValidateSet('dev','build','check','test')][string]$Action='dev')
$ErrorActionPreference='Stop'
. "$PSScriptRoot\env.ps1"
$ScholarPnpm = Join-Path $ScholarRoot '.tools\pnpm\node_modules\.bin\pnpm.cmd'
$env:PATH = "$(Join-Path $ScholarRoot '.tools\pnpm\node_modules\.bin');$env:PATH"
$ScholarVsDev = Join-Path $ScholarRoot '.tools\BuildTools\Common7\Tools\Launch-VsDevShell.ps1'
if (Test-Path -LiteralPath $ScholarVsDev) { & $ScholarVsDev -Arch amd64 -HostArch amd64 -SkipAutomaticLocation }
$env:SCHOLAR_LIBRARY_DIR = Join-Path $ScholarRoot '.build\dev-library'
$env:SCHOLAR_PYTHON = Join-Path $ScholarRoot '.venv\Scripts\python.exe'
$env:SCHOLAR_PARSER = Join-Path $ScholarRoot 'sidecars\parser\scholar_parser.py'
Set-Location -LiteralPath $ScholarRoot
switch ($Action) {
  'dev' { & $ScholarPnpm tauri dev }
  'build' { & $ScholarPnpm tauri build }
  'check' { & $ScholarPnpm build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; cargo check --manifest-path src-tauri/Cargo.toml --locked }
  'test' { & $ScholarPnpm test; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; cargo test --manifest-path src-tauri/Cargo.toml --locked }
}
exit $LASTEXITCODE
