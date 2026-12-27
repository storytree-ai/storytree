# Contract 10.1 · Mick's laptop dispatcher loop (ADR-1179 D1, D3; ADR-1216 D4): what register-laptop-pool.ps1's logon task runs.
# Carried from storytree's packages/agent-pool/windows/laptop-pool.ps1, it runs this plugin's own launch.mjs pool (the one
# beside this folder, in the factory's clone), not storytree's, from the laptop's storytree checkout (where tsx and the
# lanes' worktrees are) with the laptop's machine file: started again at once when its own code changed (exit 3), after a
# pause otherwise, and paused while the lanes folder's pool-stop exists (the dispatcher ends on it once its running lane
# ends; delete the file to resume).
param(
  [Parameter(Mandatory = $true)] [string] $Checkout,
  [Parameter(Mandatory = $true)] [string] $Config,
  [string] $Node = 'node'
)

$ErrorActionPreference = 'Continue'
$env:AGENT_POOL_CONFIG = $Config
$launch = Join-Path (Split-Path -Parent $PSScriptRoot) 'src\launch.mjs'
$lanes = ([System.IO.File]::ReadAllText($Config) | ConvertFrom-Json).lanes
if (-not $lanes) { $lanes = Join-Path $env:USERPROFILE '.storytree\agent-pool' }
$stop = Join-Path $lanes 'pool-stop'
$log = Join-Path $lanes 'pool-loop.log'

function Say([string] $message) {
  $at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
  [System.IO.File]::AppendAllText($log, "$at $message`n")
}

Set-Location -LiteralPath $Checkout
Say "dispatcher loop started in $Checkout, running $launch"
$paused = $false
while ($true) {
  if (Test-Path -LiteralPath $stop) {
    if (-not $paused) { Say 'paused by pool-stop'; $paused = $true }
    Start-Sleep -Seconds 60
    continue
  }
  if ($paused) { Say 'pool-stop removed: resuming'; $paused = $false }
  & $Node --import tsx $launch pool 2>&1 | ForEach-Object { Say "$_" }
  $code = $LASTEXITCODE
  Say "dispatcher exited $code"
  if ($code -eq 3) { continue }                              # its own code changed: start again on the new code
  if ($code -eq 75) { Start-Sleep -Seconds 900; continue }   # an engine failing at once: look again in a quarter hour
  Start-Sleep -Seconds 60                                    # stopped (0), another dispatcher running (1), or a crash
}
