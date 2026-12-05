$ErrorActionPreference='Stop'
. "$PSScriptRoot\..\scripts\env.ps1"
$env:SCHOLAR_FIXTURE_PREFIX='questions-ai'
$env:SCHOLAR_FIXTURE_PORT='9472'
$ScholarFixture=Start-Process -FilePath (Join-Path $ScholarRoot '.venv\Scripts\python.exe') -ArgumentList 'tests/ai-fixture-server.py' -WorkingDirectory $ScholarRoot -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $ScholarRoot '.build\qa\questions-ai-stderr.log')
try {
    if ($ScholarFixture.WaitForExit(800)) {throw 'Model fixture did not start; check its stderr log.'}
    & "$PSScriptRoot\start-questions-review.ps1"
    $ScholarTest = if ($env:SCHOLAR_REVIEW_EXPLORE -eq '1') {'explore-questions-interaction.mjs'} else {'questions-interaction.mjs'}
    & node (Join-Path $PSScriptRoot $ScholarTest)
    if ($LASTEXITCODE -ne 0) {throw 'Questions desktop checks failed; see .build/qa/questions-failure.png'}
} finally {
    if (-not $ScholarFixture.HasExited) {Stop-Process -Id $ScholarFixture.Id -ErrorAction SilentlyContinue}
    $ScholarReviewPrefix=[IO.Path]::GetFullPath((Join-Path $ScholarRoot '.build\questions-review'))+'\'
    Get-Process Scholar -ErrorAction SilentlyContinue | Where-Object { $_.Path -and [IO.Path]::GetFullPath($_.Path).StartsWith($ScholarReviewPrefix,[StringComparison]::OrdinalIgnoreCase) } | ForEach-Object {Stop-Process -Id $_.Id -ErrorAction SilentlyContinue}
}
