import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { GMAIL_READONLY_SCOPE } from "../src/connectors/gmail-inbox-reader.js";
import { NATIVE_GMAIL_PROFILE_URL, NativeGmailProfileError, verifyNativeGmailProfile,
  type NativeGmailProfileCode, type NativeGmailProfileInput, type NativeGmailProfileOptions } from "../src/connectors/native-gmail-profile.js";

// Every transport below is synthetic. There are no account/provider/env reads,
// fixture credentials are inert, and this script makes no persistent writes.
const now = 1_795_980_000_000, accessToken = "fixture-access-not-a-real-token", subject = "fixture-google-subject";
const baseProfile = { emailAddress: "Brand+Inbox@Example.TEST", historyId: "123456789012345678901234567890",
  messagesTotal: 4, threadsTotal: 2 };
const input = (): NativeGmailProfileInput => ({ accessToken, verifiedPrincipal: { issuer: "https://accounts.google.com", subject },
  scopes: ["openid", "https://www.googleapis.com/auth/userinfo.email", GMAIL_READONLY_SCOPE] });
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
function response(body: BodyInit | null = JSON.stringify(baseProfile), init: ResponseInit = {}, url = NATIVE_GMAIL_PROFILE_URL) {
  const result = new Response(body, { headers: { "Content-Type": "application/json" }, ...init });
  Object.defineProperty(result, "url", { value: url });
  return result;
}
const calls: Array<{ url: string; init?: RequestInit }> = [];
function transport(factory: () => Response | Promise<Response>): typeof fetch {
  return (async (url, init) => { calls.push({ url: String(url), init }); return factory(); }) as typeof fetch;
}
const options = (factory: () => Response | Promise<Response> = () => response()): NativeGmailProfileOptions => ({
  fetcher: transport(factory), now: () => now,
});
async function rejectCode(work: Promise<unknown>, code: NativeGmailProfileCode) {
  await assert.rejects(work, (error: unknown) => error instanceof NativeGmailProfileError && error.code === code
    && !JSON.stringify({ message: error.message, stack: error.stack, ...error }).includes(accessToken)
    && !/Brand\+Inbox|fixture-profile-content|fixture-provider-secret/u.test(error.message)); checks++;
}

const verified = await verifyNativeGmailProfile(input(), options());
check(verified.principal.issuer === "https://accounts.google.com" && verified.principal.subject === subject,
  "Proof preserves the verified principal, independently of mailbox email");
check(verified.mailboxEmail === "brand+inbox@example.test" && verified.historyId === baseProfile.historyId,
  "Mailbox identity comes from the profile and history ID stays an exact decimal string");
check(verified.messagesTotal === 4 && verified.threadsTotal === 2 && verified.verifiedAt === new Date(now).toISOString(),
  "Profile totals and verification time are explicit");
check(verified.readProof.verified && verified.readProof.principalId === subject
  && verified.readProof.mailboxEmail === verified.mailboxEmail && verified.readProof.scopes.includes(GMAIL_READONLY_SCOPE),
  "Reader proof binds the mailbox to the verified subject and actual read scope");
check(Object.isFrozen(verified) && Object.isFrozen(verified.principal) && Object.isFrozen(verified.readProof)
  && Object.isFrozen(verified.readProof.scopes), "All returned proof/profile evidence is frozen");
check(!JSON.stringify(verified).includes(accessToken) && !Object.hasOwn(verified, "accessToken"), "Results retain no access token");
check(calls[0].url === NATIVE_GMAIL_PROFILE_URL && calls[0].init?.method === "GET" && !calls[0].init?.body
  && calls[0].init?.redirect === "error" && calls[0].init?.credentials === "omit" && calls[0].init?.cache === "no-store"
  && calls[0].init?.signal instanceof AbortSignal && new Headers(calls[0].init?.headers).get("authorization") === `Bearer ${accessToken}`,
  "Only the fixed GET receives a bearer header, omitted credentials, redirect refusal and a deadline");

const withClaimEmail = input() as NativeGmailProfileInput & { email: string };
withClaimEmail.email = "different-claim@example.test";
Object.assign(withClaimEmail.verifiedPrincipal, { email: "another-claim@example.test" });
check((await verifyNativeGmailProfile(withClaimEmail, options())).mailboxEmail === verified.mailboxEmail,
  "Caller/identity email is never consulted as mailbox proof");
const optional = await verifyNativeGmailProfile(input(), options(() => response(JSON.stringify({ emailAddress: "brand@example.test", historyId: "1" }))));
check(optional.messagesTotal === null && optional.threadsTotal === null, "Absent totals are unavailable rather than measured zero");
const zero = await verifyNativeGmailProfile(input(), options(() => response(JSON.stringify({ ...baseProfile, messagesTotal: 0, threadsTotal: 0 }))));
check(zero.messagesTotal === 0 && zero.threadsTotal === 0, "Measured zero totals remain zero");
const duplicateScopes = input(); duplicateScopes.scopes.push(GMAIL_READONLY_SCOPE);
check((await verifyNativeGmailProfile(duplicateScopes, options())).readProof.scopes.filter(value => value === GMAIL_READONLY_SCOPE).length === 1,
  "Repeated granted scopes become one immutable scope entry");

