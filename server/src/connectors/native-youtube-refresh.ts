/** Internal refresh evidence, never a public DTO or a current ACL permit. A
 * successful OAuth refresh is followed by userinfo + channels.list(mine=true)
 * for the SAME principal/channel. No global/legacy refresh token is consulted.
 * https://developers.google.com/identity/protocols/oauth2/web-server#offline
 * https://developers.google.com/youtube/v3/docs/channels/list */
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { GoogleGrantIdentitySchema, googleGrantRevokeGroupId, type GoogleGrantIdentity } from "./google-grant-vault.js";
import { GoogleOAuthClientError, parseGoogleOAuthClients, refreshGoogleOAuthToken,
  type GoogleOAuthClientConfiguration, type GoogleOAuthTokenBundle } from "./google-oauth-client.js";
import { assertNativeYouTubeChannel, verifyNativeYouTubeChannel,
  type NativeYouTubeChannelOptions, type VerifiedNativeYouTubeChannel } from "./native-youtube-channel.js";
import { createYouTubeContext, freezeYouTube, NativeYouTubeError, youtubeFail, youtubeInteger, youtubeTimestamp,
  YOUTUBE_ANALYTICS_READONLY_SCOPE, YOUTUBE_READONLY_SCOPE } from "./native-youtube-transport.js";

export type NativeYouTubeRefreshFeature = "youtube-inbox" | "youtube-analytics";
export type NativeYouTubeRefreshSource = {
  identity: GoogleGrantIdentity; credentialRevision: number; bindingRevision: number;
  accessToken: string; refreshToken: string; expiresAt: string; scopes: string[]; groupEpoch: number;
  authorizationFence: { projectId: string; projectAuthEpoch: number; registryRevision: number };
};
export type NativeYouTubeRefreshInput = {
  actorId: string; sessionId: string; tenantId: string; authorizationAttemptVersion: number;
  connectionRecordId: string;
  feature: NativeYouTubeRefreshFeature; client: GoogleOAuthClientConfiguration; source: NativeYouTubeRefreshSource;
};
export type NativeYouTubeRefreshOptions = NativeYouTubeChannelOptions & { refreshTimeoutMs?: number };
declare const refreshProofBrand: unique symbol;
/** Only the live in-process reference conveys evidence. Serialized/cloned
 * objects and caller-created token/channel results cannot mint this proof. */
export type NativeYouTubeRefreshProof = Readonly<{ [refreshProofBrand]: true }>;
export type NativeYouTubeRefreshExpected = Omit<NativeYouTubeRefreshInput, "client"> & {
  tokens: { accessToken: string; refreshToken?: string | null; expiresAt: string; scopes: readonly string[] };
  credentialRevision: number; channelProof: VerifiedNativeYouTubeChannel;
};
export const NATIVE_YOUTUBE_REFRESH_PROOF_TTL_MS = 300_000;
const token = z.string().regex(/^[\x21-\x7e]{1,32768}$/u);
const scope = z.string().regex(/^(?:openid|email|profile|https:\/\/www\.googleapis\.com\/auth\/[A-Za-z0-9._/-]{1,250})$/u);
const scopes = z.array(scope).max(100).refine(values => new Set(values).size === values.length);
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/u);
const sourceSchema = z.object({ identity: GoogleGrantIdentitySchema, credentialRevision: integer.positive().max(Number.MAX_SAFE_INTEGER - 1),
  bindingRevision: integer.positive(), accessToken: token, refreshToken: token, expiresAt: z.string().datetime(), scopes, groupEpoch: integer,
  authorizationFence: z.object({ projectId: label, projectAuthEpoch: integer, registryRevision: integer }).strict() });
const contextSchema = z.object({ actorId: label, sessionId: z.string().regex(/^[\x21-\x7e]{16,1024}$/u),
  tenantId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u), authorizationAttemptVersion: integer.positive(),
  connectionRecordId: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
  feature: z.enum(["youtube-inbox", "youtube-analytics"]), source: sourceSchema });
const tokenSchema = z.object({ accessToken: token, refreshToken: token.nullable().optional(), expiresAt: z.string().datetime(), scopes }).strict();
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const equal = (left: string, right: string) => timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
type Snapshot = z.infer<typeof contextSchema>;
type ProofRecord = { contextFingerprint: string; tokenFingerprint: string; issuedAt: number; expiresAt: number;
  credentialRevision: number; channelProof: VerifiedNativeYouTubeChannel; monotonicDeadline: number };
