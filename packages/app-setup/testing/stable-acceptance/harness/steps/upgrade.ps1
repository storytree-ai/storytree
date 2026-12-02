# As the previous stable's fresh user: the candidate's own Windows setup, from its release's latest.yml and checked
# against the sha512 there, run over the install with the arguments the app's updater gives it (--updated /S
# --force-run), as electron-updater installs a release (contract 1.23).
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$ev = "$PSScriptRoot\ev"
New-Item -ItemType Directory -Force $ev | Out-Null
$app = "$env:LOCALAPPDATA\Programs\storytree-0.3"
$base = 'https://github.com/storytree-ai/storytree/releases/download/v@VERSION@'
$details = New-Object System.Collections.Generic.List[string]
function Result([string]$line) { $details | Out-File -Encoding utf8 "$ev\upgrade.txt"; $line }
try {
  $yml = [Text.Encoding]::UTF8.GetString((Invoke-WebRequest -UseBasicParsing "$base/latest.yml").Content)
  $file = [regex]::Match($yml, '(?m)^path:\s*(\S+)').Groups[1].Value
  $sha = [regex]::Match($yml, '(?m)^sha512:\s*(\S+)').Groups[1].Value
  $details.Add("latest.yml: path $file, sha512 $sha")
  if (-not $file -or -not $sha) { return (Result 'upgraded: no (the release''s latest.yml names no setup or sha512)') }
  $setup = "$PSScriptRoot\$file"
  Invoke-WebRequest -UseBasicParsing "$base/$file" -OutFile $setup
  $got = [Convert]::ToBase64String([Security.Cryptography.SHA512]::Create().ComputeHash([IO.File]::ReadAllBytes($setup)))
  $details.Add("downloaded sha512 $got")
  if ($got -ne $sha) { Remove-Item -LiteralPath $setup -Force; return (Result 'upgraded: no (the downloaded setup''s sha512 does not match latest.yml)') }
} catch { return (Result "upgraded: no (the setup could not be fetched: $($_.Exception.Message))") }
# The app is stopped as the previous stable's own updater stops it, and waited for, as app.ps1 does.
$running = @(Get-Process | Where-Object { $_.Path -like "$app\*" })
$running | Stop-Process -Force -ErrorAction SilentlyContinue
$running | Wait-Process -Timeout 60 -ErrorAction SilentlyContinue
$t = Get-Date
$p = Start-Process -FilePath $setup -ArgumentList "--updated /S --force-run /D=$app" -PassThru
$null = $p.Handle
if (-not $p.WaitForExit(600000)) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; Remove-Item -LiteralPath $setup -Force; return (Result 'upgraded: no (the setup did not end in 10 minutes)') }
$details.Add("setup exit: $($p.ExitCode); seconds: $([int]((Get-Date) - $t).TotalSeconds)")
Remove-Item -LiteralPath $setup -Force -ErrorAction SilentlyContinue
$now = (Get-Item "$app\storytree-0.3.exe").VersionInfo.ProductVersion
$details.Add("app: $now")
if ($p.ExitCode -ne 0) { return (Result "upgraded: no (setup exit $($p.ExitCode))") }
if (-not $now.StartsWith('@VERSION@')) { return (Result "upgraded: no (the app is still $now)") }
Result "upgraded: yes (app $now)"
