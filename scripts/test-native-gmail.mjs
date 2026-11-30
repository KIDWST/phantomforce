import { spawnSync } from "node:child_process";
const files = ["encryption", "configuration", "operator-routes", "profile", "store", "slot-pending", "registry", "lifecycle", "runtime", "authorization", "http", "service"];
for (const name of files) {
  console.log(`Native Gmail fixture: ${name}`);
  const result = spawnSync(process.execPath, ["--import", "tsx", `server/scripts/test-native-gmail-${name}.ts`], { stdio: "inherit", windowsHide: true, timeout: 120_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
if (process.platform === "win32") {
  const shell = `${process.env.SystemRoot || "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
  for (const file of ["ops/admin-live/Test-RecoverGooglePrivateLocks.ps1", "ops/admin-live/Test-GoogleWriterInventory.ps1", "ops/admin-live/Test-HermesGoogleStartup.ps1"]) {
    const result = spawnSync(shell, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file], { stdio: "inherit", windowsHide: true, timeout: 120_000 });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status || 1);
  }
}
for (const args of [["--import", "tsx", "server/scripts/test-native-google-startup.ts"], ["scripts/test-native-google-load-env.mjs"]]) {
  const result = spawnSync(process.execPath, args, { stdio: "inherit", windowsHide: true, timeout: 120_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
