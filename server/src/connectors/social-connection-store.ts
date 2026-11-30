/** Legacy connector custody. Reads are synchronous authenticated snapshots; every
 * mutation is serialized, admitted and CAS fenced. No native-purpose upgrade. */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import type { SocialAnalyticsPlatform } from "./social-analytics-connector.js";
import { loadLegacySocialEncryption, type LegacySocialEncryption } from "./legacy-social-encryption.js";
import { assertLegacySocialPrivateDirectory, assertLegacySocialRuntimeInventory, legacySocialPrivateRoots, LEGACY_SOCIAL_STORE_ID } from "./legacy-social-paths.js";
import { assertLegacySocialGate, withLegacySocialGate } from "./legacy-social-gate.js";
import { createLegacySocialStorage, socialDigest, socialFail, type LegacySocialStorage } from "./legacy-social-storage.js";
import { LegacyConnectionInputSchema, SocialActorSchema, SocialAppSnapshotSchema, SocialAssetPageSchema, SocialConnectionRefSchema, SocialOpaqueIdSchema, SocialPlatformSchema, SocialTenantSchema, canonicalSocialJson as canonical, computeSocialAppSnapshotDigest, type LegacySocialDocument, type SocialActor, type SocialAppSnapshot, type SocialAssetPage, type SocialAttempt, type SocialConnectionRef, type StoredConnection } from "./legacy-social-schema.js";
export type { SocialActor, SocialAppSnapshot, SocialAssetPage, SocialConnectionRef, StoredConnection } from "./legacy-social-schema.js";
export { LegacySocialStorageError } from "./legacy-social-storage.js";

