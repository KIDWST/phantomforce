import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { performance } from "node:perf_hooks";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NATIVE_META_LIMITS, type NativeMetaCallbackContext, type NativeMetaSignedRequestProof, type NativeMetaWebhookProof } from "../src/connectors/native-meta-contracts.js";
import { nativeMetaCallbackProofServices as proofs, NativeMetaCallbackProofError, NATIVE_META_CALLBACK_PROOF_TTL_MS, NATIVE_META_SIGNED_REQUEST_MAX_BYTES } from "../src/connectors/native-meta-callback-proof.js";

// Actual HMAC and live opaque proofs; no provider requests, files, credentials
// or production configuration are used. Provider delivery age is not a lease.
const NOW = Date.parse("2026-11-29T21:00:00Z"), SECRET = "fixture-meta-callback-secret-not-real", ctx: NativeMetaCallbackContext = { root: join(tmpdir(), "fixture-meta-proof-root"), appId: "123456789", appEpoch: 4, configRevision: 2, appSecret: SECRET };
let clock = NOW, checks = 0; const now = () => clock;
const equal = (actual: unknown, expected: unknown, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
function rejects(work: () => unknown) { assert.throws(work, error => error instanceof NativeMetaCallbackProofError && error.code === "META_PROOF_REQUIRED" && !error.message.includes(SECRET)); checks++; }
const body = Buffer.from('{ "object": "page", "entry": [{"id":"222","changes":[{"field":"feed","value":{"message":"Synthetic body"}}]}] }'),
  signature = (bytes: Uint8Array, secret = SECRET) => "sha256=" + createHmac("sha256", secret).update(bytes).digest("hex"),
  signed = (payload: unknown, secret = SECRET, padded = false) => { let encoded = Buffer.from(JSON.stringify(payload)).toString("base64url"); if (padded) encoded += "=".repeat((4 - encoded.length % 4) % 4);
    let mac = createHmac("sha256", secret).update(encoded).digest("base64url"); if (padded) mac += "=".repeat((4 - mac.length % 4) % 4); return mac + "." + encoded; },
  user = { algorithm: "HMAC-SHA256", user_id: "777777", issued_at: Math.floor(NOW / 1000), oauth_token: "PRIVATE_EXTRA_MUST_NOT_SURVIVE" };
const originalFetch = globalThis.fetch; globalThis.fetch = (async () => { throw new Error("Network forbidden"); }) as typeof fetch;
try {
  const input = { rawBody: Buffer.from(body), signature: signature(body) }, webhook = proofs.verifyWebhook(input, ctx, now);
  equal(JSON.stringify(webhook), "{}", "Opaque webhook proof has no serialized app, principal, body or secret");
  equal(proofs.assertWebhook(webhook, ctx, now).payload, JSON.parse(body.toString()), "Exact original bytes verify despite noncanonical JSON whitespace");
  const claimed = proofs.assertWebhook(webhook, ctx, now); (claimed.payload.entry as unknown[]).length = 0;
  equal((proofs.assertWebhook(webhook, ctx, now).payload.entry as unknown[]).length, 1, "Returned payload edits cannot alter sealed evidence");
  input.rawBody.fill(0); equal((proofs.assertWebhook(webhook, ctx, now).payload.entry as unknown[]).length, 1, "Caller buffer is captured before proof use");
  for (const malformed of ["", "sha1=" + "a".repeat(40), "sha256=" + "0".repeat(64), signature(body) + "," + signature(body), signature(body).slice(0, -1), " sha256=" + "a".repeat(64)]) rejects(() => proofs.verifyWebhook({ rawBody: body, signature: malformed }, ctx, now));
  rejects(() => proofs.verifyWebhook({ rawBody: Buffer.from(JSON.stringify(JSON.parse(body.toString()))), signature: signature(body) }, ctx, now));
  rejects(() => proofs.verifyWebhook({ rawBody: Buffer.alloc(NATIVE_META_LIMITS.rawWebhookBytes + 1), signature: signature(body) }, ctx, now));
  for (const malformed of [Buffer.from("not-json"), Buffer.from([0xff, 0xfe]), Buffer.from("[]"), Buffer.from('{"__proto__":{"leak":true}}'), Buffer.from('{"x":1e999}')]) rejects(() => proofs.verifyWebhook({ rawBody: malformed, signature: signature(malformed) }, ctx, now));
  let deep: unknown = {}; for (let index = 0; index < 43; index++) deep = { child: deep }; const deepBody = Buffer.from(JSON.stringify(deep)); rejects(() => proofs.verifyWebhook({ rawBody: deepBody, signature: signature(deepBody) }, ctx, now));
  const largeArray = Buffer.from(JSON.stringify({ entry: Array(10001).fill(null) })); rejects(() => proofs.verifyWebhook({ rawBody: largeArray, signature: signature(largeArray) }, ctx, now));
  for (const mutation of [{ root: join(tmpdir(), "other-proof-root") }, { appId: "8888" }, { appEpoch: 5 }, { configRevision: 3 }, { appSecret: "wrong-fixture-secret" }]) rejects(() => proofs.assertWebhook(webhook, { ...ctx, ...mutation }, now));
  for (const fake of [{}, structuredClone(webhook), JSON.parse(JSON.stringify(webhook))]) rejects(() => proofs.assertWebhook(fake as NativeMetaWebhookProof, ctx, now));
  const forged = proofs.verifyWebhook({ rawBody: body, signature: signature(body, "wrong-fixture-secret") }, { ...ctx, appSecret: "wrong-fixture-secret" }, now); rejects(() => proofs.assertWebhook(forged, ctx, now));
  const mutableContext = { ...ctx }, captured = proofs.verifyWebhook({ rawBody: body, signature: signature(body) }, mutableContext, () => { mutableContext.appId = "9999"; mutableContext.appSecret = "changed-context-secret"; return clock; });
  equal(proofs.assertWebhook(captured, ctx, now).receivedAt, NOW, "Context primitives are captured before the injected clock runs");

  for (const padded of [false, true]) { const proof = proofs.verifySignedRequest({ signedRequest: signed(user, SECRET, padded), kind: "data_deletion" }, ctx, now), value = proofs.assertSignedRequest("data_deletion", proof, ctx, now);
    equal([value.subject, value.issuedAt, value.receivedAt], [{ kind: "facebook_login_asid", id: user.user_id }, NOW, NOW], "Signed request retains the exact app-scoped namespace and converts seconds to milliseconds");
    ok(!JSON.stringify(proof).includes(user.user_id) && !JSON.stringify(value).includes(user.oauth_token) && !JSON.stringify(value).includes("algorithm"), "Proof and verified result omit raw signature/token/extra provider fields");
    rejects(() => proofs.assertSignedRequest("deauthorization", proof, ctx, now)); rejects(() => proofs.assertWebhook(proof as unknown as NativeMetaWebhookProof, ctx, now));
  }
  const old = proofs.verifySignedRequest({ signedRequest: signed({ ...user, issued_at: 1291836800 }), kind: "deauthorization" }, ctx, now);
  equal(proofs.assertSignedRequest("deauthorization", old, ctx, now).issuedAt, 1291836800_000, "A valid delayed provider request is not rejected by an invented delivery-age rule");
  const unstamped = proofs.verifySignedRequest({ signedRequest: signed({ algorithm: "HMAC-SHA256", user_id: "777777" }), kind: "data_deletion" }, ctx, now);
  equal(proofs.assertSignedRequest("data_deletion", unstamped, ctx, now).issuedAt, null, "Missing provider timestamp remains explicit for durable generation/privacy handling");
  for (const malformed of [{ ...user, algorithm: "none" }, { ...user, algorithm: "HS256" }, { ...user, user_id: 777777 }, { ...user, user_id: "0" }, { ...user, user_id: "../other" }, { ...user, issued_at: "123" }, { ...user, issued_at: null }, { ...user, issued_at: -1 }, { ...user, issued_at: 1.1 }]) rejects(() => proofs.verifySignedRequest({ signedRequest: signed(malformed), kind: "data_deletion" }, ctx, now));
  const validSigned = signed(user);
  for (const malformed of ["", validSigned + ".extra", validSigned.replace(".", ".."), "notbase64." + validSigned.split(".")[1], validSigned.split(".")[0] + "." + validSigned.split(".")[1] + "=", "A".repeat(NATIVE_META_SIGNED_REQUEST_MAX_BYTES + 1)]) rejects(() => proofs.verifySignedRequest({ signedRequest: malformed, kind: "data_deletion" }, ctx, now));
  const changedUser = signed({ ...user, user_id: "888888" }); rejects(() => proofs.verifySignedRequest({ signedRequest: validSigned.split(".")[0] + "." + changedUser.split(".")[1], kind: "data_deletion" }, ctx, now));
  const liveSigned = proofs.verifySignedRequest({ signedRequest: validSigned, kind: "data_deletion" }, ctx, now);
  for (const fake of [{}, structuredClone(liveSigned), JSON.parse(JSON.stringify(liveSigned))]) rejects(() => proofs.assertSignedRequest("data_deletion", fake as NativeMetaSignedRequestProof, ctx, now));
  rejects(() => proofs.assertSignedRequest("data_deletion", liveSigned, { ...ctx, configRevision: 3 }, now));
  const callerInput = { signedRequest: validSigned, kind: "deauthorization" as const }, callerContext = { ...ctx }, capturedSigned = proofs.verifySignedRequest(callerInput, callerContext, () => { callerInput.signedRequest = signed({ ...user, user_id: "999999" }); callerContext.appId = "9999"; return NOW; });
  equal(proofs.assertSignedRequest("deauthorization", capturedSigned, ctx, now).subject.id, user.user_id, "Signed request and context cannot be relabeled by mutable caller configuration");

  clock += 1000; proofs.assertWebhook(webhook, ctx, now); clock -= 1; rejects(() => proofs.assertWebhook(webhook, ctx, now)); clock = NOW + 2000; rejects(() => proofs.assertWebhook(webhook, ctx, now));
  const expiryProof = proofs.verifyWebhook({ rawBody: body, signature: signature(body) }, ctx, now); clock += NATIVE_META_CALLBACK_PROOF_TTL_MS; rejects(() => proofs.assertWebhook(expiryProof, ctx, now)); clock -= NATIVE_META_CALLBACK_PROOF_TTL_MS; rejects(() => proofs.assertWebhook(expiryProof, ctx, now));
  const monotonicProof = proofs.verifySignedRequest({ signedRequest: validSigned, kind: "data_deletion" }, ctx, now), originalNow = Object.getOwnPropertyDescriptor(performance, "now");
  try { const before = performance.now(); Object.defineProperty(performance, "now", { configurable: true, value: () => before + NATIVE_META_CALLBACK_PROOF_TTL_MS + 1 }); rejects(() => proofs.assertSignedRequest("data_deletion", monotonicProof, ctx, now)); }
  finally { if (originalNow) Object.defineProperty(performance, "now", originalNow); else delete (performance as unknown as { now?: () => number }).now; }
  for (const invalidClock of [NaN, Infinity, -1, Number.MAX_SAFE_INTEGER]) rejects(() => proofs.verifyWebhook({ rawBody: body, signature: signature(body) }, ctx, () => invalidClock));
  rejects(() => proofs.assertWebhook(expiryProof, ctx, () => { throw new Error(SECRET); }));
  console.log(JSON.stringify({ ok: true, suite: "native-meta-callback-proof", checks, actualHmac: true, opaqueExactAppEvidence: true, noProviderCalls: true }));
} finally { globalThis.fetch = originalFetch; }
