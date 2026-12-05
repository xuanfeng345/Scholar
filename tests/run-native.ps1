$ErrorActionPreference='Stop'
$ScholarRoot=Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $ScholarRoot
$env:SCHOLAR_NATIVE_RUN_ID=[guid]::NewGuid().ToString()
$ScholarNode=(Get-Command node).Source
$ScholarTest=Start-Process -FilePath $ScholarNode -ArgumentList 'tests/native.mjs' -WorkingDirectory $ScholarRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput '.build/qa/native-stdout.log' -RedirectStandardError '.build/qa/native-stderr.log'
$ScholarSeen=[Collections.Generic.HashSet[string]]::new()
$ScholarDeadline=(Get-Date).AddSeconds(55)
while(-not $ScholarTest.HasExited -and (Get-Date) -lt $ScholarDeadline){
    $ScholarRequest=$null
    try{$ScholarRequest=Get-Content '.build/qa/dialog-request.json' -Raw -ErrorAction Stop|ConvertFrom-Json}catch{}
    if($ScholarRequest -and $ScholarRequest.runId -eq $env:SCHOLAR_NATIVE_RUN_ID -and $ScholarSeen.Add($ScholarRequest.id)){
        $ScholarResponse=@{id=$ScholarRequest.id;ok=$false;error=''}
        try{& "$PSScriptRoot\native-dialog.ps1" -Path $ScholarRequest.path;$ScholarResponse.ok=$true}catch{$ScholarResponse.error=$_.Exception.Message}
        [IO.File]::WriteAllText((Join-Path $ScholarRoot '.build/qa/dialog-response.json'),($ScholarResponse|ConvertTo-Json -Compress))
    }
    Start-Sleep -Milliseconds 100
    $ScholarTest.Refresh()
}
if(-not $ScholarTest.HasExited){Stop-Process -Id $ScholarTest.Id;throw 'Native QA exceeded bounded controller time'}
$ScholarTest.WaitForExit()
Get-Content '.build/qa/native-stdout.log'
Get-Content '.build/qa/native-stderr.log'
if($ScholarTest.ExitCode -ne 0){throw "Native QA failed: $($ScholarTest.ExitCode)"}
