import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, realpathSync, renameSync, linkSync, truncateSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

// Every repository, bare remote and package below is an owned synthetic OS-temp
// fixture. The live advance CLI, service launchers and real private roots are
// never invoked. No network, provider, credentials or user browser is needed.
const sourceRoot = fileURLToPath(new URL('../', import.meta.url)), temporary = mkdtempSync(path.join(tmpdir(), 'pf-release-checkpoint-'));
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(temporary, 'empty-global-gitconfig'), GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 'Checkpoint fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test', GIT_COMMITTER_NAME: 'Checkpoint fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test' };
writeFileSync(env.GIT_CONFIG_GLOBAL, '');
const removedGitEnvironment = ['GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS', 'GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES'];
const isolatedNames = ['GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_GLOBAL', 'GIT_TERMINAL_PROMPT', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', ...removedGitEnvironment], originalEnvironment = Object.fromEntries(isolatedNames.map(name => [name, process.env[name]]));
for (const name of isolatedNames) { if (env[name] !== undefined && !removedGitEnvironment.includes(name)) process.env[name] = env[name]; else { delete process.env[name]; delete env[name]; } }
let checks = 0;
const check = (condition, label) => { assert.ok(condition, label); checks++; }, equal = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks++; };
function command(repo, args) { const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }); if (result.status !== 0) throw Error('Synthetic git command failed: ' + args[0] + '\n' + result.stderr); return result.stdout.trim(); }
function write(repo, name, content) { const target = path.join(repo, name); mkdirSync(path.dirname(target), { recursive: true }); writeFileSync(target, content); }
function commit(repo, message) { command(repo, ['add', '--all']); command(repo, ['commit', '--quiet', '-m', message]); return command(repo, ['rev-parse', 'HEAD']); }
function repository(label) {
  const where = path.join(temporary, label), remote = path.join(where, 'remote.git'), repo = path.join(where, 'candidate'); mkdirSync(where);
  command(where, ['init', '--quiet', '--bare', '--initial-branch=main', remote]); command(where, ['init', '--quiet', '--initial-branch=main', repo]);
  write(repo, 'README.md', 'Synthetic checkpoint fixture.\n'); commit(repo, 'Initial fixture');
  write(repo, 'app/index.html', '<meta name="phantom-build" content="phantom-live-20261202-276">\n');
  write(repo, 'app/js/intake-workflow-client.js', 'export const statusVersion=2,activityVersion=1;\n');
  write(repo, 'server/src/workforce/work-graph.ts', 'export const retainCurrentReceipts=true;\n');
  write(repo, 'packages/contracts/src/actions.ts', 'export const compatibleActions=["intake.review","intake.task.status"];\n');
  write(repo, 'packages/contracts/package.json', '{"name":"@phantomforce/contracts","version":"0.1.0"}\n');
  write(repo, 'package.json', '{"private":true,"version":"0.0.0"}\n'); write(repo, 'package-lock.json', '{"lockfileVersion":3}\n');
  write(repo, 'scripts/ensure-workspace-contracts.mjs', 'console.log(JSON.stringify({sourceHash:"' + 'c'.repeat(64) + '"}));\n');
  write(repo, 'ops/admin-live/Sync-AdminMain.ps1', '# Prior synthetic sync reporting\n'); const base = commit(repo, 'Verified compatible base');
  // Seed the actual local bare remote before changing its displayed URL. The
  // pure preparation API never contacts canonical GitHub; local remote facts
  // used by admission tests are always queried by this explicit local path.
  command(repo, ['remote', 'add', 'origin', remote]); command(repo, ['push', '--quiet', 'origin', 'main']); command(repo, ['switch', '--quiet', '-c', 'feature/checkpoint-fixture']);
  write(repo, 'ops/admin-live/Sync-AdminMain.ps1', '# Candidate synthetic sync reports only verified readiness\n');
  write(repo, 'ops/admin-live/release-checkpoint.mjs', readFileSync(path.join(sourceRoot, 'ops/admin-live/release-checkpoint.mjs')));
  return { where, repo, remote, base, candidate: commit(repo, 'Truthful sync candidate') };
}
const sha = value => createHash('sha256').update(value).digest('hex');
async function denies(action, label) { let denied = false; try { await action(); } catch { denied = true; } check(denied, label); }

