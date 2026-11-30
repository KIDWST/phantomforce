import { spawnSync } from "node:child_process";
import { join } from "node:path";

if (process.platform !== "win32") {
  console.log("Windows DPAPI/launcher fixtures require the Windows release host; no platform coverage claimed.");
} else {
  const shells = [join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), "pwsh"];
  const fixtures = ["Test-RecoverLegacySocialPrivateFiles.ps1", "Test-HermesLegacySocialStartup.ps1", "Test-HermesGoogleStartup.ps1"];
  for (const shell of shells) for (const fixture of fixtures) {
    const result = spawnSync(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join("ops", "admin-live", fixture)], { stdio: "inherit", windowsHide: true, timeout: 180_000 });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
  console.log("PASS actual Windows PowerShell 5 / PowerShell 7 recovery, leased DPAPI cutover, and existing Google/Meta launcher fixtures.");
}
