import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { registerMetricoolAnalyticsRoutes } from "../src/business-workspaces/metricool-routes.js";
import { createMetricoolStore } from "../src/connectors/metricool-store.js";
import { createMetricoolMcpClient, METRICOOL_MCP_CALLBACK_URI } from "../src/connectors/metricool-mcp-client.js";

let checks = 0;
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const at = Date.parse("2026-12-03T18:00:00Z"), prefix = "/api/business-workspaces/metricool";
const actor = Object.freeze({ tenantId: "client-chicagoshots" as const, userId: "synthetic-fence-owner", authSessionId: "synthetic-fence-session-one" });
const headers = { authorization: "Bearer synthetic-session", "x-phantomforce-business": actor.tenantId, origin: "https://app.phantomforce.online", "content-type": "application/json" };
const encryption = async () => ({ secret: "synthetic-response-fence-key-".repeat(4), keyId: "synthetic-response-key" });
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
async function fixture(injectedWrite = false) {
  const root = await mkdtemp(join(tmpdir(), "phantomforce-metricool-response-fence-"));
  const store = createMetricoolStore({ root, encryption, now: () => at, authorize: async () => true });
  const oauth = { clientId: "synthetic-fence-client", redirectUri: METRICOOL_MCP_CALLBACK_URI };
  const pending = await store.start(actor, { expectedVersion: 0, oauth });
  let saved = await store.install(actor, (await store.consume(actor, { attemptId: pending.attemptId, state: pending.state })).lease,
    { accessToken: "SYNTHETIC_PRIVATE_ACCESS", refreshToken: "SYNTHETIC_PRIVATE_REFRESH", expiresAt: at + 3600000, tokenType: "Bearer", scopes: ["mcp:read"] });
  let connection = await store.setBrands(actor, (await store.connection(actor, saved.version)).lease, [{ id: "42", name: "PRIVATE_BRAND_CANARY", networks: ["instagram", "facebook"] }]);
  saved = await store.selectBrand(actor, connection.lease, "42");
  for (const network of ["instagram", "facebook"]) saved = await store.storeArtifact(actor, (await store.connection(actor, saved.version)).lease,
    { brandId: "42", network, from: "2026-12-01", to: "2026-12-02", metricIds: ["synthetic-field"], result: { rows: [{ value: "PRIVATE_REPORT_CANARY" }] }, observedAt: new Date(at).toISOString() });
  const ownerHash = createHash("sha256").update(JSON.stringify([actor.tenantId, actor.userId])).digest("hex"), file = join(root, "metricool_" + ownerHash + ".json");
  const state = { role: "owner", live: true, identity: actor.userId, label: "Fresh session", superadmin: true, orgCanWrite: false, entitlement: true, factsFailure: false, exchangeFailure: false, providerCalls: 0, lastWriteLabel: "", trackFinalDb: false, sawGate: false };
  const session = (): AccessSession => ({ id: "db:" + actor.authSessionId, userId: state.identity, authSessionId: actor.authSessionId, label: state.label, role: "client", canManageAccess: true,
    memberships: [{ orgId: actor.tenantId, orgName: "Synthetic workspace", role: state.role as "owner" | "member" }] });
  let held: { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred>; captured: string } | undefined;
  let dbHeld: { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> } | undefined;
  const client = {
    async register(input: { beforeRequest?: () => Promise<void> }) { await input.beforeRequest?.(); state.providerCalls++; return { ...oauth, clientName: "Synthetic public client" }; },
    authorization(input: { state: string }) { return { authorizationUrl: "https://app.metricool.com/oauth/authorize?state=" + input.state }; },
    async exchange(input: { beforeRequest?: () => Promise<void> }) { await input.beforeRequest?.(); state.providerCalls++; if (state.exchangeFailure) throw new Error("SYNTHETIC_PRIVATE_ACCESS provider diagnostic"); return { accessToken: "SYNTHETIC_PRIVATE_ACCESS", refreshToken: "SYNTHETIC_PRIVATE_REFRESH", expiresAt: at + 3600000, tokenType: "Bearer", scopes: ["mcp:read"] }; },
    async connect(input: { beforeRequest?: () => Promise<void> }) { await input.beforeRequest?.(); return {
      async listReadTools() { await input.beforeRequest?.(); return [{ name: "get_brand_settings", semantic: "brands", inputSchema: { type: "object", properties: {} } }]; },
      async callReadTool() { await input.beforeRequest?.(); state.providerCalls++; return { content: [{ type: "text", text: JSON.stringify([{ id: 42, label: "PRIVATE_BRAND_CANARY" }]) }] }; }, close() {},
    }; },
  } as unknown as ReturnType<typeof createMetricoolMcpClient>;
  const app = Fastify({ logger: false });
  app.addHook("onSend", async (_request, reply, payload) => {
    if (held && reply.statusCode < 400) { const current = held; held = undefined; current.captured = String(payload); current.entered.resolve(); await current.release.promise; }
    return payload;
  });
  registerMetricoolAnalyticsRoutes(app, { root, encryption, now: () => at, client,
    authorize: () => session(),
    loadCurrentSession: async id => {
      if (state.trackFinalDb) {
        if (existsSync(file + ".lock")) state.sawGate = true;
        else if (state.sawGate && dbHeld) { const current = dbHeld; dbHeld = undefined; current.entered.resolve(); await current.release.promise; }
      }
      return state.live && id === actor.authSessionId ? session() : undefined;
    },
    loadWriteAccess: async current => { assert.deepEqual(current, actor); if (state.factsFailure) throw new Error("SYNTHETIC_PRIVATE_REFRESH authority diagnostic"); return { isSuperAdmin: state.superadmin, orgCanWrite: state.orgCanWrite }; },
    ...(injectedWrite ? { canWrite: (fresh: AccessSession) => { state.lastWriteLabel = fresh.label; return state.entitlement; } } : {}),
  });
  const get = () => app.inject({ method: "GET", url: prefix, headers });
  const post = (path: string, payload: unknown) => app.inject({ method: "POST", url: prefix + path, headers, payload });
  const hold = () => { const current = { entered: deferred(), release: deferred(), captured: "" }; held = current; return current; };
  const holdDb = () => { const current = { entered: deferred(), release: deferred() }; dbHeld = current; return current; };
  return { app, store, state, file, get, post, hold, holdDb, version: () => store.status(actor).then(value => value.version) };
}
function noPrivate(response: { body: string }, message: string) {
  check(!/PRIVATE_REPORT_CANARY|PRIVATE_BRAND_CANARY|SYNTHETIC_PRIVATE_ACCESS|SYNTHETIC_PRIVATE_REFRESH|authorizationUrl|codeVerifier|"reports"|"rows"/u.test(response.body), message);
}
const originalFetch = globalThis.fetch; globalThis.fetch = (async () => { throw new Error("Real providers are forbidden"); }) as typeof fetch;
try {
  for (const change of ["role", "session", "identity"] as const) {
    const f = await fixture(); try {
      const held = f.hold(), response = f.get(); await held.entered.promise;
      check(held.captured.includes("PRIVATE_REPORT_CANARY") && held.captured.includes('"reports"'), "The parent hook holds an already serialized multi-report private response");
      if (change === "role") f.state.role = "member"; else if (change === "session") f.state.live = false; else f.state.identity = "different-native-user";
      held.release.resolve(); const denied = await response;
      check(denied.statusCode === 403, "Late " + change + " revocation is denied by the last route-specific response fence"); noPrivate(denied, "Denied report response discloses no private data or credentials");
      check(f.state.providerCalls === 0, "Reading cached reports invokes no provider");
    } finally { await f.app.close(); }
  }
  for (const change of ["disconnect", "version"] as const) {
    const f = await fixture(); try {
      const held = f.hold(), response = f.get(); await held.entered.promise; const version = await f.version();
      if (change === "disconnect") await f.store.disconnect(actor, { expectedVersion: version });
      else await f.store.setBrands(actor, (await f.store.connection(actor, version)).lease, [{ id: "42", name: "Newer metadata" }]);
      held.release.resolve(); const denied = await response;
      check(denied.statusCode === 409, "A held response cannot bind to a later " + change + " generation"); noPrivate(denied, "Original private rows are withheld after generation changes");
    } finally { await f.app.close(); }
  }
  {
    const f = await fixture(); try {
      const held = f.hold(), response = f.get(); await held.entered.promise;
      const db = f.holdDb(); f.state.trackFinalDb = true; held.release.resolve(); await db.entered.promise;
      await f.store.disconnect(actor, { expectedVersion: await f.version() }); db.release.resolve(); const denied = await response;
      check(denied.statusCode === 409, "Synchronous original-file proof catches disconnect during the final fresh DB await"); noPrivate(denied, "A fresh membership result cannot rebind an old report to newer custody");
    } finally { await f.app.close(); }
  }
  for (const change of ["role", "entitlement", "version"] as const) {
    const f = await fixture(); try {
      const old = await f.version(), held = f.hold(), response = f.post("/start", { expectedVersion: old }); await held.entered.promise;
      check(held.captured.includes("authorizationUrl"), "The parent hook holds the actual authorization URL before the final fence");
      const published = await readFile(f.file);
      if (change === "role") f.state.role = "member";
      else if (change === "entitlement") f.state.superadmin = false;
      else await f.store.start(actor, { expectedVersion: old + 1, oauth: { clientId: "newer-explicit-attempt", redirectUri: METRICOOL_MCP_CALLBACK_URI } });
      held.release.resolve(); const denied = await response; check(denied.statusCode === (change === "version" ? 409 : 403), "Start response is fenced to its exact pending version and current write authority"); noPrivate(denied, "Late denial withholds the original authorization URL and state");
      const state = await f.store.status(actor); check(state.connected && !!state.pending, "Withholding a start response preserves the installed connection and durable pending state");
      if (change !== "version") check(published.equals(await readFile(f.file)), "Response denial never rolls back or erases the durable start");
      else check(state.version === old + 2, "A newer explicit attempt remains preserved without rebinding the old response");
    } finally { await f.app.close(); }
  }
  {
    const f = await fixture(true); try {
      const held = f.hold(), response = f.post("/start", { expectedVersion: await f.version() }); await held.entered.promise;
      f.state.label = "Fresh final session"; f.state.entitlement = false; held.release.resolve(); const denied = await response;
      check(denied.statusCode === 403 && f.state.lastWriteLabel === "Fresh final session", "Injected entitlement checks receive the fresh native session, not its initial snapshot"); noPrivate(denied, "Fresh injected entitlement denial withholds the consent URL");
    } finally { await f.app.close(); }
  }
  {
    const f = await fixture(); try {
      const started = await f.post("/start", { expectedVersion: await f.version() }); const pending = started.json();
      const held = f.hold(), response = f.post("/complete", { attemptId: pending.attemptId, state: pending.state, code: "synthetic-code" }); await held.entered.promise;
      const installed = await readFile(f.file); f.state.live = false; held.release.resolve(); const denied = await response;
      check(denied.statusCode === 403, "Completed authorization metadata is withheld after a late native-session revocation"); noPrivate(denied, "Complete response contains no captured brand or token data after denial");
      check(installed.equals(await readFile(f.file)) && (await f.store.status(actor)).connected, "Final response denial does not replay exchange or erase an installed grant");
    } finally { await f.app.close(); }
  }
  {
    const f = await fixture(); try {
      const started = (await f.post("/start", { expectedVersion: await f.version() })).json(); f.state.exchangeFailure = true;
      const response = await f.post("/complete", { attemptId: started.attemptId, state: started.state, code: "synthetic-code" });
      check(response.statusCode === 503, "An exchange failure remains a sanitized failure"); noPrivate(response, "Raw provider diagnostics and prior reports are never included in completion errors");
      const state = await f.store.status(actor); check(state.connected && state.pending?.phase === "exchanging", "A failed exchange preserves both the old connection and consumed pending evidence");
    } finally { await f.app.close(); }
  }
  {
    const f = await fixture(); try {
      f.state.superadmin = false; f.state.orgCanWrite = false; const readOnly = await f.get(); check(readOnly.statusCode === 200 && readOnly.json().canManage === false && readOnly.json().reports.length === 2, "A current read-only manager may view saved reports with truthful capability");
      check((await f.post("/start", { expectedVersion: await f.version() })).statusCode === 403 && f.state.providerCalls === 0, "Free org without platform-owner authority cannot mutate or register a provider client");
      f.state.superadmin = true; check((await f.post("/start", { expectedVersion: await f.version() })).statusCode === 200, "Fresh platform-owner exception is preserved even when org write entitlement is false");
      f.state.superadmin = false; f.state.orgCanWrite = true; check((await f.post("/start", { expectedVersion: await f.version() })).statusCode === 200, "Fresh org subscription write authority is preserved");
      f.state.factsFailure = true; const unavailable = await f.get(); check(unavailable.statusCode === 503, "Unavailable current entitlement facts fail closed"); noPrivate(unavailable, "Entitlement loader errors do not disclose provider or cached report data");
    } finally { await f.app.close(); }
  }
  console.log(JSON.stringify({ ok: true, checks, syntheticOnly: true, realProviderRequests: 0, finalResponseFence: true }));
} finally { globalThis.fetch = originalFetch; }
