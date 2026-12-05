param([switch]$Fast)
$ErrorActionPreference='Stop'
. "$PSScriptRoot\..\scripts\env.ps1"
$env:SCHOLAR_FIXTURE_PREFIX='bilingual-ai'
$env:SCHOLAR_FIXTURE_PORT='9462'
$ScholarFixture=Start-Process -FilePath (Join-Path $ScholarRoot '.venv\Scripts\python.exe') -ArgumentList 'tests/ai-fixture-server.py' -WorkingDirectory $ScholarRoot -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $ScholarRoot '.build\qa\bilingual-ai-stderr.log')
try {
    if ($ScholarFixture.WaitForExit(800)) {throw 'Model fixture did not start; check its stderr log.'}
    & "$PSScriptRoot\start-bilingual-review.ps1"
    $ScholarTest = if ($Fast) {'fast-translation-interaction.mjs'} else {'bilingual-interaction.mjs'}
    & node (Join-Path $PSScriptRoot $ScholarTest)
    if ($LASTEXITCODE -ne 0) {throw 'Bilingual desktop checks failed; see .build/qa/bilingual-failure.png'}
} finally {
    if (-not $ScholarFixture.HasExited) {Stop-Process -Id $ScholarFixture.Id -ErrorAction SilentlyContinue}
    $ScholarReviewPrefix=[IO.Path]::GetFullPath((Join-Path $ScholarRoot '.build\bilingual-review'))+'\'
    Get-Process Scholar -ErrorAction SilentlyContinue | Where-Object { $_.Path -and [IO.Path]::GetFullPath($_.Path).StartsWith($ScholarReviewPrefix,[StringComparison]::OrdinalIgnoreCase) } | ForEach-Object {Stop-Process -Id $_.Id -ErrorAction SilentlyContinue}
}
