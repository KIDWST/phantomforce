import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

if (process.platform !== 'win32') {
  console.log('Social accounts startup broker fixtures require the Windows release host; no Windows coverage claimed.');
} else {
  for (const shell of [join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), 'pwsh']) {
    const result = spawnSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join('ops', 'admin-live', 'Test-HermesSocialAccountsStartup.ps1')], { stdio: 'inherit', windowsHide: true, timeout: 180_000 });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
  console.log('PASS isolated social accounts migration broker/startup on Windows PowerShell5 and7; no production roots, services or provider calls.');
}
