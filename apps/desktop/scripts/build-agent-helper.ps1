# Builds the MCP helper for AI apps outside Thread (#117): public/resources/native/thread-mcp.exe.
$ErrorActionPreference = 'Stop'
$desktopRoot = Split-Path -Parent $PSScriptRoot
if (!(Get-Command go -ErrorAction SilentlyContinue)) { throw 'Go is required to build the MCP helper.' }
$source = Join-Path $desktopRoot 'native/mcp'
$output = Join-Path $desktopRoot 'public/resources/native'
New-Item -ItemType Directory -Path $output -Force | Out-Null
# go:embed cannot reach outside its module, so the shared tool list is copied in first.
Copy-Item -LiteralPath (Join-Path $desktopRoot 'public/electron/agent/tools.json') -Destination (Join-Path $source 'tools.json') -Force
$before = @{}
foreach ($name in @('GOOS', 'GOARCH', 'CGO_ENABLED', 'GOFLAGS', 'GOTOOLCHAIN')) { $before[$name] = [Environment]::GetEnvironmentVariable($name) }
# Exactly the Go of go.mod, which go downloads if this PC has another one: Go's own fixes come into the
# exe with it, and another version gives other bytes. Before a release run
#   go run golang.org/x/vuln/cmd/govulncheck@latest -mode binary public/resources/native/thread-mcp.exe
# and raise the toolchain line in go.mod if it finds something.
$toolchain = Select-String -LiteralPath (Join-Path $source 'go.mod') -Pattern '^toolchain (go[0-9.]+)$'
if (!$toolchain) { throw 'native/mcp/go.mod names no toolchain.' }
try {
  $env:GOTOOLCHAIN = $toolchain.Matches[0].Groups[1].Value
  $env:GOOS = 'windows'; $env:GOARCH = 'amd64'; $env:CGO_ENABLED = '0'; $env:GOFLAGS = '-mod=readonly'
  # -H windowsgui: no console window. -trimpath and -buildvcs=false: the same source gives the same
  # bytes on every build, and the app replaces the installed helper only when its bytes differ.
  & go -C $source build -trimpath -buildvcs=false -ldflags '-H windowsgui -s -w' -o (Join-Path $output 'thread-mcp.exe') .
  if ($LASTEXITCODE -ne 0) { throw 'MCP helper compilation failed.' }
} finally {
  foreach ($name in $before.Keys) { [Environment]::SetEnvironmentVariable($name, $before[$name]) }
}
Write-Output 'Built Thread MCP helper (x64).'
