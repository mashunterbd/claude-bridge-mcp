<#
.SYNOPSIS
  Single-command setup and launcher for claude-bridge-mcp (Windows).

.DESCRIPTION
  Checks Git and Node.js (>= 18), clones claude-bridge-mcp if needed, and runs
  the cross-platform setup engine (setup.mjs) which handles:
    - OS/environment detection
    - Interactive PROJECT_DIRS, TUNNEL_RUN, TUNNEL_DOMAIN, and TUNNEL_TOKEN setup
    - Per-device MCP_TOKEN auto-generation (printed once & saved to MCP_TOKEN_BACKUP.txt)
    - cloudflared detection (custom path prompt OR auto-install)
    - cloudflared latest-version check with interactive yes/no update prompt
    - npm dependency installation, optional tests, and "npm start"
#>
param(
  [string]$Repo = "mashunterbd/claude-bridge-mcp",
  [string]$Branch = "main",
  [string]$TargetDir = (Join-Path $env:USERPROFILE "claude-bridge-mcp"),
  [string]$ProjectDirs = "",
  [string]$TunnelRun = "",
  [string]$TunnelDomain = "",
  [string]$TunnelToken = "",
  [switch]$NewToken,
  [switch]$KeepToken,
  [switch]$InstallCloudflared,
  [switch]$AutoUpdateCloudflared,
  [switch]$Test,
  [switch]$NoStart,
  [switch]$NonInteractive
)

$ErrorActionPreference = "Stop"

function Test-Command($name) {
  return $null -ne (Get-Command $name -ErrorAction SilentlyContinue)
}

if (-not (Test-Command "git")) {
  throw "Git is not installed. Install it first: winget install --id Git.Git -e"
}
if (-not (Test-Command "node")) {
  throw "Node.js (>= 18) is not installed. Install it first: winget install --id OpenJS.NodeJS.LTS -e"
}
if (-not (Test-Command "npm")) {
  throw "npm was not found on PATH. Reinstall Node.js LTS: winget install --id OpenJS.NodeJS.LTS -e"
}

$nodeVer = (node -v).Trim()
$nodeMajor = [int](($nodeVer -replace '^v', '').Split('.')[0])
if ($nodeMajor -lt 18) {
  throw "Node.js >= 18 is required (found $nodeVer)."
}

$resolvedTarget = [System.IO.Path]::GetFullPath($TargetDir)
$alreadyCloned = Test-Path (Join-Path $resolvedTarget ".git")
$hasPackageJson = Test-Path (Join-Path $resolvedTarget "package.json")

if (-not $alreadyCloned -and -not $hasPackageJson) {
  Write-Host "`n==> Cloning $Repo into $resolvedTarget" -ForegroundColor Cyan
  $parentDir = Split-Path -Parent $resolvedTarget
  if ($parentDir -and -not (Test-Path $parentDir)) {
    New-Item -ItemType Directory -Force -Path $parentDir | Out-Null
  }
  git clone --branch $Branch "https://github.com/$Repo.git" $resolvedTarget
  if ($LASTEXITCODE -ne 0) { throw "git clone failed." }
}

Set-Location $resolvedTarget

$nodeArgs = @("./setup.mjs")
if ($ProjectDirs) { $nodeArgs += @("--project-dirs", $ProjectDirs) }
if ($TunnelRun) { $nodeArgs += @("--tunnel-run", $TunnelRun) }
if ($TunnelDomain) { $nodeArgs += @("--tunnel-domain", $TunnelDomain) }
if ($TunnelToken) { $nodeArgs += @("--tunnel-token", $TunnelToken) }
if ($NewToken) { $nodeArgs += "--new-token" }
if ($KeepToken) { $nodeArgs += "--keep-token" }
if ($InstallCloudflared) { $nodeArgs += "--install-cloudflared" }
if ($AutoUpdateCloudflared) { $nodeArgs += "--auto-update-cloudflared" }
if ($Test) { $nodeArgs += "--test" }
if ($NoStart) { $nodeArgs += "--no-start" }
if ($NonInteractive) { $nodeArgs += "--non-interactive" }

& node @nodeArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
