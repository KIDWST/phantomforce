/** Server-only native YouTube reads. No credentials, provider responses or API
 * data are persisted here. The caller supplies a grant from the verified native
 * Google exchange/vault and must recheck current role/group/binding before
 * committing encrypted results. Never import the legacy social token store. */
import { createHash } from "node:crypto";
import { GoogleGrantIdentitySchema, type GoogleGrantIdentity } from "./google-grant-vault.js";

export const YOUTUBE_READONLY_SCOPE = "https://www.googleapis.com/auth/youtube.readonly";
export const YOUTUBE_ANALYTICS_READONLY_SCOPE = "https://www.googleapis.com/auth/yt-analytics.readonly";
export type NativeYouTubeGrant = { identity: GoogleGrantIdentity; credentialRevision: number; accessToken: string; expiresAt: string; scopes: string[] };
export type NativeYouTubeTransportOptions = { fetcher?: typeof fetch; now?: () => number; signal?: AbortSignal;
  requestTimeoutMs?: number; totalTimeoutMs?: number; maxRequests?: number };
export type NativeYouTubeCode = "YOUTUBE_INPUT" | "YOUTUBE_SCOPE_REQUIRED" | "YOUTUBE_PROOF_REQUIRED" | "YOUTUBE_CHANNEL_MISMATCH"
  | "YOUTUBE_PRINCIPAL_MISMATCH" | "YOUTUBE_CONTINUATION_INVALID"
  | "YOUTUBE_AUTHENTICATION_REQUIRED" | "YOUTUBE_ACCESS_DENIED" | "YOUTUBE_RATE_LIMITED" | "YOUTUBE_COMMENTS_DISABLED"
  | "YOUTUBE_NOT_FOUND" | "YOUTUBE_INVALID_RESPONSE" | "YOUTUBE_UNAVAILABLE" | "YOUTUBE_TIMEOUT" | "YOUTUBE_CANCELLED" | "YOUTUBE_LIMIT";
