param(
  [string]$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path,
  [string]$AdminUrl = "https://app.phantomforce.online/app/index.html",
  [int]$AdminPort = 5177,
  [int]$HermesPort = 5190,
  [switch]$Strict
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path $RepoRoot).Path

function Section {
  param([string]$Name)
  Write-Host ""
  Write-Host "== $Name ==" -ForegroundColor Cyan
}

function Result {
  param(
    [ValidateSet("OK", "WARN", "FAIL")][string]$State,
    [string]$Message
  )
  $color = switch ($State) {
    "OK" { "Green" }
    "WARN" { "Yellow" }
    default { "Red" }
  }
  Write-Host ("[{0}] {1}" -f $State, $Message) -ForegroundColor $color
  return $State
}

function Git {
  param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Args)
  $output = & git.exe -C $RepoRoot @Args 2>&1
  if ($LASTEXITCODE -ne 0) {
    throw "git $($Args -join ' ') failed: $output"
  }
  if ($null -eq $output) { return "" }
  return ($output -join "`n")
}

function FirstBuildId {
  param([string]$Text)
  $match = [regex]::Match($Text, "phantom-live-[0-9]{8}-[0-9]+")
  if ($match.Success) { return $match.Value }
  return $null
}

function ScheduledTaskXmlText {
  param([string]$TaskName)
  try {
    $taskXml = & schtasks.exe /Query /TN $TaskName /XML 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $taskXml) { return "" }
    return ($taskXml -join "`n")
  } catch {
    return ""
  }
}

$states = New-Object System.Collections.Generic.List[string]

Section "Canonical checkout"
$branch = (Git rev-parse --abbrev-ref HEAD).Trim()
$head = (Git rev-parse HEAD).Trim()
$originHead = (Git rev-parse origin/main).Trim()
$ahead = [int](Git rev-list --count origin/main..HEAD).Trim()
$behind = [int](Git rev-list --count HEAD..origin/main).Trim()
$dirty = (Git status --porcelain).Trim()

$states.Add((Result ($(if ($branch -eq "main") { "OK" } else { "FAIL" })) "Branch: $branch"))
$states.Add((Result ($(if ($head -eq $originHead) { "OK" } elseif ($behind -gt 0) { "FAIL" } else { "WARN" })) "HEAD: $($head.Substring(0, 7)) / origin: $($originHead.Substring(0, 7)) / ahead $ahead / behind $behind"))
$states.Add((Result ($(if ($dirty) { "WARN" } else { "OK" })) ($(if ($dirty) { "Working tree has local changes." } else { "Working tree clean." }))))

Section "Admin sync manifest"
$manifestPath = Join-Path $RepoRoot "app\.phantomforce-sync.json"
if (Test-Path -LiteralPath $manifestPath) {
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  $manifestCommit = [string]$manifest.commit
  $manifestStatus = [string]$manifest.sync_status
  $manifestSource = [string]$manifest.source
  $manifestReason = ""
  if ($manifest.sync_reason) { $manifestReason = " - $($manifest.sync_reason)" }
  $states.Add((Result ($(if ($manifestCommit -eq $head) { "OK" } else { "FAIL" })) "Manifest commit: $($manifestCommit.Substring(0, [Math]::Min(7, $manifestCommit.Length)))"))
  $states.Add((Result ($(if ($manifestStatus -eq "ok") { "OK" } else { "FAIL" })) "Sync status: $manifestStatus$manifestReason"))
  $states.Add((Result ($(if ($manifestSource -like "$RepoRoot*") { "OK" } else { "FAIL" })) "Serving source: $manifestSource"))
} else {
  $states.Add((Result "FAIL" "Missing app\\.phantomforce-sync.json. Run ops\\admin-live\\Sync-AdminMain.ps1."))
}

Section "Build IDs"
$indexPath = Join-Path $RepoRoot "app\index.html"
$localIndex = Get-Content -LiteralPath $indexPath -Raw
$localBuild = FirstBuildId $localIndex
$states.Add((Result ($(if ($localBuild) { "OK" } else { "FAIL" })) "Local app/index.html build: $localBuild"))
try {
  $liveHtml = (Invoke-WebRequest -UseBasicParsing -Uri $AdminUrl -TimeoutSec 20).Content
  $liveBuild = FirstBuildId $liveHtml
  $states.Add((Result ($(if ($liveBuild -eq $localBuild) { "OK" } else { "FAIL" })) "Live admin build: $liveBuild"))
} catch {
  $states.Add((Result "WARN" "Could not fetch $AdminUrl - $($_.Exception.Message)"))
}

