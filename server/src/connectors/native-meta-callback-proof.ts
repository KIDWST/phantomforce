/** Meta-only callback evidence. Actual app custody supplies the secret; opaque
 * proofs cannot be serialized, cloned or reused across apps/configurations.
 * Provider signed_request age is NOT the local evidence-use lease below.
 * https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/data-deletion-callback
 * https://developers.facebook.com/docs/graph-api/webhooks/getting-started/ */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import { NATIVE_META_LIMITS, type NativeMetaCallbackContext, type NativeMetaCallbackProofServices, type NativeMetaSignedCallbackKind,
  type NativeMetaSignedRequestInput, type NativeMetaSignedRequestProof, type NativeMetaVerifiedSignedRequest, type NativeMetaVerifiedWebhook,
  type NativeMetaWebhookInput, type NativeMetaWebhookProof } from "./native-meta-contracts.js";

export const NATIVE_META_CALLBACK_PROOF_TTL_MS = 60_000;
export const NATIVE_META_SIGNED_REQUEST_MAX_BYTES = 131_072;
export class NativeMetaCallbackProofError extends Error {
  readonly code = "META_PROOF_REQUIRED"; readonly statusCode = 401;
  constructor() { super("The Meta callback could not be verified."); this.name = "NativeMetaCallbackProofError"; }
}
function fail(): never { throw new NativeMetaCallbackProofError(); }
const contextSchema = z.object({ root: z.string().min(1).max(4096).refine(value => isAbsolute(value) && !value.includes("\0")), appId: z.string().regex(/^[1-9][0-9]{0,79}$/u),
  appEpoch: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), configRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  appSecret: z.string().min(16).max(4096).regex(/^[\x21-\x7e]+$/u) }).strict();
type Context = { root: string; appId: string; appEpoch: number; configRevision: number; secretHash: Buffer };
type Lease = { context: Context; receivedAt: number; highWater: number; expiresAt: number; monotonicDeadline: number };
const webhooks = new WeakMap<object, Lease & { value: NativeMetaVerifiedWebhook }>(), signed = new WeakMap<object, Lease & { kind: NativeMetaSignedCallbackKind; value: NativeMetaVerifiedSignedRequest }>();
const digest = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
function captureContext(raw: NativeMetaCallbackContext) {
  const parsed = contextSchema.safeParse(raw); if (!parsed.success) fail(); const value = parsed.data;
  return { secret: value.appSecret, context: { root: process.platform === "win32" ? resolve(value.root).toLowerCase() : resolve(value.root), appId: value.appId,
    appEpoch: value.appEpoch, configRevision: value.configRevision, secretHash: createHash("sha256").update("phantomforce:meta-callback-secret:v1\0").update(value.appSecret).digest() } satisfies Context };
}
function time(now: () => number) { const at = now(); if (!Number.isSafeInteger(at) || at <= 0 || at > 8_640_000_000_000_000) fail(); return at; }
function lease(context: Context, receivedAt: number): Lease { return { context, receivedAt, highWater: receivedAt, expiresAt: receivedAt + NATIVE_META_CALLBACK_PROOF_TTL_MS, monotonicDeadline: performance.now() + NATIVE_META_CALLBACK_PROOF_TTL_MS }; }
function live<T extends Lease>(map: WeakMap<object, T>, proof: unknown, expected: Context, now: () => number): T {
  const value = proof && typeof proof === "object" ? map.get(proof) : undefined;
  if (!value || value.context.root !== expected.root || value.context.appId !== expected.appId || value.context.appEpoch !== expected.appEpoch || value.context.configRevision !== expected.configRevision
    || !timingSafeEqual(value.context.secretHash, expected.secretHash)) fail();
  const at = time(now); if (at < value.highWater || at < value.receivedAt || at >= value.expiresAt || performance.now() >= value.monotonicDeadline) { map.delete(proof as object); fail(); }
  value.highWater = at; return value;
}
function base64url(raw: string, maximum: number) {
  if (!raw || raw.length > maximum || !/^[A-Za-z0-9_-]+={0,2}$/u.test(raw)) fail();
  const text = raw.replace(/=+$/u, ""), padding = raw.length - text.length;
  if (text.length % 4 === 1 || padding && (raw.length % 4 !== 0 || padding !== (4 - text.length % 4) % 4)) fail();
  const value = Buffer.from(text, "base64url"); if (value.toString("base64url") !== text) fail(); return value;
}
function parseObject(bytes: Uint8Array) {
  const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); if (!value || typeof value !== "object" || Array.isArray(value)) fail();
  // Iterative bounded validation/freezing avoids recursive attacker-controlled
  // JSON walks. Unknown provider fields remain internal and confer no authority.
  const stack: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }]; let nodes = 0;
  while (stack.length) { const current = stack.pop()!; if (++nodes > 250_000 || current.depth > 40) fail();
    if (typeof current.value === "number" && !Number.isFinite(current.value)) fail();
    if (current.value && typeof current.value === "object") {
      const keys = Object.keys(current.value); if (keys.length > 10_000 || stack.length + keys.length > 250_000) fail();
      for (const key of keys) { if (["__proto__", "prototype", "constructor"].includes(key)) fail(); stack.push({ value: (current.value as Record<string, unknown>)[key], depth: current.depth + 1 }); }
      Object.freeze(current.value);
    }
  }
  return value as Record<string, unknown>;
}
function guarded<T>(work: () => T): T { try { return work(); } catch { return fail(); } }

