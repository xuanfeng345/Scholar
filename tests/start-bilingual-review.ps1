$ErrorActionPreference='Stop'
. "$PSScriptRoot\..\scripts\env.ps1"
$ScholarReviewPrefix=[IO.Path]::GetFullPath((Join-Path $ScholarRoot '.build\bilingual-review'))+'\'
Get-Process Scholar -ErrorAction SilentlyContinue | Where-Object { $_.Path -and [IO.Path]::GetFullPath($_.Path).StartsWith($ScholarReviewPrefix,[StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $_.Id }
$ScholarReview=Join-Path $ScholarRoot ('.build\bilingual-review\run-'+(Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $ScholarReview -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $ScholarRoot 'src-tauri\target\release\scholar.exe') -Destination (Join-Path $ScholarReview 'Scholar.exe') -Force
Copy-Item -LiteralPath (Join-Path $ScholarRoot '.build\parser\scholar-parser') -Destination (Join-Path $ScholarReview 'parser') -Recurse -Force
if ($env:SCHOLAR_TEST_LOCAL_TRANSLATION_ENGINE) {
    $ScholarEngine=(Resolve-Path -LiteralPath $env:SCHOLAR_TEST_LOCAL_TRANSLATION_ENGINE).Path
    New-Item -ItemType Junction -Path (Join-Path $ScholarReview 'translation-engine') -Target $ScholarEngine | Out-Null
}
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9461'
$ScholarProcess=Start-Process -FilePath (Join-Path $ScholarReview 'Scholar.exe') -ArgumentList '--portable' -WorkingDirectory $ScholarReview -WindowStyle Hidden -PassThru
@{pid=$ScholarProcess.Id;library=(Join-Path $ScholarReview 'Library');port=9461}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $ScholarRoot '.build\bilingual-review-session.json') -Encoding utf8
Write-Output "Isolated bilingual review started: $($ScholarProcess.Id)"
