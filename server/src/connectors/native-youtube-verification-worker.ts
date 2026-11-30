/** Internal periodic YouTube verification. No human session is fabricated or
 * retained. A current lifecycle gate issues a short job capability; provider
 * refresh + userinfo + mine run outside that gate, followed by a source CAS.
 * https://developers.google.com/youtube/terms/developer-policies (III.D.3/E.4)
 * Scheduling, durable deadlines and exact retirement belong to the coordinator.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { resolve } from "node:path";
import { z } from "zod";
import { assertGoogleGrantCapability, issueGoogleGrantCapability, type GoogleProjectGate } from "./google-grant-lifecycle-gate.js";
import { GoogleGrantBindingSchema, GoogleGrantIdentitySchema, googleGrantBindingId, googleGrantRevokeGroupId } from "./google-grant-vault.js";
import { GoogleOAuthClientError, parseGoogleOAuthClients, refreshGoogleOAuthToken, type GoogleOAuthClientConfiguration, type GoogleOAuthTokenBundle } from "./google-oauth-client.js";
import { assertNativeYouTubeChannel, verifyNativeYouTubeChannel, type VerifiedNativeYouTubeChannel } from "./native-youtube-channel.js";
import { loadCurrentGmailMailboxApprover } from "./gmail-mailbox-access.js";
import type { NativeYouTubeRefreshOptions, NativeYouTubeRefreshSource } from "./native-youtube-refresh.js";
import { createYouTubeContext, freezeYouTube, NativeYouTubeError, YOUTUBE_ANALYTICS_READONLY_SCOPE, YOUTUBE_READONLY_SCOPE } from "./native-youtube-transport.js";

const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), positive = integer.positive(),
  opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,179}$/u),
  token = z.string().regex(/^[\x21-\x7e]{1,32768}$/u), featureSchema = z.enum(["youtube-inbox", "youtube-analytics"]),
  scopes = z.array(z.string().regex(/^(?:openid|email|profile|https:\/\/www\.googleapis\.com\/auth\/[A-Za-z0-9._/-]{1,250})$/u)).max(100).refine(values => new Set(values).size === values.length),
  fence = z.object({ projectId: label, projectAuthEpoch: integer, registryRevision: integer }).strict();
const scopeSchema = z.object({ projectId: label, gateRoot: z.string().min(1).max(4096), jobId: opaque,
  groupId: z.string().regex(/^ggr_[a-f0-9]{64}$/u), groupEpoch: integer, binding: GoogleGrantBindingSchema, recordId: opaque,
  authorizationAttemptVersion: positive, approverId: label, feature: featureSchema, credentialRevision: positive.max(Number.MAX_SAFE_INTEGER - 1),
  bindingRevision: positive, authorizationFence: fence, resourceEpoch: z.string().regex(/^[A-Za-z0-9_-]{16,180}$/u),
  verificationDeadlineAt: positive, issuedAt: positive, expiresAt: positive }).strict();
export type NativeYouTubeVerificationScope = z.infer<typeof scopeSchema>;
declare const claimBrand: unique symbol;
declare const proofBrand: unique symbol;
export type NativeYouTubeVerificationClaim = Readonly<{ [claimBrand]: true }>;
export type NativeYouTubeVerificationProof = Readonly<{ [proofBrand]: true }>;
export class NativeYouTubeVerificationError extends Error {
  readonly code = "NATIVE_YOUTUBE_VERIFICATION_REQUIRED";
  constructor() { super("Current approved YouTube verification authority is required."); this.name = "NativeYouTubeVerificationError"; }
}
function denied(): never { throw new NativeYouTubeVerificationError(); }
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const same = (left: string, right: string) => timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
const time = (value: number) => { if (!Number.isSafeInteger(value) || value <= 0 || value > 8_640_000_000_000_000) denied(); return value; };
function parsedScope(input: unknown): Readonly<NativeYouTubeVerificationScope> {
  const checked = scopeSchema.safeParse(input); if (!checked.success) denied(); const value = checked.data;
  if (value.binding.resourceType !== "youtube_channel" || value.binding.identity.projectId !== value.projectId
    || value.authorizationFence.projectId !== value.projectId || googleGrantRevokeGroupId(value.binding.identity) !== value.groupId
    || value.binding.identity.authorizationContext?.kind !== "youtube_channel" || !opaque.safeParse(value.binding.identity.authorizationContext.authorizationId).success
    || value.expiresAt <= value.issuedAt || value.expiresAt - value.issuedAt > 60_000 || value.verificationDeadlineAt <= value.issuedAt
    || value.expiresAt > value.verificationDeadlineAt) denied();
  return freezeYouTube({ ...value, gateRoot: resolve(value.gateRoot) });
}
type ClaimState = { live: boolean; scope: Readonly<NativeYouTubeVerificationScope>; now: () => number; utcHighWater: number; monotonicDeadline: number };
const claims = new WeakMap<object, ClaimState>();
/** Coordinator-only issuer. A dead/wrong project gate cannot mint work. The
 * resulting job survives gate exit solely for its bounded provider operation. */