const messages: Record<NativeYouTubeCode, string> = {
  YOUTUBE_INPUT: "Check the native YouTube grant and request fields.", YOUTUBE_SCOPE_REQUIRED: "Authorize the required YouTube read permissions.",
  YOUTUBE_PROOF_REQUIRED: "Verify the selected YouTube channel again before reading it.", YOUTUBE_CHANNEL_MISMATCH: "Google did not verify the selected YouTube channel for this grant.",
  YOUTUBE_PRINCIPAL_MISMATCH: "The YouTube access grant does not match the verified Google principal.",
  YOUTUBE_CONTINUATION_INVALID: "Restart the YouTube read for the current channel binding.",
  YOUTUBE_AUTHENTICATION_REQUIRED: "Google requires fresh YouTube authorization.", YOUTUBE_ACCESS_DENIED: "Google denied this YouTube read.",
  YOUTUBE_RATE_LIMITED: "YouTube temporarily limited this read. Retry later.", YOUTUBE_COMMENTS_DISABLED: "Comments are disabled for this content.",
  YOUTUBE_NOT_FOUND: "The requested YouTube content is no longer available.", YOUTUBE_INVALID_RESPONSE: "YouTube returned unexpected data.",
  YOUTUBE_UNAVAILABLE: "YouTube could not complete this read.", YOUTUBE_TIMEOUT: "YouTube did not complete within the read deadline.",
  YOUTUBE_CANCELLED: "The YouTube read was cancelled.", YOUTUBE_LIMIT: "The YouTube read reached its configured limit.",
};
export class NativeYouTubeError extends Error {
  constructor(public readonly code: NativeYouTubeCode) { super(messages[code]); this.name = "NativeYouTubeError"; }
}
export function youtubeFail(code: NativeYouTubeCode): never { throw new NativeYouTubeError(code); }
export function youtubeRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
export function youtubeTimestamp(now: () => number): number {
  const value = now(); if (!Number.isSafeInteger(value) || value <= 0 || value > 8_640_000_000_000_000) youtubeFail("YOUTUBE_INPUT"); return value;
}
export function youtubeInteger(value: unknown, maximum: number, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > maximum) youtubeFail("YOUTUBE_INPUT"); return value;
}
export function youtubePageToken(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string" || !/^[A-Za-z0-9_=-]{1,2048}$/u.test(value)) youtubeFail("YOUTUBE_INVALID_RESPONSE"); return value;
}
export function youtubeItems(value: unknown): unknown[] {
  const record = youtubeRecord(value); if (!record || !Array.isArray(record.items) || record.items.length > 100) youtubeFail("YOUTUBE_INVALID_RESPONSE"); return record.items;
}
export function freezeYouTube<T>(value: T): Readonly<T> {
  if (value && typeof value === "object") { for (const child of Object.values(value)) freezeYouTube(child); Object.freeze(value); } return value;
}
export function youtubeGrantSnapshot(input: NativeYouTubeGrant, now: () => number): Readonly<NativeYouTubeGrant> {
  const value = youtubeRecord(input), identity = GoogleGrantIdentitySchema.safeParse(value?.identity);
  if (!value || !identity.success || typeof value.credentialRevision !== "number" || !Number.isSafeInteger(value.credentialRevision)
    || value.credentialRevision < 1 || typeof value.accessToken !== "string" || !/^[\x21-\x7e]{1,32768}$/u.test(value.accessToken)
    || typeof value.expiresAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u.test(value.expiresAt)
    || !Number.isFinite(Date.parse(value.expiresAt)) || !Array.isArray(value.scopes) || value.scopes.length > 100
    || value.scopes.some(scope => typeof scope !== "string" || !/^(?:openid|email|profile|https:\/\/www\.googleapis\.com\/auth\/[A-Za-z0-9._/-]{1,250})$/u.test(scope))) youtubeFail("YOUTUBE_INPUT");
  if (Date.parse(value.expiresAt) <= youtubeTimestamp(now)) youtubeFail("YOUTUBE_AUTHENTICATION_REQUIRED");
  if (!(value.scopes as string[]).includes(YOUTUBE_READONLY_SCOPE)) youtubeFail("YOUTUBE_SCOPE_REQUIRED");
  return freezeYouTube({ identity: identity.data, credentialRevision: value.credentialRevision, accessToken: value.accessToken,
    expiresAt: value.expiresAt, scopes: [...new Set(value.scopes as string[])] });
}
export function youtubeGrantFingerprint(grant: Readonly<NativeYouTubeGrant>): string {
  return createHash("sha256").update(JSON.stringify([grant.identity, grant.credentialRevision, grant.accessToken, grant.expiresAt, [...grant.scopes].sort()])).digest("hex");
}
export function youtubeText(value: unknown, max: number, grant: Readonly<NativeYouTubeGrant>): { text: string; truncated: boolean } {
  if (typeof value !== "string" || value.length > 100_000) youtubeFail("YOUTUBE_INVALID_RESPONSE");
  const clean = value.split(grant.accessToken).join("[redacted]").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "");
  return { text: clean.slice(0, max), truncated: clean.length > max };
}
export const YOUTUBE_ENDPOINTS = Object.freeze({ channels: "https://www.googleapis.com/youtube/v3/channels",
  userinfo: "https://openidconnect.googleapis.com/v1/userinfo",
  threads: "https://www.googleapis.com/youtube/v3/commentThreads", replies: "https://www.googleapis.com/youtube/v3/comments",
  analytics: "https://youtubeanalytics.googleapis.com/v2/reports" });
