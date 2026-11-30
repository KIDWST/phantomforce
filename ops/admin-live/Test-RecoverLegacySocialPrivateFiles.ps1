$ErrorActionPreference='Stop'
if($env:OS -ne 'Windows_NT'){throw 'This fixture requires Windows.'}
$helper=Join-Path $PSScriptRoot 'Recover-LegacySocialPrivateFiles.ps1'
$parent=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$temporary=Join-Path $parent ('pf-social-recovery-fixture-'+[Guid]::NewGuid().ToString('N'))
if(-not ([IO.Path]::GetFullPath($temporary)).StartsWith($parent+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Unsafe fixture root.'}
$private=Join-Path $temporary 'private';$source=Join-Path $temporary 'old-private'
[void][IO.Directory]::CreateDirectory($private);[void][IO.Directory]::CreateDirectory($source)
$mutex=[Threading.Mutex]::new($false,'Local\PFLegacySocialRecoveryFixture'+[Guid]::NewGuid().ToString('N'));[void]$mutex.WaitOne(0)
$process=[Diagnostics.Process]::GetCurrentProcess();try{$started=$process.StartTime.ToUniversalTime().Ticks}finally{$process.Dispose()}
$created=[DateTime]::UtcNow
$lease=[pscustomobject]@{version=1;phase='startup-maintenance';ownerPid=$PID;ownerStartTimeUtcTicks=$started;ownerThreadId=[Threading.Thread]::CurrentThread.ManagedThreadId;createdAtUtcTicks=$created.Ticks;expiresAtUtcTicks=$created.AddMinutes(2).Ticks;writersQuiesced=$true;stoppedWriterPids=@();mutex=$mutex}
$script:checks=0;$child=$null
function Assert-SocialRecovery{param([bool]$Value,[string]$Message)if(-not $Value){throw $Message};$script:checks++}
function Get-SocialHash{param([byte[]]$Bytes)$sha=[Security.Cryptography.SHA256]::Create();try{return ([BitConverter]::ToString($sha.ComputeHash($Bytes))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}}
function Invoke-SocialRecovery{param([object[]]$Entries,[switch]$Apply,[object]$Lease=$lease,[string]$Raw='',[string]$Root=$private,[string]$SourceRoot=$source)
  $json=if($Raw){$Raw}else{ConvertTo-Json -InputObject @($Entries) -Depth 6 -Compress}
  $result=& $helper -ManifestJson $json -StartupLease $Lease -PrivateRoot $Root -LegacySourceRoot $SourceRoot -Apply:$Apply
  $safe=$result|ConvertTo-Json -Depth 7 -Compress
  if($safe.Contains($temporary)-or $safe.Contains('synthetic-private-social')){throw 'Private fixture content escaped output.'}
  return $result
}
try{
  $gate=Join-Path $private 'social_df894ac4af9b769d09b328c500d127536d95bb304907cf1356d86ad5c482d5a1.lock'
  $entry=[pscustomobject]@{root=$private;lockPath=$gate;kind='legacy-social-gate'}
  [IO.File]::WriteAllBytes($gate,[byte[]]::new(0))
  Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply -Lease $null).reason -eq 'lease_invalid' -and [IO.File]::Exists($gate)) 'Apply alone is never startup authority.'
  Assert-SocialRecovery ((Invoke-SocialRecovery @($entry)).results[0].status -eq 'recoverable' -and [IO.File]::Exists($gate)) 'Default mode preserves exact empty gate.'
  $held=[IO.File]::Open($gate,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::ReadWrite)
  try{Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).results[0].status -eq 'busy' -and [IO.File]::Exists($gate)) 'An actual open writer handle prevents recovery.'}finally{$held.Dispose()}
  Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).ready -and -not [IO.File]::Exists($gate)) 'Abandoned exact gate is disposition-deleted after quiescence.'
  [IO.File]::WriteAllBytes($gate,[byte[]]::new(0))
  $holder=Join-Path $temporary 'hold-synthetic-lock.ps1';$ready=Join-Path $temporary 'holder-ready'
  [IO.File]::WriteAllText($holder,'param([string]$Path,[string]$Ready) $held=[IO.File]::Open($Path,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::ReadWrite);try{[IO.File]::WriteAllText($Ready,"ready");Start-Sleep -Seconds 60}finally{$held.Dispose()}',[Text.UTF8Encoding]::new($false))
  $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe';$info.UseShellExecute=$false;$info.CreateNoWindow=$true
  $info.Arguments='-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "'+$holder+'" -Path "'+$gate+'" -Ready "'+$ready+'"'
  $child=[Diagnostics.Process]::Start($info);$deadline=[Diagnostics.Stopwatch]::StartNew()
  while(-not [IO.File]::Exists($ready) -and -not $child.HasExited -and $deadline.ElapsedMilliseconds -lt 5000){Start-Sleep -Milliseconds 20}
  Assert-SocialRecovery ([IO.File]::Exists($ready) -and -not $child.HasExited) 'Synthetic child actually owns the lock handle.'
  Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).results[0].status -eq 'busy' -and [IO.File]::Exists($gate)) 'An actual separate live child cannot have its lock stolen.'
  $ownedPid=[int]$child.Id;$child.Kill();[void]$child.WaitForExit(2000);$child.Dispose();$child=$null;$lease.stoppedWriterPids=@($ownedPid)
  Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).ready -and -not [IO.File]::Exists($gate)) 'A crashed child leaves an exact recoverable empty file after verified exit.'
  $lease.stoppedWriterPids=@()
  [IO.File]::WriteAllText($gate,'{"pid":1234}',[Text.UTF8Encoding]::new($false))
  Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).results[0].status -eq 'invalid_marker' -and [IO.File]::ReadAllText($gate) -ceq '{"pid":1234}') 'Gate is empty-only, not a PID staleness protocol.'
  [IO.File]::Delete($gate)
  foreach($row in @(@('legacy-social-master','social-master.bootstrap.lock','legacy-social-key-bootstrap'),@('legacy-social-migration','social-migration.lock','legacy-social-migration'))){
    $path=Join-Path $private $row[1];$entry=[pscustomobject]@{root=$private;lockPath=$path;kind=$row[0]}
    [IO.File]::WriteAllBytes($path,[byte[]]::new(0));Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).ready -and -not [IO.File]::Exists($path)) 'Crash-before-marker recovery is bounded to known lock.'
    $marker='{"version":1,"purpose":"'+$row[2]+'","pid":1234,"nonce":"12345678-1234-4123-8123-123456789abc"}'
    [IO.File]::WriteAllText($path,$marker,[Text.UTF8Encoding]::new($false));Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).ready) 'Exact purpose and UUID marker accepted.'
    foreach($bad in @('{"pid":1234}',$marker.Replace($row[2],'foreign-purpose'),$marker.Replace('"version":1','"version":2'),$marker.Replace('12345678-1234-4123-8123-123456789abc','invalid'))){
      [IO.File]::WriteAllText($path,$bad,[Text.UTF8Encoding]::new($false));Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).results[0].status -eq 'invalid_marker' -and [IO.File]::ReadAllText($path) -ceq $bad) 'Foreign malformed marker preserved.'
    };[IO.File]::Delete($path)
  }
  foreach($row in @(@('legacy-social-pending',$private,'social-connections.v2.json.pending'),@('legacy-social-source',$source,'social-connections.json'))){
    $path=Join-Path $row[1] $row[2];$bytes=[Text.Encoding]::UTF8.GetBytes('synthetic-private-social-'+$row[0]);$entry=[pscustomobject]@{root=$row[1];lockPath=$path;kind=$row[0];sha256=(Get-SocialHash $bytes);byteLength=$bytes.Length}
    [IO.File]::WriteAllBytes($path,$bytes);Assert-SocialRecovery ((Invoke-SocialRecovery @($entry)).results[0].status -eq 'recoverable' -and [IO.File]::Exists($path)) 'Exact imported/pending receipt is dry run by default.'
    $hash=$entry.sha256;$entry.sha256='0'*64;Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).results[0].status -eq 'invalid_pending' -and [IO.File]::Exists($path)) 'Wrong authenticated hash preserves payload.'
    $entry.sha256=$hash;$entry.byteLength++;Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).results[0].status -eq 'invalid_pending' -and [IO.File]::Exists($path)) 'Changed size preserves payload.'
    $entry.byteLength=$bytes.Length;Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply -Root $source -SourceRoot $private).reason -eq 'manifest_invalid' -and [IO.File]::Exists($path)) 'Wrong declared source/store scope cannot delete.'
    Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).ready -and -not [IO.File]::Exists($path)) 'Only held exact authenticated payload is removed.'
    Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).results[0].status -eq 'pending_absent') 'Missing payload requires a fresh plan.'
    [IO.File]::WriteAllBytes($path,$bytes);$entry.byteLength=8388609;Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).reason -eq 'manifest_invalid' -and [IO.File]::Exists($path)) '8 MiB cap rejects oversized receipt before mutation.'
    [IO.File]::Delete($path)
  }
  $pending=Join-Path $private 'social-connections.v2.json.pending';$bytes=[Text.Encoding]::UTF8.GetBytes('synthetic-private-social-same-length')
  $entry=[pscustomobject]@{root=$private;lockPath=$pending;kind='legacy-social-pending';sha256=(Get-SocialHash $bytes);byteLength=$bytes.Length}
  $changed=[byte[]]$bytes.Clone();$changed[0]=$changed[0] -bxor 1;[IO.File]::WriteAllBytes($pending,$changed)
  Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).results[0].status -eq 'invalid_pending' -and [Convert]::ToBase64String([IO.File]::ReadAllBytes($pending)) -ceq [Convert]::ToBase64String($changed)) 'Same-size changed content is preserved against an earlier receipt.'
  [IO.File]::Delete($pending);[IO.File]::WriteAllBytes($pending,$bytes);$alias=Join-Path $temporary 'hardlink-alias';$null=New-Item -ItemType HardLink -Path $alias -Target $pending
  Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).results[0].status -eq 'denied_link' -and [IO.File]::Exists($pending) -and [IO.File]::Exists($alias)) 'Hard-linked payloads cannot be retired.'
  [IO.File]::Delete($alias)
  $junction=Join-Path $temporary 'junction';$null=New-Item -ItemType Junction -Path $junction -Target $private;$entry.root=$junction;$entry.lockPath=Join-Path $junction 'social-connections.v2.json.pending'
  Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply -Root $junction).results[0].status -eq 'denied_reparse' -and [IO.File]::Exists($pending)) 'A reparse ancestor cannot replace the authenticated physical root.'
  $entry.root=$private;$entry.lockPath=$pending;[IO.File]::Delete($pending)
  $maximum=[byte[]]::new(8388608);$maximum[0]=42;$maximum[$maximum.Length-1]=119;[IO.File]::WriteAllBytes($pending,$maximum);$entry.sha256=Get-SocialHash $maximum;$entry.byteLength=$maximum.Length
  Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).ready -and -not [IO.File]::Exists($pending)) 'Actual 8 MiB payload boundary is verified on the same held handle.'
  $unknown=Join-Path $source 'social-connections.json.1234.tmp';[IO.File]::WriteAllText($unknown,'preserve-unknown-temp')
  $entry=[pscustomobject]@{root=$source;lockPath=$unknown;kind='legacy-social-source';sha256=(Get-SocialHash ([Text.Encoding]::UTF8.GetBytes('preserve-unknown-temp')));byteLength=21}
  Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).reason -eq 'manifest_invalid' -and [IO.File]::ReadAllText($unknown) -ceq 'preserve-unknown-temp') 'Unknown temporary file is never a source alias.'
  $entry=[pscustomobject]@{root=$private;lockPath=$gate;kind='legacy-social-gate'}
  [IO.File]::WriteAllBytes($gate,[byte[]]::new(0))
  foreach($name in @('social_'+('a'*64)+'.lock','SOCIAL_df894ac4af9b769d09b328c500d127536d95bb304907cf1356d86ad5c482d5a1.lock','social-connections.v2.json','nested\social-master.bootstrap.lock')){$entry.lockPath=Join-Path $private $name;Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).reason -eq 'manifest_invalid' -and [IO.File]::Exists($gate)) 'Only exact fixed family names are valid.'}
  $entry.lockPath=$gate;$entry.kind='legacy-social-master';Assert-SocialRecovery ((Invoke-SocialRecovery @($entry) -Apply).reason -eq 'manifest_invalid') 'Kind cannot relabel a gate as bootstrap authority.'
  $duplicate='[{"root":"x","root":"x","lockPath":"y","kind":"legacy-social-gate"}]';Assert-SocialRecovery ((Invoke-SocialRecovery @() -Apply -Raw $duplicate).reason -eq 'manifest_invalid') 'Duplicate JSON keys fail before any partial recovery.'
  $inspection=& $helper -InspectParentPid $PID;$value=$inspection|ConvertFrom-Json
  Assert-SocialRecovery ($value.version -eq 1 -and $value.pid -eq $PID -and [long]$value.startTimeUtcTicks -eq $started) 'Readonly parent identity uses actual pinned OS creation time.'
  Assert-SocialRecovery ((& $helper -InspectParentPid $PID -Apply) -ceq '{"version":1,"available":false}') 'Readonly probe cannot become recovery.'
  Write-Output ('Legacy social private recovery: '+$script:checks+' synthetic Windows/NTFS checks passed.')
}finally{
  if($child){try{if(-not $child.HasExited){$child.Kill();[void]$child.WaitForExit(2000)}}finally{$child.Dispose()}}
  $mutex.ReleaseMutex();$mutex.Dispose()
  if(-not ([IO.Path]::GetFullPath($temporary)).StartsWith($parent+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Unsafe fixture cleanup.'}
  Remove-Item -LiteralPath $temporary -Recurse -Force
}
