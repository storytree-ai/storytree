# As the previous stable's fresh user, after the candidate's setup upgraded the install: what the seed left (read from
# seed.txt) reads back, the settings are as set, and Claude Code's storytree server answers with the hooks registered
# (contract 1.23). The setup's --force-run starts the upgraded app, so it is given time to answer first.
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
$ev = "$PSScriptRoot\ev"
New-Item -ItemType Directory -Force $ev | Out-Null
$seed = @{}
foreach ($line in (Get-Content -LiteralPath "$PSScriptRoot\seed.txt")) { $k, $v = $line -split ':\s*', 2; $seed[$k] = $v }
$arc = $seed['arc']; $increment = $seed['increment']
Set-Location -LiteralPath (Join-Path $env:USERPROFILE 'seedlib')
$read = New-Object System.Collections.Generic.List[string]
function Ask([string]$what, [scriptblock]$command) {
  $out = (& $command 2>&1 | Out-String)
  $script:read.Add("> $what"); $script:read.Add($out); $script:read.Add("exit: $LASTEXITCODE")
  $out
}
$arcRead = ''
$deadline = (Get-Date).AddMinutes(3)
do {
  $arcRead = Ask 'storytree arc show' { storytree arc show $arc }
  $answered = ($LASTEXITCODE -eq 0)
  if (-not $answered) { Start-Sleep 5 }
} while (-not $answered -and (Get-Date) -lt $deadline)
$reasons = New-Object System.Collections.Generic.List[string]
$incRead = if ($answered) { Ask 'storytree library read' { storytree library read $increment } } else { '' }
if ($answered -and $arcRead -match 'Seeded before the upgrade' -and $incRead -match 'Kept across the upgrade') { 'library: yes' }
else { $why = if (-not $answered) { 'the upgraded app did not answer in 3 minutes' } else { 'the seeded arc or increment does not read back' }; "library: no ($why)"; $reasons.Add("library: $why") }
$shown = Ask 'storytree settings show' { storytree settings show }
$idle = ($shown -split "`n" | Where-Object { $_ -match '^idle-after: ' } | Select-Object -First 1)
if ($shown -match '(?m)^idle-after: 45m' -and $shown -match '(?m)\(arcs\): off') { 'settings: yes' }
else { $why = if ($idle) { "idle-after reads $(($idle -replace '^idle-after:\s*', '').Trim())" } else { 'idle-after is not shown' }; if ($shown -notmatch '\(arcs\): off') { $why += '; the arcs surface is not off' }; "settings: no ($why)"; $reasons.Add("settings: $why") }
$mcp = Ask 'claude mcp get storytree' { & "$env:USERPROFILE\.local\bin\claude.exe" mcp get storytree }
$doctor = Ask 'storytree doctor' { storytree doctor }
$bad = @()
if ($mcp -notmatch 'Status:.*Connected') { $bad += "Claude Code's storytree server is not connected" }
if ($doctor -notmatch 'Hooks for Claude Code: registered') { $bad += 'the hooks for Claude Code are not registered' }
if ($bad) { "agent: no ($($bad -join ', '))"; $reasons.Add("agent: $($bad -join ', ')") } else { 'agent: yes' }
$read | Out-File -Encoding utf8 "$ev\upgrade-after.txt"
if ($reasons.Count) { "carried over: no ($($reasons -join '; '))" } else { 'carried over: yes' }
