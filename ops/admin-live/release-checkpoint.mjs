// Prepared, code-only, forward-only deployment checkpoints. No private stores,
// credentials, provider operations, database restore, or process-kill authority.
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, realpathSync, existsSync, lstatSync,
  openSync, fstatSync, readSync, closeSync, fsyncSync, constants } from 'node:fs';
import { resolve, dirname, relative, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const CANONICAL_REMOTE = 'https://github.com/KIDWST/phantomforce.git';
export const CANONICAL_ROOT = 'G:\\Codex\\Documents\\Codex\\deployments\\phantomforce-live';
export const ALLOWED_CHANGES = Object.freeze([
  'AGENTS.md', 'package.json', 'scripts/test-release-critical.mjs',
  'docs/quality/CHANGE_MEMORY.json', 'docs/quality/RELEASE_CHECKPOINTS_20261202.md',
  'docs/quality/ADMIN_SYNC_RECEIPT_20261202.md', 'ops/admin-live/Test-AdminSyncReceipt.ps1',
  'ops/admin-live/release-checkpoint.mjs', 'ops/admin-live/Sync-AdminMain.ps1',
  'ops/admin-live/hermes-runtime-state.ps1', 'scripts/test-release-checkpoint.mjs',
  'scripts/test-admin-sync-receipt.mjs', 'scripts/test-release-checkpoint-state.mjs',
  'scripts/fixtures/release-checkpoint-provider.mjs',
  'server/scripts/test-release-checkpoint-state.ts',
  'server/scripts/fixtures/checkpoint-google-provider.mjs',
  'server/scripts/fixtures/checkpoint-state-worker.mjs',
]);
const allowed = new Set(ALLOWED_CHANGES);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sha = (v, n = 40) => typeof v === 'string' && new RegExp(`^[a-f0-9]{${n}}$`).test(v);
const phases = ['candidate', 'rollback', 'return'];
const fail = (reason) => { throw new Error(`CHECKPOINT_${reason}`); };
const inside = (parent, child) => { const r = relative(parent, child); return !r || (!r.startsWith('..') && !isAbsolute(r)); };
const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' && resolve(a).toLowerCase() === resolve(b).toLowerCase();
export function git(repo, args, options = {}) {
  const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true,
    timeout: 120000, maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.error || result.status !== 0) fail('GIT_OPERATION_FAILED');
  return Buffer.isBuffer(result.stdout) ? result.stdout : result.stdout.trimEnd();
}
function blob(repo, commit, path) { return git(repo, ['show', `${commit}:${path}`], { encoding: 'buffer' }); }
function blobText(repo, commit, path) { return blob(repo, commit, path).toString('utf8'); }
export function inspectRelease(repo, commit) {
  if (!sha(commit)) fail('COMMIT_INVALID');
  const row = git(repo, ['show', '-s', '--format=%H %T %P', commit]).split(' ');
  if (row.length !== 3 || !row.every((v) => sha(v))) fail('SINGLE_PARENT_REQUIRED');
  return { commit: row[0], tree: row[1], parent: row[2] };
}
function treeEntries(repo, commit) {
  return git(repo, ['ls-tree', '-r', '-z', commit]).split('\0').filter(Boolean).map((row) => {
    const split = row.indexOf('\t');
    if (split < 0) fail('TREE_INVALID');
    return { row, path: row.slice(split + 1) };
  });
}
export function protectedTreeHash(repo, commit) {
  // Everything outside the reviewed exact allowlist is protected, including
  // all application/server/package source, lockfiles, startup and recovery code.
  return hash(treeEntries(repo, commit).filter((entry) => !allowed.has(entry.path)).map((entry) => `${entry.row}\0`).join(''));
}
function exactKeys(object, keys) {
  return object && typeof object === 'object' && !Array.isArray(object)
    && Object.keys(object).sort().join(',') === [...keys].sort().join(',');
}
function validateManifest(m) {
  const keys = ['schemaVersion', 'id', 'base', ...phases, 'protectedTreeHash',
    'contractsSourceHash', 'appBuild', 'runnerSha256', 'bundleSha256', 'remote', 'preparedAt'];
  if (!exactKeys(m, keys) || m.schemaVersion !== 1 || !sha(m.id, 24)
    || m.remote !== CANONICAL_REMOTE || !sha(m.protectedTreeHash, 64)
    || !sha(m.contractsSourceHash, 64) || !sha(m.runnerSha256, 64) || !sha(m.bundleSha256, 64)
    || !/^phantom-live-\d{8}-\d{1,5}$/.test(m.appBuild)
    || typeof m.preparedAt !== 'string' || new Date(m.preparedAt).toISOString() !== m.preparedAt) fail('MANIFEST_INVALID');
  for (const phase of ['base', ...phases]) {
    if (!exactKeys(m[phase], ['commit', 'tree', 'parent']) || !Object.values(m[phase]).every((v) => sha(v))) fail('RELEASE_INVALID');
  }
  if (m.candidate.parent !== m.base.commit || m.rollback.parent !== m.candidate.commit
    || m.return.parent !== m.rollback.commit || m.rollback.tree !== m.base.tree
    || m.return.tree !== m.candidate.tree || m.candidate.tree === m.base.tree
    || new Set(['base', ...phases].map((p) => m[p].commit)).size !== 4) fail('CHAIN_INVALID');
  return m;
}
function packageWithoutScripts(text) {
  const value = JSON.parse(text); delete value.scripts; return value;
}
export function validateReleaseChain(repo, manifest) {
  const m = validateManifest(manifest);
  for (const phase of ['base', ...phases]) {
    if (JSON.stringify(inspectRelease(repo, m[phase].commit)) !== JSON.stringify(m[phase])) fail('RELEASE_OBJECT_MISMATCH');
    if (protectedTreeHash(repo, m[phase].commit) !== m.protectedTreeHash) fail('PROTECTED_TREE_CHANGED');
  }
  const changed = git(repo, ['diff', '--name-only', '-z', m.base.commit, m.candidate.commit]).split('\0').filter(Boolean);
  if (!changed.includes('ops/admin-live/Sync-AdminMain.ps1') || changed.some((path) => !allowed.has(path))) fail('OPS_ONLY_REQUIRED');
  if (JSON.stringify(packageWithoutScripts(blobText(repo, m.base.commit, 'package.json')))
    !== JSON.stringify(packageWithoutScripts(blobText(repo, m.candidate.commit, 'package.json')))) fail('DEPENDENCIES_CHANGED');
  for (const phase of ['base', ...phases]) {
    const build = blobText(repo, m[phase].commit, 'app/index.html').match(/phantom-live-\d{8}-\d{1,5}/g);
    if (!build?.length || build.some((value) => value !== m.appBuild)) fail('APP_BUILD_CHANGED');
  }
  if (hash(blob(repo, m.candidate.commit, 'ops/admin-live/release-checkpoint.mjs')) !== m.runnerSha256) fail('RUNNER_SOURCE_MISMATCH');
  return { ok: true, changed, protectedTreeHash: m.protectedTreeHash };
}
function refsFor(m) { return phases.map((phase) => `refs/phantomforce/checkpoints/${m.id}/${phase}`); }
function readRegularBounded(file, max) {
  const before = lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > max) fail('REGULAR_BOUNDED_ARTIFACT_REQUIRED');
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== before.dev || opened.ino !== before.ino || opened.size > max) fail('ARTIFACT_IDENTITY_CHANGED');
    const buffer = Buffer.alloc(max + 1); let length = 0;
    for (;;) { const size = readSync(fd, buffer, length, max + 1 - length, null); if (!size) break; length += size; if (length > max) fail('ARTIFACT_TOO_LARGE'); }
    return buffer.subarray(0, length);
  } finally { closeSync(fd); }
}
export function readPackage(directory, expectedSha256, { repoRoot } = {}) {
  if (!sha(expectedSha256, 64)) fail('MANIFEST_PIN_REQUIRED');
  const dir = realpathSync(directory);
  const manifestBytes = readRegularBounded(join(dir, 'manifest.json'), 16384);
  if (manifestBytes.length > 16384 || hash(manifestBytes) !== expectedSha256) fail('MANIFEST_PIN_MISMATCH');
  const manifest = validateManifest(JSON.parse(manifestBytes));
  const runner = readRegularBounded(join(dir, 'runner.mjs'), 256 * 1024);
  const bundle = readRegularBounded(join(dir, 'release.bundle'), 32 * 1024 * 1024);
  if (runner.length > 256 * 1024 || bundle.length > 32 * 1024 * 1024
    || hash(runner) !== manifest.runnerSha256 || hash(bundle) !== manifest.bundleSha256) fail('ARTIFACT_PIN_MISMATCH');
  if (repoRoot) {
    git(repoRoot, ['bundle', 'verify', join(dir, 'release.bundle')]);
    const actualHeads = git(repoRoot, ['bundle', 'list-heads', join(dir, 'release.bundle')]).split('\n').sort();
    if (JSON.stringify(actualHeads) !== JSON.stringify(refsFor(manifest).map((ref, i) => `${manifest[phases[i]].commit} ${ref}`).sort())) fail('BUNDLE_REFS_INVALID');
    validateReleaseChain(repoRoot, manifest);
  }
  return manifest;
}
function contractsFingerprint(repo) {
  const r = spawnSync(process.execPath, [join(repo, 'scripts/ensure-workspace-contracts.mjs'), '--repo-root', repo, '--check'],
    { encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 });
  if (r.error || r.status !== 0) fail('CONTRACTS_NOT_PREPARED');
  let value; try { value = JSON.parse(r.stdout); } catch { fail('CONTRACTS_NOT_PREPARED'); }
  if (!sha(value.sourceHash, 64)) fail('CONTRACTS_NOT_PREPARED');
  return value.sourceHash;
}
export function preparePackage({ repoRoot, baseCommit, candidateCommit = 'HEAD', outputDirectory }) {
  const repo = realpathSync(repoRoot);
  if (git(repo, ['status', '--porcelain', '--untracked-files=normal'])) fail('DIRTY_CHECKOUT');
  if (git(repo, ['remote', 'get-url', '--all', 'origin']) !== CANONICAL_REMOTE
    || git(repo, ['remote', 'get-url', '--push', '--all', 'origin']) !== CANONICAL_REMOTE) fail('REMOTE_INVALID');
  const candidateHash = git(repo, ['rev-parse', '--verify', candidateCommit]);
  if (candidateHash !== git(repo, ['rev-parse', 'HEAD'])) fail('CANDIDATE_NOT_HEAD');
  const base = inspectRelease(repo, baseCommit), candidate = inspectRelease(repo, candidateHash);
  if (candidate.parent !== base.commit) fail('CANDIDATE_PARENT_INVALID');
  const self = blob(repo, candidate.commit, 'ops/admin-live/release-checkpoint.mjs');
  const loadedSource = readFileSync(fileURLToPath(import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  if (loadedSource !== self.toString('utf8').replace(/\r\n/g, '\n')) fail('PREPARER_SOURCE_MISMATCH');
  const out = resolve(outputDirectory), parent = realpathSync(dirname(out));
  const parentGit = spawnSync('git', ['-C', parent, 'rev-parse', '--git-dir'], { encoding: 'utf8', windowsHide: true });
  if (inside(repo, parent) || inside(resolve(CANONICAL_ROOT), parent) || parentGit.status === 0
    || existsSync(out)) fail('NEW_EXTERNAL_DIRECTORY_REQUIRED');
  const contractsSourceHash = contractsFingerprint(repo);
  const rollbackCommit = git(repo, ['commit-tree', base.tree, '-p', candidate.commit, '-m', 'Prepared checkpoint: restore prior deployment tooling; preserve current data']);
  const rollback = inspectRelease(repo, rollbackCommit);
  const returnCommit = git(repo, ['commit-tree', candidate.tree, '-p', rollback.commit, '-m', 'Prepared checkpoint: return to verified deployment tooling']);
  const returnRelease = inspectRelease(repo, returnCommit);
  const m = { schemaVersion: 1, id: randomBytes(12).toString('hex'), base, candidate,
    rollback, return: returnRelease, protectedTreeHash: protectedTreeHash(repo, base.commit),
    contractsSourceHash, appBuild: blobText(repo, base.commit, 'app/index.html').match(/phantom-live-\d{8}-\d{1,5}/)?.[0],
    runnerSha256: hash(self), bundleSha256: '0'.repeat(64), remote: CANONICAL_REMOTE, preparedAt: new Date().toISOString() };
  validateReleaseChain(repo, m);
  mkdirSync(out); // exclusive: never overwrite an older checkpoint package
  const refs = refsFor(m);
  git(repo, ['update-ref', '--stdin'], { input: `start\n${refs.map((ref, i) => `create ${ref} ${m[phases[i]].commit}`).join('\n')}\nprepare\ncommit\n` });
  git(repo, ['bundle', 'create', '--version=2', join(out, 'release.bundle'), ...refs, `^${base.commit}`]);
  m.bundleSha256 = hash(readFileSync(join(out, 'release.bundle')));
  writeFileSync(join(out, 'runner.mjs'), self, { flag: 'wx' });
  const bytes = Buffer.from(`${JSON.stringify(m, null, 2)}\n`);
  writeFileSync(join(out, 'manifest.json'), bytes, { flag: 'wx' });
  const manifestSha256 = hash(bytes);
  readPackage(out, manifestSha256, { repoRoot: repo });
  return { manifest: m, manifestSha256 };
}
export function assertAdmission({ manifest, phase, localHead, remoteHead, branch, dirty, root, remote }) {
  validateManifest(manifest);
  if (!phases.includes(phase)) fail('PHASE_INVALID');
  if (!samePath(root, CANONICAL_ROOT)) fail('CANONICAL_ROOT_REQUIRED');
  if (remote !== CANONICAL_REMOTE || branch !== 'main' || dirty) fail('CLEAN_CANONICAL_MAIN_REQUIRED');
  const expected = phase === 'candidate' ? manifest.base.commit : phase === 'rollback' ? manifest.candidate.commit : manifest.rollback.commit;
  if (localHead !== expected || remoteHead !== expected) fail('STALE_PHASE');
  return { expected, target: manifest[phase].commit };
}
export function publishScript(expected, target) {
  // The scheduled updater owns this same OS file lock. Recheck the exact source
  // and normal-FF push while holding it, then release BEFORE invoking Sync.
  // No stale lock deletion, nested lock, reset, forced update or private lease.
  if (!sha(expected) || !sha(target)) fail('PUBLISH_ARGUMENT_INVALID');
  return String.raw`
$ErrorActionPreference='Stop'
$repo='G:\Codex\Documents\Codex\deployments\phantomforce-live'
$expected='${expected}'; $target='${target}'
$state=Join-Path $env:LOCALAPPDATA 'PhantomForce\admin-live'
$lock=$null
function CheckedGit([string[]]$Arguments) {
  # Windows PowerShell5 converts even successful native stderr (Git progress)
  # to NativeCommandError under Stop. Capture it with a scoped preference and
  # trust only a newly observed integer exit code, never a stale prior status.
  $savedPreference=$ErrorActionPreference; $global:LASTEXITCODE=$null
  try { $ErrorActionPreference='Continue'; $out=& git -C $repo @Arguments 2>&1; $code=$global:LASTEXITCODE }
  finally { $ErrorActionPreference=$savedPreference }
  if($code -isnot [int] -or $code -ne 0){throw 'CHECKPOINT_GIT_OPERATION_FAILED'}
  return ($out -join [Environment]::NewLine).TrimEnd()
}
try {
  $lock=[IO.File]::Open((Join-Path $state 'sync.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
  if((CheckedGit @('rev-parse','--show-toplevel')).Replace('/','\') -cne $repo){throw 'CHECKPOINT_CANONICAL_ROOT_REQUIRED'}
  if((CheckedGit @('branch','--show-current')) -cne 'main' -or (CheckedGit @('status','--porcelain','--untracked-files=normal'))){throw 'CHECKPOINT_CLEAN_CANONICAL_MAIN_REQUIRED'}
  if((CheckedGit @('remote','get-url','--all','origin')) -cne 'https://github.com/KIDWST/phantomforce.git' -or
    (CheckedGit @('remote','get-url','--push','--all','origin')) -cne 'https://github.com/KIDWST/phantomforce.git'){throw 'CHECKPOINT_REMOTE_INVALID'}
  if((CheckedGit @('rev-parse','HEAD')) -cne $expected -or (CheckedGit @('ls-remote','--refs','origin','refs/heads/main')) -cne ($expected+[char]9+'refs/heads/main')){throw 'CHECKPOINT_STALE_PHASE'}
  if((CheckedGit @('rev-parse',($target+'^'))) -cne $expected){throw 'CHECKPOINT_CHAIN_INVALID'}
  $flags=CheckedGit @('ls-files','-v')
  if(@($flags -split '\r?\n' | Where-Object {$_ -cnotmatch '^H '}).Count -gt 0){throw 'CHECKPOINT_HIDDEN_WORKTREE_FLAGS'}
  CheckedGit @('push','origin',($target+':refs/heads/main')) | Out-Null
  Write-Output 'CHECKPOINT_PUSHED_FAST_FORWARD'
} catch {
  $message=$_.Exception.Message
  if($message -cmatch '^CHECKPOINT_[A-Z_]+$'){[Console]::Error.WriteLine($message)}else{[Console]::Error.WriteLine('CHECKPOINT_SYNC_LOCK_OR_PUBLISH_FAILED')}
  exit 1
} finally {if($lock){$lock.Dispose()}}
`;
}
function publishUnderSyncLock(repo, expected, target) {
  if (!samePath(repo, CANONICAL_ROOT)) fail('CANONICAL_ROOT_REQUIRED');
  const ps = publishScript(expected, target);
  const r = spawnSync('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')],
    { encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 1024 * 1024 });
  if (r.error || r.status !== 0 || !r.stdout.includes('CHECKPOINT_PUSHED_FAST_FORWARD')) fail('LOCKED_PUBLISH_FAILED');
}
function remoteHead(repo) {
  const text = git(repo, ['ls-remote', '--refs', 'origin', 'refs/heads/main'], { timeout: 15000 });
  const rows = text.split('\n');
  if (rows.length !== 1 || !/^[a-f0-9]{40}\trefs\/heads\/main$/.test(rows[0])) fail('REMOTE_HEAD_UNAVAILABLE');
  return rows[0].slice(0, 40);
}
async function fetchBounded(url, max = 4 * 1024 * 1024) {
  const response = await fetch(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12000) });
  if (!response.ok) fail('HTTP_UNAVAILABLE');
  const reader = response.body.getReader(), chunks = []; let length = 0;
  try { for (;;) { const r = await reader.read(); if (r.done) break; length += r.value.byteLength;
    if (length > max) fail('HTTP_TOO_LARGE'); chunks.push(Buffer.from(r.value)); } }
  finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks);
}
export function assertRuntimeReceipts({ repo, manifest: m, expected, ui, api, sync, staticHash, preReturn = false }) {
  if (ui.ok !== true || ui.service !== 'phantomforce-admin-static' || !samePath(ui.root, repo) || ui.source_hash !== staticHash || api.ok !== true
    || api.service !== 'phantomforce-server' || api.commit !== expected
    || api.contractsSourceHash !== m.contractsSourceHash || api.workforceStartupReady !== true) fail('RUNTIME_NOT_ALIGNED');
  // An exact old rollback can reproduce its known optional-command failure.
  // Returning to the fix requires an independently healthy runtime, not a
  // rewritten green receipt. Never waive a private readiness/source failure.
  const legacyReturnReceipt = preReturn === true && expected === m.rollback.commit
    && sync.sync_status === 'blocked' && sync.sync_reason === 'SYNC_VERIFICATION_FAILED'
    && sync.verification_scope === 'local-source-static-api-workforce'
    && [undefined, 'not_observed', 'launcher_reported_partial', 'launcher_reported_ready'].includes(sync.native_startup_observation);
  if (sync.commit !== expected || sync.branch !== 'main' || (sync.sync_status !== 'ok' && !legacyReturnReceipt) || sync.served_direct !== true
    || !samePath(sync.source, join(repo, 'app')) || !samePath(sync.live, join(repo, 'app'))) fail('SYNC_NOT_VERIFIED');
  return true;
}
export function assertRollbackStaticReceipt({ repo, ui, staticHash }) {
  if (ui.ok !== true || ui.service !== 'phantomforce-admin-static' || !samePath(ui.root, repo) || ui.source_hash !== staticHash) fail('ROLLBACK_STATIC_IDENTITY_REQUIRED');
  return true;
}
export function assertPreflight({ result, status, phase, repo, expected }) {
  // Windows PowerShell5 serializes the existing preflight's empty pipeline
  // array as {}, while other hosts can emit []. Both mean no changed paths
  // only alongside its explicit clean flag and our independent Git admission.
  const noChangedPaths = Array.isArray(result?.changed_paths) ? result.changed_paths.length === 0
    : result?.changed_paths && typeof result.changed_paths === 'object' && Object.keys(result.changed_paths).length === 0;
  if (!result || !samePath(result.repo_root, repo) || result.branch !== 'main' || result.head !== expected
    || result.origin !== CANONICAL_REMOTE || result.ahead !== 0 || result.behind !== 0 || result.working_tree_clean !== true
    || !noChangedPaths || !Array.isArray(result.endpoints)) fail('EVOLUTION_PREFLIGHT_FAILED');
  const required = result.endpoints.filter((row) => row.required === true);
  if (required.length !== 2 || new Set(required.map((row) => row.uri)).size !== 2
    || !required.some((row) => row.uri === 'http://127.0.0.1:5177/health' && row.ok === true)
    || !required.some((row) => row.uri === 'http://127.0.0.1:5190/health' && typeof row.ok === 'boolean')) fail('EVOLUTION_PREFLIGHT_FAILED');
  if (status === 0 && result.valid === true && required.every((row) => row.ok === true)) return 'verified';
  if (phase === 'rollback' && status === 1 && result.valid === false
    && required.find((row) => row.uri === 'http://127.0.0.1:5190/health').ok === false) return 'rollback-api-unavailable';
  fail('EVOLUTION_PREFLIGHT_FAILED');
}
export function captureReceiptDirectory(directory) {
  const packageRoot = realpathSync(directory), target = join(packageRoot, 'receipts');
  if (!existsSync(target)) mkdirSync(target);
  const info = lstatSync(target);
  if (!info.isDirectory() || info.isSymbolicLink() || !samePath(realpathSync(target), target)) fail('RECEIPT_DIRECTORY_INVALID');
  const packageInfo = lstatSync(packageRoot);
  if (!packageInfo.isDirectory() || packageInfo.isSymbolicLink()) fail('PACKAGE_DIRECTORY_INVALID');
  return { target, info, packageRoot, packageInfo };
}
export function writeCheckpointReceipt(directory, receipt, witness) {
  if (!receipt || !phases.includes(receipt.phase)) fail('RECEIPT_PHASE_INVALID');
  if (witness) {
    const rootInfo = lstatSync(directory), childInfo = lstatSync(witness.target);
    if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory() || !samePath(realpathSync(directory), witness.packageRoot)
      || rootInfo.dev !== witness.packageInfo.dev || rootInfo.ino !== witness.packageInfo.ino
      || childInfo.isSymbolicLink() || !childInfo.isDirectory() || childInfo.dev !== witness.info.dev
      || childInfo.ino !== witness.info.ino || !samePath(realpathSync(witness.target), witness.target)) fail('RECEIPT_DIRECTORY_CHANGED');
  }
  const { target, info } = witness || captureReceiptDirectory(directory);
  const file = join(target, `${receipt.phase}-${Date.now()}-${randomBytes(8).toString('hex')}.json`);
  const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600);
  try {
    const now = lstatSync(target), own = fstatSync(fd);
    if (now.dev !== info.dev || now.ino !== info.ino || !now.isDirectory() || now.isSymbolicLink()
      || !samePath(realpathSync(target), target) || !own.isFile() || own.nlink !== 1) fail('RECEIPT_DIRECTORY_CHANGED');
    writeFileSync(fd, `${JSON.stringify(receipt, null, 2)}\n`); fsyncSync(fd);
  } finally { closeSync(fd); }
  return file;
}
async function verifyRuntime(repo, m, expected, publicAssets = false, preReturn = false) {
  if (git(repo, ['branch', '--show-current']) !== 'main' || git(repo, ['rev-parse', 'HEAD']) !== expected || git(repo, ['status', '--porcelain', '--untracked-files=normal'])) fail('CHECKOUT_CHANGED');
  if (contractsFingerprint(repo) !== m.contractsSourceHash) fail('CONTRACTS_CHANGED');
  const [ui, api] = await Promise.all([
    fetchBounded('http://127.0.0.1:5177/health').then((v) => JSON.parse(v)),
    fetchBounded('http://127.0.0.1:5190/health').then((v) => JSON.parse(v)),
  ]);
  const staticHash = hash(readFileSync(join(repo, 'ops/admin-live/admin-static-server.mjs'))).slice(0, 16);
  const sync = JSON.parse(readFileSync(join(repo, 'app/.phantomforce-sync.json'), 'utf8'));
  assertRuntimeReceipts({ repo, manifest: m, expected, ui, api, sync, staticHash, preReturn });
  const assets = ['index.html', 'js/main.js', 'js/business-hub.js', 'js/workspace-pulse.js',
    'js/workspace-pulse-state.js', 'js/business-workflow-focus.js', 'js/intake-workflow-client.js',
    'js/intake-workflows.js', 'js/analytics-hub.js', 'js/workflow-activity.js', 'intake-workflows.css', 'workflow-activity.css'];
  if (publicAssets) await Promise.all(assets.map(async (asset) => {
    const bytes = await fetchBounded(`https://app.phantomforce.online/app/${asset}?checkpoint=${m.id}-${expected}`);
    if (hash(bytes) !== hash(readFileSync(join(repo, `app/${asset}`)))) fail('PUBLIC_ASSET_MISMATCH');
  }));
  // Recheck local and remote heads AFTER network reads. Another main commit
  // invalidates this exact prepared package; never overwrite it with recovery.
  if (git(repo, ['branch', '--show-current']) !== 'main' || git(repo, ['rev-parse', 'HEAD']) !== expected || remoteHead(repo) !== expected
    || git(repo, ['status', '--porcelain', '--untracked-files=normal'])) fail('SUPERSEDED');
  return { commit: expected, contractsSourceHash: api.contractsSourceHash, staticSourceHash: ui.source_hash,
    workforceStartupReady: true, otherStartupFamilies: 'not-observable-in-health', publicAssetCount: publicAssets ? assets.length : 0,
    syncStatus: sync.sync_status, syncReason: sync.sync_reason ?? null };
}
async function verifyRollbackSource(repo, m, expected) {
  // This ops-only pilot cannot change the static server or private-data kernel.
  // A failed API/startup gate must not prevent use of its prepared rollback.
  // The unchanged startup broker still has to identify/quiesce actual writers;
  // a missing /health response is never permission to kill an unknown process.
  if (git(repo, ['rev-parse', 'HEAD']) !== expected || git(repo, ['status', '--porcelain', '--untracked-files=normal'])
    || remoteHead(repo) !== expected || contractsFingerprint(repo) !== m.contractsSourceHash) fail('ROLLBACK_SOURCE_CHANGED');
  const ui = JSON.parse(await fetchBounded('http://127.0.0.1:5177/health'));
  const staticHash = hash(readFileSync(join(repo, 'ops/admin-live/admin-static-server.mjs'))).slice(0, 16);
  assertRollbackStaticReceipt({ repo, ui, staticHash });
  return { apiReadiness: 'not-required-before-rollback', writerAuthority: 'unchanged-startup-broker-required' };
}
function importPrepared(repo, directory, m) {
  const bundle = join(directory, 'release.bundle');
  git(repo, ['bundle', 'verify', bundle]);
  const rows = git(repo, ['bundle', 'list-heads', bundle]).split('\n').sort();
  const refs = refsFor(m);
  if (JSON.stringify(rows) !== JSON.stringify(refs.map((ref, i) => `${m[phases[i]].commit} ${ref}`).sort())) fail('BUNDLE_REFS_INVALID');
  git(repo, ['fetch', '--no-tags', bundle, ...refs.map((ref) => `${ref}:${ref}`)]);
  validateReleaseChain(repo, m);
}
async function sync(repo) {
  return await new Promise((accept) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(repo, 'ops/admin-live/Sync-AdminMain.ps1')],
      { cwd: repo, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let bytes = 0, settled = false;
    const finish = (status) => { if (!settled) { settled = true; clearTimeout(timer); accept(status); } };
    const timer = setTimeout(() => {
      // The exact owned launcher may still be starting services. An observation
      // deadline grants no authority to terminate it or start a competing one.
      p.unref(); p.stdout.unref?.(); p.stderr.unref?.();
      console.log(JSON.stringify({ state: 'sync-still-running', launcherPid: p.pid, action: 'preserved-no-restart' }));
      finish({ exitCode: null, timedOut: true, launcherPid: p.pid });
    }, 180000);
    for (const stream of [p.stdout, p.stderr]) stream.on('data', (data) => {
      bytes += data.length; if (bytes < 1024 * 1024) process.stdout.write(data);
    });
    p.on('error', () => finish({ exitCode: -1, timedOut: false, launcherPid: p.pid || null }));
    p.on('exit', (status) => { p.stdout.destroy(); p.stderr.destroy(); finish({ exitCode: status, timedOut: false, launcherPid: p.pid }); });
  });
}
export function shouldRetryCurrentSource({ first, target, head, remote, branch, dirty }) {
  // Only an observed terminal nonzero launcher can admit one fresh-source
  // attempt. A timeout, still-running child or later main is never a retry.
  return Boolean(first && first.timedOut === false && Number.isInteger(first.exitCode)
    && first.exitCode > 0 && Number.isInteger(first.launcherPid) && first.launcherPid > 0
    && sha(target) && head === target && remote === target && branch === 'main' && (dirty === false || dirty === ''));
}
async function advance({ directory, pin, phase }) {
  if (process.platform !== 'win32') fail('WINDOWS_HOST_REQUIRED');
  const dir = realpathSync(directory), repo = realpathSync(CANONICAL_ROOT);
  const m = readPackage(dir, pin);
  const receiptWitness = captureReceiptDirectory(dir); // bind original identity BEFORE publication
  if (!samePath(fileURLToPath(import.meta.url), join(dir, 'runner.mjs'))
    || hash(readFileSync(fileURLToPath(import.meta.url))) !== m.runnerSha256) fail('EXTERNAL_PINNED_RUNNER_REQUIRED');
  const admission = () => assertAdmission({ manifest: m, phase, root: repo,
    localHead: git(repo, ['rev-parse', 'HEAD']), remoteHead: remoteHead(repo),
    branch: git(repo, ['branch', '--show-current']), dirty: git(repo, ['status', '--porcelain', '--untracked-files=normal']),
    remote: git(repo, ['remote', 'get-url', '--all', 'origin']) });
  if (git(repo, ['remote', 'get-url', '--push', '--all', 'origin']) !== CANONICAL_REMOTE) fail('REMOTE_INVALID');
  const { expected, target } = admission();
  importPrepared(repo, dir, m);
  const preflight = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
    join(repo, 'ops/evolution/Invoke-SevenDayEvolutionPreflight.ps1'), '-RepoRoot', repo],
    { encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
  if (preflight.error) fail('EVOLUTION_PREFLIGHT_FAILED');
  let preflightResult; try { preflightResult = JSON.parse(preflight.stdout); } catch { fail('EVOLUTION_PREFLIGHT_FAILED'); }
  const preflightMode = assertPreflight({ result: preflightResult, status: preflight.status, phase, repo, expected });
  const memory = spawnSync(process.execPath, [join(repo, 'scripts/guard-change-memory.mjs')],
    { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
  if (memory.error || memory.status !== 0) fail('CHANGE_MEMORY_FAILED');
  let sourceReceipt = null;
  if (phase === 'rollback') await verifyRollbackSource(repo, m, expected);
  else sourceReceipt = await verifyRuntime(repo, m, expected, true, phase === 'return');
  admission();
  console.log(JSON.stringify({ checkpoint: m.id, phase, state: 'admitted', expected, target }));
  // A normal push can only fast-forward. A concurrent unrelated commit makes
  // it fail; no reset, force push, data replay or replacement of later work.
  publishUnderSyncLock(repo, expected, target);
  const firstSync = await sync(repo), syncAttempts = [firstSync];
  if (shouldRetryCurrentSource({ first: firstSync, target, head: git(repo, ['rev-parse', 'HEAD']),
    remote: remoteHead(repo), branch: git(repo, ['branch', '--show-current']), dirty: git(repo, ['status', '--porcelain', '--untracked-files=normal']) })) {
    // The old updater may have replaced itself before failing verification.
    // Its process has exited. The next invocation reads the exact new source
    // and still owns the ordinary exclusive lock and startup broker checks.
    console.log(JSON.stringify({ checkpoint: m.id, phase, state: 'retrying-current-source', target }));
    syncAttempts.push(await sync(repo));
  }
  let verified, lastReason = 'RUNTIME_NOT_ALIGNED';
  const deadline = Date.now() + 180000;
  do {
    try { verified = await verifyRuntime(repo, m, target, true); break; }
    catch (error) { lastReason = /^CHECKPOINT_[A-Z_]+$/.test(error.message) ? error.message : 'CHECKPOINT_VERIFICATION_UNAVAILABLE';
      if (['CHECKPOINT_SUPERSEDED', 'CHECKPOINT_CONTRACTS_CHANGED'].includes(lastReason)) throw error; }
    console.log(JSON.stringify({ checkpoint: m.id, phase, state: 'verifying', reason: lastReason }));
    await new Promise((accept) => setTimeout(accept, 3000));
  } while (Date.now() < deadline);
  if (!verified) fail('POST_DEPLOYMENT_UNVERIFIED');
  const receipt = { schemaVersion: 1, checkpoint: m.id, manifestSha256: pin, phase, expected, target,
    verifiedAt: new Date().toISOString(), sync: syncAttempts.at(-1), syncAttempts, preflightMode,
    sourceSyncBefore: sourceReceipt ? { status: sourceReceipt.syncStatus, reason: sourceReceipt.syncReason } : null,
    ...verified, dataRestored: false, checkpointIssuedProviderActions: false };
  writeCheckpointReceipt(dir, receipt, receiptWitness);
  console.log(JSON.stringify({ ok: true, ...receipt }));
}
async function cli() {
  const [command, ...args] = process.argv.slice(2), options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!/^--[a-z][a-z0-9-]*$/.test(args[i] || '') || !args[i + 1] || args[i + 1].startsWith('--') || args[i] in options) fail('ARGUMENT_INVALID');
    options[args[i]] = args[i + 1];
  }
  if (command === 'prepare' && Object.keys(options).sort().join(',') === '--base,--output,--repo-root') {
    console.log(JSON.stringify(preparePackage({ repoRoot: options['--repo-root'], baseCommit: options['--base'], outputDirectory: options['--output'] }), null, 2));
  } else if (command === 'verify' && Object.keys(options).sort().join(',') === '--package,--repo-root,--sha256') {
    console.log(JSON.stringify({ ok: true, manifest: readPackage(options['--package'], options['--sha256'], { repoRoot: options['--repo-root'] }) }, null, 2));
  } else if (command === 'advance' && Object.keys(options).sort().join(',') === '--package,--phase,--sha256') {
    await advance({ directory: options['--package'], pin: options['--sha256'], phase: options['--phase'] });
  } else fail('ARGUMENT_INVALID');
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  cli().catch((error) => { console.error(/^CHECKPOINT_[A-Z_]+$/.test(error.message) ? error.message : 'CHECKPOINT_OPERATION_FAILED'); process.exitCode = 1; });
}