export function issueNativeYouTubeVerificationClaim(gate: GoogleProjectGate, input: NativeYouTubeVerificationScope, nowFn: () => number = Date.now): NativeYouTubeVerificationClaim {
  try {
    const scope = parsedScope(input), at = time(nowFn()); if (at < scope.issuedAt || at >= scope.expiresAt) denied();
    const permit = issueGoogleGrantCapability(gate, { groupId: scope.groupId, epoch: scope.groupEpoch, operation: "status", resourceId: googleGrantBindingId(scope.binding), storageRoot: scope.gateRoot });
    assertGoogleGrantCapability(permit, { projectId: scope.projectId, gateRoot: scope.gateRoot, groupId: scope.groupId, epoch: scope.groupEpoch, operation: "status", resourceId: googleGrantBindingId(scope.binding), storageRoot: scope.gateRoot });
    const claim = Object.freeze(Object.create(null)) as NativeYouTubeVerificationClaim;
    claims.set(claim, { live: true, scope, now: nowFn, utcHighWater: at, monotonicDeadline: performance.now() + scope.expiresAt - at }); return claim;
  } catch { return denied(); }
}
export function inspectNativeYouTubeVerificationClaim(claim: unknown, at?: number): Readonly<NativeYouTubeVerificationScope> {
  try {
    const state = claim && typeof claim === "object" ? claims.get(claim) : undefined; if (!state?.live) denied();
    const current = time(at === undefined ? state.now() : at);
    if (current < state.utcHighWater || current < state.scope.issuedAt || current >= state.scope.expiresAt || performance.now() >= state.monotonicDeadline) { state.live = false; denied(); }
    state.utcHighWater = current; return state.scope;
  } catch { return denied(); }
}
export function closeNativeYouTubeVerificationClaim(claim: unknown): void { const state = claim && typeof claim === "object" ? claims.get(claim) : undefined; if (state) state.live = false; }

const sourceSchema = z.object({ identity: GoogleGrantIdentitySchema, credentialRevision: positive.max(Number.MAX_SAFE_INTEGER - 1), bindingRevision: positive,
  accessToken: token, refreshToken: token, expiresAt: z.string().datetime(), scopes, groupEpoch: integer, authorizationFence: fence });
const tokensSchema = z.object({ accessToken: token, refreshToken: token.nullable().optional(), expiresAt: z.string().datetime(), scopes }).strict();
function required(values: readonly string[], feature: NativeYouTubeVerificationScope["feature"]) {
  if (!values.includes("openid") || !values.includes(YOUTUBE_READONLY_SCOPE) || feature === "youtube-analytics" && !values.includes(YOUTUBE_ANALYTICS_READONLY_SCOPE)) throw new NativeYouTubeError("YOUTUBE_SCOPE_REQUIRED");
}
function sourceSnapshot(input: NativeYouTubeRefreshSource, scope: Readonly<NativeYouTubeVerificationScope>) {
  const checked = sourceSchema.safeParse(input); if (!checked.success) denied(); const source = checked.data;
  if (!same(hash(source.identity), hash(scope.binding.identity)) || source.credentialRevision !== scope.credentialRevision || source.bindingRevision !== scope.bindingRevision
    || source.groupEpoch !== scope.groupEpoch || !same(hash(source.authorizationFence), hash(scope.authorizationFence))) denied();
  required(source.scopes, scope.feature); return freezeYouTube(source);
}
function tokenFingerprint(input: unknown) {
  const checked = tokensSchema.safeParse(input); if (!checked.success) denied(); const value = checked.data;
  return hash(["phantomforce.native-youtube-worker-result.v1", value.accessToken, value.refreshToken === undefined ? ["preserve"] : value.refreshToken === null ? ["clear"] : ["replace", value.refreshToken], value.expiresAt, value.scopes]);
}
export type NativeYouTubeVerificationResult = Readonly<{ tokens: Readonly<GoogleOAuthTokenBundle>; channelProof: VerifiedNativeYouTubeChannel; verificationProof: NativeYouTubeVerificationProof }>;
export type NativeYouTubeVerificationExpected = { scope: NativeYouTubeVerificationScope; source: NativeYouTubeRefreshSource; tokens: { accessToken: string; refreshToken?: string | null; expiresAt: string; scopes: readonly string[] };
  credentialRevision: number; channelProof: VerifiedNativeYouTubeChannel };
