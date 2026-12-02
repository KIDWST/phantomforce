/** Test-only custody fixture: real consumed-state/gate/encryption, synthetic
 * tokens; it makes no claim to prove any provider's exchange or permissions. */
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import * as store from "../src/connectors/social-connection-store.js";
import { legacySocialPrivateRoots } from "../src/connectors/legacy-social-paths.js";
import { LEGACY_SOCIAL_STORE_ID } from "../src/connectors/legacy-social-paths.js";
import { withLegacySocialGate } from "../src/connectors/legacy-social-gate.js";
import { createLegacySocialStorage } from "../src/connectors/legacy-social-storage.js";
import { parseLegacySocialImport } from "../src/connectors/legacy-social-migration.js";
import type { SocialAnalyticsPlatform } from "../src/connectors/social-analytics-connector.js";
import { createLegacySocialAuthority } from "../src/connectors/legacy-social-authority.js";
import { createLegacySocialOperation } from "../src/connectors/legacy-social-operation.js";
import { GenericSocialPlatformSchema, migrateLegacySocialAccountsDocument, validateLegacySocialDocument } from "../src/connectors/legacy-social-schema.js";

export async function legacySocialFixture(input: { root?: string; now?: () => number; env?: Record<string, string | undefined>; application?: (platform: SocialAnalyticsPlatform) => store.SocialAppSnapshot } = {}) {
  const root = input.root || await mkdtemp(join(tmpdir(), "pf-social-fixture-")), env = { ...input.env, PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR: join(root, "private-social"), PHANTOMFORCE_SOCIAL_DATA_DIR: join(root, "old-social"), PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET: "fixture-social-independent-master-" + "K".repeat(48) };
  await store.initializeSocialConnectionStore({ env, now: input.now });
  const actor = (tenantId: string): store.SocialActor => ({ tenantId, actorId: "fixture-manager", sessionId: "fixture-exact-current-login" });
  const operation = (tenantId = store.DEFAULT_SOCIAL_WORKSPACE) => { const who = actor(tenantId), now = input.now || Date.now; return createLegacySocialOperation(who, createLegacySocialAuthority({ now, loadLogin: async sessionId => ({ id: sessionId, userId: who.actorId, expiresAt: new Date(now() + 86400000), revokedAt: null, isPlatformOwner: false, memberships: [{ orgId: tenantId, role: "owner" }] }) })); };
  const app = (platform: SocialAnalyticsPlatform) => { if (input.application) return input.application(platform); const fields = { platform, protocol: platform === "tiktok" ? "tiktok_login_kit_display" : "legacy_fixture_" + platform, clientId: "fixture-app-" + platform, clientSecret: "fixture-client-secret-" + platform, redirectUri: "https://app.phantomforce.online/app/social-oauth-callback.html", scopes: ["fixture.scope"] }; return { ...fields, configurationDigest: store.computeSocialAppSnapshotDigest(fields) }; };
  const context = (platform: SocialAnalyticsPlatform, tenantId: string) => ({ actor: actor(tenantId), appDigest: app(platform).configurationDigest, admit: async () => true });
  async function start(platform: SocialAnalyticsPlatform, tenantId = store.DEFAULT_SOCIAL_WORKSPACE, account?: store.SocialAccountStart) {
    const state = randomBytes(32).toString("base64url"), who = actor(tenantId), generic = GenericSocialPlatformSchema.safeParse(platform).success;
    const current = generic && !account ? store.getStoredSocialConnection(platform, tenantId) : null;
    const fields = account || (generic ? { intent: current ? "reconnect" as const : "add" as const, ...(current ? { connectionId: current.incarnation, expectedRevision: current.revision } : {}), requestId: randomBytes(32).toString("base64url") } : undefined);
    const receipt = await store.savePendingSocialOAuthState(state, platform, { workspaceKey: tenantId, actorId: who.actorId, sessionId: who.sessionId, app: app(platform), admit: async () => true, ...(fields ? { account: fields } : {}) }); return { ...receipt, state };
  }
  async function connect(platform: SocialAnalyticsPlatform, data: Parameters<typeof store.saveStoredSocialConnection>[1], tenantId = store.DEFAULT_SOCIAL_WORKSPACE) { const pending = await start(platform, tenantId), ctx = context(platform, tenantId), authorization = await store.consumePendingSocialOAuthState(pending.state, { ...ctx, expectedAttemptId: pending.attemptId }); const fields = GenericSocialPlatformSchema.safeParse(platform).success ? { ...data, accountId: data.accountId || "fixture-verified-account-" + platform } : data; try { return await store.saveStoredSocialConnection(platform, fields, tenantId, { ...ctx, authorization }); } finally { store.endSocialAuthorizationExecution(authorization); } }
  async function disconnect(platform: SocialAnalyticsPlatform, tenantId = store.DEFAULT_SOCIAL_WORKSPACE) { const current = store.getStoredSocialConnection(platform, tenantId); return store.disconnectStoredSocialConnection(platform, tenantId, { ...context(platform, tenantId), expected: current ? store.socialConnectionRef(current, tenantId) : null }); }
  /** Seed an authenticated pre-M16 installed snapshot, including expired tokens.
   * This is test-only raw crypto, never a production fresh-authorization bypass. */
  async function importLegacy(platform: SocialAnalyticsPlatform, data: Parameters<typeof store.saveStoredSocialConnection>[1], tenantId = store.DEFAULT_SOCIAL_WORKSPACE) {
    const roots = legacySocialPrivateRoots(env), storage = createLegacySocialStorage({ path: roots.store, secret: env.PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET, keyId: "social-v1" });
    await withLegacySocialGate({ root: roots.base, storeId: LEGACY_SOCIAL_STORE_ID }, async gate => {
      const current = storage.read(); if (storage.pending(current)) throw Error("Fixture does not erase pending data");
      const old = current?.connections.find(row => row.tenantId === tenantId && row.connection.platform === platform)?.connection, at = new Date(Math.max((input.now || Date.now)(), old ? Date.parse(old.updatedAt) + 1 : 0)).toISOString();
      const snapshot = parseLegacySocialImport(Buffer.from(JSON.stringify({ version: 1, connections: {}, pendingStates: {}, workspaces: { [tenantId]: { connections: { [platform]: { ...data, platform, connectedAt: old?.connectedAt || at, updatedAt: at } } } } })), roots.legacy, Date.now());
      const next = migrateLegacySocialAccountsDocument(current || { ...snapshot, migration: null }); next.connections = next.connections.filter(row => row.tenantId !== tenantId || row.connection.platform !== platform); next.connections.push(snapshot.connections[0]!); next.attempts = next.attempts.filter(row => row.tenantId !== tenantId || row.platform !== platform);
      // Test-only seeding deliberately bypasses runtime authorization, which
      // correctly refuses importing an expired or unverified grant. It may
      // operate only in this test's named OS temporary subtree, with fake keys.
      if (!resolve(root).startsWith(resolve(tmpdir()) + sep) || !resolve(roots.store).startsWith(resolve(root) + sep)) throw Error("Fixture outside temporary subtree");
      next.revision = (current?.revision || 0) + 1; validateLegacySocialDocument(next);
      const keyId = "social-v1", iv = randomBytes(12), key = createHash("sha256").update("phantomforce.legacy-social.custody.key.v2\0").update(env.PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET).digest(), cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.legacy-social.custody.v2", 2, LEGACY_SOCIAL_STORE_ID, next.revision, keyId]))); const bytes = Buffer.concat([cipher.update(JSON.stringify(next)), cipher.final()]);
      await writeFile(roots.store, JSON.stringify({ version: 2, purpose: "phantomforce.legacy-social.custody.v2", storeId: LEGACY_SOCIAL_STORE_ID, revision: next.revision, keyId, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: bytes.toString("base64") }), { mode: 0o600 }); key.fill(0); bytes.fill(0);
    }); return store.redactedConnection(store.getStoredSocialConnection(platform, tenantId));
  }
  return { root, env, roots: legacySocialPrivateRoots(env), actor, operation, app, context, start, connect, importLegacy, disconnect, close: store.closeSocialConnectionStore };
}
