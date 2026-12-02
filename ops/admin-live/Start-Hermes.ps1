param(
  [string]$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path,
  [int]$Port = 5190,
  [string]$Commit = "",
  [switch]$StopExisting,
  [switch]$AllowLegacyIdentityMigration
)

# Starts Hermes - the PhantomForce API backend (owner login, org APIs, Asset
# Cloud, Competitor Intelligence, PhantomPlay, agent runs). This is the twin of
# Start-AdminLive.ps1 (which serves the static UI on 5177); the UI proxies API
# calls here. New server routes only go live when THIS process restarts, so the
# sync watches Hermes's /health commit and calls this script when a pull
# delivers new server code - the same hands-free model the static server uses.

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot 'workforce-startup.ps1')

function Get-ListeningPids {
  param([int]$LocalPort)
  $pattern = "[:.]$LocalPort\s+.*LISTENING\s+(\d+)$"
  netstat -ano | Select-String -Pattern $pattern | ForEach-Object {
    [int]$_.Matches[0].Groups[1].Value
  } | Sort-Object -Unique
}

function Read-DotEnvFile {
  param([string]$Path)

  $values = @{}
  if (!(Test-Path -LiteralPath $Path)) {
    return $values
  }

  foreach ($line in Get-Content -LiteralPath $Path) {
    if ($line -match '^\s*$' -or $line -match '^\s*#') {
      continue
    }
    if ($line -notmatch '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$') {
      continue
    }

    $key = $Matches[1]
    $value = $Matches[2].Trim()
    if (
      ($value.StartsWith('"') -and $value.EndsWith('"')) -or
      ($value.StartsWith("'") -and $value.EndsWith("'"))
    ) {
      $value = $value.Substring(1, $value.Length - 2)
    }
    $values[$key] = $value
  }

  return $values
}

function Test-DockerEngine {
  param([System.Management.Automation.CommandInfo]$DockerCommand)

  $probe = $null
  try {
    # `docker info` can wait forever when Docker Desktop still has processes
    # but its engine is wedged. Keep the unattended auth recovery bounded so
    # the hourly watcher can repair the database instead of hanging with the
    # sign-in gate stuck on "Connecting".
    $startInfo = New-Object System.Diagnostics.ProcessStartInfo
    $startInfo.FileName = $DockerCommand.Source
    $startInfo.Arguments = 'info --format "{{.ServerVersion}}"'
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $probe = [System.Diagnostics.Process]::Start($startInfo)
    if (-not $probe.WaitForExit(5000)) {
      try { $probe.Kill() } catch {}
      try { $probe.WaitForExit(2000) | Out-Null } catch {}
      return $false
    }
    return ($probe.ExitCode -eq 0)
  } catch {
    # An unavailable engine is a health result, not a launcher failure.
    return $false
  } finally {
    if ($probe) { $probe.Dispose() }
  }
}

function Restart-StaleDockerDesktop {
  param([string]$DesktopPath)

  $installRoot = [System.IO.Path]::GetFullPath((Split-Path -Parent $DesktopPath))
  $allowedNames = @("Docker Desktop", "com.docker.backend", "com.docker.build", "docker")
  $targets = foreach ($name in $allowedNames) {
    Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object {
      $_.Path -and
      [System.IO.Path]::GetFullPath($_.Path).StartsWith($installRoot, [System.StringComparison]::OrdinalIgnoreCase)
    }
  }
  foreach ($target in $targets) {
    Stop-Process -Id $target.Id -Force -ErrorAction SilentlyContinue
  }
  if (@($targets).Count -gt 0) {
    Start-Sleep -Seconds 2
  }
}

function Ensure-DockerEngine {
  param([System.Management.Automation.CommandInfo]$DockerCommand)

  if (Test-DockerEngine -DockerCommand $DockerCommand) {
    return
  }

  $dockerDesktop = Join-Path $env:ProgramFiles "Docker\Docker\Docker Desktop.exe"
  if (!(Test-Path -LiteralPath $dockerDesktop)) {
    throw "Local database recovery needs Docker Desktop, but Docker Desktop is not installed."
  }

  $desktopRunning = Get-Process -Name "Docker Desktop" -ErrorAction SilentlyContinue
  if ($desktopRunning) {
    # Give an ordinary in-progress startup a short grace period. If the engine
    # remains unavailable, every Docker container is already unreachable, so a
    # targeted Desktop restart is the recoverable way to restore account auth.
    $warmupDeadline = (Get-Date).AddSeconds(12)
    do {
      Start-Sleep -Seconds 2
      if (Test-DockerEngine -DockerCommand $DockerCommand) {
        return
      }
    } while ((Get-Date) -lt $warmupDeadline)
    Restart-StaleDockerDesktop -DesktopPath $dockerDesktop
  }
  Start-Process -FilePath $dockerDesktop -ArgumentList "--minimized" -WindowStyle Hidden | Out-Null

  $deadline = (Get-Date).AddSeconds(150)
  do {
    Start-Sleep -Seconds 2
    if (Test-DockerEngine -DockerCommand $DockerCommand) {
      return
    }
  } while ((Get-Date) -lt $deadline)

  throw "Docker Desktop did not make its engine available within 150 seconds."
}

function Test-PostgresProtocol {
  param(
    [string]$HostName = "127.0.0.1",
    [int]$Port = 5432,
    [int]$TimeoutMs = 2000
  )

  $client = $null
  try {
    $client = [System.Net.Sockets.TcpClient]::new()
    $connect = $client.ConnectAsync($HostName, $Port)
    if (-not $connect.Wait($TimeoutMs) -or -not $client.Connected) {
      return $false
    }

    # PostgreSQL answers this SSLRequest with S, N, or E. A reserved Docker
    # proxy port with no database behind it accepts TCP but never answers, so
    # a plain port check cannot distinguish it from a healthy database.
    $stream = $client.GetStream()
    $stream.ReadTimeout = $TimeoutMs
    $stream.WriteTimeout = $TimeoutMs
    [byte[]]$sslRequest = @(0, 0, 0, 8, 4, 210, 22, 47)
    $stream.Write($sslRequest, 0, $sslRequest.Length)
    $reply = $stream.ReadByte()
    return $reply -in 69, 78, 83 # E, N, S
  } catch {
    return $false
  } finally {
    if ($client) { $client.Dispose() }
  }
}

function Ensure-LocalDatabase {
  param([hashtable]$ServerEnv)

  if ([string]$ServerEnv["PHANTOMFORCE_AUTH_PROVIDER"] -ne "database") {
    return
  }

  $databaseUrl = [string]$ServerEnv["DATABASE_URL"]
  if ($databaseUrl -notmatch '@(?:127\.0\.0\.1|localhost):5432(?:/|\?)') {
    return
  }

  if (Test-PostgresProtocol -HostName "127.0.0.1" -Port 5432) {
    return
  }

  $docker = Get-Command docker -ErrorAction SilentlyContinue
  if (-not $docker) {
    throw "Database auth requires local PostgreSQL, but Docker was not found and port 5432 is closed."
  }

  # Windows can launch this task before Docker Desktop has opened its engine.
  # Bring the dependency up silently and wait for it instead of making the
  # owner start Codex or Docker by hand after every reboot.
  Ensure-DockerEngine -DockerCommand $docker

  $container = if ($env:PHANTOMFORCE_POSTGRES_CONTAINER) {
    $env:PHANTOMFORCE_POSTGRES_CONTAINER
  } else {
    "phantomforce-postgres-launch"
  }
  # Docker can report its engine ready a few seconds before saved containers
  # are visible. Wait through that startup window instead of falsely treating
  # the production database as deleted.
  $containerDeadline = (Get-Date).AddSeconds(30)
  $inspectExit = 1
  $running = $null
  do {
    $running = & $docker.Source container inspect --format "{{.State.Running}}" $container 2>$null
    $inspectExit = $LASTEXITCODE
    if ($inspectExit -eq 0) { break }
    Start-Sleep -Seconds 1
  } while ((Get-Date) -lt $containerDeadline)
  if ($inspectExit -ne 0) {
    throw "Database auth requires the missing PostgreSQL container '$container'."
  }

  if ([string]$running -ne "true") {
    & $docker.Source start $container | Out-Null
    if ($LASTEXITCODE -ne 0) {
      throw "Failed to start PostgreSQL container '$container'."
    }
  }

  & $docker.Source update --restart unless-stopped $container | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "Failed to set the PostgreSQL restart policy for '$container'."
  }

  $deadline = (Get-Date).AddSeconds(30)
  do {
    if (Test-PostgresProtocol -HostName "127.0.0.1" -Port 5432) {
      return
    }
    Start-Sleep -Seconds 1
  } while ((Get-Date) -lt $deadline)

  throw "PostgreSQL container '$container' did not become reachable on 127.0.0.1:5432."
}

