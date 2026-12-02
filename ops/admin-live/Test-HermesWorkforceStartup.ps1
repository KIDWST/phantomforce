$ErrorActionPreference='Stop'
$sourceRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'));$tokens=$null;$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Start-Hermes.ps1'),[ref]$tokens,[ref]$errors);if($errors){throw 'Launcher syntax invalid.'}
foreach($definition in $ast.FindAll({param($entry)$entry -is [Management.Automation.Language.FunctionDefinitionAst] -and $entry.Name -match '^(Get|Read|Write|Invoke|Stop|ConvertTo|Test|Initialize)-PF'},$true)){. ([scriptblock]::Create($definition.Extent.Text))}
. (Join-Path $PSScriptRoot 'workforce-startup.ps1')
$temporary=Join-Path ([IO.Path]::GetTempPath()) ('pf-workforce-startup-'+[Guid]::NewGuid().ToString('N'));[void][IO.Directory]::CreateDirectory($temporary)
$mutex=[Threading.Mutex]::new($false,(Get-PFHermesStartupMutexName $temporary));[void]$mutex.WaitOne(0)
$script:checks=0
function Assert-Workforce([bool]$Value,[string]$Label){if(-not $Value){throw $Label};$script:checks++}
function New-WorkforceLease{
  $owner=[Diagnostics.Process]::GetCurrentProcess();try{$started=$owner.StartTime.ToUniversalTime().Ticks}finally{$owner.Dispose()};$created=[DateTime]::UtcNow
  [pscustomobject]@{version=1;phase='workforce-startup-maintenance';ownerPid=[int]$PID;ownerStartTimeUtcTicks=$started;ownerThreadId=[Threading.Thread]::CurrentThread.ManagedThreadId;createdAtUtcTicks=$created.Ticks;expiresAtUtcTicks=$created.AddMinutes(2).Ticks;writersQuiesced=$true;stoppedWriterPids=@();mutex=$mutex}
}
try{
  $node=(Get-Command node -ErrorAction Stop).Source;$loader=([Uri](Join-Path $sourceRoot 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri;$fixtureScript=Join-Path $sourceRoot 'server\scripts\test-workforce-startup.ts'
  foreach($phase in @('before','pending','after')){
    $location=Join-Path $temporary ('pf-'+$phase);$null=& $node --import $loader $fixtureScript --seed $location $phase
    Assert-Workforce ($LASTEXITCODE -eq 77) 'The actual fixed graph transaction crashes at the requested durable boundary.'
    $fixture=Get-Content -LiteralPath (Join-Path $location 'fixture.json') -Raw|ConvertFrom-Json;$shadow=$fixture.shadow;$envFile=$fixture.envFile
    $plan=Read-PFWorkforceStartupPlan $shadow $node $envFile
    Assert-Workforce ($plan -and $plan.plan.reason -ceq 'WORKFORCE_RECOVERY_REQUIRED' -and $plan.plan.attention -eq 0) 'The actual planner admits only the recognized active internal recipe.'
    Assert-Workforce ($plan.plan.parentLocks.Count -eq 2) 'The exact definition and intake orphan locks are associated with the durable recipe marker.'
    Assert-Workforce ($plan.raw -notmatch 'Synthetic source|message|email|accessToken|refreshToken|authSessionId') 'Recovery IPC contains no visitor body, contact, provider credentials or saved human login.'
    Assert-Workforce (Invoke-PFWorkforceMaintenance $shadow $node $envFile $mutex) 'The dedicated authenticated broker recovers the exact internal transaction.'
    $null=& $node --import $loader $fixtureScript --verify $location
    Assert-Workforce ($LASTEXITCODE -eq 0) 'Read-back retains exactly one task, one approval and no outbound effects.'
    $ready=Read-PFWorkforceStartupPlan $shadow $node $envFile
    Assert-Workforce ($ready -and $ready.plan.complete -and $ready.plan.parentLocks.Count -eq 0) 'A separate zero-residue inventory establishes readiness.'
    $main=Join-Path $fixture.graphRoot ($fixture.tenantId+'.json');$bytes=[IO.File]::ReadAllBytes($main)
    Assert-Workforce (Invoke-PFWorkforceMaintenance $shadow $node $envFile $mutex) 'Repeated completed startup is idempotent.'
    Assert-Workforce ([Convert]::ToBase64String($bytes) -ceq [Convert]::ToBase64String([IO.File]::ReadAllBytes($main))) 'Completed startup does not rewrite the graph.'
  }
  $location=Join-Path $temporary 'pf-denied';$null=& $node --import $loader $fixtureScript --seed $location 'pending';if($LASTEXITCODE -ne 77){throw 'Seed failed.'}
  $fixture=Get-Content -LiteralPath (Join-Path $location 'fixture.json') -Raw|ConvertFrom-Json;$plan=Read-PFWorkforceStartupPlan $fixture.shadow $node $fixture.envFile;$lease=New-WorkforceLease
  Assert-Workforce ($null -eq (Invoke-PFWorkforceStartupChild $fixture.shadow $node $fixture.envFile 'gmail-migrate' $plan.raw $lease)) 'Workforce cannot mint a native Google migration lease.'
  $legacy=New-WorkforceLease;$legacy.phase='startup-maintenance'
  Assert-Workforce ($null -eq (Invoke-PFWorkforceStartupChild $fixture.shadow $node $fixture.envFile 'recover' $plan.raw $legacy)) 'A legacy-purpose parent lease cannot become workforce recovery authority.'
  $expired=New-WorkforceLease;$expired.expiresAtUtcTicks=[DateTime]::UtcNow.AddSeconds(-1).Ticks
  Assert-Workforce ($null -eq (Invoke-PFWorkforceStartupChild $fixture.shadow $node $fixture.envFile 'recover' $plan.raw $expired)) 'An expired launcher lease cannot authorize recovery.'
  $bare=[Diagnostics.ProcessStartInfo]::new();$bare.FileName=$node;$bare.WorkingDirectory=Join-Path $fixture.shadow 'server'
  $arguments=@('--import',([Uri](Join-Path $fixture.shadow 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri,(Join-Path $fixture.shadow 'server\scripts\workforce-startup.ts'),'--env-file',$fixture.envFile,'--quiescent','--recover');$bare.Arguments=(@($arguments|ForEach-Object{ConvertTo-PFStartupArgument $_})-join ' ')
  Assert-Workforce ($null -eq (Invoke-PFWorkforceBoundedCapture $bare 10000 196608 '{"quiescent":true}')) 'A CLI flag and JSON boolean cannot mint the dedicated live capability.'
  $originalEnvironment=[IO.File]::ReadAllText($fixture.envFile);[IO.File]::AppendAllText($fixture.envFile,"`nFIXTURE_WORKFORCE_REVOKED='true'`n")
  $revokedPlan=Read-PFWorkforceStartupPlan $fixture.shadow $node $fixture.envFile
  Assert-Workforce ($revokedPlan -and $revokedPlan.plan.attention -gt 0 -and -not $revokedPlan.plan.complete) 'Revoked enabling-user authority prevents a recoverable workflow claim.'
  Assert-Workforce (-not (Invoke-PFWorkforceMaintenance $fixture.shadow $node $fixture.envFile $mutex) -and @($plan.plan.parentLocks|Where-Object{-not [IO.File]::Exists($_.lockPath)}).Count -eq 0) 'Fresh revoked authority cannot retire parent locks or commit the pending pair.'
  [IO.File]::WriteAllText($fixture.envFile,$originalEnvironment,[Text.UTF8Encoding]::new($false))
  $unknown=Join-Path $fixture.graphRoot ($fixture.tenantId+'.json.foreign.pending');[IO.File]::WriteAllText($unknown,'PRESERVE_UNKNOWN_EXTERNAL_PENDING')
  Assert-Workforce (-not (Invoke-PFWorkforceMaintenance $fixture.shadow $node $fixture.envFile $mutex)) 'Unknown pending state pauses workforce without guessed cleanup.'
  Assert-Workforce ([IO.File]::ReadAllText($unknown) -ceq 'PRESERVE_UNKNOWN_EXTERNAL_PENDING') 'Unknown pending bytes remain exact.'
  $goodLocation=Join-Path $temporary 'pf-after';$good=Get-Content -LiteralPath (Join-Path $goodLocation 'fixture.json') -Raw|ConvertFrom-Json
  foreach($directory in @($good.definitionRoot,$good.intakeRoot,(Join-Path $good.definitionRoot 'custom-records'),(Join-Path $good.definitionRoot 'hosted-intake-workflows'))){
    [void][IO.Directory]::CreateDirectory($directory);$artifact=Join-Path $directory 'unknown-custody.tmp';[IO.File]::WriteAllText($artifact,'PRESERVE_UNKNOWN_TEMP')
    $inspection=Read-PFWorkforceStartupPlan $good.shadow $node $good.envFile
    Assert-Workforce ($inspection -and $inspection.plan.attention -gt 0 -and -not $inspection.plan.complete) 'Unexpected temporary artifacts produce attention in every owned private namespace.'
    Assert-Workforce (-not (Invoke-PFWorkforceMaintenance $good.shadow $node $good.envFile $mutex) -and [IO.File]::ReadAllText($artifact) -ceq 'PRESERVE_UNKNOWN_TEMP') 'Unknown artifacts remain exact without guessed cleanup.'
    Remove-Item -LiteralPath $artifact -Force
  }
  $typedCommand='"'+$node+'" --import "'+([Uri](Join-Path $sourceRoot 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri+'" "'+(Join-Path $sourceRoot 'server\scripts\workforce-startup.ts')+'" --env-file fixture --quiescent'
  Assert-Workforce ((Get-PFGoogleWriterClassification $sourceRoot $typedCommand) -ceq 'bootstrap') 'The common closed-world writer inventory recognizes this exact recovery child.'
  Assert-Workforce ((Get-PFWorkforceStartupEnvironment $false).ready -ceq 'false') 'Failed workforce readiness is separately paused.'
  $null=& $node --import $loader $fixtureScript --invalid-roots (Join-Path $temporary 'pf-invalid-roots')
  Assert-Workforce ($LASTEXITCODE -eq 0) 'Empty forbidden graph and intake namespaces cannot report readiness.'
  Write-Output ("Hermes workforce startup: $script:checks actual isolated broker/crash checks passed; no services/providers.")
}finally{
  $mutex.ReleaseMutex();$mutex.Dispose();$absolute=[IO.Path]::GetFullPath($temporary);$parent=[IO.Path]::GetFullPath([IO.Path]::GetTempPath())
  if(-not $absolute.StartsWith($parent,[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($absolute) -notlike 'pf-workforce-startup-*'){throw 'Unsafe fixture cleanup.'};Remove-Item -LiteralPath $absolute -Recurse -Force
}
