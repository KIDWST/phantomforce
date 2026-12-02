param(
  [string]$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path,
  [int]$Port = 5177,
  [int]$HermesPort = 5190,
  [switch]$RestartServer,
  [switch]$SkipHermes
)

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "hermes-runtime-state.ps1")

# Retired watchers can retain their original -RepoRoot for days. They must not
# reclaim production ports from an editing checkout after a successful release.
if ($Port -eq 5177 -and [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
  $canonicalLiveRoot = (Resolve-Path -LiteralPath "G:\Codex\Documents\Codex\deployments\phantomforce-live").Path
  $requestedLiveRoot = (Resolve-Path -LiteralPath $RepoRoot).Path
  if ($requestedLiveRoot -ne $canonicalLiveRoot) {
    Write-Warning "Redirecting retired live updater to the dedicated deployment checkout."
    $canonicalSync = Join-Path $canonicalLiveRoot "ops\admin-live\Sync-AdminMain.ps1"
    & $canonicalSync -RepoRoot $canonicalLiveRoot -Port $Port -HermesPort $HermesPort -RestartServer:$RestartServer -SkipHermes:$SkipHermes
    return
  }
}

function Invoke-Git {
  param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Args)
  $output = & git -C $RepoRoot @Args 2>&1
  if ($LASTEXITCODE -ne 0) {
    throw "git $($Args -join ' ') failed: $output"
  }
  if ($null -eq $output) {
    return ""
  }
  return ($output -join "`n")
}

function Write-Manifest {
  param(
    [string]$Commit,
    [string]$Branch,
    [ValidateSet("ok", "blocked")][string]$Status = "ok",
    [string]$Reason = "",
    [ValidateSet('not_observed','launcher_reported_partial','launcher_reported_ready','launcher_reported_attention')][string]$StartupObservation = 'not_observed'
  )
  $manifestPath = Join-Path $RepoRoot "app\.phantomforce-sync.json"
  $attemptedAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  $syncedAt = $attemptedAt
  if ($Status -eq "blocked" -and (Test-Path -LiteralPath $manifestPath)) {
    try {
      $previous = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
      if ($previous.synced_at) { $syncedAt = [string]$previous.synced_at }
    } catch {}
  }
  $payload = [ordered]@{
    source = (Join-Path $RepoRoot "app")
    live = (Join-Path $RepoRoot "app")
    branch = $Branch
    commit = $Commit
    synced_at = $syncedAt
    attempted_at = $attemptedAt
    sync_status = "ok"
    sync_reason = ""
    served_direct = $true
    port = $Port
    verification_scope = "local-source-static-api-workforce"
    native_startup_observation = $StartupObservation
  }
  if ($Status -eq "blocked") {
    $payload.sync_status = "blocked"
    $payload.sync_reason = $Reason
  }
  $payload | ConvertTo-Json | Set-Content -LiteralPath $manifestPath -Encoding ascii
}

function Get-ListeningPids {
  param([int]$LocalPort)
  $pattern = "[:.]$LocalPort\s+.*LISTENING\s+(\d+)$"
  netstat -ano | Select-String -Pattern $pattern | ForEach-Object {
    [int]$_.Matches[0].Groups[1].Value
  } | Sort-Object -Unique
}

