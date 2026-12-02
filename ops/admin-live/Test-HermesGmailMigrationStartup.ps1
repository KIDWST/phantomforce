$ErrorActionPreference = 'Stop'
$sourceRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$errors=$null;$tokens=$null
$tree=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Start-Hermes.ps1'),[ref]$tokens,[ref]$errors)
if($errors){throw 'Launcher syntax is invalid.'}
# Import declarations only. Never run API, database or service launcher actions.
foreach($definition in $tree.FindAll({param($entry)$entry -is [Management.Automation.Language.FunctionDefinitionAst] -and $entry.Name -match '^(Get|Read|Write|Invoke|Stop|ConvertTo|Test|Initialize)-PF'},$true)){
  . ([scriptblock]::Create($definition.Extent.Text))
}
$script:checks=0
function Assert-Migration {param([bool]$Value,[string]$Label)if(-not $Value){throw $Label};$script:checks++}
$temporary=Join-Path ([IO.Path]::GetTempPath()) ('pf-gmail-startup-'+[Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($temporary)
$mutex=[Threading.Mutex]::new($false,(Get-PFHermesStartupMutexName $temporary));[void]$mutex.WaitOne(0)
try{
  $node=(Get-Command node -ErrorAction Stop).Source;$loader=([Uri](Join-Path $sourceRoot 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri
  $fixture=Join-Path $sourceRoot 'server\scripts\test-native-gmail-migration-startup.ts'
  function New-MigrationEnvironment {param([string]$Location)
    [void][IO.Directory]::CreateDirectory($Location);$file=Join-Path $Location 'fixture.env'
    $text="PHANTOMFORCE_GOOGLE_DATA_DIR='$(Join-Path $Location 'native')'`nLOCALAPPDATA='$Location'`nPHANTOMFORCE_OAUTH_VAULT_SECRET='fixture-only-gmail-startup-master-not-production-01234567890123456789'`nPHANTOMFORCE_OAUTH_VAULT_KEY_ID='fixture-gmail-startup-key'`nPHANTOMFORCE_GOOGLE_OAUTH_CLIENTS='[]'`n"
    [IO.File]::WriteAllText($file,$text,[Text.UTF8Encoding]::new($false));return $file
  }
  function New-MigrationLease {
    $owner=[Diagnostics.Process]::GetCurrentProcess();try{$started=$owner.StartTime.ToUniversalTime().Ticks}finally{$owner.Dispose()};$created=[DateTime]::UtcNow
    return [pscustomobject]@{version=1;phase='startup-maintenance';ownerPid=[int]$PID;ownerStartTimeUtcTicks=$started;ownerThreadId=[Threading.Thread]::CurrentThread.ManagedThreadId;
      createdAtUtcTicks=$created.Ticks;expiresAtUtcTicks=$created.AddMinutes(2).Ticks;writersQuiesced=$true;stoppedWriterPids=@();mutex=$mutex}
  }
  foreach($mode in @('legacy','migration-pending','ordinary-pending','v2')){
    $location=Join-Path $temporary $mode;$envFile=New-MigrationEnvironment $location
    $seed=& $node --import $loader $fixture --seed $location $mode;if($LASTEXITCODE -ne 0){throw 'Isolated fixture seeding failed.'}
    $journal=@(Get-ChildItem -LiteralPath (Join-Path $location 'native\attempts') -Filter '*.json')[0].FullName
    $before=[IO.File]::ReadAllBytes($journal)
    $migrationBytes=if($mode -ceq 'migration-pending'){[IO.File]::ReadAllBytes($journal+'.pending')}else{$null}
    $plan=Read-PFGmailMigrationPlan $sourceRoot $node $envFile
    Assert-Migration ($plan -and $plan.plan.complete -and $plan.plan.journals -eq 1) 'The real read-only child returns one sanitized journal count.'
    Assert-Migration ($plan.raw -notmatch 'fixture-private-startup-brand|fixture-only-gmail-startup-master|PHANTOMFORCE|tenantId|mailboxEmail') 'Migration IPC contains no identity, configuration, credential or content fields.'
    Assert-Migration (Invoke-PFNativeGoogleMaintenance $sourceRoot $node $envFile $mutex) 'The actual authenticated startup sequence completes on isolated journals.'
    $verified=& $node --import $loader $fixture --verify $location;if($LASTEXITCODE -ne 0){throw 'Migration did not preserve the committed lineage or clean pending/locks.'};$script:checks++
    $after=Read-PFGmailMigrationPlan $sourceRoot $node $envFile
    Assert-Migration ($after.plan.complete -and $after.plan.legacyJournals -eq 0 -and $after.plan.resumablePending -eq 0 -and $after.plan.ordinaryPending -eq 0 -and $after.plan.remainingLocks -eq 0) 'Readiness is based on a final zero-pending migrated plan.'
    if($mode -ceq 'v2'){Assert-Migration ([Convert]::ToBase64String($before) -ceq [Convert]::ToBase64String([IO.File]::ReadAllBytes($journal))) 'Already-v2 startup never rewrites journal ciphertext.'}
    if($mode -ceq 'migration-pending'){Assert-Migration ([Convert]::ToBase64String($migrationBytes) -ceq [Convert]::ToBase64String([IO.File]::ReadAllBytes($journal))) 'Exact pending ciphertext is promoted intact before generic cleanup, rather than discarded and regenerated.'}
  }
  $fresh=Join-Path $temporary 'fresh';$freshEnv=New-MigrationEnvironment $fresh
  Assert-Migration (Invoke-PFNativeGoogleMaintenance $sourceRoot $node $freshEnv $mutex) 'Fresh installs require no migration.'
  Assert-Migration (-not [IO.Directory]::Exists((Join-Path $fresh 'native'))) 'Fresh startup inspection creates no new key or private directory.'
  $corrupt=Join-Path $temporary 'corrupt';$corruptEnv=New-MigrationEnvironment $corrupt
  $seed=& $node --import $loader $fixture --seed $corrupt 'corrupt-pending';if($LASTEXITCODE -ne 0){throw 'Fixture failed.'}
  $pending=@(Get-ChildItem -LiteralPath (Join-Path $corrupt 'native\attempts') -Filter '*.pending')[0].FullName;$saved=[IO.File]::ReadAllBytes($pending)
  Assert-Migration (-not (Invoke-PFNativeGoogleMaintenance $sourceRoot $node $corruptEnv $mutex)) 'Corrupt ciphertext fails readiness closed.'
  Assert-Migration ([Convert]::ToBase64String($saved) -ceq [Convert]::ToBase64String([IO.File]::ReadAllBytes($pending))) 'Corrupt unowned pending is preserved.'
  $target=Join-Path $temporary 'authority';$targetEnv=New-MigrationEnvironment $target
  $seed=& $node --import $loader $fixture --seed $target 'legacy';if($LASTEXITCODE -ne 0){throw 'Fixture failed.'}
  $journal=@(Get-ChildItem -LiteralPath (Join-Path $target 'native\attempts') -Filter '*.json')[0].FullName;$saved=[IO.File]::ReadAllBytes($journal)
  $lease=New-MigrationLease;$plan=Read-PFGmailMigrationPlan $sourceRoot $node $targetEnv
  $tampered=$plan.raw.Replace($plan.plan.fingerprint,('0'*64))
  Assert-Migration ($null -eq (Invoke-PFLegacySocialStartupChild $sourceRoot $node $targetEnv 'gmail-migrate' $tampered $lease)) 'An authenticated parent with a changed plan digest cannot mutate the journal.'
  $lease.expiresAtUtcTicks=[DateTime]::UtcNow.AddSeconds(-1).Ticks
  Assert-Migration (-not (Invoke-PFGmailMigrationStep $sourceRoot $node $targetEnv 'gmail-migrate' $lease)) 'An expired startup lease cannot start migration.'
  $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$node;$info.WorkingDirectory=Join-Path $sourceRoot 'server'
  $arguments=@('--import',$loader,(Join-Path $sourceRoot 'server\scripts\native-gmail-migration.ts'),'--env-file',$targetEnv,'--quiescent','--migrate-legacy')
  $info.Arguments=(@($arguments|ForEach-Object{ConvertTo-PFStartupArgument $_}) -join ' ')
  Assert-Migration ($null -eq (Invoke-PFStartupBoundedCapture $info 8000 4096 '{"quiescent":true}')) 'A bare CLI flag and forged JSON provide no mutation authority.'
  Assert-Migration ([Convert]::ToBase64String($saved) -ceq [Convert]::ToBase64String([IO.File]::ReadAllBytes($journal))) 'Rejected authority attempts preserve canonical ciphertext.'
  $unknown=Join-Path $target 'native\unknown.lock';[IO.File]::WriteAllText($unknown,'preserve-unowned')
  Assert-Migration (-not (Invoke-PFNativeGoogleMaintenance $sourceRoot $node $targetEnv $mutex) -and [IO.File]::ReadAllText($unknown) -ceq 'preserve-unowned') 'Unknown files pause startup without deletion.'
  Write-Output ("Hermes Gmail migration startup: $script:checks isolated checks passed; no services or providers.")
}finally{
  $mutex.ReleaseMutex();$mutex.Dispose()
  $resolved=[IO.Path]::GetFullPath($temporary);$expected=[IO.Path]::GetFullPath([IO.Path]::GetTempPath())
  if(-not $resolved.StartsWith($expected,[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($resolved) -notlike 'pf-gmail-startup-*'){throw 'Unsafe fixture cleanup.'}
  Remove-Item -LiteralPath $resolved -Recurse -Force
}
