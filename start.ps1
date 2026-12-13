$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

# Toolchain fallback for machines bootstrapped by the first-version build.
$tools = Join-Path $env:LOCALAPPDATA 'AgentTarmac\tools'
if (-not (Test-Path $tools)) {
    $tools = Join-Path $env:LOCALAPPDATA 'AgencyShell\tools'
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    $node = Get-ChildItem $tools -Directory -Filter 'node-*-win-x64' -ErrorAction SilentlyContinue |
        Sort-Object Name -Descending | Select-Object -First 1
    if ($node) { $env:PATH = "$($node.FullName);$env:PATH" }
}
if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    $cargo = Join-Path $tools 'cargo\bin'
    if (Test-Path (Join-Path $cargo 'cargo.exe')) {
        $env:PATH = "$cargo;$env:PATH"
        $env:CARGO_HOME = Join-Path $tools 'cargo'
        $env:RUSTUP_HOME = Join-Path $tools 'rustup'
    }
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw 'Install Node.js 22+ and try again.'
}
if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    throw 'Install the stable Rust MSVC toolchain and try again.'
}
if (-not (Test-Path (Join-Path $PSScriptRoot 'node_modules'))) {
    npm.cmd ci
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
npm.cmd run tauri dev
exit $LASTEXITCODE
