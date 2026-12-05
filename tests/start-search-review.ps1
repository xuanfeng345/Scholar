$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\..\scripts\env.ps1"
$ScholarReview = Join-Path $ScholarRoot '.build\search-review'
New-Item -ItemType Directory -Path $ScholarReview -Force | Out-Null
$ScholarReviewExe = Join-Path $ScholarReview 'Scholar.exe'
if (Get-Process Scholar -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $ScholarReviewExe }) { throw 'Search review is already running' }
Copy-Item -LiteralPath (Join-Path $ScholarRoot 'src-tauri\target\release\scholar.exe') -Destination $ScholarReviewExe -Force
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9439'
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $ScholarReview 'WebView2'
$ScholarReviewProcess = Start-Process -FilePath $ScholarReviewExe -ArgumentList '--portable' -WorkingDirectory $ScholarReview -WindowStyle Hidden -PassThru
@{ pid = $ScholarReviewProcess.Id; library = (Join-Path $ScholarReview 'Library'); port = 9439 } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $ScholarRoot '.build\search-review-session.json') -Encoding UTF8
Write-Output "Isolated search review started: $($ScholarReviewProcess.Id)"
