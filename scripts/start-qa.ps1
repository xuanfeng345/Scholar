param([switch]$Release)
$ErrorActionPreference='Stop'
. "$PSScriptRoot\env.ps1"
$env:SCHOLAR_LIBRARY_DIR = if($Release){Join-Path $ScholarRoot '.build\qa-release\Library'}else{Join-Path $ScholarRoot '.build\qa-library'}
$env:SCHOLAR_PYTHON = Join-Path $ScholarRoot '.venv\Scripts\python.exe'
$env:SCHOLAR_PARSER = Join-Path $ScholarRoot 'sidecars\parser\scholar_parser.py'
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $ScholarRoot '.cache\webview2-qa'
# Test-only endpoint on the local machine. Not configured by release/start scripts.
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9337'
$ScholarExecutable=if($Release){Join-Path $ScholarRoot '.build\qa-release\Scholar.exe'}else{Join-Path $ScholarRoot 'src-tauri\target\debug\scholar.exe'}
$ScholarArgs=if($Release){@('--portable')}else{@()}
$ScholarStart=@{FilePath=$ScholarExecutable;WorkingDirectory=$ScholarRoot;WindowStyle='Hidden';PassThru=$true;RedirectStandardOutput=(Join-Path $ScholarRoot '.build\logs\qa-stdout.log');RedirectStandardError=(Join-Path $ScholarRoot '.build\logs\qa-stderr.log')}
if($ScholarArgs.Count){$ScholarStart.ArgumentList=$ScholarArgs}
$ScholarProcess=Start-Process @ScholarStart
@{pid=$ScholarProcess.Id;library=$env:SCHOLAR_LIBRARY_DIR;port=9337} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $ScholarRoot '.build\qa-session.json')
Get-Content -LiteralPath (Join-Path $ScholarRoot '.build\qa-session.json')
