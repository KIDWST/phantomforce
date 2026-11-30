import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { nativeMetaCallbackProofServices as proofs } from "../src/connectors/native-meta-callback-proof.js";
import { registerNativeMetaCallbackRoutes } from "../src/connectors/native-meta-callback-routes.js";
import type { NativeFacebookPagesService, NativeMetaDeletionStatus, NativeMetaWebhookInput } from "../src/connectors/native-meta-contracts.js";

// Actual Fastify byte parsers and HMAC proofs. The typed core boundary is an
// isolated acceptance fixture; encryption/state-machine tests belong to core.
let logs = "";
const app = Fastify({ logger: { level: "info", stream: { write: (chunk: string) => { logs += chunk; } } } }), origin = "https://app.phantomforce.online", appId = "123456789", code = "a".repeat(43), SECRET = "fixture-callback-http-secret-not-real",
  context = { root: join(tmpdir(), "fixture-callback-http"), appId, appEpoch: 1, configRevision: 1, appSecret: SECRET }, at = Date.parse("2026-11-29T23:00:00Z"), now = () => at,
  prefix = "/api/native-meta/callbacks/" + appId, statusPath = "/api/native-meta/deletion-status/" + code, body = '{ "object": "page", "entry": [{"id":"2222","time":1234}] }';
let checks = 0, providerCalls = 0, configured = true, storageFailure = false, malformedReceipt = false, evilStatusUrl = false, extraStatus = false, commit = false,
  held: Promise<void> | null = null, entered = 0, seenBody = "", seenSubject = "", phase: NativeMetaDeletionStatus["state"] = "processing";
const equal = (actual: unknown, expected: unknown, label?: string) => { assert.deepEqual(actual, expected, label); checks++; }, ok = (value: unknown, label: string) => { assert.ok(value, label); checks++; },
  signature = (raw: string) => "sha256=" + createHmac("sha256", SECRET).update(raw).digest("hex"),
  signed = () => { const value = Buffer.from(JSON.stringify({ algorithm: "HMAC-SHA256", user_id: "7777", issued_at: at / 1000 })).toString("base64url"); return createHmac("sha256", SECRET).update(value).digest("base64url") + "." + value; },
  fail = (statusCode: number, errorCode: string) => { throw Object.assign(new Error(SECRET), { statusCode, code: errorCode }); };
