/** Private inherited-pipe startup authority. A CLI flag or JSON boolean cannot
 * authorize import, key creation or source retirement. Parent owns quiescence. */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { connect, type Socket } from "node:net";
import { join, resolve } from "node:path";
import { z } from "zod";
import { socialFail } from "./legacy-social-storage.js";

declare const leaseBrand: unique symbol;
export type LegacySocialStartupLease = Readonly<{ [leaseBrand]: true }>;
export type LegacySocialStartupOperation = "bootstrap" | "prepare" | "finalize";
export type LegacySocialAccountsOperation = "accounts-resume" | "accounts-migrate";
export type LegacySocialMaintenanceOperation = LegacySocialStartupOperation | LegacySocialAccountsOperation;
export type PrivateStartupOperation = LegacySocialMaintenanceOperation | "gmail-resume" | "gmail-migrate";
const envelopeSchema = z.object({ version: z.literal(1), purpose: z.literal("legacy-social-startup"), operation: z.enum(["bootstrap", "prepare", "finalize", "gmail-resume", "gmail-migrate", "accounts-resume", "accounts-migrate"]), repoRoot: z.string().min(1).max(32768), parentPid: z.number().int().positive(), parentStartTimeUtcTicks: z.string().regex(/^[0-9]{15,20}$/u), startupNonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/u), issuedAt: z.number().int().nonnegative().safe(), expiresAt: z.number().int().positive().safe(), planDigest: z.string().regex(/^[a-f0-9]{64}$/u), pipeName: z.string().regex(/^pf-social-startup-[A-Za-z0-9_-]{43}$/u), handshakeKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) }).strict();
type State = { socket: Socket; open: boolean; operation: PrivateStartupOperation; root: string; digest: string; issuedAt: number; expiresAt: number; mono: number; highwater: number };
const leases = new WeakMap<object, State>();
export function assertLegacySocialStartupLease(value: LegacySocialStartupLease, expected: { operation: PrivateStartupOperation; repoRoot: string; planDigest?: string }) {
  const state = leases.get(value), now = Date.now();
  if (!state?.open || state.socket.destroyed || state.operation !== expected.operation || state.root !== resolve(expected.repoRoot) || expected.planDigest !== undefined && state.digest !== expected.planDigest || now < state.highwater || now >= state.expiresAt || performance.now() - state.mono >= state.expiresAt - state.issuedAt) return socialFail("SOCIAL_STARTUP_LEASE"); state.highwater = now;
}
export function closeLegacySocialStartupLease(value: LegacySocialStartupLease) { const state = leases.get(value); if (state) { state.open = false; state.socket.destroy(); } }
async function parentIdentity(repoRoot: string, pid: number) {
  if (process.platform !== "win32") return socialFail("SOCIAL_STARTUP_PLATFORM");
  return new Promise<{ version: 1; pid: number; startTimeUtcTicks: string }>((done, reject) => {
    const exe = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    execFile(exe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(repoRoot, "ops/admin-live/Recover-LegacySocialPrivateFiles.ps1"), "-InspectParentPid", String(pid)], { windowsHide: true, timeout: 5000, maxBuffer: 2048 }, (error, stdout) => {
      try { if (error) return reject(error); done(z.object({ version: z.literal(1), pid: z.number().int().positive(), startTimeUtcTicks: z.string().regex(/^[0-9]{15,20}$/u) }).strict().parse(JSON.parse(stdout))); } catch { reject(new Error("SOCIAL_STARTUP_PARENT")); }
    });
  });
}
export async function acquireLegacySocialStartupLease(raw: unknown, expected: { operation: PrivateStartupOperation; repoRoot: string; planDigest: string }): Promise<LegacySocialStartupLease> {
  let input: z.infer<typeof envelopeSchema>; try { input = envelopeSchema.parse(raw); } catch { return socialFail("SOCIAL_STARTUP_LEASE"); }
  const now = Date.now(), mono = performance.now(), root = resolve(expected.repoRoot);
  if (input.operation !== expected.operation || resolve(input.repoRoot) !== root || input.planDigest !== expected.planDigest || process.ppid !== input.parentPid || input.issuedAt > now || input.expiresAt <= now || input.expiresAt - input.issuedAt > 30000) return socialFail("SOCIAL_STARTUP_LEASE");
  const parent = await parentIdentity(root, input.parentPid); if (parent.pid !== input.parentPid || parent.startTimeUtcTicks !== input.parentStartTimeUtcTicks) return socialFail("SOCIAL_STARTUP_LEASE");
  const challenge = randomBytes(32).toString("base64url"), values = [input.operation, root, input.parentPid, input.parentStartTimeUtcTicks, input.startupNonce, input.planDigest, process.pid, challenge, input.issuedAt, input.expiresAt];
  const hmac = (prefix: string) => createHmac("sha256", input.handshakeKey).update(JSON.stringify([prefix, ...values])).digest("hex");
  const socket = connect("\\\\.\\pipe\\" + input.pipeName), state: State = { socket, open: false, operation: input.operation, root, digest: input.planDigest, issuedAt: input.issuedAt, expiresAt: input.expiresAt, mono, highwater: now };
  const lease = Object.freeze(Object.create(null)) as LegacySocialStartupLease; leases.set(lease, state);
  try {
    await new Promise<void>((done, reject) => {
      let response = "", finished = false; const timer = setTimeout(() => finish(new Error("SOCIAL_STARTUP_LEASE")), 5000);
      function finish(error?: Error) { if (finished) return; finished = true; clearTimeout(timer); if (error) reject(error); else done(); }
      socket.on("error", () => { state.open = false; finish(new Error("SOCIAL_STARTUP_LEASE")); }); socket.on("close", () => { state.open = false; finish(new Error("SOCIAL_STARTUP_LEASE")); });
      socket.on("connect", () => socket.write(JSON.stringify({ version: 1, nodePid: process.pid, startupNonce: input.startupNonce, challenge, mac: hmac("phantomforce.legacy-social.startup.challenge.v1") }) + "\n"));
      socket.on("data", bytes => { if (finished) { state.open = false; socket.destroy(); return; } response += bytes.toString("utf8"); if (response.length > 2048) return finish(new Error("SOCIAL_STARTUP_LEASE")); if (!response.endsWith("\n")) return;
        try { const value = z.object({ version: z.literal(1), mac: z.string().regex(/^[a-f0-9]{64}$/u) }).strict().parse(JSON.parse(response)); if (!timingSafeEqual(Buffer.from(value.mac, "hex"), Buffer.from(hmac("phantomforce.legacy-social.startup.accept.v1"), "hex"))) throw new Error(); state.open = true; finish(); } catch { finish(new Error("SOCIAL_STARTUP_LEASE")); }
      });
    }); assertLegacySocialStartupLease(lease, expected); return lease;
  } catch { closeLegacySocialStartupLease(lease); return socialFail("SOCIAL_STARTUP_LEASE"); }
}
