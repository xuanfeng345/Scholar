$ErrorActionPreference='Stop'
if($env:SCHOLAR_LIVE_REVIEW -ne '1'){throw 'Live review must be explicitly enabled.'}
. "$PSScriptRoot\..\scripts\env.ps1"
$ScholarSession=Get-Content (Join-Path $ScholarRoot '.build\live-review-session.json') -Raw -Encoding UTF8|ConvertFrom-Json
$ScholarFolder=[IO.Path]::GetFullPath((Split-Path -Parent $ScholarSession.library))
$ScholarPrefix=[IO.Path]::GetFullPath((Join-Path $ScholarRoot '.build\live-review'))+'\'
if(-not $ScholarFolder.StartsWith($ScholarPrefix,[StringComparison]::OrdinalIgnoreCase)){throw 'Unexpected live test directory'}
$ScholarTestExe=Join-Path $ScholarFolder 'Scholar.exe'
Get-Process Scholar -ErrorAction SilentlyContinue | Where-Object {$_.Path -and [IO.Path]::GetFullPath($_.Path) -eq $ScholarTestExe} | ForEach-Object {Stop-Process -Id $_.Id; $_.WaitForExit(5000)|Out-Null}
$ScholarCopied=$false
for($ScholarAttempt=0;$ScholarAttempt -lt 20 -and -not $ScholarCopied;$ScholarAttempt++){try{Copy-Item -LiteralPath (Join-Path $ScholarRoot 'src-tauri\target\release\scholar.exe') -Destination $ScholarTestExe -Force;$ScholarCopied=$true}catch{Start-Sleep -Milliseconds 200}}
if(-not $ScholarCopied){throw 'Isolated test executable is still locked'}
if((Get-FileHash $ScholarTestExe -Algorithm SHA256).Hash -ne (Get-FileHash (Join-Path $ScholarRoot 'src-tauri\target\release\scholar.exe') -Algorithm SHA256).Hash){throw 'Isolated executable hash mismatch'}
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9581'
$ScholarTest=Start-Process -FilePath $ScholarTestExe -ArgumentList '--portable' -WorkingDirectory $ScholarFolder -WindowStyle Hidden -PassThru
@{pid=$ScholarTest.Id;library=$ScholarSession.library;port=9581}|ConvertTo-Json|Set-Content (Join-Path $ScholarRoot '.build\live-review-session.json') -Encoding UTF8
'Updated isolated live-review application with test cache preserved.'
