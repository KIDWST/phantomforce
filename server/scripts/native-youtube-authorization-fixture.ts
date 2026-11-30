/** Synthetic provider transport with ACTUAL encrypted one-use state, PKCE,
 * OIDC verification and opaque authorization receipt. No fake receipt issuer,
 * live network, production grant or environment reads. */
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createGoogleOAuthStart, consumeGoogleOAuthState } from "../src/connectors/google-oauth-state.js";
import { exchangeGoogleOAuthCode, GOOGLE_OAUTH_TOKEN_ENDPOINT } from "../src/connectors/google-oauth-client.js";
import { GOOGLE_OIDC_JWKS_URL } from "../src/connectors/google-oidc.js";
import type { GoogleGrantBinding } from "../src/connectors/google-grant-vault.js";
import type { GoogleProjectAuthorizationFence, GoogleLifecycleHumanActor } from "../src/connectors/google-grant-lifecycle.js";
import { verifyNativeYouTubeRefresh } from "../src/connectors/native-youtube-refresh.js";
import { YOUTUBE_ENDPOINTS } from "../src/connectors/native-youtube-transport.js";
import type { createGoogleGrantLifecycle } from "../src/connectors/google-grant-lifecycle.js";

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 }), jwk = { ...pair.publicKey.export({ format: "jwk" }), kid: "youtube-authorization-fixture", use: "sig", alg: "RS256" };
export async function nativeYouTubeAuthorizationFixture(input: { binding: GoogleGrantBinding; actor: GoogleLifecycleHumanActor; authorizationFence: GoogleProjectAuthorizationFence;
  attemptVersion?: number; recordId?: string; feature?: "gmail-inbox" | "youtube-inbox" | "youtube-analytics"; root: string; now: number; tokens: { accessToken: string; refreshToken?: string; expiresAt: string; scopes: string[] } }) {
  const { binding, actor, now } = input, authorizationId = binding.identity.authorizationContext?.authorizationId;
  if (!authorizationId) throw new Error("Fixture needs its server-random authorization attempt identity.");
  const client = { key: "fixture-youtube-client", projectId: binding.identity.projectId, clientId: binding.identity.clientId, clientSecret: "fixture-youtube-client-secret-only",
    redirectUri: "https://app.example.test/app/google-mailbox-callback.html", features: ["gmail-inbox" as const, "youtube-inbox" as const, "youtube-analytics" as const] };
  const authorizationAttemptVersion = input.attemptVersion ?? 27;
  const recordId = binding.resourceType === "youtube_channel" ? input.recordId ?? createHash("sha256").update(JSON.stringify(["fixture-youtube-record", binding.tenantId, authorizationId])).digest("base64url") : undefined;
  const context = { tenantId: binding.tenantId, actorId: actor.actorId, sessionId: actor.sessionId, client: { projectId: client.projectId, clientId: client.clientId, redirectUri: client.redirectUri },
    feature: input.feature ?? "youtube-analytics", authorizationId, ...(recordId ? { connectionRecordId: recordId } : {}), connectionRevision: authorizationAttemptVersion, authorizationFence: input.authorizationFence };
  const options = { root: input.root, secret: "fixture-youtube-state-encryption-secret-not-production", keyId: "fixture-state-key", now: () => now };
  const start = await createGoogleOAuthStart(context, options), state = new URL(start.authorizationUrl).searchParams.get("state")!;
  const pending = await consumeGoogleOAuthState(state, context, options);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: jwk.kid })).toString("base64url"), claims = Buffer.from(JSON.stringify({ iss: "https://accounts.google.com",
    sub: binding.identity.principal.subject, aud: client.clientId, nonce: pending.nonce, iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 3600 })).toString("base64url");
  const signingInput = header + "." + claims, idToken = signingInput + "." + sign("RSA-SHA256", Buffer.from(signingInput), pair.privateKey).toString("base64url");
  const fetcher = (async value => {
    const url = String(value);
    if (url === GOOGLE_OIDC_JWKS_URL) return new Response(JSON.stringify({ keys: [jwk] }));
    if (url !== GOOGLE_OAUTH_TOKEN_ENDPOINT) throw new Error("Unexpected synthetic OAuth endpoint.");
    return new Response(JSON.stringify({ access_token: input.tokens.accessToken, ...(input.tokens.refreshToken ? { refresh_token: input.tokens.refreshToken } : {}),
      token_type: "Bearer", expires_in: 3600, scope: input.tokens.scopes.join(" "), id_token: idToken }));
  }) as typeof fetch;
  const exchanged = await exchangeGoogleOAuthCode("fixture-youtube-authorization-code", pending, client, { fetcher, now: () => now });
  if (!exchanged.authorizationReceipt) throw new Error("Actual consumed fixture state did not produce authorization evidence.");
  return { ...exchanged, authorizationAttemptVersion, recordId };
}
export const nativeGoogleAuthorizationFixture = nativeYouTubeAuthorizationFixture;
/** Executes the REAL bounded refresh +userinfo+mine verifier against synthetic
 * fixed endpoints, then commits its live proof through the actual coordinator.
 * Returning the same access token is permitted by OAuth; the request and proof
 * are still mandatory and all3 transports are independently asserted here. */
