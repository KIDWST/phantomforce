import assert from "node:assert/strict";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import type { NativeFacebookPagesService, NativeMetaActor } from "../src/connectors/native-meta-contracts.js";
import { registerNativeFacebookPagesRoutes } from "../src/business-workspaces/native-facebook-pages-routes.js";
const app = Fastify(), tenant = "hot-flash-docs", sessionId = "facebook-http-session-123456789", userId = "fixture-user", recordId = "R".repeat(43), attemptId = "A".repeat(43), state = "S".repeat(43), selectionKey = "P".repeat(43), origin = "https://app.phantomforce.online", prefix = "/api/business-workspaces/facebook-pages";
let checks = 0, available = true, error: unknown;
const calls: Array<{ method: string; actor: NativeMetaActor; arguments: unknown[] }> = [];
const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; }, equal = (left: unknown, right: unknown, label = "") => { assert.deepEqual(left, right, label); checks++; };
const current: AccessSession = { id: "db:" + sessionId, authSessionId: sessionId, userId, role: "client", canManageAccess: false, orgId: tenant, memberships: [{ orgId: tenant, orgName: "Fixture", role: "owner" }] } as AccessSession;
const fake = new Proxy({} as NativeFacebookPagesService, { get(_target, name) { return async (actor: NativeMetaActor, ...args: unknown[]) => { calls.push({ method: String(name), actor, arguments: args }); if (error) throw error;
  return { ok: true, tenant_id: actor.tenantId, pending: name === "complete" || name === "recover", method: String(name) }; }; } });
