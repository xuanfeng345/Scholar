$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\..\scripts\env.ps1"
$ScholarReviewPrefix = [IO.Path]::GetFullPath((Join-Path $ScholarRoot '.build\zotero-review')) + '\'
Get-Process Scholar -ErrorAction SilentlyContinue | Where-Object { $_.Path -and [IO.Path]::GetFullPath($_.Path).StartsWith($ScholarReviewPrefix, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $_.Id }
$ScholarReview = Join-Path $ScholarRoot ('.build\zotero-review\run-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $ScholarReview -Force | Out-Null
$ScholarReviewExe = Join-Path $ScholarReview 'Scholar.exe'
if (Get-Process Scholar -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $ScholarReviewExe }) { throw 'Zotero review is already running' }
Copy-Item -LiteralPath (Join-Path $ScholarRoot 'src-tauri\target\release\scholar.exe') -Destination $ScholarReviewExe -Force
Copy-Item -LiteralPath (Join-Path $ScholarRoot '.build\parser\scholar-parser') -Destination (Join-Path $ScholarReview 'parser') -Recurse -Force
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9451'
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $ScholarReview 'WebView2'
$ScholarReviewProcess = Start-Process -FilePath $ScholarReviewExe -ArgumentList '--portable' -WorkingDirectory $ScholarReview -WindowStyle Hidden -PassThru
@{pid=$ScholarReviewProcess.Id;library=(Join-Path $ScholarReview 'Library');port=9451} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $ScholarRoot '.build\zotero-review-session.json') -Encoding UTF8
Write-Output "Isolated Zotero review started: $($ScholarReviewProcess.Id)"

