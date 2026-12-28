param(
    [Parameter(Mandatory)]
    [ValidateSet('Backend', 'Frontend')]
    [string]$Service,

    [ValidateRange(1, 65535)]
    [int]$Port
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$virtualPython = Join-Path $projectRoot '.venv/Scripts/python.exe'
$client = Join-Path $projectRoot 'client'
$viteEntry = Join-Path $client 'node_modules/vite/bin/vite.js'
if (!(Test-Path -LiteralPath $virtualPython -PathType Leaf) -or
    !(Test-Path -LiteralPath $viteEntry -PathType Leaf)) {
    throw 'Run scripts/setup.ps1 before starting Lumi.'
}

if ($Service -eq 'Backend') {
    $program = $virtualPython
    $arguments = @('-m', 'app')
    $workingDirectory = Join-Path $projectRoot 'server'
} else {
    $program = (Get-Command node.exe).Source
    $arguments = @($viteEntry)
    $workingDirectory = $client
}
if ($PSBoundParameters.ContainsKey('Port')) {
    $arguments += @('--port', $Port.ToString())
}

Push-Location -LiteralPath $workingDirectory
try {
    & $program @arguments
    $status = $LASTEXITCODE
} finally {
    Pop-Location
}
exit $status
