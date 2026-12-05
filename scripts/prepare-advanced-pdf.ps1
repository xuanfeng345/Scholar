param(
    [Parameter(Mandatory = $true)]
    [string]$LibraryDirectory,
    [string]$AssetsDirectory
)

$ErrorActionPreference = 'Stop'
$library = (Resolve-Path -LiteralPath $LibraryDirectory).Path
if (!(Test-Path -LiteralPath (Join-Path $library 'scholar.sqlite') -PathType Leaf)) {
    throw 'Choose an existing Scholar library folder.'
}
$runtime = Join-Path $library 'runtime/babeldoc'
$profile = Join-Path $runtime 'profile'
New-Item -ItemType Directory -Path $profile -Force | Out-Null
$virtualEnvironment = Join-Path $runtime 'venv'
$python = Join-Path $virtualEnvironment 'Scripts/python.exe'
if (!(Test-Path -LiteralPath $python -PathType Leaf)) {
    & py -3.12 -m venv $virtualEnvironment
    if ($LASTEXITCODE) { throw 'Python 3.12 is required to install the optional component.' }
}
& $python -m pip install 'BabelDOC==0.7.1'
if ($LASTEXITCODE) { throw 'Could not install BabelDOC.' }

$processInfo = [Diagnostics.ProcessStartInfo]::new($python)
$processInfo.UseShellExecute = $false
$processInfo.EnvironmentVariables['USERPROFILE'] = $profile
if ($AssetsDirectory) {
    $processInfo.EnvironmentVariables['SCHOLAR_BABELDOC_ASSETS'] = (Resolve-Path -LiteralPath $AssetsDirectory).Path
}
$processInfo.Arguments = '-I -c "import os; from pathlib import Path; from babeldoc.assets.assets import warmup, restore_offline_assets_package; assets = os.environ.get(''SCHOLAR_BABELDOC_ASSETS''); restore_offline_assets_package(Path(assets)) if assets else warmup()"'
$process = [Diagnostics.Process]::Start($processInfo)
$process.WaitForExit()
if ($process.ExitCode) { throw 'Could not prepare the BabelDOC layout model and fonts.' }
Write-Output 'Advanced PDF layout is ready in this Scholar library.'