function powershellPublish(api, fixture, name, changed = {}, { heldLock = false } = {}) {
  const where = path.join(temporary, 'publish-' + name), localAppData = path.join(where, 'local-app-data'), state = path.join(localAppData, 'PhantomForce', 'admin-live');
  mkdirSync(state, { recursive: true });
  const lockFile = path.join(state, 'sync.lock'), traceFile = path.join(where, 'trace.jsonl'), sourceFile = path.join(where, 'exact-publish.ps1'), wrapperFile = path.join(where, 'fixture.ps1');
  writeFileSync(lockFile, 'PRESERVE_LOCK_FILE');
  writeFileSync(sourceFile, api.publishScript(fixture.base, fixture.candidate));
  const config = Buffer.from(JSON.stringify({ canonicalRoot: api.CANONICAL_ROOT, canonicalRemote: api.CANONICAL_REMOTE, expected: fixture.base, target: fixture.candidate, traceFile, lockFile, sourceFile, heldLock, ...changed })).toString('base64');
  // The actual production script remains byte-for-byte unchanged. Only the
  // PowerShell git command is intercepted; every unknown invocation throws.
  // All lock I/O is redirected by LOCALAPPDATA to this owned OS-temp fixture.
  writeFileSync(wrapperFile, String.raw`
$ErrorActionPreference='Stop'
$global:fixture=([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${config}')) | ConvertFrom-Json)
$tokens=$null; $parseErrors=$null
[void][System.Management.Automation.Language.Parser]::ParseFile($fixture.sourceFile,[ref]$tokens,[ref]$parseErrors)
if($parseErrors.Count -ne 0){throw 'FIXTURE_PUBLISH_PARSE_FAILED'}
function Record-Fixture([object]$Entry) { [IO.File]::AppendAllText($fixture.traceFile,(ConvertTo-Json -Compress -Depth 6 $Entry)+[Environment]::NewLine) }
function global:git {
  $global:LASTEXITCODE=0
  $invocation=@($args | ForEach-Object {[string]$_})
  Record-Fixture @{kind='git';arguments=$invocation}
  if($invocation.Count -lt 3 -or $invocation[0] -cne '-C' -or $invocation[1] -cne $fixture.canonicalRoot){throw 'FIXTURE_NONCANONICAL_GIT_CALL'}
  $command=$invocation[2..($invocation.Count-1)] -join '|'
  switch -CaseSensitive ($command) {
    'rev-parse|--show-toplevel' {if($fixture.root){return $fixture.root};return $fixture.canonicalRoot}
    'branch|--show-current' {if($fixture.branch){return $fixture.branch};return 'main'}
    'status|--porcelain|--untracked-files=normal' {if($fixture.dirty){return ' M app/index.html'};return ''}
    'remote|get-url|origin' {if($fixture.remote){return $fixture.remote};return $fixture.canonicalRemote}
    'remote|get-url|--all|origin' {if($fixture.remote){return $fixture.remote};return $fixture.canonicalRemote}
    'remote|get-url|--push|--all|origin' {if($fixture.pushRemote){return $fixture.pushRemote};return $fixture.canonicalRemote}
    'rev-parse|HEAD' {if($fixture.head){return $fixture.head};return $fixture.expected}
    'ls-remote|--refs|origin|refs/heads/main' {if($fixture.remoteHead){return ($fixture.remoteHead+[char]9+'refs/heads/main')};return ($fixture.expected+[char]9+'refs/heads/main')}
    'ls-files|-v' {if($fixture.flags){return $fixture.flags};return 'H app/index.html'}
    default {
      if($command -ceq ('rev-parse|'+$fixture.target+'^')) {if($fixture.parent){return $fixture.parent};return $fixture.expected}
      if($command -ceq ('push|origin|'+$fixture.target+':refs/heads/main')) {
        $held=$false; $probe=$null
        try {$probe=[IO.File]::Open($fixture.lockFile,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)}catch{$held=$true}finally{if($probe){$probe.Dispose()}}
        Record-Fixture @{kind='push';held=$held;arguments=$invocation}
        return ''
      }
      throw ('FIXTURE_UNRECOGNIZED_GIT_CALL '+$command)
    }
  }
}
$held=$null
try {
  if($fixture.heldLock){$held=[IO.File]::Open($fixture.lockFile,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)}
  & ([ScriptBlock]::Create([IO.File]::ReadAllText($fixture.sourceFile)))
} finally {if($held){$held.Dispose()}}
`);
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', wrapperFile], { env: { ...env, LOCALAPPDATA: localAppData }, encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 1024 * 1024 });
  const trace = existsSync(traceFile) ? readFileSync(traceFile, 'utf8').trim().split(/\r?\n/u).filter(Boolean).map(line => JSON.parse(line)) : [];
  return { result, trace, pushes: trace.filter(entry => entry.kind === 'push'), lockFile, sourceFile };
}

function powershellNativeGitBoundary(api, fixture, name) {
  for (const target of [fixture.repo, fixture.remote]) { const relative = path.relative(realpathSync(temporary), realpathSync(target)); assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'Native Git pushes are confined to this owned OS-temp fixture'); }
  const where = path.join(temporary, 'native-git-' + name); mkdirSync(where);
  const sourceFile = path.join(where, 'exact-publish.ps1'), wrapperFile = path.join(where, 'native-fixture.ps1'), traceFile = path.join(where, 'result.json'), extractedFile = path.join(where, 'exact-CheckedGit.ps1');
  const publishSource = api.publishScript(fixture.base, fixture.candidate); writeFileSync(sourceFile, publishSource);
  const config = Buffer.from(JSON.stringify({ repo: realpathSync(fixture.repo), remote: realpathSync(fixture.remote), target: fixture.candidate, sourceFile, traceFile, extractedFile })).toString('base64');
  // Extract the production function verbatim with PowerShell's parser. The
  // canonical publisher/lock is tested separately above; this boundary has NO
  // fake git function and invokes the real native executable only in temp Git.
  writeFileSync(wrapperFile, String.raw`
$ErrorActionPreference='Stop'
$fixture=([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${config}')) | ConvertFrom-Json)
$tokens=$null; $parseErrors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile($fixture.sourceFile,[ref]$tokens,[ref]$parseErrors)
if($parseErrors.Count -ne 0){throw 'FIXTURE_PUBLISH_PARSE_FAILED'}
$functions=@($ast.FindAll({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'CheckedGit'},$true))
if($functions.Count -ne 1){throw 'FIXTURE_EXACT_CHECKED_GIT_REQUIRED'}
$functionSource=$functions[0].Extent.Text
[IO.File]::WriteAllText($fixture.extractedFile,$functionSource,(New-Object Text.UTF8Encoding($false)))
Invoke-Expression $functionSource
$repo=$fixture.repo
$record=@{nativeExecutable=(Get-Command git -CommandType Application -ErrorAction Stop).Source;repo=$repo;remote=$fixture.remote;target=$fixture.target}
$exitStatus=1
try {
  $out=CheckedGit @('push',$fixture.remote,($fixture.target+':refs/heads/main'))
  $record.status=$global:LASTEXITCODE; $record.output=[string]$out; $record.outcome='success'; $exitStatus=0
} catch {
  $record.status=$global:LASTEXITCODE; $record.message=$_.Exception.Message; $record.outcome='error'
} finally {
  $record.preference=[string]$ErrorActionPreference
  [IO.File]::WriteAllText($fixture.traceFile,(ConvertTo-Json -Compress -Depth 6 $record))
}
exit $exitStatus
`);
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', wrapperFile], { env, encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 1024 * 1024 });
  const trace = existsSync(traceFile) ? JSON.parse(readFileSync(traceFile, 'utf8')) : null;
  return { result, trace, exactSource: existsSync(extractedFile) && publishSource.includes(readFileSync(extractedFile, 'utf8')) };
}

