$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This synthetic fixture requires Windows.' }
$helper = Join-Path $PSScriptRoot 'Recover-GooglePrivateLocks.ps1'
$temporary = Join-Path ([IO.Path]::GetTempPath()) ('pf-meta-recovery-fixture-' + [Guid]::NewGuid().ToString('N'))
$safeParent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
if (-not $temporary.StartsWith($safeParent + '\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe fixture root.' }
[void][IO.Directory]::CreateDirectory($temporary)
$root = Join-Path $temporary 'private'; [void][IO.Directory]::CreateDirectory($root)
$mutex = [Threading.Mutex]::new($false,'Local\PFMetaRecoveryFixture' + [Guid]::NewGuid().ToString('N')); [void]$mutex.WaitOne(0)
$owner = [Diagnostics.Process]::GetCurrentProcess(); try { $started = $owner.StartTime.ToUniversalTime().Ticks } finally { $owner.Dispose() }
$created = [DateTime]::UtcNow
$lease = [pscustomobject]@{version=1;phase='startup-maintenance';ownerPid=$PID;ownerStartTimeUtcTicks=$started;ownerThreadId=[Threading.Thread]::CurrentThread.ManagedThreadId;
  createdAtUtcTicks=$created.Ticks;expiresAtUtcTicks=$created.AddMinutes(2).Ticks;writersQuiesced=$true;stoppedWriterPids=@();mutex=$mutex}
$script:checks=0; $child=$null
function Assert-MetaRecovery { param([bool]$Value,[string]$Message) if(-not $Value){throw $Message};$script:checks++ }
function Invoke-MetaRecovery { param([object]$Entry,[switch]$Apply,[object]$Lease=$lease)
  $json=ConvertTo-Json -InputObject @($Entry) -Depth 5 -Compress
  $result=& $helper -ManifestJson $json -StartupLease $Lease -Apply:$Apply
  $safe=$result|ConvertTo-Json -Depth 8 -Compress
  if($safe.Contains($temporary)-or $safe.Contains('fixture-meta-private')){throw 'Private fixture data escaped recovery output.'}
  return $result
}
function Get-MetaHash { param([byte[]]$Bytes) $hash=[Security.Cryptography.SHA256]::Create();try{return ([BitConverter]::ToString($hash.ComputeHash($Bytes))).Replace('-','').ToLowerInvariant()}finally{$hash.Dispose()} }
try {
  foreach($row in @(@('meta-master','meta-master.bootstrap.lock','native-meta-key-bootstrap'),@('meta-configuration','meta-configuration.lock','native-meta-configuration'))) {
    $path=Join-Path $root $row[1];$entry=[pscustomobject]@{root=$root;lockPath=$path;kind=$row[0]}
    [IO.File]::WriteAllBytes($path,[byte[]]::new(0))
    Assert-MetaRecovery ((Invoke-MetaRecovery $entry).results[0].status -eq 'recoverable' -and [IO.File]::Exists($path)) 'Empty crash-before-marker files remain recoverable only under startup lease.'
    Assert-MetaRecovery ((Invoke-MetaRecovery $entry -Apply).ready -and -not [IO.File]::Exists($path)) 'Exact empty Meta base lock can be retired after quiescence.'
    $marker='{"version":1,"purpose":"'+$row[2]+'","pid":1234,"nonce":"12345678-1234-4123-8123-123456789abc"}'
    [IO.File]::WriteAllText($path,$marker,[Text.UTF8Encoding]::new($false))
    Assert-MetaRecovery ((Invoke-MetaRecovery $entry -Apply -Lease $null).reason -eq 'lease_invalid' -and [IO.File]::ReadAllText($path) -ceq $marker) 'A purpose marker never establishes its own startup authority.'
    Assert-MetaRecovery ((Invoke-MetaRecovery $entry -Apply).ready -and -not [IO.File]::Exists($path)) 'Versioned exact-purpose UUID markers are accepted.'
    foreach($bad in @('{"pid":1234}',$marker.Replace($row[2],'wrong-purpose'),$marker.Replace('12345678-1234-4123-8123-123456789abc','not-a-uuid'),$marker.Replace('"version":1','"version":2'))) {
      [IO.File]::WriteAllText($path,$bad,[Text.UTF8Encoding]::new($false))
      Assert-MetaRecovery ((Invoke-MetaRecovery $entry -Apply).results[0].status -eq 'invalid_marker' -and [IO.File]::ReadAllText($path) -ceq $bad) 'Wrong or ambiguous nonempty Meta markers are preserved.'
    }
    [IO.File]::Delete($path)
  }
  $appPath=Join-Path $root ('meta_app_'+('a'*64)+'.lock');$appEntry=[pscustomobject]@{root=$root;lockPath=$appPath;kind='meta-app'}
  [IO.File]::WriteAllBytes($appPath,[byte[]]::new(0));$handle=[IO.File]::Open($appPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::ReadWrite)
  try { Assert-MetaRecovery ((Invoke-MetaRecovery $appEntry -Apply).results[0].status -eq 'busy' -and [IO.File]::Exists($appPath)) 'An actual live OS owner prevents Meta lock retirement.' } finally {$handle.Dispose()}
  Assert-MetaRecovery ((Invoke-MetaRecovery $appEntry -Apply).ready -and -not [IO.File]::Exists($appPath)) 'Same abandoned Meta lock is recoverable once its owner closes.'
  $pending=Join-Path $root ('meta_app_'+('a'*64)+'.json.pending');$bytes=[byte[]]::new(131073);$bytes[0]=19;$bytes[100000]=177
  $entry=[pscustomobject]@{root=$root;lockPath=$pending;kind='meta-pending';sha256=(Get-MetaHash $bytes);byteLength=$bytes.Length}
  [IO.File]::WriteAllBytes($pending,$bytes)
  Assert-MetaRecovery ((Invoke-MetaRecovery $entry).results[0].status -eq 'recoverable' -and [IO.File]::Exists($pending)) 'Authenticated binary Meta pending data is dry-run only by default.'
  $expected=$entry.sha256;$entry.sha256='0'*64
  Assert-MetaRecovery ((Invoke-MetaRecovery $entry -Apply).results[0].status -eq 'invalid_pending' -and [IO.File]::Exists($pending)) 'A mismatched Meta pending hash never authorizes deletion.'
  $entry.sha256=$expected;$entry.byteLength++
  Assert-MetaRecovery ((Invoke-MetaRecovery $entry -Apply).results[0].status -eq 'invalid_pending' -and [IO.File]::Exists($pending)) 'Exact pending size is checked on the opened handle.'
  $entry.byteLength=$bytes.Length
  Assert-MetaRecovery ((Invoke-MetaRecovery $entry -Apply).ready -and -not [IO.File]::Exists($pending)) 'Exact authenticated Meta pending bytes are retired without parsing provider data.'
  Assert-MetaRecovery ((Invoke-MetaRecovery $entry -Apply).results[0].status -eq 'pending_absent') 'Missing authenticated pending requires a fresh inventory rather than silent success.'
  $max=[byte[]]::new(33554432);$max[0]=83;$max[$max.Length-1]=99;[IO.File]::WriteAllBytes($pending,$max);$entry.sha256=Get-MetaHash $max;$entry.byteLength=$max.Length
  Assert-MetaRecovery ((Invoke-MetaRecovery $entry -Apply).ready -and -not [IO.File]::Exists($pending)) 'The exact independent 32 MiB Meta pending boundary is supported.'
  [IO.File]::WriteAllBytes($pending,$bytes);$entry.sha256=Get-MetaHash $bytes;$entry.byteLength=33554433
  Assert-MetaRecovery ((Invoke-MetaRecovery $entry -Apply).reason -eq 'manifest_invalid' -and [IO.File]::Exists($pending)) 'Above-limit Meta authority is rejected before any partial deletion.'
  $entry.byteLength=$bytes.Length
  foreach($badName in @(('meta_app_'+('A'*64)+'.json.pending'),('meta_app_'+('a'*63)+'.json.pending'),('meta_app_'+('a'*64)+'.pending'),('nested\meta_app_'+('a'*64)+'.json.pending'))) {
    $entry.lockPath=Join-Path $root $badName
    Assert-MetaRecovery ((Invoke-MetaRecovery $entry -Apply).reason -eq 'manifest_invalid' -and [IO.File]::Exists($pending)) 'Only an exact immediate lower-case hashed Meta pending family is valid.'
  }
  $entry.lockPath=$pending;$entry.kind='Meta-pending'
  Assert-MetaRecovery ((Invoke-MetaRecovery $entry -Apply).reason -eq 'manifest_invalid' -and [IO.File]::Exists($pending)) 'No Meta recovery kind aliases are accepted.'
  Write-Output ('Meta private recovery: '+$script:checks+' synthetic Windows/NTFS checks passed.')
} finally {
  if($child){try{if(-not $child.HasExited){$child.Kill();[void]$child.WaitForExit(2000)}}finally{$child.Dispose()}}
  $mutex.ReleaseMutex();$mutex.Dispose()
  if(-not ([IO.Path]::GetFullPath($temporary)).StartsWith($safeParent+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Unsafe fixture cleanup.'}
  Remove-Item -LiteralPath $temporary -Recurse -Force
}
