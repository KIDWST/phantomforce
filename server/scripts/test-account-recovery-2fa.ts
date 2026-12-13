/* API verification for the complete account lifecycle in disposable PostgreSQL:
   provision a user -> recover username -> forgot/reset password -> login ->
   2FA setup/confirm -> login challenge -> 2FA verify -> disable.

   Requires a running server with PHANTOMFORCE_AUTH_PROVIDER=database and
   non-production dev previews enabled for reset-token visibility. */

import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

const BASE = process.env.BASE ?? "http://127.0.0.1:5391";
const runId = Date.now().toString(36);
const email = `recovery-${runId}@phantomforce.local`;
const username = `recovery_${runId}`;
const firstPassword = "first-password-123";
const secondPassword = "second-password-456";

const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);
const database = new URL(process.env.DATABASE_URL || "postgresql://invalid/");
const server = new URL(BASE);
if (!["postgresql:", "postgres:"].includes(database.protocol) || !loopback.has(database.hostname)
  || database.pathname !== "/phantomforce_account_test" || server.protocol !== "http:" || !loopback.has(server.hostname)) {
  throw new Error("Account recovery fixtures require the dedicated loopback Postgres and HTTP test server.");
}

let pass = 0;
let fail = 0;

function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail.slice(0, 180)}` : ""}`);
  ok ? pass++ : fail++;
}