const hashes = new Set<string>();
const service = {
  applicationId: () => appId,
  async verifyWebhookChallenge(input: { mode: string; challenge: string; verifyToken: string }) { if (input.mode !== "subscribe" || input.verifyToken !== "fixture-verify") fail(403, "META_PROOF_REQUIRED"); return input.challenge; },
  async acceptWebhook(input: NativeMetaWebhookInput) { const result = proofs.assertWebhook(proofs.verifyWebhook(input, context, now), context, now); seenBody = Buffer.from(input.rawBody).toString(); entered++;
    if (held) await held; if (storageFailure) fail(503, "META_STORAGE"); commit = true; const duplicate = hashes.has(result.payloadDigest); hashes.add(result.payloadDigest);
    return malformedReceipt ? { accepted: false } : { accepted: true, duplicate, acceptedUpdates: duplicate ? 0 : 1, ignoredUpdates: 0, coverageGap: false };
  },
  async acceptDeauthorization(input: { signedRequest: string }) { const value = proofs.assertSignedRequest("deauthorization", proofs.verifySignedRequest({ ...input, kind: "deauthorization" }, context, now), context, now); seenSubject = value.subject.id;
    if (storageFailure) fail(503, "META_STORAGE"); return { accepted: true, privacyComplete: false }; },
  async acceptDataDeletion(input: { signedRequest: string }) { const value = proofs.assertSignedRequest("data_deletion", proofs.verifySignedRequest({ ...input, kind: "data_deletion" }, context, now), context, now); seenSubject = value.subject.id;
    if (storageFailure) fail(503, "META_STORAGE"); return { accepted: true, confirmationCode: code, statusUrl: evilStatusUrl ? "https://attacker.test/" : origin + statusPath, state: phase, privacyComplete: phase === "complete" }; },
  async deletionStatus(value: string) { if (value !== code) fail(404, "META_NOT_FOUND"); return { state: phase, message: phase === "complete" ? "Requested local data deletion completed." : "A privacy mapping requires review. <script>must never execute</script>", updatedAt: new Date(at).toISOString(), ...(extraStatus ? { userId: "MUST_NOT_ESCAPE" } : {}) }; },
} as unknown as NativeFacebookPagesService;
registerNativeMetaCallbackRoutes(app, { service: () => configured ? service : null, publicOrigin: origin });
app.post("/fixture-normal-json", async request => ({ parsed: request.body }));
const requestWebhook = (raw = body, mac = signature(raw)) => app.inject({ method: "POST", url: prefix + "/webhook", headers: { "content-type": "application/json", "x-hub-signature-256": mac }, payload: raw });
const requestSigned = (kind = "data-deletion", payload = new URLSearchParams({ signed_request: signed() }).toString()) => app.inject({ method: "POST", url: prefix + "/" + kind, headers: { "content-type": "application/x-www-form-urlencoded" }, payload });
const originalFetch = globalThis.fetch; globalThis.fetch = (async () => { providerCalls++; throw new Error("No provider access"); }) as typeof fetch;
try {
  let response = await app.inject({ method: "GET", url: prefix + "/webhook?hub.mode=subscribe&hub.challenge=123456&hub.verify_token=fixture-verify" });
  equal([response.statusCode, response.body], [200, "123456"]); equal(response.headers["cache-control"], "private, no-store"); equal(response.headers["referrer-policy"], "no-referrer");
  response = await app.inject({ method: "GET", url: prefix + "/webhook?hub.mode=subscribe&hub.challenge=123456&hub.verify_token=wrong" }); equal(response.statusCode, 403); ok(!response.body.includes(SECRET), "Verification errors never echo secrets");
  response = await app.inject({ method: "GET", url: prefix + "/webhook?hub.mode=subscribe&hub.challenge=123&hub.verify_token=fixture-verify&tenant_id=other" }); equal(response.statusCode, 400);
  response = await requestWebhook(); equal(response.statusCode, 200); equal(response.body, "EVENT_RECEIVED"); equal(seenBody, body, "Original webhook bytes reach the cryptographic core intact"); equal(commit, true);
  equal((await requestWebhook()).statusCode, 200, "Actual duplicate signatures can be durably acknowledged idempotently");
  equal((await requestWebhook(body, "sha256=" + "0".repeat(64))).statusCode, 401); equal((await requestWebhook(JSON.stringify(JSON.parse(body)), signature(body))).statusCode, 401);
  response = await app.inject({ method: "POST", url: "/api/native-meta/callbacks/8888/webhook", headers: { "content-type": "application/json", "x-hub-signature-256": signature(body) }, payload: body }); equal(response.statusCode, 404);
  const beforeWrong = entered; response = await app.inject({ method: "POST", url: prefix + "/webhook?tenant_id=other", headers: { "content-type": "application/json", "x-hub-signature-256": signature(body) }, payload: body }); equal(response.statusCode, 400); equal(entered, beforeWrong);
  response = await app.inject({ method: "POST", url: prefix + "/webhook", headers: { "content-type": "application/json", "x-hub-signature-256": signature(body) }, payload: "x".repeat(8 * 1024 * 1024 + 1) }); equal(response.statusCode, 413, "HTTP parser rejects oversized raw bodies before core work"); equal(entered, beforeWrong);
  response = await app.inject({ method: "POST", url: "/fixture-normal-json", payload: { intact: true } }); equal(response.json(), { parsed: { intact: true } }, "Plugin-local raw parser leaves normal JSON APIs untouched");
  response = await requestSigned("deauthorization"); equal(response.statusCode, 200); equal(response.json(), { accepted: true }); equal(seenSubject, "7777");
  response = await requestSigned(); equal(response.statusCode, 200); equal(response.json(), { url: origin + statusPath, confirmation_code: code }, "Deletion ACK contains only Meta's status URL and alphanumeric confirmation code");
  equal((await requestSigned()).json(), response.json(), "Retries return a stable accepted deletion receipt");
  equal((await requestSigned("data-deletion", "signed_request=wrong")).statusCode, 401);
  equal((await requestSigned("data-deletion", new URLSearchParams([['signed_request', signed()], ['signed_request', signed()]]).toString())).statusCode, 400);
  response = await app.inject({ method: "POST", url: prefix + "/data-deletion", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: Buffer.from([0xff, 0xfe]) }); equal(response.statusCode, 400);
  storageFailure = true; commit = false; response = await requestWebhook(); equal(response.statusCode, 503); equal(commit, false); ok(!response.body.includes(SECRET), "Failed durable acceptance never receives a success ACK or exposes underlying error text");
  equal((await requestSigned()).statusCode, 503); equal((await requestSigned("deauthorization")).statusCode, 503); storageFailure = false;
  malformedReceipt = true; equal((await requestWebhook()).statusCode, 503, "Invalid internal receipt is a retryable server failure"); malformedReceipt = false;
  evilStatusUrl = true; equal((await requestSigned()).statusCode, 503, "Deletion status can never become an arbitrary redirect"); evilStatusUrl = false;
  response = await app.inject({ method: "GET", url: statusPath }); equal(response.statusCode, 200); ok(response.headers["content-type"]!.startsWith("text/html"), "Default deletion status is human-readable HTML");
  ok(response.body.includes("Processing") && response.body.includes("&lt;script&gt;") && !response.body.includes("<script>"), "Status remains honest and escaped while identity coverage is unresolved");
  ok(String(response.headers["content-security-policy"]).includes("default-src 'none'"), "Status page loads no scripts or remote resources");
  response = await app.inject({ method: "GET", url: statusPath, headers: { accept: "application/json" } }); equal(Object.keys(response.json()).sort(), ["message", "state", "updatedAt"]); ok(!response.body.includes("7777") && !response.body.includes(appId) && !response.body.includes(SECRET), "Status contains no provider/app/person/tenant metadata");
  phase = "complete"; response = await app.inject({ method: "GET", url: statusPath }); ok(response.body.includes("Completed"), "Completed status appears only from the core's actual completed receipt");
  response = await app.inject({ method: "GET", url: "/api/native-meta/deletion-status/" + "b".repeat(43) }); equal(response.statusCode, 404);
  extraStatus = true; response = await app.inject({ method: "GET", url: statusPath, headers: { accept: "application/json" } }); equal(response.statusCode, 503); ok(!response.body.includes("MUST_NOT_ESCAPE"), "Unexpected private metadata fails closed before serialization"); extraStatus = false;
  configured = false; equal((await requestWebhook()).statusCode, 503); configured = true;
  let release!: () => void; held = new Promise<void>(resolve => { release = resolve; }); const firstEntered = entered;
  const blocked = Array.from({ length: 8 }, () => requestWebhook()); await new Promise<void>((resolve, reject) => { const started = performance.now(); const poll = () => entered === firstEntered + 8 ? resolve() : performance.now() - started > 2000 ? reject(new Error("Fixture never reached acceptance boundary")) : setTimeout(poll, 5); poll(); });
  equal((await requestWebhook()).statusCode, 503, "Parsing/core concurrency is bounded before another raw body is admitted"); release(); held = null;
  equal((await Promise.all(blocked)).map(result => result.statusCode), Array(8).fill(200), "Held callbacks receive success only after acceptance is released");
  equal((await requestWebhook()).statusCode, 200, "Admission capacity is released after completion");
  ok(!logs.includes("fixture-verify") && !logs.includes("signed_request") && !logs.includes(SECRET) && !logs.includes("Synthetic body"), "Actual info-level application logging receives no callback tokens, signatures or payloads");
  equal(providerCalls, 0, "Public callbacks/status/verification never make provider requests");
  console.log(JSON.stringify({ ok: true, suite: "native-meta-callback-http", checks, actualFastifyRawBytes: true, durableAckBoundary: true, noProviderCalls: true }));
} finally { globalThis.fetch = originalFetch; await app.close(); }