registerNativeFacebookPagesRoutes(app, { service: () => available ? fake : null, authorize: (request, reply) => { if (request.headers["x-test-auth"] === "none") { reply.code(401).send({ ok: false }); return undefined; } return request.headers["x-test-auth"] === "legacy" ? { ...current, id: "legacy-api-key", canManageAccess: true } : current; } });
const headers = { "x-phantomforce-business": tenant, origin, "content-type": "application/json" }, features = { comments: true, analytics: true, liveUpdates: false };
const start = { appKey: "native-facebook", intent: "connect", expectedConnectionVersion: 0, features, autoSync: { enabled: false }, shareWithWorkspace: false };
const invoke = (method: "GET" | "POST" | "PATCH", path: string, payload?: unknown, extra: Partial<Record<string, string>> = {}) => app.inject({ method, url: prefix + path, headers: { ...headers, ...extra }, ...(payload !== undefined ? { payload: typeof payload === "string" ? payload : JSON.stringify(payload) } : {}) });
try {
  await app.ready();
  let result = await invoke("GET", ""); equal(result.statusCode, 200); equal(result.headers["cache-control"], "private, no-store"); equal(result.headers["x-content-type-options"], "nosniff");
  equal(calls.at(-1)?.actor, { tenantId: tenant, actorId: userId, sessionId }); check(Object.isFrozen(calls.at(-1)!.actor), "Service gets an immutable minimal actor, not a mutable cached session or token");
  result = await invoke("POST", "/start", start); equal(result.statusCode, 200); equal(calls.at(-1)?.method, "start"); equal(calls.at(-1)?.arguments, [start]);
  result = await invoke("POST", "/complete", { attemptId, attemptVersion: 1, state, code: "synthetic-code" }); equal(result.statusCode, 202, "Accepted pending completion is not an installed connection receipt");
  result = await invoke("GET", `/attempts/${attemptId}?attemptVersion=1`); equal(result.statusCode, 200); equal(calls.at(-1)?.arguments, [attemptId, 1]);
  result = await invoke("POST", `/attempts/${attemptId}/select`, { attemptVersion: 1, selectionKey, expectedConnectionVersion: 0 }); equal(result.statusCode, 200); equal(calls.at(-1)?.method, "select");
  for (const action of ["cancel", "recover"]) { result = await invoke("POST", `/attempts/${attemptId}/${action}`, { attemptVersion: 1 }); equal(result.statusCode, action === "recover" ? 202 : 200); equal(calls.at(-1)?.arguments, [attemptId, { attemptVersion: 1 }]); }
  result = await invoke("GET", `/${recordId}/items?expectedConnectionVersion=3&limit=50&cursor=opaque.cursor`); equal(result.statusCode, 200); equal(calls.at(-1)?.arguments, [recordId, { expectedConnectionVersion: 3, limit: 50, cursor: "opaque.cursor" }]);
  result = await invoke("GET", `/${recordId}/analytics?expectedConnectionVersion=3`); equal(result.statusCode, 200); equal(calls.at(-1)?.arguments, [recordId, { expectedConnectionVersion: 3 }]);
  result = await invoke("POST", `/${recordId}/sync`, { expectedConnectionVersion: 3 }); equal(result.statusCode, 200); equal(calls.at(-1)?.method, "sync");
  const triage = { expectedConnectionVersion: 3, expectedCacheRevision: 5, expectedItemVersion: 7, patch: { notes: "Manual triage\nkept private", categoryId: "questions" } };
  result = await invoke("PATCH", `/${recordId}/items/page_comment-1/triage`, triage); equal(result.statusCode, 200); equal(calls.at(-1)?.arguments, [recordId, "page_comment-1", triage]);
  result = await invoke("PATCH", `/${recordId}/settings`, { expectedConnectionVersion: 3, shareWithWorkspace: true }); equal(result.statusCode, 200); equal(calls.at(-1)?.method, "settings");
  result = await invoke("POST", `/${recordId}/disconnect`, { expectedConnectionVersion: 3 }); equal(result.statusCode, 200); equal(calls.at(-1)?.method, "disconnect");
  const beforeBad = calls.length;
  for (const body of [{ ...start, appSecret: "FORBIDDEN" }, { ...start, features: { ...features, publishing: true } }, { ...start, returnTo: "https://attacker.test" }, { ...start, expectedConnectionVersion: -1 }]) equal((await invoke("POST", "/start", body)).statusCode, 400);
  for (const body of [{ attemptId, attemptVersion: 1, state, code: "code", accessToken: "FORBIDDEN" }, { attemptId, attemptVersion: 1, state, code: "has spaces" }]) equal((await invoke("POST", "/complete", body)).statusCode, 400);
  equal((await invoke("POST", `/attempts/${attemptId}/select`, { attemptVersion: 1, selectionKey: "unverified-page-id", expectedConnectionVersion: 0 })).statusCode, 400);
  equal((await invoke("GET", `/${recordId}/items?expectedConnectionVersion=3&limit=51`)).statusCode, 400);
  equal((await invoke("GET", `/${recordId}/items`)).statusCode, 400);
  equal((await invoke("PATCH", `/${recordId}/items/comment-1/triage`, { ...triage, patch: { body: "Source overwrite" } })).statusCode, 400);
  equal((await invoke("PATCH", `/${recordId}/settings`, { expectedConnectionVersion: 3 })).statusCode, 400);
  equal(calls.length, beforeBad, "Malformed fields/URLs/scopes never reach the service");
  for (const extra of [{ origin: "https://attacker.test" }, { "sec-fetch-site": "cross-site" }, { "content-type": "text/plain" }]) equal((await invoke("POST", "/start", JSON.stringify(start), extra)).statusCode, 403);
  equal((await invoke("GET", "", undefined, { "x-test-auth": "none" })).statusCode, 401); equal((await invoke("GET", "", undefined, { "x-test-auth": "legacy" })).statusCode, 403);
  equal((await invoke("GET", "", undefined, { "x-phantomforce-business": "" })).statusCode, 400); equal((await invoke("GET", "", undefined, { "x-phantomforce-business": "gridiron-queens" })).statusCode, 403);
  equal((await invoke("POST", "/start", { ...start, tenant_id: "gridiron-queens" })).statusCode, 403);
  equal(current.orgId, tenant); check(!Object.hasOwn(current, "businessTenantId"), "Binding a request does not mutate the original cached session");
  error = Object.assign(new Error("PRIVATE_PROVIDER_TOKEN"), { code: "META_AUTH_REQUIRED", statusCode: 409 }); result = await invoke("GET", ""); equal(result.statusCode, 409); check(!result.body.includes("PRIVATE_PROVIDER_TOKEN") && result.body.includes("Reconnect"), "Known failures return fixed sanitized copy");
  error = Error("PRIVATE_UNKNOWN_DETAIL"); result = await invoke("GET", ""); equal(result.statusCode, 503); check(!result.body.includes("PRIVATE_UNKNOWN_DETAIL"), "Unknown failures expose no provider or credential detail"); error = undefined;
  available = false; result = await invoke("GET", ""); equal(result.statusCode, 503); check(!result.body.includes('"records":[]'), "Unavailable service does not fabricate an empty connected catalog");
  const emptyApp = Fastify(); let emptyReads = 0;
  registerNativeFacebookPagesRoutes(emptyApp, { service: () => null, authorize: () => current, unconfiguredList: async actor => { emptyReads++; equal(actor.tenantId, tenant); return { ok: true, tenant_id: actor.tenantId, canManage: true, readiness: { state: "configuration_required", canConnect: false, message: "Set up the Facebook app first." }, apps: [], records: [], pendingAuthorizations: [] }; } });
  try {
    const empty = await emptyApp.inject({ method: "GET", url: prefix, headers }); equal(empty.statusCode, 200); equal(empty.json().readiness.state, "configuration_required"); equal(empty.json().records, []);
    const mutation = await emptyApp.inject({ method: "POST", url: prefix + "/start", headers, payload: start }); equal(mutation.statusCode, 503); equal(mutation.json().code, "META_CONFIGURATION"); equal(emptyReads, 1, "Unconfigured catalog callback never authorizes a mutation");
  } finally { await emptyApp.close(); }
  console.log(JSON.stringify({ ok: true, suite: "native-facebook-pages-routes", checks, actualFastify: true, injectedService: true, noProviderCalls: true }));
} finally { await app.close(); }
