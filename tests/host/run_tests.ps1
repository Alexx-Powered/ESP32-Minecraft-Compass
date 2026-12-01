param(
    [string]$IdfPath = $env:IDF_PATH,
    [string]$VcVars
)
$ErrorActionPreference = 'Stop'
if (-not $IdfPath) {
    $previousDefault = 'D:\ESP\v5.5.5\esp-idf'
    if (-not (Test-Path -LiteralPath $previousDefault -PathType Container)) {
        throw 'Open an ESP-IDF PowerShell, set IDF_PATH, or pass -IdfPath pointing to your ESP-IDF checkout.'
    }
    $IdfPath = $previousDefault
}
if (-not (Test-Path -LiteralPath (Join-Path $IdfPath 'components/json/cJSON/cJSON.c') -PathType Leaf)) {
    throw "No ESP-IDF cJSON source in '$IdfPath'. Pass -IdfPath pointing to your ESP-IDF 5.5 checkout."
}
$idfRoot = (Resolve-Path -LiteralPath $IdfPath).Path
$projectPath = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$outputPath = Join-Path $projectPath 'build-host-tests'
$buildPath = Join-Path $outputPath 'cmake-windows'
New-Item -ItemType Directory -Path $buildPath -Force | Out-Null

# Use an active developer shell when available. An explicit -VcVars always
# selects that installation, including its CMake and NMake.
$steps = @()
if (-not $VcVars -and -not (Get-Command cl.exe -ErrorAction SilentlyContinue)) {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (Test-Path -LiteralPath $vswhere -PathType Leaf) {
        $installation = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if ($installation) { $VcVars = Join-Path $installation 'VC\Auxiliary\Build\vcvars64.bat' }
    }
    if (-not $VcVars) {
        throw 'Install Visual Studio C++ x64 build tools, use a Developer PowerShell, or pass -VcVars with the path to vcvars64.bat.'
    }
}
if ($VcVars) {
    if (-not (Test-Path -LiteralPath $VcVars -PathType Leaf)) {
        throw "vcvars64.bat not found at '$VcVars'. Supply the correct path using -VcVars."
    }
    $vcSetup = (Resolve-Path -LiteralPath $VcVars).Path
    $steps += "call `"$vcSetup`" >nul"
}
$steps += "cmake -G `"NMake Makefiles`" -DCMAKE_C_COMPILER=cl `"-DIDF_PATH:PATH=$idfRoot`" `"-DCMAKE_RUNTIME_OUTPUT_DIRECTORY:PATH=$outputPath`" `"$PSScriptRoot`""
$steps += 'cmake --build .'
$steps += 'ctest --output-on-failure'
Push-Location -LiteralPath $buildPath
try {
    & $env:ComSpec /d /s /c ($steps -join ' && ')
    if ($LASTEXITCODE -ne 0) { throw "Host build or tests failed with $LASTEXITCODE" }
} finally {
    Pop-Location
}
