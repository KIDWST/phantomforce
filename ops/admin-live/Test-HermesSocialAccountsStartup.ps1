$ErrorActionPreference='Stop'
$sourceRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'));$tokens=$null;$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Start-Hermes.ps1'),[ref]$tokens,[ref]$errors);if($errors){throw 'Launcher syntax invalid.'}
foreach($definition in $ast.FindAll({param($entry)$entry -is [Management.Automation.Language.FunctionDefinitionAst] -and $entry.Name -match '^(Get|Read|Write|Invoke|Stop|ConvertTo|Test|Initialize)-PF'},$true)){. ([scriptblock]::Create($definition.Extent.Text))}
$temporary=Join-Path ([IO.Path]::GetTempPath()) ('pf-social-accounts-startup-'+[Guid]::NewGuid().ToString('N'));[void][IO.Directory]::CreateDirectory($temporary)
$mutex=[Threading.Mutex]::new($false,(Get-PFHermesStartupMutexName $temporary));[void]$mutex.WaitOne(0)
$script:checks=0
function Assert-Accounts {param([bool]$Value,[string]$Label)if(-not $Value){throw $Label};$script:checks++}
try{
  $node=(Get-Command node -ErrorAction Stop).Source;$loader=([Uri](Join-Path $sourceRoot 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri;$fixture=Join-Path $sourceRoot 'server\scripts\test-social-accounts-startup.ts'
  function New-AccountsEnvironment {param([string]$Location)
    [void][IO.Directory]::CreateDirectory($Location);$file=Join-Path $Location 'fixture.env'
    $text="PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR='$(Join-Path $Location 'private')'`nPHANTOMFORCE_SOCIAL_DATA_DIR='$(Join-Path $Location 'old')'`nPHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET='fixture-only-social-accounts-startup-master-not-production-$('k'*32)'`n"
    [IO.File]::WriteAllText($file,$text,[Text.UTF8Encoding]::new($false));return $file
  }
  function New-AccountsLease {
    $owner=[Diagnostics.Process]::GetCurrentProcess();try{$started=$owner.StartTime.ToUniversalTime().Ticks}finally{$owner.Dispose()};$created=[DateTime]::UtcNow
    return [pscustomobject]@{version=1;phase='startup-maintenance';ownerPid=[int]$PID;ownerStartTimeUtcTicks=$started;ownerThreadId=[Threading.Thread]::CurrentThread.ManagedThreadId;createdAtUtcTicks=$created.Ticks;expiresAtUtcTicks=$created.AddMinutes(2).Ticks;writersQuiesced=$true;stoppedWriterPids=@();mutex=$mutex}
  }
  foreach($mode in @('legacy','exact-pending','ordinary-pending','v3')){
    $location=Join-Path $temporary $mode;$envFile=New-AccountsEnvironment $location;$null=& $node --import $loader $fixture --seed $location $mode;if($LASTEXITCODE -ne 0){throw 'Synthetic seed failed.'}
    $path=@(Get-ChildItem -LiteralPath (Join-Path $location 'private') -Filter '*.json')[0].FullName;$before=[IO.File]::ReadAllBytes($path)
    $staged=if($mode -ceq 'exact-pending'){[IO.File]::ReadAllBytes($path+'.pending')}else{$null}
    $plan=Read-PFLegacySocialStartupPlan $sourceRoot $node $envFile
    Assert-Accounts ($plan -and $plan.plan.encryptionReady) 'The real read-only child authenticates the synthetic custody key.'
    Assert-Accounts ($plan.raw -notmatch 'fixture-private-brand|fixture-original-token|original-pkce|clientSecret|sessionHash') 'Startup IPC exposes no account identity, token, PKCE or session payload.'
    Assert-Accounts (Invoke-PFLegacySocialMaintenance $sourceRoot $node $envFile $mutex) 'The authenticated startup loop composes locks, exact migration resume and ordinary recovery.'
    $null=& $node --import $loader $fixture --verify $location;if($LASTEXITCODE -ne 0){throw 'Original typed attempt context or account lineage was changed.'};$script:checks++
    $after=Read-PFLegacySocialStartupPlan $sourceRoot $node $envFile
    Assert-Accounts ($after.plan.complete -and $after.plan.accountsMigration -ceq 'complete' -and $after.plan.remainingLocks -eq 0) 'Readiness is verified from a fresh v3/no-pending inventory.'
    if($mode -ceq 'exact-pending'){Assert-Accounts ([Convert]::ToBase64String($staged) -ceq [Convert]::ToBase64String([IO.File]::ReadAllBytes($path))) 'Exact pending ciphertext is promoted intact before generic cleanup.'}
    if($mode -ceq 'v3'){Assert-Accounts ([Convert]::ToBase64String($before) -ceq [Convert]::ToBase64String([IO.File]::ReadAllBytes($path))) 'Already-v3 startup does not rewrite ciphertext.'}
  }
  $fresh=Join-Path $temporary 'fresh';$freshEnv=New-AccountsEnvironment $fresh
  Assert-Accounts (Invoke-PFLegacySocialMaintenance $sourceRoot $node $freshEnv $mutex) 'Fresh custody needs no account migration.'
  Assert-Accounts (-not [IO.Directory]::Exists((Join-Path $fresh 'private'))) 'Fresh startup inspection creates no new key or store.'
  $bad=Join-Path $temporary 'bad';$badEnv=New-AccountsEnvironment $bad;$null=& $node --import $loader $fixture --seed $bad 'corrupt-pending';if($LASTEXITCODE -ne 0){throw 'Seed failed.'}
  $pending=@(Get-ChildItem -LiteralPath (Join-Path $bad 'private') -Filter '*.pending')[0].FullName;$saved=[IO.File]::ReadAllBytes($pending)
  Assert-Accounts (-not (Invoke-PFLegacySocialMaintenance $sourceRoot $node $badEnv $mutex)) 'Corrupt ciphertext blocks readiness.'
  Assert-Accounts ([Convert]::ToBase64String($saved) -ceq [Convert]::ToBase64String([IO.File]::ReadAllBytes($pending))) 'Corrupt pending bytes remain preserved.'
  $authority=Join-Path $temporary 'authority';$authorityEnv=New-AccountsEnvironment $authority;$null=& $node --import $loader $fixture --seed $authority 'legacy';if($LASTEXITCODE -ne 0){throw 'Seed failed.'}
  $path=@(Get-ChildItem -LiteralPath (Join-Path $authority 'private') -Filter '*.json')[0].FullName;$saved=[IO.File]::ReadAllBytes($path);$plan=Read-PFLegacySocialStartupPlan $sourceRoot $node $authorityEnv;$lease=New-AccountsLease
  $changed=$plan.raw.Replace($plan.plan.custodyDigest,('0'*64))
  Assert-Accounts ($null -eq (Invoke-PFLegacySocialStartupChild $sourceRoot $node $authorityEnv 'accounts-migrate' $changed $lease)) 'Changed custody digest cannot inherit the original plan authority.'
  $lease.expiresAtUtcTicks=[DateTime]::UtcNow.AddSeconds(-1).Ticks
  Assert-Accounts ($null -eq (Invoke-PFLegacySocialStartupChild $sourceRoot $node $authorityEnv 'accounts-migrate' $plan.raw $lease)) 'Expired parent lease cannot begin migration.'
  $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$node;$info.WorkingDirectory=Join-Path $sourceRoot 'server'
  $args=@('--import',$loader,(Join-Path $sourceRoot 'server\scripts\legacy-social-startup.ts'),'--env-file',$authorityEnv,'--quiescent','--migrate-accounts')
  $info.Arguments=(@($args|ForEach-Object{ConvertTo-PFStartupArgument $_}) -join ' ')
  Assert-Accounts ($null -eq (Invoke-PFStartupBoundedCapture $info 8000 196608 '{"quiescent":true}')) 'Bare CLI flag and JSON boolean cannot authorize custody migration.'
  Assert-Accounts ([Convert]::ToBase64String($saved) -ceq [Convert]::ToBase64String([IO.File]::ReadAllBytes($path))) 'Rejected authority leaves canonical ciphertext unchanged.'
  $unknown=Join-Path $authority 'private\unknown.lock';[IO.File]::WriteAllText($unknown,'preserve-unowned')
  Assert-Accounts (-not (Invoke-PFLegacySocialMaintenance $sourceRoot $node $authorityEnv $mutex) -and [IO.File]::ReadAllText($unknown) -ceq 'preserve-unowned') 'Unknown markers are preserved and pause readiness.'
  Write-Output ("Hermes social accounts startup: $script:checks isolated checks passed; no services/providers.")
}finally{
  $mutex.ReleaseMutex();$mutex.Dispose();$resolved=[IO.Path]::GetFullPath($temporary);$parent=[IO.Path]::GetFullPath([IO.Path]::GetTempPath())
  if(-not $resolved.StartsWith($parent,[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($resolved) -notlike 'pf-social-accounts-startup-*'){throw 'Unsafe fixture cleanup.'};Remove-Item -LiteralPath $resolved -Recurse -Force
}
