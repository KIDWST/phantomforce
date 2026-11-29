/** Narrow Google OIDC verifier for server-side authorization-code callbacks.
 * The caller must consume tenant/session/client-bound state exactly once and
 * pass its stored nonce. Verification alone does not consume or authorize state.
 * https://developers.google.com/identity/openid-connect/openid-connect#validatinganidtoken
 * https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation
 */
import { constants, createHash, createPublicKey, timingSafeEqual, verify, type JsonWebKey, type KeyObject } from "node:crypto";

export const GOOGLE_OIDC_ISSUER = "https://accounts.google.com" as const;
export const GOOGLE_OIDC_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
export type GoogleOidcExpected = {
  clientId: string; nonce: string; expectedSubject?: string;
  /** Additional audiences require an explicit server configuration; azp must
   * still identify clientId. Never copy this list from a browser request. */
  trustedAudienceIds?: readonly string[];
};
export type GoogleOidcOptions = {
  fetcher?: typeof fetch; now?: () => number; timeoutMs?: number; clockSkewSeconds?: number; maxTokenAgeSeconds?: number;
};
export type VerifiedGoogleIdentity = {
  issuer: typeof GOOGLE_OIDC_ISSUER; subject: string; clientId: string;
  email?: string; emailVerified: boolean; issuedAt: number; expiresAt: number;
};
export type GoogleOidcErrorCode = "invalid_configuration" | "invalid_token" | "invalid_issuer" | "invalid_audience"
  | "invalid_subject" | "invalid_nonce" | "invalid_token_time" | "expired_token" | "invalid_signature"
  | "unknown_key" | "jwks_unavailable" | "invalid_jwks";
