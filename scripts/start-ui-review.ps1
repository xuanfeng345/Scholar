param([switch]$ExitCheck)
$ErrorActionPreference='Stop'
. "$PSScriptRoot\env.ps1"
$ScholarSource=Join-Path $ScholarRoot 'releases\Scholar-0.1.0-preview'
$ScholarReview=Join-Path $ScholarRoot $(if($ExitCheck){'.build\exit-review'}else{'.build\ui-review'})
New-Item -ItemType Directory -Path $ScholarReview -Force|Out-Null
foreach($ScholarName in @('Scholar.exe','parser','licenses','LICENSE','THIRD_PARTY_NOTICES.md')){
    Copy-Item -LiteralPath (Join-Path $ScholarSource $ScholarName) -Destination $ScholarReview -Recurse -Force
}
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9338'
$ScholarProcess=Start-Process -FilePath (Join-Path $ScholarReview 'Scholar.exe') -ArgumentList '--portable' -WorkingDirectory $ScholarReview -WindowStyle Hidden -PassThru
@{pid=$ScholarProcess.Id;library=(Join-Path $ScholarReview 'Library');port=9338}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $ScholarRoot '.build\ui-review-session.json')
Get-Content -LiteralPath (Join-Path $ScholarRoot '.build\ui-review-session.json')
