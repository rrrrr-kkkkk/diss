$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $projectRoot
try {
    $hashFile = '.venv/.lumi-dependency-hashes'
    $dependencyHashes = (Get-FileHash -LiteralPath 'server/requirements.txt', 'server/constraints.txt', 'client/package-lock.json').Hash
    $savedHashes = if (Test-Path -LiteralPath $hashFile -PathType Leaf) { Get-Content -LiteralPath $hashFile }
    if (!$savedHashes -or (($dependencyHashes -join '|') -ne ($savedHashes -join '|')) -or
            !(Test-Path -LiteralPath '.env' -PathType Leaf) -or !(Test-Path -LiteralPath '.venv/Scripts/python.exe' -PathType Leaf) -or
            !(Test-Path -LiteralPath 'client/node_modules/vite/bin/vite.js' -PathType Leaf)) {
        & "$PSScriptRoot/setup.ps1"
    }
    & npm.cmd --prefix client run build
    if ($LASTEXITCODE -ne 0) { throw 'The frontend build failed.' }
    & node.exe client/scripts/check-build.mjs
    if ($LASTEXITCODE -ne 0) { throw 'The frontend exceeded its size budget.' }
    & "$PSScriptRoot/run.ps1" -Service Backend
} finally {
    Pop-Location
}
