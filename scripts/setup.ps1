$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot

function Invoke-LumiSetupCommand {
    param([string]$Program, [string[]]$Arguments)

    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Setup command failed with exit code ${LASTEXITCODE}: $Program $Arguments"
    }
}

Push-Location -LiteralPath $projectRoot
try {
    $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
    $npmCommand = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if (!$nodeCommand -or !$npmCommand) {
        throw 'Install Node.js 22.12 or later in the 22 series, or Node.js 24, then open a new terminal.'
    }
    $nodeVersion = [version]((& $nodeCommand.Source --version) -replace '^v', '')
    if (!(($nodeVersion.Major -eq 22 -and $nodeVersion.Minor -ge 12) -or $nodeVersion.Major -ge 24)) {
        throw "Unsupported Node.js version $nodeVersion. Install Node.js 22.12+ or 24."
    }

    $virtualPython = Join-Path $projectRoot '.venv/Scripts/python.exe'
    $checkPython = 'import sys; sys.exit(sys.version_info[:2] not in {(3, 12), (3, 13)})'
    if (!(Test-Path -LiteralPath $virtualPython -PathType Leaf)) {
        $pythonLauncher = Get-Command py.exe -ErrorAction SilentlyContinue
        if ($pythonLauncher) {
            & $pythonLauncher.Source -3.13 -c 'pass' 2>$null
            $pythonVersion = if ($LASTEXITCODE -eq 0) { '-3.13' } else { '-3.12' }
            Invoke-LumiSetupCommand $pythonLauncher.Source @($pythonVersion, '-m', 'venv', '.venv')
        } else {
            $pythonCommand = Get-Command python.exe -ErrorAction SilentlyContinue
            if (!$pythonCommand) { throw 'Install Python 3.12 or 3.13, then open a new terminal.' }
            Invoke-LumiSetupCommand $pythonCommand.Source @('-c', $checkPython)
            Invoke-LumiSetupCommand $pythonCommand.Source @('-m', 'venv', '.venv')
        }
    }

    Invoke-LumiSetupCommand $virtualPython @('-c', $checkPython)
    Invoke-LumiSetupCommand $virtualPython @('-m', 'pip', 'install', '-r', 'server/requirements.txt', '-c', 'server/constraints.txt')
    Invoke-LumiSetupCommand $virtualPython @('-m', 'pip', 'check')

    @'
from pathlib import Path
from secrets import token_urlsafe
import sys

sys.path.insert(0, "server")
from app.core.config import access_token, environment

target = Path(".env")
if not target.exists():
    template = Path(".env.example").read_text(encoding="utf-8-sig")
    with target.open("x", encoding="utf-8") as file:
        file.write(template.replace("LOCAL_API_TOKEN=", "LOCAL_API_TOKEN=" + token_urlsafe(32), 1))
    print("Created .env with a new local access token.")
access_token(environment())
'@ | & $virtualPython -
    if ($LASTEXITCODE -ne 0) { throw 'Could not initialize or validate .env.' }

    $previousScarfSetting = $env:SCARF_ANALYTICS
    try {
        $env:SCARF_ANALYTICS = 'false'
        Invoke-LumiSetupCommand $npmCommand.Source @('--prefix', 'client', 'ci', '--no-audit')
    } finally {
        $env:SCARF_ANALYTICS = $previousScarfSetting
    }
    Invoke-LumiSetupCommand $virtualPython @('-m', 'alembic', '-c', 'server/alembic.ini', 'upgrade', 'head')
    Invoke-LumiSetupCommand $virtualPython @('-m', 'alembic', '-c', 'server/alembic.ini', 'current')
    (Get-FileHash -LiteralPath 'server/requirements.txt', 'server/constraints.txt', 'client/package-lock.json').Hash |
        Set-Content -LiteralPath '.venv/.lumi-dependency-hashes'
    Write-Host 'Lumi setup complete. Run scripts/run.ps1 for Backend and Frontend in separate terminals.'
} finally {
    Pop-Location
}
