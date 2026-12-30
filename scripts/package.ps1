param([string]$Output = 'dist/Lumi-M10.zip')
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $projectRoot
try {
    & npm.cmd --prefix client run build
    if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }
    & node.exe client/scripts/check-build.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Frontend size check failed.' }
    $virtualPython = Join-Path $projectRoot '.venv/Scripts/python.exe'
    @'
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile
import sys

output = Path(sys.argv[1]).resolve()
if output.suffix.lower() != ".zip":
    raise SystemExit("Choose a ZIP output file.")
output.parent.mkdir(parents=True, exist_ok=True)
files = [Path(".env.example"), Path("README.md"), Path("server/alembic.ini"),
         Path("server/requirements.txt"), Path("server/constraints.txt"), Path("client/package.json"),
         Path("client/package-lock.json"), Path("client/index.html")]
for child in ["docs", "scripts", "server/app", "server/migrations", "server/tests", "client/src", "client/public", "client/dist", "client/scripts", "client/e2e"]:
    files.extend(file for file in Path(child).rglob("*") if file.is_file() and "__pycache__" not in file.parts)
files.extend(Path("client").glob("*.config.*"))
files.extend(Path("client").glob("tsconfig*.json"))
files.extend(Path("server").glob("pytest.ini"))
with ZipFile(output, "w", ZIP_DEFLATED) as archive:
    for file in files:
        if file.is_file():
            if not file.resolve().is_relative_to(Path.cwd()):
                raise SystemExit(f"Packaging path escapes the project: {file}")
            archive.write(file, Path("Lumi") / file)
print(output)
'@ | & $virtualPython - $Output
    if ($LASTEXITCODE -ne 0) { throw 'Packaging failed.' }
} finally {
    Pop-Location
}