export type NativeYouTubeContext = ReturnType<typeof createYouTubeContext>;
/** Exported for sibling native primitives only; endpoint names are a closed set. */
export function createYouTubeContext(input: NativeYouTubeGrant, options: NativeYouTubeTransportOptions = {}) {
  const source = youtubeRecord(options); if (!source) youtubeFail("YOUTUBE_INPUT");
  const fetcher = source.fetcher ?? fetch, now = source.now ?? Date.now, signal = source.signal;
  if (typeof fetcher !== "function" || typeof now !== "function" || (signal !== undefined && !(signal instanceof AbortSignal))) youtubeFail("YOUTUBE_INPUT");
  const grant = youtubeGrantSnapshot(input, now as () => number), requestTimeoutMs = youtubeInteger(source.requestTimeoutMs, 5000, 4000),
    totalTimeoutMs = youtubeInteger(source.totalTimeoutMs, 20000, 15000), maxRequests = youtubeInteger(source.maxRequests, 30, 20), started = performance.now();
  let requests = 0;
  function check() {
    if ((signal as AbortSignal | undefined)?.aborted) youtubeFail("YOUTUBE_CANCELLED");
    if (performance.now() - started >= totalTimeoutMs) youtubeFail("YOUTUBE_TIMEOUT");
    if (Date.parse(grant.expiresAt) <= youtubeTimestamp(now as () => number)) youtubeFail("YOUTUBE_AUTHENTICATION_REQUIRED");
  }
  async function request(endpoint: keyof typeof YOUTUBE_ENDPOINTS, params: Record<string, string>): Promise<Record<string, unknown>> {
    check(); if (requests >= maxRequests) youtubeFail("YOUTUBE_LIMIT");
    // No caller-supplied URL, host, path, API key or token query parameter.
    if (!Object.hasOwn(YOUTUBE_ENDPOINTS, endpoint) || Object.keys(params).some(key => /^(?:key|access_token|oauth_token|alt|callback)$/iu.test(key))) youtubeFail("YOUTUBE_INPUT");
    const url = new URL(YOUTUBE_ENDPOINTS[endpoint]); for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const expectedUrl = url.href, controller = new AbortController(), remaining = totalTimeoutMs - (performance.now() - started);
    requests++; let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, responseBody: ReadableStream<Uint8Array> | null = null,
      timer: ReturnType<typeof setTimeout> | undefined, rejectCancelled: ((reason: NativeYouTubeError) => void) | undefined;
    let timedOut = false;
    const cancel = () => { controller.abort(); try { void (reader ? reader.cancel() : responseBody?.cancel())?.catch(() => undefined); } catch { /* Never expose transport errors. */ } };
    const onAbort = () => { cancel(); rejectCancelled?.(new NativeYouTubeError("YOUTUBE_CANCELLED")); };
    (signal as AbortSignal | undefined)?.addEventListener("abort", onAbort, { once: true });
    const work = (async () => {
      const response = await (fetcher as typeof fetch)(expectedUrl, { method: "GET", redirect: "error", credentials: "omit", cache: "no-store",
        signal: controller.signal, headers: { Accept: "application/json", Authorization: `Bearer ${grant.accessToken}` } });
      responseBody = response.body;
      if (controller.signal.aborted) { cancel(); youtubeFail(timedOut ? "YOUTUBE_TIMEOUT" : "YOUTUBE_CANCELLED"); }
      if (response.redirected || response.url !== expectedUrl) youtubeFail("YOUTUBE_UNAVAILABLE");
      const length = response.headers.get("content-length");
      if (length !== null && (!/^(?:0|[1-9][0-9]*)$/u.test(length) || Number(length) > 1_048_576)) youtubeFail("YOUTUBE_INVALID_RESPONSE");
      reader = responseBody?.getReader(); if (!reader) youtubeFail("YOUTUBE_INVALID_RESPONSE");
      const chunks: Uint8Array[] = []; let bytes = 0;
      for (;;) { const part = await reader.read(); if (controller.signal.aborted) youtubeFail(timedOut ? "YOUTUBE_TIMEOUT" : "YOUTUBE_CANCELLED");
        if (part.done) break; bytes += part.value.byteLength; if (bytes > 1_048_576 || chunks.length >= 4096) youtubeFail("YOUTUBE_INVALID_RESPONSE"); chunks.push(part.value.slice()); }
      let body: Record<string, unknown> | null;
      try { body = youtubeRecord(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks)))); }
      catch { return youtubeFail("YOUTUBE_INVALID_RESPONSE"); }
      if (!body) youtubeFail("YOUTUBE_INVALID_RESPONSE");
      if (response.status !== 200) {
        const error = youtubeRecord(body.error), errors = Array.isArray(error?.errors) ? error.errors : [];
        const reasons = errors.slice(0, 20).map(item => youtubeRecord(item)?.reason);
        youtubeFail(response.status === 401 ? "YOUTUBE_AUTHENTICATION_REQUIRED" : reasons.includes("commentsDisabled") ? "YOUTUBE_COMMENTS_DISABLED"
          : response.status === 429 || reasons.some(reason => ["quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded", "userRateLimitExceeded"].includes(String(reason))) ? "YOUTUBE_RATE_LIMITED"
          : response.status === 403 ? "YOUTUBE_ACCESS_DENIED" : response.status === 404 ? "YOUTUBE_NOT_FOUND" : "YOUTUBE_UNAVAILABLE");
      }
      check(); return body;
    })();
    try {
      return await Promise.race([work, new Promise<never>((_, reject) => {
        rejectCancelled = reject;
        timer = setTimeout(() => { timedOut = true; cancel(); reject(new NativeYouTubeError("YOUTUBE_TIMEOUT")); }, Math.max(1, Math.min(requestTimeoutMs, remaining)));
        if ((signal as AbortSignal | undefined)?.aborted) { cancel(); reject(new NativeYouTubeError("YOUTUBE_CANCELLED")); }
      })]);
    } catch (error) { if (error instanceof NativeYouTubeError) throw error; return youtubeFail(timedOut ? "YOUTUBE_TIMEOUT" : (signal as AbortSignal | undefined)?.aborted ? "YOUTUBE_CANCELLED" : "YOUTUBE_UNAVAILABLE"); }
    finally { if (timer) clearTimeout(timer); (signal as AbortSignal | undefined)?.removeEventListener("abort", onAbort); cancel(); try { reader?.releaseLock(); } catch { /* Cancelled. */ } }
  }
  return Object.freeze({ grant, now: now as () => number, request, check, get requests() { return requests; } });
}
