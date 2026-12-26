/** Disposable synthetic provider fixture shared by native runtime/HTTP tests. */
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import assert from "node:assert/strict";
import type { AccessSession } from "../src/access/session.js";
import { createNativeGmailRuntime, type NativeGmailRequestContext } from "../src/connectors/native-gmail-runtime.js";
import { createNativeGmailSlotStore, type NativeGmailSlot } from "../src/connectors/native-gmail-store.js";
import { GOOGLE_OIDC_JWKS_URL } from "../src/connectors/google-oidc.js";
import { GOOGLE_OAUTH_TOKEN_ENDPOINT } from "../src/connectors/google-oauth-client.js";
import { createGoogleGrantLifecycle } from "../src/connectors/google-grant-lifecycle.js";
import { replaceGmailMailboxDelegates, createGmailMailboxAuthorizer } from "../src/connectors/gmail-mailbox-access.js";
import { withGoogleProjectGate, issueGoogleGrantCapability } from "../src/connectors/google-grant-lifecycle-gate.js";
import { readGmailMailboxPolicy } from "../src/connectors/gmail-mailbox-policy-store.js";
import { googleGrantRevokeGroupId } from "../src/connectors/google-grant-vault.js";
import { gmailMailboxFamilyId } from "../src/connectors/gmail-mailbox-cache.js";

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...pair.publicKey.export({ format: "jwk" }), kid: "native-runtime-fixture-key", alg: "RS256", use: "sig" };
const scope = "openid email https://www.googleapis.com/auth/gmail.readonly";
export const fixtureClient = { key: "fixture-native-gmail", projectId: "fixture-native-project", clientId: "fixture-native-client.apps.googleusercontent.com", clientSecret: "fixture-client-secret-only",
  redirectUri: "https://app.example.test/app/google-mailbox-callback.html", features: ["gmail-inbox"] as ["gmail-inbox"] };
