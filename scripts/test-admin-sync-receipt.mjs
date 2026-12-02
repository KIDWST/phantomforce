import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const script = fileURLToPath(new URL('../ops/admin-live/Test-AdminSyncReceipt.ps1', import.meta.url));
const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
const shells = process.platform === 'win32' ? ['powershell.exe', 'pwsh.exe'] : ['pwsh'];
const temporary = mkdtempSync(path.join(tmpdir(), 'pf-admin-sync-native-'));
const environment = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(temporary, 'empty-gitconfig'), GIT_TERMINAL_PROMPT: '0' };
writeFileSync(environment.GIT_CONFIG_GLOBAL, '');
for (const name of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_ASKPASS', 'SSH_ASKPASS']) delete environment[name];
const hash = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
const configuration = value => Buffer.from(JSON.stringify(value)).toString('base64');
let nativeChecks = 0;
function equal(actual, expected, message) { assert.deepEqual(actual, expected, message); nativeChecks++; }
function check(value, message) { assert.ok(value, message); nativeChecks++; }
function write(root, relative, bytes) { const target = path.join(root, relative); mkdirSync(path.dirname(target), { recursive: true }); writeFileSync(target, bytes); return target; }
function git(root, args, encoding = 'utf8') {
  const result = spawnSync('git', ['-C', root, ...args], { encoding, env: environment, windowsHide: true, timeout: 20000, maxBuffer: 2 * 1024 * 1024 });
  assert.ifError(result.error); assert.equal(result.status, 0, 'Owned fixture Git ' + args[0] + ' failed: ' + result.stderr);
  return Buffer.isBuffer(result.stdout) ? result.stdout : result.stdout.trim();
}
function commit(root, message) { git(root, ['add', '--all']); git(root, ['commit', '--quiet', '-m', message]); return git(root, ['rev-parse', 'HEAD']); }
function powershell(shell, file, localAppData) {
  const result = spawnSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { encoding: 'utf8', env: { ...environment, ...(localAppData ? { LOCALAPPDATA: localAppData } : {}) }, windowsHide: true, timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
  assert.ifError(result.error); assert.equal(result.status, 0, `${shell}: ${result.stdout}\n${result.stderr}`);
  return result;
}

function portableHash(shell, index) {
  const root = path.join(temporary, 'portable-hash-' + index), ops = path.join(root, 'ops'); mkdirSync(ops, { recursive: true });
  const publicBytes = readFileSync(path.join(sourceRoot, 'ops/admin-live/admin-static-server.mjs'));
  const values = [Buffer.alloc(0), publicBytes, Buffer.concat([publicBytes, Buffer.from('\r\n// Independent changed public source\0\xff')])];
  const samples = values.map((bytes, i) => ({ source: write(root, 'sample-' + i + '.bin', bytes), expected: hash(bytes) }));
  const config = configuration({ source: path.join(sourceRoot, 'ops/admin-live/Sync-AdminMain.ps1'), extracted: path.join(ops, 'exact-production-hash.ps1'), samples });
  const file = write(ops, 'portable-boundary.ps1', String.raw`
$ErrorActionPreference='Stop'
$fixture=([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${config}')) | ConvertFrom-Json)
$tokens=$null; $parseErrors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile($fixture.source,[ref]$tokens,[ref]$parseErrors)
if($parseErrors.Count -ne 0){throw 'Native hash source parse failed.'}
$function=@($ast.EndBlock.Statements | Where-Object {$_ -is [Management.Automation.Language.FunctionDefinitionAst] -and $_.Name -ceq 'Get-PFAdminStaticSourceHash'})
if($function.Count -ne 1){throw 'Exact production portable hash function required.'}
$exactSource=$function[0].Extent.Text
[IO.File]::WriteAllText($fixture.extracted,$exactSource,(New-Object Text.UTF8Encoding($false)))
. $fixture.extracted
$global:blockedHashCalls=0
function global:Get-FileHash { $global:blockedHashCalls++; throw 'GET_FILE_HASH_MUST_NOT_BE_USED' }
$checks=0
foreach($sample in $fixture.samples){
  [IO.File]::WriteAllBytes((Join-Path $PSScriptRoot 'admin-static-server.mjs'),[IO.File]::ReadAllBytes($sample.source))
  $actual=Get-PFAdminStaticSourceHash
  if($actual -isnot [string] -or $actual -cnotmatch '^[a-f0-9]{16}$' -or $actual -cne $sample.expected){throw 'Portable source hash differs from independent Node SHA256.'}
  $checks++
}
$target=Join-Path $PSScriptRoot 'admin-static-server.mjs'
$exclusive=[IO.File]::Open($target,[IO.FileMode]::Open,[IO.FileAccess]::Write,[IO.FileShare]::None);$exclusive.Dispose();$checks++
[IO.File]::Delete($target)
$missingRejected=$false;try{$null=Get-PFAdminStaticSourceHash}catch{$missingRejected=$true}
if(-not $missingRejected -or $global:blockedHashCalls -ne 0){throw 'Portable hash failed closed/dependency boundary.'};$checks++
[Console]::WriteLine('PF_PORTABLE_HASH_RESULT|'+(ConvertTo-Json -Compress @{checks=$checks;blockedHashCalls=$global:blockedHashCalls;source=$exactSource;missingRejected=$missingRejected}))
`);
  const result = powershell(shell, file), line = result.stdout.split(/\r?\n/u).find(row => row.startsWith('PF_PORTABLE_HASH_RESULT|'));
  check(line, shell + ' returns the native portable hash receipt');
  const receipt = JSON.parse(line.slice('PF_PORTABLE_HASH_RESULT|'.length));
  check(readFileSync(path.join(sourceRoot, 'ops/admin-live/Sync-AdminMain.ps1'), 'utf8').includes(receipt.source), 'Portable boundary executed the exact current production AST extent');
  equal(receipt.checks, 5, shell + ' verifies empty/public/changed bytes, stream release and missing source');
  equal(receipt.blockedHashCalls, 0, shell + ' portable hash never invokes the deliberately forbidden cmdlet');
  equal(receipt.missingRejected, true, shell + ' missing source never becomes a fake valid hash');
}

function nativeFastForward(shell, index, autoCrlf, baseline, oldSource) {
  const root = path.join(temporary, 'native-ff-' + index + '-' + autoCrlf + (oldSource ? '-old-control' : '')), repo = path.join(root, 'repo'), remote = path.join(root, 'remote.git'); mkdirSync(root);
  git(root, ['init', '--quiet', '--bare', '--initial-branch=main', remote]); git(root, ['init', '--quiet', '--initial-branch=main', repo]);
  git(repo, ['config', 'user.name', 'Native sync fixture']); git(repo, ['config', 'user.email', 'fixture@example.test']); git(repo, ['config', 'core.autocrlf', autoCrlf]);
  const staticBytes = readFileSync(path.join(sourceRoot, 'ops/admin-live/admin-static-server.mjs')), staticHash = hash(staticBytes), contracts = 'b'.repeat(64);
  write(repo, '.gitignore', 'app/.phantomforce-sync.json\n');
  write(repo, 'ops/admin-live/Sync-AdminMain.ps1', oldSource || readFileSync(path.join(sourceRoot, 'ops/admin-live/Sync-AdminMain.ps1')));
  write(repo, 'ops/admin-live/hermes-runtime-state.ps1', readFileSync(path.join(sourceRoot, 'ops/admin-live/hermes-runtime-state.ps1')));
  write(repo, 'ops/admin-live/admin-static-server.mjs', staticBytes); write(repo, 'app/index.html', 'Synthetic native sync fixture.\n');
  write(repo, 'ops/admin-live/Start-AdminLive.ps1', 'param($RepoRoot,$Port,[switch]$StopExisting) $global:PFNativeSync.staticStarts++\n');
  write(repo, 'ops/admin-live/Start-Hermes.ps1', String.raw`param($RepoRoot,$Port,$Commit,[switch]$StopExisting)
$row=$global:PFNativeSync;$row.apiStarts++;$row.apiCommit=$Commit
foreach($family in @('Native Google','Native Meta','Legacy social','Workforce')){Write-Output ($family+' startup maintenance ready: true')}
`);
  const candidate = commit(repo, 'Current production portable hash updater');
  for (const [name, bytes] of Object.entries(baseline)) write(repo, 'ops/admin-live/' + name, bytes);
  const target = commit(repo, 'Prior exact public updater source tree');
  git(repo, ['remote', 'add', 'origin', remote]); git(repo, ['push', '--quiet', 'origin', 'main']);
  git(repo, ['switch', '--quiet', '--detach', candidate]); git(repo, ['branch', '--force', 'main', candidate]); git(repo, ['switch', '--quiet', 'main']);
  equal(git(repo, ['rev-parse', 'HEAD']), candidate, 'Real native FF starts from exact current source');
  equal(git(repo, ['rev-parse', 'origin/main']), target, 'Real native FF has an actual local-bare target');
  const config = configuration({ root: repo, initial: candidate, target, staticHash, contracts, oldControl: !!oldSource });
  const file = write(root, 'native-full-sync.ps1', String.raw`
$ErrorActionPreference='Stop'
$global:PFNativeSync=([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${config}')) | ConvertFrom-Json)
$row=$global:PFNativeSync
$row | Add-Member NoteProperty apiCommit $row.initial
$row | Add-Member NoteProperty apiStarts 0
$row | Add-Member NoteProperty staticStarts 0
$row | Add-Member NoteProperty nodeCalls 0
$row | Add-Member NoteProperty blockedHashCalls 0
$row | Add-Member NoteProperty reads ([Collections.Generic.List[string]]::new())
if($row.oldControl){
  # Deterministic failure control: old exact public source still depends on a
  # cmdlet absent from the actual PS5 host. This supplies NO successful hash.
  function global:Get-FileHash {$global:PFNativeSync.blockedHashCalls++;throw 'NATIVE_HASH_DEPENDENCY_FORBIDDEN'}
}
function global:node {
  $row=$global:PFNativeSync;$row.nodeCalls++;$global:LASTEXITCODE=0
  if(($args -join ' ') -notmatch 'ensure-workspace-contracts.mjs.+--repo-root.+--check'){throw 'Unexpected synthetic Node call.'}
  return ('{"sourceHash":"'+$row.contracts+'"}')
}
function global:netstat {'TCP 127.0.0.1:36177 0.0.0.0:0 LISTENING 1111';'TCP 127.0.0.1:36190 0.0.0.0:0 LISTENING 2222'}
function global:Start-Sleep {param([int]$Milliseconds,[int]$Seconds)}
function global:Invoke-RestMethod {
  param([string]$Uri,[int]$TimeoutSec,[int]$MaximumRedirection)
  $row=$global:PFNativeSync;$row.reads.Add($Uri)
  if($TimeoutSec -gt 6 -or $MaximumRedirection -ne 0){throw 'Unbounded synthetic HTTP call.'}
  if($Uri -ceq 'http://127.0.0.1:36177/health'){return [pscustomobject]@{ok=$true;service='phantomforce-admin-static';root=$row.root;source_hash=$row.staticHash;jobs_running=0}}
  if($Uri -ceq 'http://127.0.0.1:36190/health'){return [pscustomobject]@{ok=$true;service='phantomforce-server';commit=$row.apiCommit;contractsSourceHash=$row.contracts;workforceStartupReady=$true}}
  throw 'Real or external HTTP is forbidden in native sync fixture.'
}
# There is NO git function. Fixed-source cases have NO Get-FileHash definition.
# Every Git call, including fetch/merge/OID checks, uses the real local fixture.
$failed=$false
try{& (Join-Path $row.root 'ops/admin-live/Sync-AdminMain.ps1') -RepoRoot $row.root -Port 36177 -HermesPort 36190}catch{$failed=$true;if(-not $row.oldControl){throw}}
$row | Add-Member NoteProperty syncFailed $failed
[Console]::WriteLine('PF_NATIVE_SYNC_RESULT|'+(ConvertTo-Json -Compress -Depth 6 $row))
`);
  const result = powershell(shell, file, path.join(root, 'local-app-data')), line = result.stdout.split(/\r?\n/u).find(row => row.startsWith('PF_NATIVE_SYNC_RESULT|'));
  check(line, shell + ' real native Git FF returns its full-script receipt');
  const receipt = JSON.parse(line.slice('PF_NATIVE_SYNC_RESULT|'.length)), manifest = JSON.parse(readFileSync(path.join(repo, 'app/.phantomforce-sync.json'), 'utf8'));
  equal(git(repo, ['rev-parse', 'HEAD']), target, shell + ' actual native merge advances to the prior source tree');
  equal(git(repo, ['status', '--porcelain', '--untracked-files=normal']), '', 'Native FF leaves its synthetic repository clean');
  if (oldSource) {
    equal(receipt.syncFailed, true, 'Exact old updater control reproduces failure when its hash cmdlet is unavailable');
    check(receipt.blockedHashCalls >= 2, 'Old control exercises early caught hash and final uncaught hash dependency');
    equal(manifest.sync_status, 'blocked', 'Old native FF failure cannot publish a verified success receipt');
    equal(manifest.commit, target, 'Blocked old receipt names the actual FF target rather than losing source lineage');
    equal(receipt.staticStarts, 1, 'Old hash failure reproduces the unnecessary static restart');
    equal(receipt.apiStarts, 1, 'Old control still reaches inert target API launch before its final hash failure');
    check(!result.stdout.includes('synced and verified'), 'Old control never produces a false verified success notice');
    return;
  }
  equal(receipt.syncFailed, false, 'Fixed updater finishes its native FF receipt path');
  equal(receipt.blockedHashCalls, 0, 'Fixed full-script case uses no synthetic successful hash implementation');
  equal(manifest.sync_status, 'ok', shell + ' whole Sync publishes a verified receipt after real native FF');
  equal(manifest.commit, target, 'Verified receipt names the actual target HEAD');
  equal(manifest.native_startup_observation, 'launcher_reported_ready', 'All four actual inert launch observations are retained');
  equal(receipt.apiCommit, target, 'Only inert API launcher is rebound to the actual fixture target');
  equal(receipt.apiStarts, 1, 'Expected fixture API restart occurs once');
  equal(receipt.staticStarts, 0, 'Portable source hash avoids the previously unnecessary static restart');
  equal(receipt.nodeCalls, 3, 'Current and final contracts checks complete through existing boundaries');
  check(receipt.reads.length >= 4 && receipt.reads.every(uri => /^http:\/\/127\.0\.0\.1:(36177|36190)\/health$/u.test(uri)), 'All health observations are confined to inert synthetic loopback calls');
  check(result.stdout.includes('synced and verified'), 'Native FF never substitutes a launcher return for the verified success notice');
  equal(git(repo, ['rev-parse', 'HEAD:ops/admin-live/Sync-AdminMain.ps1']), git(repo, ['hash-object', '--path', 'ops/admin-live/Sync-AdminMain.ps1', path.join(repo, 'ops/admin-live/Sync-AdminMain.ps1')]), 'Actual source file replacement matches the committed prior tree');
}

try {
  // Only public checked-in updater/helper bytes are read from this historical
  // baseline. All actual Git mutations/transports below stay in owned temp Git.
  const baseline = Object.fromEntries(['Sync-AdminMain.ps1', 'hermes-runtime-state.ps1'].map(name => [name, git(sourceRoot, ['show', 'dc155808:ops/admin-live/' + name], 'buffer')]));
  const oldRollback = Object.fromEntries(['Sync-AdminMain.ps1', 'hermes-runtime-state.ps1'].map(name => [name, git(sourceRoot, ['show', '6f9e4a74:ops/admin-live/' + name], 'buffer')]));
  for (const [index, shell] of shells.entries()) {
    const result = powershell(shell, script);
    assert.match(result.stdout, /Admin sync receipt: \d+ production validator\/full-script checks passed/u); process.stdout.write(`${shell}: ${result.stdout.trim()}\n`);
    portableHash(shell, index);
    for (const autoCrlf of ['false', 'true']) nativeFastForward(shell, index, autoCrlf, baseline);
    nativeFastForward(shell, index, 'true', oldRollback, baseline['Sync-AdminMain.ps1']);
  }
  process.stdout.write(`Native admin sync: ${nativeChecks} fresh-host/portable-hash/real-local-Git-FF checks passed; no provider or production service operations.\n`);
} finally {
  const absolute = realpathSync(temporary), parent = realpathSync(tmpdir());
  assert.ok(path.dirname(absolute) === parent && path.basename(absolute).startsWith('pf-admin-sync-native-'), 'Cleanup stays inside this owned synthetic fixture');
  rmSync(absolute, { recursive: true, force: true });
}