export const DEFAULT_SOCIAL_WORKSPACE = "phantomforce-owner";
export const SOCIAL_ATTEMPT_MS = 20 * 60000;
export type SocialAdmit = () => Promise<boolean | void>;
export type SocialMutationAuthority = { actor: SocialActor; admit: SocialAdmit };
export type SocialConsumedAuthorization = Readonly<{ attemptId: string; authorizationVersion: 1; platform: SocialAnalyticsPlatform; workspaceKey: string; redirectUri: string; codeVerifier?: string; app: Readonly<SocialAppSnapshot> }>;
export type SocialAttemptView = { attemptId: string; attemptVersion: 1; platform: SocialAnalyticsPlatform; phase: "pending" | "exchanging" | "selecting" | "completed" | "failed" | "cancelled"; expiresAt: string; freshAuthRequired: boolean; message: string };
type Runtime = { roots: ReturnType<typeof legacySocialPrivateRoots>; storage: LegacySocialStorage; ready: () => boolean; now: () => number; generation: object };
type Evidence = { runtime: Runtime; actor: { tenantId: string; actorId: string; sessionHash: string }; attemptId: string; appDigest: string; expiresAt: number; issuedAt: number; mono: number; highwater: number; closed: boolean };
const evidence = new WeakMap<object, Evidence>(), frames = new WeakMap<object, { runtime: Runtime; refs: SocialConnectionRef[]; revision: number }>();
const attemptFrames = new WeakMap<object, { runtime: Runtime; attemptId: string; actor: SocialActor; appDigest: string; phase: string; revision: number; expiresAt: number }>();
const executions = new Map<string, { runtime: Runtime; expiresAt: number; mono: number }>();
let currentRuntime: Runtime | undefined;
const opaque = () => randomBytes(32).toString("base64url");
const hashSession = (sessionId: string) => socialDigest("phantomforce.legacy-social.session.v1\0" + sessionId);
export { computeSocialAppSnapshotDigest } from "./legacy-social-schema.js";
export const socialAppConfigurationDigest = computeSocialAppSnapshotDigest;
export function safeSocialWorkspaceKey(value: unknown) { return SocialTenantSchema.parse(value === undefined ? DEFAULT_SOCIAL_WORKSPACE : value); }
function tenant(value: unknown) { return SocialTenantSchema.parse(value); }
function actor(value: SocialActor) { return SocialActorSchema.parse(structuredClone(value)); }
function actorKey(value: SocialActor) { return { tenantId: value.tenantId, actorId: value.actorId, sessionHash: hashSession(value.sessionId) }; }
function sameActor(row: Pick<SocialAttempt, "tenantId" | "actorId" | "sessionHash">, who: SocialActor) { const key = actorKey(who); return row.tenantId === key.tenantId && row.actorId === key.actorId && row.sessionHash === key.sessionHash; }
async function admit(callback: SocialAdmit) { if (typeof callback !== "function") return socialFail("SOCIAL_AUTHORITY", 403); if (await callback() === false) return socialFail("SOCIAL_AUTHORITY", 403); }
function runtime() { const value = currentRuntime; if (!value || !value.ready()) return socialFail("SOCIAL_CUSTODY_UNAVAILABLE"); assertLegacySocialRuntimeInventory(value.roots); assertNoLegacySocialResidue(value.roots); return value; }
export function assertNoLegacySocialResidue(roots: ReturnType<typeof legacySocialPrivateRoots>) {
  let entries: string[]; try { entries = readdirSync(dirname(roots.legacy)); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  if (entries.length > 100000 || entries.some(name => name === "social-connections.json" || name.startsWith("social-connections.json."))) return socialFail("SOCIAL_MIGRATION_REQUIRED");
}
function initial(): LegacySocialDocument { return { version: 2, storeId: LEGACY_SOCIAL_STORE_ID, revision: 0, connections: [], attempts: [], migration: null }; }
function document(rt: Runtime) { const value = rt.storage.read(); if (value?.migration?.phase === "prepared") return socialFail("SOCIAL_MIGRATION_REQUIRED"); if (rt.storage.pending(value)) return socialFail("SOCIAL_RECOVERY_REQUIRED"); return value || initial(); }
function connection(doc: LegacySocialDocument, platform: SocialAnalyticsPlatform, scope: string) { return doc.connections.find(row => row.tenantId === scope && row.connection.platform === platform)?.connection || null; }
export function socialConnectionRef(value: StoredConnection, tenantId: string): SocialConnectionRef { return SocialConnectionRefSchema.parse({ tenantId, platform: value.platform, incarnation: value.incarnation, revision: value.revision, updatedAt: value.updatedAt }); }
function refMatches(value: StoredConnection | null, expected: SocialConnectionRef | null) { return expected === null ? value === null : value !== null && value.incarnation === expected.incarnation && value.revision === expected.revision && value.updatedAt === expected.updatedAt && value.platform === expected.platform; }
function activeAttempt(row: SocialAttempt, at: number) { return row.createdAt <= at && at < row.expiresAt && ["pending", "consumed", "selecting"].includes(row.phase); }
function clearAttempt(row: SocialAttempt, phase: "failed" | "cancelled" | "completed") { row.phase = phase; row.app = null; row.codeVerifier = null; row.selection = null; }
function prune(doc: LegacySocialDocument, at: number) { doc.attempts = doc.attempts.filter(row => row.expiresAt > at && row.createdAt <= at); if (doc.migration?.phase === "complete" && doc.migration.completedAt !== null && doc.migration.completedAt + 24 * 3600000 <= at) doc.migration.source = null; }
async function mutate<T>(rt: Runtime, callback: SocialAdmit, work: (value: LegacySocialDocument) => T, check?: (before: LegacySocialDocument, next: LegacySocialDocument) => void) {
  return withLegacySocialGate({ root: rt.roots.base, storeId: LEGACY_SOCIAL_STORE_ID }, async gate => {
    if (!rt.ready() || currentRuntime !== rt) return socialFail("SOCIAL_CUSTODY_UNAVAILABLE"); assertNoLegacySocialResidue(rt.roots);
    const current = rt.storage.read(); rt.storage.cleanPending(gate, current); if (current?.migration?.phase === "prepared") return socialFail("SOCIAL_MIGRATION_REQUIRED");
    const next = structuredClone(current || initial()); prune(next, rt.now()); const result = work(next);
    await rt.storage.save(gate, current, next, async () => { await admit(callback); if (!rt.ready() || currentRuntime !== rt) return socialFail("SOCIAL_CUSTODY_UNAVAILABLE"); assertLegacySocialRuntimeInventory(rt.roots); assertNoLegacySocialResidue(rt.roots); check?.(current || initial(), next); }); return result;
  });
}
export async function initializeSocialConnectionStore(input: { env?: Record<string, string | undefined>; encryption?: LegacySocialEncryption; maintenanceReady?: () => boolean; now?: () => number } = {}) {
  const env = { ...(input.env || process.env) }, roots = legacySocialPrivateRoots(env), encryption = input.encryption || await loadLegacySocialEncryption(env, { bootstrap: false });
  if (!encryption.ready) return socialFail("SOCIAL_KEY_REQUIRED"); await assertLegacySocialPrivateDirectory(roots.base);
  const rt: Runtime = { roots, storage: createLegacySocialStorage({ path: roots.store, secret: encryption.secret, keyId: encryption.keyId }), ready: input.maintenanceReady || (() => true), now: input.now || Date.now, generation: {} };
  assertLegacySocialRuntimeInventory(roots); assertNoLegacySocialResidue(roots); document(rt); currentRuntime = rt;
  return { ready: rt.ready(), path: roots.store, encrypted: true as const };
}
export function closeSocialConnectionStore() { currentRuntime = undefined; executions.clear(); }
export function getStoredSocialConnection(platform: SocialAnalyticsPlatform, workspaceKey = DEFAULT_SOCIAL_WORKSPACE): StoredConnection | null {
  const rt = runtime(), scope = safeSocialWorkspaceKey(workspaceKey), doc = document(rt), value = connection(doc, platform, scope); if (!value) return null;
  const result = structuredClone(value); frames.set(result, { runtime: rt, refs: [socialConnectionRef(result, scope)], revision: doc.revision }); return result;
}
export function listStoredSocialConnections(workspaceKey = DEFAULT_SOCIAL_WORKSPACE) {
  const rt = runtime(), scope = safeSocialWorkspaceKey(workspaceKey), doc = document(rt), result: Partial<Record<SocialAnalyticsPlatform, StoredConnection>> = {};
  for (const row of doc.connections.filter(row => row.tenantId === scope)) result[row.connection.platform] = structuredClone(row.connection);
  frames.set(result, { runtime: rt, refs: Object.values(result).map(value => socialConnectionRef(value!, scope)), revision: doc.revision }); return result;
}
export function prepareSocialConnectionReadFence(input: SocialConnectionRef | StoredConnection | object, options: { requireUnexpired?: boolean } = {}) {
  if (attemptFrames.has(input)) return prepareSocialAttemptReadFence(input);
  const rt = runtime(), frame = frames.get(input); let refs: SocialConnectionRef[];
  if (frame) { if (frame.runtime !== rt) return socialFail("SOCIAL_CONFLICT", 409); refs = structuredClone(frame.refs); }
  else refs = [SocialConnectionRefSchema.parse(input)];
  const issuedAt = rt.now(), mono = performance.now(); let highwater = issuedAt;
  return Object.freeze({ assertCurrent() {
    const at = rt.now(); if (currentRuntime !== rt || !rt.ready() || at < highwater || performance.now() - mono >= 60000) return socialFail("SOCIAL_CONFLICT", 409); highwater = at;
    const doc = document(rt); assertNoLegacySocialResidue(rt.roots); if (frame && doc.revision !== frame.revision) return socialFail("SOCIAL_CONFLICT", 409);
    for (const ref of refs) { const value = connection(doc, ref.platform, ref.tenantId); if (!refMatches(value, ref) || options.requireUnexpired && value?.expiresAt && Date.parse(value.expiresAt) <= at) return socialFail("SOCIAL_CONFLICT", 409); }
  } });
}
export const prepareSocialConnectionReadReceipt = prepareSocialConnectionReadFence;
/** Internal bounded history storage transaction. Provider requests and custody
 * mutations are forbidden inside work; fresh actor authority is caller-owned. */
export async function withSocialConnectionReadGate<T>(reference: SocialConnectionRef, work: (fence: { assertCurrent(): void }) => Promise<T>): Promise<T> {
  const rt = runtime(), ref = SocialConnectionRefSchema.parse(structuredClone(reference));
  return withLegacySocialGate({ root: rt.roots.base, storeId: LEGACY_SOCIAL_STORE_ID }, async gate => {
    const fence = prepareSocialConnectionReadFence(ref, { requireUnexpired: true }), guard = Object.freeze({ assertCurrent() { assertLegacySocialGate(gate, { root: rt.roots.base, storeId: LEGACY_SOCIAL_STORE_ID }); fence.assertCurrent(); } });
    guard.assertCurrent(); const result = await work(guard); guard.assertCurrent(); return result;
  });
}
function checkedApp(input: SocialAppSnapshot, platform: SocialAnalyticsPlatform) { const value = SocialAppSnapshotSchema.parse(structuredClone(input)); if (value.platform !== platform || value.configurationDigest !== computeSocialAppSnapshotDigest(value)) return socialFail("SOCIAL_APP_CHANGED", 409); return value; }
export async function savePendingSocialOAuthState(state: string, platform: SocialAnalyticsPlatform, extra: { workspaceKey: string; actorId: string; sessionId: string; app: SocialAppSnapshot; codeVerifier?: string; redirectUri?: string; admit: SocialAdmit }) {
  const rt = runtime(), who = actor({ tenantId: extra.workspaceKey, actorId: extra.actorId, sessionId: extra.sessionId }), app = checkedApp(extra.app, platform), at = rt.now();
  if (!state || state.length > 4096 || extra.redirectUri && extra.redirectUri !== app.redirectUri || extra.codeVerifier !== undefined && (extra.codeVerifier.length < 1 || extra.codeVerifier.length > 1024)) return socialFail("SOCIAL_INPUT", 400);
  const row: SocialAttempt = { attemptId: opaque(), version: 1, platform, tenantId: who.tenantId, actorId: who.actorId, sessionHash: hashSession(who.sessionId), stateDigest: socialDigest(state), createdAt: at, expiresAt: at + SOCIAL_ATTEMPT_MS, phase: "pending", app, appDigest: app.configurationDigest, codeVerifier: extra.codeVerifier || null, expected: null, completed: null, selection: null };
  await mutate(rt, extra.admit, doc => { for (const old of doc.attempts.filter(old => old.tenantId === who.tenantId && old.platform === platform && activeAttempt(old, at))) { clearAttempt(old, "cancelled"); executions.delete(old.attemptId); } const existing = connection(doc, platform, who.tenantId); row.expected = existing ? socialConnectionRef(existing, who.tenantId) : null; doc.attempts.push(row); }, () => { if (!activeAttempt(row, rt.now())) return socialFail("SOCIAL_ATTEMPT_UNAVAILABLE", 409); });
  await admit(extra.admit); const saved = document(rt).attempts.find(value => value.attemptId === row.attemptId); if (!saved || !activeAttempt(saved, rt.now()) || saved.phase !== "pending") return socialFail("SOCIAL_CONFLICT", 409);
  return { attemptId: row.attemptId, authorizationVersion: 1 as const, attemptVersion: 1 as const, expiresAt: new Date(row.expiresAt).toISOString() };
}
function seal(rt: Runtime, row: SocialAttempt, who: SocialActor): SocialConsumedAuthorization {
  if (!row.app) return socialFail("SOCIAL_ATTEMPT_UNAVAILABLE", 409);
  const snapshot = structuredClone(row.app); Object.freeze(snapshot.scopes); if (snapshot.extra) Object.freeze(snapshot.extra); Object.freeze(snapshot);
  const result: SocialConsumedAuthorization = Object.freeze({ attemptId: row.attemptId, authorizationVersion: 1, platform: row.platform, workspaceKey: row.tenantId, redirectUri: row.app.redirectUri, ...(row.codeVerifier ? { codeVerifier: row.codeVerifier } : {}), app: snapshot });
  const now = rt.now(); evidence.set(result, { runtime: rt, actor: actorKey(who), attemptId: row.attemptId, appDigest: row.appDigest, expiresAt: row.expiresAt, issuedAt: now, mono: performance.now(), highwater: now, closed: false }); executions.set(row.attemptId, { runtime: rt, expiresAt: row.expiresAt, mono: performance.now() }); return result;
}
function live(reference: SocialConsumedAuthorization, context: { actor: SocialActor; appDigest: string }, doc?: LegacySocialDocument) {
  const rt = runtime(), saved = evidence.get(reference), who = actor(context.actor), at = rt.now();
  if (!saved || saved.closed || saved.runtime !== rt || saved.appDigest !== context.appDigest || canonical(saved.actor) !== canonical(actorKey(who)) || at < saved.highwater || at >= saved.expiresAt || performance.now() - saved.mono >= Math.min(SOCIAL_ATTEMPT_MS, saved.expiresAt - saved.issuedAt)) return socialFail("SOCIAL_ATTEMPT_UNAVAILABLE", 409); saved.highwater = at;
  const row = (doc || document(rt)).attempts.find(value => value.attemptId === saved.attemptId);
  if (!row || !sameActor(row, who) || row.appDigest !== context.appDigest || !activeAttempt(row, at) || !["consumed", "selecting"].includes(row.phase)) return socialFail("SOCIAL_ATTEMPT_UNAVAILABLE", 409); return row;
}
export function assertCurrentSocialAuthorization(reference: SocialConsumedAuthorization, context: { actor: SocialActor; appDigest: string }) { live(reference, context); }
/** Always call from the provider execution's finally, even if fresh authority
 * prevents the durable failure receipt. Closing cannot grant any capability. */
export function endSocialAuthorizationExecution(reference: SocialConsumedAuthorization) { const saved = evidence.get(reference); if (!saved) return; saved.closed = true; const entry = executions.get(saved.attemptId); if (entry?.runtime === saved.runtime) executions.delete(saved.attemptId); }
export async function consumePendingSocialOAuthState(state: string, context: SocialMutationAuthority & { appDigest: string; expectedAttemptId?: string }) {
  const rt = runtime(), who = actor(context.actor); let selected: SocialAttempt | null = null;
  await mutate(rt, context.admit, doc => { const row = doc.attempts.find(value => value.stateDigest === socialDigest(state)); if (!row || context.expectedAttemptId !== undefined && row.attemptId !== context.expectedAttemptId || row.phase !== "pending" || !sameActor(row, who) || row.appDigest !== context.appDigest || !activeAttempt(row, rt.now())) return socialFail("SOCIAL_ATTEMPT_UNAVAILABLE", 409); row.phase = "consumed"; selected = structuredClone(row); }, (_before, next) => { const row = next.attempts.find(row => row.stateDigest === socialDigest(state)); if (!row || !activeAttempt(row, rt.now())) return socialFail("SOCIAL_ATTEMPT_UNAVAILABLE", 409); });
  await admit(context.admit); if (!selected) return socialFail("SOCIAL_ATTEMPT_UNAVAILABLE", 409); const result = seal(rt, selected, who); live(result, context); return result;
}
export function isCurrentSocialAuthorization(platform: SocialAnalyticsPlatform, workspaceKey: string, version: number | undefined) { const rt = runtime(), doc = document(rt); return version === 1 && doc.attempts.some(row => row.platform === platform && row.tenantId === safeSocialWorkspaceKey(workspaceKey) && activeAttempt(row, rt.now())); }
export function socialAuthorizationPending(platform: SocialAnalyticsPlatform, workspaceKey: string) { return isCurrentSocialAuthorization(platform, workspaceKey, 1); }
export async function saveStoredSocialConnection(platform: SocialAnalyticsPlatform, data: Omit<StoredConnection, "platform" | "connectedAt" | "updatedAt" | "incarnation" | "revision" | "issuerState" | "appDigest" | "protocol" | "authorizationAttemptId">, workspaceKey: string, context: SocialMutationAuthority & { authorization: SocialConsumedAuthorization; appDigest: string; expected?: SocialConnectionRef | null }) {
  const rt = runtime(), who = actor(context.actor), fields = LegacyConnectionInputSchema.parse(structuredClone(data)); if (who.tenantId !== tenant(workspaceKey) || context.authorization.platform !== platform) return socialFail("SOCIAL_AUTHORITY", 403);
  let ref: SocialConnectionRef | undefined;
  await mutate(rt, context.admit, doc => { const row = live(context.authorization, context, doc), old = connection(doc, platform, who.tenantId); if (!refMatches(old, row.expected) || context.expected !== undefined && !refMatches(old, context.expected)) return socialFail("SOCIAL_CONFLICT", 409);
    const at = new Date(Math.max(rt.now(), old ? Date.parse(old.updatedAt) + 1 : 0)).toISOString();
    // Reauthorization never borrows a previous refresh token or a different app's fields.
    const value: StoredConnection = { ...fields, platform, connectedAt: old?.connectedAt || at, updatedAt: at, incarnation: old?.incarnation || opaque(), revision: (old?.revision || 0) + 1, issuerState: "authorization_exchange", appDigest: row.appDigest, protocol: row.app!.protocol, authorizationAttemptId: row.attemptId };
    const index = doc.connections.findIndex(item => item.tenantId === who.tenantId && item.connection.platform === platform); if (index < 0) doc.connections.push({ tenantId: who.tenantId, connection: value }); else doc.connections[index].connection = value;
    ref = socialConnectionRef(value, who.tenantId); row.completed = ref; clearAttempt(row, "completed"); }, before => { live(context.authorization, context, before); if (fields.expiresAt && Date.parse(fields.expiresAt) <= rt.now() || fields.refreshExpiresAt && Date.parse(fields.refreshExpiresAt) <= rt.now()) return socialFail("SOCIAL_TOKEN_EXPIRED", 409); });
  executions.delete(context.authorization.attemptId); await admit(context.admit); if (!ref) return socialFail(); const current = getStoredSocialConnection(platform, workspaceKey); if (!refMatches(current, ref)) return socialFail("SOCIAL_CONFLICT", 409); return redactedConnection(current);
}
export async function finishSocialAuthorization(reference: SocialConsumedAuthorization, context: SocialMutationAuthority & { appDigest: string; outcome?: "failed" | "cancelled" }) {
  const rt = runtime(), who = actor(context.actor); await mutate(rt, context.admit, doc => { const saved = evidence.get(reference); if (!saved || saved.runtime !== rt || canonical(saved.actor) !== canonical(actorKey(who)) || saved.appDigest !== context.appDigest) return socialFail("SOCIAL_ATTEMPT_UNAVAILABLE", 409); const row = doc.attempts.find(value => value.attemptId === saved.attemptId); if (!row || !sameActor(row, who)) return; if (["pending", "consumed", "selecting"].includes(row.phase)) clearAttempt(row, context.outcome || "failed"); }); evidence.delete(reference); executions.delete(reference.attemptId);
}
export async function savePendingSocialAssetSelection(input: { platform: "facebook" | "instagram"; workspaceKey: string; authorizationVersion: number; pages: SocialAssetPage[]; scopes: string[]; tokenExpiresAt?: string }, context: SocialMutationAuthority & { authorization: SocialConsumedAuthorization; appDigest: string }) {
  const rt = runtime(), fields = z.object({ platform: z.enum(["facebook", "instagram"]), workspaceKey: SocialTenantSchema, authorizationVersion: z.literal(1), pages: z.array(SocialAssetPageSchema).min(1).max(100), scopes: z.array(z.string().max(2048)).max(100), tokenExpiresAt: z.string().datetime().optional() }).strict().parse(structuredClone(input)); let id = "";
  await mutate(rt, context.admit, doc => { const row = live(context.authorization, context, doc); if (row.tenantId !== fields.workspaceKey || row.platform !== fields.platform || new Set(fields.pages.map(page => page.id)).size !== fields.pages.length) return socialFail("SOCIAL_INPUT", 400); const expiresAt = Math.min(row.expiresAt, fields.tokenExpiresAt ? Date.parse(fields.tokenExpiresAt) : Infinity); if (expiresAt <= rt.now()) return socialFail("SOCIAL_ATTEMPT_UNAVAILABLE", 409); id = opaque(); row.selection = { selectionId: id, pages: fields.pages, scopes: fields.scopes, tokenExpiresAt: fields.tokenExpiresAt, expiresAt }; row.phase = "selecting"; });
  endSocialAuthorizationExecution(context.authorization); await admit(context.admit); const result = listPendingSocialAssetSelections(fields.workspaceKey).find(row => row.selectionId === id); if (!result) return socialFail("SOCIAL_CONFLICT", 409); return result;
}
export function listPendingSocialAssetSelections(workspaceKey = DEFAULT_SOCIAL_WORKSPACE) {
  const rt = runtime(), at = rt.now(); return document(rt).attempts.filter(row => row.tenantId === safeSocialWorkspaceKey(workspaceKey) && row.phase === "selecting" && activeAttempt(row, at) && row.selection && row.selection.expiresAt > at).map(row => ({ platform: row.platform, selectionId: row.selection!.selectionId, expiresAt: new Date(row.selection!.expiresAt).toISOString(), pages: row.selection!.pages.map(page => ({ id: page.id, name: page.name, instagramUsername: page.instagramUsername || "" })) }));
}
export async function consumePendingSocialAssetSelection(platform: SocialAnalyticsPlatform, selectionId: string, pageId: string, workspaceKey: string, context: SocialMutationAuthority & { appDigest: string }) {
  const rt = runtime(), who = actor(context.actor); let selected: { row: SocialAttempt; page: SocialAssetPage; scopes: string[]; tokenExpiresAt?: string } | undefined;
  await mutate(rt, context.admit, doc => { const row = doc.attempts.find(value => value.selection?.selectionId === selectionId); if (!row || row.phase !== "selecting" || row.platform !== platform || row.tenantId !== workspaceKey || who.tenantId !== workspaceKey || !sameActor(row, who) || row.appDigest !== context.appDigest || !activeAttempt(row, rt.now()) || row.selection!.expiresAt <= rt.now()) return socialFail("SOCIAL_ATTEMPT_UNAVAILABLE", 409); const page = row.selection!.pages.find(value => value.id === pageId); if (!page || platform === "instagram" && !page.instagramId) return socialFail("SOCIAL_INPUT", 400); selected = { row: structuredClone(row), page: structuredClone(page), scopes: [...row.selection!.scopes], tokenExpiresAt: row.selection!.tokenExpiresAt }; row.selection = null; row.phase = "consumed"; });
  await admit(context.admit); if (!selected) return socialFail(); const authorization = seal(rt, selected.row, who); live(authorization, context); return { platform, workspaceKey, authorizationVersion: 1, ...selected, authorization };
}
export async function disconnectStoredSocialConnection(platform: SocialAnalyticsPlatform, workspaceKey: string, context: SocialMutationAuthority & { expected?: SocialConnectionRef | null }) {
  const rt = runtime(), who = actor(context.actor); if (who.tenantId !== tenant(workspaceKey)) return socialFail("SOCIAL_AUTHORITY", 403); let disconnected = false;
  await mutate(rt, context.admit, doc => { const old = connection(doc, platform, who.tenantId); if (context.expected !== undefined && !refMatches(old, context.expected)) return socialFail("SOCIAL_CONFLICT", 409); disconnected = old !== null; doc.connections = doc.connections.filter(row => !(row.tenantId === who.tenantId && row.connection.platform === platform)); for (const row of doc.attempts.filter(row => row.tenantId === who.tenantId && row.platform === platform)) { clearAttempt(row, "cancelled"); executions.delete(row.attemptId); } });
  await admit(context.admit); if (getStoredSocialConnection(platform, workspaceKey)) return socialFail("SOCIAL_CONFLICT", 409); return { platform, tenant_id: workspaceKey, disconnected, providerRevoked: false };
}
export function socialAuthorizationAttemptStatus(attemptId: string, context: { actor: SocialActor; appDigest: string }): SocialAttemptView {
  const rt = runtime(), who = actor(context.actor); SocialOpaqueIdSchema.parse(attemptId); const doc = document(rt), row = doc.attempts.find(value => value.attemptId === attemptId);
  if (!row || !sameActor(row, who) || row.appDigest !== context.appDigest) return socialFail("SOCIAL_ATTEMPT_UNAVAILABLE", 404);
  const execution = executions.get(row.attemptId), expired = !activeAttempt(row, rt.now()), orphan = row.phase === "consumed" && (!execution || execution.runtime !== rt || execution.expiresAt <= rt.now() || performance.now() - execution.mono >= SOCIAL_ATTEMPT_MS), completedCurrent = row.phase !== "completed" || row.completed !== null && refMatches(connection(doc, row.platform, row.tenantId), row.completed);
  const phase = !completedCurrent || expired && ["pending", "consumed", "selecting"].includes(row.phase) ? "failed" : row.phase === "consumed" ? "exchanging" : row.phase;
  const result: SocialAttemptView = { attemptId: row.attemptId, attemptVersion: 1, platform: row.platform, phase, expiresAt: new Date(row.expiresAt).toISOString(), freshAuthRequired: !completedCurrent || row.phase !== "completed" && (expired || orphan || row.phase === "failed"), message: phase === "completed" ? "The connection was saved." : orphan ? "Authorization was consumed. Start fresh if it did not finish." : phase === "failed" ? "Start a fresh authorization." : "Authorization is pending." };
  attemptFrames.set(result, { runtime: rt, attemptId, actor: who, appDigest: context.appDigest, phase: row.phase, revision: doc.revision, expiresAt: row.expiresAt }); return result;
}
export function socialAuthorizationAttemptPlatform(attemptId: string, input: SocialActor) { const rt = runtime(), who = actor(input); SocialOpaqueIdSchema.parse(attemptId); const row = document(rt).attempts.find(value => value.attemptId === attemptId); if (!row || !sameActor(row, who)) return socialFail("SOCIAL_ATTEMPT_UNAVAILABLE", 404); return row.platform; }
export function prepareSocialAttemptReadFence(view: object) { const frame = attemptFrames.get(view); if (!frame || frame.runtime !== runtime()) return socialFail("SOCIAL_CONFLICT", 409); const mono = performance.now(), activeView = ["pending", "exchanging", "selecting"].includes((view as SocialAttemptView).phase); let highwater = frame.runtime.now(); return Object.freeze({ assertCurrent() { const rt = runtime(), at = rt.now(); if (rt !== frame.runtime || at < highwater || activeView && at >= frame.expiresAt || performance.now() - mono >= 60000) return socialFail("SOCIAL_CONFLICT", 409); highwater = at; const doc = document(rt), row = doc.attempts.find(value => value.attemptId === frame.attemptId); if (doc.revision !== frame.revision || !row || !sameActor(row, frame.actor) || row.appDigest !== frame.appDigest || row.phase !== frame.phase || row.phase === "completed" && (!row.completed || !refMatches(connection(doc, row.platform, row.tenantId), row.completed))) return socialFail("SOCIAL_CONFLICT", 409); } }); }
export const getSocialAuthorizationAttempt = socialAuthorizationAttemptStatus;
export async function cancelSocialAuthorizationAttempt(attemptId: string, context: SocialMutationAuthority & { appDigest: string }) { const rt = runtime(), who = actor(context.actor); await mutate(rt, context.admit, doc => { const row = doc.attempts.find(value => value.attemptId === attemptId); if (!row || !sameActor(row, who) || row.appDigest !== context.appDigest) return socialFail("SOCIAL_ATTEMPT_UNAVAILABLE", 404); if (row.phase !== "completed") clearAttempt(row, "cancelled"); }); await admit(context.admit); return socialAuthorizationAttemptStatus(attemptId, context); }
/** Narrow automatic cleanup: expires only this store's authorization metadata. */
export async function expireSocialConnectionAttempts() { const rt = runtime(), before = document(rt), at = rt.now(); if (!before.attempts.some(row => row.expiresAt <= at || row.createdAt > at) && !(before.migration?.phase === "complete" && before.migration.source && before.migration.completedAt! + 24 * 3600000 <= at)) return { expired: 0 }; const count = before.attempts.length; await mutate(rt, async () => {}, () => {}); return { expired: count - document(rt).attempts.length }; }
export function redactedConnection(value: StoredConnection | null | undefined) { if (!value) return null; return { platform: value.platform, provider: value.provider, connectedAt: value.connectedAt, updatedAt: value.updatedAt, accountId: value.accountId, accountName: value.accountName, accountHandle: value.accountHandle, pageId: value.pageId, pageName: value.pageName, businessAccountId: value.businessAccountId, expiresAt: value.expiresAt, scopes: value.scopes || [], hasAccessToken: Boolean(value.accessToken), hasRefreshToken: Boolean(value.refreshToken), metadata: value.metadata || {}, incarnation: value.incarnation, revision: value.revision, issuerState: value.issuerState }; }
export function socialConnectionStoreStatus(workspaceKey = DEFAULT_SOCIAL_WORKSPACE) { const rt = runtime(), key = safeSocialWorkspaceKey(workspaceKey), rows = listStoredSocialConnections(key); const result = { path: rt.roots.store, workspaceKey: key, encrypted: true, connections: Object.fromEntries(Object.entries(rows).map(([platform, row]) => [platform, redactedConnection(row)])), secretsExposed: false }; const frame = frames.get(rows); if (frame) frames.set(result, frame); return result; }