Section "Running services"
try {
  $uiHealth = Invoke-RestMethod -Uri "http://127.0.0.1:$AdminPort/health" -TimeoutSec 8
  $uiRoot = [string]$uiHealth.root
  if (-not $uiRoot) { $uiRoot = [string]$uiHealth.repo_root }
  $uiRootResolved = if ($uiRoot) { [System.IO.Path]::GetFullPath($uiRoot).TrimEnd('\', '/') } else { "" }
  $expectedRoot = [System.IO.Path]::GetFullPath($RepoRoot).TrimEnd('\', '/')
  $states.Add((Result ($(if ($uiRootResolved -and $uiRootResolved -eq $expectedRoot) { "OK" } elseif ($uiRoot) { "FAIL" } else { "WARN" })) "Admin static root: $uiRoot"))
} catch {
  $states.Add((Result "WARN" "Admin static server on $AdminPort did not answer /health."))
}
try {
  $hermesHealth = Invoke-RestMethod -Uri "http://127.0.0.1:$HermesPort/health" -TimeoutSec 8
  $hermesCommit = [string]$hermesHealth.commit
  $states.Add((Result ($(if ($hermesCommit -eq $head) { "OK" } elseif ($hermesCommit) { "FAIL" } else { "WARN" })) "Hermes commit: $hermesCommit"))
  try {
    $contractsCheck = & node (Join-Path $RepoRoot "scripts\ensure-workspace-contracts.mjs") --repo-root $RepoRoot --check 2>&1
    if ($LASTEXITCODE -ne 0) { throw "Contracts check failed." }
    $contractsState = $contractsCheck | ConvertFrom-Json
    $contractsMatch = [string]$hermesHealth.contractsSourceHash -eq [string]$contractsState.sourceHash
    $states.Add((Result ($(if ($contractsMatch) { "OK" } else { "FAIL" })) "Hermes contracts match current verified workspace build: $contractsMatch"))
  } catch {
    $states.Add((Result "FAIL" "Workspace contracts are stale or resolve outside this checkout."))
  }
} catch {
  $states.Add((Result "WARN" "Hermes/backend on $HermesPort did not answer /health."))
}

Section "Resurrection guard"
$canonicalNeedles = @(
  $RepoRoot,
  ($RepoRoot -replace '\\', '/')
)
$canonicalPatterns = @($canonicalNeedles | ForEach-Object {
  [regex]::Escape($_) + '(?=$|[\\/''"\s,;)])'
})
$helperPaths = @(
  (Join-Path $env:USERPROFILE "Documents\PhantomForce-Infrastructure\windows-host-pangolin-ai\Start-PhantomForce-RemoteStack.ps1"),
  (Join-Path $env:USERPROFILE "Documents\PhantomForce-Infrastructure\windows-host-pangolin-ai\ecosystem.config.js")
)
$badHelpers = @()
foreach ($helperPath in $helperPaths) {
  if (-not (Test-Path -LiteralPath $helperPath)) { continue }
  $helperText = Get-Content -LiteralPath $helperPath -Raw
  $pointsAtCanonical = $false
  foreach ($pattern in $canonicalPatterns) {
    if ($helperText -match $pattern) { $pointsAtCanonical = $true; break }
  }
  if (-not $pointsAtCanonical) { $badHelpers += $helperPath }
}
$states.Add((Result ($(if ($badHelpers.Count -eq 0) { "OK" } else { "FAIL" })) ($(if ($badHelpers.Count -eq 0) { "Scheduled helpers and watchdog configs point at the canonical deployment." } else { "Non-canonical helpers: $($badHelpers -join ', ')" }))))

$repoOverride = [Environment]::GetEnvironmentVariable("PHANTOMFORCE_DASHBOARD_REPO", "User")
$overrideOk = [string]::IsNullOrWhiteSpace($repoOverride) -or ((Resolve-Path -LiteralPath $repoOverride -ErrorAction SilentlyContinue).Path -eq $RepoRoot)
$states.Add((Result ($(if ($overrideOk) { "OK" } else { "FAIL" })) ($(if ($overrideOk) { "Dashboard repository environment override is empty or canonical." } else { "PHANTOMFORCE_DASHBOARD_REPO points at $repoOverride" }))))

$combinedLauncher = Join-Path $env:LOCALAPPDATA "PhantomForce\admin-live\Run-AdminMainSync.ps1"
$combinedTaskXml = ScheduledTaskXmlText -TaskName "PhantomForce Admin Main Sync"
$combinedTaskEnabled = $combinedTaskXml -and $combinedTaskXml -notmatch '<Enabled>\s*false\s*</Enabled>'
$combinedTaskOk = $combinedTaskEnabled -and
  $combinedTaskXml.Contains($combinedLauncher) -and
  $combinedTaskXml -match '<LogonTrigger>' -and
  $combinedTaskXml -match '<Interval>PT5M</Interval>' -and
  $combinedTaskXml -match '<Hidden>true</Hidden>'

$fallbackPath = Join-Path $env:LOCALAPPDATA "PhantomForce\admin-live\start-admin-live-watch.vbs"
$fallbackWatch = (Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "PhantomForceAdminLiveSync" -ErrorAction SilentlyContinue).PhantomForceAdminLiveSync
$fallbackBody = if (Test-Path -LiteralPath $fallbackPath) { Get-Content -Raw -LiteralPath $fallbackPath } else { "" }
$fallbackActive = -not [string]::IsNullOrWhiteSpace($fallbackWatch)
$expectedWatchScript = Join-Path $RepoRoot "ops\admin-live\Watch-AdminMain.ps1"
$fallbackOk = $fallbackActive -and $fallbackWatch.Contains($fallbackPath) -and $fallbackBody.Contains($expectedWatchScript)
$combinedCoverage = $combinedTaskOk -or $fallbackOk

$startupTaskSpecs = @(
  @{ Name = "PhantomForce Admin Live Server"; Launcher = (Join-Path $env:LOCALAPPDATA "PhantomForce\admin-live\run-admin-live-start.vbs") },
  @{ Name = "PhantomForce Hermes API"; Launcher = (Join-Path $env:LOCALAPPDATA "PhantomForce\admin-live\run-hermes-start.vbs") }
)
foreach ($taskSpec in $startupTaskSpecs) {
  $taskXml = ScheduledTaskXmlText -TaskName $taskSpec.Name
  $taskEnabled = $taskXml -and $taskXml -notmatch '<Enabled>\s*false\s*</Enabled>'
  $taskOk = $taskEnabled -and
    $taskXml.Contains($taskSpec.Launcher) -and
    $taskXml -match '<LogonTrigger>' -and
    $taskXml -match '<Hidden>true</Hidden>'
  $covered = $taskOk -or $combinedCoverage
  $states.Add((Result ($(if ($covered) { "OK" } else { "FAIL" })) ($(if ($taskOk) { "$($taskSpec.Name) is hidden, canonical, and starts at login." } elseif ($combinedTaskOk) { "$($taskSpec.Name) is covered by the hidden login + hourly self-repair task." } elseif ($fallbackOk) { "$($taskSpec.Name) is covered by the hidden login + hourly watcher." } else { "$($taskSpec.Name) has no valid startup repair path." }))))
}

$fallbackStateOk = (-not $fallbackActive) -or $fallbackOk
$states.Add((Result ($(if ($fallbackStateOk) { "OK" } else { "FAIL" })) ($(if (-not $fallbackActive) { "Fallback watcher is not needed." } elseif ($fallbackOk) { "Fallback login/hourly watcher is canonical." } else { "Fallback watcher is present but invalid." }))))

$badProcesses = @()
$processInspectionTimedOut = $false
$processInspectionFailed = $false
$processInspectionJob = $null
try {
  # Win32_Process can block indefinitely when the Windows management provider is
  # unhealthy. Keep this deep diagnostic bounded so the remaining source checks
  # still run and the caller receives an honest warning instead of a hung shell.
  $processInspectionJob = Start-Job -ScriptBlock {
    Get-CimInstance Win32_Process | Where-Object {
      $_.CommandLine -and ($_.CommandLine -match 'Watch-AdminMain')
    } | Select-Object ProcessId, Name, CommandLine
  }

  $completedProcessInspection = Wait-Job -Job $processInspectionJob -Timeout 15
  if ($completedProcessInspection) {
    $serviceProcesses = @(Receive-Job -Job $processInspectionJob -ErrorAction Stop)
    foreach ($serviceProcess in $serviceProcesses) {
      if ($serviceProcess.ProcessId -ne $PID -and -not $serviceProcess.CommandLine.Contains($expectedWatchScript)) {
        $badProcesses += "$($serviceProcess.Name):$($serviceProcess.ProcessId)"
      }
    }
  } else {
    $processInspectionTimedOut = $true
    Stop-Job -Job $processInspectionJob -ErrorAction SilentlyContinue
  }
} catch {
  $processInspectionFailed = $true
} finally {
  if ($processInspectionJob) {
    Remove-Job -Job $processInspectionJob -Force -ErrorAction SilentlyContinue
  }
}

if ($processInspectionTimedOut) {
  $states.Add((Result "WARN" "Windows process inventory did not answer within 15 seconds; canonical startup configuration and active service roots were still verified."))
} elseif ($processInspectionFailed) {
  $states.Add((Result "WARN" "Could not inspect watcher process command lines; canonical startup configuration and active service roots were still verified."))
} else {
  $states.Add((Result ($(if ($badProcesses.Count -eq 0) { "OK" } else { "FAIL" })) ($(if ($badProcesses.Count -eq 0) { "No stale admin watcher process can reclaim the live ports." } else { "Non-canonical live processes: $($badProcesses -join ', ')" }))))
}

Section "Change memory guard"
$guardPath = Join-Path $RepoRoot "scripts\guard-change-memory.mjs"
if (Test-Path -LiteralPath $guardPath) {
  $guardOutput = & node.exe $guardPath --repo-root $RepoRoot --live --admin-port $AdminPort --hermes-port $HermesPort 2>&1
  $guardExit = $LASTEXITCODE
  $guardSummary = (($guardOutput | ForEach-Object { [string]$_ }) -join " ")
  if ([string]::IsNullOrWhiteSpace($guardSummary)) { $guardSummary = "no output" }
  if ($guardSummary.Length -gt 260) { $guardSummary = $guardSummary.Substring(0, 260) }
  $states.Add((Result ($(if ($guardExit -eq 0) { "OK" } else { "FAIL" })) $guardSummary))
} else {
  $states.Add((Result "FAIL" "Missing scripts\\guard-change-memory.mjs. Accepted/rejected owner decisions are not protected."))
}

Section "Sidebar guardrail"
$customization = Get-Content -LiteralPath (Join-Path $RepoRoot "app\js\customization.js") -Raw
$main = Get-Content -LiteralPath (Join-Path $RepoRoot "app\js\main.js") -Raw
$index = Get-Content -LiteralPath (Join-Path $RepoRoot "app\index.html") -Raw
$states.Add((Result ($(if ($customization -match 'STRUCTURAL_NAV_MODULES = new Set\(\["memory", "settings", "developer", "vacation"\]\)' -and $customization -match 'navZone: "bottom"') { "OK" } else { "FAIL" })) "Customization cannot move Settings / Developer / Away Mode out of the bottom utility zone."))
$states.Add((Result ($(if ($index -match 'data-nav-bottom' -and $main -match 'navZone: "bottom"' -and $main -match 'data-nav-bottom') { "OK" } else { "FAIL" })) "Main shell renders a dedicated bottom sidebar nav."))

Section "Other worktrees that can fool agents"
$worktrees = @()
$current = $null
git.exe -C $RepoRoot worktree list --porcelain | ForEach-Object {
  if ($_ -like "worktree *") {
    if ($current) { $worktrees += $current }
    $current = [ordered]@{ Path = $_.Substring(9) }
  } elseif ($_ -like "branch *" -and $current) {
    $current.Branch = $_.Substring(7) -replace '^refs/heads/', ''
  } elseif ($_ -like "HEAD *" -and $current) {
    $current.Head = $_.Substring(5)
  }
}
if ($current) { $worktrees += $current }

foreach ($wt in $worktrees) {
  $path = [string]$wt.Path
  if (-not (Test-Path -LiteralPath (Join-Path $path ".git"))) { continue }
  $resolvedWorktree = (Resolve-Path -LiteralPath $path).Path
  try {
    $wtAhead = (& git.exe -C $resolvedWorktree rev-list --count origin/main..HEAD 2>$null)
    if ($LASTEXITCODE -ne 0) { throw "Worktree Git metadata is unavailable." }
    $wtBehind = (& git.exe -C $resolvedWorktree rev-list --count HEAD..origin/main 2>$null)
    if ($LASTEXITCODE -ne 0) { throw "Worktree Git metadata is unavailable." }
    $wtDirty = (& git.exe -C $resolvedWorktree status --porcelain)
    if ($LASTEXITCODE -ne 0) { throw "Worktree Git metadata is unavailable." }
    if ($resolvedWorktree -ne $RepoRoot -and (($wtAhead -and [int]$wtAhead -gt 0) -or ($wtBehind -and [int]$wtBehind -gt 20) -or $wtDirty)) {
      $states.Add((Result "WARN" "$path [$($wt.Branch)] ahead $wtAhead / behind $wtBehind / dirty $(if ($wtDirty) { "yes" } else { "no" })"))
    }
  } catch {
    $states.Add((Result "WARN" "$path [$($wt.Branch)] could not be inspected; stale Git metadata."))
  }
}

Section "Verdict"
if ($states -contains "FAIL") {
  Result "FAIL" "Live admin source is not fully aligned. Do not claim changes are live until this is fixed."
  if ($Strict) { exit 1 }
} elseif ($states -contains "WARN") {
  Result "WARN" "Live admin is usable, but there are stale sibling worktrees or service warnings that can mislead agents."
  if ($Strict) { exit 2 }
} else {
  Result "OK" "Live admin source, sync manifest, services, and build IDs agree."
}
