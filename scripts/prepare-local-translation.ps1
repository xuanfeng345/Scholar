param(
    [Parameter(Mandatory = $true)]
    [string]$ScholarDirectory
)

$ErrorActionPreference = 'Stop'
$application = (Resolve-Path -LiteralPath $ScholarDirectory).Path
if (!(Test-Path -LiteralPath (Join-Path $application 'Scholar.exe') -PathType Leaf)) {
    throw 'Choose the folder containing Scholar.exe.'
}
$destination = Join-Path $application 'translation-engine'
if (Test-Path -LiteralPath $destination) {
    throw 'This Scholar folder already has a translation-engine directory.'
}
$node = (Get-Command node.exe -ErrorAction Stop).Source
$nodeVersion = (& $node --version).Trim()
if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch '^v\d+\.\d+\.\d+$' -or
    (& $node -p 'process.arch').Trim() -ne 'x64') {
    throw 'An official Windows x64 Node.js installation is required for setup.'
}
$checksums = (Invoke-WebRequest -Uri "https://nodejs.org/dist/$nodeVersion/SHASUMS256.txt").Content
$expected = ([regex]::Match($checksums,'(?m)^([0-9a-f]{64})\s+win-x64/node.exe\r?$')).Groups[1].Value
if (!$expected -or (Get-FileHash -LiteralPath $node).Hash -ne $expected) {
    throw 'The Node.js executable does not match the official checksum.'
}

$stage = Join-Path $application ('translation-engine-stage-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null
Copy-Item -LiteralPath $node -Destination (Join-Path $stage 'node.exe')
Invoke-WebRequest -Uri "https://raw.githubusercontent.com/nodejs/node/$nodeVersion/LICENSE" -OutFile (Join-Path $stage 'NODE-LICENSE.txt')
& npm install --prefix $stage --no-audit --no-fund --ignore-scripts --registry https://registry.npmjs.org/ mtranserver@5.4.6
if ($LASTEXITCODE -ne 0) { throw "MTranServer installation failed in $stage." }

$keys = @('MT_CONFIG_DIR', 'MT_MODEL_DIR', 'MT_LOG_DIR', 'MT_CPU_ONLY')
$prior = @{}
foreach ($key in $keys) { $prior[$key] = [Environment]::GetEnvironmentVariable($key, 'Process') }
try {
    $env:MT_CONFIG_DIR = Join-Path $stage 'config'
    $env:MT_MODEL_DIR = Join-Path $stage 'models'
    $env:MT_LOG_DIR = Join-Path $stage 'logs'
    $env:MT_CPU_ONLY = 'true'
    & $node (Join-Path $stage 'node_modules/mtranserver/dist/main.js') --no-check-update --download en_zh
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath (Join-Path $stage 'config/records.json'))) {
        throw "English-to-Chinese model preparation failed in $stage."
    }
} finally {
    foreach ($key in $keys) { [Environment]::SetEnvironmentVariable($key, $prior[$key], 'Process') }
}
if (Test-Path -LiteralPath $destination) {
    throw "Another setup installed the component while this command was running. Prepared files: $stage"
}
Move-Item -LiteralPath $stage -Destination $destination
Write-Output $destination