const beforeInvalid = calls.length;
for (const invalid of [null, {}, { ...input(), accessToken: "" }, { ...input(), accessToken: "token\r\nInjected: value" },
  { ...input(), accessToken: "t".repeat(32769) }, { ...input(), verifiedPrincipal: null },
  { ...input(), verifiedPrincipal: { issuer: "accounts.google.com", subject } },
  { ...input(), verifiedPrincipal: { issuer: "https://accounts.google.com", subject: "" } },
  { ...input(), verifiedPrincipal: { issuer: "https://accounts.google.com", subject: "subject\n" } },
  { ...input(), scopes: null }, { ...input(), scopes: [1, GMAIL_READONLY_SCOPE] },
  { ...input(), scopes: [GMAIL_READONLY_SCOPE, "scope with whitespace"] },
  { ...input(), scopes: Array.from({ length: 101 }, () => GMAIL_READONLY_SCOPE) }]) {
  await rejectCode(verifyNativeGmailProfile(invalid as NativeGmailProfileInput, options()), "GMAIL_PROFILE_INPUT");
}
for (const scopes of [[], ["openid", "email"], ["https://www.googleapis.com/auth/gmail.modify"], ["https://www.googleapis.com/auth/youtube.readonly"]]) {
  await rejectCode(verifyNativeGmailProfile({ ...input(), scopes }, options()), "GMAIL_PROFILE_SCOPE_REQUIRED");
}
for (const invalidOptions of [{ ...options(), timeoutMs: 0 }, { ...options(), timeoutMs: 10001 }, { ...options(), timeoutMs: 1.1 },
  { ...options(), timeoutMs: NaN }, { ...options(), timeoutMs: "10" }, { ...options(), now: () => NaN },
  { ...options(), now: () => 0 }, { ...options(), now: () => 8_640_000_000_000_001 }, { ...options(), fetcher: "invalid" }]) {
  await rejectCode(verifyNativeGmailProfile(input(), invalidOptions as NativeGmailProfileOptions), "GMAIL_PROFILE_INPUT");
}
check(calls.length === beforeInvalid, "Invalid grants, missing actual read scope and invalid options make no request");

for (const payload of [null, [], true, "fixture-profile-content", {}, { ...baseProfile, emailAddress: undefined },
  ...["", " Brand@example.test", "brand@example.test ", "bränd@example.test", "brand..inbox@example.test", ".brand@example.test",
    "brand@localhost", "brand@-example.test", "brand@example..test", "a".repeat(65) + "@example.test"].map(emailAddress => ({ ...baseProfile, emailAddress })),
  ...[undefined, null, 1, "", "0", "01", "-1", "1.0", " 1", "1e3", "1".repeat(41)].map(historyId => ({ ...baseProfile, historyId })),
  ...[null, "0", -1, 0.5, Number.MAX_SAFE_INTEGER + 1].flatMap(total => [{ ...baseProfile, messagesTotal: total }, { ...baseProfile, threadsTotal: total }]),
  { ...baseProfile, extra: "fixture-profile-content" }, { ...baseProfile, error: "fixture-provider-secret" }]) {
  await rejectCode(verifyNativeGmailProfile(input(), options(() => response(JSON.stringify(payload)))), "GMAIL_PROFILE_INVALID");
}
await rejectCode(verifyNativeGmailProfile(input(), options(() => response("{fixture-profile-content"))), "GMAIL_PROFILE_INVALID");
await rejectCode(verifyNativeGmailProfile(input(), options(() => response(new Uint8Array([0xff, 0xfe])))), "GMAIL_PROFILE_INVALID");
await rejectCode(verifyNativeGmailProfile(input(), options(() => response(null))), "GMAIL_PROFILE_INVALID");
for (const [status, code] of [[401, "GMAIL_PROFILE_AUTHENTICATION_REQUIRED"], [403, "GMAIL_PROFILE_ACCESS_DENIED"],
  [429, "GMAIL_PROFILE_RATE_LIMITED"], [500, "GMAIL_PROFILE_UNAVAILABLE"], [302, "GMAIL_PROFILE_UNAVAILABLE"], [201, "GMAIL_PROFILE_UNAVAILABLE"]] as const) {
  await rejectCode(verifyNativeGmailProfile(input(), options(() => response("fixture-provider-secret", { status }))), code);
}
for (const url of ["https://attacker.example.test/profile", NATIVE_GMAIL_PROFILE_URL + "?mailbox=other", ""]) {
  await rejectCode(verifyNativeGmailProfile(input(), options(() => response(undefined, {}, url))), "GMAIL_PROFILE_UNAVAILABLE");
}
await rejectCode(verifyNativeGmailProfile(input(), options(() => {
  const redirected = response(); Object.defineProperty(redirected, "redirected", { value: true }); return redirected;
})), "GMAIL_PROFILE_UNAVAILABLE");
await rejectCode(verifyNativeGmailProfile(input(), options(() => { throw new Error(accessToken + " fixture-provider-secret"); })), "GMAIL_PROFILE_UNAVAILABLE");