export async function nativeYouTubeRefreshFixture(lifecycle: ReturnType<typeof createGoogleGrantLifecycle>, actor: GoogleLifecycleHumanActor, binding: GoogleGrantBinding,
  context: { recordId: string; authorizationAttemptVersion: number }, now: number) {
  const source = await lifecycle.loadYouTubeVerificationGrant(actor, binding, context); if (typeof source.refreshToken !== "string" || !source.refreshToken) throw new Error("Fixture needs its own exact grant refresh token.");
  const calls: string[] = [], client = { key: "fixture-youtube-client", projectId: binding.identity.projectId, clientId: binding.identity.clientId, clientSecret: "fixture-youtube-client-secret-only",
    redirectUri: "https://app.example.test/app/google-mailbox-callback.html", features: ["youtube-inbox" as const, "youtube-analytics" as const] };
  const refreshed = await verifyNativeYouTubeRefresh({ actorId: actor.actorId, sessionId: actor.sessionId, tenantId: binding.tenantId, authorizationAttemptVersion: context.authorizationAttemptVersion,
    connectionRecordId: context.recordId, feature: source.feature!, client, source: { ...source, refreshToken: source.refreshToken } }, { now: () => now, fetcher: (async (value, init) => {
      const url = String(value); calls.push(url); let body: unknown;
      if (url === GOOGLE_OAUTH_TOKEN_ENDPOINT) {
        const form = new URLSearchParams(String(init?.body)); if (form.get("grant_type") !== "refresh_token" || form.get("refresh_token") !== source.refreshToken) throw new Error("Wrong exact fixture refresh source.");
        body = { access_token: source.accessToken, token_type: "Bearer", expires_in: 3600, scope: source.scopes.join(" ") };
      } else if (url === YOUTUBE_ENDPOINTS.userinfo) body = { sub: binding.identity.principal.subject };
      else if (url.startsWith(YOUTUBE_ENDPOINTS.channels + "?")) body = { items: [{ id: binding.resourceId, snippet: { title: "Fixture channel", description: "Fixture description" } }] };
      else throw new Error("Unexpected actual refresh fixture endpoint.");
      const response = new Response(JSON.stringify(body)); Object.defineProperty(response, "url", { value: url }); return response;
    }) as typeof fetch });
  if (calls.length !== 3) throw new Error("Fixture must execute refresh, userinfo and mine requests.");
  const accepted = await lifecycle.acceptYouTubeRefresh(actor, binding, { ...context, authorizationFence: source.authorizationFence, credentialRevision: source.credentialRevision, bindingRevision: source.bindingRevision, groupEpoch: source.groupEpoch,
    tokens: refreshed.tokens, channelProof: refreshed.channelProof, refreshProof: refreshed.refreshProof });
  return { ...refreshed, ...accepted };
}
