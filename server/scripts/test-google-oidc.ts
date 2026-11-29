import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, sign, type JsonWebKey, type KeyObject } from "node:crypto";
import { GOOGLE_OIDC_ISSUER, GOOGLE_OIDC_JWKS_URL, GoogleOidcVerificationError, verifyGoogleIdToken,
  type GoogleOidcErrorCode, type GoogleOidcExpected, type GoogleOidcOptions } from "../src/connectors/google-oidc.js";

const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => { throw new Error("Unmocked network forbidden in Google OIDC fixture tests."); }) as typeof fetch;
const clock = Date.parse("2026-11-29T18:00:00.000Z"), seconds = clock / 1000;
const clientId = "123456789-fixture.apps.googleusercontent.com", otherClient = "123456789-other.apps.googleusercontent.com";
const expected: GoogleOidcExpected = { clientId, nonce: "fixture-nonce-32bytes-random-identity", expectedSubject: "fixture-google-subject-123" };
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }), otherRsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...rsa.publicKey.export({ format: "jwk" }), kid: "fixture-google-key", kty: "RSA", alg: "RS256", use: "sig" };
const secondJwk = { ...otherRsa.publicKey.export({ format: "jwk" }), kid: "fixture-rotation-key", kty: "RSA", alg: "RS256", use: "sig" };
const baseline = { iss: GOOGLE_OIDC_ISSUER, sub: expected.expectedSubject, aud: clientId, azp: clientId,
  nonce: expected.nonce, iat: seconds, exp: seconds + 3600, email: "fixture@example.test", email_verified: true };
