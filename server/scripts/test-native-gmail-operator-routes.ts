import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { createNativeGoogleConfigurationStore } from "../src/connectors/native-gmail-configuration.js";
import { registerNativeGoogleOperatorRoutes, NATIVE_GOOGLE_CALLBACK_URI } from "../src/connectors/native-gmail-operator-routes.js";
import { requiresWrite } from "../src/access/paywall-guard.js";

const root = await mkdtemp(join(tmpdir(), "phantom-google-operator-http-")); let checks = 0;
const check = (value: unknown) => { assert.ok(value); checks++; };
const secret = "fixture-client-secret-operator-private";
const store = createNativeGoogleConfigurationStore({ env: { PHANTOMFORCE_GOOGLE_DATA_DIR: root }, encryption: { ready: true, secret: "fixture-master-key-long-enough-for-encryption", keyId: "fixture", source: "environment", created: false } });
const owner: AccessSession = { id: "db:fixture-session-authority", authSessionId: "fixture-session-authority", userId: "fixture-user", label: "fixture", role: "admin", canManageAccess: true, isSuperAdmin: true };
let session: AccessSession | undefined = owner, fresh = true, freshChecks = 0, updates = 0, absent = false;
const app = Fastify({ logger: false });
registerNativeGoogleOperatorRoutes(app, { store: () => absent ? null : store,
  authorize: (_request, reply) => { if (!session) reply.code(401).send({ ok: false }); return session; },
  isCurrentOperator: async value => { freshChecks++; return fresh && value.userId === owner.userId; },
  update: async (body, authorize) => { updates++; await store.update(body, async () => await authorize()); } });
const headers = { origin: "https://app.phantomforce.online", "content-type": "application/json" };
const client = { key: "google-main", projectId: "fixture-project", clientId: "fixture-client.apps.googleusercontent.com", clientSecret: secret, redirectUri: NATIVE_GOOGLE_CALLBACK_URI, features: ["gmail-inbox"] };
const body = { expectedRevision: 0, enabled: true, legacyCoverage: "complete-managed", clients: [client] };
try {
  for (const route of ["/api/native-google/configuration", "/api/business-workspaces/mailboxes/start", "/api/business-workspaces/mailboxes/complete", "/api/business-workspaces/mailboxes/ggb_" + "a".repeat(40) + "/sync", "/api/business-workspaces/mailboxes/ggb_" + "a".repeat(40) + "/disconnect"]) check(!requiresWrite("POST", route));
  check(!requiresWrite("PATCH", "/api/business-workspaces/mailboxes/ggb_" + "a".repeat(40) + "/settings"));
  for (const route of ["/api/native-google/unknown", "/api/business-workspaces/mailboxes/send", "/api/business-workspaces/mailboxes/ggb_" + "a".repeat(40) + "/publish", "/api/business-workspaces/mailboxes/unknown/sync"]) check(requiresWrite("POST", route));
  let response = await app.inject({ method: "GET", url: "/api/native-google/configuration" }); check(response.statusCode === 200); check(response.json().revision === 0); check(response.json().encryptionReady); check(response.headers["cache-control"] === "private, no-store");
  session = undefined; response = await app.inject({ method: "GET", url: "/api/native-google/configuration" }); check(response.statusCode === 401);
  session = owner; fresh = false; response = await app.inject({ method: "GET", url: "/api/native-google/configuration" }); check(response.statusCode === 403); fresh = true;
  for (const badHeaders of [{ "content-type": "application/json" }, { ...headers, origin: "https://untrusted.invalid" }, { ...headers, "sec-fetch-site": "cross-site" }]) {
    response = await app.inject({ method: "POST", url: "/api/native-google/configuration", headers: badHeaders, payload: body }); check(response.statusCode === 403);
  }
  check(updates === 0);
  response = await app.inject({ method: "POST", url: "/api/native-google/configuration", headers, payload: { ...body, clients: [{ ...client, redirectUri: "https://untrusted.invalid/callback" }] } }); check(response.statusCode === 400); check(updates === 0);
  response = await app.inject({ method: "POST", url: "/api/native-google/configuration", headers, payload: body }); check(response.statusCode === 200); check(response.json().revision === 1); check(!response.body.includes(secret)); check(!response.body.includes("clientSecret")); check(response.json().clients[0].secretConfigured === true);
  response = await app.inject({ method: "GET", url: "/api/native-google/configuration" }); check(!response.body.includes(secret)); check(!response.body.includes("clientSecret")); check(response.json().clients[0].projectId === "fixture-project");
  response = await app.inject({ method: "POST", url: "/api/native-google/configuration", headers, payload: body }); check(response.statusCode === 409); check(!response.body.includes(secret));
  response = await app.inject({ method: "POST", url: "/api/native-google/configuration?leak=yes", headers, payload: { ...body, expectedRevision: 1 } }); check(response.statusCode === 400);
  response = await app.inject({ method: "POST", url: "/api/native-google/configuration", headers, payload: { ...body, expectedRevision: 1, extraneous: true } }); check(response.statusCode === 400);
  absent = true; response = await app.inject({ method: "GET", url: "/api/native-google/configuration" }); check(response.json().canEdit === false); check(response.json().encryptionReady === false);
  response = await app.inject({ method: "POST", url: "/api/native-google/configuration", headers, payload: { ...body, expectedRevision: 1 } }); check(response.statusCode === 503);
  check(freshChecks >= 8);
  // A once-valid request may lose its role while waiting for the store lock.
  absent = false; let calls = 0;
  const second = Fastify({ logger: false }); registerNativeGoogleOperatorRoutes(second, { store: () => store, authorize: () => owner,
    isCurrentOperator: async () => ++calls === 1, update: async (input, authority) => { await store.update(input, async () => authority()); } });
  response = await second.inject({ method: "POST", url: "/api/native-google/configuration", headers, payload: { ...body, expectedRevision: 1 } }); check(response.statusCode === 403); check((await store.readPrivate()).revision === 1); await second.close();
  let current = true;
  const metadataRace = Fastify({ logger: false }); registerNativeGoogleOperatorRoutes(metadataRace, { store: () => ({ ...store, operatorStatus: async () => { const value = await store.operatorStatus(); current = false; return value; } }), authorize: () => owner,
    isCurrentOperator: async () => current, maintenanceReady: () => true, update: async () => { throw new Error("not used"); } });
  response = await metadataRace.inject({ method: "GET", url: "/api/native-google/configuration" }); check(response.statusCode === 403); check(!response.body.includes(client.projectId)); check(!response.body.includes(client.clientId)); await metadataRace.close();
  const ready = Fastify({ logger: false }); registerNativeGoogleOperatorRoutes(ready, { store: () => store, authorize: () => owner, isCurrentOperator: async () => true, maintenanceReady: () => true, update: async () => { throw new Error("not used"); } });
  response = await ready.inject({ method: "GET", url: "/api/native-google/configuration" }); check(response.json().maintenanceReady === true); check(!response.body.includes(secret)); await ready.close();
  console.log(JSON.stringify({ ok: true, checks, privateFixtureOnly: true, providerCalls: 0 }));
} finally { await app.close(); assert.ok(resolve(root).startsWith(resolve(tmpdir()) + "\\") || resolve(root).startsWith(resolve(tmpdir()) + "/")); await rm(root, { recursive: true, force: true }); }