const proofs = new WeakMap<object, Readonly<ProofRecord>>();
function requiredScopes(values: readonly string[], feature: NativeYouTubeRefreshFeature) {
  if (!values.includes("openid") || !values.includes(YOUTUBE_READONLY_SCOPE)
    || feature === "youtube-analytics" && !values.includes(YOUTUBE_ANALYTICS_READONLY_SCOPE)) youtubeFail("YOUTUBE_SCOPE_REQUIRED");
}
function snapshot(input: unknown): Snapshot {
  const parsed = contextSchema.safeParse(input);
  if (!parsed.success) youtubeFail("YOUTUBE_INPUT");
  const value = parsed.data;
  if (value.actorId === value.sessionId || value.source.identity.authorizationContext?.kind !== "youtube_channel"
    || value.source.authorizationFence.projectId !== value.source.identity.projectId
    || !Number.isFinite(Date.parse(value.source.expiresAt))) youtubeFail("YOUTUBE_INPUT");
  requiredScopes(value.source.scopes, value.feature);
  return freezeYouTube(value);
}
function contextFingerprint(value: Snapshot) {
  return hash(JSON.stringify(["phantomforce.native-youtube-refresh-source", 1, value.actorId, hash(value.sessionId), value.tenantId,
    value.authorizationAttemptVersion, value.connectionRecordId, value.feature, googleGrantRevokeGroupId(value.source.identity), value.source]));
}
function tokenSnapshot(value: unknown) {
  const parsed = tokenSchema.safeParse(value); if (!parsed.success || !Number.isFinite(Date.parse(parsed.data.expiresAt))) youtubeFail("YOUTUBE_PROOF_REQUIRED");
  return parsed.data;
}
function tokenFingerprint(value: ReturnType<typeof tokenSnapshot>) {
  // Omission/undefined means preserve. Null means clear and must never match it.
  const refreshIntent = value.refreshToken === undefined ? ["preserve"] : value.refreshToken === null ? ["clear"] : ["replace", value.refreshToken];
  return hash(JSON.stringify(["phantomforce.native-youtube-refresh-result", 1, value.accessToken, refreshIntent, value.expiresAt, value.scopes]));
}
function resultGrant(source: NativeYouTubeRefreshSource, tokens: ReturnType<typeof tokenSnapshot>, credentialRevision: number) {
  return { identity: source.identity, credentialRevision, accessToken: tokens.accessToken, expiresAt: tokens.expiresAt, scopes: [...tokens.scopes] };
}
/** Refreshes ONLY this stored grant. Caller must freshly authorize the actor,
 * load the source under its lifecycle permit, and later assert this evidence
 * against a fresh exact source before the coordinator's credential CAS. */
