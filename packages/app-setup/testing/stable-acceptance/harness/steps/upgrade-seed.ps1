# As the previous stable's fresh user: a project set up with an arc and an increment written, and two settings changed,
# for upgrade-check.ps1 to read back after the candidate's setup is run over this install (contract 1.23).
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
$ev = "$PSScriptRoot\ev"
New-Item -ItemType Directory -Force $ev | Out-Null
$said = @()
$failed = $null
function Run([string]$what, [scriptblock]$command) {
  $out = (& $command 2>&1 | Out-String)
  $script:said += "> $what", $out, "exit: $LASTEXITCODE"
  if ($LASTEXITCODE -ne 0 -and -not $script:failed) { $script:failed = "$what exited $LASTEXITCODE" }
  $out
}
$folder = Join-Path $env:USERPROFILE 'seedlib'
New-Item -ItemType Directory -Force $folder | Out-Null
Set-Location -LiteralPath $folder
$null = Run 'storytree doctor --set-up seedlib' { storytree doctor --set-up seedlib }
$arc = [regex]::Match((Run 'storytree arc new' { storytree arc new --title "Seeded before the upgrade" --intent "A record the upgrade must keep" --end-state "It reads the same after the upgrade" }), 'arc_[0-9a-f]{12}').Value
if (-not $arc -and -not $failed) { $failed = 'storytree arc new printed no arc id' }
$increment = ''
if ($arc) {
  $increment = [regex]::Match((Run 'storytree arc increment new' { storytree arc increment new --arc $arc --title "Kept across the upgrade" --objective "Reads back after the upgrade" --body "Seeded by the stable routine's upgrade check" }), 'increment_[0-9a-f]{12}').Value
  if (-not $increment -and -not $failed) { $failed = 'storytree arc increment new printed no increment id' }
}
$null = Run 'storytree settings set idle-after 45m' { storytree settings set idle-after 45m }
$null = Run 'storytree settings set surface arcs off' { storytree settings set surface arcs off }
Set-Content -LiteralPath "$PSScriptRoot\seed.txt" -Value @("arc: $arc", "increment: $increment") -Encoding ascii
$said | Out-File -Encoding utf8 "$ev\upgrade-seed.txt"
if ($failed) { "seeded: no ($failed)" } else { "seeded: yes ($arc, $increment)" }