const messages: Record<GoogleOidcErrorCode, string> = {
  invalid_configuration: "Google identity verification is not configured correctly.",
  invalid_token: "Google returned an invalid identity token. Start the connection again.",
  invalid_issuer: "The identity token was not issued by the expected Google service.",
  invalid_audience: "The Google identity token does not belong to this configured application.",
  invalid_subject: "The Google identity does not match the account being connected.",
  invalid_nonce: "The Google identity token does not match this connection request.",
  invalid_token_time: "The Google identity token is outside the accepted time window. Start the connection again.",
  expired_token: "The Google identity token expired. Start the connection again.",
  invalid_signature: "The Google identity token signature could not be verified.",
  unknown_key: "Google's published signing keys did not match this identity token. Start the connection again.",
  jwks_unavailable: "Google's identity verification service could not be reached. Retry the connection.",
  invalid_jwks: "Google's identity verification keys could not be validated. Retry the connection.",
};
export class GoogleOidcVerificationError extends Error {
  readonly statusCode: number;
  constructor(readonly code: GoogleOidcErrorCode) {
    super(messages[code]); this.name = "GoogleOidcVerificationError";
    this.statusCode = ["invalid_configuration", "jwks_unavailable", "invalid_jwks"].includes(code) ? 503 : 400;
  }
}
function fail(code: GoogleOidcErrorCode): never { throw new GoogleOidcVerificationError(code); }
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function ascii(value: unknown, max: number): value is string { return typeof value === "string" && value.length > 0 && value.length <= max && /^[\x21-\x7e]+$/u.test(value); }
function nonce(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9_-]{16,512}$/u.test(value); }
function equalNonce(actual: string, expected: string) {
  // Fixed-size digest comparison avoids a length-dependent timingSafeEqual
  // exception. The length check also enforces exact original-string equality.
  const sameDigest = timingSafeEqual(createHash("sha256").update(actual).digest(), createHash("sha256").update(expected).digest());
  return sameDigest && actual.length === expected.length;
}
function decode(value: string, maximum: number, code: GoogleOidcErrorCode): Buffer {
  if (!value || value.length > maximum * 2 || !/^[A-Za-z0-9_-]+$/u.test(value)) fail(code);
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length > maximum || bytes.toString("base64url") !== value) fail(code);
  return bytes;
}
function jsonObject(value: Buffer, code: GoogleOidcErrorCode): Record<string, unknown> {
  try { const parsed = object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(value))); if (parsed) return parsed; }
  catch { /* Never propagate parser excerpts or input data. */ }
  return fail(code);
}
function integer(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value > 0; }
function option(value: number | undefined, fallback: number, min: number, max: number) {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < min || value > max) fail("invalid_configuration");
  return value;
}
function publicKeys(payload: unknown): Map<string, KeyObject> {
  const data = object(payload);
  if (!data || !Array.isArray(data.keys) || data.keys.length < 1 || data.keys.length > 10) fail("invalid_jwks");
  const keys = new Map<string, KeyObject>();
  const allowedFields = new Set(["kty", "kid", "alg", "use", "n", "e", "key_ops"]);
  for (const raw of data.keys) {
    const jwk = object(raw);
    if (!jwk || Object.keys(jwk).some(field => !allowedFields.has(field)) || jwk.kty !== "RSA" || jwk.use !== "sig" || jwk.alg !== "RS256"
      || typeof jwk.kid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(jwk.kid) || keys.has(jwk.kid)
      || typeof jwk.n !== "string" || typeof jwk.e !== "string"
      || (jwk.key_ops !== undefined && (!Array.isArray(jwk.key_ops) || jwk.key_ops.length !== 1 || jwk.key_ops[0] !== "verify"))) fail("invalid_jwks");
    const modulus = decode(jwk.n, 512, "invalid_jwks"), exponent = decode(jwk.e, 4, "invalid_jwks");
    if (modulus.length < 256 || modulus[0] === 0 || !exponent.length || exponent[0] === 0) fail("invalid_jwks");
    const e = exponent.reduce((value, byte) => value * 256 + byte, 0);
    if (e < 3 || e % 2 === 0) fail("invalid_jwks");
    let key: KeyObject;
    try { key = createPublicKey({ key: jwk as JsonWebKey, format: "jwk" }); } catch { return fail("invalid_jwks"); }
    const bits = key.asymmetricKeyDetails?.modulusLength;
    if (key.asymmetricKeyType !== "rsa" || !bits || bits < 2048 || bits > 4096) fail("invalid_jwks");
    keys.set(jwk.kid, key);
  }
  return keys;
}
async function fetchKeys(fetcher: typeof fetch, timeoutMs: number): Promise<Map<string, KeyObject>> {
  const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
  const work = (async () => {
    const response = await fetcher(GOOGLE_OIDC_JWKS_URL, { method: "GET", redirect: "error", credentials: "omit", cache: "no-store",
      signal: controller.signal, headers: { Accept: "application/json" } });
    if (controller.signal.aborted) { void response.body?.cancel().catch(() => {}); fail("jwks_unavailable"); }
    if (!response.ok || response.redirected || (response.url && response.url !== GOOGLE_OIDC_JWKS_URL)) fail("jwks_unavailable");
    const size = response.headers.get("content-length");
    if (size !== null && (!/^\d+$/u.test(size) || Number(size) > 65536)) fail("invalid_jwks");
    const reader = response.body?.getReader(); if (!reader) fail("invalid_jwks");
    const cancel = () => { void reader.cancel().catch(() => {}); };
    controller.signal.addEventListener("abort", cancel, { once: true });
    let bytes = 0; const chunks: Uint8Array[] = [];
    try {
      while (true) {
        const chunk = await reader.read(); if (chunk.done) break;
        if (controller.signal.aborted) fail("jwks_unavailable");
        bytes += chunk.value.byteLength; if (bytes > 65536) fail("invalid_jwks");
        chunks.push(chunk.value);
      }
    } finally { controller.signal.removeEventListener("abort", cancel); cancel(); }
    return publicKeys(jsonObject(Buffer.concat(chunks), "invalid_jwks"));
  })();
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new GoogleOidcVerificationError("jwks_unavailable")); }, timeoutMs);
    })]);
  } catch (error) {
    if (error instanceof GoogleOidcVerificationError) throw error;
    throw new GoogleOidcVerificationError("jwks_unavailable");
  } finally { if (timer) clearTimeout(timer); controller.abort(); }
}

/** Verifies a Google-signed ID token; never uses token-supplied key URLs, email
 * addresses or channel IDs as proof of the Google principal. No token is saved,
 * logged or returned. The configured client and nonce come from consumed state. */