let rejectedBodyCancelled = false;
await rejectCode(verifyNativeGmailProfile(input(), options(() => response(new ReadableStream({ cancel() { rejectedBodyCancelled = true; } }),
  {}, "https://attacker.example.test/profile"))), "GMAIL_PROFILE_UNAVAILABLE");
check(rejectedBodyCancelled, "Rejected endpoint responses cancel their unread bodies");
for (const contentLength of ["65537", "9007199254740993", "-1", "unknown", "1.2", "01"]) {
  let cancelled = false;
  await rejectCode(verifyNativeGmailProfile(input(), options(() => response(new ReadableStream({ cancel() { cancelled = true; } }),
    { headers: { "content-length": contentLength } }))), "GMAIL_PROFILE_INVALID");
  check(cancelled, "Invalid or oversized declared lengths cancel without reading");
}
const serialized = JSON.stringify(baseProfile), boundary = serialized + " ".repeat(65_536 - Buffer.byteLength(serialized));
check((await verifyNativeGmailProfile(input(), options(() => response(boundary)))).historyId === baseProfile.historyId,
  "The exact response-byte bound remains readable");
let oversizeCancelled = false, oversizedPulls = 0;
await rejectCode(verifyNativeGmailProfile(input(), options(() => response(new ReadableStream({
  pull(controller) { oversizedPulls++; controller.enqueue(new Uint8Array(32_769)); }, cancel() { oversizeCancelled = true; },
})))), "GMAIL_PROFILE_INVALID");
check(oversizeCancelled && oversizedPulls <= 3, "Streaming overflow cancels at the byte bound without draining the source");
await rejectCode(verifyNativeGmailProfile(input(), options(() => response(new ReadableStream({
  start(controller) { controller.error(new Error("fixture-provider-secret " + accessToken)); },
})))), "GMAIL_PROFILE_UNAVAILABLE");

let waitingSignal: AbortSignal | null = null;
const waitStart = Date.now();
await rejectCode(verifyNativeGmailProfile(input(), { now: () => now, timeoutMs: 15,
  fetcher: ((_url, init) => { waitingSignal = init!.signal!; return new Promise<Response>(() => undefined); }) as typeof fetch }), "GMAIL_PROFILE_TIMEOUT");
check(waitingSignal?.aborted && Date.now() - waitStart < 1500, "A fetcher ignoring abort still returns at the bounded deadline");
let stalledCancelled = false, stalledSignal: AbortSignal | null = null;
await rejectCode(verifyNativeGmailProfile(input(), { now: () => now, timeoutMs: 15,
  fetcher: (async (_url, init) => { stalledSignal = init!.signal!;
    return response(new ReadableStream({ cancel() { stalledCancelled = true; return new Promise<void>(() => undefined); } }));
  }) as typeof fetch }), "GMAIL_PROFILE_TIMEOUT");
check(stalledCancelled && stalledSignal?.aborted, "A stalled body is cancelled and a hanging cancel cannot prevent deadline return");

let finishFetch!: (value: Response) => void, lateCancelled = false;
await rejectCode(verifyNativeGmailProfile(input(), { now: () => now, timeoutMs: 15,
  fetcher: (() => new Promise<Response>(resolve => { finishFetch = resolve; })) as typeof fetch }), "GMAIL_PROFILE_TIMEOUT");
finishFetch(response(new ReadableStream({ cancel() { lateCancelled = true; } })));
await tick();
check(lateCancelled, "A response arriving after timeout is cancelled without producing late proof");

const mutableInput = input(), mutableOptions = options();
mutableOptions.fetcher = (async (url, init) => {
  calls.push({ url: String(url), init });
  mutableInput.accessToken = "fixture-mutated-access";
  mutableInput.verifiedPrincipal.issuer = "https://attacker.example.test" as "https://accounts.google.com";
  mutableInput.verifiedPrincipal.subject = "fixture-mutated-subject";
  mutableInput.scopes.splice(0, mutableInput.scopes.length, "email");
  mutableOptions.now = () => now + 86400000;
  mutableOptions.fetcher = (() => { throw new Error("Mutated fetcher must not run"); }) as typeof fetch;
  return response();
}) as typeof fetch;
const stable = await verifyNativeGmailProfile(mutableInput, mutableOptions);
check(stable.principal.issuer === "https://accounts.google.com" && stable.principal.subject === subject
  && stable.readProof.principalId === subject && stable.readProof.scopes.includes(GMAIL_READONLY_SCOPE)
  && stable.verifiedAt === new Date(now).toISOString() && new Headers(calls.at(-1)?.init?.headers).get("authorization") === `Bearer ${accessToken}`,
  "In-flight caller mutations cannot change the token, verified principal, granted scopes or captured clock");
check(calls.every(call => call.url === NATIVE_GMAIL_PROFILE_URL && call.init?.method === "GET" && !call.init.body),
  "Every observed transport operation is the single fixed profile GET; no POST or other provider endpoint exists");
console.log(`Native Gmail profile: ${checks} checks passed (synthetic transports only).`);
