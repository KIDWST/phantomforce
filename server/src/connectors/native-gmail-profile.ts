import { GMAIL_READONLY_SCOPE, type GmailReadProof } from "./gmail-inbox-reader.js";

/** Server-only resource verification. The access token, principal and scopes
 * must come from the SAME verified Google exchange or encrypted grant. Caller
 * email, OIDC email and a saved authorization never establish mailbox identity.
 * This helper reads one fixed profile endpoint and performs no persistence. */
export const NATIVE_GMAIL_PROFILE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/profile";
const MAX_PROFILE_BYTES = 65_536;
export type NativeGmailProfileInput = {
  accessToken: string;
  verifiedPrincipal: { issuer: "https://accounts.google.com"; subject: string };
  scopes: string[];
};
export type NativeGmailProfileOptions = { fetcher?: typeof fetch; now?: () => number; timeoutMs?: number };
export type VerifiedNativeGmailProfile = Readonly<{
  principal: Readonly<NativeGmailProfileInput["verifiedPrincipal"]>;
  mailboxEmail: string;
  historyId: string;
  messagesTotal: number | null;
  threadsTotal: number | null;
  verifiedAt: string;
  readProof: Readonly<GmailReadProof>;
}>;
export type NativeGmailProfileCode = "GMAIL_PROFILE_INPUT" | "GMAIL_PROFILE_SCOPE_REQUIRED" | "GMAIL_PROFILE_INVALID"
  | "GMAIL_PROFILE_UNAVAILABLE" | "GMAIL_PROFILE_TIMEOUT" | "GMAIL_PROFILE_AUTHENTICATION_REQUIRED"
  | "GMAIL_PROFILE_ACCESS_DENIED" | "GMAIL_PROFILE_RATE_LIMITED";
export class NativeGmailProfileError extends Error {
  constructor(public readonly code: NativeGmailProfileCode) {
    super({ GMAIL_PROFILE_INPUT: "Gmail mailbox verification needs a valid verified Google grant.",
      GMAIL_PROFILE_SCOPE_REQUIRED: "Gmail mailbox verification requires the Gmail read permission.",
      GMAIL_PROFILE_INVALID: "Gmail returned an invalid mailbox verification response.",
      GMAIL_PROFILE_UNAVAILABLE: "Gmail mailbox verification is unavailable. Retry the connection.",
      GMAIL_PROFILE_TIMEOUT: "Gmail mailbox verification timed out. Retry the connection.",
      GMAIL_PROFILE_AUTHENTICATION_REQUIRED: "Google requires a fresh authorization. Connect the account again.",
      GMAIL_PROFILE_ACCESS_DENIED: "Google denied access to this Gmail mailbox.",
      GMAIL_PROFILE_RATE_LIMITED: "Google temporarily limited Gmail mailbox verification. Retry later." }[code]);
    this.name = "NativeGmailProfileError";
  }
}
function fail(code: NativeGmailProfileCode): never { throw new NativeGmailProfileError(code); }
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function timestamp(now: () => number) {
  const value = now();
  if (!Number.isSafeInteger(value) || value <= 0 || value > 8_640_000_000_000_000) fail("GMAIL_PROFILE_INPUT");
  return new Date(value).toISOString();
}
function mailboxEmail(value: unknown): string {
  // ASCII dot-atom address and DNS labels only; never trim, decode or infer one
  // from another identity claim. Case is the only canonicalization performed.
  if (typeof value !== "string" || value.length > 254) fail("GMAIL_PROFILE_INVALID");
  const parts = value.split("@");
  if (parts.length !== 2 || parts[0].length > 64
    || !/^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/u.test(parts[0])
    || !/^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/u.test(parts[1])) fail("GMAIL_PROFILE_INVALID");
  return value.toLowerCase();
}
function optionalTotal(value: unknown): number | null {
  if (value === undefined) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) fail("GMAIL_PROFILE_INVALID");
  return value;
}
function profile(value: unknown) {
  const record = object(value);
  if (!record || Object.keys(record).some(key => !["emailAddress", "historyId", "messagesTotal", "threadsTotal"].includes(key))
    || typeof record.historyId !== "string" || !/^[1-9][0-9]{0,39}$/u.test(record.historyId)) fail("GMAIL_PROFILE_INVALID");
  return { mailboxEmail: mailboxEmail(record.emailAddress), historyId: record.historyId,
    messagesTotal: optionalTotal(record.messagesTotal), threadsTotal: optionalTotal(record.threadsTotal) };
}
async function requestProfile(accessToken: string, fetcher: typeof fetch, timeoutMs: number) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let body: ReadableStream<Uint8Array> | null = null, reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let cancelled = false;
  // Never wait for an uncooperative transport's cancellation to settle.
  function cancel() {
    if (cancelled || (!reader && !body)) return;
    cancelled = true;
    try { void (reader ? reader.cancel() : body!.cancel()).catch(() => undefined); } catch { /* Sanitized by the enclosing request. */ }
  }
  controller.signal.addEventListener("abort", cancel, { once: true });
  const work = (async () => {
    try {
      const response = await fetcher(NATIVE_GMAIL_PROFILE_URL, { method: "GET", redirect: "error", credentials: "omit",
        cache: "no-store", signal: controller.signal, headers: { Accept: "application/json", Authorization: `Bearer ${accessToken}` } });
      body = response.body;
      if (controller.signal.aborted) { cancel(); fail("GMAIL_PROFILE_TIMEOUT"); }
      if (response.redirected || response.url !== NATIVE_GMAIL_PROFILE_URL) fail("GMAIL_PROFILE_UNAVAILABLE");
      if (response.status !== 200) fail(response.status === 401 ? "GMAIL_PROFILE_AUTHENTICATION_REQUIRED"
        : response.status === 403 ? "GMAIL_PROFILE_ACCESS_DENIED" : response.status === 429 ? "GMAIL_PROFILE_RATE_LIMITED" : "GMAIL_PROFILE_UNAVAILABLE");
      const contentLength = response.headers.get("content-length");
      if (contentLength !== null && (!/^(?:0|[1-9][0-9]*)$/u.test(contentLength) || Number(contentLength) > MAX_PROFILE_BYTES)) fail("GMAIL_PROFILE_INVALID");
      reader = body?.getReader();
      if (!reader) fail("GMAIL_PROFILE_INVALID");
      let length = 0; const chunks: Uint8Array[] = [];
      while (true) {
        const chunk = await reader.read();
        if (controller.signal.aborted) fail("GMAIL_PROFILE_TIMEOUT");
        if (chunk.done) break;
        if (!(chunk.value instanceof Uint8Array)) fail("GMAIL_PROFILE_INVALID");
        length += chunk.value.byteLength;
        if (length > MAX_PROFILE_BYTES) fail("GMAIL_PROFILE_INVALID");
        // Own each chunk: a synthetic/shared transport cannot mutate previously
        // read bytes while the next read is pending.
        chunks.push(chunk.value.slice());
      }
      try { return profile(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks)))); }
      catch (error) { if (error instanceof NativeGmailProfileError) throw error; return fail("GMAIL_PROFILE_INVALID"); }
    } finally {
      cancel();
      try { reader?.releaseLock(); } catch { /* A pending read is already cancelled. */ }
    }
  })();
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => {
      controller.abort(); reject(new NativeGmailProfileError("GMAIL_PROFILE_TIMEOUT"));
    }, timeoutMs); })]);
  } catch (error) {
    if (error instanceof NativeGmailProfileError) throw error;
    return fail(controller.signal.aborted ? "GMAIL_PROFILE_TIMEOUT" : "GMAIL_PROFILE_UNAVAILABLE");
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort();
    controller.signal.removeEventListener("abort", cancel);
  }
}

