param([Parameter(Mandatory=$true)][string]$Archive)

$ErrorActionPreference='Stop'
. "$PSScriptRoot\..\scripts\env.ps1"
$ArchivePath=(Resolve-Path -LiteralPath $Archive).Path
$destination=Join-Path $ScholarRoot ('.build\bilingual-review\便携 迁移 '+[guid]::NewGuid().ToString('N').Substring(0,8))
New-Item -Path $destination -ItemType Directory | Out-Null
$python=Join-Path $ScholarRoot '.venv\Scripts\python.exe'
& $python -m zipfile -e $ArchivePath $destination
if ($LASTEXITCODE -ne 0) { throw 'Portable archive extraction failed.' }
if (Test-Path -LiteralPath (Join-Path $destination 'Library')) { throw 'Portable archive included a library.' }
if (!(Test-Path -LiteralPath (Join-Path $destination 'translation-engine\node.exe'))) { throw 'Local component missing.' }

$env:SCHOLAR_FIXTURE_PREFIX='portable-translation-ai'
$env:SCHOLAR_FIXTURE_PORT='9462'
$env:SCHOLAR_TEST_POLISH_PORT=$env:SCHOLAR_FIXTURE_PORT
$stub=Start-Process -FilePath $python -ArgumentList 'tests/ai-fixture-server.py' -WorkingDirectory $ScholarRoot -WindowStyle Hidden -PassThru
$app=$null
try {
    if ($stub.WaitForExit(800)) { throw 'Proofreading fixture failed to start.' }
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9461 --remote-debugging-address=127.0.0.1'
    $client=Join-Path $destination 'Scholar.exe'
    $previousPath=$env:PATH
    try {
        $env:PATH="$env:SystemRoot\System32;$env:SystemRoot"
        $app=Start-Process -FilePath $client -ArgumentList '--portable' -WorkingDirectory $destination -WindowStyle Hidden -PassThru
    } finally {
        $env:PATH=$previousPath
    }
    @{pid=$app.Id;library=(Join-Path $destination 'Library');port=9461} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $ScholarRoot '.build\bilingual-review-session.json') -Encoding utf8
    & node "$PSScriptRoot\local-translation-interaction.mjs"
    if ($LASTEXITCODE -ne 0) { throw 'Portable desktop review failed.' }
} finally {
    if ($app -and !$app.HasExited) { Stop-Process -Id $app.Id }
    if (!$stub.HasExited) { Stop-Process -Id $stub.Id }
}