async function api(path: string, options: { method?: string; token?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const response = await fetch(`${BASE}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, ok: response.ok, json, cacheControl: response.headers.get("cache-control") };
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Decode(value: string) {
  const clean = value.replace(/=+$/g, "").replace(/\s+/g, "").toUpperCase();
  let bits = 0;
  let current = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch);
    if (idx < 0) continue;
    current = (current << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((current >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function totp(secret: string, atMs = Date.now()) {
  const counter = Math.floor(atMs / 1000 / 30);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", base32Decode(secret)).update(msg).digest();
  const offset = digest[digest.length - 1] & 0xf;
  const code = ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, "0");
}

async function login(identifier: string, password: string) {
  return api("/auth/login", { method: "POST", body: { email: identifier, password } });
}

const closedResponse = { ok: false, error: "signup_closed", message: "PhantomForce access is managed by the owner." };
for (const path of ["/auth/signup", "/auth/register"]) {
  const response = await api(path, { method: "POST", body: {
    email: `closed-${runId}@example.invalid`, username: `closed_${runId}`, name: "Closed fixture",
    organizationName: "Closed test workspace", password: firstPassword,
  } });
  check(`${path} denies public signup with the exact uncached response`, response.status === 403
    && response.cacheControl?.split(",").some(directive => directive.trim() === "no-store") === true
    && isDeepStrictEqual(response.json, closedResponse), `HTTP ${response.status}`);
}
const discovery = await api("/sessions");
check("Public account discovery retains login without advertising signup", discovery.status === 200
  && discovery.json.auth?.customerLoginEndpoint === "/auth/login"
  && !Object.hasOwn(discovery.json.auth, "customerRegisterEndpoint"), `HTTP ${discovery.status}`);

const { createSelfServeAccount } = await import("../src/access/user-accounts.js");
const { prisma } = await import("../src/access/prisma-runtime.js");
const fixtureBase = resolve(tmpdir());
const customizationRoot = await mkdtemp(join(fixtureBase, "pf-account-recovery-fixture-"));
const previousCustomizationRoot = process.env.PHANTOMFORCE_CUSTOMIZATION_DIR;
try {
  process.env.PHANTOMFORCE_CUSTOMIZATION_DIR = customizationRoot;
  const fixture = await createSelfServeAccount({ email, username, name: "Recovery Test", organizationName: "Recovery Test Workspace", password: firstPassword });
  check("Direct fixture provisioning creates a user and Starter workspace", fixture.ok && Boolean(fixture.userId && fixture.orgId));
  if (!fixture.ok) throw new Error(`Recovery fixture provisioning failed: ${fixture.error}`);
} finally {
  if (previousCustomizationRoot === undefined) delete process.env.PHANTOMFORCE_CUSTOMIZATION_DIR;
  else process.env.PHANTOMFORCE_CUSTOMIZATION_DIR = previousCustomizationRoot;
  await prisma?.$disconnect();
  if (dirname(resolve(customizationRoot)) === fixtureBase) await rm(customizationRoot, { recursive: true, force: true });
}

const usernameRecovery = await api("/auth/forgot-username", { method: "POST", body: { email } });
check("forgot username queues recovery and dev preview returns username", usernameRecovery.status === 200 && usernameRecovery.json.preview?.username === username, JSON.stringify(usernameRecovery.json));

const forgotPassword = await api("/auth/forgot-password", { method: "POST", body: { identifier: username } });
const resetToken = forgotPassword.json.preview?.resetToken;
check("forgot password queues reset and dev preview returns reset token", forgotPassword.status === 200 && !!resetToken, `HTTP ${forgotPassword.status}`);

const reset = await api("/auth/reset-password", { method: "POST", body: { token: resetToken, password: secondPassword } });
check("reset password accepts token", reset.status === 200, JSON.stringify(reset.json));

const oldLogin = await login(username, firstPassword);
check("old password no longer works", oldLogin.status === 401, JSON.stringify(oldLogin.json));

const newLogin = await login(username, secondPassword);
check("new password login works", newLogin.status === 200 && newLogin.json.token, `HTTP ${newLogin.status}`);
const token = newLogin.json.token as string;

const setup2fa = await api("/auth/2fa/setup", { method: "POST", token, body: {} });
check("2FA setup returns authenticator secret", setup2fa.status === 200 && setup2fa.json.secret && setup2fa.json.otpauthUrl, `HTTP ${setup2fa.status}`);
const code = totp(setup2fa.json.secret);

const confirm2fa = await api("/auth/2fa/confirm", { method: "POST", token, body: { code } });
const backupCode = confirm2fa.json.backupCodes?.[0];
check("2FA confirm enables authenticator and returns one-time backup codes", confirm2fa.status === 200 && confirm2fa.json.backupCodes?.length >= 8 && !!backupCode, `HTTP ${confirm2fa.status}`);

await api("/auth/logout", { method: "POST", token, body: {} });

const challengedLogin = await login(username, secondPassword);
check("login now requires 2FA instead of returning session token", challengedLogin.status === 200 && challengedLogin.json.requires2fa && challengedLogin.json.challengeToken && !challengedLogin.json.token, `HTTP ${challengedLogin.status}`);

const verify2fa = await api("/auth/2fa/verify", {
  method: "POST",
  body: { challengeToken: challengedLogin.json.challengeToken, code: totp(setup2fa.json.secret) },
});
check("2FA verify returns authenticated session token", verify2fa.status === 200 && verify2fa.json.token, `HTTP ${verify2fa.status}`);

await api("/auth/logout", { method: "POST", token: verify2fa.json.token, body: {} });
const backupChallengedLogin = await login(username, secondPassword);
const verifyBackup = await api("/auth/2fa/verify", {
  method: "POST",
  body: { challengeToken: backupChallengedLogin.json.challengeToken, code: backupCode },
});
check("2FA backup code can sign in once", verifyBackup.status === 200 && verifyBackup.json.token, `HTTP ${verifyBackup.status}`);

const regenerateBackup = await api("/auth/2fa/recovery-codes", {
  method: "POST",
  token: verifyBackup.json.token,
  body: { code: totp(setup2fa.json.secret) },
});
check("2FA recovery codes can be regenerated after authenticator proof", regenerateBackup.status === 200 && regenerateBackup.json.backupCodes?.length >= 8, `HTTP ${regenerateBackup.status}`);

const disable2fa = await api("/auth/2fa/disable", {
  method: "POST",
  token: verifyBackup.json.token,
  body: { code: totp(setup2fa.json.secret) },
});
check("2FA disable accepts current authenticator code", disable2fa.status === 200, JSON.stringify(disable2fa.json));

await api("/auth/logout", { method: "POST", token: verifyBackup.json.token, body: {} });
const plainLoginAgain = await login(username, secondPassword);
check("login works without 2FA after disable", plainLoginAgain.status === 200 && plainLoginAgain.json.token && !plainLoginAgain.json.requires2fa, `HTTP ${plainLoginAgain.status}`);

console.log(fail ? `${fail} FAILURES (${pass} passed)` : `ALL ${pass} PASS`);
process.exit(fail ? 1 : 0);
