$ErrorActionPreference = 'Stop'
$sourceRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$launcher = Join-Path $PSScriptRoot 'Start-Hermes.ps1'
$errors = $null; $tokens = $null
$tree = [Management.Automation.Language.Parser]::ParseFile($launcher,[ref]$tokens,[ref]$errors)
if ($errors) { throw 'Launcher syntax is invalid.' }
# Import only function declarations; never run launcher/database/service startup.
$definitions = $tree.FindAll({param($entry) $entry -is [Management.Automation.Language.FunctionDefinitionAst] -and ($entry.Name -match '^(Get|Read|Write|Invoke|Stop|ConvertTo|Test|Initialize)-PF' -or $entry.Name -eq 'Get-ListeningPids')},$true)
foreach ($definition in $definitions) { . ([scriptblock]::Create($definition.Extent.Text)) }
$script:checks = 0
function Assert-Startup { param([bool]$Value,[string]$Message) if (-not $Value) { throw $Message }; $script:checks++ }
$temporary = Join-Path ([IO.Path]::GetTempPath()) ('pf-hermes-startup-fixture-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($temporary)
$mutex = [Threading.Mutex]::new($false,(Get-PFHermesStartupMutexName $temporary)); [void]$mutex.WaitOne(0)
$child = $null; $slowServer = $null; $receiptOld=$null; $receiptNew=$null; $receiptWrong=$null
try {
  $node = (Get-Command node -ErrorAction Stop).Source
  $private = Join-Path $temporary 'native'; [void][IO.Directory]::CreateDirectory($private)
  $envFile = Join-Path $temporary 'private.env'
  $fakeSecret = 'fixture-only-private-oauth-master-not-production-0123456789'
  $envText = "PHANTOMFORCE_GOOGLE_DATA_DIR='$private'" + [Environment]::NewLine + "LOCALAPPDATA='$temporary'" + [Environment]::NewLine +
    "PHANTOMFORCE_OAUTH_VAULT_SECRET='$fakeSecret'" + [Environment]::NewLine + "PHANTOMFORCE_OAUTH_VAULT_KEY_ID='fixture-launcher-key'" + [Environment]::NewLine +
    "PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS='[]'" + [Environment]::NewLine + "PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY='true'" + [Environment]::NewLine +
    "PHANTOMFORCE_META_DATA_DIR='$(Join-Path $temporary 'meta-native')'" + [Environment]::NewLine + "PHANTOMFORCE_META_VAULT_SECRET='$fakeSecret'" + [Environment]::NewLine +
    "PHANTOMFORCE_META_VAULT_KEY_ID='fixture-meta-launcher'" + [Environment]::NewLine + "PHANTOMFORCE_NATIVE_META_MAINTENANCE_READY='true'" + [Environment]::NewLine + "PHANTOMFORCE_NATIVE_META_MAINTENANCE_GENERATION='forged-durable-generation'" + [Environment]::NewLine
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
  $metaRoot=Join-Path $temporary 'meta-native'
  $metaPlan=Read-PFNativeMetaStartupPlan $sourceRoot $node $envFile
  Assert-Startup ($metaPlan.complete -and $metaPlan.encryptionReady -and $metaPlan.remainingLocks -eq 0) 'Meta exact-env-file discovery must be bounded and independent of Google storage.'
  Assert-Startup (-not [IO.Directory]::Exists($metaRoot)) 'Read-only Meta planning must not initialize a key or storage tree.'
  Assert-Startup (Invoke-PFNativeMetaMaintenance $sourceRoot $node $envFile $mutex) 'Meta startup verifies its private tree through the controlled recovery pass.'
  [void][IO.Directory]::CreateDirectory($metaRoot)
  $metaKnown=Join-Path $metaRoot 'meta-master.bootstrap.lock'
  [IO.File]::WriteAllText($metaKnown,'{"version":1,"purpose":"native-meta-key-bootstrap","pid":1234,"nonce":"12345678-1234-4123-8123-123456789abc"}',[Text.UTF8Encoding]::new($false))
  Assert-Startup ((Invoke-PFNativeMetaMaintenance $sourceRoot $node $envFile $mutex) -and -not [IO.File]::Exists($metaKnown)) 'Actual Meta CLI planning and purpose-bound recovery must retire a proven abandoned marker.'
  $metaUnknown=Join-Path $metaRoot 'unproven.lock';[IO.File]::WriteAllText($metaUnknown,'preserve-meta-unknown')
  Assert-Startup (-not (Invoke-PFNativeMetaMaintenance $sourceRoot $node $envFile $mutex) -and [IO.File]::ReadAllText($metaUnknown) -ceq 'preserve-meta-unknown') 'A durable true flag or generation cannot bypass incomplete Meta inventory.'
  [IO.File]::Delete($metaUnknown)
  $metaPaused=Get-PFNativeMetaStartupEnvironment $false;$metaReady1=Get-PFNativeMetaStartupEnvironment $true;$metaReady2=Get-PFNativeMetaStartupEnvironment $true
  Assert-Startup ($metaPaused.ready -ceq 'false' -and $metaPaused.generation -ceq 'native-meta-paused') 'Unverified startup creates no reusable Meta generation.'
  Assert-Startup ($metaReady1.ready -ceq 'true' -and $metaReady1.generation -cmatch '\A[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\z') 'Verified startup issues a server-generated UUID generation.'
  Assert-Startup ($metaReady1.generation -cne $metaReady2.generation) 'Each verified restart obtains a fresh generation rather than borrowing the old process value.'
  Assert-Startup ((Get-PFHermesStartupMutexName $temporary) -eq (Get-PFHermesStartupMutexName ($temporary.ToUpperInvariant() + '\'))) 'Deployment mutex identity must be stable across path casing/trailing separators.'
  Assert-Startup ((Get-PFHermesStartupMutexName $temporary) -ne (Get-PFHermesStartupMutexName ($temporary + '-other'))) 'Different deployments need separate startup mutexes.'
  $fakeRoot = 'C:\fixture root'; $loader = ([Uri](Join-Path $fakeRoot 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri
  $apiCommand = 'node.exe --import ' + (ConvertTo-PFStartupArgument $loader) + ' src\index.ts'
  Assert-Startup ((Get-PFGoogleWriterClassification $fakeRoot $apiCommand) -eq 'requires-receipt') 'A relative API entry cannot prove its working directory and requires an exact receipt.'
  Assert-Startup ((Get-PFGoogleWriterClassification $fakeRoot ('node.exe -e "console.log(''' + $fakeRoot + '\server\src\index.ts'')"')) -ne 'api') 'An eval string mentioning the entry point cannot become a managed process to kill.'
  Assert-Startup ((Get-PFGoogleWriterClassification $fakeRoot ($apiCommand.Replace('fixture%20root','fixture%20root-sibling'))) -ne 'api') 'A sibling checkout cannot impersonate the canonical loader.'
  Assert-Startup ((Get-PFGoogleWriterClassification $fakeRoot ('node.exe --import ' + (ConvertTo-PFStartupArgument $loader) + ' scripts\bootstrap-native-google.ts')) -eq 'potential') 'An unreceipted relative bootstrap cannot establish its working directory.'
  Assert-Startup ((Get-PFGoogleWriterClassification $fakeRoot ('node.exe --import ' + (ConvertTo-PFStartupArgument $loader) + ' ' + (ConvertTo-PFStartupArgument (Join-Path $fakeRoot 'server\src\index.ts')))) -eq 'api') 'An absolute canonical API entry and canonical loader identify its source without relying on a working directory.'
  Assert-Startup ((Get-PFGoogleWriterClassification $fakeRoot ('node.exe --import ' + (ConvertTo-PFStartupArgument $loader) + ' ' + (ConvertTo-PFStartupArgument (Join-Path $fakeRoot 'server\scripts\bootstrap-native-google.ts')))) -eq 'bootstrap') 'An absolute canonical bootstrap entry and loader identify the managed bootstrap.'
  Assert-Startup ($null -eq (Get-PFStartupAbsoluteArgument 'C:server\src\index.ts')) 'A drive-relative script cannot be normalized against the launcher working directory.'
  Assert-Startup ($null -eq (Get-PFStartupAbsoluteArgument '\server\src\index.ts')) 'A current-drive rooted script cannot be normalized against the launcher drive.'
  Assert-Startup ((Get-PFGoogleWriterClassification $fakeRoot '') -eq 'unknown') 'Uninspectable Node commands cannot prove quiescence.'
  $arguments = @('node.exe','a b','quoted"value','C:\path with space\','literal$(not-executed)')
  $command = (@($arguments | ForEach-Object {ConvertTo-PFStartupArgument $_}) -join ' ')
  $parsed = @(Get-PFStartupCommandArguments $command)
  Assert-Startup (($parsed | ConvertTo-Json -Compress) -ceq ($arguments | ConvertTo-Json -Compress)) 'Private subprocess arguments survive Windows quoting without shell expansion.'
  $sourceText = [IO.File]::ReadAllText($launcher)
  Assert-Startup ($sourceText.IndexOf('$startupMutex.WaitOne(5000)') -lt $sourceText.IndexOf('$writerSnapshot = Get-PFGoogleWriterSnapshot')) 'Startup mutex must be held before writer capture.'
  Assert-Startup ($sourceText.LastIndexOf('$startupMutex.ReleaseMutex()') -gt $sourceText.IndexOf('$bindDeadline =')) 'All launcher paths keep the startup mutex through API binding.'
  Assert-Startup ($sourceText.IndexOf('$contractsBuild =') -lt $sourceText.IndexOf('$stopResult = Stop-PFGoogleWriters')) 'Contracts preflight must preserve a healthy API before replacement.'
  Assert-Startup ($sourceText.Contains("(Join-Path `$repo 'server\src\index.ts')") -and $sourceText -match '\$procArgs\s*=.*ConvertTo-PFStartupArgument') 'Future API launches must use an absolute entry and Windows argument quoting.'
  Assert-Startup ($sourceText.LastIndexOf('Write-PFHermesIdentityReceipt $repo $node $stateDir $Port $proc') -gt $sourceText.IndexOf('$bindDeadline =')) 'A startup receipt must not be published before the actual bind-success branch.'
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
  Assert-Startup ($snapshotDefinition.Extent.Text -notmatch 'Get-CimInstance' -and $snapshotDefinition.Extent.Text -match 'Get-PFGoogleProcessInventory \$Root') 'Every quiescence snapshot must use isolated bounded native transport with an explicit authoritative root.'
  $captureDefinition=@($definitions|Where-Object {$_.Name -eq 'Invoke-PFStartupBoundedCapture'})[0]
  $script:fixtureIpc=''
  function Invoke-PFStartupBoundedCapture {param([Diagnostics.ProcessStartInfo]$StartInfo,[int]$TimeoutMs,[int]$MaximumCharacters)return $script:fixtureIpc}
  try {
    $ipcRow=[ordered]@{ProcessId=42;CreatedTicks='638000000000000000';Image=$node;CommandLine='node.exe fixture.js'}
    $script:fixtureIpc=ConvertTo-Json -InputObject @{complete=$true;rows=@($ipcRow)} -Depth 4 -Compress
    $parsedInventory=Get-PFGoogleProcessInventory $sourceRoot
    Assert-Startup ($parsedInventory.rows.Count -eq 1 -and $parsedInventory.rows[0].CreatedTicks -is [long] -and $parsedInventory.rows[0].Image -eq $node) 'Native IPC must validate the image and retain exact creation ticks.'
    $script:fixtureIpc=ConvertTo-Json -InputObject @{complete=$true;rows=@($ipcRow,$ipcRow)} -Depth 4 -Compress
    Assert-Startup ($null -eq (Get-PFGoogleProcessInventory $sourceRoot)) 'Duplicate native process identities must invalidate the entire inventory.'
    $script:fixtureIpc=ConvertTo-Json -InputObject @{complete=$true;rows=@($ipcRow);extra='deny'} -Depth 4 -Compress
    Assert-Startup ($null -eq (Get-PFGoogleProcessInventory $sourceRoot)) 'Unexpected native envelope fields must be rejected.'
    $ipcRow.Image='C:relative\node.exe';$script:fixtureIpc=ConvertTo-Json -InputObject @{complete=$true;rows=@($ipcRow)} -Depth 4 -Compress
    Assert-Startup ($null -eq (Get-PFGoogleProcessInventory $sourceRoot)) 'A relative native executable path must invalidate the inventory.'
    $ipcRow.Image=$node;$ipcRow.CreatedTicks='638000000000000000.0';$script:fixtureIpc=ConvertTo-Json -InputObject @{complete=$true;rows=@($ipcRow)} -Depth 4 -Compress
    Assert-Startup ($null -eq (Get-PFGoogleProcessInventory $sourceRoot)) 'Creation identity cannot accept rounded or fractional timestamps.'
  }finally{. ([scriptblock]::Create($captureDefinition.Extent.Text))}
  # Real owned child transports, with fake preload code instead of private config
  # or the production planner. Oversized output must stop collection immediately.
  $fakePlanRoot=Join-Path $temporary 'bounded-plan'
  $fakePlanLoader=Join-Path $fakePlanRoot 'node_modules\tsx\dist\loader.mjs'
  $fakePlanScript=Join-Path $fakePlanRoot 'server\scripts\native-google-startup.ts'
  [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($fakePlanLoader));[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($fakePlanScript))
  [IO.File]::WriteAllText($fakePlanScript,'',[Text.UTF8Encoding]::new($false))
  $fakePlanPid=Join-Path ([IO.Path]::GetDirectoryName($fakePlanLoader)) 'capture.pid'
  $fakePlanPrelude='import fs from "node:fs";fs.writeFileSync(new URL("./capture.pid",import.meta.url),String(process.pid));'
  function Test-FixturePlanChildExited {
    $owned=$null
    try {
      if(-not [IO.File]::Exists($fakePlanPid)){return $false}
      $owned=[Diagnostics.Process]::GetProcessById([int][IO.File]::ReadAllText($fakePlanPid))
      return $owned.HasExited
    }catch [ArgumentException]{return $true}
    finally{if($owned){$owned.Dispose()}}
  }
  [IO.File]::WriteAllText($fakePlanLoader,($fakePlanPrelude+'process.stdout.write("x".repeat(196609));setTimeout(()=>process.exit(0),16000);await new Promise(()=>setInterval(()=>{},1000));'),[Text.UTF8Encoding]::new($false))
  $planBudget=[Diagnostics.Stopwatch]::StartNew();$oversizedPlan=Read-PFNativeGoogleStartupPlan $fakePlanRoot $node $envFile
  Assert-Startup ($null -eq $oversizedPlan -and $planBudget.ElapsedMilliseconds -lt 5000 -and (Test-FixturePlanChildExited)) 'Oversized plan stdout must stop incrementally and kill the owned child before the overall deadline.'
  [IO.File]::WriteAllText($fakePlanLoader,($fakePlanPrelude+'await new Promise(resolve=>process.stdout.write(String.fromCharCode(937).repeat(100000),resolve));process.exit(0);'),[Text.UTF8Encoding]::new($false))
  Assert-Startup ($null -eq (Read-PFNativeGoogleStartupPlan $fakePlanRoot $node $envFile) -and (Test-FixturePlanChildExited)) 'Plan output must satisfy the UTF8 byte cap even when its character count fits.'
  [IO.File]::WriteAllText($fakePlanLoader,($fakePlanPrelude+'process.stderr.write("x".repeat(2097152));setTimeout(()=>process.exit(0),16000);await new Promise(()=>setInterval(()=>{},1000));'),[Text.UTF8Encoding]::new($false))
  $planBudget=[Diagnostics.Stopwatch]::StartNew();$stalledPlan=Read-PFNativeGoogleStartupPlan $fakePlanRoot $node $envFile
  Assert-Startup ($null -eq $stalledPlan -and $planBudget.ElapsedMilliseconds -lt 14000 -and (Test-FixturePlanChildExited)) 'Stalled plan transport and unread stderr must obey one 12-second deadline and kill the owned child.'
  $planDefinition=@($definitions|Where-Object {$_.Name -eq 'Read-PFNativeGoogleStartupPlan'})[0]
  Assert-Startup ($planDefinition.Extent.Text -notmatch 'ReadToEndAsync' -and $planDefinition.Extent.Text -match 'Invoke-PFStartupBoundedCapture \$info 12000 196608') 'Plan transport must use bounded incremental capture without collecting stderr.'
  $slowInfo = [Diagnostics.ProcessStartInfo]::new(); $slowInfo.FileName=$node; $slowInfo.UseShellExecute=$false; $slowInfo.CreateNoWindow=$true; $slowInfo.RedirectStandardOutput=$true
  $slowCode = 'const h=require("node:http");const s=h.createServer((q,r)=>{r.writeHead(200,{"Content-Type":"application/json"});r.write("{");const t=setInterval(()=>r.write(" "),250);r.on("close",()=>clearInterval(t));});s.listen(0,"127.0.0.1",()=>process.stdout.write(String(s.address().port)+"\n"));'
  $slowInfo.Arguments=(ConvertTo-PFStartupArgument '-e')+' '+(ConvertTo-PFStartupArgument $slowCode)
  $slowServer=[Diagnostics.Process]::Start($slowInfo);$slowReady=$slowServer.StandardOutput.ReadLineAsync()
  if(-not $slowReady.Wait(5000)){throw 'Synthetic health server failed to start.'}
  $healthBudget=[Diagnostics.Stopwatch]::StartNew();$slowResult=Read-PFHermesHealth ([int]$slowReady.Result)
  Assert-Startup ($null -eq $slowResult -and $healthBudget.ElapsedMilliseconds -lt 7500) 'Slow chunked health responses must obey one total startup-proof deadline.'
  $slowServer.Kill();$null=$slowServer.WaitForExit(5000);$slowServer.Dispose();$slowServer=$null

  # Real private Node restart: create an old receipt, then replace the SAME path
  # only after the newly launched process owns the actual listening port.
  $receiptRoot=Join-Path $temporary 'receipt-api';$receiptState=Join-Path $receiptRoot 'state'
  [void][IO.Directory]::CreateDirectory($receiptState)
  $reserve=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0);$reserve.Start();$receiptPort=$reserve.LocalEndpoint.Port;$reserve.Stop()
  $receiptCode='const h=require("node:http"),r=require("node:readline");const s=h.createServer((q,a)=>a.end("fixture"));const start=()=>s.listen(Number(process.argv[1]),"127.0.0.1",()=>process.stdout.write("bound\n"));if(process.argv[2]==="wait"){process.stdout.write("warming\n");r.createInterface({input:process.stdin}).once("line",line=>{if(line==="listen")start();});}else start();'
  function Start-FixtureReceiptNode {param([string]$Mode)
    $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$node;$info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.RedirectStandardInput=$true;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
    $info.Arguments=(@('-e',$receiptCode,[string]$receiptPort,$Mode)|ForEach-Object {ConvertTo-PFStartupArgument $_}) -join ' '
    $process=[Diagnostics.Process]::Start($info);$null=$process.Handle;return $process
  }
  $receiptOld=Start-FixtureReceiptNode 'start';$ready=$receiptOld.StandardOutput.ReadLineAsync()
  if(-not $ready.Wait(5000) -or $ready.Result -cne 'bound'){throw 'Old synthetic receipt API did not bind.'}
  Assert-Startup (Write-PFHermesIdentityReceipt $receiptRoot $node $receiptState $receiptPort $receiptOld) 'An actual listening owned Node should receive its initial receipt.'
  $actualReceiptPath=Get-PFHermesIdentityPath $receiptRoot $receiptState $receiptPort
  $oldBytes=[IO.File]::ReadAllText($actualReceiptPath);$oldPid=$receiptOld.Id;$oldStarted=$receiptOld.StartTime.ToUniversalTime().Ticks
  $receiptOld.Kill();$null=$receiptOld.WaitForExit(5000)
  $receiptNew=Start-FixtureReceiptNode 'wait';$ready=$receiptNew.StandardOutput.ReadLineAsync()
  if(-not $ready.Wait(5000) -or $ready.Result -cne 'warming'){throw 'New synthetic receipt API did not warm.'}
  Assert-Startup (-not (Write-PFHermesIdentityReceipt $receiptRoot $node $receiptState $receiptPort $receiptNew) -and [IO.File]::ReadAllText($actualReceiptPath) -ceq $oldBytes) 'A newly started process without its listening port must preserve the old receipt.'
  $receiptNew.StandardInput.WriteLine('listen');$receiptNew.StandardInput.Flush();$ready=$receiptNew.StandardOutput.ReadLineAsync()
  if(-not $ready.Wait(5000) -or $ready.Result -cne 'bound'){throw 'New synthetic receipt API did not bind.'}
  $receiptWrong=Start-FixtureReceiptNode 'wait';$ready=$receiptWrong.StandardOutput.ReadLineAsync()
  if(-not $ready.Wait(5000) -or $ready.Result -cne 'warming'){throw 'Wrong synthetic receipt process did not start.'}
  Assert-Startup (-not (Write-PFHermesIdentityReceipt $receiptRoot $node $receiptState $receiptPort $receiptWrong) -and [IO.File]::ReadAllText($actualReceiptPath) -ceq $oldBytes) 'A different live Node may not publish a receipt for the listener it does not own.'
  Assert-Startup (Write-PFHermesIdentityReceipt $receiptRoot $node $receiptState $receiptPort $receiptNew) 'A new bound process must atomically replace the existing receipt using an actual null-string backup argument.'
  $newBytes=[IO.File]::ReadAllText($actualReceiptPath);$newReceipt=ConvertFrom-Json $newBytes
  Assert-Startup ($newBytes -cne $oldBytes -and $newReceipt.pid -eq $receiptNew.Id -and $newReceipt.pid -ne $oldPid -and $newReceipt.startTimeUtcTicks -eq $receiptNew.StartTime.ToUniversalTime().Ticks -and $newReceipt.startTimeUtcTicks -ne $oldStarted) 'Replacement bytes at the same receipt path must contain the new exact PID and creation ticks.'
  $actualIdentity=Get-PFCoreStartupIdentity $receiptRoot $node $receiptState $receiptPort ''
  try{Assert-Startup ($actualIdentity.writer -and $actualIdentity.writer.identitySource -ceq 'receipt' -and $actualIdentity.writer.id -eq $receiptNew.Id) 'The default identity verifier must accept the newly replaced actual listener receipt.'}finally{if($actualIdentity.writer){$actualIdentity.writer.process.Dispose()}}
  Assert-Startup (Write-PFHermesIdentityReceipt $receiptRoot $node $receiptState $receiptPort $receiptNew) 'Refreshing and replacing an existing receipt for the same live process must also succeed.'
  $newBytes=[IO.File]::ReadAllText($actualReceiptPath);$receiptNew.Kill();$null=$receiptNew.WaitForExit(5000)
  Assert-Startup (-not (Write-PFHermesIdentityReceipt $receiptRoot $node $receiptState $receiptPort $receiptNew) -and [IO.File]::ReadAllText($actualReceiptPath) -ceq $newBytes) 'An exited or timed-out process must never refresh a receipt.'
  $receiptWrong.Kill();$null=$receiptWrong.WaitForExit(5000)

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
  $inventoryDefinition=@($definitions|Where-Object {$_.Name -eq 'Get-PFGoogleProcessInventory'})[0]
  $snapshotState=Join-Path $temporary 'snapshot-state';[void][IO.Directory]::CreateDirectory($snapshotState)
  $snapshotLoader=([Uri](Join-Path $deployment 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri
  $relativeCommand='node.exe --import '+(ConvertTo-PFStartupArgument $snapshotLoader)+' src\index.ts'
  $absoluteCommand='node.exe --import '+(ConvertTo-PFStartupArgument $snapshotLoader)+' '+(ConvertTo-PFStartupArgument (Join-Path $deployment 'server\src\index.ts'))
  $script:snapshotRow=[pscustomobject]@{ProcessId=[int]$child.Id;CreatedTicks=[long]$child.StartTime.ToUniversalTime().Ticks;Image=$node;CommandLine=$relativeCommand}
  function Get-PFGoogleProcessInventory {param([string]$Root)return [pscustomobject]@{rows=@($script:snapshotRow)}}
  try {
    $snapshot=Get-PFGoogleWriterSnapshot $deployment $snapshotState $node 5190
    Assert-Startup (-not $snapshot.complete -and $snapshot.known.Count -eq 0 -and -not $child.HasExited) 'A canonical loader with a relative API from an unproven CWD must pause and preserve that process.'
    $script:snapshotRow.CommandLine=$absoluteCommand
    $snapshot=Get-PFGoogleWriterSnapshot $deployment $snapshotState $node 5190
    try{Assert-Startup ($snapshot.complete -and $snapshot.known.Count -eq 1 -and $snapshot.known[0].kind -eq 'api') 'An absolute canonical API with exact native creation/image is a verified writer.'}finally{foreach($writer in $snapshot.known){$writer.process.Dispose()}}
    $script:snapshotRow.CreatedTicks++;$snapshot=Get-PFGoogleWriterSnapshot $deployment $snapshotState $node 5190
    Assert-Startup (-not $snapshot.complete -and $snapshot.known.Count -eq 0 -and -not $child.HasExited) 'A one-tick native creation mismatch must pause and preserve the process.'
    $script:snapshotRow.CreatedTicks=[long]$child.StartTime.ToUniversalTime().Ticks;$script:snapshotRow.Image='C:\other-node\node.exe'
    $snapshot=Get-PFGoogleWriterSnapshot $deployment $snapshotState $node 5190
    Assert-Startup (-not $snapshot.complete -and $snapshot.known.Count -eq 0 -and -not $child.HasExited) 'A native executable mismatch must never become a known writer to kill.'
    $script:snapshotRow.Image=$node;$script:snapshotRow.CommandLine=$relativeCommand
    Assert-Startup (Write-PFHermesIdentityReceipt $deployment $node $snapshotState 5190 $child) 'A synthetic relative API receipt should be created only in the fixture state.'
    $snapshot=Get-PFGoogleWriterSnapshot $deployment $snapshotState $node 5190
    try{Assert-Startup ($snapshot.complete -and $snapshot.known.Count -eq 1 -and $snapshot.known[0].identitySource -ceq 'receipt') 'An exact same-root/port/PID/start/executable receipt proves the transition relative API.'}finally{foreach($writer in $snapshot.known){$writer.process.Dispose()}}
    $snapshot=Get-PFGoogleWriterSnapshot $deployment $snapshotState $node 5191
    Assert-Startup (-not $snapshot.complete -and $snapshot.known.Count -eq 0) 'A receipt for another port cannot authorize a relative API writer.'
    $script:snapshotRow.CommandLine='node.exe --import '+(ConvertTo-PFStartupArgument $snapshotLoader)+' scripts\bootstrap-native-google.ts'
    $snapshot=Get-PFGoogleWriterSnapshot $deployment $snapshotState $node 5190
    Assert-Startup (-not $snapshot.complete -and $snapshot.known.Count -eq 0 -and -not $child.HasExited) 'A relative bootstrap stays potential even when its PID also has an API receipt.'
  }finally{. ([scriptblock]::Create($inventoryDefinition.Extent.Text))}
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
  foreach($receiptProcess in @($receiptOld,$receiptNew,$receiptWrong)){if($receiptProcess){try{if(-not $receiptProcess.HasExited){$receiptProcess.Kill();$null=$receiptProcess.WaitForExit(5000)}}finally{$receiptProcess.Dispose()}}}
  if ($slowServer) { try { if(-not $slowServer.HasExited){$slowServer.Kill();$null=$slowServer.WaitForExit(5000)} } finally {$slowServer.Dispose()} }
  if ($child) { try { if (-not $child.HasExited) { $child.Kill(); $null=$child.WaitForExit(5000) } } finally { $child.Dispose() } }
  $mutex.ReleaseMutex(); $mutex.Dispose()
  $full=[IO.Path]::GetFullPath($temporary);$parent=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
  if (-not $full.StartsWith($parent+'\',[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($full) -notmatch '^pf-hermes-startup-fixture-[a-f0-9]{32}$') { throw 'Unsafe fixture cleanup.' }
  if ([IO.Directory]::Exists($full)) { [IO.Directory]::Delete($full,$true) }
}