/** Returns immutable internal read evidence, never an HTTP/public DTO. Binding
 * this principal/mailbox to a tenant and saving it requires the caller's fresh
 * authorization fence and encrypted-store CAS. This helper grants no ACL. */
export async function verifyNativeGmailProfile(input: NativeGmailProfileInput,
  options: NativeGmailProfileOptions = {}): Promise<VerifiedNativeGmailProfile> {
  try {
    // Snapshot all caller-owned evidence and options BEFORE invoking a transport
    // or crossing an await. Reconnect mutations cannot retarget the proof.
    const source = object(input), principal = object(source?.verifiedPrincipal), runtime = object(options);
    const accessToken = source?.accessToken, issuer = principal?.issuer, subject = principal?.subject;
    const scopeInput = source?.scopes, fetcher = runtime?.fetcher ?? fetch, now = runtime?.now ?? Date.now;
    const timeoutMs = runtime?.timeoutMs ?? 5000;
    if (!source || !principal || !runtime || typeof accessToken !== "string" || !/^[\x21-\x7e]{1,32768}$/u.test(accessToken)
      || issuer !== "https://accounts.google.com" || typeof subject !== "string" || !/^[\x21-\x7e]{1,255}$/u.test(subject)
      || !Array.isArray(scopeInput) || scopeInput.length > 100 || scopeInput.some(value => typeof value !== "string" || value.length > 512
        || !/^(?:openid|email|profile|https:\/\/www\.googleapis\.com\/auth\/[A-Za-z0-9._/-]+)$/u.test(value))
      || typeof fetcher !== "function" || typeof now !== "function" || typeof timeoutMs !== "number"
      || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000) fail("GMAIL_PROFILE_INPUT");
    const scopes = [...new Set(scopeInput as string[])];
    if (!scopes.includes(GMAIL_READONLY_SCOPE)) fail("GMAIL_PROFILE_SCOPE_REQUIRED");
    Object.freeze(scopes);
    const verifiedPrincipal = Object.freeze({ issuer, subject });
    timestamp(now as () => number);
    const verified = await requestProfile(accessToken, fetcher as typeof fetch, timeoutMs as number);
    const readProof: Readonly<GmailReadProof> = Object.freeze({ verified: true, principalId: subject,
      mailboxEmail: verified.mailboxEmail, scopes });
    return Object.freeze({ principal: verifiedPrincipal, ...verified, verifiedAt: timestamp(now as () => number), readProof });
  } catch (error) {
    if (error instanceof NativeGmailProfileError) throw error;
    return fail("GMAIL_PROFILE_UNAVAILABLE");
  }
}