export async function verifyGoogleIdToken(token: unknown, expected: GoogleOidcExpected, options: GoogleOidcOptions = {}): Promise<VerifiedGoogleIdentity> {
  try {
    // A callback may overlap a configuration update. Only the identity and
    // runtime settings captured at entry may label this verification result.
    const { clientId, nonce: expectedNonce, expectedSubject, trustedAudienceIds } = expected ?? {};
    const { fetcher: configuredFetcher, now: configuredNow, timeoutMs, clockSkewSeconds, maxTokenAgeSeconds } = options ?? {};
    const fetcher = configuredFetcher ?? fetch, readNow = configuredNow ?? Date.now;
    const additional = Array.isArray(trustedAudienceIds) ? [...trustedAudienceIds] : trustedAudienceIds ?? [];
    if (!ascii(clientId, 512) || !nonce(expectedNonce)
      || (expectedSubject !== undefined && !ascii(expectedSubject, 255))) fail("invalid_configuration");
    if (!Array.isArray(additional) || additional.length > 7 || additional.some(value => !ascii(value, 512))) fail("invalid_configuration");
    const nowMs = readNow();
    if (!Number.isFinite(nowMs) || nowMs <= 0) fail("invalid_configuration");
    const skew = option(clockSkewSeconds, 60, 0, 120), age = option(maxTokenAgeSeconds, 3600, 1, 7200);
    const timeout = option(timeoutMs, 4000, 1, 5000), now = Math.floor(nowMs / 1000);
    if (typeof token !== "string" || token.length > 24576) fail("invalid_token");
    const parts = token.split("."); if (parts.length !== 3) fail("invalid_token");
    const header = jsonObject(decode(parts[0], 2048, "invalid_token"), "invalid_token");
    const claims = jsonObject(decode(parts[1], 16384, "invalid_token"), "invalid_token");
    const signature = decode(parts[2], 512, "invalid_token");
    if (header.alg !== "RS256" || typeof header.kid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(header.kid)
      || (header.typ !== undefined && header.typ !== "JWT") || Object.keys(header).some(key => !["alg", "kid", "typ"].includes(key))) fail("invalid_token");
    if (claims.iss !== GOOGLE_OIDC_ISSUER && claims.iss !== "accounts.google.com") fail("invalid_issuer");
    const audiences = typeof claims.aud === "string" ? [claims.aud] : Array.isArray(claims.aud) ? claims.aud : [];
    const trusted = new Set([clientId, ...additional]);
    if (!audiences.length || audiences.length > 8 || audiences.some(value => !ascii(value, 512) || !trusted.has(value))
      || new Set(audiences).size !== audiences.length || !audiences.includes(clientId)
      || (audiences.length > 1 && claims.azp !== clientId)
      || (claims.azp !== undefined && claims.azp !== clientId)) fail("invalid_audience");
    if (!ascii(claims.sub, 255) || (expectedSubject !== undefined && claims.sub !== expectedSubject)) fail("invalid_subject");
    if (!nonce(claims.nonce) || !equalNonce(claims.nonce, expectedNonce)) fail("invalid_nonce");
    if (!integer(claims.exp) || !integer(claims.iat) || claims.exp <= claims.iat || claims.exp - claims.iat > 7200
      || claims.iat > now + skew || claims.iat < now - age - skew
      || (claims.nbf !== undefined && (!integer(claims.nbf) || claims.nbf > now + skew || claims.nbf >= claims.exp))) fail("invalid_token_time");
    if (claims.exp <= now - skew) fail("expired_token");
    if ((claims.email !== undefined && (typeof claims.email !== "string" || claims.email.length > 320 || !/^[^\s\u0000-\u001f\u007f@]+@[^\s\u0000-\u001f\u007f@]+$/u.test(claims.email)))
      || (claims.email_verified !== undefined && typeof claims.email_verified !== "boolean")) fail("invalid_token");
    const keys = await fetchKeys(fetcher, timeout), key = keys.get(header.kid);
    if (!key) fail("unknown_key");
    const bits = key.asymmetricKeyDetails!.modulusLength!;
    let valid = false;
    try { valid = signature.length === Math.ceil(bits / 8) && verify("RSA-SHA256", Buffer.from(parts[0] + "." + parts[1], "ascii"),
      { key, padding: constants.RSA_PKCS1_PADDING }, signature); } catch { fail("invalid_signature"); }
    if (!valid) fail("invalid_signature");
    // A slow key fetch must not make a token valid after its expiry boundary.
    const verifiedAtMs = readNow();
    if (!Number.isFinite(verifiedAtMs) || verifiedAtMs <= 0) fail("invalid_configuration");
    const verifiedAt = Math.floor(verifiedAtMs / 1000);
    if (claims.exp <= verifiedAt - skew) fail("expired_token");
    if (claims.iat > verifiedAt + skew || claims.iat < verifiedAt - age - skew
      || (typeof claims.nbf === "number" && claims.nbf > verifiedAt + skew)) fail("invalid_token_time");
    return { issuer: GOOGLE_OIDC_ISSUER, subject: claims.sub, clientId,
      ...(typeof claims.email === "string" ? { email: claims.email } : {}), emailVerified: Boolean(claims.email && claims.email_verified === true),
      issuedAt: claims.iat, expiresAt: claims.exp };
  } catch (error) {
    if (error instanceof GoogleOidcVerificationError) throw error;
    throw new GoogleOidcVerificationError("invalid_token");
  }
}
