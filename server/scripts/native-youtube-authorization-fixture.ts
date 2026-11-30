/** Synthetic provider transport with ACTUAL encrypted one-use state, PKCE,
 * OIDC verification and opaque authorization receipt. No fake receipt issuer,
 * live network, production grant or environment reads. */
import { generateKeyPairSync, sign } from "node:crypto";
import { createGoogleOAuthStart, consumeGoogleOAuthState } from "../src/connectors/google-oauth-state.js";
import { exchangeGoogleOAuthCode, GOOGLE_OAUTH_TOKEN_ENDPOINT } from "../src/connectors/google-oauth-client.js";
import { GOOGLE_OIDC_JWKS_URL } from "../src/connectors/google-oidc.js";
import type { GoogleGrantBinding } from "../src/connectors/google-grant-vault.js";
import type { GoogleProjectAuthorizationFence, GoogleLifecycleHumanActor } from "../src/connectors/google-grant-lifecycle.js";

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 }), jwk = { ...pair.publicKey.export({ format: "jwk" }), kid: "youtube-authorization-fixture", use: "sig", alg: "RS256" };
export async function nativeYouTubeAuthorizationFixture(input: { binding: GoogleGrantBinding; actor: GoogleLifecycleHumanActor; authorizationFence: GoogleProjectAuthorizationFence;
  attemptVersion?: number; feature?: "gmail-inbox" | "youtube-inbox" | "youtube-analytics"; root: string; now: number; tokens: { accessToken: string; refreshToken?: string; expiresAt: string; scopes: string[] } }) {
  const { binding, actor, now } = input, authorizationId = binding.identity.authorizationContext?.authorizationId;
  if (!authorizationId) throw new Error("Fixture needs its server-random authorization attempt identity.");
  const client = { key: "fixture-youtube-client", projectId: binding.identity.projectId, clientId: binding.identity.clientId, clientSecret: "fixture-youtube-client-secret-only",
    redirectUri: "https://app.example.test/app/google-mailbox-callback.html", features: ["gmail-inbox" as const, "youtube-inbox" as const, "youtube-analytics" as const] };
  const authorizationAttemptVersion = input.attemptVersion ?? 27;
  const context = { tenantId: binding.tenantId, actorId: actor.actorId, sessionId: actor.sessionId, client: { projectId: client.projectId, clientId: client.clientId, redirectUri: client.redirectUri },
    feature: input.feature ?? "youtube-analytics", authorizationId, connectionRevision: authorizationAttemptVersion, authorizationFence: input.authorizationFence };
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
  return { ...exchanged, authorizationAttemptVersion };
}
export const nativeGoogleAuthorizationFixture = nativeYouTubeAuthorizationFixture;
