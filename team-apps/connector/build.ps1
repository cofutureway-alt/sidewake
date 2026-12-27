# Builds the Windows connector as one portable exe in connector/bin.
#   powershell -ExecutionPolicy Bypass -File build.ps1 [-Cargo <path to cargo.exe>]
param([string]$Cargo)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$target = 'x86_64-pc-windows-msvc'

if (-not $Cargo) {
    $onPath = Get-Command cargo.exe -ErrorAction SilentlyContinue
    if ($onPath) { $Cargo = $onPath.Source }
}
if (-not $Cargo) {
    # The toolchain kept inside the project, without any system setting.
    $cache = [IO.Path]::GetFullPath((Join-Path $root '..\..\.build-cache'))
    $cached = Join-Path $cache 'cargo\bin\cargo.exe'
    if (Test-Path -LiteralPath $cached) {
        $Cargo = $cached
        $env:RUSTUP_HOME = Join-Path $cache 'rustup'
        $env:CARGO_HOME = Join-Path $cache 'cargo'
        if (-not $env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR = Join-Path $cache 'connector-target' }
    }
}
if (-not $Cargo -or -not (Test-Path -LiteralPath $Cargo)) {
    throw 'cargo was not found. Install Rust from https://rustup.rs or pass -Cargo <path>.'
}

# Cargo reads .cargo/config.toml (static C runtime) from the current folder.
Push-Location -LiteralPath $root
try {
    & $Cargo build --release --target $target
    if ($LASTEXITCODE -ne 0) { throw 'The connector did not build.' }
    $targetDir = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $root 'target' }
} finally { Pop-Location }

$bin = Join-Path $root 'bin'
New-Item -ItemType Directory -Path $bin -Force | Out-Null
$exe = Join-Path $bin 'Sidewake-Connector.exe'
Copy-Item -LiteralPath (Join-Path $targetDir "$target\release\sidewake-connector.exe") -Destination $exe -Force
$size = (Get-Item -LiteralPath $exe).Length
Write-Output ('{0}: {1:N0} bytes ({2:N2} MB)' -f $exe, $size, ($size / 1MB))
