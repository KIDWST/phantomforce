import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, readdir, link, unlink, symlink } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { legacySocialPrivateRoots } from "../src/connectors/legacy-social-paths.js";
import { loadLegacySocialEncryption } from "../src/connectors/legacy-social-encryption.js";

let passed = 0; const check = (value: unknown, label: string) => { assert.ok(value, label); passed++; };
const root = await mkdtemp(join(tmpdir(), "pf-social-key-")), env = { PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR: join(root, "private") }, roots = legacySocialPrivateRoots(env), secret = "fixture-social-independent-master-" + "k".repeat(48);
check(!(await loadLegacySocialEncryption(env)).ready, "A normal read never bootstraps a master key");
await assert.rejects(readdir(roots.base), { code: "ENOENT" }); passed++;
const explicit = await loadLegacySocialEncryption({ ...env, PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET: secret }); check(explicit.ready && explicit.source === "environment" && explicit.secret === secret, "Explicit stable private master is supported without key persistence");
await assert.rejects(readdir(roots.base), { code: "ENOENT" }); passed++;
await assert.rejects(loadLegacySocialEncryption({ ...env, PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET: "short" }), { code: "SOCIAL_KEY_INVALID" }); passed++;
await assert.rejects(loadLegacySocialEncryption({ ...env, PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET: secret, PHANTOMFORCE_LEGACY_SOCIAL_VAULT_KEY_ID: "unsafe key" }), { code: "SOCIAL_KEY_INVALID" }); passed++;
await assert.rejects(loadLegacySocialEncryption(env, { bootstrap: true })); passed++;
await assert.rejects(readdir(roots.base), { code: "ENOENT" }); passed++;
assert.throws(() => legacySocialPrivateRoots({ PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR: "relative" })); passed++;
assert.throws(() => legacySocialPrivateRoots({ PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR: fileURLToPath(new URL("../../app", import.meta.url)) })); passed++;
assert.throws(() => legacySocialPrivateRoots({ ...env, PHANTOMFORCE_GOOGLE_DATA_DIR: roots.base })); passed++;
assert.throws(() => legacySocialPrivateRoots({ ...env, PHANTOMFORCE_GOOGLE_DATA_DIR: join(roots.base, "nested") })); passed++;
assert.throws(() => legacySocialPrivateRoots({ ...env, PHANTOMFORCE_META_DATA_DIR: root })); passed++;
await mkdir(roots.base);
await writeFile(roots.key, "corrupt original DPAPI key"); await assert.rejects(loadLegacySocialEncryption(env, { bootstrap: true }), { code: "SOCIAL_KEY_STORAGE" }); passed++;
check(await readFile(roots.key, "utf8") === "corrupt original DPAPI key", "Corrupt original key is preserved without replacement"); await unlink(roots.key);
if (process.platform === "win32") {
  async function protection(helper: string, mode: "Protect" | "Unprotect", bytes: Buffer) {
    return new Promise<Buffer>((done, reject) => { const child = spawn(join(process.env.SystemRoot || "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"), ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", fileURLToPath(new URL("../../ops/admin-live/" + helper, import.meta.url)), "-Mode", mode], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }); let output = ""; const timer = setTimeout(() => { child.kill(); reject(Error("helper timeout")); }, 7000); child.stdout.on("data", part => { output += part; if (output.length > 32768) child.kill(); }); child.stderr.resume(); child.on("error", reject); child.on("exit", code => { clearTimeout(timer); if (code !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(output)) reject(Error("private helper rejected")); else done(Buffer.from(output, "base64")); }); child.stdin.end(bytes.toString("base64")); });
  }
  const clear = Buffer.from(JSON.stringify({ purpose: "phantomforce.legacy-social.master.v1", secret, keyId: "social-v1", createdAt: new Date().toISOString() })), protectedBytes = await protection("Invoke-LegacySocialDataProtection.ps1", "Protect", clear);
  check(!protectedBytes.includes(Buffer.from(secret)), "Actual Windows DPAPI output contains no plaintext master");
  await writeFile(roots.key, JSON.stringify({ version: 1, protection: "windows-dpapi-current-user", protectedData: protectedBytes.toString("base64") }));
  const saved = await loadLegacySocialEncryption(env), again = await loadLegacySocialEncryption(env);
  check(saved.ready && again.ready && saved.secret === secret && again.secret === secret && !saved.created && !again.created, "Pinned saved key survives an actual DPAPI read/restart");
  await assert.rejects(protection("Invoke-MetaDataProtection.ps1", "Unprotect", protectedBytes)); passed++;
  await assert.rejects(protection("Invoke-GoogleDataProtection.ps1", "Unprotect", protectedBytes)); passed++;
  await assert.rejects(loadLegacySocialEncryption({ ...env, PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET: "different-master-" + "q".repeat(48) }), { code: "SOCIAL_KEY_CONFLICT" }); passed++;
  await assert.rejects(loadLegacySocialEncryption({ ...env, PHANTOMFORCE_LEGACY_SOCIAL_VAULT_KEY_ID: "replacement" }), { code: "SOCIAL_KEY_CONFLICT" }); passed++;
  const alias = join(root, "key-hardlink"); await link(roots.key, alias); await assert.rejects(loadLegacySocialEncryption(env), { code: "SOCIAL_KEY_STORAGE" }); passed++; await unlink(alias);
  const target = join(root, "physical"), junction = join(root, "alias"); await mkdir(target); await symlink(target, junction, "junction"); await assert.rejects(loadLegacySocialEncryption({ PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR: junction, PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET: secret }), { code: "SOCIAL_KEY_STORAGE" }); passed++;
  clear.fill(0); protectedBytes.fill(0);
}
console.log(`PASS legacy social encryption: ${passed} private path/master/actual Windows domain checks; no provider data.`);
