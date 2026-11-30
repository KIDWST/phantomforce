/** Actual post-rename failures must not be mistaken for an uncommitted write. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeMetaController } from "../src/connectors/native-meta-controller.js";
import { nativeMetaPrivateRoots } from "../src/connectors/native-meta-paths.js";

const base = await mkdtemp(join(tmpdir(), "pf-meta-controller-publication-")); let checks = 0;
const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; };
const actor = { actorId: "synthetic-owner", sessionId: "synthetic-owner-current-session-123", tenantId: "brand-a" }, at = Date.parse("2026-11-29T18:00:00Z");
const input = { expectedConfigRevision: 0, application: { appId: "123456", appSecret: "synthetic-first-config-app-secret", webhookVerifyToken: "T".repeat(43), graphVersion: "v27.0" as const, enabled: false, features: { comments: true, analytics: true, liveUpdates: false } } };
async function fixture(name: string, kind: "revoke" | "replace-lock") {
  const env = { PHANTOMFORCE_META_DATA_DIR: join(base, name), PHANTOMFORCE_META_VAULT_SECRET: "synthetic-private-controller-master-01234567890123456789", PHANTOMFORCE_NATIVE_META_MAINTENANCE_READY: "true", PHANTOMFORCE_NATIVE_META_MAINTENANCE_GENERATION: randomUUID() }, roots = nativeMetaPrivateRoots(env);
  let activated = true, mutated = false, authorized = true, calls = 0;
  const options = { env, now: () => at, log: { warn() {} }, categories: async () => [{ id: "general", name: "General" }], fetcher: (async () => { calls++; throw Error("Provider forbidden"); }) as typeof fetch,
    authority: { loadLogin: async () => {
      const files = await readdir(roots.apps).catch(() => []);
      if (activated && !mutated && files.some(file => /^meta_app_[a-f0-9]{64}\.json$/u.test(file))) {
        mutated = true; if (kind === "revoke") authorized = false; else await writeFile(roots.configurationLock, "preserve changed foreign marker");
      }
      return authorized ? { userId: actor.actorId, expiresAt: new Date(at + 60000), revokedAt: null, isPlatformOwner: true, memberships: [{ orgId: actor.tenantId, role: "owner" }] } : null;
    }, loadMemberships: async () => [{ role: "owner" }] } };
  const controller = await createNativeMetaController(options);
  return { controller, options, roots, stopHook() { activated = false; authorized = true; }, get mutated() { return mutated; }, get calls() { return calls; } };
}
{
  const f = await fixture("late-revocation", "revoke");
  await assert.rejects(f.controller.configure(actor, input), error => (error as { code?: string }).code === "META_AUTHORITY"); checks++;
  check(f.mutated, "Current owner was revoked only after the actual app document appeared"); f.stopHook();
  const view = await f.controller.configuration(actor); check(view.repairRequired && !view.canEdit && f.controller.service() === null, "Ambiguous committed first configuration stays paused instead of returning a false success");
  const files = await readdir(f.roots.apps); check(files.length === 1 && files[0].endsWith(".json"), "A rejected final response preserves the committed encrypted application");
  const bytes = await readFile(join(f.roots.apps, files[0]), "utf8"); check(!bytes.includes(input.application.appSecret), "Preserved ambiguous state remains encrypted");
  await f.controller.close();
  const recovered = await createNativeMetaController({ ...f.options, env: { ...f.options.env, PHANTOMFORCE_NATIVE_META_MAINTENANCE_GENERATION: randomUUID() } });
  const restored = await recovered.configuration(actor); check(restored.configured && restored.configRevision === 1 && restored.canEdit, "A new controller authenticates the actually committed configuration after restored authority");
  check(await readFile(join(f.roots.apps, files[0]), "utf8") === bytes, "Read-only restart inventory does not rewrite or replace the committed app");
  check(f.calls === 0, "Publication uncertainty never calls a provider"); await recovered.close();
}
{
  const f = await fixture("changed-lock", "replace-lock");
  await assert.rejects(f.controller.configure(actor, input), error => (error as { code?: string }).code === "META_STORAGE"); checks++;
  check(f.mutated, "The exact configuration lock was changed during actual final authorization"); f.stopHook();
  const view = await f.controller.configuration(actor); check(view.repairRequired && !view.canEdit && f.controller.service() === null, "Lost lock ownership pauses workspace operations even after a successful app write");
  check(await readFile(f.roots.configurationLock, "utf8") === "preserve changed foreign marker", "Unknown replacement marker is preserved without unlinking");
  check(f.controller.callbackService() !== null, "Known encrypted privacy callbacks retain independent authority while workspace operations pause");
  check(f.calls === 0, "Lock uncertainty causes no provider work"); await f.controller.close();
}
console.log(`PASS native Meta controller publication: ${checks} checks; actual encrypted post-rename failures and preserved unknown lock ownership.`);
