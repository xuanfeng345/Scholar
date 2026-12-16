param(
    [Parameter(Mandatory = $true, ParameterSetName = 'App')][string]$ScholarDirectory,
    [Parameter(Mandatory = $true, ParameterSetName = 'Build')][string]$RuntimeDirectory
)
$ErrorActionPreference = 'Stop'
if ($ScholarDirectory) {
    $appPath = (Resolve-Path -LiteralPath $ScholarDirectory).Path
    if (!(Test-Path -LiteralPath (Join-Path $appPath 'Scholar.exe') -PathType Leaf)) {
        throw 'Choose the folder containing Scholar.exe.'
    }
    $destination = Join-Path $appPath 'translation-engine'
} else {
    $destination = [IO.Path]::GetFullPath($RuntimeDirectory)
}
if (Test-Path -LiteralPath $destination) { throw "Destination already exists: $destination" }
$node = (Get-Command node.exe -ErrorAction Stop).Source
if ((Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash -ne '995a3fb3cefad590cd3f4b321532a4b9582fb9c6575320ed2e3e894caac3e362') {
    throw 'Use the official Windows x64 Node.js v22.19.0 binary to build this runtime.'
}
$stage = $destination + '-stage-' + [guid]::NewGuid().ToString('N')
$null = New-Item -ItemType Directory -Path $stage
Copy-Item -LiteralPath $node -Destination (Join-Path $stage 'node.exe')
Invoke-WebRequest -Uri 'https://raw.githubusercontent.com/nodejs/node/v22.19.0/LICENSE' -OutFile (Join-Path $stage 'NODE-LICENSE.txt')
Copy-Item -LiteralPath "$PSScriptRoot/model-runtime/package.json","$PSScriptRoot/model-runtime/package-lock.json" -Destination $stage
& npm.cmd ci --prefix $stage --no-audit --no-fund --ignore-scripts --registry https://registry.npmjs.org/
if ($LASTEXITCODE) { throw "MTranServer installation failed in $stage." }
$null = New-Item -ItemType Directory -Path "$stage/config"
Copy-Item -LiteralPath "$PSScriptRoot/../sidecars/parser/firefox-records.json" -Destination "$stage/config/records.json"
if (!(Test-Path -LiteralPath "$stage/node_modules/mtranserver/dist/main.js")) {
    throw 'Translation runtime is incomplete.'
}
[IO.Directory]::Move($stage, $destination)
Write-Output $destination