type Account = { subject: string; email: string; nonce: string; clientId: string; accessToken: string; refreshToken: string };
const tenantIds = ["hot-flash-docs", "gridiron-queens", "client-chicagoshots"] as const;
export async function nativeGmailFixture(fixtureOptions: { journalVersion?: 1 | 2; tenantId?: typeof tenantIds[number] } = {}) {
  const root = await mkdtemp(join(tmpdir(), "phantomforce-native-gmail-runtime-"));
  let clock = 1_795_980_000_000, loginValid = true, ownerRole: "owner" | "admin" | "member" | "client" = "owner", stableRole: "owner" | "admin" | "member" | "client" | null = "owner", history = "100";
  const ownerId = "fixture-owner", ownerSessionId = "fixture-native-owner-session-123456", delegateId = "fixture-delegate", delegateSessionId = "fixture-native-delegate-session-123456";
  const ctx: NativeGmailRequestContext = { tenantId: fixtureOptions.tenantId || tenantIds[0], userId: ownerId, authSessionId: ownerSessionId }, delegateCtx: NativeGmailRequestContext = { ...ctx, userId: delegateId, authSessionId: delegateSessionId };
  const sessions = (userId: string, authSessionId: string, role: string): AccessSession => ({ id: "db:" + authSessionId, authSessionId, userId, label: "Synthetic native fixture", role: "client", canManageAccess: false,
    businessTenantId: ctx.tenantId, orgId: ctx.tenantId, memberships: tenantIds.map(orgId => ({ orgId, orgName: orgId, role })) } as AccessSession);
  const loadCurrentSession = async (id: string) => id === ownerSessionId ? loginValid ? sessions(ownerId, id, ownerRole) : undefined : id === delegateSessionId ? sessions(delegateId, id, "member") : undefined;
  const codes = new Map<string, Account>(), access = new Map<string, Account>(), refresh = new Map<string, Account>(); let codeIndex = 0;
  const calls: Array<{ url: string; method: string }> = [];
  let beforeFetch: ((url: string, init?: RequestInit) => void | Promise<void>) | null = null;
  let categoriesHook: (() => void | Promise<void>) | null = null;
  const deleted = new Set<string>();
  const json = (url: string, value: unknown, status = 200) => { const response = new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } }); Object.defineProperty(response, "url", { value: url }); return response; };
  const jwt = (account: Account) => {
    const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: jwk.kid })).toString("base64url"), claims = Buffer.from(JSON.stringify({ iss: "https://accounts.google.com", aud: account.clientId, sub: account.subject,
      nonce: account.nonce, iat: Math.floor(clock / 1000), exp: Math.floor(clock / 1000) + 3600, email: account.email, email_verified: true })).toString("base64url");
    const input = header + "." + claims; return input + "." + sign("RSA-SHA256", Buffer.from(input), pair.privateKey).toString("base64url");
  };
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input); if (beforeFetch) await beforeFetch(url, init); if (init?.signal?.aborted) throw new Error("Synthetic aborted fetch"); calls.push({ url, method: init?.method || "GET" });
    if (url === GOOGLE_OIDC_JWKS_URL) return json(url, { keys: [jwk] });
    if (url === GOOGLE_OAUTH_TOKEN_ENDPOINT) {
      const body = new URLSearchParams(String(init?.body));
      if (body.get("grant_type") === "refresh_token") {
        const account = refresh.get(body.get("refresh_token") || ""); if (!account) return json(url, { error: "invalid_grant" }, 400);
        return json(url, { access_token: account.accessToken, token_type: "Bearer", expires_in: 3600, scope });
      }
      const account = codes.get(body.get("code") || ""); if (!account) return json(url, { error: "invalid_grant" }, 400);
      return json(url, { access_token: account.accessToken, refresh_token: account.refreshToken, token_type: "Bearer", expires_in: 3600, scope, id_token: jwt(account) });
    }
    const parsed = new URL(url), authorization = new Headers(init?.headers).get("authorization") || "", account = access.get(authorization.replace(/^Bearer /u, ""));
    if (parsed.origin !== "https://gmail.googleapis.com" || !account) return json(url, { error: "unauthorized" }, 401);
    if (parsed.pathname === "/gmail/v1/users/me/profile") return json(url, { emailAddress: account.email, historyId: history, messagesTotal: 17 - deleted.size, threadsTotal: 17 - deleted.size });
    if (parsed.pathname === "/gmail/v1/users/me/messages") {
      const offset = Number(parsed.searchParams.get("pageToken") || 0), size = Number(parsed.searchParams.get("maxResults") || 3), ids = Array.from({ length: 17 }, (_, index) => "m_" + (index + 1)).filter(id => !deleted.has(id)), page = ids.slice(offset, offset + size);
      return json(url, { messages: page.map(id => ({ id, threadId: "t_" + id })), ...(offset + size < ids.length ? { nextPageToken: String(offset + size) } : {}) });
    }
    if (parsed.pathname === "/gmail/v1/users/me/history") {
      return json(url, { historyId: history, history: history === "100" ? [] : [{ id: history, messagesDeleted: [...deleted].map(id => ({ message: { id, threadId: "t_" + id } })), labelsAdded: [{ message: { id: "m_1", threadId: "t_m_1" }, labelIds: ["STARRED"] }] }] });
    }
    const id = decodeURIComponent(parsed.pathname.split("/").at(-1)!);
    if (deleted.has(id)) return json(url, { error: "missing" }, 404);
    return json(url, { id, threadId: "t_" + id, historyId: history, internalDate: String(clock - Number(id.split("_")[1]) * 1000), labelIds: ["INBOX", ...(id === "m_1" ? ["SENT"] : []), ...(history !== "100" && id === "m_1" ? ["STARRED"] : [])], snippet: "Fixture private preview " + id,
      payload: { mimeType: "text/plain", headers: [{ name: "From", value: "fixture-sender@example.test" }, { name: "To", value: account.email }, { name: "Subject", value: "Private subject " + id }], body: { data: Buffer.from("Private body " + id).toString("base64url") } } });
  };
  const env = { PHANTOMFORCE_GOOGLE_DATA_DIR: root, PHANTOMFORCE_OAUTH_VAULT_SECRET: "fixture-native-master-secret-at-least-32-characters", PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-v1",
    PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS: JSON.stringify([fixtureClient]), PHANTOMFORCE_NATIVE_GMAIL_ENABLED: "true", PHANTOMFORCE_GOOGLE_LEGACY_COVERAGE: "complete-managed" };
  const options = { env, now: () => clock, maintenanceReady: () => true, loadCurrentSession, loadCurrentMembershipRole: async () => stableRole,
    allowedOrigins: ["https://app.example.test"], transport: { fetcher }, readerLimits: { maxMessages: 3, pageSize: 3, maxRequests: 8, maxMessagePages: 2 }, categories: async () => { if (categoriesHook) await categoriesHook(); return [{ id: "concerns", name: "Concerns" }]; } };
  let runtime = createNativeGmailRuntime(options);
  const recordStore = createNativeGmailSlotStore({ root: runtime.roots.attempts, env, now: () => clock,
    registryProjects: runtime.roots.projects.map(value => ({ projectId: value.projectId, gateRoot: value.lifecycle })) });
  // Existing suites keep exercising the exact v1 lineage. M20 suites explicitly
  // request v2 and use recordStore, never the compatibility projection below.
  if (fixtureOptions.journalVersion !== 2) await recordStore.update(ctx.tenantId, { expectedRevision: 0 }, () => {});
  // Old suites also create isolated peer tenants through the runtime. Project
  // exactly one such v2 record for those legacy assertions; M20 tests use the
  // actual collection through recordStore and never this compatibility helper.
  const store = { ...recordStore,
    async read(tenantId: string): Promise<NativeGmailSlot> {
      const document = await recordStore.readDocument(tenantId); assert.ok(document.records.length <= 1, "Legacy fixture projection requires exactly zero or one record");
      if (document.records[0]?.registryLocator === "legacy") return recordStore.read(tenantId);
      const record = document.records[0]; return { schemaVersion: 1, tenantId, revision: document.revision, version: record?.version || 0, pendingVersion: record?.pendingVersion || 0,
        active: record?.active || null, attempt: record?.attempt || null, job: record?.job || null };
    },
    async update(tenantId: string, fields: Parameters<typeof recordStore.update>[1], mutate: (draft: NativeGmailSlot) => void): Promise<NativeGmailSlot> {
      const document = await recordStore.readDocument(tenantId);
      if (!document.records.length || document.records[0]?.registryLocator === "legacy") return recordStore.update(tenantId, fields, mutate);
      assert.equal(document.records.length, 1, "Legacy fixture mutation must select its only record");
      await recordStore.updateDocument(tenantId, fields, draft => {
        const record = draft.records[0], legacy: NativeGmailSlot = { schemaVersion: 1, tenantId, revision: draft.revision, version: record.version, pendingVersion: record.pendingVersion, active: record.active, attempt: record.attempt, job: record.job };
        mutate(legacy); Object.assign(record, { version: legacy.version, pendingVersion: legacy.pendingVersion, active: legacy.active, attempt: legacy.attempt, job: legacy.job });
      });
      return this.read(tenantId);
    },
  };
  function authorize(start: { authorizationUrl: string }, input: { subject?: string; email?: string } = {}) {
    const url = new URL(start.authorizationUrl), code = "fixture_native_code_" + ++codeIndex, account: Account = { subject: input.subject || "109876543210123456789", email: input.email || "brand@example.test", nonce: url.searchParams.get("nonce")!, clientId: url.searchParams.get("client_id")!, accessToken: "fixture_native_access_" + codeIndex, refreshToken: "fixture_native_refresh_" + codeIndex };
    codes.set(code, account); access.set(account.accessToken, account); refresh.set(account.refreshToken, account); return { code, state: url.searchParams.get("state")! };
  }
  async function addDelegate(permissions: Array<"read" | "sync" | "triage">, connectionId?: string) {
    const document = await recordStore.readDocument(ctx.tenantId), record = connectionId ? document.records.find(row => row.active?.id === connectionId) : document.records.length === 1 ? document.records[0] : undefined;
    assert.ok(record?.active, "Delegate fixture requires an exact installed connection"); const active = record.active; const paths = runtime.roots.projects[0], familyId = gmailMailboxFamilyId({ tenantId: active.mailbox.tenantId, connectionId: active.mailbox.connectionId, principalId: active.mailbox.principalId, mailboxEmail: active.mailbox.mailboxEmail }), groupId = googleGrantRevokeGroupId(active.binding.identity);
    const saved = await withGoogleProjectGate({ root: paths.lifecycle, projectId: fixtureClient.projectId }, handle => readGmailMailboxPolicy({ projectId: fixtureClient.projectId, groupId, groupEpoch: active.groupEpoch, binding: active.mailbox, epoch: active.epoch }, { root: paths.policies, gateRoot: paths.lifecycle, env, capability: issueGoogleGrantCapability(handle, { groupId, epoch: active.groupEpoch, operation: "policy_read", resourceId: familyId, storageRoot: paths.policies }) }));
    const owner = (await loadCurrentSession(ownerSessionId))!, replacement = replaceGmailMailboxDelegates(owner, saved.policy, { expectedRevision: saved.policy!.revision, delegates: permissions.length ? [{ userId: delegateId, permissions }] : [] }, { currentMemberUserIds: [ownerId, delegateId] });
    const coordinator = createGoogleGrantLifecycle({ root: paths.lifecycle, env, now: () => clock, vault: { root: paths.vault, env }, nativeRegistry: { gmailRoot: runtime.roots.attempts }, registry: { projectId: fixtureClient.projectId, revision: 1, clientIds: [fixtureClient.clientId], legacyCoverage: "complete-managed" }, authorize: () => true,
      mailbox: { root: paths.cache, policyRoot: paths.policies, authorize: async (_actor, request, policyContext) => createGmailMailboxAuthorizer({ ...owner, orgId: ctx.tenantId, businessTenantId: ctx.tenantId }, { loadCurrentSession, loadPolicy: policyContext.loadPolicy, assertLifecycle: policyContext.assertLifecycle })(request) } });
    await coordinator.prepareMailboxPolicy({ kind: "human", actorId: ownerId, sessionId: ownerSessionId }, active.binding, active.mailbox, { epoch: active.epoch, expectedRevision: saved.revision, expectedBinding: active.mailbox, expectedEpoch: active.epoch, policy: replacement });
  }
  return { root, env, options, ctx, delegateCtx, client: fixtureClient, calls, store, recordStore, authorize, loadCurrentSession, addDelegate,
    get runtime() { return runtime; }, replaceRuntime: (nextEnv: Record<string, string | undefined>) => { runtime = createNativeGmailRuntime({ ...options, env: nextEnv }); return runtime; },
    setLogin: (value: boolean) => { loginValid = value; }, setOwnerRole: (value: typeof ownerRole) => { ownerRole = value; }, setStableRole: (value: typeof stableRole) => { stableRole = value; },
    advance: (milliseconds: number) => { clock += milliseconds; }, beforeFetch: (callback: typeof beforeFetch) => { beforeFetch = callback; }, deleteMessage: (id: string) => { deleted.add(id); history = "101"; },
    onCategories: (callback: typeof categoriesHook) => { categoriesHook = callback; },
    async close() { await runtime.close(); await store.close(); const absolute = resolve(root); assert.ok(absolute.startsWith(resolve(tmpdir()) + sep) && absolute.includes("phantomforce-native-gmail-runtime-")); await rm(absolute, { recursive: true, force: true }); } };
}