const proofs = new WeakMap<object, { claim: NativeYouTubeVerificationClaim; scopeHash: string; sourceHash: string; tokenHash: string; channelProof: VerifiedNativeYouTubeChannel;
  credentialRevision: number; issuedAt: number; expiresAt: number; monotonicDeadline: number }>();

/** Uses the same bounded native refresh/channel transport primitives as human
 * verification, with a separate worker proof domain and no session identity. */
export async function verifyNativeYouTubeVerificationWork(claim: NativeYouTubeVerificationClaim, rawSource: NativeYouTubeRefreshSource, rawClient: GoogleOAuthClientConfiguration,
  options: NativeYouTubeRefreshOptions = {}): Promise<NativeYouTubeVerificationResult> {
  let timer: ReturnType<typeof setTimeout> | undefined, listener: (() => void) | undefined, startedAt: number | undefined, totalBudget = 0, timedOut = false;
  const controller = new AbortController(), settings = { ...options }, now = settings.now || Date.now, fetcher = settings.fetcher || fetch, parentSignal = settings.signal;
  try {
    if (!rawSource || typeof rawSource.refreshToken !== "string" || !rawSource.refreshToken) throw new NativeYouTubeError("YOUTUBE_AUTHENTICATION_REQUIRED");
    const scope = inspectNativeYouTubeVerificationClaim(claim, now()), source = sourceSnapshot(rawSource, scope), client = freezeYouTube(parseGoogleOAuthClients([structuredClone(rawClient)])[0]!);
    if (client.projectId !== scope.projectId || client.clientId !== scope.binding.identity.clientId || !client.features.includes(scope.feature)) denied();
    if (parentSignal !== undefined && !(parentSignal instanceof AbortSignal)) denied();
    const started = performance.now(), requested = settings.totalTimeoutMs ?? 5000; startedAt = started;
    if (!Number.isInteger(requested) || requested < 1 || requested > 20_000) denied();
    const total = Math.min(requested, scope.expiresAt - now()); totalBudget = total;
    const check = () => { inspectNativeYouTubeVerificationClaim(claim, now()); if (controller.signal.aborted || performance.now() - started >= total) throw new NativeYouTubeError("YOUTUBE_TIMEOUT"); };
    check();
    const boundedFetcher: typeof fetch = async (url, init) => {
      check(); const response = await fetcher(url, { ...init, signal: init?.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal });
      if (controller.signal.aborted) { try { void response.body?.cancel().catch(() => undefined); } catch { /* Sanitized. */ } check(); } return response;
    };
    const work = (async () => {
      const tokens = freezeYouTube(await refreshGoogleOAuthToken(source.refreshToken, client, [...source.scopes], { fetcher: boundedFetcher, now, timeoutMs: Math.min(settings.refreshTimeoutMs ?? 4000, total) }));
      check(); required(tokens.scopes, scope.feature);
      const credentialRevision = source.credentialRevision + 1, grant = { identity: source.identity, credentialRevision, accessToken: tokens.accessToken, expiresAt: tokens.expiresAt, scopes: [...tokens.scopes] };
      const channelProof = await verifyNativeYouTubeChannel(grant, scope.binding.resourceId, { fetcher: boundedFetcher, now, signal: controller.signal,
        totalTimeoutMs: Math.max(1, Math.floor(total - (performance.now() - started))), requestTimeoutMs: Math.min(settings.requestTimeoutMs ?? 4000, total), maxRequests: settings.maxRequests ?? 20, maxPages: settings.maxPages ?? 3, maxChannels: settings.maxChannels ?? 50 });
      check(); assertNativeYouTubeChannel(createYouTubeContext(grant, { now }), channelProof);
      const issuedAt = time(now()), expiresAt = Math.min(scope.expiresAt, issuedAt + 300_000, Date.parse(tokens.expiresAt), Date.parse(channelProof.expiresAt)); if (expiresAt <= issuedAt) denied();
      const verificationProof = Object.freeze(Object.create(null)) as NativeYouTubeVerificationProof;
      proofs.set(verificationProof, { claim, scopeHash: hash(scope), sourceHash: hash(["phantomforce.native-youtube-worker-source.v1", source]), tokenHash: tokenFingerprint(tokens),
        channelProof, credentialRevision, issuedAt, expiresAt, monotonicDeadline: performance.now() + expiresAt - issuedAt });
      return Object.freeze({ tokens, channelProof, verificationProof });
    })();
    return await Promise.race([work, new Promise<never>((_, reject) => {
      listener = () => { controller.abort(); reject(new NativeYouTubeError("YOUTUBE_CANCELLED")); }; parentSignal?.addEventListener("abort", listener, { once: true });
      timer = setTimeout(() => { timedOut = true; controller.abort(); reject(new NativeYouTubeError("YOUTUBE_TIMEOUT")); }, total); if (parentSignal?.aborted) listener();
    })]);
  } catch (error) {
    if (error instanceof NativeYouTubeError || error instanceof NativeYouTubeVerificationError) throw error;
    if (timedOut || startedAt !== undefined && performance.now() - startedAt >= totalBudget) throw new NativeYouTubeError("YOUTUBE_TIMEOUT");
    if (error instanceof GoogleOAuthClientError && error.code === "GOOGLE_REAUTHORIZATION_REQUIRED") throw new NativeYouTubeError("YOUTUBE_AUTHENTICATION_REQUIRED");
    if (error instanceof GoogleOAuthClientError && error.code === "GOOGLE_SCOPE_REQUIRED") throw new NativeYouTubeError("YOUTUBE_SCOPE_REQUIRED");
    throw new NativeYouTubeError("YOUTUBE_UNAVAILABLE");
  } finally { if (timer) clearTimeout(timer); if (listener) parentSignal?.removeEventListener("abort", listener); controller.abort(); }
}
export function assertNativeYouTubeVerificationProof(proof: unknown, expected: NativeYouTubeVerificationExpected, at: number = Date.now()): void {
  try {
    const stored = proof && typeof proof === "object" ? proofs.get(proof) : undefined; if (!stored) denied();
    if (performance.now() >= stored.monotonicDeadline || at < stored.issuedAt || at >= stored.expiresAt) { proofs.delete(proof as object); denied(); }
    const scope = inspectNativeYouTubeVerificationClaim(stored.claim, at), selectedScope = parsedScope(expected.scope), source = sourceSnapshot(expected.source, scope);
    if (!same(stored.scopeHash, hash(selectedScope)) || !same(stored.sourceHash, hash(["phantomforce.native-youtube-worker-source.v1", source]))
      || !same(stored.tokenHash, tokenFingerprint(expected.tokens)) || expected.channelProof !== stored.channelProof || expected.credentialRevision !== stored.credentialRevision
      || expected.credentialRevision !== source.credentialRevision + 1) denied();
    required(expected.tokens.scopes, scope.feature);
    assertNativeYouTubeChannel(createYouTubeContext({ identity: source.identity, credentialRevision: stored.credentialRevision, accessToken: expected.tokens.accessToken,
      expiresAt: expected.tokens.expiresAt, scopes: [...expected.tokens.scopes] }, { now: () => at }), stored.channelProof);
  } catch { return denied(); }
}

