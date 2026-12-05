$ErrorActionPreference='Stop'
if($env:SCHOLAR_LIVE_REVIEW -ne '1'){throw 'Live review must be explicitly enabled.'}
. "$PSScriptRoot\..\scripts\env.ps1"
$ScholarLive=Join-Path $ScholarRoot ('.build\live-review\run-'+(Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $ScholarLive -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $ScholarRoot 'releases\Scholar-0.1.0-preview\Scholar.exe') -Destination (Join-Path $ScholarLive 'Scholar.exe')
Copy-Item -LiteralPath (Join-Path $ScholarRoot '.build\parser\scholar-parser') -Destination (Join-Path $ScholarLive 'parser') -Recurse
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9581'
$ScholarProcess=Start-Process -FilePath (Join-Path $ScholarLive 'Scholar.exe') -ArgumentList '--portable' -WorkingDirectory $ScholarLive -WindowStyle Hidden -PassThru
@{pid=$ScholarProcess.Id;library=(Join-Path $ScholarLive 'Library');port=9581}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $ScholarRoot '.build\live-review-session.json') -Encoding UTF8
Write-Output "Isolated live review started: $($ScholarProcess.Id)"