function Get-PFHermesStartupMutexName {
  param([string]$Root)
  $hash = [Security.Cryptography.SHA256]::Create()
  try { $digest = $hash.ComputeHash([Text.Encoding]::UTF8.GetBytes([IO.Path]::GetFullPath($Root).TrimEnd('\').ToLowerInvariant())) }
  finally { $hash.Dispose() }
  return 'Global\PhantomForce.HermesStartup.' + ([BitConverter]::ToString($digest).Replace('-','').ToLowerInvariant())
}

function Get-PFStartupCommandArguments {
  param([string]$CommandLine)
  if ([string]::IsNullOrWhiteSpace($CommandLine) -or $CommandLine.Length -gt 32768) { return @() }
  if (-not ('PFHermesStartupArgumentsV1' -as [type])) {
    Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class PFHermesStartupArgumentsV1 {
 [DllImport("shell32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CommandLineToArgvW(string text,out int count);
 [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
 public static string[] Split(string text) { int count; IntPtr memory=CommandLineToArgvW(text,out count); if(memory==IntPtr.Zero) return new string[0];
  try { if(count<1||count>256) return new string[0]; string[] result=new string[count]; for(int i=0;i<count;i++) result[i]=Marshal.PtrToStringUni(Marshal.ReadIntPtr(memory,i*IntPtr.Size)); return result; }
  finally { LocalFree(memory); }
 }
}
'@ -ErrorAction Stop
  }
  return [PFHermesStartupArgumentsV1]::Split($CommandLine)
}

function Get-PFStartupAbsoluteArgument {
  param([string]$Value)
  try {
    $candidate=$Value
    if ($Value.StartsWith('file:',[StringComparison]::OrdinalIgnoreCase)) {
      $uri = [Uri]$Value
      if (-not $uri.IsFile -or $uri.Host -or $uri.Query -or $uri.Fragment) { return $null }
      $candidate=$uri.LocalPath
    }
    # IsPathRooted also accepts drive-relative C:foo and current-drive \foo.
    # Neither identifies a process script independently of its working directory.
    if ($candidate -match '^[A-Za-z]:[\\/]' -or $candidate -match '^\\\\[^\\]+\\[^\\]+(?:\\|$)') { return [IO.Path]::GetFullPath($candidate) }
  } catch { }
  return $null
}

function Get-PFGoogleWriterClassification {
  param([string]$Root,[string]$CommandLine)
  if ([string]::IsNullOrWhiteSpace($CommandLine)) { return 'unknown' }
  try { $arguments = @(Get-PFStartupCommandArguments $CommandLine) } catch { return 'unknown' }
  if ($arguments.Count -lt 2 -or [IO.Path]::GetFileName($arguments[0]) -notin @('node','node.exe')) { return 'unknown' }
  $loader = Join-Path $Root 'node_modules\tsx\dist\loader.mjs'; $tsx = Join-Path $Root 'node_modules\tsx\dist\cli.mjs'
  $canonicalLoader = $false; $entry = $null
  for ($index = 1; $index -lt $arguments.Count; $index++) {
    $argument = $arguments[$index]
    if ($argument -in @('-e','--eval','-p','--print','--check','-c') -or $argument -match '^--(eval|print)=') { return 'potential' }
    if ($argument -in @('--import','--loader','--experimental-loader')) {
      if (++$index -ge $arguments.Count) { return 'unknown' }
      if ((Get-PFStartupAbsoluteArgument $arguments[$index]) -ne $loader) { return 'potential' }
      $canonicalLoader = $true; continue
    }
    if ($argument -match '^--(?:import|loader|experimental-loader)=(.*)$') { if ((Get-PFStartupAbsoluteArgument $Matches[1]) -ne $loader) { return 'potential' }; $canonicalLoader = $true; continue }
    if ($argument -in @('--no-warnings','--enable-source-maps','--disable-warning=ExperimentalWarning')) { continue }
    if ($argument.StartsWith('-')) { return 'potential' }
    if ((Get-PFStartupAbsoluteArgument $argument) -eq $tsx) { $canonicalLoader = $true; continue }
    $entry = $argument; break
  }
  if (-not $entry) { return 'other' }
  $absolute = Get-PFStartupAbsoluteArgument $entry; $relative = $entry.Replace('\','/')
  if ($canonicalLoader -and $absolute -eq (Join-Path $Root 'server\src\index.ts')) { return 'api' }
  if ($canonicalLoader -and $absolute -eq (Join-Path $Root 'server\scripts\bootstrap-native-google.ts')) { return 'bootstrap' }
  if ($canonicalLoader -and $absolute -eq (Join-Path $Root 'server\scripts\legacy-social-startup.ts')) { return 'bootstrap' }
  if ($canonicalLoader -and $absolute -eq (Join-Path $Root 'server\scripts\native-gmail-migration.ts')) { return 'bootstrap' }
  if ($canonicalLoader -and $absolute -eq (Join-Path $Root 'server\scripts\workforce-startup.ts')) { return 'bootstrap' }
  if ($canonicalLoader -and $relative -in @('src/index.ts','server/src/index.ts')) { return 'requires-receipt' }
  if ($canonicalLoader) { return 'potential' }
  if ($entry -match '(index\.(ts|js)|google|gmail)') { return 'potential' }
  return 'other'
}

function Invoke-PFStartupBoundedCapture {
  param([Diagnostics.ProcessStartInfo]$StartInfo,[int]$TimeoutMs=5000,[int]$MaximumCharacters=1048576,[string]$PrivateInput=$null,[object]$StartupBroker=$null)
  $probe=$null
  try {
    if ($TimeoutMs -lt 1 -or $TimeoutMs -gt 15000 -or $MaximumCharacters -lt 1 -or $MaximumCharacters -gt 1048576) { return $null }
    $StartInfo.UseShellExecute=$false; $StartInfo.CreateNoWindow=$true
    $StartInfo.RedirectStandardOutput=$true; $StartInfo.RedirectStandardError=$true
    if($StartupBroker -and [string]::IsNullOrEmpty($PrivateInput)){return $null}
    if(-not [string]::IsNullOrEmpty($PrivateInput)){
      if([Text.Encoding]::UTF8.GetByteCount($PrivateInput) -gt 16384){return $null}
      $StartInfo.RedirectStandardInput=$true
    }
    $StartInfo.StandardOutputEncoding=[Text.UTF8Encoding]::new($false,$true)
    $budget=[Diagnostics.Stopwatch]::StartNew(); $probe=[Diagnostics.Process]::Start($StartInfo)
    if($StartupBroker){$StartupBroker.BindChild($probe)}
    if(-not [string]::IsNullOrEmpty($PrivateInput)){
      $remaining=$TimeoutMs-[int]$budget.ElapsedMilliseconds
      if($remaining -le 0){return $null}
      $write=$probe.StandardInput.WriteAsync($PrivateInput+[Environment]::NewLine)
      if(-not $write.Wait($remaining)){return $null}
      $probe.StandardInput.Close()
    }
    $result=[Text.StringBuilder]::new(); $buffer=[char[]]::new(4096)
    while ($true) {
      $remaining=$TimeoutMs-[int]$budget.ElapsedMilliseconds
      if ($remaining -le 0) { return $null }
      $read=$probe.StandardOutput.ReadAsync($buffer,0,$buffer.Length)
      if (-not $read.Wait($remaining)) { return $null }
      $count=$read.Result
      if ($count -eq 0) { break }
      if ($result.Length+$count -gt $MaximumCharacters) { return $null }
      [void]$result.Append($buffer,0,$count)
    }
    $remaining=$TimeoutMs-[int]$budget.ElapsedMilliseconds
    if ($remaining -le 0 -or -not $probe.WaitForExit($remaining) -or $probe.ExitCode -ne 0) { return $null }
    return $result.ToString()
  } catch { return $null }
  finally {
    if ($probe) {
      try { if (-not $probe.HasExited) { $probe.Kill(); $null=$probe.WaitForExit(1000) } } catch { }
      $probe.Dispose()
    }
  }
}

function Get-PFGoogleProcessInventory {
  param([string]$Root)
  # Keep native calls and compilation inside the independent wall-clock budget.
  # Root is explicit: AST-imported fixture functions have a different PSScriptRoot.
  try {
    $helper=Join-Path $Root 'ops\admin-live\Get-GoogleWriterInventory.ps1'
    if (-not (Test-PFStartupPlainFile $helper 131072)) { return $null }
    $executable=Join-Path $PSHOME 'powershell.exe'
    if (-not [IO.File]::Exists($executable)) { $executable=Join-Path $PSHOME 'pwsh.exe' }
    $info=[Diagnostics.ProcessStartInfo]::new(); $info.FileName=$executable
    $info.Arguments='-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File '+(ConvertTo-PFStartupArgument $helper)+' -PrivateJson'
    $text=Invoke-PFStartupBoundedCapture $info 5000 1048576
    if ($null -eq $text) { return $null }
    $payload=ConvertFrom-Json $text
    $keys=@($payload.PSObject.Properties.Name)
    if ($payload.complete -isnot [bool] -or -not $payload.complete -or $keys.Count -ne 2 -or @($keys|Where-Object {$_ -notin @('complete','rows')}).Count -gt 0 -or $payload.rows -isnot [array] -or $payload.rows.Count -gt 128) { return $null }
    $ids=[Collections.Generic.HashSet[int]]::new()
    $result=@(foreach($row in $payload.rows) {
      $ticks=0L; $keys=@($row.PSObject.Properties.Name)
      if ($keys.Count -ne 4 -or @($keys|Where-Object {$_ -notin @('ProcessId','CommandLine','CreatedTicks','Image')}).Count -gt 0 -or -not (Test-PFStartupInteger $row.ProcessId 1 2147483647) -or -not $ids.Add([int]$row.ProcessId) -or $row.CommandLine -isnot [string] -or [string]::IsNullOrWhiteSpace($row.CommandLine) -or $row.CommandLine.Length -gt 32767 -or $row.CommandLine.Contains([char]0) -or $row.Image -isnot [string] -or $row.Image.Length -gt 32767 -or $row.Image.Contains([char]0) -or -not (Get-PFStartupAbsoluteArgument $row.Image) -or $row.CreatedTicks -isnot [string] -or $row.CreatedTicks -notmatch '^[0-9]{1,19}$' -or -not [long]::TryParse($row.CreatedTicks,[ref]$ticks) -or $ticks -le 0 -or $ticks -gt [DateTime]::MaxValue.Ticks) { throw 'Invalid process metadata.' }
      [pscustomobject]@{ProcessId=[int]$row.ProcessId;CommandLine=$row.CommandLine;Image=[IO.Path]::GetFullPath($row.Image);CreatedTicks=$ticks}
    })
    return [pscustomobject]@{rows=$result}
  } catch { return $null }
}

function Get-PFGoogleWriterSnapshot {
  param([string]$Root,[string]$StateDirectory,[string]$Node,[int]$LocalPort=5190)
  $known = @(); $unknown = $false; $rows = @(); $unverifiedWarm = $false
  $receiptIdentity=$null; $receiptChecked=$false; $receiptTransferred=$false
  try {
    $inventory=Get-PFGoogleProcessInventory $Root
    if ($null -eq $inventory) { throw 'Process inventory unavailable.' }
    $rows=@($inventory.rows)
    foreach ($row in $rows) {
      $kind = Get-PFGoogleWriterClassification $Root ([string]$row.CommandLine)
      if ($kind -in @('unknown','potential')) { $unknown = $true; continue }
      if ($kind -eq 'other') { continue }
      if ($kind -notin @('api','bootstrap','requires-receipt') -or $row.Image -ne $Node) { $unknown=$true; continue }
      $requiresReceipt=$kind -eq 'requires-receipt'
      if ($requiresReceipt) {
        if (-not $receiptChecked) {
          $receiptChecked=$true
          if (Test-Path -LiteralPath (Get-PFHermesIdentityPath $Root $StateDirectory $LocalPort)) { $receiptIdentity=Get-PFCoreStartupIdentity $Root $Node $StateDirectory $LocalPort '' }
        }
        if (-not $receiptIdentity.receiptPresent -or -not $receiptIdentity.writer -or $receiptIdentity.invalid -or $receiptIdentity.writer.identitySource -cne 'receipt' -or $receiptIdentity.writer.id -ne $row.ProcessId -or $receiptIdentity.writer.created -ne $row.CreatedTicks) { $unknown=$true; continue }
        $kind='api'
      }
      $process = $null
      try {
        $process = [Diagnostics.Process]::GetProcessById([int]$row.ProcessId)
        $null = $process.Handle # Pin this process object; never kill a later PID reuse.
        if ($process.HasExited) { $process.Dispose(); continue }
        $created = $process.StartTime.ToUniversalTime().Ticks
        if ($row.CreatedTicks -isnot [long] -or $row.CreatedTicks -ne $created -or $process.MainModule.FileName -ne $Node) { throw 'Process identity changed.' }
        if ($requiresReceipt) { $known+= $receiptIdentity.writer; $receiptTransferred=$true }
        else { $known += [pscustomobject]@{ id = [int]$process.Id; kind = $kind; created = $created; process = $process }; $process = $null }
      } catch { $unknown = $true } finally { if ($process) { $process.Dispose() } }
    }
    $pidFile = Join-Path $StateDirectory 'hermes.pid'
    if (Test-Path -LiteralPath $pidFile) {
      $info = Get-Item -LiteralPath $pidFile
      if ($info.Length -gt 32 -or ($info.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { $unknown = $true }
      else {
        $text = (Read-PFStartupPrivateText $pidFile 32).Trim(); $warmPid = 0
        if (-not [int]::TryParse($text,[ref]$warmPid) -or $warmPid -lt 1) { $unknown = $true }
        elseif (@($known | Where-Object { $_.id -eq $warmPid -and $_.kind -eq 'api' }).Count -eq 0) {
          try { $warm = [Diagnostics.Process]::GetProcessById($warmPid); try { if (-not $warm.HasExited) { $unknown = $true; $unverifiedWarm = $true } } finally { $warm.Dispose() } }
          catch [ArgumentException] { }
        }
      }
    }
  } catch { $unknown = $true }
  finally { if ($receiptIdentity -and $receiptIdentity.writer -and -not $receiptTransferred) { $receiptIdentity.writer.process.Dispose() } }
  # Even when native inventory failed, a live PID-only warming marker must not silently
  # become permission to start a second copy of the legacy production API.
  if (-not $unverifiedWarm) {
    try {
      $pidFile = Join-Path $StateDirectory 'hermes.pid'
      if ((Test-PFStartupPlainFile $pidFile 32)) {
        $warmPid = 0
        if ([int]::TryParse((Read-PFStartupPrivateText $pidFile 32).Trim(),[ref]$warmPid) -and $warmPid -gt 0 -and @($known | Where-Object {$_.id -eq $warmPid -and $_.kind -eq 'api'}).Count -eq 0) {
          try { $warm = [Diagnostics.Process]::GetProcessById($warmPid); try { if (-not $warm.HasExited) { $unknown=$true; $unverifiedWarm=$true } } finally { $warm.Dispose() } } catch [ArgumentException] { }
        }
      }
    } catch { $unknown=$true }
  }
  return [pscustomobject]@{ known = @($known); complete = (-not $unknown); unverifiedWarm = $unverifiedWarm }
}

function Get-PFHermesIdentityPath {
  param([string]$Root,[string]$StateDirectory,[int]$LocalPort)
  $name = (Get-PFHermesStartupMutexName $Root).Split('.')[-1]
  return (Join-Path $StateDirectory ('hermes.' + $name + '.' + $LocalPort + '.identity.json'))
}

function Test-PFStartupPlainFile {
  param([string]$Path,[int]$MaximumBytes)
  try {
    $current = [IO.Path]::GetFullPath($Path)
    while ($current) {
      $attributes = [IO.File]::GetAttributes($current)
      if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }
      $current = [IO.Path]::GetDirectoryName($current)
    }
    $info = Get-Item -LiteralPath $Path
    return (-not $info.PSIsContainer -and $info.Length -le $MaximumBytes)
  } catch { return $false }
}

function Test-PFStartupInteger {
  param([object]$Value,[long]$Minimum,[long]$Maximum)
  return (($Value -is [int] -or $Value -is [long]) -and $Value -ge $Minimum -and $Value -le $Maximum)
}

function Read-PFStartupPrivateText {
  param([string]$Path,[int]$MaximumBytes)
  $handle=$null;$bytes=$null
  try {
    if (-not (Test-PFStartupPlainFile $Path $MaximumBytes)) { return $null }
    $handle=[IO.FileStream]::new($Path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    if ($handle.Length -gt $MaximumBytes) { return $null }
    $bytes=[IO.MemoryStream]::new();$buffer=[byte[]]::new([Math]::Min(4096,$MaximumBytes+1))
    do { $read=$handle.Read($buffer,0,$buffer.Length);if($read -gt 0){$bytes.Write($buffer,0,$read);if($bytes.Length -gt $MaximumBytes){return $null}} } while($read -gt 0)
    if (-not (Test-PFStartupPlainFile $Path $MaximumBytes)) { return $null }
    return [Text.UTF8Encoding]::new($false,$true).GetString($bytes.ToArray())
  } catch { return $null } finally {if($bytes){$bytes.Dispose()};if($handle){$handle.Dispose()}}
}

function Read-PFHermesHealth {
  param([int]$LocalPort)
  $response = $null; $stream = $null; $request = $null; $budget = [Diagnostics.Stopwatch]::StartNew()
  try {
    $request = [Net.HttpWebRequest]::Create('http://127.0.0.1:' + $LocalPort + '/health')
    $request.AllowAutoRedirect = $false; $request.Proxy = $null; $request.Timeout = 3000; $request.ReadWriteTimeout = 3000; $request.Method = 'GET'
    $response = $request.GetResponse()
    if ([int]$response.StatusCode -ne 200 -or $response.ContentLength -gt 65536) { return $null }
    $stream = $response.GetResponseStream(); $bytes = [IO.MemoryStream]::new(); $buffer = [byte[]]::new(4096)
    try { do {
        $remaining = 6000 - $budget.ElapsedMilliseconds
        if ($remaining -le 0) { return $null }
        $readTask = $stream.ReadAsync($buffer,0,$buffer.Length)
        if (-not $readTask.Wait([int][Math]::Min(3000,$remaining))) { $request.Abort(); return $null }
        $read = $readTask.Result
        if ($read -gt 0) { $bytes.Write($buffer,0,$read); if ($bytes.Length -gt 65536) { return $null } }
      } while ($read -gt 0)
      $text = [Text.UTF8Encoding]::new($false,$true).GetString($bytes.ToArray()); return (ConvertFrom-Json -InputObject $text -ErrorAction Stop)
    } finally { $bytes.Dispose() }
  } catch { return $null } finally { if ($request) { $request.Abort() }; if ($stream) { $stream.Dispose() }; if ($response) { $response.Dispose() } }
}

function Test-PFHermesCommitAncestor {
  param([string]$Root,[string]$RunningCommit)
  if ($RunningCommit -cnotmatch '^[a-f0-9]{40}$') { return $false }
  $null = & git -C $Root merge-base --is-ancestor $RunningCommit HEAD 2>$null
  return ($LASTEXITCODE -eq 0)
}

function Read-PFHermesContractsFingerprint {
  param([string]$Root,[string]$Node)
  try {
    $text = & $Node (Join-Path $Root 'scripts\ensure-workspace-contracts.mjs') --repo-root $Root --check 2>$null
    if ($LASTEXITCODE -ne 0) { return $null }
    $value = ConvertFrom-Json -InputObject ($text -join [Environment]::NewLine)
    if ([string]$value.sourceHash -cnotmatch '^[a-f0-9]{64}$') { return $null }; return [string]$value.sourceHash
  } catch { return $null }
}

function Get-PFCoreStartupIdentity {
  param([string]$Root,[string]$Node,[string]$StateDirectory,[int]$LocalPort,[string]$ContractsHash,[switch]$AllowLegacyIdentityMigration)
  $process = $null; $receiptPath = Get-PFHermesIdentityPath $Root $StateDirectory $LocalPort; $receiptPresent = Test-Path -LiteralPath $receiptPath
  try {
    $listeners = @(Get-ListeningPids -LocalPort $LocalPort); $candidate = 0; $expectedStart = $null; $source = 'legacy'
    if ($receiptPresent) {
      if (-not (Test-PFStartupPlainFile $receiptPath 4096)) { throw 'Invalid identity receipt.' }
      $receipt = ConvertFrom-Json -InputObject (Read-PFStartupPrivateText $receiptPath 4096) -ErrorAction Stop
      $keys = @($receipt.PSObject.Properties.Name)
      if ($keys.Count -ne 6 -or @($keys | Where-Object {$_ -notin @('version','pid','startTimeUtcTicks','root','executable','port')}).Count -gt 0 -or
        -not (Test-PFStartupInteger $receipt.version 1 1) -or -not (Test-PFStartupInteger $receipt.pid 1 ([int]::MaxValue)) -or $receipt.startTimeUtcTicks -isnot [long] -or
        $receipt.root -ne $Root -or $receipt.executable -ne $Node -or -not (Test-PFStartupInteger $receipt.port 1 65535) -or $receipt.port -ne $LocalPort) { throw 'Invalid identity receipt.' }
      $candidate = [int]$receipt.pid; $expectedStart = $receipt.startTimeUtcTicks; $source = 'receipt'
    } else {
      # One-time migration for the old PID-only launcher. This is core identity,
      # never evidence that all Google writers are stopped or native is ready.
      if ($LocalPort -ne 5190 -or $listeners.Count -ne 1 -or $ContractsHash -cnotmatch '^[a-f0-9]{64}$') { throw 'Legacy identity unavailable.' }
      $pidPath = Join-Path $StateDirectory 'hermes.pid'
      if (-not (Test-PFStartupPlainFile $pidPath 32) -or -not [int]::TryParse((Read-PFStartupPrivateText $pidPath 32).Trim(),[ref]$candidate) -or $candidate -lt 1) { throw 'Legacy identity unavailable.' }
      if ($candidate -ne $listeners[0]) {
        if (-not $AllowLegacyIdentityMigration) { throw 'Legacy identity unavailable.' }
        $candidate = [int]$listeners[0]; $source = 'legacy-migration' # Never adopt or stop the stale marker PID.
      }
    }
    try { $process = [Diagnostics.Process]::GetProcessById($candidate) } catch [ArgumentException] { return [pscustomobject]@{ writer=$null; receiptPresent=$receiptPresent; invalid=$false } }
    $null = $process.Handle
    if ($process.HasExited -or $process.MainModule.FileName -ne $Node) { throw 'Process identity changed.' }
    $created = $process.StartTime.ToUniversalTime().Ticks
    if ($null -ne $expectedStart -and $created -ne $expectedStart) { throw 'Process identity changed.' }
    if ($source.StartsWith('legacy')) {
      $health = Read-PFHermesHealth $LocalPort
      if (-not $health -or $health.ok -ne $true -or $health.service -cne 'phantomforce-server' -or $health.contractsSourceHash -cne $ContractsHash -or
        -not (Test-PFHermesCommitAncestor $Root ([string]$health.commit))) { throw 'Legacy identity unavailable.' }
    }
    $again = @(Get-ListeningPids -LocalPort $LocalPort)
    if (($source.StartsWith('legacy') -and ($again.Count -ne 1 -or $again[0] -ne $candidate)) -or
      ($again.Count -gt 0 -and ($again.Count -ne 1 -or $again[0] -ne $candidate)) -or $process.HasExited -or $process.StartTime.ToUniversalTime().Ticks -ne $created) { throw 'Process identity changed.' }
    $writer = [pscustomobject]@{ id=[int]$candidate; kind='api'; created=$created; process=$process; port=$LocalPort; requireListener=$source.StartsWith('legacy'); identitySource=$source;
      identityRoot=$Root; identityNode=$Node; identityState=$StateDirectory; contractsHash=$ContractsHash; allowLegacyMigration=$AllowLegacyIdentityMigration.IsPresent }
    $process = $null
    return [pscustomobject]@{ writer=$writer; receiptPresent=$receiptPresent; invalid=$false }
  } catch { return [pscustomobject]@{ writer=$null; receiptPresent=$receiptPresent; invalid=$true } }
  finally { if ($process) { $process.Dispose() } }
}

function Write-PFHermesIdentityReceipt {
  param([string]$Root,[string]$Node,[string]$StateDirectory,[int]$LocalPort,[Diagnostics.Process]$Process)
  $pending = $null
  try {
    $null=$Process.Handle
    $Process.Refresh()
    if ($Process.HasExited -or $Process.MainModule.FileName -ne $Node) { return $false }
    $created=$Process.StartTime.ToUniversalTime().Ticks
    $listeners=@(Get-ListeningPids -LocalPort $LocalPort)
    if($listeners.Count -ne 1 -or $listeners[0] -ne $Process.Id){return $false}
    $path = Get-PFHermesIdentityPath $Root $StateDirectory $LocalPort
    $current = [IO.Path]::GetFullPath($StateDirectory)
    while ($current) { if (([IO.File]::GetAttributes($current) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }; $current = [IO.Path]::GetDirectoryName($current) }
    if ((Test-Path -LiteralPath $path) -and -not (Test-PFStartupPlainFile $path 4096)) { return $false }
    $text = ConvertTo-Json -InputObject ([ordered]@{version=1;pid=[int]$Process.Id;startTimeUtcTicks=$created;root=$Root;executable=$Node;port=$LocalPort}) -Compress
    $bytes = [Text.Encoding]::UTF8.GetBytes($text); if ($bytes.Length -gt 4096) { return $false }
    $pending = Join-Path $StateDirectory ('hermes.identity.' + [Guid]::NewGuid().ToString('N') + '.pending')
    $handle = [IO.FileStream]::new($pending,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try { $handle.Write($bytes,0,$bytes.Length); $handle.Flush($true) } finally { $handle.Dispose() }
    $Process.Refresh();$listeners=@(Get-ListeningPids -LocalPort $LocalPort)
    if($Process.HasExited -or $Process.StartTime.ToUniversalTime().Ticks -ne $created -or $Process.MainModule.FileName -ne $Node -or $listeners.Count -ne 1 -or $listeners[0] -ne $Process.Id){return $false}
    # PowerShell converts $null to an empty String for this overload; use its
    # explicit null-string sentinel so replacement of an existing receipt works.
    if (Test-Path -LiteralPath $path) { [IO.File]::Replace($pending,$path,[NullString]::Value) } else { [IO.File]::Move($pending,$path) }
    $pending = $null; return $true
  } catch { return $false }
  finally { if ($pending -and [IO.File]::Exists($pending)) { [IO.File]::Delete($pending) } }
}

function Stop-PFGoogleWriters {
  param([object[]]$Writers)
  $deadline = [DateTime]::UtcNow.AddSeconds(12); $stopped = @(); $complete = $true
  foreach ($writer in $Writers) {
    try {
      if (-not $writer.process.HasExited) {
        if ($writer.process.StartTime.ToUniversalTime().Ticks -ne $writer.created) { throw 'Process identity changed.' }
        if ($writer.PSObject.Properties.Name -contains 'identitySource' -and $writer.identitySource.StartsWith('legacy')) {
          if ((Read-PFHermesContractsFingerprint $writer.identityRoot $writer.identityNode) -cne $writer.contractsHash) { throw 'Contracts identity changed.' }
          $verified = Get-PFCoreStartupIdentity $writer.identityRoot $writer.identityNode $writer.identityState $writer.port $writer.contractsHash -AllowLegacyIdentityMigration:$writer.allowLegacyMigration
          try { if (-not $verified.writer -or $verified.writer.id -ne $writer.id -or $verified.writer.created -ne $writer.created) { throw 'Core API identity changed.' } }
          finally { if ($verified.writer) { $verified.writer.process.Dispose() } }
        }
        if ($writer.PSObject.Properties.Name -contains 'port') {
          $owners = @(Get-ListeningPids -LocalPort $writer.port)
          if (($writer.requireListener -and ($owners.Count -ne 1 -or $owners[0] -ne $writer.id)) -or ($owners.Count -gt 0 -and ($owners.Count -ne 1 -or $owners[0] -ne $writer.id))) { throw 'Listener identity changed.' }
        }
        $writer.process.Kill()
      }
      $remaining = [Math]::Max(0,[Math]::Min(5000,($deadline - [DateTime]::UtcNow).TotalMilliseconds))
      if (-not $writer.process.WaitForExit([int]$remaining)) { throw 'Writer did not exit.' }
      $stopped += [int]$writer.id
    } catch { $complete = $false }
  }
  return [pscustomobject]@{ complete = $complete; stoppedWriterPids = @($stopped) }
}

function ConvertTo-PFStartupArgument {
  param([string]$Value)
  $quoted = [Text.StringBuilder]::new(); [void]$quoted.Append('"'); $slashes = 0
  foreach ($character in $Value.ToCharArray()) {
    if ($character -eq '\') { $slashes++; continue }
    if ($character -eq '"') { [void]$quoted.Append(('\' * ($slashes * 2 + 1))); [void]$quoted.Append('"') }
    else { [void]$quoted.Append(('\' * $slashes)); [void]$quoted.Append($character) }
    $slashes = 0
  }
  [void]$quoted.Append(('\' * ($slashes * 2))); [void]$quoted.Append('"'); return $quoted.ToString()
}

function Read-PFNativeGoogleStartupPlan {
  param([string]$Root,[string]$Node,[string]$ServerEnvironmentFile)
  try {
    $loader = Join-Path $Root 'node_modules\tsx\dist\loader.mjs'
    $script = Join-Path $Root 'server\scripts\native-google-startup.ts'
    $arguments = @('--import',([Uri]$loader).AbsoluteUri,$script,'--env-file',$ServerEnvironmentFile,'--quiescent')
    $info = [Diagnostics.ProcessStartInfo]::new(); $info.FileName = $Node; $info.UseShellExecute = $false; $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true; $info.RedirectStandardError = $true; $info.WorkingDirectory = Join-Path $Root 'server'
    $info.Arguments = (@($arguments | ForEach-Object { ConvertTo-PFStartupArgument $_ }) -join ' ')
    $stdout=Invoke-PFStartupBoundedCapture $info 12000 196608
    if ($null -eq $stdout -or [Text.Encoding]::UTF8.GetByteCount($stdout) -gt 196608) { return $null }
    $value = ConvertFrom-Json -InputObject $stdout -ErrorAction Stop
    if ($value.version -ne 1 -or $value.complete -isnot [bool] -or @($value.manifest).Count -gt 512 -or -not (Test-PFStartupInteger $value.remainingLocks 0 512)) { return $null }
    return $value
  } catch { return $null }
}

function Invoke-PFNativeGoogleMaintenance {
  param([string]$Root,[string]$Node,[string]$ServerEnvironmentFile,[Threading.Mutex]$Mutex,[int[]]$StoppedWriterPids = @())
  try {
    $plan = Read-PFNativeGoogleStartupPlan $Root $Node $ServerEnvironmentFile
    if (-not $plan -or $plan.complete -ne $true) { return $false }
    $owner = [Diagnostics.Process]::GetCurrentProcess()
    try { $started = $owner.StartTime.ToUniversalTime().Ticks } finally { $owner.Dispose() }
    $created = [DateTime]::UtcNow
    $lease = [pscustomobject]@{ version = 1; phase = 'startup-maintenance'; ownerPid = [int]$PID; ownerStartTimeUtcTicks = $started;
      ownerThreadId = [Threading.Thread]::CurrentThread.ManagedThreadId; createdAtUtcTicks = $created.Ticks; expiresAtUtcTicks = $created.AddMinutes(2).Ticks;
      writersQuiesced = $true; stoppedWriterPids = @($StoppedWriterPids); mutex = $Mutex }
    # Remove proven abandoned locks first. Exact Gmail migration pending must be
    # resumed before generic authenticated pending cleanup can discard it.
    $lockManifest = ConvertTo-Json -InputObject @($plan.manifest | Where-Object { $_.kind -notlike '*-pending' }) -Depth 6 -Compress
    $result = & (Join-Path $Root 'ops\admin-live\Recover-GooglePrivateLocks.ps1') -ManifestJson $lockManifest -StartupLease $lease -Apply
    if ($result.ready -ne $true) { return $false }
    if (-not (Invoke-PFGmailMigrationStep $Root $Node $ServerEnvironmentFile 'gmail-resume' $lease)) { return $false }
    $ordinary = Read-PFNativeGoogleStartupPlan $Root $Node $ServerEnvironmentFile
    if (-not $ordinary -or $ordinary.complete -ne $true) { return $false }
    $manifest = ConvertTo-Json -InputObject @($ordinary.manifest) -Depth 6 -Compress
    $result = & (Join-Path $Root 'ops\admin-live\Recover-GooglePrivateLocks.ps1') -ManifestJson $manifest -StartupLease $lease -Apply
    if ($result.ready -ne $true) { return $false }
    if (-not (Invoke-PFGmailMigrationStep $Root $Node $ServerEnvironmentFile 'gmail-migrate' $lease)) { return $false }
    $verified = Read-PFNativeGoogleStartupPlan $Root $Node $ServerEnvironmentFile
    return ($verified -and $verified.complete -eq $true -and $verified.remainingLocks -eq 0 -and (Test-PFLegacySocialStartupLease $lease))
  } catch { return $false }
}

function Read-PFGmailMigrationPlan {
  param([string]$Root,[string]$Node,[string]$ServerEnvironmentFile)
  try {
    $raw = Invoke-PFLegacySocialStartupChild $Root $Node $ServerEnvironmentFile 'gmail-read'
    if ([string]::IsNullOrEmpty($raw)) { return $null }
    $value = ConvertFrom-Json -InputObject $raw -ErrorAction Stop
    if ((@($value.PSObject.Properties.Name | Sort-Object) -join ',') -cne 'complete,fingerprint,journals,legacyJournals,ordinaryPending,reason,remainingLocks,resumablePending,version' -or
      $value.version -ne 1 -or $value.complete -isnot [bool] -or $value.reason -cnotmatch '\AGMAIL_MIGRATION_[A-Z_]{1,60}\z' -or $value.fingerprint -cnotmatch '\A[a-f0-9]{64}\z') { return $null }
    foreach ($name in @('journals','legacyJournals','ordinaryPending','remainingLocks','resumablePending')) { if (-not (Test-PFStartupInteger $value.$name 0 512)) { return $null } }
    return [pscustomobject]@{ plan = $value; raw = $raw }
  } catch { return $null }
}

function Invoke-PFGmailMigrationStep {
  param([string]$Root,[string]$Node,[string]$ServerEnvironmentFile,[string]$Operation,[object]$StartupLease)
  try {
    if ($Operation -cnotin @('gmail-resume','gmail-migrate') -or -not (Test-PFLegacySocialStartupLease $StartupLease)) { return $false }
    $before = Read-PFGmailMigrationPlan $Root $Node $ServerEnvironmentFile
    if (-not $before -or -not $before.plan.complete -or $before.plan.remainingLocks -ne 0 -or -not (Test-PFLegacySocialStartupLease $StartupLease)) { return $false }
    if ($Operation -ceq 'gmail-resume' -and $before.plan.resumablePending -eq 0) { return $true }
    if ($Operation -ceq 'gmail-migrate' -and ($before.plan.ordinaryPending -ne 0 -or $before.plan.resumablePending -ne 0)) { return $false }
    if ($Operation -ceq 'gmail-migrate' -and $before.plan.legacyJournals -eq 0) { return $true }
    $raw = Invoke-PFLegacySocialStartupChild $Root $Node $ServerEnvironmentFile $Operation $before.raw $StartupLease
    if ([string]::IsNullOrEmpty($raw)) { return $false }
    $after = Read-PFGmailMigrationPlan $Root $Node $ServerEnvironmentFile
    if (-not $after -or -not $after.plan.complete -or $after.plan.remainingLocks -ne 0 -or -not (Test-PFLegacySocialStartupLease $StartupLease)) { return $false }
    if ($Operation -ceq 'gmail-resume') { return ($after.plan.resumablePending -eq 0) }
    return ($after.plan.legacyJournals -eq 0 -and $after.plan.resumablePending -eq 0 -and $after.plan.ordinaryPending -eq 0)
  } catch { return $false }
}

function Read-PFNativeMetaStartupPlan {
  param([string]$Root,[string]$Node,[string]$ServerEnvironmentFile,[switch]$Bootstrap)
  try {
    $loader = Join-Path $Root 'node_modules\tsx\dist\loader.mjs'
    $script = Join-Path $Root 'server\scripts\native-meta-startup.ts'
    $arguments = @('--import',([Uri]$loader).AbsoluteUri,$script,'--env-file',$ServerEnvironmentFile,'--quiescent')
    if ($Bootstrap) { $arguments += '--bootstrap' }
    $info = [Diagnostics.ProcessStartInfo]::new(); $info.FileName = $Node; $info.UseShellExecute = $false; $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true; $info.RedirectStandardError = $true; $info.WorkingDirectory = Join-Path $Root 'server'
    $info.Arguments = (@($arguments | ForEach-Object { ConvertTo-PFStartupArgument $_ }) -join ' ')
    $stdout = Invoke-PFStartupBoundedCapture $info 12000 196608
    if ($null -eq $stdout -or [Text.Encoding]::UTF8.GetByteCount($stdout) -gt 196608) { return $null }
    $value = ConvertFrom-Json -InputObject $stdout -ErrorAction Stop
    $keys = @($value.PSObject.Properties.Name | Sort-Object)
    if (($keys -join ',') -ne 'complete,encryptionReady,manifest,reason,remainingLocks,version' -or $value.version -ne 1 -or $value.complete -isnot [bool] -or $value.encryptionReady -isnot [bool] -or
      $value.reason -isnot [string] -or $value.reason -cnotmatch '\A[A-Z0-9_]{1,80}\z' -or @($value.manifest).Count -gt 512 -or -not (Test-PFStartupInteger $value.remainingLocks 0 512) -or $value.remainingLocks -ne @($value.manifest).Count) { return $null }
    return $value
  } catch { return $null }
}

function Invoke-PFNativeMetaMaintenance {
  param([string]$Root,[string]$Node,[string]$ServerEnvironmentFile,[Threading.Mutex]$Mutex,[int[]]$StoppedWriterPids = @())
  try {
    $plan = Read-PFNativeMetaStartupPlan $Root $Node $ServerEnvironmentFile
    if (-not $plan -or $plan.complete -ne $true) { return $false }
    $manifest = ConvertTo-Json -InputObject @($plan.manifest) -Depth 6 -Compress
    $owner = [Diagnostics.Process]::GetCurrentProcess()
    try { $started = $owner.StartTime.ToUniversalTime().Ticks } finally { $owner.Dispose() }
    $created = [DateTime]::UtcNow
    $lease = [pscustomobject]@{ version = 1; phase = 'startup-maintenance'; ownerPid = [int]$PID; ownerStartTimeUtcTicks = $started;
      ownerThreadId = [Threading.Thread]::CurrentThread.ManagedThreadId; createdAtUtcTicks = $created.Ticks; expiresAtUtcTicks = $created.AddMinutes(2).Ticks;
      writersQuiesced = $true; stoppedWriterPids = @($StoppedWriterPids); mutex = $Mutex }
    $result = & (Join-Path $Root 'ops\admin-live\Recover-GooglePrivateLocks.ps1') -ManifestJson $manifest -StartupLease $lease -Apply
    if ($result.ready -ne $true) { return $false }
    # Only after authenticated recovery under the startup mutex may an empty
    # Meta tree acquire its own DPAPI key. Existing data never selects a new key.
    $verified = Read-PFNativeMetaStartupPlan $Root $Node $ServerEnvironmentFile -Bootstrap
    return ($verified -and $verified.complete -eq $true -and $verified.encryptionReady -eq $true -and $verified.remainingLocks -eq 0)
  } catch { return $false }
}

function Get-PFNativeMetaStartupEnvironment {
  param([bool]$MaintenanceReady)
  [pscustomobject]@{ ready = $(if ($MaintenanceReady) { 'true' } else { 'false' });
    generation = $(if ($MaintenanceReady) { [Guid]::NewGuid().ToString('D') } else { 'native-meta-paused' }) }
}

function Get-PFLegacySocialStartupEnvironment {
  param([bool]$MaintenanceReady)
  [pscustomobject]@{ready=$(if($MaintenanceReady){'true'}else{'false'});
    generation=$(if($MaintenanceReady){[Guid]::NewGuid().ToString('D')}else{'legacy-social-paused'})}
}

function Initialize-PFLegacySocialStartupNative {
  param([string]$Root)
  try {
    $helper=Join-Path $Root 'ops\admin-live\Recover-LegacySocialPrivateFiles.ps1'
    if(-not (Test-PFStartupPlainFile $helper 65536)){return $false}
    if(-not ('PhantomForce.LegacySocialPrivateRecoveryV1.StartupBroker' -as [type])){
      $receipt=& $helper -InspectParentPid $PID
      $value=ConvertFrom-Json -InputObject $receipt -ErrorAction Stop
      if($value.version -ne 1 -or $value.pid -ne $PID -or $value.startTimeUtcTicks -isnot [string]){return $false}
    }
    return ($null -ne ('PhantomForce.LegacySocialPrivateRecoveryV1.StartupBroker' -as [type]))
  }catch{return $false}
}

function Test-PFLegacySocialStartupLease {
  param([object]$Lease)
  try {
    if(-not $Lease -or $Lease.version -cne 1 -or $Lease.phase -cne 'startup-maintenance' -or $Lease.ownerPid -cne $PID -or
      $Lease.ownerThreadId -cne [Threading.Thread]::CurrentThread.ManagedThreadId -or $Lease.mutex -isnot [Threading.Mutex] -or
      $Lease.writersQuiesced -isnot [bool] -or -not $Lease.writersQuiesced -or $Lease.createdAtUtcTicks -isnot [long] -or
      $Lease.expiresAtUtcTicks -isnot [long] -or $Lease.expiresAtUtcTicks -le $Lease.createdAtUtcTicks -or
      ($Lease.expiresAtUtcTicks-$Lease.createdAtUtcTicks) -gt [TimeSpan]::FromMinutes(2).Ticks -or @($Lease.stoppedWriterPids).Count -gt 64){return $false}
    $current=[Diagnostics.Process]::GetCurrentProcess()
    try{if($current.StartTime.ToUniversalTime().Ticks -cne $Lease.ownerStartTimeUtcTicks){return $false}}finally{$current.Dispose()}
    $at=[DateTime]::UtcNow.Ticks
    if($at -lt $Lease.createdAtUtcTicks -or $at -ge $Lease.expiresAtUtcTicks){return $false}
    $seen=@{}
    foreach($writerPid in @($Lease.stoppedWriterPids)){
      if($writerPid -isnot [int] -or $writerPid -lt 1 -or $writerPid -eq $PID -or $seen.ContainsKey($writerPid)){return $false};$seen[$writerPid]=$true
      try{$writer=[Diagnostics.Process]::GetProcessById($writerPid);try{if(-not $writer.HasExited){return $false}}finally{$writer.Dispose()}}catch [ArgumentException]{}
    }
    $acquired=$false
    try{$acquired=$Lease.mutex.WaitOne(0);return $acquired}catch [Threading.AbandonedMutexException]{$acquired=$true;return $false}finally{if($acquired){$Lease.mutex.ReleaseMutex()}}
  }catch{return $false}
}

function Invoke-PFLegacySocialStartupChild {
  param([string]$Root,[string]$Node,[string]$ServerEnvironmentFile,[string]$Operation='read',[string]$PlanRaw='',
    [object]$StartupLease=$null,[int]$TimeoutMs=12000)
  $broker=$null;$random=$null
  try {
    $capturedLease=if($StartupLease){[pscustomobject]@{version=$StartupLease.version;phase=$StartupLease.phase;ownerPid=$StartupLease.ownerPid;
      ownerStartTimeUtcTicks=$StartupLease.ownerStartTimeUtcTicks;ownerThreadId=$StartupLease.ownerThreadId;createdAtUtcTicks=$StartupLease.createdAtUtcTicks;
      expiresAtUtcTicks=$StartupLease.expiresAtUtcTicks;writersQuiesced=$StartupLease.writersQuiesced;stoppedWriterPids=@($StartupLease.stoppedWriterPids);mutex=$StartupLease.mutex}}else{$null}
    if($Operation -cnotmatch '\A(?:read|bootstrap|prepare|finalize|gmail-read|gmail-resume|gmail-migrate|accounts-resume|accounts-migrate)\z' -or $TimeoutMs -lt 1 -or $TimeoutMs -gt 12000){return $null}
    $script=if($Operation.StartsWith('gmail-')){Join-Path $Root 'server\scripts\native-gmail-migration.ts'}else{Join-Path $Root 'server\scripts\legacy-social-startup.ts'};$loader=Join-Path $Root 'node_modules\tsx\dist\loader.mjs'
    if(-not (Test-PFStartupPlainFile $script 65536) -or -not (Test-PFStartupPlainFile $loader 1048576)){return $null}
    $arguments=@('--import',([Uri]$loader).AbsoluteUri,$script,'--env-file',$ServerEnvironmentFile,'--quiescent')
    $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$Node;$info.WorkingDirectory=Join-Path $Root 'server'
    $privateInput=$null
    if($Operation -cnotin @('read','gmail-read')){
      if(-not (Test-PFLegacySocialStartupLease $capturedLease) -or -not (Initialize-PFLegacySocialStartupNative $Root) -or
        [string]::IsNullOrEmpty($PlanRaw) -or [Text.Encoding]::UTF8.GetByteCount($PlanRaw) -gt 196608){return $null}
      $flag=if($Operation -ceq 'bootstrap'){'--bootstrap-key'}elseif($Operation -ceq 'prepare'){'--prepare-migration'}elseif($Operation -ceq 'gmail-resume'){'--resume-migration'}elseif($Operation -ceq 'gmail-migrate'){'--migrate-legacy'}elseif($Operation -ceq 'accounts-resume'){'--resume-accounts'}elseif($Operation -ceq 'accounts-migrate'){'--migrate-accounts'}else{'--finalize-migration'};$arguments+=$flag
      $sha=[Security.Cryptography.SHA256]::Create()
      try{$digest=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($PlanRaw)))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
      $random=[Security.Cryptography.RandomNumberGenerator]::Create();$nonceBytes=[byte[]]::new(32);$keyBytes=[byte[]]::new(32);$pipeBytes=[byte[]]::new(32)
      $random.GetBytes($nonceBytes);$random.GetBytes($keyBytes);$random.GetBytes($pipeBytes)
      $nonce=[Convert]::ToBase64String($nonceBytes).TrimEnd('=').Replace('+','-').Replace('/','_')
      $handshakeKey=[Convert]::ToBase64String($keyBytes).TrimEnd('=').Replace('+','-').Replace('/','_')
      $pipeName='pf-social-startup-'+[Convert]::ToBase64String($pipeBytes).TrimEnd('=').Replace('+','-').Replace('/','_')
      [Array]::Clear($nonceBytes,0,32);[Array]::Clear($keyBytes,0,32);[Array]::Clear($pipeBytes,0,32)
      $issued=[PhantomForce.LegacySocialPrivateRecoveryV1.StartupBroker]::UtcMilliseconds();$expires=$issued+30000
      $ticks=[PhantomForce.LegacySocialPrivateRecoveryV1.Native]::ProcessStartTicks($PID).ToString([Globalization.CultureInfo]::InvariantCulture)
      $identity=[Security.Principal.WindowsIdentity]::GetCurrent();try{$sid=$identity.User.Value}finally{$identity.Dispose()}
      $broker=[PhantomForce.LegacySocialPrivateRecoveryV1.StartupBroker]::new($Operation,$Root,$PID,$ticks,$nonce,$digest,$issued,$expires,$pipeName,$handshakeKey,$sid)
      $privateInput=ConvertTo-Json -InputObject ([ordered]@{version=1;purpose='legacy-social-startup';operation=$Operation;repoRoot=$Root;parentPid=$PID;parentStartTimeUtcTicks=$ticks;startupNonce=$nonce;issuedAt=$issued;expiresAt=$expires;planDigest=$digest;pipeName=$pipeName;handshakeKey=$handshakeKey}) -Compress
    }
    $info.Arguments=(@($arguments|ForEach-Object{ConvertTo-PFStartupArgument $_}) -join ' ')
    $raw=Invoke-PFStartupBoundedCapture $info $TimeoutMs 196608 $privateInput $broker
    if($null -eq $raw -or [Text.Encoding]::UTF8.GetByteCount($raw) -gt 196608 -or ($broker -and (-not $broker.Authenticated -or -not (Test-PFLegacySocialStartupLease $capturedLease)))){return $null}
    return $raw.TrimEnd([char[]]@([char]13,[char]10))
  }catch{return $null}
  finally{if($broker){$broker.Dispose()};if($random){$random.Dispose()}}
}

function Read-PFLegacySocialStartupPlan {
  param([string]$Root,[string]$Node,[string]$ServerEnvironmentFile,[int]$TimeoutMs=12000)
  try{
    $raw=Invoke-PFLegacySocialStartupChild $Root $Node $ServerEnvironmentFile 'read' '' $null $TimeoutMs
    if([string]::IsNullOrEmpty($raw)){return $null}
    $value=ConvertFrom-Json -InputObject $raw -ErrorAction Stop
    if((@($value.PSObject.Properties.Name|Sort-Object) -join ',') -cne 'accountsMigration,bootstrapEligible,complete,custodyDigest,encryptionReady,manifest,migration,reason,remainingLocks,roots,version' -or
      $value.version -ne 1 -or $value.complete -isnot [bool] -or $value.encryptionReady -isnot [bool] -or $value.bootstrapEligible -isnot [bool] -or
      $value.reason -isnot [string] -or $value.reason -cnotmatch '\ASOCIAL_[A-Z0-9_]{1,80}\z' -or $value.migration -cnotin @('none','required','prepared','finalize_required','complete') -or $value.accountsMigration -cnotin @('none','required','resume_required','complete') -or $value.custodyDigest -cnotmatch '\A[a-f0-9]{64}\z' -or
      -not (Test-PFStartupInteger $value.remainingLocks 0 5) -or $value.manifest -isnot [array] -or $value.remainingLocks -ne $value.manifest.Count -or
      (@($value.roots.PSObject.Properties.Name|Sort-Object) -join ',') -cne 'base,sourceRoot'){return $null}
    foreach($path in @($value.roots.base,$value.roots.sourceRoot)){
      if($path -isnot [string] -or $path.Length -gt 4096 -or $path.Contains([char]0) -or $path -notmatch '\A[A-Za-z]:\\' -or [IO.Path]::GetFullPath($path) -ine $path){return $null}
    }
    if($value.complete -and (-not $value.encryptionReady -or $value.remainingLocks -ne 0 -or $value.bootstrapEligible -or $value.migration -notin @('none','complete') -or $value.accountsMigration -notin @('none','complete') -or $value.reason -cne 'SOCIAL_STARTUP_READY')){return $null}
    return [pscustomobject]@{plan=$value;raw=$raw}
  }catch{return $null}
}

function Invoke-PFLegacySocialMaintenance {
  param([string]$Root,[string]$Node,[string]$ServerEnvironmentFile,[Threading.Mutex]$Mutex,[int[]]$StoppedWriterPids=@())
  try{
    $owner=[Diagnostics.Process]::GetCurrentProcess();try{$started=$owner.StartTime.ToUniversalTime().Ticks}finally{$owner.Dispose()}
    $created=[DateTime]::UtcNow
    # This object is made ONLY by the trusted launcher after its full closed-world
    # writer checks. A flag, dead PID or an available mutex alone is not that proof.
    $lease=[pscustomobject]@{version=1;phase='startup-maintenance';ownerPid=[int]$PID;ownerStartTimeUtcTicks=$started;ownerThreadId=[Threading.Thread]::CurrentThread.ManagedThreadId;
      createdAtUtcTicks=$created.Ticks;expiresAtUtcTicks=$created.AddMinutes(2).Ticks;writersQuiesced=$true;stoppedWriterPids=@($StoppedWriterPids);mutex=$Mutex}
    $budget=[Diagnostics.Stopwatch]::StartNew()
    for($pass=0;$pass -lt 8;$pass++){
      $remaining=60000-[int]$budget.ElapsedMilliseconds
      if($remaining -le 0 -or -not (Test-PFLegacySocialStartupLease $lease)){return $false}
      $snapshot=Read-PFLegacySocialStartupPlan $Root $Node $ServerEnvironmentFile ([Math]::Min(12000,$remaining))
      if(-not $snapshot){return $false};$plan=$snapshot.plan
      if($plan.complete){return (Test-PFLegacySocialStartupLease $lease)}
      if($plan.manifest.Count -gt 0){
        if($plan.reason -cne 'SOCIAL_STARTUP_RECOVERY_REQUIRED'){return $false}
        foreach($entry in @($plan.manifest)){
          if($entry.kind -ceq 'legacy-social-source' -and ($plan.migration -cne 'prepared' -or -not $plan.encryptionReady)){return $false}
          if($entry.kind -ceq 'legacy-social-pending' -and -not $plan.encryptionReady){return $false}
        }
        $locks=@($plan.manifest | Where-Object { $_.kind -notin @('legacy-social-pending','legacy-social-source') })
        if($locks.Count -eq 0 -and $plan.accountsMigration -ceq 'resume_required'){
          $remaining=60000-[int]$budget.ElapsedMilliseconds
          if($remaining -le 0){return $false}
          $resumed=Invoke-PFLegacySocialStartupChild $Root $Node $ServerEnvironmentFile 'accounts-resume' $snapshot.raw $lease ([Math]::Min(12000,$remaining))
          if([string]::IsNullOrEmpty($resumed)){return $false};continue
        }
        $recover=if($locks.Count -gt 0){$locks}else{@($plan.manifest)}
        $manifest=ConvertTo-Json -InputObject @($recover) -Depth 6 -Compress
        $outcome=& (Join-Path $Root 'ops\admin-live\Recover-LegacySocialPrivateFiles.ps1') -ManifestJson $manifest -StartupLease $lease -PrivateRoot $plan.roots.base -LegacySourceRoot $plan.roots.sourceRoot -Apply
        if($outcome.ready -ne $true){return $false}
        continue
      }
      $operation=if($plan.bootstrapEligible -and -not $plan.encryptionReady -and $plan.reason -ceq 'SOCIAL_KEY_REQUIRED'){'bootstrap'}
        elseif($plan.encryptionReady -and $plan.migration -ceq 'required' -and $plan.reason -ceq 'SOCIAL_MIGRATION_REQUIRED'){'prepare'}
        elseif($plan.encryptionReady -and $plan.migration -ceq 'finalize_required' -and $plan.reason -ceq 'SOCIAL_MIGRATION_FINALIZE_REQUIRED'){'finalize'}
        elseif($plan.encryptionReady -and $plan.accountsMigration -ceq 'required' -and $plan.migration -in @('none','complete') -and $plan.reason -ceq 'SOCIAL_ACCOUNTS_MIGRATION_REQUIRED'){'accounts-migrate'}
        else{''}
      $remaining=60000-[int]$budget.ElapsedMilliseconds
      if(-not $operation -or $remaining -le 0){return $false}
      $result=Invoke-PFLegacySocialStartupChild $Root $Node $ServerEnvironmentFile $operation $snapshot.raw $lease ([Math]::Min(12000,$remaining))
      if([string]::IsNullOrEmpty($result)){return $false}
      # Never return readiness on the mutation response alone: authenticate a new
      # independent readonly inventory after every phase, then the caller takes
      # the final global writer snapshot before starting/binding the API.
    }
    return $false
  }catch{return $false}
}

$repo = (Resolve-Path $RepoRoot).Path
if ($Port -eq 5190 -and [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
  $canonicalLiveRoot = (Resolve-Path -LiteralPath "G:\Codex\Documents\Codex\deployments\phantomforce-live").Path
  if ($repo -ne $canonicalLiveRoot) {
    throw "Production API must use the dedicated deployment checkout. Use another port for an editing preview."
  }
}
$serverDir = Join-Path $repo "server"
if (!(Test-Path -LiteralPath (Join-Path $serverDir "src\index.ts"))) {
  throw "Missing Hermes entry: $serverDir\src\index.ts"
}
if (!(Test-Path -LiteralPath (Join-Path $serverDir ".env"))) {
  Write-Warning "server\.env not found - Hermes may fail closed on auth config. See docs\ADMIN_RECOVERY.md."
}
$serverEnvPath = Join-Path $serverDir ".env"
$startupMutex = [Threading.Mutex]::new($false,(Get-PFHermesStartupMutexName $repo))
$startupMutexHeld = $false
$environmentHandle = $null
$writerSnapshot = $null
$oldNativeReadiness = [Environment]::GetEnvironmentVariable('PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY','Process')
$oldMetaReadiness = [Environment]::GetEnvironmentVariable('PHANTOMFORCE_NATIVE_META_MAINTENANCE_READY','Process')
$oldMetaGeneration = [Environment]::GetEnvironmentVariable('PHANTOMFORCE_NATIVE_META_MAINTENANCE_GENERATION','Process')
$oldLegacySocialReadiness = [Environment]::GetEnvironmentVariable('PHANTOMFORCE_LEGACY_SOCIAL_MAINTENANCE_READY','Process')
$oldLegacySocialGeneration = [Environment]::GetEnvironmentVariable('PHANTOMFORCE_LEGACY_SOCIAL_MAINTENANCE_GENERATION','Process')
$oldWorkforceReadiness = [Environment]::GetEnvironmentVariable('PHANTOMFORCE_WORKFORCE_MAINTENANCE_READY','Process')
$oldWorkforceGeneration = [Environment]::GetEnvironmentVariable('PHANTOMFORCE_WORKFORCE_MAINTENANCE_GENERATION','Process')
try {
  try { $startupMutexHeld = $startupMutex.WaitOne(5000) }
  catch [Threading.AbandonedMutexException] { $startupMutexHeld = $true }
  if (-not $startupMutexHeld) { Write-Output 'Hermes startup is already serialized by another launcher; its service was preserved.'; return }
  $env:PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY = 'false'
  $env:PHANTOMFORCE_NATIVE_META_MAINTENANCE_READY = 'false'
  $env:PHANTOMFORCE_NATIVE_META_MAINTENANCE_GENERATION = 'native-meta-paused'
  $env:PHANTOMFORCE_LEGACY_SOCIAL_MAINTENANCE_READY = 'false'
  $env:PHANTOMFORCE_LEGACY_SOCIAL_MAINTENANCE_GENERATION = 'legacy-social-paused'
  $env:PHANTOMFORCE_WORKFORCE_MAINTENANCE_READY = 'false'
  $env:PHANTOMFORCE_WORKFORCE_MAINTENANCE_GENERATION = 'workforce-paused'
  # Pin the exact private environment snapshot through recovery and bind. Google
  # bootstrap writes DPAPI storage, never this file. Node probes may still read it.
  if (Test-Path -LiteralPath $serverEnvPath) { $environmentHandle = [IO.FileStream]::new($serverEnvPath,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read) }
$serverEnv = Read-DotEnvFile -Path $serverEnvPath
Ensure-LocalDatabase -ServerEnv $serverEnv

$node = (Get-Command node -ErrorAction Stop).Source
# TypeScript source imports the contracts package through its generated dist
# entry. Verify/build that package before stopping a healthy API process.
$contractsBuild = & $node (Join-Path $repo "scripts\ensure-workspace-contracts.mjs") --repo-root $repo
if ($LASTEXITCODE -ne 0) { throw "Workspace contracts could not be prepared; the running API was preserved." }
$contractsState = $contractsBuild | ConvertFrom-Json
if ([string]$contractsState.sourceHash -notmatch '^[a-f0-9]{64}$') { throw "Contracts build did not return a verified fingerprint." }
$stateDir = Join-Path $env:LOCALAPPDATA "PhantomForce\admin-live"
New-Item -ItemType Directory -Force -Path $stateDir | Out-Null

$existing = @(Get-ListeningPids -LocalPort $Port)
$writerSnapshot = Get-PFGoogleWriterSnapshot $repo $stateDir $node $Port
$coreIdentity = Get-PFCoreStartupIdentity $repo $node $stateDir $Port ([string]$contractsState.sourceHash) -AllowLegacyIdentityMigration:$AllowLegacyIdentityMigration
if ($coreIdentity.writer) {
  if (@($writerSnapshot.known | Where-Object {$_.id -eq $coreIdentity.writer.id}).Count -eq 0) {
    $writerSnapshot.known = @($writerSnapshot.known) + @($coreIdentity.writer)
    Write-Output 'Core API identity verified independently; this does not establish native Google writer quiescence.'
  } else { $coreIdentity.writer.process.Dispose() }
}
$knownApis = @($writerSnapshot.known | Where-Object { $_.kind -eq 'api' })
if ($coreIdentity.receiptPresent -and $coreIdentity.invalid -and ($existing.Count -gt 0 -or $knownApis.Count -gt 0 -or $writerSnapshot.unverifiedWarm)) { throw 'The private API identity receipt is invalid; existing processes were preserved.' }
if (($existing.Count -gt 0 -or $knownApis.Count -gt 0) -and -not $StopExisting) {
  Write-Output 'Hermes is already running or warming; the existing API was preserved.'
  return
}
if ($Port -eq 5190 -and $writerSnapshot.unverifiedWarm -and -not $coreIdentity.writer -and $knownApis.Count -eq 0) { throw 'An unverified API may still be warming; it was preserved.' }
$stopResult = [pscustomobject]@{ complete = (@($writerSnapshot.known).Count -eq 0); stoppedWriterPids = @() }
if ($StopExisting) {
  foreach ($listenerPid in $existing) {
    if (@($knownApis | Where-Object { $_.id -eq $listenerPid }).Count -ne 1) { throw 'The listening process could not be verified as this deployment API; it was preserved.' }
  }
  $stopResult = Stop-PFGoogleWriters @($writerSnapshot.known)
  foreach ($api in $knownApis) { if (-not $api.process.HasExited) { throw 'The existing API did not exit; a replacement was not started.' } }
}
if (@(Get-ListeningPids -LocalPort $Port).Count -gt 0) { throw 'The API port remains occupied; a replacement was not started.' }
$nativeMaintenanceReady = $false
$nativeMetaMaintenanceReady = $false
$legacySocialMaintenanceReady = $false
$workforceMaintenanceReady = $false
$quiescence = Get-PFGoogleWriterSnapshot $repo $stateDir $node $Port
try {
  if ($writerSnapshot.complete -and $stopResult.complete -and $quiescence.complete -and @($quiescence.known).Count -eq 0) {
    $nativeMaintenanceReady = Invoke-PFNativeGoogleMaintenance $repo $node $serverEnvPath $startupMutex @($stopResult.stoppedWriterPids)
    $nativeMetaMaintenanceReady = Invoke-PFNativeMetaMaintenance $repo $node $serverEnvPath $startupMutex @($stopResult.stoppedWriterPids)
    $legacySocialMaintenanceReady = Invoke-PFLegacySocialMaintenance $repo $node $serverEnvPath $startupMutex @($stopResult.stoppedWriterPids)
    $workforceMaintenanceReady = Invoke-PFWorkforceMaintenance $repo $node $serverEnvPath $startupMutex @($stopResult.stoppedWriterPids)
  }
} finally { foreach ($writer in $quiescence.known) { $writer.process.Dispose() } }
if ($nativeMaintenanceReady -or $nativeMetaMaintenanceReady -or $legacySocialMaintenanceReady -or $workforceMaintenanceReady) {
  $finalWriters = Get-PFGoogleWriterSnapshot $repo $stateDir $node $Port
  try { if (-not $finalWriters.complete -or @($finalWriters.known).Count -gt 0) { $nativeMaintenanceReady = $false; $nativeMetaMaintenanceReady = $false; $legacySocialMaintenanceReady = $false; $workforceMaintenanceReady = $false } }
  finally { foreach ($writer in $finalWriters.known) { $writer.process.Dispose() } }
}
if (-not $nativeMaintenanceReady) {
  Write-Warning 'Native Google startup maintenance needs review; the core API will start with native Google paused.'
}
Write-Output ('Native Google startup maintenance ready: ' + $nativeMaintenanceReady.ToString().ToLowerInvariant())
if (-not $nativeMetaMaintenanceReady) { Write-Warning 'Native Meta startup maintenance needs review; the core API will start with native Meta paused.' }
Write-Output ('Native Meta startup maintenance ready: ' + $nativeMetaMaintenanceReady.ToString().ToLowerInvariant())
if (-not $legacySocialMaintenanceReady) { Write-Warning 'Legacy social startup maintenance needs review; the core API will start with legacy social paused.' }
Write-Output ('Legacy social startup maintenance ready: ' + $legacySocialMaintenanceReady.ToString().ToLowerInvariant())
if (-not $workforceMaintenanceReady) { Write-Warning 'Workforce recovery needs review; fixed workflow processing will remain paused while the core API starts.' }
Write-Output ('Workforce startup maintenance ready: ' + $workforceMaintenanceReady.ToString().ToLowerInvariant())

# Stamp the commit Hermes is running so /health reports it deterministically
# (the sync compares this to the repo HEAD to decide when to restart).
if ([string]::IsNullOrWhiteSpace($Commit)) {
  try { $Commit = (& git -C $repo rev-parse HEAD 2>$null).Trim() } catch { $Commit = "" }
}

$stdout = Join-Path $stateDir "hermes.out.log"
$stderr = Join-Path $stateDir "hermes.err.log"

# Run the checked-out TypeScript source through the local tsx loader. A dist
# directory can be stale because it is generated and not updated by git pull;
# preferring it would restart the old backend after a successful main sync.
$tsxLoader = Join-Path $repo "node_modules\tsx\dist\loader.mjs"
if (!(Test-Path -LiteralPath $tsxLoader)) {
  throw "tsx loader not found. Run 'npm install' in the repo root."
}
$file = $node
$procArgs = (@("--import", ([System.Uri]$tsxLoader).AbsoluteUri, (Join-Path $repo 'server\src\index.ts')) | ForEach-Object {ConvertTo-PFStartupArgument $_}) -join ' '

$oldCommit = $env:PHANTOMFORCE_BUILD_COMMIT
$oldPort = $env:PORT
$oldContractsHash = $env:PHANTOMFORCE_CONTRACTS_HASH
$oldServerEnv = @{}
foreach ($name in $serverEnv.Keys) {
  $oldServerEnv[$name] = [Environment]::GetEnvironmentVariable($name, "Process")
  [Environment]::SetEnvironmentVariable($name, [string]$serverEnv[$name], "Process")
}
$env:PHANTOMFORCE_BUILD_COMMIT = $Commit
$env:PORT = [string]$Port
$env:PHANTOMFORCE_CONTRACTS_HASH = [string]$contractsState.sourceHash
$env:PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY = $(if ($nativeMaintenanceReady) { 'true' } else { 'false' })
$metaStartupEnvironment = Get-PFNativeMetaStartupEnvironment $nativeMetaMaintenanceReady
$env:PHANTOMFORCE_NATIVE_META_MAINTENANCE_READY = $metaStartupEnvironment.ready
$env:PHANTOMFORCE_NATIVE_META_MAINTENANCE_GENERATION = $metaStartupEnvironment.generation
$legacySocialStartupEnvironment = Get-PFLegacySocialStartupEnvironment $legacySocialMaintenanceReady
$env:PHANTOMFORCE_LEGACY_SOCIAL_MAINTENANCE_READY = $legacySocialStartupEnvironment.ready
$env:PHANTOMFORCE_LEGACY_SOCIAL_MAINTENANCE_GENERATION = $legacySocialStartupEnvironment.generation
$workforceStartupEnvironment = Get-PFWorkforceStartupEnvironment $workforceMaintenanceReady
$env:PHANTOMFORCE_WORKFORCE_MAINTENANCE_READY = $workforceStartupEnvironment.ready
$env:PHANTOMFORCE_WORKFORCE_MAINTENANCE_GENERATION = $workforceStartupEnvironment.generation
try {
  $proc = Start-Process -FilePath $file -ArgumentList $procArgs -WorkingDirectory $serverDir -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
} finally {
  $env:PHANTOMFORCE_BUILD_COMMIT = $oldCommit
  $env:PORT = $oldPort
  $env:PHANTOMFORCE_CONTRACTS_HASH = $oldContractsHash
  foreach ($name in $oldServerEnv.Keys) {
    [Environment]::SetEnvironmentVariable($name, $oldServerEnv[$name], "Process")
  }
}
Set-Content -LiteralPath (Join-Path $stateDir "hermes.pid") -Value ([string]$proc.Id) -Encoding ascii

# Wait for the source-backed TypeScript service to actually bind before
# reporting success. A cold database + TypeScript start routinely exceeds 15
# seconds on the owner workstation, so do not report a false startup failure
# while the healthy process is still initializing.
$bindDeadline = (Get-Date).AddSeconds(45)
$active = @()
do {
  Start-Sleep -Milliseconds 500
  $active = @(Get-ListeningPids -LocalPort $Port)
  if ($active -contains $proc.Id -or $proc.HasExited) { break }
} while ((Get-Date) -lt $bindDeadline)
$proc.Refresh()
if ($proc.HasExited -or $active.Count -ne 1 -or $active[0] -ne $proc.Id) {
  Write-Warning "Hermes did not bind port $Port yet. It may still be starting, or check $stderr"
} else {
  if (-not (Write-PFHermesIdentityReceipt $repo $node $stateDir $Port $proc)) { Write-Warning 'The private API identity receipt could not be updated; future replacement needs identity review.' }
  $shortCommit = $Commit.Substring(0, [Math]::Min(7, $Commit.Length))
  Write-Output "PhantomForce Hermes API started on 127.0.0.1:$Port from $serverDir (PID $($proc.Id), commit $shortCommit)"
}
} finally {
  if ($writerSnapshot) { foreach ($writer in $writerSnapshot.known) { $writer.process.Dispose() } }
  if ($environmentHandle) { $environmentHandle.Dispose() }
  [Environment]::SetEnvironmentVariable('PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY',$oldNativeReadiness,'Process')
  [Environment]::SetEnvironmentVariable('PHANTOMFORCE_NATIVE_META_MAINTENANCE_READY',$oldMetaReadiness,'Process')
  [Environment]::SetEnvironmentVariable('PHANTOMFORCE_NATIVE_META_MAINTENANCE_GENERATION',$oldMetaGeneration,'Process')
  [Environment]::SetEnvironmentVariable('PHANTOMFORCE_LEGACY_SOCIAL_MAINTENANCE_READY',$(if($null -eq $oldLegacySocialReadiness){[NullString]::Value}else{$oldLegacySocialReadiness}),'Process')
  [Environment]::SetEnvironmentVariable('PHANTOMFORCE_LEGACY_SOCIAL_MAINTENANCE_GENERATION',$(if($null -eq $oldLegacySocialGeneration){[NullString]::Value}else{$oldLegacySocialGeneration}),'Process')
  [Environment]::SetEnvironmentVariable('PHANTOMFORCE_WORKFORCE_MAINTENANCE_READY',$(if($null -eq $oldWorkforceReadiness){[NullString]::Value}else{$oldWorkforceReadiness}),'Process')
  [Environment]::SetEnvironmentVariable('PHANTOMFORCE_WORKFORCE_MAINTENANCE_GENERATION',$(if($null -eq $oldWorkforceGeneration){[NullString]::Value}else{$oldWorkforceGeneration}),'Process')
  if ($startupMutexHeld) { $startupMutex.ReleaseMutex() }
  $startupMutex.Dispose()
}
