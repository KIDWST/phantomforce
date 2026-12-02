import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const script = fileURLToPath(new URL('../ops/admin-live/Test-AdminSyncReceipt.ps1', import.meta.url));
const shells = process.platform === 'win32' ? ['powershell.exe', 'pwsh.exe'] : ['pwsh'];
for (const shell of shells) {
  const result = spawnSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 1024 * 1024 });
  assert.ifError(result.error); assert.equal(result.status, 0, `${shell}: ${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /Admin sync receipt: \d+ production validator\/full-script checks passed/u); process.stdout.write(`${shell}: ${result.stdout.trim()}\n`);
}
