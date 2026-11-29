param([string]$WorkerMode = '', [string]$FixtureRoot = '', [string]$ProbeRoot = '', [string]$ProbePath = '', [string]$Barrier = '')
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This synthetic recovery fixture requires Windows.' }
$helper = Join-Path $PSScriptRoot 'Recover-GooglePrivateLocks.ps1'
function Assert-Probe { param([bool]$Condition,[string]$Message) if (-not $Condition) { throw $Message }; $script:checks++ }
function Assert-FixtureRoot { param([string]$Path)
  $full = [IO.Path]::GetFullPath($Path); $parent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
  if (-not $full.StartsWith($parent + '\',[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($full) -notmatch '^pf-google-lock-recovery-test-[a-f0-9]{32}$') { throw 'Invalid synthetic fixture boundary.' }
  return $full
}
function New-ProbeLease { param([Threading.Mutex]$Mutex,[int[]]$Stopped = @())
  $owner = [Diagnostics.Process]::GetCurrentProcess()
  try { $started = $owner.StartTime.ToUniversalTime().Ticks } finally { $owner.Dispose() }
  $created = [DateTime]::UtcNow
  [pscustomobject]@{ version = 1; phase = 'startup-maintenance'; ownerPid = $PID; ownerStartTimeUtcTicks = $started;
    ownerThreadId = [Threading.Thread]::CurrentThread.ManagedThreadId; createdAtUtcTicks = $created.Ticks; expiresAtUtcTicks = $created.AddMinutes(2).Ticks;
    writersQuiesced = $true; stoppedWriterPids = @($Stopped); mutex = $Mutex }
}
function Quote-ProbeArgument { param([string]$Value)
  $quoted = [Text.StringBuilder]::new(); [void]$quoted.Append('"'); $slashes = 0
  foreach ($character in $Value.ToCharArray()) {
    if ($character -eq '\') { $slashes++; continue }
    if ($character -eq '"') { [void]$quoted.Append(('\' * ($slashes * 2 + 1))); [void]$quoted.Append('"') }
    else { [void]$quoted.Append(('\' * $slashes)); [void]$quoted.Append($character) }
    $slashes = 0
  }
  [void]$quoted.Append(('\' * ($slashes * 2))); [void]$quoted.Append('"'); return $quoted.ToString()
}
function Start-ProbeProcess { param([string]$Executable,[string[]]$ArgumentValues)
  $info = [Diagnostics.ProcessStartInfo]::new(); $info.FileName = $Executable; $info.UseShellExecute = $false; $info.CreateNoWindow = $true
  $info.RedirectStandardInput = $true; $info.RedirectStandardOutput = $true; $info.RedirectStandardError = $true
  $info.Arguments = (@($ArgumentValues | ForEach-Object { Quote-ProbeArgument $_ }) -join ' ')
  $process = [Diagnostics.Process]::Start($info); $script:children.Add($process); return $process
}
function Read-ProbeLine { param([Diagnostics.Process]$Process)
  $task = $Process.StandardOutput.ReadLineAsync(); if (-not $task.Wait(10000)) { throw 'Synthetic child response deadline exceeded.' }; return $task.Result
}
function Stop-ProbeProcess { param([Diagnostics.Process]$Process)
  if (-not $Process.HasExited) { $Process.Kill(); if (-not $Process.WaitForExit(5000)) { throw 'Synthetic child exit deadline exceeded.' } }
}
function Remove-ProbeTree { param([string]$Path,[string]$Boundary)
  $full = [IO.Path]::GetFullPath($Path)
  if ($full -ne $Boundary -and -not $full.StartsWith($Boundary + '\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Synthetic cleanup escaped its boundary.' }
  foreach ($entry in [IO.Directory]::GetFileSystemEntries($full)) {
    $attributes = [IO.File]::GetAttributes($entry)
    if (($attributes -band [IO.FileAttributes]::Directory) -ne 0) {
      if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { [IO.Directory]::Delete($entry) } else { Remove-ProbeTree $entry $Boundary }
    } else { [IO.File]::Delete($entry) }
  }
  [IO.Directory]::Delete($full)
}
if ($WorkerMode) {
  $boundary = Assert-FixtureRoot $FixtureRoot
  foreach ($candidate in @($ProbeRoot,$ProbePath,$Barrier)) { if (-not ([IO.Path]::GetFullPath($candidate)).StartsWith($boundary + '\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid synthetic worker path.' } }
  if ($WorkerMode -ne 'recover') { throw 'Invalid synthetic worker mode.' }
  $workerMutex = [Threading.Mutex]::new($false,'Local\PFGoogleRecoveryWorker' + [Guid]::NewGuid().ToString('N')); [void]$workerMutex.WaitOne(0)
  try {
    $workerLease = New-ProbeLease $workerMutex
    $workerManifest = ConvertTo-Json -InputObject @([pscustomobject]@{root=$ProbeRoot;lockPath=$ProbePath;kind='project'}) -Compress
    $null = & $helper -ManifestJson $workerManifest -StartupLease $workerLease
    [Console]::Out.WriteLine('ready')
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    while (-not [IO.File]::Exists($Barrier)) { if ([DateTime]::UtcNow -gt $deadline) { throw 'Synthetic worker barrier deadline exceeded.' }; Start-Sleep -Milliseconds 5 }
    $result = & $helper -ManifestJson $workerManifest -StartupLease $workerLease -Apply
    [Console]::Out.WriteLine(($result | ConvertTo-Json -Depth 8 -Compress))
  } finally { $workerMutex.ReleaseMutex(); $workerMutex.Dispose() }
  return
}

$script:checks = 0; $script:children = [Collections.Generic.List[Diagnostics.Process]]::new()
$temporary = Join-Path ([IO.Path]::GetTempPath()) ('pf-google-lock-recovery-test-' + [Guid]::NewGuid().ToString('N'))
$temporary = Assert-FixtureRoot $temporary; [void][IO.Directory]::CreateDirectory($temporary)
$privateRoot = Join-Path $temporary 'private'; [void][IO.Directory]::CreateDirectory($privateRoot)
$outside = Join-Path $temporary 'outside'; [void][IO.Directory]::CreateDirectory($outside)
$fixtureFile = Join-Path $privateRoot ('gproject_' + ('a' * 64) + '.lock')
$mutex = [Threading.Mutex]::new($false,'Local\PFGoogleRecoveryFixture' + [Guid]::NewGuid().ToString('N')); [void]$mutex.WaitOne(0)
$lease = New-ProbeLease $mutex
$manifest = ConvertTo-Json -InputObject @([pscustomobject]@{root=$privateRoot;lockPath=$fixtureFile;kind='project'}) -Compress
$node = (Get-Command node -ErrorAction Stop).Source
$nodeOwner = 'const fs=require("node:fs");const h=fs.openSync(process.argv[1],"wx");process.stdout.write("held\n");setInterval(()=>{},1000);'
function Invoke-Probe { param([switch]$Delete,[string]$Json=$manifest,[object]$Lease=$lease)
  $value = & $helper -ManifestJson $Json -StartupLease $Lease -Apply:$Delete
  $safe = $value | ConvertTo-Json -Depth 8 -Compress
  if ($safe.Contains($temporary) -or $safe.Contains('fixture-marker-private-secret')) { throw 'Recovery exposed fixture paths or marker contents.' }
  return $value
}
try {
  [IO.File]::WriteAllBytes($fixtureFile,[byte[]]::new(0))
  $missingLease = Invoke-Probe -Delete -Lease $null
  Assert-Probe ($missingLease.nativeGmailPaused -and $missingLease.reason -eq 'lease_invalid' -and [IO.File]::Exists($fixtureFile)) 'Recovery must fail closed without startup quiescence.'
  foreach ($change in @(@{writersQuiesced=$false},@{phase='online'},@{ownerPid=1},@{ownerThreadId=-1},@{expiresAtUtcTicks=[DateTime]::UtcNow.AddSeconds(-1).Ticks},@{stoppedWriterPids=@([int]$PID)})) {
    $bad = New-ProbeLease $mutex; foreach ($key in $change.Keys) { $bad.$key = $change[$key] }
    Assert-Probe ((Invoke-Probe -Delete -Lease $bad).nativeGmailPaused -and [IO.File]::Exists($fixtureFile)) 'Invalid startup lease must preserve the marker.'
  }
  if (-not ('PFRecoveryFixtureAbandonedMutexV1' -as [type])) {
    Add-Type -TypeDefinition 'using System.Threading; public static class PFRecoveryFixtureAbandonedMutexV1 { public static Mutex Create() { Mutex value=new Mutex(false); Thread thread=new Thread(delegate() { value.WaitOne(); }); thread.Start(); thread.Join(); return value; } }'
  }
  $abandoned = [PFRecoveryFixtureAbandonedMutexV1]::Create()
  try {
    $abandonedLease = New-ProbeLease $abandoned
    Assert-Probe ((Invoke-Probe -Delete -Lease $abandonedLease).reason -eq 'lease_invalid') 'An abandoned startup mutex must not authorize recovery.'
    $leaked = $false; try { $abandoned.ReleaseMutex(); $leaked = $true } catch [ApplicationException] { }
    Assert-Probe (-not $leaked) 'Rejecting an abandoned mutex must release the acquisition delivered with its exception.'
  } finally { $abandoned.Dispose() }
  $dry = Invoke-Probe
  Assert-Probe ($dry.nativeGmailPaused -and $dry.results[0].status -eq 'recoverable' -and [IO.File]::Exists($fixtureFile)) 'Dry-run must leave the existing marker intact.'
  Assert-Probe ((Invoke-Probe -Delete).ready -and -not [IO.File]::Exists($fixtureFile)) 'Empty abandoned marker should be removed by its validated handle.'
  Assert-Probe ((Invoke-Probe -Delete).results[0].status -eq 'absent' -and -not [IO.File]::Exists($fixtureFile)) 'OPEN_EXISTING must not create a missing marker.'

  $owner = Start-ProbeProcess $node @('-e',$nodeOwner,$fixtureFile)
  Assert-Probe ((Read-ProbeLine $owner) -eq 'held') 'Node fixture owner failed to acquire its lock.'
  $busy = Invoke-Probe -Delete
  Assert-Probe ($busy.nativeGmailPaused -and $busy.results[0].status -eq 'busy' -and $busy.results[0].code -eq 32 -and [IO.File]::Exists($fixtureFile)) 'Live Node handle must be preserved with a sharing violation.'
  Stop-ProbeProcess $owner; $lease.stoppedWriterPids = @([int]$owner.Id)
  Assert-Probe ([IO.File]::Exists($fixtureFile)) 'Hard-crashed owner should leave an empty marker.'
  Assert-Probe ((Invoke-Probe -Delete).ready -and -not [IO.File]::Exists($fixtureFile)) 'An exact killed fixture owner should leave a recoverable marker.'
  $lease.stoppedWriterPids = @()
  $markerCases = @([Text.Encoding]::UTF8.GetBytes('{"pid":' + $PID + '}'),[Text.Encoding]::UTF8.GetBytes('{"pid":1}'))
  foreach ($bytes in $markerCases) { [IO.File]::WriteAllBytes($fixtureFile,$bytes); Assert-Probe ((Invoke-Probe -Delete).ready) 'Strict PID JSON is a format marker, never PID liveness evidence.' }
  $invalid = @('fixture-marker-private-secret','{}','{"pid":0}','{"pid":2147483648}','{"pid":1,"other":2}',"{`"pid`":1}`n",('x' * 65))
  foreach ($marker in $invalid) {
    $bytes = [Text.Encoding]::UTF8.GetBytes($marker); [IO.File]::WriteAllBytes($fixtureFile,$bytes)
    $result = Invoke-Probe -Delete
    Assert-Probe ($result.results[0].status -eq 'invalid_marker' -and [Convert]::ToBase64String([IO.File]::ReadAllBytes($fixtureFile)) -eq [Convert]::ToBase64String($bytes)) 'Unknown marker contents must remain untouched.'
    [IO.File]::Delete($fixtureFile)
  }
  [IO.File]::WriteAllBytes($fixtureFile,[byte[]]@(255)); Assert-Probe ((Invoke-Probe -Delete).results[0].status -eq 'invalid_marker') 'Invalid UTF8 must be preserved.'; [IO.File]::Delete($fixtureFile)
  $kinds = @(@('project',('gproject_' + ('a'*64) + '.lock')),@('vault',('ggc_' + ('b'*64) + '.json.lock')),@('cache',(('c'*64) + '.json.lock')),@('acl',('gpolicy_' + ('d'*64) + '.json.lock')),@('oauth-state','pending.lock'),@('oauth-master','oauth-master.bootstrap.lock'),@('operator-config','oauth-clients.encrypted.json.lock'),@('attempt',('gslot_' + ('e'*64) + '.json.lock')),@('youtube-cache',('youtube_' + ('f'*64) + '.json.lock')))
  $all = @()
  foreach ($row in $kinds) { $path = Join-Path $privateRoot $row[1]; [IO.File]::WriteAllBytes($path,[byte[]]::new(0)); $all += [pscustomobject]@{root=$privateRoot;lockPath=$path;kind=$row[0]} }
  $allResult = Invoke-Probe -Delete -Json (ConvertTo-Json -InputObject $all -Compress)
  Assert-Probe ($allResult.ready -and @($allResult.results).Count -eq 9 -and @($allResult.results | Where-Object {$_.status -ne 'recovered'}).Count -eq 0) 'The eight existing lock families and exact YouTube cache family must use the same bounded recovery primitive.'
  $pendingFile=Join-Path $privateRoot ('youtube_'+('9'*64)+'.json.pending')
  $pendingBytes=[byte[]]::new(131089);for($n=0;$n -lt $pendingBytes.Length;$n++){$pendingBytes[$n]=[byte](($n*31)%256)}
  function Get-ProbeSha256 {param([byte[]]$Bytes)$hash=[Security.Cryptography.SHA256]::Create();try{return [BitConverter]::ToString($hash.ComputeHash($Bytes)).Replace('-','').ToLowerInvariant()}finally{$hash.Dispose()}}
  $pendingHash=Get-ProbeSha256 $pendingBytes
  $pendingEntry=[ordered]@{root=$privateRoot;lockPath=$pendingFile;kind='youtube-pending';sha256=$pendingHash;byteLength=$pendingBytes.Length}
  $pendingJson=ConvertTo-Json -InputObject @([pscustomobject]$pendingEntry) -Compress
  [IO.File]::WriteAllBytes($pendingFile,$pendingBytes)
  Assert-Probe ((Invoke-Probe -Delete -Json $pendingJson -Lease $null).reason -eq 'lease_invalid' -and [IO.File]::Exists($pendingFile)) 'Authenticated pending cleanup must still require startup quiescence.'
  $pendingDry=Invoke-Probe -Json $pendingJson
  Assert-Probe ($pendingDry.results[0].status -eq 'recoverable' -and (Get-ProbeSha256 ([IO.File]::ReadAllBytes($pendingFile))) -ceq $pendingHash) 'Pending dry-run must hash the actual bytes and preserve them.'
  $pendingEntry.sha256='0'*64
  Assert-Probe ((Invoke-Probe -Delete -Json (ConvertTo-Json -InputObject @([pscustomobject]$pendingEntry) -Compress)).results[0].status -eq 'invalid_pending' -and [IO.File]::Exists($pendingFile)) 'A changed pending hash must preserve the same file.'
  $pendingEntry.sha256=$pendingHash;$pendingEntry.byteLength=$pendingBytes.Length-1
  Assert-Probe ((Invoke-Probe -Delete -Json (ConvertTo-Json -InputObject @([pscustomobject]$pendingEntry) -Compress)).results[0].status -eq 'invalid_pending' -and [IO.File]::Exists($pendingFile)) 'A mismatched pending length must preserve the same file.'
  $pendingEntry.byteLength=$pendingBytes.Length
  $changedBytes=[byte[]]$pendingBytes.Clone();$changedBytes[0]=1;[IO.File]::WriteAllBytes($pendingFile,$changedBytes)
  Assert-Probe ((Invoke-Probe -Delete -Json $pendingJson).results[0].status -eq 'invalid_pending' -and (Get-ProbeSha256 ([IO.File]::ReadAllBytes($pendingFile))) -ceq (Get-ProbeSha256 $changedBytes)) 'Bytes changed after planner authentication must fail closed even when size still matches.'
  $resize=[IO.FileStream]::new($pendingFile,[IO.FileMode]::Open,[IO.FileAccess]::Write,[IO.FileShare]::None);try{$resize.SetLength(12582913)}finally{$resize.Dispose()}
  Assert-Probe ((Invoke-Probe -Delete -Json $pendingJson).results[0].status -eq 'invalid_pending' -and (Get-Item -LiteralPath $pendingFile).Length -eq 12582913) 'An oversized pending file must not be read or deleted as a marker.'
  [IO.File]::WriteAllBytes($pendingFile,$pendingBytes)
  $invalidPending=@(
    $pendingJson.Replace(('"sha256":"'+$pendingHash+'",'),''),
    $pendingJson.Replace('"sha256":',('"sha256":"'+$pendingHash+'","sha256":')),
    $pendingJson.Replace(('"sha256":"'+$pendingHash+'"'),'"sha256":""'),
    $pendingJson.Replace(('"sha256":"'+$pendingHash+'"'),('"sha256":"'+('A'*64)+'"')),
    $pendingJson.Replace(('"byteLength":'+$pendingBytes.Length),'"byteLength":0'),
    $pendingJson.Replace(('"byteLength":'+$pendingBytes.Length),'"byteLength":-1'),
    $pendingJson.Replace(('"byteLength":'+$pendingBytes.Length),'"byteLength":1.5'),
    $pendingJson.Replace(('"byteLength":'+$pendingBytes.Length),'"byteLength":1e5'),
    $pendingJson.Replace(('"byteLength":'+$pendingBytes.Length),'"byteLength":12582913'),
    $pendingJson.Replace(('"byteLength":'+$pendingBytes.Length),('"byteLength":"'+$pendingBytes.Length+'"')),
    $pendingJson.Replace('"youtube-pending"','"youtube_pending"'),
    $pendingJson.Replace('youtube_','unindexed_'),
    $pendingJson.Replace('youtube_','YouTube_'),
    $pendingJson.Replace('youtube_','nested\\youtube_'),
    $pendingJson.Replace('"youtube-pending"','"youtube-cache"'))
  [IO.File]::WriteAllBytes($fixtureFile,[byte[]]::new(0))
  foreach($badPending in $invalidPending){
    $mixed='['+$manifest.Substring(1,$manifest.Length-2)+','+$badPending.Substring(1,$badPending.Length-2)+']'
    Assert-Probe ((Invoke-Probe -Delete -Json $mixed).reason -eq 'manifest_invalid' -and [IO.File]::Exists($pendingFile) -and [IO.File]::Exists($fixtureFile)) 'Malformed pending authority must cause no pending or legacy partial deletion.'
  }
  [IO.File]::Delete($fixtureFile)
  $pendingOwner=Start-ProbeProcess $node @('-e','const fs=require("node:fs");const h=fs.openSync(process.argv[1],"r");process.stdout.write("held\n");setInterval(()=>{},1000);',$pendingFile)
  Assert-Probe ((Read-ProbeLine $pendingOwner) -eq 'held') 'Synthetic pending owner failed to start.'
  Assert-Probe ((Invoke-Probe -Delete -Json $pendingJson).results[0].status -eq 'busy' -and [IO.File]::Exists($pendingFile)) 'A live pending handle must block exclusive hash/delete recovery.'
  Stop-ProbeProcess $pendingOwner
  $script:pendingLeaseCalls=0
  $expirePending=[Func[bool]]{$script:pendingLeaseCalls++;return $script:pendingLeaseCalls -lt 5}
  $expiredPending=[PhantomForce.GooglePrivateLockRecoveryV1.Native]::RecoverPending($privateRoot,$pendingFile,$true,$expirePending,$pendingHash,$pendingBytes.Length)
  Assert-Probe ($expiredPending.Status -eq 'lease_invalid' -and $script:pendingLeaseCalls -eq 5 -and [IO.File]::Exists($pendingFile)) 'A lease lost after bounded hashing must prevent same-handle disposition.'
  $script:pendingMutationBlocked=$false;$script:pendingLeaseCalls=0
  $pendingMutation=[Func[bool]]{
    $script:pendingLeaseCalls++
    if($script:pendingLeaseCalls -eq 2){try{[IO.File]::WriteAllBytes($pendingFile,$changedBytes)}catch [IO.IOException]{$script:pendingMutationBlocked=$true}}
    return $true
  }
  $sameHandle=[PhantomForce.GooglePrivateLockRecoveryV1.Native]::RecoverPending($privateRoot,$pendingFile,$true,$pendingMutation,$pendingHash,$pendingBytes.Length)
  Assert-Probe ($sameHandle.Status -eq 'recovered' -and $script:pendingMutationBlocked -and -not [IO.File]::Exists($pendingFile)) 'An exclusive held handle must block byte replacement throughout authenticated hash and deletion.'
  [IO.File]::WriteAllBytes($pendingFile,$pendingBytes)
  Assert-Probe ((Invoke-Probe -Delete -Json $pendingJson).ready -and -not [IO.File]::Exists($pendingFile)) 'An exact authenticated binary pending file must be deleted without PID interpretation.'
  Assert-Probe ((Invoke-Probe -Delete -Json $pendingJson).results[0].status -eq 'pending_absent') 'A pending file absent after planner authentication must require another startup inventory.'
  $pendingTarget=Join-Path $outside ([IO.Path]::GetFileName($pendingFile));[IO.File]::WriteAllBytes($pendingTarget,$pendingBytes)
  [void](New-Item -ItemType HardLink -Path $pendingFile -Target $pendingTarget)
  Assert-Probe ((Invoke-Probe -Delete -Json $pendingJson).results[0].status -eq 'denied_link' -and [IO.File]::Exists($pendingTarget)) 'Authenticated hashes must not authorize deleting a hardlinked pending file.'
  [IO.File]::Delete($pendingFile);[void](New-Item -ItemType Junction -Path $pendingFile -Target $outside)
  Assert-Probe ((Invoke-Probe -Delete -Json $pendingJson).results[0].status -eq 'denied_reparse' -and [IO.File]::Exists($pendingTarget)) 'Authenticated hashes must not authorize following a pending reparse point.'
  [IO.Directory]::Delete($pendingFile)
  [IO.File]::WriteAllBytes($fixtureFile,[byte[]]::new(0))
  $invalidManifests = @('{}','[{"root":"x","root":"y","kind":"project"}]',('x'*131073),
    (ConvertTo-Json -InputObject @([pscustomobject]@{root=$privateRoot;lockPath=$fixtureFile;kind='project';extra='deny'}) -Compress),
    (ConvertTo-Json -InputObject @([pscustomobject]@{root=$privateRoot;lockPath=(Join-Path $outside ([IO.Path]::GetFileName($fixtureFile)));kind='project'}) -Compress),
    (ConvertTo-Json -InputObject @([pscustomobject]@{root=$privateRoot;lockPath=(Join-Path $privateRoot 'arbitrary.lock');kind='project'}) -Compress),
    (ConvertTo-Json -InputObject @([pscustomobject]@{root=$privateRoot;lockPath=(Join-Path $privateRoot ('YouTube_'+('a'*64)+'.json.lock'));kind='youtube-cache'}) -Compress),
    (ConvertTo-Json -InputObject @([pscustomobject]@{root=$privateRoot;lockPath=(Join-Path $privateRoot ('youtube_'+('A'*64)+'.json.lock'));kind='youtube-cache'}) -Compress),
    (ConvertTo-Json -InputObject @([pscustomobject]@{root=$privateRoot;lockPath=(Join-Path $privateRoot ('youtube_'+('a'*63)+'.json.lock'));kind='youtube-cache'}) -Compress),
    (ConvertTo-Json -InputObject @([pscustomobject]@{root=$privateRoot;lockPath=(Join-Path $privateRoot ('youtube_'+('a'*65)+'.json.lock'));kind='youtube-cache'}) -Compress),
    (ConvertTo-Json -InputObject @([pscustomobject]@{root=$privateRoot;lockPath=(Join-Path $privateRoot ('nested\youtube_'+('a'*64)+'.json.lock'));kind='youtube-cache'}) -Compress),
    (ConvertTo-Json -InputObject @([pscustomobject]@{root=$privateRoot;lockPath=(Join-Path $privateRoot ('youtube_'+('a'*64)+'.json.lock'));kind='youtube_cache'}) -Compress),
    (ConvertTo-Json -InputObject @([pscustomobject]@{root=$privateRoot;lockPath=(Join-Path $privateRoot ('youtube_'+('a'*64)+'.json.lock'));kind='YouTube-cache'}) -Compress),
    (ConvertTo-Json -InputObject @([pscustomobject]@{root=$privateRoot;lockPath=(Join-Path $privateRoot ('youtube_'+('a'*64)+'.json.lock'));kind='cache'}) -Compress),
    ('[' + $manifest.Substring(1,$manifest.Length-2) + ',' + $manifest.Substring(1,$manifest.Length-2) + ']'))
  foreach ($badJson in $invalidManifests) { Assert-Probe ((Invoke-Probe -Delete -Json $badJson).reason -eq 'manifest_invalid' -and [IO.File]::Exists($fixtureFile)) 'Invalid manifest must cause no partial recovery.' }
  [IO.File]::Delete($fixtureFile)

  $target = Join-Path $outside ([IO.Path]::GetFileName($fixtureFile)); [IO.File]::WriteAllText($target,'{"pid":12345}')
  [void](New-Item -ItemType HardLink -Path $fixtureFile -Target $target)
  Assert-Probe ((Invoke-Probe -Delete).results[0].status -eq 'denied_link' -and [IO.File]::ReadAllText($target) -eq '{"pid":12345}') 'Hardlinked marker must not be retired.'; [IO.File]::Delete($fixtureFile)
  [void](New-Item -ItemType Junction -Path $fixtureFile -Target $outside)
  Assert-Probe ((Invoke-Probe -Delete).results[0].status -eq 'denied_reparse' -and [IO.File]::Exists($target)) 'Leaf reparse point must be rejected before deletion is armed.'; [IO.Directory]::Delete($fixtureFile)
  [IO.Directory]::Delete($privateRoot); [void](New-Item -ItemType Junction -Path $privateRoot -Target $outside)
  Assert-Probe ((Invoke-Probe -Delete).results[0].status -eq 'denied_reparse' -and [IO.File]::Exists($target)) 'Reparse ancestor must be rejected without touching its target.'; [IO.Directory]::Delete($privateRoot); [void][IO.Directory]::CreateDirectory($privateRoot)

  # Deterministic race barriers use the native method's existing lease callback;
  # no production test hook or concurrent timing assumption is required.
  [IO.File]::WriteAllBytes($fixtureFile,[byte[]]::new(0)); $movedRoot = Join-Path $temporary 'displaced-private'
  $script:raceCalls = 0
  $swapBeforePins = [Func[bool]]{
    $script:raceCalls++
    if ($script:raceCalls -eq 1) { [IO.Directory]::Move($privateRoot,$movedRoot); $null = New-Item -ItemType Junction -Path $privateRoot -Target $outside }
    return $true
  }
  $raced = [PhantomForce.GooglePrivateLockRecoveryV1.Native]::Recover($privateRoot,$fixtureFile,$true,$swapBeforePins)
  Assert-Probe ($raced.Status -eq 'denied_reparse' -and [IO.File]::ReadAllText($target) -eq '{"pid":12345}') 'An ancestor swapped to a junction after manifest validation must not redirect deletion.'
  [IO.Directory]::Delete($privateRoot); [IO.Directory]::Move($movedRoot,$privateRoot)
  $script:raceCalls = 0; $script:directorySwapBlocked = $false; $script:leafSwapBlocked = $false
  $swapAfterValidation = [Func[bool]]{
    $script:raceCalls++
    if ($script:raceCalls -eq 2) {
      try { [IO.Directory]::Move($privateRoot,$movedRoot) } catch { $script:directorySwapBlocked = (($_.Exception.GetBaseException().HResult -band 0xffff) -in @(5,32)) }
      try { [IO.File]::Move($fixtureFile,($fixtureFile + '.replacement')) } catch { $script:leafSwapBlocked = (($_.Exception.GetBaseException().HResult -band 0xffff) -in @(5,32)) }
    }
    return $true
  }
  $pinned = [PhantomForce.GooglePrivateLockRecoveryV1.Native]::Recover($privateRoot,$fixtureFile,$true,$swapAfterValidation)
  Assert-Probe ($pinned.Status -eq 'recovered' -and $script:raceCalls -eq 2 -and $script:directorySwapBlocked -and $script:leafSwapBlocked -and [IO.File]::ReadAllText($target) -eq '{"pid":12345}') 'Held ancestor and leaf handles must block replacement immediately before disposition.'
  [IO.File]::WriteAllBytes($fixtureFile,[byte[]]::new(0)); $script:raceCalls = 0
  $expireBeforeDisposition = [Func[bool]]{ $script:raceCalls++; return ($script:raceCalls -eq 1) }
  $expiredHeld = [PhantomForce.GooglePrivateLockRecoveryV1.Native]::Recover($privateRoot,$fixtureFile,$true,$expireBeforeDisposition)
  Assert-Probe ($expiredHeld.Status -eq 'lease_invalid' -and [IO.File]::Exists($fixtureFile)) 'Loss of the lease after held-file validation must not arm deletion.'
  [IO.File]::Delete($fixtureFile)

  [IO.File]::WriteAllBytes($fixtureFile,[byte[]]::new(0))
  $barrierPath = Join-Path $temporary 'reaper-barrier'
  $hostExecutable = (Get-Process -Id $PID).Path
  $workerArgs = @('-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',$PSCommandPath,'-WorkerMode','recover','-FixtureRoot',$temporary,'-ProbeRoot',$privateRoot,'-ProbePath',$fixtureFile,'-Barrier',$barrierPath)
  $firstReaper = Start-ProbeProcess $hostExecutable $workerArgs; $secondReaper = Start-ProbeProcess $hostExecutable $workerArgs
  Assert-Probe ((Read-ProbeLine $firstReaper) -eq 'ready' -and (Read-ProbeLine $secondReaper) -eq 'ready') 'Concurrent reapers failed to reach the fixture barrier.'
  [IO.File]::WriteAllBytes($barrierPath,[byte[]]::new(0))
  $firstResult = ConvertFrom-Json (Read-ProbeLine $firstReaper); $secondResult = ConvertFrom-Json (Read-ProbeLine $secondReaper)
  $statuses = @($firstResult.results[0].status,$secondResult.results[0].status)
  Assert-Probe (@($statuses | Where-Object {$_ -eq 'recovered'}).Count -eq 1 -and @($statuses | Where-Object {$_ -notin @('recovered','busy','absent')}).Count -eq 0) 'Concurrent recoverers must retire only one file object.'
  Stop-ProbeProcess $firstReaper; Stop-ProbeProcess $secondReaper

  [IO.File]::WriteAllBytes($fixtureFile,[byte[]]::new(0))
  $heldReaper = [IO.FileStream]::new($fixtureFile,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None,4096,[IO.FileOptions]::DeleteOnClose)
  try {
    $newWriterCode = 'const fs=require("node:fs");const p=process.argv[1];let first=true;const end=Date.now()+5000;function go(){try{const h=fs.openSync(p,"wx");process.stdout.write("held\n");setInterval(()=>{},1000);}catch(e){if(first){process.stdout.write("blocked\n");first=false;}if(Date.now()>end)process.exit(2);setTimeout(go,5);}}go();'
    $newWriter = Start-ProbeProcess $node @('-e',$newWriterCode,$fixtureFile)
    Assert-Probe ((Read-ProbeLine $newWriter) -eq 'blocked' -and (Invoke-Probe -Delete).results[0].status -eq 'busy') 'New writer and second recovery must wait for the exclusive recovery handle.'
  } finally { $heldReaper.Dispose() }
  Assert-Probe ((Read-ProbeLine $newWriter) -eq 'held') 'New writer did not acquire the replacement name after handle-bound deletion.'
  Assert-Probe ((Invoke-Probe -Delete).results[0].status -eq 'busy' -and [IO.File]::Exists($fixtureFile)) 'Recovery must preserve the newly acquired Node lock.'
  Stop-ProbeProcess $newWriter; Assert-Probe ((Invoke-Probe -Delete).ready) 'Replacement marker should recover only after its writer exits.'
  Write-Output ('Google private lock recovery: ' + $script:checks + ' checks passed; synthetic Windows/NTFS files and owned child processes only.')
} finally {
  foreach ($child in $script:children) { try { Stop-ProbeProcess $child; $child.Dispose() } catch { } }
  $mutex.ReleaseMutex(); $mutex.Dispose()
  $checked = Assert-FixtureRoot $temporary
  if ([IO.Directory]::Exists($checked)) { Remove-ProbeTree $checked $checked }
}
