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
const baseCommit = 'd010ed60a04f8a7dc306f8aa4d218503bd6d8369', args = process.argv.slice(2), worker = path.join(root, 'server/scripts/fixtures/checkpoint-state-worker.mjs');
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(temporary, 'empty-gitconfig'), GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 'Synthetic state fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test', GIT_COMMITTER_NAME: 'Synthetic state fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test' };
writeFileSync(env.GIT_CONFIG_GLOBAL, '');
for (const name of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS', 'GIT_ASKPASS', 'SSH_ASKPASS']) delete env[name];
let checks = 0;
const equal = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function command(where, commandArgs) { const result = spawnSync('git', ['-C', where, ...commandArgs], { env, windowsHide: true, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 }); if (result.status !== 0 || result.error) throw Error('Synthetic Git command failed: ' + commandArgs[0] + '\n' + result.stderr); return result.stdout.trim(); }
function dependencies(where) {
  // Third-party dependencies may be reused, but the workspace contracts MUST
  // resolve inside this exact checkout, as the real preparation guard requires.
  const modules = path.join(where, 'node_modules'); mkdirSync(modules);
  for (const entry of readdirSync(path.join(root, 'node_modules'), { withFileTypes: true })) {
    if (entry.name === '@phantomforce' || !entry.isDirectory()) continue;
    if (entry.name === 'typescript') cpSync(path.join(root, 'node_modules', entry.name), path.join(modules, entry.name), { recursive: true });
    else symlinkSync(path.join(root, 'node_modules', entry.name), path.join(modules, entry.name), 'junction');
  }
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
  // Fetch ONLY baseline ancestry into an independent object store. A shared
  // clone could accidentally satisfy missing C/R/C2 bundle objects using the
  // caller's object store and turn an incomplete package into a false pass.
  command(temporary, ['init', '--quiet', repo]);
  command(repo, ['fetch', '--quiet', '--no-tags', root, baseCommit]);
  command(repo, ['config', 'core.autocrlf', process.platform === 'win32' ? 'true' : 'false']);
  command(repo, ['remote', 'add', 'origin', api.CANONICAL_REMOTE]);
  equal(existsSync(path.join(repo, '.git/objects/info/alternates')), false, 'The fixture cannot borrow future commit objects from the caller');
  let manifest, manifestSha256, packageDirectory;
  if (args.length) {
    assert.deepEqual(args.filter((_value, index) => index % 2 === 0), ['--package', '--sha256'], 'Only a package with its external exact-byte SHA-256 pin is accepted');
    packageDirectory = realpathSync(args[1]); manifestSha256 = args[3]; manifest = api.readPackage(packageDirectory, manifestSha256);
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
    dependencies(repo);
    const contracts = spawnSync(process.execPath, [path.join(repo, 'scripts/ensure-workspace-contracts.mjs'), '--repo-root', repo, '--check'], { env, windowsHide: true, encoding: 'utf8' });
    equal(contracts.status, 0, 'Isolated contracts must be prepared: ' + contracts.stderr + contracts.stdout);
    for (const [key, value] of Object.entries(env)) if (key.startsWith('GIT_')) process.env[key] = value;
    for (const key of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS', 'GIT_ASKPASS', 'SSH_ASKPASS']) delete process.env[key];
    packageDirectory = path.join(temporary, 'prepared-package'); const prepared = api.preparePackage({ repoRoot: repo, baseCommit, candidateCommit: command(repo, ['rev-parse', 'HEAD']), outputDirectory: packageDirectory });
    manifest = prepared.manifest; manifestSha256 = prepared.manifestSha256;
  }
  equal(manifest.base.commit, baseCommit, 'Continuity starts from exact verified M23, not an earlier incompatible writer');
  equal(manifest.rollback.tree, manifest.base.tree, 'Rollback is exact whole-tree M23'); equal(manifest.return.tree, manifest.candidate.tree, 'Return is exact candidate tree');
  for (const phase of ['base', 'candidate', 'rollback', 'return']) {
    equal(api.protectedTreeHash(repo, manifest[phase].commit), manifest.protectedTreeHash, 'Every actual phase preserves all app/server/package/dependency/startup bytes outside the explicit ops-only allowlist');
  }
  if (args.length) { command(repo, ['checkout', '--quiet', '--detach', manifest.base.commit]); dependencies(repo); }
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
  console.log(JSON.stringify({ ok: true, suite: 'release-checkpoint-state', checks, syntheticOnly: true, actualPreparedPackage: args.length > 0, manifestSha256, phases: Object.fromEntries(['base', 'candidate', 'rollback', 'return'].map(phase => [phase, manifest[phase].commit])), stateRestores: 0, providerCallsAfterSeed: 0, pendingSha256: hash(readFileSync(path.join(residue, pending[0]))) }));
} finally {
  for (const [key, value] of Object.entries(originalGitEnvironment)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  const absolute = realpathSync(temporary), parent = realpathSync(tmpdir()); assert.ok(path.dirname(absolute) === parent && path.basename(absolute).startsWith('pf-checkpoint-state-'));
  rmSync(absolute, { recursive: true, force: true });
}
