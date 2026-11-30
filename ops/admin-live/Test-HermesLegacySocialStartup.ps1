$ErrorActionPreference='Stop'
$sourceRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$tokens=$null;$errors=$null;$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Start-Hermes.ps1'),[ref]$tokens,[ref]$errors)
if($errors){throw 'Launcher syntax invalid.'}
foreach($definition in $ast.FindAll({param($entry)$entry -is [Management.Automation.Language.FunctionDefinitionAst] -and $entry.Name -match '^(Get|Read|Write|Invoke|Stop|ConvertTo|Test|Initialize)-PF'},$true)){. ([scriptblock]::Create($definition.Extent.Text))}
$parent=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\');$temporary=Join-Path $parent ('pf-social-startup-fixture-'+[Guid]::NewGuid().ToString('N'))
if(-not ([IO.Path]::GetFullPath($temporary)).StartsWith($parent+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Unsafe fixture root.'}
$script:checks=0
function Assert-SocialStartup{param([bool]$Value,[string]$Message)if(-not $Value){throw $Message};$script:checks++}
$mutex=[Threading.Mutex]::new($false,(Get-PFHermesStartupMutexName $temporary));[void]$mutex.WaitOne(0)
$owner=[Diagnostics.Process]::GetCurrentProcess();try{$started=$owner.StartTime.ToUniversalTime().Ticks}finally{$owner.Dispose()}
$created=[DateTime]::UtcNow;$lease=[pscustomobject]@{version=1;phase='startup-maintenance';ownerPid=$PID;ownerStartTimeUtcTicks=$started;ownerThreadId=[Threading.Thread]::CurrentThread.ManagedThreadId;createdAtUtcTicks=$created.Ticks;expiresAtUtcTicks=$created.AddMinutes(2).Ticks;writersQuiesced=$true;stoppedWriterPids=@();mutex=$mutex}
$originalSecret=[Environment]::GetEnvironmentVariable('PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET','Process')
$originalKeyId=[Environment]::GetEnvironmentVariable('PHANTOMFORCE_LEGACY_SOCIAL_VAULT_KEY_ID','Process')
try{
  [void][IO.Directory]::CreateDirectory((Join-Path $temporary 'server\scripts'));[void][IO.Directory]::CreateDirectory((Join-Path $temporary 'ops\admin-live'));[void][IO.Directory]::CreateDirectory((Join-Path $temporary 'node_modules\tsx\dist'))
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Recover-LegacySocialPrivateFiles.ps1') -Destination (Join-Path $temporary 'ops\admin-live\Recover-LegacySocialPrivateFiles.ps1')
  [IO.File]::WriteAllText((Join-Path $temporary 'node_modules\tsx\dist\loader.mjs'),'',[Text.UTF8Encoding]::new($false))
  $child=@'
import fs from 'node:fs';
import net from 'node:net';
import {createHash,createHmac,randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
const args=process.argv.slice(2), envFile=args[args.indexOf('--env-file')+1];
const mode=fs.readFileSync(envFile,'utf8').trim();
const input=await new Promise((resolve,reject)=>{let text='';process.stdin.setEncoding('utf8');process.stdin.on('data',part=>{text+=part;if(text.length>16384)reject(new Error('limit'));});process.stdin.on('end',()=>resolve(text));});
try{
  const value=JSON.parse(input), plan='{"version":1,"synthetic":true}', digest=createHash('sha256').update(plan).digest('hex');
  const foreign=process.argv.includes('--foreign-child');
  if((!foreign&&value.parentPid!==process.ppid)||value.planDigest!==digest||value.operation!=='prepare'||value.purpose!=='legacy-social-startup')throw new Error('scope');
  if(mode==='foreign-client'&&!foreign){const other=spawn(process.execPath,[process.argv[1],...args,'--foreign-child'],{stdio:['pipe','ignore','ignore'],windowsHide:true});other.stdin.end(input);await new Promise(resolve=>other.on('close',resolve));process.stdout.write('{"version":1,"foreignClientFinished":true}',()=>process.exit(0));await new Promise(()=>{});}
  if(mode==='oversize'){process.stdout.write('x'.repeat(196609));process.exit(0);}
  if(mode==='stall'){setInterval(()=>{},1000);await new Promise(()=>{});}
  const challenge=randomBytes(32).toString('base64url'),nonce=mode==='wrong-nonce'?'Z'.repeat(43):value.startupNonce;
  const nodePid=foreign?process.ppid:process.pid;
  const message=prefix=>JSON.stringify([prefix,value.operation,value.repoRoot,value.parentPid,value.parentStartTimeUtcTicks,nonce,value.planDigest,nodePid,challenge,value.issuedAt,value.expiresAt]);
  const mac=prefix=>createHmac('sha256',value.handshakeKey).update(message(prefix)).digest('hex');
  const socket=net.connect('\\\\.\\pipe\\'+value.pipeName);socket.setTimeout(2000,()=>socket.destroy(new Error('timeout')));
  const accepted=await new Promise((resolve,reject)=>{let text='';socket.on('error',reject);socket.on('end',()=>reject(new Error('closed')));socket.on('connect',()=>socket.write(JSON.stringify({version:1,nodePid,startupNonce:nonce,challenge,mac:mode==='wrong-mac'?'0'.repeat(64):mac('phantomforce.legacy-social.startup.challenge.v1')})+'\n'));socket.on('data',part=>{text+=part;if(text.length>1024)reject(new Error('limit'));if(text.endsWith('\n')){const response=JSON.parse(text);resolve(response.version===1&&response.mac===mac('phantomforce.legacy-social.startup.accept.v1'));}});});
  if(!accepted)throw new Error('proof');
  let replayDenied=false;
  if(mode==='replay'){replayDenied=await new Promise(resolve=>{const duplicate=net.connect('\\\\.\\pipe\\'+value.pipeName);let timer;const done=()=>{clearTimeout(timer);duplicate.destroy();resolve(true)};duplicate.on('connect',()=>{clearTimeout(timer);duplicate.destroy();resolve(false)});duplicate.on('error',done);timer=setTimeout(done,250);});}
  socket.destroy();process.stdout.write(JSON.stringify({version:1,accepted:true,replayDenied}),()=>process.exit(0));
}catch{process.exitCode=1;}
'@
  $file=Join-Path $temporary 'server\scripts\legacy-social-startup.ts';[IO.File]::WriteAllText($file,$child,[Text.UTF8Encoding]::new($false))
  $envFile=Join-Path $temporary 'fixture.env';$node=(Get-Command node -ErrorAction Stop).Source;$plan='{"version":1,"synthetic":true}'
  Assert-SocialStartup (Initialize-PFLegacySocialStartupNative $sourceRoot) 'Actual private OS identity/broker types load without mutation.'
  [IO.File]::WriteAllText($envFile,'valid')
  Assert-SocialStartup ($null -eq (Invoke-PFLegacySocialStartupChild $temporary $node $envFile 'prepare' $plan $null)) 'A flag and plan without a live typed parent lease cannot launch mutation.'
  $raw=Invoke-PFLegacySocialStartupChild $temporary $node $envFile 'prepare' $plan $lease
  $result=if($raw){$raw|ConvertFrom-Json}else{$null}
  Assert-SocialStartup ($result -and $result.accepted -eq $true) 'Actual launched Node proves its PID and nonce through the current-user-only live parent pipe.'
  foreach($mode in @('wrong-nonce','wrong-mac')){[IO.File]::WriteAllText($envFile,$mode);Assert-SocialStartup ($null -eq (Invoke-PFLegacySocialStartupChild $temporary $node $envFile 'prepare' $plan $lease)) 'Mismatched challenge never receives parent acceptance.'}
  [IO.File]::WriteAllText($envFile,'foreign-client');Assert-SocialStartup ($null -eq (Invoke-PFLegacySocialStartupChild $temporary $node $envFile 'prepare' $plan $lease)) 'A separate actual Node client cannot borrow the launched PID, correct nonce and valid HMAC.'
  [IO.File]::WriteAllText($envFile,'valid');Assert-SocialStartup ($null -eq (Invoke-PFLegacySocialStartupChild $temporary $node $envFile 'prepare' ($plan+' ') $lease)) 'Changed exact readonly plan cannot authorize mutation.'
  [IO.File]::WriteAllText($envFile,'replay');$raw=Invoke-PFLegacySocialStartupChild $temporary $node $envFile 'prepare' $plan $lease;$result=if($raw){$raw|ConvertFrom-Json}else{$null}
  Assert-SocialStartup ($result -and $result.accepted -and $result.replayDenied) 'A second pipe connection cannot consume the one-use parent lease.'
  [IO.File]::WriteAllText($envFile,'oversize');Assert-SocialStartup ($null -eq (Invoke-PFLegacySocialStartupChild $temporary $node $envFile 'prepare' $plan $lease)) 'Oversized private IPC fails closed.'
  [IO.File]::WriteAllText($envFile,'stall');$budget=[Diagnostics.Stopwatch]::StartNew();$raw=Invoke-PFLegacySocialStartupChild $temporary $node $envFile 'prepare' $plan $lease 700
  Assert-SocialStartup ($null -eq $raw -and $budget.ElapsedMilliseconds -lt 5000) 'Stalled child is killed within a fixed total deadline.'
  $paused=Get-PFLegacySocialStartupEnvironment $false;$ready=Get-PFLegacySocialStartupEnvironment $true;$again=Get-PFLegacySocialStartupEnvironment $true
  Assert-SocialStartup ($paused.ready -ceq 'false' -and $paused.generation -ceq 'legacy-social-paused') 'Unverified startup has no useful generation.'
  Assert-SocialStartup ($ready.ready -ceq 'true' -and $ready.generation -cmatch '\A[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\z' -and $ready.generation -cne $again.generation) 'Each verified startup gets a new server generation.'
  # Actual canonical TS child, actual DPAPI key, authenticated encrypted import,
  # exact same-handle source retirement and a separately leased finalization.
  # Every path belongs to this named isolated fixture; no real account API calls.
  [Environment]::SetEnvironmentVariable('PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET',[NullString]::Value,'Process')
  [Environment]::SetEnvironmentVariable('PHANTOMFORCE_LEGACY_SOCIAL_VAULT_KEY_ID',[NullString]::Value,'Process')
  $actualRoot=Join-Path $temporary 'actual-private';$oldRoot=Join-Path $temporary 'actual-source';[void][IO.Directory]::CreateDirectory($oldRoot)
  $actualEnv=Join-Path $temporary 'actual-private.env'
  [IO.File]::WriteAllText($actualEnv,("LOCALAPPDATA='$temporary'"+[Environment]::NewLine+"PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR='$actualRoot'"+[Environment]::NewLine+"PHANTOMFORCE_SOCIAL_DATA_DIR='$oldRoot'"+[Environment]::NewLine),[Text.UTF8Encoding]::new($false))
  $oldFile=Join-Path $oldRoot 'social-connections.json';$syntheticToken='fixture-only-owned-display-access-token-not-production'
  $connection=[ordered]@{provider='tiktok';platform='tiktok';accountId='fixture-app-specific-open-id';accountHandle='fixture-account';accessToken=$syntheticToken;refreshToken='fixture-only-owned-display-refresh-token';scopes=@('user.info.basic','video.list');connectedAt='2026-01-01T00:00:00.000Z';updatedAt='2026-01-01T00:00:00.000Z'}
  $legacy=[ordered]@{version=1;connections=@{};pendingStates=@{};workspaces=@{'fixture-brand-a'=@{connections=@{tiktok=$connection}}}}
  $oldBytes=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $legacy -Depth 10 -Compress));[IO.File]::WriteAllBytes($oldFile,$oldBytes)
  $unknown=Join-Path $oldRoot 'social-connections.json.1234.tmp';[IO.File]::WriteAllText($unknown,'preserve-unknown-old-copy')
  $snapshot=Read-PFLegacySocialStartupPlan $sourceRoot $node $actualEnv
  Assert-SocialStartup ($snapshot -and -not $snapshot.plan.complete -and -not $snapshot.plan.bootstrapEligible -and -not [IO.Directory]::Exists($actualRoot)) 'Actual unknown legacy copy pauses planning without initializing a key.'
  Assert-SocialStartup (-not (Invoke-PFLegacySocialMaintenance $sourceRoot $node $actualEnv $mutex) -and [IO.File]::ReadAllText($unknown) -ceq 'preserve-unknown-old-copy' -and [IO.File]::ReadAllBytes($oldFile).Length -eq $oldBytes.Length) 'Unknown source copies survive actual controlled maintenance.'
  [IO.File]::Delete($unknown)
  $snapshot=Read-PFLegacySocialStartupPlan $sourceRoot $node $actualEnv
  Assert-SocialStartup ($snapshot -and $snapshot.plan.bootstrapEligible -and $snapshot.plan.migration -ceq 'required' -and -not $snapshot.plan.encryptionReady -and -not [IO.Directory]::Exists($actualRoot)) ('Actual strict installed source is read-only until a live parent lease exists. [plan='+[bool]$snapshot+';reason='+$snapshot.plan.reason+';bootstrap='+$snapshot.plan.bootstrapEligible+';migration='+$snapshot.plan.migration+';encryption='+$snapshot.plan.encryptionReady+';rootExists='+[IO.Directory]::Exists($actualRoot)+']')
  $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$node;$info.WorkingDirectory=Join-Path $sourceRoot 'server'
  $arguments=@('--import',([Uri](Join-Path $sourceRoot 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri,(Join-Path $sourceRoot 'server\scripts\legacy-social-startup.ts'),'--env-file',$actualEnv,'--quiescent','--prepare-migration')
  $info.Arguments=(@($arguments|ForEach-Object{ConvertTo-PFStartupArgument $_}) -join ' ')
  $bare=Invoke-PFStartupBoundedCapture $info 8000 196608 '{"quiescent":true}'
  Assert-SocialStartup ($null -eq $bare -and -not [IO.Directory]::Exists($actualRoot) -and [IO.File]::Exists($oldFile)) 'Actual TS bare prepare flag plus claimed quiescence cannot write or import.'
  # A fixture-only monitor closes the ACTUAL parent pipe after the real bootstrap
  # lock appears, while its DPAPI child is still doing asynchronous work. The
  # production loader must re-admit the live lease before publishing the key.
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
public static class LegacySocialFixtureLeaseLossV1 {
  public static Task<bool> CloseAfterLock(object broker,string path) {
    return Task.Run(() => { var clock=System.Diagnostics.Stopwatch.StartNew();
      var authenticated=broker.GetType().GetProperty("Authenticated");
      while(clock.ElapsedMilliseconds<8000) { if((bool)authenticated.GetValue(broker,null)&&File.Exists(path)){((IDisposable)broker).Dispose();return true;}Thread.Sleep(2); } return false; });
  }
}
'@
  $sha=[Security.Cryptography.SHA256]::Create()
  try{$digest=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($snapshot.raw)))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
  $nonce=[Convert]::ToBase64String([Guid]::NewGuid().ToByteArray()+[Guid]::NewGuid().ToByteArray()).TrimEnd('=').Replace('+','-').Replace('/','_')
  $handshakeKey=[Convert]::ToBase64String([Guid]::NewGuid().ToByteArray()+[Guid]::NewGuid().ToByteArray()).TrimEnd('=').Replace('+','-').Replace('/','_')
  $pipeName='pf-social-startup-'+[Convert]::ToBase64String([Guid]::NewGuid().ToByteArray()+[Guid]::NewGuid().ToByteArray()).TrimEnd('=').Replace('+','-').Replace('/','_')
  $issued=[PhantomForce.LegacySocialPrivateRecoveryV1.StartupBroker]::UtcMilliseconds();$expires=$issued+30000
  $ticks=[PhantomForce.LegacySocialPrivateRecoveryV1.Native]::ProcessStartTicks($PID).ToString([Globalization.CultureInfo]::InvariantCulture)
  $identity=[Security.Principal.WindowsIdentity]::GetCurrent();try{$sid=$identity.User.Value}finally{$identity.Dispose()}
  $lostBroker=[PhantomForce.LegacySocialPrivateRecoveryV1.StartupBroker]::new('bootstrap',$sourceRoot,$PID,$ticks,$nonce,$digest,$issued,$expires,$pipeName,$handshakeKey,$sid)
  try{
    $wire=ConvertTo-Json -InputObject ([ordered]@{version=1;purpose='legacy-social-startup';operation='bootstrap';repoRoot=$sourceRoot;parentPid=$PID;parentStartTimeUtcTicks=$ticks;startupNonce=$nonce;issuedAt=$issued;expiresAt=$expires;planDigest=$digest;pipeName=$pipeName;handshakeKey=$handshakeKey}) -Compress
    $arguments[$arguments.Length-1]='--bootstrap-key';$info.Arguments=(@($arguments|ForEach-Object{ConvertTo-PFStartupArgument $_}) -join ' ')
    $closing=[LegacySocialFixtureLeaseLossV1]::CloseAfterLock($lostBroker,(Join-Path $actualRoot 'social-master.bootstrap.lock'))
    $lostResult=Invoke-PFStartupBoundedCapture $info 12000 196608 $wire $lostBroker
    Assert-SocialStartup ($closing.GetAwaiter().GetResult() -and $null -eq $lostResult -and -not [IO.File]::Exists((Join-Path $actualRoot 'social-master.dpapi.json')) -and [IO.File]::Exists($oldFile)) 'Actual lease loss during DPAPI work prevents key publication and preserves the source.'
    Assert-SocialStartup (@([IO.Directory]::GetFiles($actualRoot)).Count -eq 0) 'Failed leased bootstrap removes only its own pending key and lock.'
  }finally{$lostBroker.Dispose()}
  Assert-SocialStartup (Invoke-PFLegacySocialMaintenance $sourceRoot $node $actualEnv $mutex) 'Actual leased DPAPI bootstrap, durable import, held-source retirement and finalize compose successfully.'
  $store=Join-Path $actualRoot 'social-connections.v2.json';$keyFile=Join-Path $actualRoot 'social-master.dpapi.json'
  Assert-SocialStartup (-not [IO.File]::Exists($oldFile) -and [IO.File]::Exists($store) -and [IO.File]::Exists($keyFile) -and -not [IO.File]::ReadAllText($store).Contains($syntheticToken)) 'Only the authenticated encrypted destination remains after cutover.'
  $snapshot=Read-PFLegacySocialStartupPlan $sourceRoot $node $actualEnv
  Assert-SocialStartup ($snapshot -and $snapshot.plan.complete -and $snapshot.plan.encryptionReady -and $snapshot.plan.migration -ceq 'complete' -and $snapshot.plan.remainingLocks -eq 0) 'Cold child restart authenticates the completed migration without importing again.'
  $storeBefore=[Convert]::ToBase64String([IO.File]::ReadAllBytes($store))
  Assert-SocialStartup ($null -eq (Invoke-PFLegacySocialStartupChild $sourceRoot $node $actualEnv 'finalize' ($snapshot.raw+' ') $lease) -and [Convert]::ToBase64String([IO.File]::ReadAllBytes($store)) -ceq $storeBefore) 'Actual private lease refuses a changed exact plan digest without modifying encrypted state.'
  [IO.File]::WriteAllBytes($oldFile,$oldBytes)
  Assert-SocialStartup (-not (Invoke-PFLegacySocialMaintenance $sourceRoot $node $actualEnv $mutex) -and [IO.File]::Exists($oldFile) -and [Convert]::ToBase64String([IO.File]::ReadAllBytes($store)) -ceq $storeBefore) 'Reappearing old source after completed cutover is preserved and cannot replay into current state.'
  [IO.File]::Delete($oldFile)
  $pending=$store+'.pending';[IO.File]::WriteAllText($pending,'preserve-unverified-pending')
  Assert-SocialStartup (-not (Invoke-PFLegacySocialMaintenance $sourceRoot $node $actualEnv $mutex) -and [IO.File]::ReadAllText($pending) -ceq 'preserve-unverified-pending' -and [Convert]::ToBase64String([IO.File]::ReadAllBytes($store)) -ceq $storeBefore) 'Corrupt or foreign pending bytes are not disposed by filename recognition.'
  Assert-SocialStartup (-not [IO.Directory]::Exists((Join-Path $temporary 'PhantomForce\google-native')) -and -not [IO.Directory]::Exists((Join-Path $temporary 'PhantomForce\meta-native'))) 'Legacy custody never initializes Google or Meta storage.'
  Write-Output ('Legacy social startup private handshake: '+$script:checks+' synthetic checks passed.')
}finally{
  [Environment]::SetEnvironmentVariable('PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET',$(if($null -eq $originalSecret){[NullString]::Value}else{$originalSecret}),'Process')
  [Environment]::SetEnvironmentVariable('PHANTOMFORCE_LEGACY_SOCIAL_VAULT_KEY_ID',$(if($null -eq $originalKeyId){[NullString]::Value}else{$originalKeyId}),'Process')
  $mutex.ReleaseMutex();$mutex.Dispose()
  if(-not ([IO.Path]::GetFullPath($temporary)).StartsWith($parent+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Unsafe fixture cleanup.'}
  Remove-Item -LiteralPath $temporary -Recurse -Force
}