export type NativeYouTubeVerificationCoordinator = {
  claimYouTubeVerification(input?: { leaseMs?: number }): Promise<{ claim: NativeYouTubeVerificationClaim | null; waiting: number | boolean; unavailable: number }>;
  loadYouTubeVerificationWork(claim: NativeYouTubeVerificationClaim): Promise<NativeYouTubeRefreshSource>;
  acceptYouTubeVerification(claim: NativeYouTubeVerificationClaim, result: NativeYouTubeVerificationResult): Promise<unknown>;
  failYouTubeVerification(claim: NativeYouTubeVerificationClaim, input: { reason: "permanent" | "transient" | "approver_changed" }): Promise<unknown>;
};
export type NativeYouTubeVerificationWorkerOptions = { coordinator: NativeYouTubeVerificationCoordinator;
  clientFor: (projectId: string, clientId: string, feature: NativeYouTubeVerificationScope["feature"]) => GoogleOAuthClientConfiguration;
  loadApprover?: typeof loadCurrentGmailMailboxApprover; providerOptions?: NativeYouTubeRefreshOptions; now?: () => number; limit?: 1; budgetMs?: number; allowVerification?: boolean };
/** One job, invoked by the existing serialized maintenance loop. Every callback
 * is bounded by the remaining budget; late work loses its live capability. */
