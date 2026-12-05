$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\..\scripts\env.ps1"
$ScholarFixtureSessionPath=Join-Path $ScholarRoot '.build\qa\zotero-fixture-session.json'
if (Test-Path -LiteralPath $ScholarFixtureSessionPath) {
    $ScholarPreviousFixtures=Get-Content -LiteralPath $ScholarFixtureSessionPath -Raw | ConvertFrom-Json
    foreach ($ScholarFixtureId in @($ScholarPreviousFixtures.zotero,$ScholarPreviousFixtures.ai)) {
        $ScholarOldFixture=Get-CimInstance Win32_Process -Filter "ProcessId=$ScholarFixtureId"
        if ($ScholarOldFixture -and $ScholarOldFixture.CommandLine -match 'tests[/\\](zotero-fixture-server|ai-fixture-server)\.py') { Stop-Process -Id $ScholarFixtureId }
    }
}
'{"mode":"offline"}' | Set-Content -LiteralPath (Join-Path $ScholarRoot '.build\qa\zotero-fixture-control.json') -Encoding utf8
$ScholarZoteroFixture=Start-Process -FilePath (Join-Path $ScholarRoot '.venv\Scripts\python.exe') -ArgumentList 'tests/zotero-fixture-server.py' -WorkingDirectory $ScholarRoot -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $ScholarRoot '.build\qa\zotero-fixture-stderr.log')
$env:SCHOLAR_FIXTURE_PREFIX='zotero-ai'
$env:SCHOLAR_FIXTURE_PORT='9452'
$ScholarAiFixture=Start-Process -FilePath (Join-Path $ScholarRoot '.venv\Scripts\python.exe') -ArgumentList 'tests/ai-fixture-server.py' -WorkingDirectory $ScholarRoot -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $ScholarRoot '.build\qa\zotero-ai-stderr.log')
@{zotero=$ScholarZoteroFixture.Id;ai=$ScholarAiFixture.Id} | ConvertTo-Json | Set-Content -LiteralPath $ScholarFixtureSessionPath -Encoding utf8
try {
    if ($ScholarZoteroFixture.WaitForExit(1000)) { throw 'Loopback fixture did not start. Check fixture stderr. No other application was stopped.' }
    & "$PSScriptRoot\start-zotero-review.ps1"
    & node "$PSScriptRoot\zotero-interaction.mjs"
    if ($LASTEXITCODE -ne 0) { throw 'Zotero desktop checks failed; see .build/qa/zotero-failure.png' }
} finally {
    foreach ($ScholarFixture in @($ScholarZoteroFixture,$ScholarAiFixture)) {
        if (-not $ScholarFixture.HasExited) { Stop-Process -Id $ScholarFixture.Id -ErrorAction SilentlyContinue }
    }
    $ScholarReviewPrefix=[IO.Path]::GetFullPath((Join-Path $ScholarRoot '.build\zotero-review'))+'\'
    Get-Process Scholar -ErrorAction SilentlyContinue | Where-Object { $_.Path -and [IO.Path]::GetFullPath($_.Path).StartsWith($ScholarReviewPrefix,[StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $_.Id -ErrorAction SilentlyContinue }
}
