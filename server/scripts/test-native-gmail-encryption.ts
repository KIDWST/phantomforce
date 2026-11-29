import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { loadNativeGoogleEncryption, NativeGoogleEncryptionError, nativeGoogleEncryptionStatus } from "../src/connectors/native-gmail-encryption.js";

const script = fileURLToPath(import.meta.url);
const fixtureEnv = (root: string) => ({ LOCALAPPDATA: root, PHANTOMFORCE_GOOGLE_DATA_DIR: join(root, "native") });
if (process.argv[2] === "--fixture-child") {
  const result = await loadNativeGoogleEncryption(fixtureEnv(process.argv[3]), { bootstrap: true });
  // Never print even synthetic generated key material or fingerprints.
  console.log(JSON.stringify({ ready: result.ready, created: result.created }));
} else {
  let checks = 0;
  function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
  async function rejects(work: Promise<unknown>, code: string) {
    await assert.rejects(work, (error: unknown) => error instanceof NativeGoogleEncryptionError && error.code === code
      && !error.message.includes("fixture-secret") && !error.message.includes("protectedData")); checks++;
  }
  async function child(root: string) {
    return new Promise<{ ready: boolean; created: boolean }>((resolveResult, reject) => {
      const job = spawn(process.execPath, ["--import", "tsx", script, "--fixture-child", root], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      job.stdout.on("data", value => { stdout += value; }); job.stderr.on("data", value => { stderr += value; }); job.on("error", reject);
      job.on("close", code => { if (code !== 0) reject(new Error("Private-key fixture child failed: " + stderr.slice(0, 200))); else resolveResult(JSON.parse(stdout)); });
    });
  }
  const root = await mkdtemp(join(tmpdir(), "phantomforce-google-encryption-"));
  try {
    const noKeyRoot = join(root, "unconfigured"), env = fixtureEnv(noKeyRoot);
    const unconfigured = await loadNativeGoogleEncryption(env);
    check(!unconfigured.ready && !unconfigured.created, "Read-only status never generates an unconfigured key");
    await assert.rejects(readdir(env.PHANTOMFORCE_GOOGLE_DATA_DIR), { code: "ENOENT" }); checks++;
    const configuredSecret = "fixture-secret-configured-stable-master-at-least-32";
    const explicit = await loadNativeGoogleEncryption({ ...env, PHANTOMFORCE_OAUTH_VAULT_SECRET: configuredSecret });
    check(explicit.ready && explicit.secret === configuredSecret && explicit.source === "environment" && !explicit.created, "Explicit operator environment key remains authoritative and is not copied into a file");
    check(!JSON.stringify(nativeGoogleEncryptionStatus(explicit)).includes(configuredSecret) && Object.keys(nativeGoogleEncryptionStatus(explicit)).length === 2, "Public diagnostics cannot expose private key values, paths or fingerprints");
    await rejects(loadNativeGoogleEncryption({ ...env, PHANTOMFORCE_OAUTH_VAULT_SECRET: "short" }, { bootstrap: true }), "GOOGLE_KEY_INVALID");
    await rejects(loadNativeGoogleEncryption({ ...env, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "../bad" }), "GOOGLE_KEY_INVALID");
    const codeRoot = resolve(dirname(script), "../..", "app");
    await rejects(loadNativeGoogleEncryption({ ...env, PHANTOMFORCE_GOOGLE_DATA_DIR: codeRoot }, { bootstrap: true }), "GOOGLE_KEY_STORAGE");
    if (process.platform === "win32") {
      const concurrentRoot = join(root, "concurrent"), concurrentEnv = fixtureEnv(concurrentRoot);
      const outcomes = await Promise.all([child(concurrentRoot), child(concurrentRoot), child(concurrentRoot)]);
      check(outcomes.every(value => value.ready) && outcomes.filter(value => value.created).length === 1, "Independent bootstrap processes publish exactly one stable key");
      const file = join(concurrentEnv.PHANTOMFORCE_GOOGLE_DATA_DIR, "oauth-master.dpapi.json"), firstBytes = await readFile(file, "utf8");
      const first = await loadNativeGoogleEncryption(concurrentEnv), second = await loadNativeGoogleEncryption(concurrentEnv, { bootstrap: true });
      check(first.ready && second.ready && first.secret === second.secret && !second.created, "The current Windows user reloads the same master across processes/restarts");
      if (!first.ready) throw new Error("Fixture key missing");
      check(first.source === "windows_dpapi" && first.secret.length >= 64 && !firstBytes.includes(first.secret), "Only DPAPI ciphertext is persisted, with a cryptographically random master");
      const envelope = JSON.parse(firstBytes);
      check(envelope.protection === "windows-dpapi-current-user" && Object.keys(envelope).sort().join(",") === "protectedData,protection,version", "No plaintext key, user identity or key metadata is outside protection");
      check((await readdir(concurrentEnv.PHANTOMFORCE_GOOGLE_DATA_DIR)).join(",") === "oauth-master.dpapi.json", "Successful publication leaves no lock/pending duplicate");
      await rejects(loadNativeGoogleEncryption({ ...concurrentEnv, PHANTOMFORCE_OAUTH_VAULT_SECRET: configuredSecret }), "GOOGLE_KEY_CONFLICT");
      await rejects(loadNativeGoogleEncryption({ ...concurrentEnv, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "other-key" }), "GOOGLE_KEY_CONFLICT");
      check((await readFile(file, "utf8")) === firstBytes, "Conflicts preserve the existing protected key exactly");
      const matching = await loadNativeGoogleEncryption({ ...concurrentEnv, PHANTOMFORCE_OAUTH_VAULT_SECRET: first.secret, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: first.keyId });
      check(matching.ready && matching.source === "environment" && !matching.created, "A matching explicit key is accepted without rotation or copying");
      const damaged = JSON.parse(firstBytes); damaged.protectedData = Buffer.from("fixture-corrupt-ciphertext").toString("base64");
      await writeFile(file, JSON.stringify(damaged));
      await rejects(loadNativeGoogleEncryption(concurrentEnv, { bootstrap: true }), "GOOGLE_KEY_STORAGE");
      check((await readFile(file, "utf8")) === JSON.stringify(damaged), "A corrupt protected key is never replaced by a new random key");
      await writeFile(file, firstBytes);
      const dataRoot = join(root, "existing-data"), dataEnv = fixtureEnv(dataRoot);
      await mkdir(join(dataEnv.PHANTOMFORCE_GOOGLE_DATA_DIR, "projects", "old-project"), { recursive: true });
      const payload = join(dataEnv.PHANTOMFORCE_GOOGLE_DATA_DIR, "projects", "old-project", "saved.json");
      await writeFile(payload, "fixture-opaque-existing-data");
      await rejects(loadNativeGoogleEncryption(dataEnv, { bootstrap: true }), "GOOGLE_KEY_RECOVERY_REQUIRED");
      check((await readFile(payload, "utf8")) === "fixture-opaque-existing-data", "Missing master plus old payload preserves all data for recovery");
      await assert.rejects(readFile(join(dataEnv.PHANTOMFORCE_GOOGLE_DATA_DIR, "oauth-master.dpapi.json")), { code: "ENOENT" }); checks++;
      const legacyRoot = join(root, "legacy"), legacyEnv = fixtureEnv(legacyRoot), legacyFile = join(legacyRoot, "PhantomForce", "credentials", "google-grants", "existing.json");
      await mkdir(dirname(legacyFile), { recursive: true }); await writeFile(legacyFile, "fixture-legacy-ciphertext");
      await rejects(loadNativeGoogleEncryption(legacyEnv, { bootstrap: true }), "GOOGLE_KEY_RECOVERY_REQUIRED");
      check((await readFile(legacyFile, "utf8")) === "fixture-legacy-ciphertext", "Legacy default native stores also prevent silent key replacement");
      const caseRoot = join(root, "case-root"), caseEnv = fixtureEnv(caseRoot);
      await mkdir(caseEnv.PHANTOMFORCE_GOOGLE_DATA_DIR, { recursive: true }); await writeFile(join(caseEnv.PHANTOMFORCE_GOOGLE_DATA_DIR, "saved.json"), "fixture");
      await rejects(loadNativeGoogleEncryption({ ...caseEnv, PHANTOMFORCE_OAUTH_STATE_ROOT: caseEnv.PHANTOMFORCE_GOOGLE_DATA_DIR.toUpperCase() }, { bootstrap: true }), "GOOGLE_KEY_RECOVERY_REQUIRED");
      const outside = join(root, "outside"), alias = join(root, "alias"); await mkdir(outside);
      await symlink(outside, alias, "junction");
      await rejects(loadNativeGoogleEncryption({ ...env, PHANTOMFORCE_GOOGLE_DATA_DIR: join(alias, "new-native") }, { bootstrap: true }), "GOOGLE_KEY_STORAGE");
      check((await readdir(outside)).length === 0, "Reparse aliases cannot redirect bootstrap writes");
      const keyAliasEnv = fixtureEnv(join(root, "key-alias")); await mkdir(keyAliasEnv.PHANTOMFORCE_GOOGLE_DATA_DIR, { recursive: true });
      const sentinel = join(outside, "sentinel.json"); await writeFile(sentinel, "fixture-sentinel");
      try {
        await symlink(sentinel, join(keyAliasEnv.PHANTOMFORCE_GOOGLE_DATA_DIR, "oauth-master.dpapi.json"), "file");
        await rejects(loadNativeGoogleEncryption(keyAliasEnv, { bootstrap: true }), "GOOGLE_KEY_STORAGE");
        check((await readFile(sentinel, "utf8")) === "fixture-sentinel", "Key-file symlinks never mutate their targets");
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error; }
    } else {
      await rejects(loadNativeGoogleEncryption(env, { bootstrap: true }), "GOOGLE_KEY_PLATFORM");
    }
    console.log(`Native Google encryption: ${checks} checks passed (isolated keys; no provider calls or production configuration).`);
  } finally {
    const absolute = resolve(root), temporaryRoot = resolve(tmpdir()) + sep;
    assert.ok(absolute.startsWith(temporaryRoot) && absolute.includes("phantomforce-google-encryption-"));
    await rm(absolute, { recursive: true, force: true });
  }
}
