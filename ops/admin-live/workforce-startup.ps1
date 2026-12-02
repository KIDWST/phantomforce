# Dedicated workforce recovery launcher helpers. No online repair or inferred quiescence.
function Invoke-PFWorkforceBoundedCapture {
  param([Diagnostics.ProcessStartInfo]$StartInfo,[int]$TimeoutMs=5000,[int]$MaximumCharacters=1048576,[string]$PrivateInput=$null,[object]$StartupBroker=$null)
  $probe=$null
  try {
    if ($TimeoutMs -lt 1 -or $TimeoutMs -gt 15000 -or $MaximumCharacters -lt 1 -or $MaximumCharacters -gt 1048576) { return $null }
    $StartInfo.UseShellExecute=$false; $StartInfo.CreateNoWindow=$true
    $StartInfo.RedirectStandardOutput=$true; $StartInfo.RedirectStandardError=$true
    if($StartupBroker -and [string]::IsNullOrEmpty($PrivateInput)){return $null}
    if(-not [string]::IsNullOrEmpty($PrivateInput)){
      if([Text.Encoding]::UTF8.GetByteCount($PrivateInput) -gt 262144){return $null}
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

function Get-PFWorkforceStartupEnvironment {
  param([bool]$MaintenanceReady)
  [pscustomobject]@{ready=$(if($MaintenanceReady){'true'}else{'false'});
    generation=$(if($MaintenanceReady){[Guid]::NewGuid().ToString('D')}else{'workforce-paused'})}
}

function Initialize-PFWorkforceStartupNative {
  param([string]$Root)
  try {
    $helper=Join-Path $Root 'ops\admin-live\Recover-WorkforcePrivateFiles.ps1'
    if(-not (Test-PFStartupPlainFile $helper 65536)){return $false}
    if(-not ('PhantomForce.WorkforcePrivateRecoveryV1.StartupBroker' -as [type])){
      $receipt=& $helper -InspectParentPid $PID
      $value=ConvertFrom-Json -InputObject $receipt -ErrorAction Stop
      if($value.version -ne 1 -or $value.pid -ne $PID -or $value.startTimeUtcTicks -isnot [string]){return $false}
    }
    return ($null -ne ('PhantomForce.WorkforcePrivateRecoveryV1.StartupBroker' -as [type]))
  }catch{return $false}
}

function Test-PFWorkforceStartupLease {
  param([object]$Lease)
  try {
    if(-not $Lease -or $Lease.version -cne 1 -or $Lease.phase -cne 'workforce-startup-maintenance' -or $Lease.ownerPid -cne $PID -or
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

function Invoke-PFWorkforceStartupChild {
  param([string]$Root,[string]$Node,[string]$ServerEnvironmentFile,[string]$Operation='read',[string]$PlanRaw='',
    [object]$StartupLease=$null,[int]$TimeoutMs=12000)
  $broker=$null;$random=$null
  try {
    $capturedLease=if($StartupLease){[pscustomobject]@{version=$StartupLease.version;phase=$StartupLease.phase;ownerPid=$StartupLease.ownerPid;
      ownerStartTimeUtcTicks=$StartupLease.ownerStartTimeUtcTicks;ownerThreadId=$StartupLease.ownerThreadId;createdAtUtcTicks=$StartupLease.createdAtUtcTicks;
      expiresAtUtcTicks=$StartupLease.expiresAtUtcTicks;writersQuiesced=$StartupLease.writersQuiesced;stoppedWriterPids=@($StartupLease.stoppedWriterPids);mutex=$StartupLease.mutex}}else{$null}
    if($Operation -cnotmatch '\A(?:read|recover)\z' -or $TimeoutMs -lt 1 -or $TimeoutMs -gt 12000){return $null}
    $script=Join-Path $Root 'server\scripts\workforce-startup.ts';$loader=Join-Path $Root 'node_modules\tsx\dist\loader.mjs'
    if(-not (Test-PFStartupPlainFile $script 65536) -or -not (Test-PFStartupPlainFile $loader 1048576)){return $null}
    $arguments=@('--import',([Uri]$loader).AbsoluteUri,$script,'--env-file',$ServerEnvironmentFile,'--quiescent')
    $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$Node;$info.WorkingDirectory=Join-Path $Root 'server'
    $privateInput=$null
    if($Operation -cne 'read'){
      if(-not (Test-PFWorkforceStartupLease $capturedLease) -or -not (Initialize-PFWorkforceStartupNative $Root) -or
        [string]::IsNullOrEmpty($PlanRaw) -or [Text.Encoding]::UTF8.GetByteCount($PlanRaw) -gt 196608){return $null}
      $arguments+='--recover'
      $sha=[Security.Cryptography.SHA256]::Create()
      try{$digest=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($PlanRaw)))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
      $random=[Security.Cryptography.RandomNumberGenerator]::Create();$nonceBytes=[byte[]]::new(32);$keyBytes=[byte[]]::new(32);$pipeBytes=[byte[]]::new(32)
      $random.GetBytes($nonceBytes);$random.GetBytes($keyBytes);$random.GetBytes($pipeBytes)
      $nonce=[Convert]::ToBase64String($nonceBytes).TrimEnd('=').Replace('+','-').Replace('/','_')
      $handshakeKey=[Convert]::ToBase64String($keyBytes).TrimEnd('=').Replace('+','-').Replace('/','_')
      $pipeName='pf-workforce-startup-'+[Convert]::ToBase64String($pipeBytes).TrimEnd('=').Replace('+','-').Replace('/','_')
      [Array]::Clear($nonceBytes,0,32);[Array]::Clear($keyBytes,0,32);[Array]::Clear($pipeBytes,0,32)
      $issued=[PhantomForce.WorkforcePrivateRecoveryV1.StartupBroker]::UtcMilliseconds();$expires=$issued+30000
      $ticks=[PhantomForce.WorkforcePrivateRecoveryV1.Native]::ProcessStartTicks($PID).ToString([Globalization.CultureInfo]::InvariantCulture)
      $identity=[Security.Principal.WindowsIdentity]::GetCurrent();try{$sid=$identity.User.Value}finally{$identity.Dispose()}
      $broker=[PhantomForce.WorkforcePrivateRecoveryV1.StartupBroker]::new($Operation,$Root,$PID,$ticks,$nonce,$digest,$issued,$expires,$pipeName,$handshakeKey,$sid)
      $envelope=[ordered]@{version=1;purpose='workforce-startup';operation=$Operation;repoRoot=$Root;parentPid=$PID;parentStartTimeUtcTicks=$ticks;startupNonce=$nonce;issuedAt=$issued;expiresAt=$expires;planDigest=$digest;pipeName=$pipeName;handshakeKey=$handshakeKey}
      $privateInput=ConvertTo-Json -InputObject ([ordered]@{authority=$envelope;plan=(ConvertFrom-Json -InputObject $PlanRaw -ErrorAction Stop)}) -Depth 20 -Compress
    }
    $info.Arguments=(@($arguments|ForEach-Object{ConvertTo-PFStartupArgument $_}) -join ' ')
    $raw=Invoke-PFWorkforceBoundedCapture $info $TimeoutMs 196608 $privateInput $broker
    if($null -eq $raw -or [Text.Encoding]::UTF8.GetByteCount($raw) -gt 196608 -or ($broker -and (-not $broker.Authenticated -or -not (Test-PFWorkforceStartupLease $capturedLease)))){return $null}
    return $raw.TrimEnd([char[]]@([char]13,[char]10))
  }catch{return $null}
  finally{if($broker){$broker.Dispose()};if($random){$random.Dispose()}}
}

function Read-PFWorkforceStartupPlan {
  param([string]$Root,[string]$Node,[string]$ServerEnvironmentFile,[int]$TimeoutMs=12000)
  try{
    $raw=Invoke-PFWorkforceStartupChild $Root $Node $ServerEnvironmentFile 'read' '' $null $TimeoutMs
    if([string]::IsNullOrEmpty($raw)){return $null};$value=ConvertFrom-Json -InputObject $raw -ErrorAction Stop
    if((@($value.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'attention,candidates,complete,fingerprint,parentLocks,reason,roots,version' -or
      $value.version -cne 1 -or $value.complete -isnot [bool] -or -not(Test-PFStartupInteger $value.attention 0 10000) -or
      $value.candidates -isnot [array] -or $value.candidates.Count -gt 128 -or $value.parentLocks -isnot [array] -or $value.parentLocks.Count -gt 256 -or
      $value.fingerprint -isnot [string] -or $value.fingerprint -cnotmatch '\A[a-f0-9]{64}\z' -or $value.reason -cnotin @('WORKFORCE_STARTUP_READY','WORKFORCE_RECOVERY_REQUIRED','WORKFORCE_RECOVERY_REVIEW') -or
      (@($value.roots.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'definition,graph,intake'){return $null}
    foreach($path in @($value.roots.definition,$value.roots.graph,$value.roots.intake)){
      if($path -isnot [string] -or $path.Length -gt 4096 -or $path.Contains([char]0) -or $path -notmatch '\A[A-Za-z]:\\' -or [IO.Path]::GetFullPath($path) -ine $path){return $null}
    }
    foreach($entry in $value.parentLocks){
      if((@($entry.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'kind,lockPath,receipt,root' -or $entry.kind -cnotin @('workforce-definition','workforce-intake') -or
        $entry.receipt.byteLength -cne 0 -or $entry.receipt.sha256 -cne 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855') {return $null}
    }
    if($value.complete -and ($value.attention -ne 0 -or $value.candidates.Count -ne 0 -or $value.parentLocks.Count -ne 0 -or $value.reason -cne 'WORKFORCE_STARTUP_READY')){return $null}
    return [pscustomobject]@{plan=$value;raw=$raw}
  }catch{return $null}
}
function Invoke-PFWorkforceMaintenance {
  param([string]$Root,[string]$Node,[string]$ServerEnvironmentFile,[Threading.Mutex]$Mutex,[int[]]$StoppedWriterPids=@())
  try{
    $process=[Diagnostics.Process]::GetCurrentProcess();try{$started=$process.StartTime.ToUniversalTime().Ticks}finally{$process.Dispose()}
    $created=[DateTime]::UtcNow
    $lease=[pscustomobject]@{version=1;phase='workforce-startup-maintenance';ownerPid=[int]$PID;ownerStartTimeUtcTicks=$started;ownerThreadId=[Threading.Thread]::CurrentThread.ManagedThreadId;
      createdAtUtcTicks=$created.Ticks;expiresAtUtcTicks=$created.AddMinutes(2).Ticks;writersQuiesced=$true;stoppedWriterPids=@($StoppedWriterPids);mutex=$Mutex}
    $budget=[Diagnostics.Stopwatch]::StartNew()
    for($pass=0;$pass -lt 8;$pass++){
      $remaining=60000-[int]$budget.ElapsedMilliseconds;if($remaining -le 0 -or -not(Test-PFWorkforceStartupLease $lease)){return $false}
      $snapshot=Read-PFWorkforceStartupPlan $Root $Node $ServerEnvironmentFile ([Math]::Min(12000,$remaining));if(-not $snapshot){return $false};$plan=$snapshot.plan
      if($plan.complete){return (Test-PFWorkforceStartupLease $lease)}
      if($plan.attention -ne 0 -or $plan.reason -cne 'WORKFORCE_RECOVERY_REQUIRED' -or $plan.candidates.Count -lt 1){return $false}
      if($plan.parentLocks.Count -gt 0){
        $manifest=ConvertTo-Json -InputObject @($plan.parentLocks|Select-Object root,lockPath,kind) -Depth 6 -Compress
        $outcome=&(Join-Path $Root 'ops\admin-live\Recover-WorkforcePrivateFiles.ps1') -ManifestJson $manifest -StartupLease $lease -DefinitionRoot $plan.roots.definition -IntakeRoot $plan.roots.intake -Apply
        if($outcome.ready -ne $true){return $false}
      }
      $remaining=60000-[int]$budget.ElapsedMilliseconds;if($remaining -le 0){return $false}
      $result=Invoke-PFWorkforceStartupChild $Root $Node $ServerEnvironmentFile 'recover' $snapshot.raw $lease ([Math]::Min(12000,$remaining))
      if([string]::IsNullOrEmpty($result)){return $false}
      # Independently re-inventory after recovery; a mutation reply is not readiness.
    }
    return $false
  }catch{return $false}
}