export async function verifyNativeYouTubeRefresh(input: NativeYouTubeRefreshInput, options: NativeYouTubeRefreshOptions = {}): Promise<Readonly<{
  tokens: Readonly<GoogleOAuthTokenBundle>; channelProof: VerifiedNativeYouTubeChannel; refreshProof: NativeYouTubeRefreshProof;
}>> {
  let timer: ReturnType<typeof setTimeout> | undefined, callerSignal: AbortSignal | undefined, onAbort: (() => void) | undefined;
  const controller = new AbortController(); let timedOut = false;
  try {
    if (!input || !input.source || typeof input.source.refreshToken !== "string" || !input.source.refreshToken) youtubeFail("YOUTUBE_AUTHENTICATION_REQUIRED");
    const captured = snapshot(input), client = parseGoogleOAuthClients([input.client])[0]!;
    if (client.projectId !== captured.source.identity.projectId || client.clientId !== captured.source.identity.clientId
      || !client.features.includes(captured.feature)) youtubeFail("YOUTUBE_INPUT");
    // Copy every caller-owned option before the first await.
    const settings = { ...options }, now = settings.now ?? Date.now, fetcher = settings.fetcher ?? fetch;
    callerSignal = settings.signal;
    if (typeof now !== "function" || typeof fetcher !== "function" || callerSignal !== undefined && !(callerSignal instanceof AbortSignal)) youtubeFail("YOUTUBE_INPUT");
    const startedAt = youtubeTimestamp(now), started = performance.now(), total = youtubeInteger(settings.totalTimeoutMs, 20_000, 15_000),
      refreshTimeout = youtubeInteger(settings.refreshTimeoutMs, 10_000, 4_000), requestTimeout = youtubeInteger(settings.requestTimeoutMs, 5_000, 4_000),
      maxRequests = youtubeInteger(settings.maxRequests, 30, 20), maxPages = youtubeInteger(settings.maxPages, 3, 3), maxChannels = youtubeInteger(settings.maxChannels, 50, 50);
    const check = () => {
      if (callerSignal?.aborted) youtubeFail("YOUTUBE_CANCELLED");
      if (timedOut || performance.now() - started >= total) youtubeFail("YOUTUBE_TIMEOUT");
      if (youtubeTimestamp(now) < startedAt) youtubeFail("YOUTUBE_INPUT");
    };
    check();
    // Generic Google refresh has its own bounded body/timeout. Add this flow's
    // cancellation to its fetch without changing Gmail's generic lifecycle.
    const boundedFetcher: typeof fetch = async (url, init) => {
      check();
      const response = await fetcher(url, { ...init, signal: init?.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal });
      if (controller.signal.aborted) { try { void response.body?.cancel().catch(() => undefined); } catch { /* No transport detail escapes. */ } check(); youtubeFail("YOUTUBE_CANCELLED"); }
      return response;
    };
    const work = (async () => {
      const refreshed = await refreshGoogleOAuthToken(captured.source.refreshToken, client, [...captured.source.scopes],
        { fetcher: boundedFetcher, now, timeoutMs: refreshTimeout });
      check(); requiredScopes(refreshed.scopes, captured.feature);
      const tokens = freezeYouTube(refreshed), credentialRevision = captured.source.credentialRevision + 1;
      const grant = resultGrant(captured.source, tokenSnapshot(tokens), credentialRevision);
      const channelProof = await verifyNativeYouTubeChannel(grant, captured.source.identity.authorizationContext!.kind === "youtube_channel"
        ? captured.source.identity.authorizationContext!.channelId : "", { fetcher: boundedFetcher, now, signal: controller.signal,
        requestTimeoutMs: requestTimeout, totalTimeoutMs: Math.max(1, Math.floor(total - (performance.now() - started))), maxRequests, maxPages, maxChannels });
      check();
      // Recheck the actual private channel proof against the refreshed bundle.
      assertNativeYouTubeChannel(createYouTubeContext(grant, { now }), channelProof);
      const issuedAt = youtubeTimestamp(now), expiresAt = Math.min(issuedAt + NATIVE_YOUTUBE_REFRESH_PROOF_TTL_MS,
        Date.parse(tokens.expiresAt), Date.parse(channelProof.expiresAt));
      if (expiresAt <= issuedAt) youtubeFail("YOUTUBE_PROOF_REQUIRED");
      const refreshProof = Object.freeze(Object.create(null)) as NativeYouTubeRefreshProof;
      proofs.set(refreshProof, Object.freeze({ contextFingerprint: contextFingerprint(captured), tokenFingerprint: tokenFingerprint(tokenSnapshot(tokens)),
        issuedAt, expiresAt, credentialRevision, channelProof, monotonicDeadline: performance.now() + expiresAt - issuedAt }));
      return Object.freeze({ tokens, channelProof, refreshProof });
    })();
    return await Promise.race([work, new Promise<never>((_, reject) => {
      onAbort = () => { controller.abort(); reject(new NativeYouTubeError("YOUTUBE_CANCELLED")); };
      callerSignal?.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(() => { timedOut = true; controller.abort(); reject(new NativeYouTubeError("YOUTUBE_TIMEOUT")); }, total);
      if (callerSignal?.aborted) onAbort();
    })]);
  } catch (error) {
    if (error instanceof NativeYouTubeError) throw error;
    if (error instanceof GoogleOAuthClientError && error.code === "GOOGLE_REAUTHORIZATION_REQUIRED") youtubeFail("YOUTUBE_AUTHENTICATION_REQUIRED");
    if (error instanceof GoogleOAuthClientError && error.code === "GOOGLE_SCOPE_REQUIRED") youtubeFail("YOUTUBE_SCOPE_REQUIRED");
    return youtubeFail(timedOut ? "YOUTUBE_TIMEOUT" : callerSignal?.aborted ? "YOUTUBE_CANCELLED" : "YOUTUBE_UNAVAILABLE");
  } finally { if (timer) clearTimeout(timer); if (onAbort) callerSignal?.removeEventListener("abort", onAbort); controller.abort(); }
}
/** Expected.source MUST be freshly read from the current vault and fence in
 * the coordinator CAS, never replayed from the original input. Assertion is
 * intentionally repeatable for the same short-lived idempotent install only.
 * It does not save tokens, install a resource or replace fresh manager checks. */
export function assertNativeYouTubeRefreshProof(proof: unknown, expected: NativeYouTubeRefreshExpected, now: number = Date.now()): void {
  try {
    const saved = proof && typeof proof === "object" ? proofs.get(proof) : undefined;
    if (!saved || performance.now() >= saved.monotonicDeadline || !Number.isSafeInteger(now) || now < saved.issuedAt || now >= saved.expiresAt) youtubeFail("YOUTUBE_PROOF_REQUIRED");
    const captured = snapshot(expected), tokens = tokenSnapshot(expected.tokens);
    if (expected.channelProof !== saved.channelProof || expected.credentialRevision !== saved.credentialRevision
      || expected.credentialRevision !== captured.source.credentialRevision + 1
      || !equal(saved.contextFingerprint, contextFingerprint(captured)) || !equal(saved.tokenFingerprint, tokenFingerprint(tokens))) youtubeFail("YOUTUBE_PROOF_REQUIRED");
    requiredScopes(tokens.scopes, captured.feature);
    assertNativeYouTubeChannel(createYouTubeContext(resultGrant(captured.source, tokens, saved.credentialRevision), { now: () => now }), saved.channelProof);
  } catch { return youtubeFail("YOUTUBE_PROOF_REQUIRED"); }
}
