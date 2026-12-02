$ErrorActionPreference = 'Stop'
Import-Module Microsoft.PowerShell.Utility -ErrorAction Stop
Import-Module Microsoft.PowerShell.Management -ErrorAction Stop
# Fixture seam: execute a byte-identical copy of production Sync at disposable,
# nonproduction roots/ports. Only this fresh test process replaces its command
# boundary (git/node/HTTP/netstat/sleep) and provides inert fixture launchers.
# No test switches, alternate transport or bypasses are added to production.
$sourceRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$temporary = Join-Path ([IO.Path]::GetTempPath()) ('pf-admin-sync-receipt-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($temporary)
$oldLocalAppData = $env:LOCALAPPDATA
$env:LOCALAPPDATA = Join-Path $temporary 'local'
$script:checks = 0
function Assert-Sync([bool]$Value,[string]$Label) { if (-not $Value) { throw $Label }; $script:checks++ }
function global:Get-PFFixtureBlobOid([string]$Path) {
  $text = ([Text.UTF8Encoding]::new($false,$true)).GetString([IO.File]::ReadAllBytes($Path)).Replace("`r`n","`n")
  $bytes = [Text.Encoding]::UTF8.GetBytes($text); $header = [Text.Encoding]::ASCII.GetBytes(('blob '+$bytes.Length+[char]0))
  $all = [byte[]]::new($header.Length+$bytes.Length); [Array]::Copy($header,0,$all,0,$header.Length); [Array]::Copy($bytes,0,$all,$header.Length,$bytes.Length)
  $sha = [Security.Cryptography.SHA1]::Create(); try { return ([BitConverter]::ToString($sha.ComputeHash($all))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() }
}
function global:git {
  $row = $global:PFAdminSyncFixture; $parts = @($args | ForEach-Object { [string]$_ }); $row.git.Add(($parts -join ' ')); $global:LASTEXITCODE = 0
  $command = $parts[2..($parts.Length-1)] -join ' '
  foreach ($path in @('ops/admin-live/Sync-AdminMain.ps1','ops/admin-live/hermes-runtime-state.ps1')) {
    if ($command -ceq ('rev-parse '+$row.head+':'+$path)) { return $row.committedOids[$path] }
  }
  if ($command.StartsWith('hash-object --path ')) { return Get-PFFixtureBlobOid $parts[-1] }
  switch ($command) {
    'rev-parse --abbrev-ref HEAD' { return 'main' }
    'rev-parse HEAD' { return $row.head }
    'rev-parse origin/main' { return $row.remote }
    'status --porcelain --untracked-files=normal' { if ($row.dirty) { return ' M preserved-private-record' }; return '' }
    'fetch --quiet origin main' { if ($row.mode -eq 'offline') { $global:LASTEXITCODE = 1; return 'PRIVATE_FETCH_DIAGNOSTIC' }; return '' }
    'merge --ff-only origin/main' {
      if ($row.mode -eq 'own-merge') {
        [IO.File]::WriteAllBytes((Join-Path $row.root 'ops/admin-live/Sync-AdminMain.ps1'),$row.rollbackSync)
        [IO.File]::WriteAllBytes((Join-Path $row.root 'ops/admin-live/hermes-runtime-state.ps1'),$row.rollbackHelper)
      }
      $row.head = $row.remote; return ''
    }
    default { throw 'Unexpected fixture git operation.' }
  }
}
function global:node {
  $row = $global:PFAdminSyncFixture; $row.nodeCalls++; $global:LASTEXITCODE = 0
  if (($args -join ' ') -notmatch 'ensure-workspace-contracts.mjs.+--repo-root.+--check') { throw 'Unexpected fixture Node operation.' }
  if ($row.mode -eq 'contracts-failed') { $global:LASTEXITCODE = 1; return 'PRIVATE_CONTRACT_DIAGNOSTIC' }
  $value = if ($row.mode -eq 'late-contracts' -and $row.nodeCalls -ge 3) { 'd' * 64 } else { $row.contracts }
  return ('{"sourceHash":"' + $value + '"}')
}
function global:netstat {
  $row = $global:PFAdminSyncFixture
  'TCP 127.0.0.1:36177 0.0.0.0:0 LISTENING 1111'
  if ($row.apiListening) { 'TCP 127.0.0.1:36190 0.0.0.0:0 LISTENING 2222' }
}
function global:Start-Sleep { param([int]$Milliseconds,[int]$Seconds) $global:PFAdminSyncFixture.sleeps++ }
function global:Get-FileHash {
  param([string]$Algorithm,[string]$LiteralPath)
  if ($Algorithm -cne 'SHA256') { throw 'Unexpected fixture hash algorithm.' }
  $hash = [Security.Cryptography.SHA256]::Create(); $stream = [IO.File]::OpenRead($LiteralPath)
  try { return [pscustomobject]@{Hash=([BitConverter]::ToString($hash.ComputeHash($stream))).Replace('-','')} } finally { $stream.Dispose(); $hash.Dispose() }
}
function global:Invoke-RestMethod {
  param([string]$Uri,[int]$TimeoutSec,[int]$MaximumRedirection)
  $row = $global:PFAdminSyncFixture; $row.reads.Add([pscustomobject]@{uri=$Uri;timeout=$TimeoutSec;redirect=$MaximumRedirection})
  if ($Uri -eq 'http://127.0.0.1:36177/health') {
    $root = if ($row.mode -eq 'wrong-root') { Join-Path $temporary 'foreign' } else { $row.root }
    $hash = if ($row.mode -in @('wrong-static','static-busy')) { 'f' * 16 } else { $row.staticHash }
    return [pscustomobject]@{ok=$true;service='phantomforce-admin-static';root=$root;source_hash=$hash;jobs_running=$(if($row.mode -eq 'static-busy'){1}else{0})}
  }
  if ($Uri -ne 'http://127.0.0.1:36190/health') { throw 'No real or external HTTP is permitted.' }
  $row.apiReads++
  if ($row.mode -eq 'transient' -and $row.apiReads -le 3) { throw 'PRIVATE_TRANSIENT_DIAGNOSTIC' }
  if ($row.mode -eq 'api-unavailable') { throw 'PRIVATE_API_DIAGNOSTIC' }
  if ($row.mode -eq 'late-head' -and $row.apiReads -ge 2) { $row.head = 'e' * 40 }
  if ($row.mode -eq 'late-dirty' -and $row.apiReads -ge 2) { $row.dirty = $true }
  return [pscustomobject]@{ok=$true;service='phantomforce-server';commit=$row.apiCommit;contractsSourceHash=$row.contracts;workforceStartupReady=($row.mode -ne 'workforce-paused')}
}
try {
  $fixtureRoot = Join-Path $temporary 'repo'; $ops = Join-Path $fixtureRoot 'ops\admin-live'; [void][IO.Directory]::CreateDirectory($ops)
  foreach ($name in @('Sync-AdminMain.ps1','hermes-runtime-state.ps1')) { [IO.File]::WriteAllBytes((Join-Path $ops $name),[IO.File]::ReadAllBytes((Join-Path $PSScriptRoot $name))) }
  [void][IO.Directory]::CreateDirectory((Join-Path $fixtureRoot 'app'))
  [IO.File]::WriteAllText((Join-Path $ops 'admin-static-server.mjs'),'synthetic-static-source',[Text.UTF8Encoding]::new($false))
  [IO.File]::WriteAllText((Join-Path $ops 'Start-AdminLive.ps1'),'param($RepoRoot,$Port,[switch]$StopExisting) $global:PFAdminSyncFixture.staticStarts++',[Text.UTF8Encoding]::new($false))
  $fakeHermes = @'
param($RepoRoot,$Port,$Commit,[switch]$StopExisting)
$row=$global:PFAdminSyncFixture;$row.starts++;$row.launchCommits.Add($Commit)
if($Commit -cne $row.head){throw 'A fixture launch cannot relabel a different HEAD.'}
if($row.mode -eq 'launcher-failed'){throw 'PRIVATE_STARTUP_DIAGNOSTIC'}
$row.apiListening=$true;$row.apiCommit=$Commit
foreach($family in @('Native Google','Native Meta','Legacy social','Workforce')){
  $ready=if($row.mode -eq 'native-paused' -and $family -eq 'Native Google'){'false'}else{'true'}
  Write-Output ($family+' startup maintenance ready: '+$ready)
}
'@
  [IO.File]::WriteAllText((Join-Path $ops 'Start-Hermes.ps1'),$fakeHermes,[Text.UTF8Encoding]::new($false))
  $staticHash = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $ops 'admin-static-server.mjs')).Hash.Substring(0,16).ToLowerInvariant()
  . (Join-Path $ops 'hermes-runtime-state.ps1')
  $commit = 'a' * 40; $contracts = 'b' * 64
  $static = [pscustomobject]@{ok=$true;service='phantomforce-admin-static';root=$fixtureRoot;source_hash=$staticHash}
  $api = [pscustomobject]@{ok=$true;service='phantomforce-server';commit=$commit;contractsSourceHash=$contracts;workforceStartupReady=$true}
  $good = Test-PFAdminSyncReceipt -StaticHealth $static -HermesHealth $api -RepoRoot $fixtureRoot -Commit $commit -ContractsSourceHash $contracts -StaticSourceHash $staticHash
  Assert-Sync ($good.verified -and $good.nativeStartupObservation -ceq 'not_observed') 'Current API health verifies only observable readiness, never invented native-family readiness.'
  $allReady = @('Native Google','Native Meta','Legacy social','Workforce' | ForEach-Object { $_+' startup maintenance ready: true' })
  $complete = Test-PFAdminSyncReceipt -StaticHealth $static -HermesHealth $api -RepoRoot $fixtureRoot -Commit $commit -ContractsSourceHash $contracts -StaticSourceHash $staticHash -StartupLines $allReady
  Assert-Sync ($complete.nativeStartupObservation -ceq 'launcher_reported_ready') 'Only all four unique exact true launcher lines establish a complete reported launch observation.'
  foreach ($partial in @(@($allReady[0]),@($allReady[0..2]),@($allReady[0..2]+$allReady[0]),@($allReady+$allReady[0]))) {
    $observation = Test-PFAdminSyncReceipt -StaticHealth $static -HermesHealth $api -RepoRoot $fixtureRoot -Commit $commit -ContractsSourceHash $contracts -StaticSourceHash $staticHash -StartupLines $partial
    Assert-Sync ($observation.nativeStartupObservation -ceq 'launcher_reported_partial') 'Missing or duplicate launch observations never imply all families reported ready.'
  }
  foreach ($family in @('Native Google','Native Meta','Legacy social','Workforce')) {
    $denied = Test-PFAdminSyncReceipt -StaticHealth $static -HermesHealth $api -RepoRoot $fixtureRoot -Commit $commit -ContractsSourceHash $contracts -StaticSourceHash $staticHash -StartupLines @($family+' startup maintenance ready: false')
    Assert-Sync (-not $denied.verified -and $denied.reason -ceq 'SYNC_STARTUP_ATTENTION') 'Every actual captured paused-family line prevents success.'
  }
  foreach ($bad in @($null,'true',$false)) {
    $copy = $api.PSObject.Copy(); $copy.workforceStartupReady = $bad
    Assert-Sync (-not (Test-PFAdminSyncReceipt -StaticHealth $static -HermesHealth $copy -RepoRoot $fixtureRoot -Commit $commit -ContractsSourceHash $contracts -StaticSourceHash $staticHash).verified) 'Missing, string or false workforce readiness cannot prove success.'
  }
  $witness = Join-Path $fixtureRoot 'preserved-record.fixture'; [IO.File]::WriteAllText($witness,'PRESERVE_NEWER_RECORDS_AND_TOMBSTONES')
  $originalSync = [IO.File]::ReadAllBytes((Join-Path $ops 'Sync-AdminMain.ps1')); $originalHelper = [IO.File]::ReadAllBytes((Join-Path $ops 'hermes-runtime-state.ps1'))
  $committedOids = @{}; foreach ($path in @('ops/admin-live/Sync-AdminMain.ps1','ops/admin-live/hermes-runtime-state.ps1')) { $committedOids[$path] = Get-PFFixtureBlobOid (Join-Path $fixtureRoot $path) }
  foreach ($mode in @('healthy','update','offline','dirty','launcher-failed','native-paused','workforce-paused','wrong-root','wrong-static','static-busy','api-unavailable','contracts-failed','late-contracts','late-head','late-dirty','transient','skip-hermes')) {
    $global:PFAdminSyncFixture = @{mode=$mode;root=$fixtureRoot;head=$commit;remote=$commit;apiCommit=$commit;contracts=$contracts;staticHash=$staticHash;committedOids=$committedOids;dirty=($mode -eq 'dirty');apiListening=($mode -ne 'offline');starts=0;staticStarts=0;nodeCalls=0;apiReads=0;sleeps=0;git=[Collections.Generic.List[string]]::new();reads=[Collections.Generic.List[object]]::new();launchCommits=[Collections.Generic.List[string]]::new()}
    $row = $global:PFAdminSyncFixture
    if ($mode -eq 'update') { $row.remote = 'c' * 40 }
    if ($mode -in @('launcher-failed','native-paused')) { $row.apiCommit = 'f' * 40 }
    $failed = $false; $output = ''
    try { $output = (& (Join-Path $ops 'Sync-AdminMain.ps1') -RepoRoot $fixtureRoot -Port 36177 -HermesPort 36190 -SkipHermes:($mode -eq 'skip-hermes') 3>&1 | Out-String) }
    catch { $failed = $true; $output += $_.Exception.Message }
    $manifest = Get-Content -LiteralPath (Join-Path $fixtureRoot 'app\.phantomforce-sync.json') -Raw | ConvertFrom-Json
    $expectedFailure = $mode -notin @('healthy','update','offline','dirty','transient','skip-hermes')
    Assert-Sync ($failed -eq $expectedFailure) ('The actual production Sync returns the truthful bounded outcome for '+$mode+'. Output: '+$output)
    Assert-Sync ($output -notmatch 'PRIVATE_') ('Private diagnostics are never forwarded for '+$mode)
    Assert-Sync ([IO.File]::ReadAllText($witness) -ceq 'PRESERVE_NEWER_RECORDS_AND_TOMBSTONES') ('Sync never restores or rewrites private record bytes for '+$mode)
    Assert-Sync (@($row.reads | Where-Object { $_.uri -notmatch '^http://127\.0\.0\.1:(36177|36190)/health$' -or $_.timeout -gt 6 }).Count -eq 0) ('Only bounded synthetic loopback health reads occurred for '+$mode)
    if ($expectedFailure -or $mode -in @('dirty','skip-hermes')) {
      Assert-Sync ($manifest.sync_status -ceq 'blocked' -and $output -notmatch 'synced and verified') ('No failed or intentionally incomplete '+$mode+' can advertise success')
    } else {
      Assert-Sync ($manifest.sync_status -ceq 'ok' -and $manifest.commit -ceq $row.head) ('Verified '+$mode+' has a matching actual commit receipt')
    }
    if ($mode -eq 'dirty') { Assert-Sync (@($row.git | Where-Object { $_ -match '(?:^| )fetch --quiet origin main$' }).Count -eq 0 -and $row.starts -eq 0 -and $row.staticStarts -eq 0) 'Dirty source remains preserved without a fetch, reset or service replacement.' }
    if ($mode -eq 'static-busy') { Assert-Sync ($row.staticStarts -eq 0 -and $manifest.sync_status -ceq 'blocked') 'A running render defers static replacement but cannot become a successful aligned receipt.' }
    if ($mode -eq 'offline') { Assert-Sync ($row.starts -eq 1 -and $output -match 'local deployment verified' -and $output -notmatch 'synced and verified') 'Network failure still repairs the local API and reports only verified local alignment.' }
    if ($mode -eq 'update') { Assert-Sync (@($row.git | Where-Object { $_ -match 'merge --ff-only origin/main' }).Count -eq 1 -and $row.launchCommits[0] -ceq $row.head) 'A prepared update remains fast-forward-only and launches the actual new HEAD.' }
    if ($mode -eq 'workforce-paused') { Assert-Sync ($row.sleeps -eq 3 -and $manifest.sync_reason -ceq 'SYNC_WORKFORCE_NOT_READY') 'An aligned but paused API fails after the fixed bounded health retries.' }
    if ($mode -eq 'native-paused') { Assert-Sync ($manifest.native_startup_observation -ceq 'launcher_reported_attention') 'A failed launch retains its actual fixed readiness observation in the blocked receipt.' }
    if ($mode -eq 'skip-hermes') { Assert-Sync ($row.apiReads -eq 0 -and $row.starts -eq 0 -and $output -match 'API verification skipped') 'Explicit UI-only repair preserves SkipHermes without pretending API verification.' }
  }
  # Read exact public baseline Git blobs through a binary pipe. No provider,
  # environment file, live checkout or account inventory participates.
  function Read-FixtureBaseline([string]$Relative) {
    $start = [Diagnostics.ProcessStartInfo]::new(); $start.FileName = (Get-Command git.exe -ErrorAction Stop).Source
    $start.Arguments = '-C "'+$sourceRoot+'" show "d010ed60a04f8a7dc306f8aa4d218503bd6d8369:'+ $Relative +'"'
    $start.UseShellExecute=$false; $start.CreateNoWindow=$true; $start.RedirectStandardOutput=$true; $start.RedirectStandardError=$true
    $process=[Diagnostics.Process]::Start($start); $memory=[IO.MemoryStream]::new()
    try { $errors=$process.StandardError.ReadToEndAsync(); $process.StandardOutput.BaseStream.CopyTo($memory); if(-not $process.WaitForExit(10000) -or $process.ExitCode -ne 0 -or $memory.Length -gt 262144){throw 'Baseline fixture blob unavailable.'}; return ,$memory.ToArray() }
    finally {$memory.Dispose();$process.Dispose()}
  }
  $rollbackSync = Read-FixtureBaseline 'ops/admin-live/Sync-AdminMain.ps1'; $rollbackHelper = Read-FixtureBaseline 'ops/admin-live/hermes-runtime-state.ps1'
  $syncFile = Join-Path $ops 'Sync-AdminMain.ps1'; $helperFile = Join-Path $ops 'hermes-runtime-state.ps1'; $manifestFile=Join-Path $fixtureRoot 'app\.phantomforce-sync.json'
  foreach($scenario in @('helper-dirty','helper-committed-incompatible','helper-parameter-missing','helper-too-large','helper-compatible','sync-head-mismatch','source-root-mismatch','loaded-ast-drift','own-merge','unicode-crlf','unicode-bom')) {
    [IO.File]::WriteAllBytes($syncFile,$originalSync);[IO.File]::WriteAllBytes($helperFile,$originalHelper)
    $global:PFAdminSyncFixture=@{mode=$scenario;root=$fixtureRoot;head=$commit;remote=$commit;apiCommit=$commit;contracts=$contracts;staticHash=$staticHash;committedOids=@{};dirty=$false;apiListening=$true;starts=0;staticStarts=0;nodeCalls=0;apiReads=0;sleeps=0;helperExecuted=0;git=[Collections.Generic.List[string]]::new();reads=[Collections.Generic.List[object]]::new();launchCommits=[Collections.Generic.List[string]]::new();rollbackSync=$rollbackSync;rollbackHelper=$rollbackHelper}
    $row=$global:PFAdminSyncFixture
    if($scenario -in @('unicode-crlf','unicode-bom')) {
      $text=([Text.UTF8Encoding]::new($false,$true)).GetString($originalSync).Replace("`r`n","`n")+"`n# Unicode source: caf$([char]0xe9) $([char]0x2014) $([char]0x03a9)`n"
      [IO.File]::WriteAllText($syncFile,$text.Replace("`n","`r`n"),[Text.UTF8Encoding]::new(($scenario -eq 'unicode-bom')))
    }
    foreach($path in @('ops/admin-live/Sync-AdminMain.ps1','ops/admin-live/hermes-runtime-state.ps1')){$row.committedOids[$path]=Get-PFFixtureBlobOid (Join-Path $fixtureRoot $path)}
    if($scenario -eq 'helper-dirty'){[IO.File]::AppendAllText($helperFile,"`n`$global:PFAdminSyncFixture.helperExecuted++`n")}
    if($scenario -eq 'helper-committed-incompatible'){[IO.File]::WriteAllBytes($helperFile,$rollbackHelper);$row.committedOids['ops/admin-live/hermes-runtime-state.ps1']=Get-PFFixtureBlobOid $helperFile}
    if($scenario -eq 'helper-parameter-missing'){$text=[IO.File]::ReadAllText($helperFile).Replace('[string]$StaticSourceHash','[string]$UnavailableParameter');[IO.File]::WriteAllText($helperFile,$text,[Text.UTF8Encoding]::new($false));$row.committedOids['ops/admin-live/hermes-runtime-state.ps1']=Get-PFFixtureBlobOid $helperFile}
    if($scenario -eq 'helper-too-large'){[IO.File]::WriteAllBytes($helperFile,[byte[]]::new(262145))}
    if($scenario -eq 'helper-compatible'){[IO.File]::AppendAllText($helperFile,"`n`$global:PFAdminSyncFixture.helperExecuted++`n");$row.committedOids['ops/admin-live/hermes-runtime-state.ps1']=Get-PFFixtureBlobOid $helperFile}
    if($scenario -eq 'sync-head-mismatch'){$row.committedOids['ops/admin-live/Sync-AdminMain.ps1']='f'*40}
    if($scenario -eq 'own-merge'){$row.remote='c'*40}
    $retained=$null
    $invokeFile=$syncFile
    if($scenario -eq 'source-root-mismatch'){$siblingOps=Join-Path $temporary 'sibling/ops/admin-live';[void][IO.Directory]::CreateDirectory($siblingOps);$invokeFile=Join-Path $siblingOps 'Sync-AdminMain.ps1';[IO.File]::WriteAllBytes($invokeFile,$originalSync);[IO.File]::WriteAllBytes((Join-Path $siblingOps 'hermes-runtime-state.ps1'),$originalHelper)}
    if($scenario -eq 'loaded-ast-drift'){$retained=(Get-Command $syncFile).ScriptBlock;[IO.File]::WriteAllBytes($syncFile,$rollbackSync);[IO.File]::WriteAllBytes($helperFile,$rollbackHelper);foreach($path in @('ops/admin-live/Sync-AdminMain.ps1','ops/admin-live/hermes-runtime-state.ps1')){$row.committedOids[$path]=Get-PFFixtureBlobOid (Join-Path $fixtureRoot $path)}}
    $prior=[Text.Encoding]::UTF8.GetBytes('{"sync_status":"ok","preserve":"CURRENT_HEALTHY_MANIFEST"}');[IO.File]::WriteAllBytes($manifestFile,$prior)
    $failed=$false;$message=''
    try{if($retained){$null=& $retained -RepoRoot $fixtureRoot -Port 36177 -HermesPort 36190}else{$null=& $invokeFile -RepoRoot $fixtureRoot -Port 36177 -HermesPort 36190}}catch{$failed=$true;$message=$_.Exception.Message}
    $reject=$scenario -in @('helper-dirty','helper-committed-incompatible','helper-parameter-missing','helper-too-large','sync-head-mismatch','source-root-mismatch','loaded-ast-drift')
    Assert-Sync ($failed -eq $reject) ('Source/helper contract outcome: '+$scenario+' '+$message)
    if($reject){
      Assert-Sync ($message -match 'SYNC_SOURCE_CHANGED' -and [Convert]::ToBase64String([IO.File]::ReadAllBytes($manifestFile)) -ceq [Convert]::ToBase64String($prior)) ('Source mismatch preserves the prior healthy manifest: '+$scenario)
      Assert-Sync ($row.helperExecuted -eq 0 -and $row.nodeCalls -eq 0 -and $row.reads.Count -eq 0 -and $row.starts -eq 0 -and $row.staticStarts -eq 0 -and @($row.git|Where-Object{$_ -match 'fetch|merge'}).Count -eq 0) ('No helper, fetch, health, Node or service effect before admission: '+$scenario)
    }else{
      Assert-Sync ((Get-Content -LiteralPath $manifestFile -Raw|ConvertFrom-Json).sync_status -ceq 'ok') ('Coherent source produces an actual verified receipt: '+$scenario)
      if($scenario -eq 'helper-compatible'){Assert-Sync ($row.helperExecuted -eq 1) 'Unchanged Sync loads the new independently committed compatible helper, not an ambient old function.'}
      if($scenario -eq 'own-merge'){Assert-Sync ([Convert]::ToBase64String([IO.File]::ReadAllBytes($syncFile)) -ceq [Convert]::ToBase64String($rollbackSync)) 'The coherent invocation genuinely survives its own exact rollback file replacement.'}
    }
  }
  # A separate runspace parses the actual file and pauses at an EXISTING command
  # boundary before lock acquisition. The parent holds a REAL FileShare.None
  # lock, replaces disk/HEAD, releases it, then resumes the original loaded AST.
  [IO.File]::WriteAllBytes($syncFile,$originalSync);[IO.File]::WriteAllBytes($helperFile,$originalHelper)
  $row=@{mode='concurrent';root=$fixtureRoot;head=$commit;remote=$commit;apiCommit=$commit;contracts=$contracts;staticHash=$staticHash;committedOids=@{};dirty=$false;apiListening=$true;starts=0;staticStarts=0;nodeCalls=0;apiReads=0;sleeps=0;helperExecuted=0;git=[Collections.Generic.List[string]]::new();reads=[Collections.Generic.List[object]]::new();launchCommits=[Collections.Generic.List[string]]::new()}
  foreach($path in @('ops/admin-live/Sync-AdminMain.ps1','ops/admin-live/hermes-runtime-state.ps1')){$row.committedOids[$path]=Get-PFFixtureBlobOid (Join-Path $fixtureRoot $path)}
  [IO.File]::WriteAllBytes($manifestFile,$prior)
  $entered=[Threading.ManualResetEventSlim]::new($false);$released=[Threading.ManualResetEventSlim]::new($false)
  $held=[IO.File]::Open((Join-Path $env:LOCALAPPDATA 'PhantomForce\admin-live\sync.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
  $space=[RunspaceFactory]::CreateRunspace();$space.Open();$runner=[PowerShell]::Create();$runner.Runspace=$space
  foreach($pair in @(@('PFAdminSyncFixture',$row),@('PFEntered',$entered),@('PFReleased',$released),@('PFSyncFile',$syncFile),@('PFFixtureRoot',$fixtureRoot))){$space.SessionStateProxy.SetVariable($pair[0],$pair[1])}
  $commands='Import-Module Microsoft.PowerShell.Utility;Import-Module Microsoft.PowerShell.Management;'+[Environment]::NewLine
  foreach($name in @('git','node','netstat','Start-Sleep','Invoke-RestMethod','Get-FileHash','Get-PFFixtureBlobOid')){$commands+='function global:'+$name+' {'+(Get-Command $name).Definition+'}'+[Environment]::NewLine}
  $commands+=@'
function global:New-Item {param($Path,$ItemType,[switch]$Force) $global:PFEntered.Set();if(-not $global:PFReleased.Wait(10000)){throw 'Fixture boundary timed out.'};Microsoft.PowerShell.Management\New-Item -Path $Path -ItemType $ItemType -Force:$Force}
try { & $global:PFSyncFile -RepoRoot $global:PFFixtureRoot -Port 36177 -HermesPort 36190;[pscustomobject]@{failed=$false;message=''} }catch{[pscustomobject]@{failed=$true;message=$_.Exception.Message}}
'@
  try{
    $null=$runner.AddScript($commands);$pending=$runner.BeginInvoke()
    Assert-Sync ($entered.Wait(10000)) 'The child enters after parsing its actual Sync source, before acquiring the updater lock.'
    $exclusive=$false;try{$other=[IO.File]::Open((Join-Path $env:LOCALAPPDATA 'PhantomForce\admin-live\sync.lock'),[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$other.Dispose()}catch{$exclusive=$true}
    Assert-Sync $exclusive 'The real OS file lock excludes a competing handle.'
    [IO.File]::WriteAllBytes($syncFile,$rollbackSync);[IO.File]::WriteAllBytes($helperFile,$rollbackHelper);$row.head='d'*40
    foreach($path in @('ops/admin-live/Sync-AdminMain.ps1','ops/admin-live/hermes-runtime-state.ps1')){$row.committedOids[$path]=Get-PFFixtureBlobOid (Join-Path $fixtureRoot $path)}
    $held.Dispose();$held=$null;$released.Set();$results=$runner.EndInvoke($pending);$outcome=@($results|Where-Object{$_.PSObject.Properties['failed']})[-1]
    Assert-Sync ($outcome.failed -and $outcome.message -match 'SYNC_SOURCE_CHANGED') 'The original parsed body rejects the newer disk pair after actual lock release.'
    Assert-Sync ($row.helperExecuted -eq 0 -and $row.nodeCalls -eq 0 -and $row.reads.Count -eq 0 -and $row.starts -eq 0 -and $row.staticStarts -eq 0 -and $row.git.Count -eq 0) 'Concurrent source replacement executes no helper, Git, Node, health or service effect.'
    Assert-Sync ([Convert]::ToBase64String([IO.File]::ReadAllBytes($manifestFile)) -ceq [Convert]::ToBase64String($prior)) 'A stale concurrent invocation never clobbers the newer healthy manifest.'
  }finally{if($held){$held.Dispose()};$released.Set();$runner.Dispose();$space.Dispose();$entered.Dispose();$released.Dispose()}
  Write-Output ("Admin sync receipt: $script:checks production validator/full-script checks passed; synthetic command boundary only.")
} finally {
  $env:LOCALAPPDATA = $oldLocalAppData
  foreach ($name in @('git','node','netstat','Start-Sleep','Invoke-RestMethod','Get-FileHash','Get-PFFixtureBlobOid')) { Remove-Item -LiteralPath ('Function:\global:'+ $name) -ErrorAction SilentlyContinue }
  Remove-Variable -Name PFAdminSyncFixture -Scope Global -ErrorAction SilentlyContinue
  $absolute = [IO.Path]::GetFullPath($temporary); $parent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\','/') + [IO.Path]::DirectorySeparatorChar
  if (-not $absolute.StartsWith($parent,[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($absolute) -notlike 'pf-admin-sync-receipt-*') { throw 'Unsafe fixture cleanup.' }
  Remove-Item -LiteralPath $absolute -Recurse -Force
}