const header = { alg: "RS256", kid: jwk.kid, typ: "JWT" };
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function token(claims: unknown = baseline, headers: unknown = header, key: KeyObject = rsa.privateKey) {
  const unsigned = encode(headers) + "." + encode(claims);
  return unsigned + "." + sign("RSA-SHA256", Buffer.from(unsigned), key).toString("base64url");
}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
let calls = 0, checks = 0;
const check = (condition: unknown, message: string) => { assert.ok(condition, message); checks += 1; };
function fixture(keys: unknown[] = [jwk, secondJwk]): typeof fetch {
  return (async (input, init) => {
    calls += 1; assert.equal(input, GOOGLE_OIDC_JWKS_URL); assert.equal(init?.method, "GET");
    assert.equal(init?.redirect, "error"); assert.equal(init?.credentials, "omit"); assert.equal(init?.cache, "no-store");
    assert.equal(new Headers(init?.headers).get("authorization"), null); assert.equal(init?.body, undefined); assert.ok(init?.signal);
    return json({ keys });
  }) as typeof fetch;
}
const options = (overrides: GoogleOidcOptions = {}): GoogleOidcOptions => ({ fetcher: fixture(), now: () => clock, ...overrides });
async function rejected(value: unknown, code: GoogleOidcErrorCode, wanted: GoogleOidcExpected = expected, opts: GoogleOidcOptions = {}) {
  const before = calls;
  await assert.rejects(verifyGoogleIdToken(value, wanted, options(opts)), error => {
    assert.ok(error instanceof GoogleOidcVerificationError); assert.equal(error.code, code);
    assert.equal(error.cause, undefined);
    const details = JSON.stringify({ ...error, message: error.message, stack: error.stack });
    if (typeof value === "string" && value.length > 100) assert.equal(details.includes(value), false);
    assert.equal(details.includes("synthetic-secret-provider-payload"), false);
    return true;
  });
  checks += 1;
  return calls - before;
}
try {
  const goodToken = token();
  const identity = await verifyGoogleIdToken(goodToken, expected, options());
  assert.deepEqual(identity, { issuer: GOOGLE_OIDC_ISSUER, subject: expected.expectedSubject, clientId,
    email: "fixture@example.test", emailVerified: true, issuedAt: seconds, expiresAt: seconds + 3600 });
  check(!JSON.stringify(identity).includes(goodToken) && !JSON.stringify(identity).includes(expected.nonce), "Only verified minimal identity fields are returned; no token or nonce.");
  const legacy = await verifyGoogleIdToken(token({ ...baseline, iss: "accounts.google.com" }), expected, options());
  check(legacy.issuer === GOOGLE_OIDC_ISSUER, "Google's documented legacy issuer is normalized to its canonical issuer.");
  const noAzp = { ...baseline } as Record<string, unknown>; delete noAzp.azp;
  check((await verifyGoogleIdToken(token(noAzp), expected, options())).subject === expected.expectedSubject, "Single-audience authorization does not require azp.");
  const oneAudience = await verifyGoogleIdToken(token({ ...baseline, aud: [clientId] }), expected, options());
  check(oneAudience.clientId === clientId, "A single-valued aud array is supported.");
  const multi = await verifyGoogleIdToken(token({ ...baseline, aud: [clientId, otherClient] }), { ...expected, trustedAudienceIds: [otherClient] }, options());
  check(multi.clientId === clientId, "Multiple audiences require explicit trusted configuration and azp bound to this client.");
  const mutableAudiences = [otherClient];
  const mutableExpected = { ...expected, trustedAudienceIds: mutableAudiences };
  const capturedIdentity = await verifyGoogleIdToken(token({ ...baseline, aud: [clientId, otherClient] }), mutableExpected, options({
    fetcher: (async () => {
      mutableExpected.clientId = otherClient; mutableExpected.expectedSubject = "different-fixture-subject";
      mutableExpected.nonce = "different-valid-fixture-nonce"; mutableAudiences[0] = "different-fixture-audience";
      return json({ keys: [jwk] });
    }) as typeof fetch,
  }));
  check(capturedIdentity.clientId === clientId && capturedIdentity.subject === expected.expectedSubject,
    "Caller identity mutation during JWKS lookup cannot relabel the originally verified client or principal.");
  const copiedAudiences = [otherClient];
  const mutableOptions = options({
    now: () => { copiedAudiences[0] = "different-fixture-audience"; return clock; },
    fetcher: (async () => {
      mutableOptions.now = () => NaN; mutableOptions.fetcher = globalThis.fetch;
      mutableOptions.timeoutMs = 0; mutableOptions.clockSkewSeconds = -1; mutableOptions.maxTokenAgeSeconds = 0;
      return json({ keys: [jwk] });
    }) as typeof fetch,
  });
  check((await verifyGoogleIdToken(token({ ...baseline, aud: [clientId, otherClient] }), { ...expected, trustedAudienceIds: copiedAudiences }, mutableOptions)).clientId === clientId,
    "Trusted audiences and runtime settings are copied before callbacks or asynchronous key retrieval.");
  await rejected(token({ ...baseline, aud: [clientId, otherClient] }), "invalid_audience");
  await rejected(token({ ...noAzp, aud: [clientId, otherClient] }), "invalid_audience", { ...expected, trustedAudienceIds: [otherClient] });
  await rejected(token({ ...baseline, aud: [clientId, clientId] }), "invalid_audience");
  for (const aud of [otherClient, [], [otherClient], 123, null]) await rejected(token({ ...baseline, aud }), "invalid_audience");
  for (const azp of [otherClient, null, [clientId]]) await rejected(token({ ...baseline, azp }), "invalid_audience");
  for (const iss of ["https://accounts.google.com/", "https://accounts.google.com.evil.test", "http://accounts.google.com", "https://evil.test", null]) {
    check(await rejected(token({ ...baseline, iss }), "invalid_issuer") === 0, "Invalid issuer is rejected without any provider fetch.");
  }
  for (const sub of ["", "a".repeat(256), "user name", "subject\n", "non-ascii-☃", null, 123, "another-principal"]) await rejected(token({ ...baseline, sub }), "invalid_subject");
  const changedEmail = await verifyGoogleIdToken(token({ ...baseline, email: "renamed@example.test" }), expected, options());
  check(changedEmail.subject === expected.expectedSubject, "Changing email never changes the verified principal key.");
  const subjectless = { ...baseline } as Record<string, unknown>; delete subjectless.sub;
  await rejected(token(subjectless), "invalid_subject");
  const unbound = { clientId, nonce: expected.nonce };
  check((await verifyGoogleIdToken(goodToken, unbound, options())).subject === expected.expectedSubject, "New connections can establish a verified subject when no previous principal is expected.");
  for (const nonce of [undefined, "wrong-valid-length-fixture-nonce", expected.nonce.toUpperCase(), "x", " ".repeat(32), "x".repeat(513), 12]) {
    await rejected(token({ ...baseline, nonce }), "invalid_nonce");
  }
  await rejected(token({ ...baseline, exp: seconds - 61, iat: seconds - 3600 }), "expired_token");
  await rejected(token({ ...baseline, exp: seconds, iat: seconds - 3600 }), "expired_token", expected, { clockSkewSeconds: 0 });
  check((await verifyGoogleIdToken(token({ ...baseline, exp: seconds - 59, iat: seconds - 3600 }), expected, options())).expiresAt === seconds - 59,
    "Only the configured bounded clock-skew tolerance permits a just-expired token.");
  for (const patch of [
    { iat: seconds + 61 }, { iat: seconds - 3661, exp: seconds + 100 }, { exp: seconds + 7201 },
    { exp: seconds }, { iat: "1" }, { iat: 0 }, { exp: "soon" }, { exp: 1.5 },
    { nbf: seconds + 61 }, { nbf: seconds + 3600 }, { nbf: "later" }, { nbf: -1 },
  ]) await rejected(token({ ...baseline, ...patch }), "invalid_token_time");
  check((await verifyGoogleIdToken(token({ ...baseline, nbf: seconds + 60 }), expected, options())).subject === expected.expectedSubject, "nbf uses the same explicit clock-skew boundary.");
  await rejected(token({ ...baseline, iat: seconds - 601, exp: seconds + 10 }), "invalid_token_time", expected, { maxTokenAgeSeconds: 600, clockSkewSeconds: 0 });
  for (const bad of [undefined, null, "", 123, {}, "x.y", "x.y.z.q", "x".repeat(24577), goodToken + "=", goodToken + "\n"]) await rejected(bad, "invalid_token");
  for (const value of [null, [], "string", 12]) {
    const malformed = encode(header) + "." + encode(value) + "." + "A".repeat(342);
    await rejected(malformed, "invalid_token");
  }
  for (const headers of [{ ...header, alg: "none" }, { ...header, alg: "HS256" }, { ...header, kid: "" }, { ...header, kid: "a".repeat(129) },
    { ...header, typ: "other" }, { ...header, jku: "https://evil.test/key" }, { ...header, jwk }, { ...header, crit: [] }, { ...header, b64: false }, { ...header, x5u: "https://evil.test/cert" }]) {
    check(await rejected(token(baseline, headers), "invalid_token") === 0, "Unsupported JOSE headers never trigger token-supplied key fetches.");
  }
  const unsigned = encode({ ...header, alg: "HS256" }) + "." + encode(baseline);
  await rejected(unsigned + "." + createHmac("sha256", JSON.stringify(jwk)).update(unsigned).digest("base64url"), "invalid_token");
  await rejected(token(baseline, header, otherRsa.privateKey), "invalid_signature");
  const tampered = goodToken.split("."); tampered[1] = encode({ ...baseline, email: "tampered@example.test" });
  await rejected(tampered.join("."), "invalid_signature");
  await rejected(token(baseline, { ...header, kid: "not-published" }), "unknown_key");
  const noEmail = { ...baseline } as Record<string, unknown>; delete noEmail.email; delete noEmail.email_verified;
  const withoutEmail = await verifyGoogleIdToken(token(noEmail), expected, options());
  check(withoutEmail.email === undefined && withoutEmail.emailVerified === false, "Email is optional display metadata, not the identity boundary.");
  for (const patch of [{ email_verified: "true" }, { email: "bad\naddress@example.test" }, { email: "x".repeat(321) }]) await rejected(token({ ...baseline, ...patch }), "invalid_token");

  for (const badKey of [
    { ...jwk, alg: "HS256" }, { ...jwk, use: "enc" }, { ...jwk, kty: "EC" }, { ...jwk, key_ops: ["sign"] },
    { ...jwk, key_ops: ["verify", "sign"] }, { ...jwk, d: "private-key-material" }, { ...jwk, x5u: "https://evil.test/key" },
    { ...jwk, n: "" }, { ...jwk, n: Buffer.alloc(513, 255).toString("base64url") }, { ...jwk, n: Buffer.alloc(255, 255).toString("base64url") },
    { ...jwk, e: "AA" }, { ...jwk, e: "Ag" }, { ...jwk, e: "AQAB=" }, { ...jwk, n: jwk.n + "=" },
  ]) await rejected(goodToken, "invalid_jwks", expected, { fetcher: fixture([badKey]) });
  await rejected(goodToken, "invalid_jwks", expected, { fetcher: fixture([jwk, jwk]) });
  await rejected(goodToken, "invalid_jwks", expected, { fetcher: fixture([]) });
  await rejected(goodToken, "invalid_jwks", expected, { fetcher: fixture(Array.from({ length: 11 }, (_, i) => ({ ...jwk, kid: `key-${i}` }))) });
  const weak = generateKeyPairSync("rsa", { modulusLength: 1024 });
  await rejected(goodToken, "invalid_jwks", expected, { fetcher: fixture([{ ...jwk, ...weak.publicKey.export({ format: "jwk" }) }]) });
  const withKeyOps = await verifyGoogleIdToken(goodToken, expected, options({ fetcher: fixture([{ ...jwk, key_ops: ["verify"] }]) }));
  check(withKeyOps.subject === expected.expectedSubject, "Explicit verification-only key usage is accepted.");
  for (const response of [json({ keys: [jwk] }, 500), new Response("redirect", { status: 302 })]) {
    await rejected(goodToken, "jwks_unavailable", expected, { fetcher: (async () => response) as typeof fetch });
  }
  await rejected(goodToken, "invalid_jwks", expected, { fetcher: (async () => new Response("synthetic-secret-provider-payload")) as typeof fetch });
  await rejected(goodToken, "invalid_jwks", expected, { fetcher: (async () => new Response("{}", { headers: { "Content-Length": "65537" } })) as typeof fetch });
  await rejected(goodToken, "invalid_jwks", expected, { fetcher: (async () => new Response("x".repeat(65537))) as typeof fetch });
  await rejected(goodToken, "jwks_unavailable", expected, { fetcher: (async () => { throw new Error(goodToken + " synthetic-secret-provider-payload"); }) as typeof fetch });
  const start = Date.now();
  await rejected(goodToken, "jwks_unavailable", expected, { timeoutMs: 15, fetcher: (() => new Promise(() => {})) as typeof fetch });
  check(Date.now() - start < 500, "Ignoring AbortSignal cannot hang an injected JWKS fetch.");
  let lateBodyCancelled = false;
  let deliverLateResponse!: (response: Response) => void;
  const lateResponse = new Promise<Response>(resolve => { deliverLateResponse = resolve; });
  await rejected(goodToken, "jwks_unavailable", expected, { timeoutMs: 15, fetcher: (() => lateResponse) as typeof fetch });
  deliverLateResponse(new Response(new ReadableStream<Uint8Array>({ cancel() { lateBodyCancelled = true; } })));
  await new Promise(resolve => setTimeout(resolve, 0));
  check(lateBodyCancelled, "A fetch resolving after timeout has its unclaimed body cancelled.");
  let streamCancelled = false;
  const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(Buffer.from('{"keys":')); }, cancel() { streamCancelled = true; } });
  await rejected(goodToken, "jwks_unavailable", expected, { timeoutMs: 15, fetcher: (async () => new Response(body)) as typeof fetch });
  check(streamCancelled, "Timeout aborts and cancels an unfinished JWKS body stream.");
  let advancingTime = clock;
  await rejected(token({ ...baseline, exp: seconds + 1 }), "expired_token", expected, { clockSkewSeconds: 0, now: () => advancingTime,
    fetcher: (async () => { advancingTime += 2000; return json({ keys: [jwk] }); }) as typeof fetch });
  for (const opts of [{ timeoutMs: 5001 }, { timeoutMs: 0 }, { clockSkewSeconds: 121 }, { clockSkewSeconds: -1 }, { maxTokenAgeSeconds: 7201 }, { now: () => NaN }]) {
    await rejected(goodToken, "invalid_configuration", expected, opts);
  }
  for (const wanted of [{ ...expected, clientId: "" }, { ...expected, nonce: "short" }, { ...expected, expectedSubject: "☃" }, { ...expected, trustedAudienceIds: Array(8).fill(otherClient) }]) {
    await rejected(goodToken, "invalid_configuration", wanted);
  }
  console.log(`Google OIDC verifier: ${checks} assertions passed; generated RSA keys, fixed Google URL fixtures, no live provider requests.`);
} finally { globalThis.fetch = originalFetch; }
