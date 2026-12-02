param(
  [string]$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path,
  [int]$Port = 5177,
  [int]$HermesPort = 5190,
  [switch]$RestartServer,
  [switch]$SkipHermes
)

$ErrorActionPreference = "Stop"
# Capture the AST PowerShell actually loaded. Rereading this file later cannot
# identify a stale invocation whose checkout changed before lock acquisition.
$loadedSyncBlock = $MyInvocation.MyCommand.ScriptBlock
if (-not $loadedSyncBlock -and $MyInvocation.MyCommand -is [scriptblock]) { $loadedSyncBlock = $MyInvocation.MyCommand }
$loadedSyncExtent = if ($loadedSyncBlock) { $loadedSyncBlock.Ast.Extent.Text } else { $null }
$loadedSyncFile = if ($loadedSyncBlock) { $loadedSyncBlock.Ast.Extent.File } else { $null }

# Retired watchers can retain their original -RepoRoot for days. They must not
# reclaim production ports from an editing checkout after a successful release.
if ($Port -eq 5177 -and [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
  $canonicalLiveRoot = (Resolve-Path -LiteralPath "G:\Codex\Documents\Codex\deployments\phantomforce-live").Path
  $requestedLiveRoot = (Resolve-Path -LiteralPath $RepoRoot).Path
  $executingLiveRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
  if ($requestedLiveRoot -ne $canonicalLiveRoot -or $executingLiveRoot -ne $canonicalLiveRoot) {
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

function ConvertTo-PFSyncSourceText([string]$Text) { return $Text.TrimStart([char]0xfeff).Replace("`r`n","`n").TrimEnd([char]10) }
function Open-PFSyncSource([string]$Path) {
  $file = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
  if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file.Length -gt 262144) { throw 'SYNC_SOURCE_CHANGED' }
  $stream = [IO.File]::Open($file.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  try {
    $buffer = [byte[]]::new(262145); $length = 0
    while ($length -lt $buffer.Length) { $read = $stream.Read($buffer,$length,$buffer.Length-$length); if ($read -eq 0) { break }; $length += $read }
    if ($length -gt 262144) { throw 'SYNC_SOURCE_CHANGED' }
    return [pscustomobject]@{ path=$file.FullName;stream=$stream;text=([Text.UTF8Encoding]::new($false,$true)).GetString($buffer,0,$length) }
  } catch { $stream.Dispose(); throw }
}

function Get-PFAdminStaticSourceHash {
  # This command must also work in a fresh Node -> Windows PowerShell5 child
  # where the optional Get-FileHash command is unavailable. Hash exact bytes of
  # the fixed public static source; do not change module paths or imports.
  $hash = [Security.Cryptography.SHA256]::Create()
  $stream = $null
  try {
    $stream = [IO.File]::OpenRead((Join-Path $PSScriptRoot 'admin-static-server.mjs'))
    return ([BitConverter]::ToString($hash.ComputeHash($stream))).Replace('-','').Substring(0,16).ToLowerInvariant()
  } finally { if ($stream) { $stream.Dispose() }; $hash.Dispose() }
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
$sourceCoherent = $false
$local = $null

function Write-SyncLog {
  param([string]$Line)
  $stamp = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  Add-Content -LiteralPath $logPath -Value "[$stamp] $Line"
}

try {
  # This is the first source admission, under the SAME lock as every updater.
  # Do not import a helper from a different checkout generation or overwrite a
  # newer updater's receipt when this parsed invocation is stale.
  $syncSourcePath = Join-Path $PSScriptRoot 'Sync-AdminMain.ps1'
  $helperSourcePath = Join-Path $PSScriptRoot 'hermes-runtime-state.ps1'
  $syncSnapshot = $null; $helperSnapshot = $null
  try {
    if (-not $loadedSyncExtent -or -not $loadedSyncFile -or
      [IO.Path]::GetFullPath($loadedSyncFile) -ine [IO.Path]::GetFullPath($syncSourcePath) -or
      [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..')).TrimEnd('\','/') -ine $RepoRoot.TrimEnd('\','/')) { throw 'SYNC_SOURCE_CHANGED' }
    $syncSnapshot = Open-PFSyncSource $syncSourcePath; $helperSnapshot = Open-PFSyncSource $helperSourcePath
    # ParseFile uses the SAME host decoder as the executing file (not implicit
    # UTF-8 comparisons against PS5's ANSI-loaded non-BOM script). Git blob OIDs
    # separately prove exact committed bytes with checkout EOL rules applied.
    $tokens = $null; $parseErrors = $null
    $diskAst = [Management.Automation.Language.Parser]::ParseFile($syncSourcePath,[ref]$tokens,[ref]$parseErrors)
    if ($parseErrors -or (ConvertTo-PFSyncSourceText $loadedSyncExtent) -cne (ConvertTo-PFSyncSourceText $diskAst.Extent.Text)) { throw 'SYNC_SOURCE_CHANGED' }
    $coherentHead = (Invoke-Git rev-parse HEAD).Trim()
    if ($coherentHead -cnotmatch '^[a-f0-9]{40}$') { throw 'SYNC_SOURCE_CHANGED' }
    foreach ($relativeSource in @('ops/admin-live/Sync-AdminMain.ps1','ops/admin-live/hermes-runtime-state.ps1')) {
      $committedOid = (Invoke-Git rev-parse ($coherentHead + ':' + $relativeSource)).Trim()
      $diskOid = (Invoke-Git hash-object --path $relativeSource (Join-Path $RepoRoot $relativeSource)).Trim()
      if ($committedOid -cnotmatch '^[a-f0-9]{40}$' -or $diskOid -cne $committedOid) { throw 'SYNC_SOURCE_CHANGED' }
    }
    if ((Invoke-Git rev-parse HEAD).Trim() -cne $coherentHead) { throw 'SYNC_SOURCE_CHANGED' }
    $helperBlock = [scriptblock]::Create($helperSnapshot.text.TrimStart([char]0xfeff))
    $helperFunctions = @($helperBlock.Ast.EndBlock.Statements | Where-Object { $_ -is [Management.Automation.Language.FunctionDefinitionAst] })
    $helperContract = @{
      'Test-HermesRuntimeAligned'=@('Health','Commit','ContractsSourceHash')
      'Test-PFAdminSyncReceipt'=@('StaticHealth','HermesHealth','RepoRoot','Commit','ContractsSourceHash','StaticSourceHash','StartupLines','HermesLaunchFailed','SkipHermes')
      'Wait-PFAdminSyncReceipt'=@('RepoRoot','Commit','ContractsSourceHash','StaticSourceHash','Port','HermesPort','StartupLines','HermesLaunchFailed','SkipHermes')
    }
    foreach ($requiredHelper in $helperContract.Keys) {
      $definition = @($helperFunctions | Where-Object { $_.Name -ieq $requiredHelper })
      if ($definition.Count -ne 1) { throw 'SYNC_SOURCE_CHANGED' }
      $parameters = @(@($definition[0].Parameters)+@($definition[0].Body.ParamBlock.Parameters) | Where-Object { $_ } | ForEach-Object { $_.Name.VariablePath.UserPath })
      foreach ($requiredParameter in $helperContract[$requiredHelper]) { if (@($parameters | Where-Object { $_ -ieq $requiredParameter }).Count -ne 1) { throw 'SYNC_SOURCE_CHANGED' } }
    }
    # Import the verified snapshot, never a second mutable path lookup. Keep its
    # definitions through this invocation's own merge; release source handles
    # before allowing that merge to replace the files.
    . $helperBlock
  } catch { throw 'SYNC_SOURCE_CHANGED' }
  finally { if ($helperSnapshot) { $helperSnapshot.stream.Dispose() }; if ($syncSnapshot) { $syncSnapshot.stream.Dispose() } }
  $sourceCoherent = $true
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
      $diskHash = Get-PFAdminStaticSourceHash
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
  $staticSourceHash = Get-PFAdminStaticSourceHash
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
    (Get-PFAdminStaticSourceHash) -cne $staticSourceHash) { throw 'SYNC_SOURCE_CHANGED' }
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
  if ($sourceCoherent -and $local -cmatch '^[a-f0-9]{40}$') { Write-Manifest -Commit $local -Branch $branch -Status 'blocked' -Reason $code -StartupObservation $(if($receipt){$receipt.nativeStartupObservation}else{'not_observed'}) }
  Write-SyncLog "FAILED: $code"
  throw "PhantomForce sync was not verified ($code). Existing private data was not restored or replaced."
} finally {
  $lock.Dispose()
}