export function verifyNativeMetaWebhook(input: NativeMetaWebhookInput, rawContext: NativeMetaCallbackContext, now: () => number = Date.now): NativeMetaWebhookProof {
  return guarded(() => {
    const { context, secret } = captureContext(rawContext), raw = input?.rawBody, signature = input?.signature;
    if (!(raw instanceof Uint8Array) || raw.byteLength < 1 || raw.byteLength > NATIVE_META_LIMITS.rawWebhookBytes || typeof signature !== "string" || !/^sha256=[a-fA-F0-9]{64}$/u.test(signature)) fail();
    const bytes = Buffer.from(raw), actual = Buffer.from(signature.slice(7), "hex"), expected = createHmac("sha256", secret).update(bytes).digest();
    if (!timingSafeEqual(actual, expected)) fail(); const payload = parseObject(bytes), receivedAt = time(now), proof = Object.freeze(Object.create(null)) as NativeMetaWebhookProof;
    webhooks.set(proof, { ...lease(context, receivedAt), value: { payload, payloadDigest: digest(bytes), receivedAt } }); return proof;
  });
}
export function assertNativeMetaWebhookProof(proof: NativeMetaWebhookProof, rawContext: NativeMetaCallbackContext, now: () => number = Date.now): NativeMetaVerifiedWebhook {
  return guarded(() => { const { context } = captureContext(rawContext), saved = live(webhooks, proof, context, now); return structuredClone(saved.value); });
}
export function verifyNativeMetaSignedRequest(input: NativeMetaSignedRequestInput & { kind: NativeMetaSignedCallbackKind }, rawContext: NativeMetaCallbackContext, now: () => number = Date.now): NativeMetaSignedRequestProof {
  return guarded(() => {
    const { context, secret } = captureContext(rawContext), request = input?.signedRequest, kind = input?.kind;
    if (kind !== "deauthorization" && kind !== "data_deletion" || typeof request !== "string" || Buffer.byteLength(request) > NATIVE_META_SIGNED_REQUEST_MAX_BYTES) fail();
    const parts = request.split("."); if (parts.length !== 2) fail(); const signature = base64url(parts[0]!, 48), encoded = parts[1]!, payloadBytes = base64url(encoded, NATIVE_META_SIGNED_REQUEST_MAX_BYTES);
    const expected = createHmac("sha256", secret).update(encoded, "ascii").digest(); if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) fail();
    const payload = parseObject(payloadBytes); if (payload.algorithm !== "HMAC-SHA256" || typeof payload.user_id !== "string" || !/^[1-9][0-9]{0,79}$/u.test(payload.user_id)) fail();
    let issuedAt: number | null = null;
    if (Object.hasOwn(payload, "issued_at")) { if (typeof payload.issued_at !== "number" || !Number.isSafeInteger(payload.issued_at) || payload.issued_at < 0 || payload.issued_at > 8_640_000_000_000) fail(); issuedAt = payload.issued_at * 1000; }
    const receivedAt = time(now), proof = Object.freeze(Object.create(null)) as NativeMetaSignedRequestProof;
    // No delivery age is inferred from issued_at. Durable acceptance owns replay
    // and authorization-generation fences; this proof has only a local use TTL.
    signed.set(proof, { ...lease(context, receivedAt), kind, value: { subject: { kind: "facebook_login_asid", id: payload.user_id }, payloadDigest: digest(encoded), issuedAt, receivedAt } }); return proof;
  });
}
export function assertNativeMetaSignedRequestProof(kind: NativeMetaSignedCallbackKind, proof: NativeMetaSignedRequestProof, rawContext: NativeMetaCallbackContext, now: () => number = Date.now): NativeMetaVerifiedSignedRequest {
  return guarded(() => { const { context } = captureContext(rawContext), saved = live(signed, proof, context, now); if (saved.kind !== kind) fail(); return structuredClone(saved.value); });
}
export const nativeMetaCallbackProofServices: NativeMetaCallbackProofServices = Object.freeze({ verifyWebhook: verifyNativeMetaWebhook, assertWebhook: assertNativeMetaWebhookProof,
  verifySignedRequest: verifyNativeMetaSignedRequest, assertSignedRequest: assertNativeMetaSignedRequestProof });
