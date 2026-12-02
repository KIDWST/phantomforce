/** Dedicated workforce recovery capability. It cannot authorize Google, Meta,
 * social custody, workflow enablement, publishing or arbitrary graph replay. */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { connect, type Socket } from "node:net";
import { join, resolve } from "node:path";
import { z } from "zod";
const recoveryFail = (code = "WORKFORCE_RECOVERY_LEASE"): never => { throw Object.assign(new Error("Controlled workforce recovery authority is required."), { code, statusCode: 503 }); };

declare const leaseBrand: unique symbol;
export type WorkforceRecoveryLease = Readonly<{ [leaseBrand]: true }>;
export type WorkforceRecoveryOperation = "recover";
const envelopeSchema = z.object({ version: z.literal(1), purpose: z.literal("workforce-startup"), operation: z.literal("recover"), repoRoot: z.string().min(1).max(32768), parentPid: z.number().int().positive(), parentStartTimeUtcTicks: z.string().regex(/^[0-9]{15,20}$/u), startupNonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/u), issuedAt: z.number().int().nonnegative().safe(), expiresAt: z.number().int().positive().safe(), planDigest: z.string().regex(/^[a-f0-9]{64}$/u), pipeName: z.string().regex(/^pf-workforce-startup-[A-Za-z0-9_-]{43}$/u), handshakeKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) }).strict();
type State = { socket: Socket; open: boolean; operation: WorkforceRecoveryOperation; root: string; digest: string; issuedAt: number; expiresAt: number; mono: number; highwater: number };
const leases = new WeakMap<object, State>();
export function assertWorkforceRecoveryLease(value: WorkforceRecoveryLease, expected: { repoRoot: string; planDigest: string }) {
  const state = leases.get(value), now = Date.now();
  if (!expected || typeof expected.repoRoot !== "string" || typeof expected.planDigest !== "string" || !/^[a-f0-9]{64}$/u.test(expected.planDigest)
    || !state?.open || state.socket.destroyed || state.operation !== "recover" || state.root !== resolve(expected.repoRoot) || state.digest !== expected.planDigest || now < state.highwater || now >= state.expiresAt || performance.now() - state.mono >= state.expiresAt - state.issuedAt) return recoveryFail("WORKFORCE_RECOVERY_LEASE"); state.highwater = now;
}
export function closeWorkforceRecoveryLease(value: WorkforceRecoveryLease) { const state = leases.get(value); if (state) { state.open = false; state.socket.destroy(); } }
async function parentIdentity(repoRoot: string, pid: number) {
  if (process.platform !== "win32") return recoveryFail("WORKFORCE_RECOVERY_PLATFORM");
  return new Promise<{ version: 1; pid: number; startTimeUtcTicks: string }>((done, reject) => {
    const exe = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    execFile(exe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(repoRoot, "ops/admin-live/Recover-WorkforcePrivateFiles.ps1"), "-InspectParentPid", String(pid)], { windowsHide: true, timeout: 5000, maxBuffer: 2048 }, (error, stdout) => {
      try { if (error) return reject(error); done(z.object({ version: z.literal(1), pid: z.number().int().positive(), startTimeUtcTicks: z.string().regex(/^[0-9]{15,20}$/u) }).strict().parse(JSON.parse(stdout))); } catch { reject(new Error("WORKFORCE_RECOVERY_PARENT")); }
    });
  });
}
export async function acquireWorkforceRecoveryLease(raw: unknown, expected: { repoRoot: string; planDigest: string }): Promise<WorkforceRecoveryLease> {
  const wanted = Object.freeze({ repoRoot: resolve(expected.repoRoot), planDigest: expected.planDigest });
  let input: z.infer<typeof envelopeSchema>; try { input = envelopeSchema.parse(raw); } catch { return recoveryFail("WORKFORCE_RECOVERY_LEASE"); }
  const now = Date.now(), mono = performance.now(), root = wanted.repoRoot;
  if (input.operation !== "recover" || resolve(input.repoRoot) !== root || input.planDigest !== wanted.planDigest || process.ppid !== input.parentPid || input.issuedAt > now || input.expiresAt <= now || input.expiresAt - input.issuedAt > 30000) return recoveryFail("WORKFORCE_RECOVERY_LEASE");
  const parent = await parentIdentity(root, input.parentPid); if (parent.pid !== input.parentPid || parent.startTimeUtcTicks !== input.parentStartTimeUtcTicks) return recoveryFail("WORKFORCE_RECOVERY_LEASE");
  const challenge = randomBytes(32).toString("base64url"), values = [input.operation, root, input.parentPid, input.parentStartTimeUtcTicks, input.startupNonce, input.planDigest, process.pid, challenge, input.issuedAt, input.expiresAt];
  const hmac = (prefix: string) => createHmac("sha256", input.handshakeKey).update(JSON.stringify([prefix, ...values])).digest("hex");
  const socket = connect("\\\\.\\pipe\\" + input.pipeName), state: State = { socket, open: false, operation: input.operation, root, digest: input.planDigest, issuedAt: input.issuedAt, expiresAt: input.expiresAt, mono, highwater: now };
  const lease = Object.freeze(Object.create(null)) as WorkforceRecoveryLease; leases.set(lease, state);
  try {
    await new Promise<void>((done, reject) => {
      let response = "", finished = false; const timer = setTimeout(() => finish(new Error("WORKFORCE_RECOVERY_LEASE")), 5000);
      function finish(error?: Error) { if (finished) return; finished = true; clearTimeout(timer); if (error) reject(error); else done(); }
      socket.on("error", () => { state.open = false; finish(new Error("WORKFORCE_RECOVERY_LEASE")); }); socket.on("close", () => { state.open = false; finish(new Error("WORKFORCE_RECOVERY_LEASE")); });
      socket.on("connect", () => socket.write(JSON.stringify({ version: 1, nodePid: process.pid, startupNonce: input.startupNonce, challenge, mac: hmac("phantomforce.workforce.startup.challenge.v1") }) + "\n"));
      socket.on("data", bytes => { if (finished) { state.open = false; socket.destroy(); return; } response += bytes.toString("utf8"); if (response.length > 2048) return finish(new Error("WORKFORCE_RECOVERY_LEASE")); if (!response.endsWith("\n")) return;
        try { const value = z.object({ version: z.literal(1), mac: z.string().regex(/^[a-f0-9]{64}$/u) }).strict().parse(JSON.parse(response)); if (!timingSafeEqual(Buffer.from(value.mac, "hex"), Buffer.from(hmac("phantomforce.workforce.startup.accept.v1"), "hex"))) throw new Error(); state.open = true; finish(); } catch { finish(new Error("WORKFORCE_RECOVERY_LEASE")); }
      });
    }); assertWorkforceRecoveryLease(lease, wanted); return lease;
  } catch { closeWorkforceRecoveryLease(lease); return recoveryFail("WORKFORCE_RECOVERY_LEASE"); }
}
