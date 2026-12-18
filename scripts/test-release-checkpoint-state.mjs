/* Genuine stores loaded from four immutable Git trees, one persistent OS-temp
 * data root, zero production data/DB/provider calls. --package also exercises
 * the actual prepared release bundle rather than aliases of current sources. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, cpSync, symlinkSync, rmSync, realpathSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as api from '../ops/admin-live/release-checkpoint.mjs';

const root = fileURLToPath(new URL('../', import.meta.url)), temporary = mkdtempSync(path.join(tmpdir(), 'pf-checkpoint-state-')), repo = path.join(temporary, 'repository'), data = path.join(temporary, 'persistent-state');
const args = process.argv.slice(2), worker = path.join(root, 'server/scripts/fixtures/checkpoint-state-worker.mjs');
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(temporary, 'empty-gitconfig'), GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 'Synthetic state fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test', GIT_COMMITTER_NAME: 'Synthetic state fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test' };
writeFileSync(env.GIT_CONFIG_GLOBAL, '');
for (const name of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS', 'GIT_ASKPASS', 'SSH_ASKPASS']) delete env[name];
let checks = 0;
const equal = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function command(where, commandArgs) { const result = spawnSync('git', ['-C', where, ...commandArgs], { env, windowsHide: true, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 }); if (result.status !== 0 || result.error) throw Error('Synthetic Git command failed: ' + commandArgs[0] + '\n' + result.stderr); return result.stdout.trim(); }
function packageArguments(argv) {
  if (!argv.length) return null;
  assert.ok(argv.length === 4 && argv[0] === '--package' && typeof argv[1] === 'string' && argv[1].length > 0 && argv[2] === '--sha256' && /^[a-f0-9]{64}$/u.test(argv[3]), 'Only --package <directory> --sha256 <exact lowercase SHA-256 pin> is accepted');
  return { directory: argv[1], pin: argv[3] };
}
function inputRelease(argv) {
  const parsed = packageArguments(argv);
  if (!parsed) return { baseCommit: api.inspectRelease(root, command(root, ['rev-parse', 'HEAD'])).commit };
  // Verify the exact external bytes before allowing their base to select any
  // Git object or fetch. The caller supplies committed public baseline source.
  const packageDirectory = realpathSync(parsed.directory), manifest = api.readPackage(packageDirectory, parsed.pin);
  assert.deepEqual(api.inspectRelease(root, manifest.base.commit), manifest.base, 'Verified package base must match its exact committed tree and parent');
  return { packageDirectory, manifestSha256: parsed.pin, manifest, baseCommit: manifest.base.commit };
}
function negativeInputs(packageDirectory, manifestSha256, manifest) {
  for (const invalid of [
    ['--package', packageDirectory], ['--package', packageDirectory, '--sha256', 'f'.repeat(63)],
    ['--package', packageDirectory, '--sha256', 'F'.repeat(64)], ['--package', packageDirectory, '--sha256', 'g'.repeat(64)],
    ['--base', manifest.base.commit, '--sha256', manifestSha256],
    ['--sha256', manifestSha256, '--package', packageDirectory],
    ['--package', packageDirectory, '--sha256', manifestSha256, '--base', manifest.base.commit],
  ]) { assert.throws(() => packageArguments(invalid), /Only --package/u); checks++; }
  const wrongPin = (manifestSha256[0] === '0' ? '1' : '0') + manifestSha256.slice(1);
  assert.throws(() => inputRelease(['--package', packageDirectory, '--sha256', wrongPin]), /CHECKPOINT_MANIFEST_PIN_MISMATCH/u); checks++;
  const invalidDirectory = path.join(temporary, 'invalid-base-package'); mkdirSync(invalidDirectory);
  for (const file of ['runner.mjs', 'release.bundle']) copyFileSync(path.join(packageDirectory, file), path.join(invalidDirectory, file));
  for (const [mutate, error] of [
    [value => { value.base.commit = 'not-a-commit'; value.candidate.parent = value.base.commit; }, /CHECKPOINT_RELEASE_INVALID/u],
    [value => { value.base.commit = '0'.repeat(40); value.candidate.parent = value.base.commit; }, /CHECKPOINT_GIT_OPERATION_FAILED/u],
    [value => { value.base.parent = '0'.repeat(40); }, /Verified package base must match/u],
  ]) {
    const invalid = structuredClone(manifest); mutate(invalid); const bytes = Buffer.from(JSON.stringify(invalid) + '\n');
    writeFileSync(path.join(invalidDirectory, 'manifest.json'), bytes);
    assert.throws(() => inputRelease(['--package', invalidDirectory, '--sha256', hash(bytes)]), error); checks++;
  }
}
function dependencies(where, baseCommit) {
  // Third-party dependencies may be reused, but the workspace contracts MUST
  // resolve inside this exact checkout, as the real preparation guard requires.
  const modules = path.join(where, 'node_modules'); mkdirSync(modules);
  for (const entry of readdirSync(path.join(root, 'node_modules'), { withFileTypes: true })) {
    if (entry.name === '@phantomforce' || entry.name === 'zod' || !entry.isDirectory()) continue;
    if (entry.name === 'typescript') cpSync(path.join(root, 'node_modules', entry.name), path.join(modules, entry.name), { recursive: true });
    else symlinkSync(path.join(root, 'node_modules', entry.name), path.join(modules, entry.name), 'junction');
  }
  const lock = spawnSync('git', ['-C', root, 'show', `${baseCommit}:package-lock.json`], { encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  if (lock.status !== 0) throw Error('Checkpoint fixture must read the exact base dependency lock: ' + lock.stderr);
  const zodVersions = [...new Set(Object.entries(JSON.parse(lock.stdout).packages || {})
    .filter(([name]) => /(^|\/)node_modules\/zod$/u.test(name)).map(([, value]) => value.version))];
  if (zodVersions.length !== 1) throw Error('Checkpoint fixture requires one exact locked Zod version for its server and contracts');
  const zodSource = [path.join(root, 'server/node_modules/zod'), path.join(root, 'packages/contracts/node_modules/zod'), path.join(root, 'node_modules/zod')]
    .find(candidate => existsSync(path.join(candidate, 'package.json')) && JSON.parse(readFileSync(path.join(candidate, 'package.json'), 'utf8')).version === zodVersions[0]);
  if (!zodSource) throw Error('Checkpoint fixture lacks the base-locked Zod ' + zodVersions[0] + ' package');
  symlinkSync(zodSource, path.join(modules, 'zod'), 'junction');
  mkdirSync(path.join(modules, '@phantomforce'));
  symlinkSync(path.join(where, 'packages/contracts'), path.join(modules, '@phantomforce/contracts'), 'junction');
  cpSync(path.join(root, 'packages/contracts/dist'), path.join(where, 'packages/contracts/dist'), { recursive: true });
}
function runPhase(phase, source, expectedCode = 0) {
  // No launcher credentials/configuration are inherited into store workers.
  const cleanEnv = Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'COMSPEC'].filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
  const result = spawnSync(process.execPath, ['--import', 'tsx', worker, phase, source, data], { cwd: root, env: { ...cleanEnv, NODE_ENV: 'test', DATABASE_URL: '' }, windowsHide: true, encoding: 'utf8', timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
  equal(result.status, expectedCode, phase + ' worker: ' + (result.stderr || result.error?.message || result.stdout));
  if (expectedCode === 0) { const output = JSON.parse(result.stdout.trim()); assert.equal(output.ok, true); checks += output.checks; return output; }
}
const originalGitEnvironment = Object.fromEntries(['GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_GLOBAL', 'GIT_TERMINAL_PROMPT', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS', 'GIT_ASKPASS', 'SSH_ASKPASS'].map(key => [key, process.env[key]]));
try {
  let { baseCommit, manifest, manifestSha256, packageDirectory } = inputRelease(args);
  const packageMode = Boolean(manifest);
  // Fetch ONLY baseline ancestry into an independent object store. A shared
  // clone could accidentally satisfy missing C/R/C2 bundle objects using the
  // caller's object store and turn an incomplete package into a false pass.
  command(temporary, ['init', '--quiet', repo]);
  command(repo, ['fetch', '--quiet', '--no-tags', root, baseCommit]);
  command(repo, ['config', 'core.autocrlf', process.platform === 'win32' ? 'true' : 'false']);
  command(repo, ['remote', 'add', 'origin', api.CANONICAL_REMOTE]);
  equal(existsSync(path.join(repo, '.git/objects/info/alternates')), false, 'The fixture cannot borrow future commit objects from the caller');
  if (packageMode) {
    const absent = spawnSync('git', ['-C', repo, 'cat-file', '-e', manifest.candidate.commit + '^{commit}'], { env, windowsHide: true, encoding: 'utf8' });
    equal(absent.status !== 0, true, 'Candidate code is unavailable before importing the actual prepared bundle');
    command(repo, ['bundle', 'verify', path.join(packageDirectory, 'release.bundle')]);
    command(repo, ['fetch', '--quiet', path.join(packageDirectory, 'release.bundle'), ...['candidate', 'rollback', 'return'].map(phase => `refs/phantomforce/checkpoints/${manifest.id}/${phase}:refs/phantomforce/checkpoints/${manifest.id}/${phase}`)]);
    api.readPackage(packageDirectory, manifestSha256, { repoRoot: repo }); checks++;
  } else {
    command(repo, ['checkout', '--quiet', '--detach', baseCommit]);
    copyFileSync(path.join(root, 'ops/admin-live/release-checkpoint.mjs'), path.join(repo, 'ops/admin-live/release-checkpoint.mjs'));
    const sync = path.join(repo, 'ops/admin-live/Sync-AdminMain.ps1'); writeFileSync(sync, readFileSync(sync, 'utf8') + '\n# Synthetic ops-only checkpoint candidate.\n');
    command(repo, ['add', '--', 'ops/admin-live/release-checkpoint.mjs', 'ops/admin-live/Sync-AdminMain.ps1']); command(repo, ['commit', '--quiet', '-m', 'Synthetic ops-only candidate for persistent store rehearsal']);
    // The existing package preparer checks the real contract build. These are
    // ignored generated dependencies, never part of a candidate product tree.
    dependencies(repo, baseCommit);
    const contracts = spawnSync(process.execPath, [path.join(repo, 'scripts/ensure-workspace-contracts.mjs'), '--repo-root', repo, '--check'], { env, windowsHide: true, encoding: 'utf8' });
    equal(contracts.status, 0, 'Isolated contracts must be prepared: ' + contracts.stderr + contracts.stdout);
    for (const [key, value] of Object.entries(env)) if (key.startsWith('GIT_')) process.env[key] = value;
    for (const key of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS', 'GIT_ASKPASS', 'SSH_ASKPASS']) delete process.env[key];
    packageDirectory = path.join(temporary, 'prepared-package'); const prepared = api.preparePackage({ repoRoot: repo, baseCommit, candidateCommit: command(repo, ['rev-parse', 'HEAD']), outputDirectory: packageDirectory });
    manifest = prepared.manifest; manifestSha256 = prepared.manifestSha256;
  }
  negativeInputs(packageDirectory, manifestSha256, manifest);
  equal(manifest.base.commit, baseCommit, 'Continuity starts from the verified package base or captured current HEAD');
  equal(manifest.rollback.tree, manifest.base.tree, 'Rollback is the exact whole baseline tree'); equal(manifest.return.tree, manifest.candidate.tree, 'Return is exact candidate tree');
  for (const phase of ['base', 'candidate', 'rollback', 'return']) {
    equal(api.protectedTreeHash(repo, manifest[phase].commit), manifest.protectedTreeHash, 'Every actual phase preserves all app/server/package/dependency/startup bytes outside the explicit ops-only allowlist');
  }
  if (packageMode) { command(repo, ['checkout', '--quiet', '--detach', manifest.base.commit]); dependencies(repo, baseCommit); }
  function advance(phase) {
    // One isolated checkout, sequential exact commits, fresh processes: no
    // imported module or authority lease can accidentally survive a phase.
    command(repo, ['checkout', '--quiet', '--detach', manifest[phase].commit]);
    equal(command(repo, ['rev-parse', 'HEAD']), manifest[phase].commit, 'Store worker executes the exact prepared ' + phase + ' commit');
    return runPhase(phase, repo);
  }
  mkdirSync(data);
  advance('base'); advance('candidate');
  runPhase('crash', repo, 77);
  const residue = path.join(data, 'graph'), pending = readdirSync(residue).filter(name => name.startsWith('gridiron-queens.json') && name.endsWith('.pending'));
  equal(pending.length, 1, 'The actual interrupted writer produced a retained pending publication');
  const pendingPath = path.join(residue, pending[0]), pendingBytes = readFileSync(pendingPath), peerPath = path.join(residue, 'gridiron-queens.json'), peerBytes = readFileSync(peerPath);
  for (const phase of ['rollback', 'return']) {
    advance(phase);
    equal(readFileSync(pendingPath), pendingBytes, 'Actual ' + phase + ' code preserves exact interrupted pending bytes');
    equal(readFileSync(peerPath), peerBytes, 'Actual ' + phase + ' code preserves the last published peer graph rather than adopting the interrupted command');
  }
  equal(pending.length, 1, 'Return leaves the interrupted pending writer preserved');
  const control = JSON.parse(readFileSync(path.join(data, 'fixture-control.json'))); equal(control.authority, { role: 'member', expired: true }, 'Normal rollback never restores earlier authorization');
  console.log(JSON.stringify({ ok: true, suite: 'release-checkpoint-state', checks, syntheticOnly: true, actualPreparedPackage: packageMode, manifestSha256, phases: Object.fromEntries(['base', 'candidate', 'rollback', 'return'].map(phase => [phase, manifest[phase].commit])), stateRestores: 0, providerCallsAfterSeed: 0, pendingSha256: hash(readFileSync(path.join(residue, pending[0]))) }));
} finally {
  for (const [key, value] of Object.entries(originalGitEnvironment)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  const absolute = realpathSync(temporary), parent = realpathSync(tmpdir()); assert.ok(path.dirname(absolute) === parent && path.basename(absolute).startsWith('pf-checkpoint-state-'));
  rmSync(absolute, { recursive: true, force: true });
}
