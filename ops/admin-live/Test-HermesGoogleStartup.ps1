$ErrorActionPreference = 'Stop'
$sourceRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$launcher = Join-Path $PSScriptRoot 'Start-Hermes.ps1'
$errors = $null; $tokens = $null
$tree = [Management.Automation.Language.Parser]::ParseFile($launcher,[ref]$tokens,[ref]$errors)
if ($errors) { throw 'Launcher syntax is invalid.' }
# Import only function declarations; never run launcher/database/service startup.
$definitions = $tree.FindAll({param($entry) $entry -is [Management.Automation.Language.FunctionDefinitionAst] -and $entry.Name -match '^(Get|Read|Write|Invoke|Stop|ConvertTo|Test)-PF'},$true)
foreach ($definition in $definitions) { . ([scriptblock]::Create($definition.Extent.Text)) }
$script:checks = 0
function Assert-Startup { param([bool]$Value,[string]$Message) if (-not $Value) { throw $Message }; $script:checks++ }
$temporary = Join-Path ([IO.Path]::GetTempPath()) ('pf-hermes-startup-fixture-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($temporary)
$mutex = [Threading.Mutex]::new($false,(Get-PFHermesStartupMutexName $temporary)); [void]$mutex.WaitOne(0)
$child = $null; $slowServer = $null
try {
  $node = (Get-Command node -ErrorAction Stop).Source
  $private = Join-Path $temporary 'native'; [void][IO.Directory]::CreateDirectory($private)
  $envFile = Join-Path $temporary 'private.env'
  $fakeSecret = 'fixture-only-private-oauth-master-not-production-0123456789'
  $envText = "PHANTOMFORCE_GOOGLE_DATA_DIR='$private'" + [Environment]::NewLine + "LOCALAPPDATA='$temporary'" + [Environment]::NewLine +
    "PHANTOMFORCE_OAUTH_VAULT_SECRET='$fakeSecret'" + [Environment]::NewLine + "PHANTOMFORCE_OAUTH_VAULT_KEY_ID='fixture-launcher-key'" + [Environment]::NewLine +
    "PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS='[]'" + [Environment]::NewLine + "PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY='true'" + [Environment]::NewLine
  [IO.File]::WriteAllText($envFile,$envText,[Text.UTF8Encoding]::new($false))
  $plan = Read-PFNativeGoogleStartupPlan $sourceRoot $node $envFile
  Assert-Startup ($plan.complete -and $plan.remainingLocks -eq 0) 'Private exact-env-file IPC should discover only owned fixture roots.'
  Assert-Startup (Invoke-PFNativeGoogleMaintenance $sourceRoot $node $envFile $mutex) 'Clean fixture startup should pass two-phase maintenance verification.'
  $known = Join-Path $private 'oauth-master.bootstrap.lock'; [IO.File]::WriteAllBytes($known,[byte[]]::new(0))
  Assert-Startup (Invoke-PFNativeGoogleMaintenance $sourceRoot $node $envFile $mutex) 'A proven abandoned startup marker should recover through CLI plus the real helper.'
  Assert-Startup (-not [IO.File]::Exists($known)) 'Recovery must actually retire the fixture marker before returning readiness.'
  $unknown = Join-Path $private 'unknown.lock'; [IO.File]::WriteAllText($unknown,'fixture-preserve')
  Assert-Startup (-not (Invoke-PFNativeGoogleMaintenance $sourceRoot $node $envFile $mutex) -and [IO.File]::ReadAllText($unknown) -eq 'fixture-preserve') 'Unproven locks must pause native startup despite a true flag in the environment file.'
  [IO.File]::Delete($unknown)
  Assert-Startup ((Get-PFHermesStartupMutexName $temporary) -eq (Get-PFHermesStartupMutexName ($temporary.ToUpperInvariant() + '\'))) 'Deployment mutex identity must be stable across path casing/trailing separators.'
  Assert-Startup ((Get-PFHermesStartupMutexName $temporary) -ne (Get-PFHermesStartupMutexName ($temporary + '-other'))) 'Different deployments need separate startup mutexes.'
  $fakeRoot = 'C:\fixture root'; $loader = ([Uri](Join-Path $fakeRoot 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri
  $apiCommand = 'node.exe --import ' + (ConvertTo-PFStartupArgument $loader) + ' src\index.ts'
  Assert-Startup ((Get-PFGoogleWriterClassification $fakeRoot $apiCommand) -eq 'api') 'Canonical loader plus the exact script argument identifies the managed API.'
  Assert-Startup ((Get-PFGoogleWriterClassification $fakeRoot ('node.exe -e "console.log(''' + $fakeRoot + '\server\src\index.ts'')"')) -ne 'api') 'An eval string mentioning the entry point cannot become a managed process to kill.'
  Assert-Startup ((Get-PFGoogleWriterClassification $fakeRoot ($apiCommand.Replace('fixture%20root','fixture%20root-sibling'))) -ne 'api') 'A sibling checkout cannot impersonate the canonical loader.'
  Assert-Startup ((Get-PFGoogleWriterClassification $fakeRoot ('node.exe --import ' + (ConvertTo-PFStartupArgument $loader) + ' scripts\bootstrap-native-google.ts')) -eq 'bootstrap') 'The exact canonical bootstrap script is part of the closed writer inventory.'
  Assert-Startup ((Get-PFGoogleWriterClassification $fakeRoot '') -eq 'unknown') 'Uninspectable Node commands cannot prove quiescence.'
  $arguments = @('node.exe','a b','quoted"value','C:\path with space\','literal$(not-executed)')
  $command = (@($arguments | ForEach-Object {ConvertTo-PFStartupArgument $_}) -join ' ')
  $parsed = @(Get-PFStartupCommandArguments $command)
  Assert-Startup (($parsed | ConvertTo-Json -Compress) -ceq ($arguments | ConvertTo-Json -Compress)) 'Private subprocess arguments survive Windows quoting without shell expansion.'
  $sourceText = [IO.File]::ReadAllText($launcher)
  Assert-Startup ($sourceText.IndexOf('$startupMutex.WaitOne(5000)') -lt $sourceText.IndexOf('$writerSnapshot = Get-PFGoogleWriterSnapshot')) 'Startup mutex must be held before writer capture.'
  Assert-Startup ($sourceText.LastIndexOf('$startupMutex.ReleaseMutex()') -gt $sourceText.IndexOf('$bindDeadline =')) 'All launcher paths keep the startup mutex through API binding.'
  Assert-Startup ($sourceText.IndexOf('$contractsBuild =') -lt $sourceText.IndexOf('$stopResult = Stop-PFGoogleWriters')) 'Contracts preflight must preserve a healthy API before replacement.'
  $boundedInfo=[Diagnostics.ProcessStartInfo]::new(); $boundedInfo.FileName=$node
  $boundedInfo.Arguments=(ConvertTo-PFStartupArgument '-e')+' '+(ConvertTo-PFStartupArgument 'setInterval(()=>{},1000);')
  $inventoryBudget=[Diagnostics.Stopwatch]::StartNew()
  $blockedCapture=Invoke-PFStartupBoundedCapture $boundedInfo 250 1024
  Assert-Startup ($null -eq $blockedCapture -and $inventoryBudget.ElapsedMilliseconds -lt 2500) 'A hung inventory subprocess must be killed under an independent wall-clock deadline.'
  $boundedInfo.Arguments=(ConvertTo-PFStartupArgument '-e')+' '+(ConvertTo-PFStartupArgument 'process.stdout.write("x".repeat(2048));')
  Assert-Startup ($null -eq (Invoke-PFStartupBoundedCapture $boundedInfo 2000 1024)) 'Unexpected inventory output must be bounded before collecting the whole stream.'
  $boundedInfo.Arguments=(ConvertTo-PFStartupArgument '-e')+' '+(ConvertTo-PFStartupArgument 'process.stdout.write("fixture-metadata");')
  Assert-Startup ((Invoke-PFStartupBoundedCapture $boundedInfo 2000 1024) -ceq 'fixture-metadata') 'A bounded inventory subprocess should return exact complete output.'
  $snapshotDefinition=@($definitions | Where-Object {$_.Name -eq 'Get-PFGoogleWriterSnapshot'})[0]
  Assert-Startup ($snapshotDefinition.Extent.Text -notmatch 'Get-CimInstance' -and $snapshotDefinition.Extent.Text -match 'Get-PFGoogleProcessInventory') 'Every quiescence snapshot must use isolated bounded WMI transport.'
  $slowInfo = [Diagnostics.ProcessStartInfo]::new(); $slowInfo.FileName=$node; $slowInfo.UseShellExecute=$false; $slowInfo.CreateNoWindow=$true; $slowInfo.RedirectStandardOutput=$true
  $slowCode = 'const h=require("node:http");const s=h.createServer((q,r)=>{r.writeHead(200,{"Content-Type":"application/json"});r.write("{");const t=setInterval(()=>r.write(" "),250);r.on("close",()=>clearInterval(t));});s.listen(0,"127.0.0.1",()=>process.stdout.write(String(s.address().port)+"\n"));'
  $slowInfo.Arguments=(ConvertTo-PFStartupArgument '-e')+' '+(ConvertTo-PFStartupArgument $slowCode)
  $slowServer=[Diagnostics.Process]::Start($slowInfo);$slowReady=$slowServer.StandardOutput.ReadLineAsync()
  if(-not $slowReady.Wait(5000)){throw 'Synthetic health server failed to start.'}
  $healthBudget=[Diagnostics.Stopwatch]::StartNew();$slowResult=Read-PFHermesHealth ([int]$slowReady.Result)
  Assert-Startup ($null -eq $slowResult -and $healthBudget.ElapsedMilliseconds -lt 7500) 'Slow chunked health responses must obey one total startup-proof deadline.'
  $slowServer.Kill();$null=$slowServer.WaitForExit(5000);$slowServer.Dispose();$slowServer=$null

  # Synthetic pinned Node instance; fake only fixed local health/port observations.
  # No real listener, WMI query, production metadata, or service is used here.
  $deployment = Join-Path $temporary 'deployment'; $state = Join-Path $temporary 'state'
  [void][IO.Directory]::CreateDirectory($deployment); [void][IO.Directory]::CreateDirectory($state)
  $info = [Diagnostics.ProcessStartInfo]::new(); $info.FileName = $node; $info.UseShellExecute = $false; $info.CreateNoWindow = $true; $info.RedirectStandardOutput = $true
  $code = 'process.stdout.write("ready\n");setInterval(()=>{},1000);'
  $info.Arguments = (ConvertTo-PFStartupArgument '-e') + ' ' + (ConvertTo-PFStartupArgument $code)
  $child = [Diagnostics.Process]::Start($info); $ready = $child.StandardOutput.ReadLineAsync()
  if (-not $ready.Wait(5000) -or $ready.Result -ne 'ready') { throw 'Synthetic Node identity fixture failed to start.' }
  $script:owners = @([int]$child.Id); $script:healthService = 'phantomforce-server'; $script:hash = 'b' * 64; $script:ancestor = $true
  function Get-ListeningPids { param([int]$LocalPort) return $script:owners }
  function Read-PFHermesHealth { param([int]$LocalPort) return [pscustomobject]@{ok=$true;service=$script:healthService;commit=('a'*40);contractsSourceHash=$script:hash} }
  function Test-PFHermesCommitAncestor { param([string]$Root,[string]$RunningCommit) return $script:ancestor }
  function Read-PFHermesContractsFingerprint { param([string]$Root,[string]$Node) return $script:hash }
  [IO.File]::WriteAllText((Join-Path $state 'hermes.pid'),[string]$child.Id)
  $legacy = Get-PFCoreStartupIdentity $deployment $node $state 5190 $script:hash
  Assert-Startup ($legacy.writer -and $legacy.writer.id -eq $child.Id -and $legacy.writer.identitySource -eq 'legacy') 'Matching legacy evidence should pin only the sole verified fixture listener.'
  $legacy.writer.process.Dispose()
  [IO.File]::WriteAllText((Join-Path $state 'hermes.pid'),[string]$PID)
  Assert-Startup (-not (Get-PFCoreStartupIdentity $deployment $node $state 5190 $script:hash).writer) 'Stale PID migration must be denied by default.'
  $migrated = Get-PFCoreStartupIdentity $deployment $node $state 5190 $script:hash -AllowLegacyIdentityMigration
  Assert-Startup ($migrated.writer -and $migrated.writer.id -eq $child.Id -and $migrated.writer.id -ne $PID -and $migrated.writer.identitySource -eq 'legacy-migration') 'Explicit legacy migration must never adopt or stop the stale marker PID.'
  $script:healthService = 'unrelated-service'
  Assert-Startup (-not (Get-PFCoreStartupIdentity $deployment $node $state 5190 $script:hash -AllowLegacyIdentityMigration).writer) 'Migration still requires exact health service identity.'; $script:healthService='phantomforce-server'
  $script:ancestor=$false
  Assert-Startup (-not (Get-PFCoreStartupIdentity $deployment $node $state 5190 $script:hash -AllowLegacyIdentityMigration).writer) 'Migration still requires canonical commit ancestry.'; $script:ancestor=$true
  Assert-Startup (-not (Get-PFCoreStartupIdentity $deployment $node $state 5190 ('c'*64) -AllowLegacyIdentityMigration).writer) 'Migration still requires the verified contracts fingerprint.'
  [IO.File]::WriteAllText((Join-Path $state 'hermes.pid'),'not-a-pid')
  Assert-Startup (-not (Get-PFCoreStartupIdentity $deployment $node $state 5190 $script:hash -AllowLegacyIdentityMigration).writer) 'Migration cannot repair malformed or unbounded PID markers.'
  [IO.File]::WriteAllText((Join-Path $state 'hermes.pid'),[string]$PID)
  $script:hash='c'*64
  $deniedStop = Stop-PFGoogleWriters @($migrated.writer)
  Assert-Startup (-not $deniedStop.complete -and -not $child.HasExited) 'Changed contracts immediately before stop must preserve the pinned fixture process.'
  $script:hash='b'*64; $migrated.writer.process.Dispose()
  Assert-Startup (Write-PFHermesIdentityReceipt $deployment $node $state 5190 $child) 'A newly started owned process should receive an atomic bounded identity receipt.'
  $script:owners=@()
  $warming = Get-PFCoreStartupIdentity $deployment $node $state 5190 $script:hash
  Assert-Startup ($warming.writer -and $warming.writer.identitySource -eq 'receipt' -and $warming.writer.id -eq $child.Id) 'A receipt proves the exact warming process without requiring WMI or an already bound port.'
  $warming.writer.process.Dispose()
  $receiptPath = Get-PFHermesIdentityPath $deployment $state 5190; $receiptBytes = [IO.File]::ReadAllText($receiptPath)
  $receipt = ConvertFrom-Json $receiptBytes; $receipt.startTimeUtcTicks++
  [IO.File]::WriteAllText($receiptPath,($receipt|ConvertTo-Json -Compress)); $script:owners=@([int]$child.Id)
  Assert-Startup (-not (Get-PFCoreStartupIdentity $deployment $node $state 5190 $script:hash -AllowLegacyIdentityMigration).writer) 'A stale receipt start time must deny, including when legacy migration is requested.'
  [IO.File]::WriteAllText($receiptPath,'{"version":1,"extra":"deny"}')
  Assert-Startup (-not (Get-PFCoreStartupIdentity $deployment $node $state 5190 $script:hash -AllowLegacyIdentityMigration).writer) 'Invalid new receipts cannot fall back to legacy health evidence.'
  [IO.File]::WriteAllText($receiptPath,$receiptBytes)
  $owned = Get-PFCoreStartupIdentity $deployment $node $state 5190 $script:hash
  $script:owners=@([int]$PID)
  Assert-Startup (-not (Stop-PFGoogleWriters @($owned.writer)).complete -and -not $child.HasExited) 'Changed sole port ownership must prevent a stale stop.'
  $script:owners=@([int]$child.Id)
  Assert-Startup ((Stop-PFGoogleWriters @($owned.writer)).complete -and $child.HasExited) 'Only the verified owned synthetic process may be stopped after the final identity check.'
  $owned.writer.process.Dispose()
  Write-Output ('Hermes Google startup: ' + $script:checks + ' checks passed; synthetic private roots/processes only, no API restart.')
} finally {
  if ($slowServer) { try { if(-not $slowServer.HasExited){$slowServer.Kill();$null=$slowServer.WaitForExit(5000)} } finally {$slowServer.Dispose()} }
  if ($child) { try { if (-not $child.HasExited) { $child.Kill(); $null=$child.WaitForExit(5000) } } finally { $child.Dispose() } }
  $mutex.ReleaseMutex(); $mutex.Dispose()
  $full=[IO.Path]::GetFullPath($temporary);$parent=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
  if (-not $full.StartsWith($parent+'\',[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($full) -notmatch '^pf-hermes-startup-fixture-[a-f0-9]{32}$') { throw 'Unsafe fixture cleanup.' }
  if ([IO.Directory]::Exists($full)) { [IO.Directory]::Delete($full,$true) }
}