try {
  const modulePath = path.join(sourceRoot, 'ops/admin-live/release-checkpoint.mjs'); check(existsSync(modulePath), 'Checkpoint toolkit is available');
  const api = await import(pathToFileURL(modulePath).href);
  const retry = { first: { exitCode: 1, timedOut: false, launcherPid: 12345 }, target: 'a'.repeat(40), head: 'a'.repeat(40), remote: 'a'.repeat(40), branch: 'main', dirty: '' };
  equal(api.shouldRetryCurrentSource(retry), true, 'A terminal failed old updater may run the exact new source once');
  for (const [name, changed] of Object.entries({ successful: { first: { ...retry.first, exitCode: 0 } }, timedOut: { first: { ...retry.first, timedOut: true } }, stillRunning: { first: { ...retry.first, exitCode: null } }, missingPid: { first: { ...retry.first, launcherPid: null } }, notStarted: { first: { ...retry.first, exitCode: -1 } }, stringCode: { first: { ...retry.first, exitCode: '1' } }, changedHead: { head: 'b'.repeat(40) }, changedRemote: { remote: 'b'.repeat(40) }, otherBranch: { branch: 'feature/other' }, dirty: { dirty: ' M newer-work' }, unknownClean: { dirty: undefined } })) {
    equal(api.shouldRetryCurrentSource({ ...retry, ...changed }), false, 'Fresh-source retry refuses ' + name + ' without replacing or relaunching anything');
  }
  // API-specific positive chain and negative admission/package checks follow
  // the production toolkit contract; no test-only live override is exposed.
  const fixture = repository('valid'); command(fixture.repo, ['remote', 'set-url', 'origin', api.CANONICAL_REMOTE]);
  const published = powershellPublish(api, fixture, 'positive');
  equal(published.result.status, 0, 'Actual generated PowerShell parses and executes with synthetic git only');
  equal(published.pushes.length, 1, 'Publish performs exactly one normal fast-forward push');
  equal(published.pushes[0].arguments, ['-C', api.CANONICAL_ROOT, 'push', 'origin', fixture.candidate + ':refs/heads/main'], 'Actual push names only the exact prepared target and main');
  equal(published.pushes[0].held, true, 'Existing sync lock is held during the exact push');
  equal(readFileSync(published.lockFile, 'utf8'), 'PRESERVE_LOCK_FILE', 'Successful publish preserves preexisting sync lock bytes');
  const unlockSource = "$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + Buffer.from(published.lockFile).toString('base64') + "'));$f=[IO.File]::Open($p,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$f.Dispose()";
  const unlocked = spawnSync('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(unlockSource, 'utf16le').toString('base64')], { env, encoding: 'utf8', windowsHide: true, timeout: 10000 });
  equal(unlocked.status, 0, 'Publish releases its OS lock before the later Sync invocation');
  const blocked = powershellPublish(api, fixture, 'held-lock', {}, { heldLock: true });
  check(blocked.result.status !== 0 && blocked.pushes.length === 0 && blocked.trace.length === 0, 'A held sync lock blocks before Git admission or push');
  equal(readFileSync(blocked.lockFile, 'utf8'), 'PRESERVE_LOCK_FILE', 'A held lock is never deleted or rewritten');
  const nativeSuccess = repository('native-success'), nativePublished = powershellNativeGitBoundary(api, nativeSuccess, 'positive');
  equal(nativePublished.result.status, 0, 'Actual native Git push with normal stderr succeeds through exact production CheckedGit: ' + JSON.stringify(nativePublished.trace));
  equal(nativePublished.exactSource, true, 'Native positive executes the exact production parser-extracted CheckedGit source');
  equal(command(nativeSuccess.repo, ['ls-remote', nativeSuccess.remote, 'refs/heads/main']).split(/\s/u)[0], nativeSuccess.candidate, 'Native positive really fast-forwards its owned local bare remote to exact C');
  equal([nativePublished.trace.repo, nativePublished.trace.remote, nativePublished.trace.target], [realpathSync(nativeSuccess.repo), realpathSync(nativeSuccess.remote), nativeSuccess.candidate], 'Native boundary uses only its owned exact source/local bare destination/target');
  equal(nativePublished.trace.status, 0, 'Native positive preserves actual zero LASTEXITCODE');
  check(nativePublished.trace.output.includes('To ') && nativePublished.trace.output.includes(' -> main'), 'Production wrapper actually captures normal native Git stderr despite zero exit');
  equal(nativePublished.trace.preference, 'Stop', 'Successful native Git restores the outer strict error preference');
  const nativeRejected = repository('native-rejected'); command(nativeRejected.repo, ['switch', '--quiet', 'main']); write(nativeRejected.repo, 'README.md', 'Independent legitimate remote work\n'); const newerNativeHead = commit(nativeRejected.repo, 'Unrelated local remote advance'); command(nativeRejected.repo, ['push', '--quiet', nativeRejected.remote, 'main']); command(nativeRejected.repo, ['switch', '--quiet', 'feature/checkpoint-fixture']);
  const nativeFailed = powershellNativeGitBoundary(api, nativeRejected, 'nonzero');
  check(nativeFailed.result.status !== 0 && nativeFailed.trace?.message === 'CHECKPOINT_GIT_OPERATION_FAILED', 'A real rejected native Git push remains a terminating checked operation');
  equal(nativeFailed.exactSource, true, 'Native rejection executes the exact production CheckedGit source too');
  check(Number.isInteger(nativeFailed.trace?.status) && nativeFailed.trace.status !== 0, 'Native rejection is based on actual nonzero LASTEXITCODE rather than stderr alone');
  equal(command(nativeRejected.repo, ['ls-remote', nativeRejected.remote, 'refs/heads/main']).split(/\s/u)[0], newerNativeHead, 'Rejected normal native push preserves newer independent local remote work');
  equal(nativeFailed.trace.outcome, 'error', 'Rejected native push never returns a false successful operation');
  equal(nativeFailed.trace.preference, 'Stop', 'Rejected native Git also restores the outer strict error preference');
  for (const [name, changed] of Object.entries({ root: { root: 'C:\\untrusted' }, branch: { branch: 'feature/other' }, dirty: { dirty: true }, remote: { remote: fixture.remote }, pushRemote: { pushRemote: fixture.remote }, multiplePushRemotes: { pushRemote: api.CANONICAL_REMOTE + '\n' + fixture.remote }, head: { head: 'a'.repeat(40) }, remoteHead: { remoteHead: 'b'.repeat(40) }, parent: { parent: 'c'.repeat(40) }, skipped: { flags: 'S app/index.html' }, assumed: { flags: 'h app/index.html' }, unknownFlag: { flags: '? app/index.html' } })) {
    const denied = powershellPublish(api, fixture, name, changed);
    check(denied.result.status !== 0 && denied.pushes.length === 0, 'Actual locked publish refuses ' + name + ' drift before push');
    equal(readFileSync(denied.lockFile, 'utf8'), 'PRESERVE_LOCK_FILE', 'Rejected ' + name + ' preserves its sync lock');
  }
  const baseRelease = await api.inspectRelease(fixture.repo, fixture.base), candidateRelease = await api.inspectRelease(fixture.repo, fixture.candidate);
  equal(candidateRelease.parent, fixture.base, 'Candidate is a real single-parent child of its verified base'); check(baseRelease.parent, 'Base fixture has a genuine historical parent');
  equal(await api.protectedTreeHash(fixture.repo, fixture.base), await api.protectedTreeHash(fixture.repo, fixture.candidate), 'Candidate preserves all compatible application/kernel bytes');
  const outputDirectory = path.join(fixture.where, 'prepared-package'), prepared = await api.preparePackage({ repoRoot: fixture.repo, baseCommit: fixture.base, candidateCommit: fixture.candidate, outputDirectory });
  const manifest = prepared.manifest; equal(prepared.manifestSha256, sha(readFileSync(path.join(outputDirectory, 'manifest.json'))), 'Prepared manifest has an external exact-byte pin');
  equal(manifest.base.commit, fixture.base, 'Prepared base is exact'); equal(manifest.candidate.commit, fixture.candidate, 'Prepared candidate is exact'); equal(manifest.rollback.tree, manifest.base.tree, 'Rollback is the complete original compatible tree'); equal(manifest.return.tree, manifest.candidate.tree, 'Return is the complete candidate tree');
  await api.validateReleaseChain(fixture.repo, manifest); checks++;
  await api.readPackage(outputDirectory, prepared.manifestSha256, { repoRoot: fixture.repo }); checks++;
  const staticHash = '1'.repeat(16), ui = { ok: true, service: 'phantomforce-admin-static', root: api.CANONICAL_ROOT, source_hash: staticHash }, runtime = { ok: true, service: 'phantomforce-server', commit: fixture.base, contractsSourceHash: manifest.contractsSourceHash, workforceStartupReady: true }, sync = { commit: fixture.base, branch: 'main', sync_status: 'ok', served_direct: true, source: path.join(api.CANONICAL_ROOT, 'app'), live: path.join(api.CANONICAL_ROOT, 'app') };
  const receipts = { repo: api.CANONICAL_ROOT, manifest, expected: fixture.base, ui, api: runtime, sync, staticHash };
  equal(api.assertRuntimeReceipts(receipts), true, 'Production normal receipt validator admits exact healthy source/contracts/startup/sync evidence');
  for (const [name, altered] of [
    ['unavailable API', { api: undefined }], ['API unhealthy', { api: { ...runtime, ok: false } }], ['wrong API service', { api: { ...runtime, service: 'another-service' } }], ['old API commit', { api: { ...runtime, commit: 'a'.repeat(40) } }], ['wrong contracts', { api: { ...runtime, contractsSourceHash: 'b'.repeat(64) } }], ['workforce not ready', { api: { ...runtime, workforceStartupReady: false } }],
    ['missing static', { ui: undefined }], ['unhealthy static', { ui: { ...ui, ok: false } }], ['wrong static service', { ui: { ...ui, service: 'another-service' } }], ['unknown static root', { ui: { ...ui, root: fixture.repo } }], ['changed static code', { ui: { ...ui, source_hash: '2'.repeat(16) } }],
    ['stale sync commit', { sync: { ...sync, commit: 'd'.repeat(40) } }], ['sync feature branch', { sync: { ...sync, branch: 'feature/other' } }], ['unverified sync', { sync: { ...sync, sync_status: 'attention' } }], ['copied sync', { sync: { ...sync, served_direct: false } }], ['wrong sync source', { sync: { ...sync, source: path.join(fixture.repo, 'app') } }], ['wrong sync live root', { sync: { ...sync, live: path.join(fixture.repo, 'app') } }],
  ]) await denies(() => api.assertRuntimeReceipts({ ...receipts, ...altered }), 'Production normal receipt validator rejects ' + name);
  const legacySync = { ...sync, commit: manifest.rollback.commit, sync_status: 'blocked', sync_reason: 'SYNC_VERIFICATION_FAILED', verification_scope: 'local-source-static-api-workforce', native_startup_observation: 'not_observed' };
  const returning = { ...receipts, expected: manifest.rollback.commit, api: { ...runtime, commit: manifest.rollback.commit }, sync: legacySync, preReturn: true };
  equal(api.assertRuntimeReceipts(returning), true, 'An exact healthy prior rollback can return to the fix while its legacy generic sync receipt remains blocked');
  equal(legacySync.sync_status, 'blocked', 'Pre-return verification never rewrites the prior blocked receipt to green');
  await denies(() => api.assertRuntimeReceipts({ ...returning, preReturn: false }), 'Normal and post-deployment checks still require an actual fresh ok receipt');
  for (const phase of ['candidate', 'return']) await denies(() => api.assertRuntimeReceipts({ ...returning, expected: manifest[phase].commit, api: { ...runtime, commit: manifest[phase].commit }, sync: { ...legacySync, commit: manifest[phase].commit } }), 'The pre-return exception cannot admit a blocked ' + phase + ' target or its postcondition');
  for (const reason of ['SYNC_WORKFORCE_NOT_READY', 'SYNC_STARTUP_ATTENTION', 'SYNC_HERMES_START_FAILED', 'SYNC_HERMES_ALIGNMENT', 'SYNC_SOURCE_CHANGED', 'SYNC_CONTRACTS_UNVERIFIED', '', undefined]) await denies(() => api.assertRuntimeReceipts({ ...returning, sync: { ...legacySync, sync_reason: reason } }), 'A legacy-return exception cannot waive explicit or missing reason ' + String(reason));
  for (const [name, altered] of [
    ['wrong commit', { sync: { ...legacySync, commit: manifest.base.commit } }], ['wrong branch', { sync: { ...legacySync, branch: 'feature/other' } }], ['copied source', { sync: { ...legacySync, served_direct: false } }], ['wrong source', { sync: { ...legacySync, source: fixture.repo } }], ['wrong live root', { sync: { ...legacySync, live: fixture.repo } }], ['unknown verification scope', { sync: { ...legacySync, verification_scope: undefined } }], ['launcher attention', { sync: { ...legacySync, native_startup_observation: 'launcher_reported_attention' } }], ['malformed observation', { sync: { ...legacySync, native_startup_observation: null } }],
    ['workforce paused', { api: { ...returning.api, workforceStartupReady: false } }], ['API unavailable', { api: undefined }], ['API old commit', { api: runtime }], ['contracts changed', { api: { ...returning.api, contractsSourceHash: 'e'.repeat(64) } }], ['static source changed', { ui: { ...ui, source_hash: '3'.repeat(16) } }], ['static root changed', { ui: { ...ui, root: fixture.repo } }],
  ]) await denies(() => api.assertRuntimeReceipts({ ...returning, ...altered }), 'Prior legacy blockage does not waive ' + name);
  equal(api.assertRollbackStaticReceipt({ repo: api.CANONICAL_ROOT, ui, staticHash }), true, 'Degraded rollback static receipt accepts proven unchanged static identity without requiring an available API');
  for (const [name, badUi] of [['unavailable', undefined], ['unhealthy', { ...ui, ok: false }], ['wrong service', { ...ui, service: 'another-service' }], ['unknown root', { ...ui, root: fixture.repo }], ['changed source', { ...ui, source_hash: '2'.repeat(16) }]]) await denies(() => api.assertRollbackStaticReceipt({ repo: api.CANONICAL_ROOT, ui: badUi, staticHash }), 'Degraded rollback does not waive ' + name + ' static identity');
  const preflight = { repo_root: api.CANONICAL_ROOT, branch: 'main', head: fixture.base, origin: api.CANONICAL_REMOTE, ahead: 0, behind: 0, working_tree_clean: true, changed_paths: [], valid: true, endpoints: [{ uri: 'http://127.0.0.1:5177/health', required: true, ok: true }, { uri: 'http://127.0.0.1:5190/health', required: true, ok: true }, { uri: 'https://fixture.invalid/optional', required: false, ok: false }] };
  const preflightInput = { result: preflight, status: 0, phase: 'candidate', repo: api.CANONICAL_ROOT, expected: fixture.base };
  equal(api.assertPreflight(preflightInput), 'verified', 'Actual preflight validator requires exact clean/aligned source and both required endpoints');
  equal(api.assertPreflight({ ...preflightInput, result: { ...preflight, changed_paths: {} } }), 'verified', 'Actual PowerShell 5 empty-object changed_paths is admitted only alongside explicit clean source facts');
  for (const [name, changed] of [['nonempty object', { changed_paths: { path: 'app/index.html' } }], ['null', { changed_paths: null }], ['empty object without explicit clean state', { changed_paths: {}, working_tree_clean: false }]]) await denies(() => api.assertPreflight({ ...preflightInput, result: { ...preflight, ...changed } }), 'PowerShell changed_paths compatibility still refuses ' + name);
  const degraded = { ...preflight, valid: false, endpoints: preflight.endpoints.map(row => row.uri.includes(':5190/') ? { ...row, ok: false } : row) };
  equal(api.assertPreflight({ ...preflightInput, result: degraded, status: 1, phase: 'rollback' }), 'rollback-api-unavailable', 'Only explicit rollback can admit failed API health while preserving all exact source facts');
  for (const phase of ['candidate', 'return']) await denies(() => api.assertPreflight({ ...preflightInput, result: degraded, status: 1, phase }), phase + ' cannot use degraded rollback preflight');
  for (const [name, changed] of [['wrong root', { repo_root: fixture.repo }], ['branch', { branch: 'feature/other' }], ['head', { head: 'a'.repeat(40) }], ['remote', { origin: fixture.remote }], ['ahead', { ahead: 1 }], ['behind', { behind: 1 }], ['dirty', { working_tree_clean: false }], ['changed paths', { changed_paths: [' M app/index.html'] }], ['unproven changed paths', { changed_paths: undefined }], ['missing static', { endpoints: degraded.endpoints.filter(row => !row.uri.includes(':5177/')) }], ['unhealthy static', { endpoints: degraded.endpoints.map(row => row.uri.includes(':5177/') ? { ...row, ok: false } : row) }], ['extra required endpoint', { endpoints: [...degraded.endpoints, { uri: 'http://fixture.invalid/required', required: true, ok: true }] }]]) await denies(() => api.assertPreflight({ ...preflightInput, result: { ...degraded, ...changed }, status: 1, phase: 'rollback' }), 'Degraded rollback still refuses preflight ' + name);
  for (const changed of [{ status: 2 }, { status: 0 }, { result: { ...degraded, valid: true } }]) await denies(() => api.assertPreflight({ ...preflightInput, result: degraded, status: 1, phase: 'rollback', ...changed }), 'Degraded rollback requires exact expected failure status/validity');
  const receiptRoot = path.join(fixture.where, 'receipt-positive'); mkdirSync(receiptRoot);
  const receipt = { phase: 'candidate', checkpoint: manifest.id, verified: true, dataRestored: false }, receiptWitness = api.captureReceiptDirectory(receiptRoot), receiptFile = api.writeCheckpointReceipt(receiptRoot, receipt, receiptWitness);
  equal(JSON.parse(readFileSync(receiptFile, 'utf8')), receipt, 'Actual receipt writer exclusively publishes exact owned receipt bytes');
  equal(path.dirname(receiptFile), path.join(receiptRoot, 'receipts'), 'Receipt path stays within the owned package receipts directory');
  await denies(() => api.writeCheckpointReceipt(receiptRoot, { phase: '../escape' }), 'Receipt phase cannot become an arbitrary write path');
  const fileReceiptRoot = path.join(fixture.where, 'receipt-file'); mkdirSync(fileReceiptRoot); writeFileSync(path.join(fileReceiptRoot, 'receipts'), 'PRESERVE_FOREIGN_FILE');
  await denies(() => api.writeCheckpointReceipt(fileReceiptRoot, receipt), 'Foreign non-directory receipt target blocks publication');
  equal(readFileSync(path.join(fileReceiptRoot, 'receipts'), 'utf8'), 'PRESERVE_FOREIGN_FILE', 'Foreign receipt path bytes remain unchanged');
  const linkedReceiptRoot = path.join(fixture.where, 'receipt-linked'), redirected = path.join(fixture.where, 'unowned-receipt-target'); mkdirSync(linkedReceiptRoot); mkdirSync(redirected); writeFileSync(path.join(redirected, 'preserve.txt'), 'PRESERVE_UNKNOWN'); symlinkSync(redirected, path.join(linkedReceiptRoot, 'receipts'), 'junction');
  await denies(() => api.writeCheckpointReceipt(linkedReceiptRoot, receipt), 'A linked receipt directory cannot redirect writes outside the package');
  equal(readdirSync(redirected), ['preserve.txt'], 'Rejected linked receipt publishes no file at its redirected target');
  const replacedReceiptRoot = path.join(fixture.where, 'receipt-replaced'); mkdirSync(replacedReceiptRoot); const replacedReceiptWitness = api.captureReceiptDirectory(replacedReceiptRoot);
  renameSync(path.join(replacedReceiptRoot, 'receipts'), path.join(replacedReceiptRoot, 'original-receipts')); mkdirSync(path.join(replacedReceiptRoot, 'receipts')); writeFileSync(path.join(replacedReceiptRoot, 'receipts', 'preserve.txt'), 'PRESERVE_REPLACEMENT');
  await denies(() => api.writeCheckpointReceipt(replacedReceiptRoot, receipt, replacedReceiptWitness), 'Original receipt witness rejects a replacement regular directory at the same path');
  equal(readdirSync(path.join(replacedReceiptRoot, 'receipts')), ['preserve.txt'], 'No receipt is written into a replaced same-path directory');
  equal(readdirSync(path.join(replacedReceiptRoot, 'original-receipts')), [], 'Original witnessed receipt directory is preserved');
  const replacedPackageRoot = path.join(fixture.where, 'package-replaced'), otherPackage = path.join(fixture.where, 'package-redirection'); mkdirSync(replacedPackageRoot); mkdirSync(otherPackage); mkdirSync(path.join(otherPackage, 'receipts'));
  const replacedPackageWitness = api.captureReceiptDirectory(replacedPackageRoot); renameSync(replacedPackageRoot, path.join(fixture.where, 'original-package')); symlinkSync(otherPackage, replacedPackageRoot, 'junction');
  await denies(() => api.writeCheckpointReceipt(replacedPackageRoot, receipt, replacedPackageWitness), 'Original package witness rejects replacing its package root with a junction');
  equal(readdirSync(path.join(otherPackage, 'receipts')), [], 'Replaced package root cannot redirect a post-publish receipt');
  const phases = { candidate: ['base', 'candidate'], rollback: ['candidate', 'rollback'], return: ['rollback', 'return'] };
  for (const [phase, [previous]] of Object.entries(phases)) {
    const admission = { manifest, phase, localHead: manifest[previous].commit, remoteHead: manifest[previous].commit, branch: 'main', dirty: false, root: api.CANONICAL_ROOT, remote: api.CANONICAL_REMOTE };
    await api.assertAdmission(admission); checks++;
    for (const bad of [{ branch: 'feature/other' }, { branch: 'HEAD' }, { dirty: true }, { localHead: '0'.repeat(40) }, { remoteHead: 'f'.repeat(40) }, { root: fixture.repo }, { remote: fixture.remote }, { phase: 'unknown' }]) await denies(() => api.assertAdmission({ ...admission, ...bad }), phase + ' rejects altered branch/scope/head/remote');
  }
  await denies(() => api.readPackage(outputDirectory, '0'.repeat(64), { repoRoot: fixture.repo }), 'An unreviewed manifest pin is rejected');
  const packageFiles = readdirSync(outputDirectory), runnerName = packageFiles.find(name => name.endsWith('.mjs')), bundleName = packageFiles.find(name => name.endsWith('.bundle'));
  check(runnerName && bundleName, 'Package includes its self-contained copied runner and Git bundle');
  equal(command(fixture.repo, ['bundle', 'list-heads', path.join(outputDirectory, bundleName)]).split(/\r?\n/u).sort(), ['candidate', 'rollback', 'return'].map(phase => manifest[phase].commit + ' refs/phantomforce/checkpoints/' + manifest.id + '/' + phase).sort(), 'Thin bundle advertises only the three exact prepared checkpoint refs');
  const emptyBundleRepo = path.join(temporary, 'empty-bundle-repo'); mkdirSync(emptyBundleRepo); command(emptyBundleRepo, ['init', '--quiet']);
  await denies(() => command(emptyBundleRepo, ['bundle', 'verify', path.join(outputDirectory, bundleName)]), 'Thin bundle requires the already installed baseline rather than bundling unrelated repository history');
  command(fixture.repo, ['switch', '--quiet', '--detach', manifest.rollback.commit]);
  check(!existsSync(path.join(fixture.repo, 'ops/admin-live/release-checkpoint.mjs')), 'Exact rollback tree really removes newly introduced source toolkit');
  const externalVerification = spawnSync(process.execPath, [path.join(outputDirectory, runnerName), 'verify', '--package', outputDirectory, '--sha256', prepared.manifestSha256, '--repo-root', fixture.repo], { env, encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 });
  equal(externalVerification.status, 0, 'Actual copied external runner still verifies the exact package after the rollback removes its in-checkout source: ' + externalVerification.stderr);
  equal(JSON.parse(externalVerification.stdout).manifest.rollback.tree, manifest.base.tree, 'External runner confirms the complete original base tree after rollback');
  command(fixture.repo, ['switch', '--quiet', 'feature/checkpoint-fixture']);
  for (const name of [runnerName, bundleName]) { const target = path.join(outputDirectory, name), original = readFileSync(target); writeFileSync(target, Buffer.concat([original, Buffer.from('\nTAMPERED')])); await denies(() => api.readPackage(outputDirectory, prepared.manifestSha256, { repoRoot: fixture.repo }), 'A changed ' + name + ' is rejected'); writeFileSync(target, original); }
  for (const [name, max] of [['manifest.json', 16384], [runnerName, 256 * 1024], [bundleName, 32 * 1024 * 1024]]) {
    const target = path.join(outputDirectory, name), original = readFileSync(target);
    truncateSync(target, max + 1);
    await denies(() => api.readPackage(outputDirectory, prepared.manifestSha256), 'Oversized ' + name + ' is rejected before use');
    writeFileSync(target, original);
    const saved = path.join(fixture.where, 'hardlinked-' + name);
    renameSync(target, saved); linkSync(saved, target);
    await denies(() => api.readPackage(outputDirectory, prepared.manifestSha256), 'An exact-byte hardlinked ' + name + ' is not accepted as a pinned private artifact');
    rmSync(target); renameSync(saved, target);
  }
  const manifestFile = path.join(outputDirectory, 'manifest.json'), manifestOriginal = readFileSync(manifestFile);
  for (const [name, altered] of [['unknown property', { ...manifest, unreviewed: true }], ['broken parent', { ...manifest, rollback: { ...manifest.rollback, parent: fixture.base } }], ['changed whole rollback tree', { ...manifest, rollback: { ...manifest.rollback, tree: manifest.candidate.tree } }], ['changed candidate runner pin', { ...manifest, runnerSha256: 'f'.repeat(64) }], ['wrong contracts pin shape', { ...manifest, contractsSourceHash: 'c'.repeat(63) }]]) {
    const bytes = Buffer.from(JSON.stringify(altered)); writeFileSync(manifestFile, bytes);
    await denies(() => api.readPackage(outputDirectory, sha(bytes), { repoRoot: fixture.repo }), 'Even an externally pinned manifest rejects ' + name);
    writeFileSync(manifestFile, manifestOriginal);
  }
  command(fixture.repo, ['config', 'remote.origin.pushurl', fixture.remote]);
  await denies(() => api.preparePackage({ repoRoot: fixture.repo, baseCommit: fixture.base, candidateCommit: fixture.candidate, outputDirectory: path.join(fixture.where, 'foreign-push-package') }), 'Canonical fetch URL cannot authorize a different push destination');
  command(fixture.repo, ['config', '--unset-all', 'remote.origin.pushurl']);
  command(fixture.repo, ['config', 'url.' + fixture.remote + '.pushInsteadOf', api.CANONICAL_REMOTE]);
  await denies(() => api.preparePackage({ repoRoot: fixture.repo, baseCommit: fixture.base, candidateCommit: fixture.candidate, outputDirectory: path.join(fixture.where, 'rewritten-push-package') }), 'A local pushInsteadOf rewrite cannot redirect an admitted canonical fetch URL');
  command(fixture.repo, ['config', '--unset-all', 'url.' + fixture.remote + '.pushInsteadOf']);
  command(fixture.repo, ['config', '--add', 'remote.origin.url', fixture.remote]);
  await denies(() => api.preparePackage({ repoRoot: fixture.repo, baseCommit: fixture.base, candidateCommit: fixture.candidate, outputDirectory: path.join(fixture.where, 'multiple-fetch-package') }), 'Multiple fetch URLs cannot hide a noncanonical destination');
  command(fixture.repo, ['config', '--unset-all', 'remote.origin.url']); command(fixture.repo, ['config', 'remote.origin.url', api.CANONICAL_REMOTE]);
  await denies(() => api.preparePackage({ repoRoot: fixture.repo, baseCommit: fixture.base, candidateCommit: fixture.candidate, outputDirectory: path.join(fixture.repo, 'inside-checkout') }), 'Package cannot write inside the candidate checkout');
  const otherCheckout = path.join(temporary, 'other-git-checkout'); mkdirSync(otherCheckout); command(otherCheckout, ['init', '--quiet']);
  await denies(() => api.preparePackage({ repoRoot: fixture.repo, baseCommit: fixture.base, candidateCommit: fixture.candidate, outputDirectory: path.join(otherCheckout, 'package') }), 'Package cannot be stored inside any other Git checkout');
  await denies(() => api.preparePackage({ repoRoot: fixture.repo, baseCommit: fixture.base, candidateCommit: fixture.candidate, outputDirectory: path.join(fixture.remote, 'package') }), 'Package cannot be stored inside another bare Git repository');
  const foreign = path.join(fixture.where, 'foreign-package'); mkdirSync(foreign); writeFileSync(path.join(foreign, 'preserve.txt'), 'PRESERVE_UNKNOWN'); await denies(() => api.preparePackage({ repoRoot: fixture.repo, baseCommit: fixture.base, candidateCommit: fixture.candidate, outputDirectory: foreign }), 'Existing foreign output is never overwritten'); equal(readFileSync(path.join(foreign, 'preserve.txt'), 'utf8'), 'PRESERVE_UNKNOWN', 'Unknown package bytes are preserved');
  // An unrelated real remote commit invalidates the package even though every
  // planned C/R/C2 object and checksum is still present locally.
  command(fixture.repo, ['switch', '--quiet', 'main']); write(fixture.repo, 'README.md', 'Unrelated legitimate work after preparation\n'); const unrelated = commit(fixture.repo, 'Unrelated newer work'); command(fixture.repo, ['push', '--quiet', fixture.remote, 'main']); const actualRemote = command(fixture.repo, ['ls-remote', fixture.remote, 'refs/heads/main']).split(/\s/u)[0]; equal(actualRemote, unrelated, 'The fixture remote actually advances independently');
  await denies(() => api.assertAdmission({ manifest, phase: 'candidate', localHead: fixture.base, remoteHead: actualRemote, branch: 'main', dirty: false, root: api.CANONICAL_ROOT, remote: api.CANONICAL_REMOTE }), 'Prepared phase cannot overwrite newer legitimate remote work');
  for (const name of ['app/index.html', 'server/src/workforce/work-graph.ts', 'packages/contracts/src/actions.ts', 'package-lock.json']) {
    const bad = repository('protected-' + checks); command(bad.repo, ['remote', 'set-url', 'origin', api.CANONICAL_REMOTE]); write(bad.repo, name, 'ALTERED PROTECTED BYTES\n'); command(bad.repo, ['add', '--all']); command(bad.repo, ['commit', '--amend', '--quiet', '--no-edit']); const candidate = command(bad.repo, ['rev-parse', 'HEAD']);
    equal(api.inspectRelease(bad.repo, candidate).parent, bad.base, 'Incompatible ' + name + ' fixture still has a valid direct candidate parent');
    check(await api.protectedTreeHash(bad.repo, bad.base) !== await api.protectedTreeHash(bad.repo, candidate), 'Protected digest detects ' + name);
    await denies(() => api.preparePackage({ repoRoot: bad.repo, baseCommit: bad.base, candidateCommit: candidate, outputDirectory: path.join(bad.where, 'package') }), 'Preparation refuses ' + name + ' drift');
  }
  const dependency = repository('dependencies'); command(dependency.repo, ['remote', 'set-url', 'origin', api.CANONICAL_REMOTE]); write(dependency.repo, 'package.json', '{"private":true,"version":"0.0.0","dependencies":{"fixture-only":"^1.0.0"}}\n'); command(dependency.repo, ['add', '--all']); command(dependency.repo, ['commit', '--amend', '--quiet', '--no-edit']);
  equal(api.inspectRelease(dependency.repo, command(dependency.repo, ['rev-parse', 'HEAD'])).parent, dependency.base, 'Dependency-change fixture has a valid direct candidate parent');
  await denies(() => api.preparePackage({ repoRoot: dependency.repo, baseCommit: dependency.base, outputDirectory: path.join(dependency.where, 'package') }), 'An allowlisted package.json still cannot alter runtime dependencies');
  console.log(JSON.stringify({ ok: true, suite: 'release-checkpoint', checks, syntheticBareGitOnly: true, liveAdvanceInvoked: false }));
} finally {
  for (const [name, value] of Object.entries(originalEnvironment)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  const absolute = realpathSync(temporary), parent = realpathSync(tmpdir()); assert.ok(path.dirname(absolute) === parent && path.basename(absolute).startsWith('pf-release-checkpoint-'), 'Cleanup stays inside its owned OS-temp fixture'); rmSync(absolute, { recursive: true, force: true });
}