$RepoRoot = (Resolve-Path $RepoRoot).Path
$stateDir = Join-Path $env:LOCALAPPDATA "PhantomForce\admin-live"
New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
$lockPath = Join-Path $stateDir "sync.lock"
$logPath = Join-Path $stateDir "sync.log"
$lock = [System.IO.File]::Open($lockPath, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
$receipt = $null

function Write-SyncLog {
  param([string]$Line)
  $stamp = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  Add-Content -LiteralPath $logPath -Value "[$stamp] $Line"
}

try {
  $branch = (Invoke-Git rev-parse --abbrev-ref HEAD).Trim()
  if ($branch -ne "main") {
    $summary = "skipped: checkout is on '$branch', not main"
    Write-SyncLog $summary
    Write-Output "PhantomForce admin main $summary."
    return
  }

  $dirty = (Invoke-Git status --porcelain --untracked-files=normal).Trim()
  if ($dirty) {
    $local = (Invoke-Git rev-parse HEAD).Trim()
    $reason = "Git sync paused because the deployment checkout contains tracked or untracked files. Preserve that work in a development worktree or recovery stash, then retry."
    Write-Manifest -Commit $local -Branch $branch -Status "blocked" -Reason $reason

    $uiStarted = $false
    if (@(Get-ListeningPids -LocalPort $Port).Count -eq 0) {
      & (Join-Path $PSScriptRoot "Start-AdminLive.ps1") -RepoRoot $RepoRoot -Port $Port -StopExisting
      $uiStarted = $true
    }

    $hermesStarted = $false
    if (-not $SkipHermes -and @(Get-ListeningPids -LocalPort $HermesPort).Count -eq 0) {
      try {
        & (Join-Path $PSScriptRoot "Start-Hermes.ps1") -RepoRoot $RepoRoot -Port $HermesPort -Commit $local -StopExisting
        $hermesStarted = $true
      } catch {
        Write-SyncLog "Hermes dirty-tree start failed (non-fatal): $($_.Exception.Message)"
      }
    }

    $summary = "skipped git pull: deployment checkout is dirty; local services checked$(if ($uiStarted) { ' (ui started)' } else { '' })$(if ($hermesStarted) { ' (hermes started)' } else { '' })"
    Write-SyncLog $summary
    Write-Output "PhantomForce admin main $summary."
    return
  }

  $local = (Invoke-Git rev-parse HEAD).Trim()
  $gitFetchAvailable = $true
  try {
    Invoke-Git fetch --quiet origin main | Out-Null
  } catch {
    # GitHub/DNS is not a dependency of the live account system. The previous
    # flow exited here, which also skipped the local UI/API health repair and
    # could leave production sign-in down until connectivity returned.
    $gitFetchAvailable = $false
    Write-SyncLog "git sync unavailable; continuing local health repair"
    Write-Warning "Git sync is unavailable; continuing with the current verified checkout and repairing local services."
  }

  if ($gitFetchAvailable) {
    $remote = (Invoke-Git rev-parse origin/main).Trim()
    if ($local -ne $remote) {
      Invoke-Git merge --ff-only origin/main | Out-Null
      $local = (Invoke-Git rev-parse HEAD).Trim()
    }
  }

  # Restart when needed: port empty, explicitly asked, or the RUNNING server's
  # code no longer matches the file on disk (a pull delivered a new server).
  # The server reports its own source fingerprint on /health, so a push to
  # main reaches the live process within one sync cycle — hands-free forever.
  $needRestart = [bool]$RestartServer
  $listeners = @(Get-ListeningPids -LocalPort $Port)
  if ($listeners.Count -eq 0) {
    $needRestart = $true
  } elseif (-not $needRestart) {
    try {
      $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 6
      $serverFile = Join-Path $PSScriptRoot "admin-static-server.mjs"
      $diskHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $serverFile).Hash.Substring(0, 16).ToLower()
      $runningHash = [string]$health.source_hash
      # Identical server code can still be serving a stale sibling checkout.
      $runningRoot = [string]$health.root
      if ($runningHash -ne $diskHash -or $runningRoot -ne $RepoRoot) {
        $busy = 0
        try { $busy = [int]$health.jobs_running } catch { $busy = 0 }
        if ($busy -gt 0) {
          Write-Output "Server code updated but $busy render job(s) in flight; deferring restart to the next sync."
        } else {
          $needRestart = $true
        }
      }
    } catch {
      # a listener that can't answer /health isn't serving — replace it
      $needRestart = $true
    }
  }
  if ($needRestart) {
    & (Join-Path $PSScriptRoot "Start-AdminLive.ps1") -RepoRoot $RepoRoot -Port $Port -StopExisting
  }

  # Hermes (the API on 5190) is the other half. New server routes — Competitor
  # Intelligence, Asset Cloud, PhantomPlay, agent runs — only go live when THIS
  # process restarts. Same pattern: Hermes reports the commit it is running on
  # /health; when a pull delivered a newer commit (or Hermes isn't answering),
  # restart it. The bounded final receipt below reports an unverified API as a
  # failed sync even if static files were already updated.
  $hermesRestarted = $false
  $hermesLaunchFailed = $false
  $hermesStartupLines = @()
  if (-not $SkipHermes) {
    try {
      $needHermesRestart = [bool]$RestartServer
      $hermesListeners = @(Get-ListeningPids -LocalPort $HermesPort)
      if ($hermesListeners.Count -eq 0) {
        $needHermesRestart = $true
      } elseif (-not $needHermesRestart) {
        try {
          $hermesHealth = Invoke-RestMethod -Uri "http://127.0.0.1:$HermesPort/health" -TimeoutSec 6
          $contractsCheck = & node (Join-Path $repoRoot "scripts\ensure-workspace-contracts.mjs") --repo-root $RepoRoot --check
          if ($LASTEXITCODE -ne 0) { throw "Workspace contracts need preparation." }
          $contractsState = $contractsCheck | ConvertFrom-Json
          # Other existing launchers can start this same commit without verifying
          # its generated packages. Repair that runtime too; Start-Hermes prepares
          # contracts before replacing the existing listener.
          if (-not (Test-HermesRuntimeAligned -Health $hermesHealth -Commit $local -ContractsSourceHash ([string]$contractsState.sourceHash))) {
            $needHermesRestart = $true
          }
        } catch {
          $needHermesRestart = $true
        }
      }
      if ($needHermesRestart) {
        # Pin the actual on-disk source again; never relabel another checkout or
        # a changed HEAD with the earlier requested commit.
        if ((Invoke-Git rev-parse HEAD).Trim() -cne $local -or (Invoke-Git status --porcelain --untracked-files=normal).Trim()) { throw 'SYNC_SOURCE_CHANGED' }
        $hermesStartupLines = @(& (Join-Path $PSScriptRoot "Start-Hermes.ps1") -RepoRoot $RepoRoot -Port $HermesPort -Commit $local -StopExisting)
        foreach ($startupLine in $hermesStartupLines) { Write-Output $startupLine }
        $hermesRestarted = $true
      }
    } catch {
      $hermesLaunchFailed = $true
      Write-SyncLog "Hermes restart or source verification requires review; final sync remains unverified"
    }
  }

  # Git completion and launcher return are not activation receipts. Bound the
  # final read-only checks, then recheck source after the reads before publishing
  # success. Native Google/Meta/social readiness is not exposed by health and is
  # never inferred from workforce readiness or configured credentials.
  if ((Invoke-Git rev-parse --abbrev-ref HEAD).Trim() -cne 'main' -or (Invoke-Git rev-parse HEAD).Trim() -cne $local -or (Invoke-Git status --porcelain --untracked-files=normal).Trim()) { throw 'SYNC_SOURCE_CHANGED' }
  $staticSourceHash = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $PSScriptRoot 'admin-static-server.mjs')).Hash.Substring(0,16).ToLowerInvariant()
  $expectedContractsHash = ''
  if (-not $SkipHermes) {
    $finalContractsText = & node (Join-Path $RepoRoot 'scripts\ensure-workspace-contracts.mjs') --repo-root $RepoRoot --check
    if ($LASTEXITCODE -ne 0) { throw 'SYNC_CONTRACTS_UNVERIFIED' }
    try { $expectedContractsHash = [string](($finalContractsText | ConvertFrom-Json).sourceHash) } catch { throw 'SYNC_CONTRACTS_UNVERIFIED' }
    if ($expectedContractsHash -cnotmatch '^[a-f0-9]{64}$') { throw 'SYNC_CONTRACTS_UNVERIFIED' }
  }
  $receipt = Wait-PFAdminSyncReceipt -RepoRoot $RepoRoot -Commit $local -ContractsSourceHash $expectedContractsHash -StaticSourceHash $staticSourceHash -Port $Port -HermesPort $HermesPort -StartupLines $hermesStartupLines -HermesLaunchFailed $hermesLaunchFailed -SkipHermes:$SkipHermes
  if (-not $SkipHermes) {
    $currentContractsText = & node (Join-Path $RepoRoot 'scripts\ensure-workspace-contracts.mjs') --repo-root $RepoRoot --check
    if ($LASTEXITCODE -ne 0) { throw 'SYNC_CONTRACTS_UNVERIFIED' }
    try { $currentContractsHash = [string](($currentContractsText | ConvertFrom-Json).sourceHash) } catch { throw 'SYNC_CONTRACTS_UNVERIFIED' }
    if ($currentContractsHash -cne $expectedContractsHash) { throw 'SYNC_CONTRACTS_UNVERIFIED' }
  }
  if ((Invoke-Git rev-parse --abbrev-ref HEAD).Trim() -cne 'main' -or (Invoke-Git rev-parse HEAD).Trim() -cne $local -or (Invoke-Git status --porcelain --untracked-files=normal).Trim() -or
    (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $PSScriptRoot 'admin-static-server.mjs')).Hash.Substring(0,16).ToLowerInvariant() -cne $staticSourceHash) { throw 'SYNC_SOURCE_CHANGED' }
  if ($SkipHermes -and $receipt.reason -ceq 'SYNC_HERMES_SKIPPED') {
    Write-Manifest -Commit $local -Branch $branch -Status 'blocked' -Reason 'API verification was explicitly skipped; only local static source was verified.'
    $summary = "UI verified at $($local.Substring(0,7)); API verification skipped"
    Write-SyncLog $summary; Write-Output "PhantomForce admin main $summary."; return
  }
  if (-not $receipt.verified) { throw $receipt.reason }
  Write-Manifest -Commit $local -Branch $branch -StartupObservation $receipt.nativeStartupObservation
  $summary = if ($gitFetchAvailable) { "synced and verified at $($local.Substring(0, 7)); serving 127.0.0.1:$Port" } else { "local deployment verified at $($local.Substring(0, 7)); remote update unavailable" }
  Write-SyncLog $summary
  Write-Output "PhantomForce admin main $summary"
} catch {
  $code = if ($_.Exception.Message -cmatch '^SYNC_[A-Z_]{1,60}$') { $_.Exception.Message } else { 'SYNC_VERIFICATION_FAILED' }
  if ($local -cmatch '^[a-f0-9]{40}$') { Write-Manifest -Commit $local -Branch $branch -Status 'blocked' -Reason $code -StartupObservation $(if($receipt){$receipt.nativeStartupObservation}else{'not_observed'}) }
  Write-SyncLog "FAILED: $code"
  throw "PhantomForce sync was not verified ($code). Existing private data was not restored or replaced."
} finally {
  $lock.Dispose()
}