export async function runNativeYouTubeVerificationBatch(input: NativeYouTubeVerificationWorkerOptions) {
  const { coordinator, clientFor } = input, loadApprover = input.loadApprover || loadCurrentGmailMailboxApprover, now = input.now || Date.now,
    providerOptions = { ...input.providerOptions }, budget = input.budgetMs ?? 5000, allowVerification = input.allowVerification ?? true;
  if (input.limit !== undefined && input.limit !== 1 || !Number.isInteger(budget) || budget < 1 || budget > 5000 || typeof allowVerification !== "boolean") denied();
  const deadline = performance.now() + budget, report = { visited: 0, verified: 0, paused: 0, unavailable: 0, waiting: 0 }, controller = new AbortController();
  let claim: NativeYouTubeVerificationClaim | null = null;
  const bounded = async <T>(work: () => Promise<T>): Promise<T> => { const left = Math.floor(deadline - performance.now()); if (left <= 0) throw new NativeYouTubeError("YOUTUBE_TIMEOUT");
    let timer: ReturnType<typeof setTimeout> | undefined; try { return await Promise.race([work(), new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new NativeYouTubeError("YOUTUBE_TIMEOUT")); }, left); })]); } finally { if (timer) clearTimeout(timer); } };
  const currentApprover = async (scope: Readonly<NativeYouTubeVerificationScope>) => {
    const approver = await bounded(() => loadApprover(scope.approverId, scope.binding.tenantId)); inspectNativeYouTubeVerificationClaim(claim, now());
    return Boolean(approver && approver.userId === scope.approverId && approver.tenantId === scope.binding.tenantId && ["owner", "admin"].includes(approver.role));
  };
  try {
    const selected = await bounded(async () => { const value = await coordinator.claimYouTubeVerification({ leaseMs: Math.min(60_000, budget + 1000) });
      if (controller.signal.aborted && value.claim) closeNativeYouTubeVerificationClaim(value.claim); return value; });
    if (!(typeof selected.waiting === "boolean" || integer.safeParse(selected.waiting).success) || !integer.safeParse(selected.unavailable).success) denied();
    report.waiting = Number(selected.waiting); report.unavailable += selected.unavailable; claim = selected.claim; if (!claim) return report;
    report.visited++; const scope = inspectNativeYouTubeVerificationClaim(claim, now());
    if (!allowVerification) { await bounded(() => coordinator.failYouTubeVerification(claim!, { reason: "transient" })); report.paused++; return report; }
    if (!await currentApprover(scope)) { await bounded(() => coordinator.failYouTubeVerification(claim!, { reason: "approver_changed" })); report.paused++; return report; }
    const source = await bounded(() => coordinator.loadYouTubeVerificationWork(claim!)); inspectNativeYouTubeVerificationClaim(claim, now());
    const client = structuredClone(clientFor(scope.projectId, scope.binding.identity.clientId, scope.feature));
    const result = await bounded(() => verifyNativeYouTubeVerificationWork(claim!, source, client, { ...providerOptions, now, signal: controller.signal,
      totalTimeoutMs: Math.max(1, Math.floor(deadline - performance.now())) }));
    if (!await currentApprover(scope)) { await bounded(() => coordinator.failYouTubeVerification(claim!, { reason: "approver_changed" })); report.paused++; return report; }
    const accepted = z.object({ accepted: z.literal(true), credentialRevision: positive, bindingRevision: positive, lastVerifiedAt: positive,
      verificationDeadlineAt: positive, profileUpdated: z.boolean() }).parse(await bounded(() => coordinator.acceptYouTubeVerification(claim!, result)));
    if (accepted.credentialRevision !== scope.credentialRevision + 1 || accepted.bindingRevision !== scope.bindingRevision
      || accepted.lastVerifiedAt !== Date.parse(result.channelProof.verifiedAt) || accepted.verificationDeadlineAt <= accepted.lastVerifiedAt
      || accepted.verificationDeadlineAt > accepted.lastVerifiedAt + 29 * 86400_000) denied();
    report.verified++;
  } catch (error) {
    report.unavailable++;
    if (claim) { const permanent = error instanceof NativeYouTubeError && ["YOUTUBE_AUTHENTICATION_REQUIRED", "YOUTUBE_SCOPE_REQUIRED", "YOUTUBE_PRINCIPAL_MISMATCH", "YOUTUBE_CHANNEL_MISMATCH", "YOUTUBE_ACCESS_DENIED", "YOUTUBE_NOT_FOUND"].includes(error.code);
      try { inspectNativeYouTubeVerificationClaim(claim, now()); await bounded(() => coordinator.failYouTubeVerification(claim!, { reason: permanent ? "permanent" : "transient" })); if (permanent) report.paused++; } catch { /* Durable lease/deadline never extends on failure. */ } }
  } finally { controller.abort(); closeNativeYouTubeVerificationClaim(claim); }
  return report;
}
