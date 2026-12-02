function Test-HermesRuntimeAligned {
  param(
    [object]$Health,
    [string]$Commit,
    [string]$ContractsSourceHash
  )

  # A current commit alone does not prove a launcher verified generated contracts.
  return (
    $Commit -match '^[a-f0-9]{40}$' -and
    $ContractsSourceHash -match '^[a-f0-9]{64}$' -and
    [string]$Health.commit -eq $Commit -and
    [string]$Health.contractsSourceHash -eq $ContractsSourceHash
  )
}

# Pure receipt validation. Native-family readiness is deliberately an observation
# of this launch's fixed stdout, not an inference from saved credentials or a
# claim about families the current health protocol does not expose.
function Test-PFAdminSyncReceipt {
  param(
    [object]$StaticHealth,[object]$HermesHealth,[string]$RepoRoot,[string]$Commit,
    [string]$ContractsSourceHash,[string]$StaticSourceHash,
    [string[]]$StartupLines = @(),[bool]$HermesLaunchFailed = $false,[switch]$SkipHermes
  )
  $reason = ''
  $nativeObservation = 'not_observed'
  $readyLines = @($StartupLines | Where-Object { $_ -cmatch '^(Native Google|Native Meta|Legacy social|Workforce) startup maintenance ready: (true|false)$' })
  $pausedLines = @($readyLines | Where-Object { $_ -cmatch ': false$' })
  if ($readyLines.Count -gt 0) { $nativeObservation = 'launcher_reported_partial' }
  $families = @($readyLines | ForEach-Object { ($_ -split ' startup maintenance ready: ')[0] } | Select-Object -Unique)
  if ($readyLines.Count -eq 4 -and $families.Count -eq 4 -and $pausedLines.Count -eq 0) { $nativeObservation = 'launcher_reported_ready' }
  if ($pausedLines.Count -gt 0) { $nativeObservation = 'launcher_reported_attention' }
  $rootMatches = $false
  try {
    if ($StaticHealth.root -is [string] -and [IO.Path]::IsPathRooted($StaticHealth.root)) {
      $actualRoot = [IO.Path]::GetFullPath($StaticHealth.root).TrimEnd('\','/')
      $expectedRoot = [IO.Path]::GetFullPath($RepoRoot).TrimEnd('\','/')
      $comparison = if ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
      $rootMatches = [string]::Equals($actualRoot,$expectedRoot,$comparison)
    }
  } catch { $rootMatches = $false }
  if ($HermesLaunchFailed) { $reason = 'SYNC_HERMES_START_FAILED' }
  elseif ($pausedLines.Count -gt 0) { $reason = 'SYNC_STARTUP_ATTENTION' }
  elseif ($Commit -cnotmatch '^[a-f0-9]{40}$' -or $StaticSourceHash -cnotmatch '^[a-f0-9]{16}$') { $reason = 'SYNC_SOURCE_UNVERIFIED' }
  elseif (-not $StaticHealth -or $StaticHealth.ok -isnot [bool] -or -not $StaticHealth.ok -or $StaticHealth.service -cne 'phantomforce-admin-static') { $reason = 'SYNC_STATIC_UNAVAILABLE' }
  elseif (-not $rootMatches) { $reason = 'SYNC_STATIC_ROOT' }
  elseif ($StaticHealth.source_hash -cne $StaticSourceHash) { $reason = 'SYNC_STATIC_SOURCE' }
  elseif ($SkipHermes) { $reason = 'SYNC_HERMES_SKIPPED' }
  elseif (-not $HermesHealth -or $HermesHealth.ok -isnot [bool] -or -not $HermesHealth.ok -or $HermesHealth.service -cne 'phantomforce-server') { $reason = 'SYNC_HERMES_UNAVAILABLE' }
  elseif (-not (Test-HermesRuntimeAligned -Health $HermesHealth -Commit $Commit -ContractsSourceHash $ContractsSourceHash)) { $reason = 'SYNC_HERMES_ALIGNMENT' }
  elseif ($HermesHealth.workforceStartupReady -isnot [bool] -or -not $HermesHealth.workforceStartupReady) { $reason = 'SYNC_WORKFORCE_NOT_READY' }
  return [pscustomobject]@{ verified = ($reason -ceq ''); reason = $reason; nativeStartupObservation = $nativeObservation }
}

function Wait-PFAdminSyncReceipt {
  param([string]$RepoRoot,[string]$Commit,[string]$ContractsSourceHash,[string]$StaticSourceHash,
    [int]$Port,[int]$HermesPort,[string[]]$StartupLines = @(),[bool]$HermesLaunchFailed = $false,[switch]$SkipHermes)
  # Loopback only, no redirect, at most four pairs of three-second reads and
  # three half-second waits. Tests replace command boundaries in an isolated
  # PowerShell fixture; production has no transport/health bypass parameter.
  for ($attempt = 0; $attempt -lt 4; $attempt++) {
    $staticHealth = $null; $hermesHealth = $null
    try { $staticHealth = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 3 -MaximumRedirection 0 -ErrorAction Stop } catch {}
    if (-not $SkipHermes) { try { $hermesHealth = Invoke-RestMethod -Uri "http://127.0.0.1:$HermesPort/health" -TimeoutSec 3 -MaximumRedirection 0 -ErrorAction Stop } catch {} }
    $receipt = Test-PFAdminSyncReceipt -StaticHealth $staticHealth -HermesHealth $hermesHealth -RepoRoot $RepoRoot -Commit $Commit -ContractsSourceHash $ContractsSourceHash -StaticSourceHash $StaticSourceHash -StartupLines $StartupLines -HermesLaunchFailed $HermesLaunchFailed -SkipHermes:$SkipHermes
    if ($receipt.verified -or $receipt.reason -in @('SYNC_HERMES_START_FAILED','SYNC_STARTUP_ATTENTION','SYNC_HERMES_SKIPPED')) { return $receipt }
    if ($attempt -lt 3) { Start-Sleep -Milliseconds 500 }
  }
  return $receipt
}
