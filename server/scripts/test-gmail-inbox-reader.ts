import assert from "node:assert/strict";
import { GMAIL_READONLY_SCOPE, readGmailInbox, type GmailInboxBinding, type GmailInboxCursor, type GmailReadProof } from "../src/connectors/gmail-inbox-reader.js";

// Read transport fixtures only. No connection store, provider grant, token
// refresh, persistence, or real network request is used.
const binding: GmailInboxBinding = { tenantId: "hot-flash-docs", connectionId: "fixture-gmail-a", principalId: "fixture-google-subject-a", mailboxEmail: "fixture@example.com", revision: "fixture-revision-a" };
const proof: GmailReadProof = { verified: true, principalId: binding.principalId, mailboxEmail: binding.mailboxEmail, scopes: [GMAIL_READONLY_SCOPE] };
const secret = "fixture-access-token-NEVER-RETURN", privateError = "fixture-private-provider-message-NEVER-RETURN";
const input = { binding, proof, accessToken: secret };
const cursor: GmailInboxCursor = { ...binding, historyId: "90" };
const now = 1795980000000;
let checks = 0;
const check = (condition: unknown, message: string) => { assert.ok(condition, message); checks++; };
const json = (value: unknown, status = 200, headers: HeadersInit = {}) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", ...headers } });
const profile = (extra: Record<string, unknown> = {}) => json({ emailAddress: binding.mailboxEmail, historyId: "100", ...extra });
const ref = (id: string, threadId = `thread-${id}`) => ({ id, threadId });
const part = (value = "Plain body", extra: Record<string, unknown> = {}) => ({ mimeType: "text/plain", filename: "", headers: [], body: { size: Buffer.byteLength(value), data: Buffer.from(value).toString("base64url") }, ...extra });
function message(id: string, extra: Record<string, unknown> = {}) {
  return { ...ref(id), historyId: "100", internalDate: "1795979900000", labelIds: ["INBOX", "UNREAD"], snippet: "Provider snippet", payload: { ...part("Plain body"), headers: [{ name: "Subject", value: "A fixture subject" }, { name: "From", value: "Fixture Author <author@example.com>" }, { name: "To", value: binding.mailboxEmail }] }, ...extra };
}
function provider(handler: (url: URL, options?: RequestInit) => Response | Promise<Response>, seen: URL[] = []): typeof fetch {
  return (async (resource, options) => {
    const url = new URL(String(resource)); seen.push(url);
    assert.equal(url.origin, "https://gmail.googleapis.com");
    assert.ok(/^\/gmail\/v1\/users\/me\/(profile|history|messages(?:\/[a-zA-Z0-9_-]{1,200})?)$/u.test(url.pathname));
    assert.equal(options?.method, "GET"); assert.equal(options?.body, undefined); assert.equal(options?.redirect, "error");
    assert.equal(new Headers(options?.headers).get("Authorization"), `Bearer ${secret}`);
    assert.equal(url.searchParams.has("access_token"), false); assert.equal(url.searchParams.has("key"), false);
    if (/\/messages\//u.test(url.pathname)) assert.equal(url.searchParams.get("format"), "full");
    return handler(url, options);
  }) as typeof fetch;
}
function noSecrets(value: unknown) {
  const output = JSON.stringify(value); check(!output.includes(secret) && !output.includes(privateError), "No token, raw provider diagnostic, or thrown fetch text may escape.");
}
const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => { throw new Error("Real network is forbidden in Gmail reader tests."); }) as typeof fetch;
try {
  let calls = 0;
  const forbidden = (async () => { calls++; throw new Error("must_not_fetch"); }) as typeof fetch;
  const missingScope = await readGmailInbox({ ...input, proof: { ...proof, scopes: ["https://www.googleapis.com/auth/gmail.metadata"] } }, { fetcher: forbidden });
  check(missingScope.failed && missingScope.errorCode === "scope_required" && !missingScope.items.length && calls === 0, "Metadata-only proof must not authorize body reading.");
  const notVerified = await readGmailInbox({ ...input, proof: { ...proof, verified: false } as unknown as GmailReadProof }, { fetcher: forbidden });
  const wrongPrincipal = await readGmailInbox({ ...input, proof: { ...proof, principalId: "another-principal" } }, { fetcher: forbidden });
  check(notVerified.failed && wrongPrincipal.failed && calls === 0, "A trusted verified principal proof is mandatory.");
  for (const changed of [{ tenantId: "another-brand" }, { connectionId: "another-account" }, { principalId: "another-principal" }, { revision: "another-revision" }, { mailboxEmail: "another@example.com" }]) {
    const result = await readGmailInbox({ ...input, cursor: { ...cursor, ...changed } }, { fetcher: forbidden });
    check(result.errorCode === "cursor_mismatch" && calls === 0 && !result.cursor, "Every cursor boundary must match the verified account binding.");
  }
  const currentFalse = await readGmailInbox(input, { fetcher: forbidden, isBindingCurrent: () => false });
  check(currentFalse.errorCode === "binding_changed" && !currentFalse.binding && !currentFalse.items.length && calls === 0, "A stale authorization cannot be used even for profile lookup.");
  const missingTenant = await readGmailInbox({ ...input, binding: { ...binding, tenantId: undefined } as unknown as GmailInboxBinding }, { fetcher: forbidden });
  const missingToken = await readGmailInbox({ ...input, accessToken: "" }, { fetcher: forbidden });
  check(missingTenant.errorCode === "invalid_input" && missingToken.errorCode === "invalid_input" && calls === 0, "Runtime input checks cannot coerce absent tenant IDs or empty credentials into a request.");

  const seen: URL[] = [];
  const complete = await readGmailInbox(input, { now: () => now, fetcher: provider(url => {
    if (url.pathname.endsWith("/profile")) return profile();
    if (url.pathname.endsWith("/messages")) return json(url.searchParams.has("pageToken") ? { messages: [ref("one"), ref("two")] } : { messages: [ref("one")], nextPageToken: "next-page", next: "https://evil.example/steal" });
    return json(message(url.pathname.split("/").at(-1)!));
  }, seen) });
  check(!complete.failed && complete.coverage.complete && complete.coverage.requests === 5 && complete.items.length === 2, "All snapshot pages and deduplicated message resources are read.");
  check(complete.cursor?.historyId === "100" && complete.cursor.tenantId === binding.tenantId && complete.cursor.principalId === binding.principalId, "Snapshot cursor is bound to its verified principal and the initial profile counter.");
  check(complete.items.every(item => item.sourceId.startsWith(`gmail:${binding.connectionId}:`)), "Source identity includes its account connection.");
  check(complete.coverage.fullBodies === false && complete.items[0].bodyState === "plain", "Results are explicitly text previews, never complete mail archives."); noSecrets(complete);

  const raceCursor = await readGmailInbox(input, { fetcher: provider(url => url.pathname.endsWith("/profile") ? profile()
    : url.pathname.endsWith("/messages") ? json({ messages: [ref("race")] }) : json(message("race", { historyId: "105" }))) });
  check(raceCursor.cursor?.historyId === "100", "An arrival during snapshot enumeration must be replayed by history, not skipped with a later message counter.");

  const mutableInput = { binding: { ...binding }, proof: { ...proof, scopes: [...proof.scopes] }, accessToken: secret, cursor: { ...cursor } };
  const mutationSeen: string[] = [];
  const mutableOptions = { limits: { maxMessages: 50 }, isBindingCurrent: (_value: GmailInboxBinding) => true,
    fetcher: provider(url => {
      mutationSeen.push(url.pathname);
      if (url.pathname.endsWith("/profile")) {
        mutableInput.accessToken = "fixture-another-account-token-NEVER-USE";
        mutableInput.cursor.historyId = "99"; mutableInput.cursor.mailboxEmail = "other@example.com";
        mutableInput.binding.tenantId = "another-brand"; mutableInput.binding.connectionId = "another-account";
        mutableInput.binding.principalId = "another-principal"; mutableInput.binding.mailboxEmail = "other@example.com"; mutableInput.binding.revision = "another-revision";
        mutableInput.proof.principalId = "another-principal"; mutableInput.proof.mailboxEmail = "other@example.com"; mutableInput.proof.scopes.length = 0;
        mutableOptions.limits.maxMessages = 1; mutableOptions.fetcher = forbidden; mutableOptions.isBindingCurrent = () => false;
        return profile();
      }
      if (url.pathname.endsWith("/history")) {
        assert.equal(url.searchParams.get("startHistoryId"), "90", "A pending profile lookup cannot allow cursor90 to become99.");
        return json({ historyId: "100", history: [{ id: "95", messagesAdded: [{ message: ref("first") }, { message: ref("second") }] }] });
      }
      return json(message(url.pathname.split("/").at(-1)!));
    }) };
  const immutableRead = await readGmailInbox(mutableInput, mutableOptions);
  check(!immutableRead.failed && immutableRead.items.length === 2 && immutableRead.cursor?.historyId === "100", "Caller mutation during an await cannot replace token, copied cursor, limits or injected transport.");
  check(immutableRead.binding?.tenantId === binding.tenantId && immutableRead.binding.connectionId === binding.connectionId
    && immutableRead.binding.principalId === binding.principalId && immutableRead.binding.mailboxEmail === binding.mailboxEmail && immutableRead.binding.revision === binding.revision,
    "Returned messages remain attached to the original copied binding and verified proof.");
  check(mutationSeen.length === 4 && immutableRead.items.every(item => item.sourceId.startsWith(`gmail:${binding.connectionId}:`)), "Every message request uses the original credential and account identity.");
  noSecrets(immutableRead);

  const mailboxMismatch = await readGmailInbox(input, { fetcher: provider(() => profile({ emailAddress: "other@example.com" })) });
  check(mailboxMismatch.errorCode === "mailbox_mismatch" && !mailboxMismatch.binding && !mailboxMismatch.items.length, "The live token must resolve to the verified mailbox.");
  const resourceMismatch = await readGmailInbox(input, { fetcher: provider(url => url.pathname.endsWith("/profile") ? profile()
    : url.pathname.endsWith("/messages") ? json({ messages: [ref("one"), ref("two")] }) : json(message(url.pathname.endsWith("/one") ? "one" : "another-message"))) });
  check(resourceMismatch.errorCode === "cross_resource" && !resourceMismatch.items.length && !resourceMismatch.cursor, "A foreign message discards earlier messages from the same batch.");
  const threadMismatch = await readGmailInbox(input, { fetcher: provider(url => url.pathname.endsWith("/profile") ? profile()
    : url.pathname.endsWith("/messages") ? json({ messages: [ref("one")] }) : json(message("one", { threadId: "different-thread" }))) });
  check(threadMismatch.errorCode === "cross_resource" && !threadMismatch.items.length, "Message responses must bind to the enumerated thread as well as ID.");

  const historySeen: URL[] = [];
  const history = await readGmailInbox({ ...input, cursor }, { fetcher: provider(url => {
    if (url.pathname.endsWith("/profile")) return profile();
    if (url.pathname.endsWith("/history")) {
      assert.equal(url.searchParams.get("startHistoryId"), "90");
      return json(url.searchParams.has("pageToken") ? { historyId: "110", history: [{ id: "105", labelsRemoved: [{ message: ref("one"), labelIds: ["UNREAD"] }], messagesDeleted: [{ message: ref("gone") }] }] }
        : { historyId: "103", history: [{ id: "102", messagesAdded: [{ message: ref("one") }], labelsAdded: [{ message: ref("one"), labelIds: ["STARRED"] }] }], nextPageToken: "history-next" });
    }
    return json(message("one", { historyId: "110", labelIds: ["INBOX", "STARRED"] }));
  }, historySeen) });
  check(!history.failed && history.cursor?.historyId === "110" && history.items.length === 1, "A history cursor advances only after the final history page and every required message read.");
  check(history.deletedMessageIds.includes("gone") && history.labelChanges.length === 2 && history.items[0].labels.includes("STARRED"), "Deletions, label additions/removals and current label snapshots are returned without writes.");
  const expiredHistory = await readGmailInbox({ ...input, cursor }, { fetcher: provider(url => url.pathname.endsWith("/profile") ? profile() : json({ error: privateError }, 404)) });
  check(expiredHistory.resyncNeeded && expiredHistory.errorCode === "history_resync_required" && !expiredHistory.cursor && !expiredHistory.items.length, "Expired history requests require a separate bounded resync and do not silently advance or read all mail."); noSecrets(expiredHistory);
  const historyConflict = await readGmailInbox({ ...input, cursor }, { fetcher: provider(url => url.pathname.endsWith("/profile") ? profile() : json({ historyId: "104", history: [{ id: "101", messagesAdded: [{ message: ref("one") }] }, { id: "102", labelsAdded: [{ message: ref("one", "foreign-thread"), labelIds: ["UNREAD"] }] }] })) });
  check(historyConflict.errorCode === "cross_resource" && !historyConflict.items.length, "Conflicting history references cannot merge into a different thread.");

  const caps = await readGmailInbox(input, { limits: { maxMessagePages: 1 }, fetcher: provider(url => url.pathname.endsWith("/profile") ? profile()
    : url.pathname.endsWith("/messages") ? json({ messages: [ref("one")], nextPageToken: "more" }) : json(message("one"))) });
  check(!caps.failed && caps.coverage.truncated && !caps.coverage.complete && caps.items.length === 1 && !caps.cursor, "A capped page retains validated previews but never a success cursor.");
  const messageCap = await readGmailInbox(input, { limits: { maxMessages: 1 }, fetcher: provider(url => url.pathname.endsWith("/profile") ? profile()
    : url.pathname.endsWith("/messages") ? json({ messages: [ref("one"), ref("two")] }) : json(message("one"))) });
  check(messageCap.coverage.truncated && messageCap.items.length === 1 && !messageCap.cursor, "A message cap cannot falsely complete a provider page.");
  const requestCap = await readGmailInbox(input, { limits: { maxRequests: 2 }, fetcher: provider(url => url.pathname.endsWith("/profile") ? profile() : json({ messages: [ref("one")] })) });
  check(requestCap.errorCode === "request_limit" && requestCap.coverage.requests === 2 && !requestCap.cursor, "The request cap includes profile validation and message reads.");
  const historyCap = await readGmailInbox({ ...input, cursor }, { limits: { maxHistoryEvents: 1 }, fetcher: provider(url => url.pathname.endsWith("/profile") ? profile() : json({ historyId: "103", history: [{ id: "102", messagesAdded: [{ message: ref("one") }] }] })) });
  check(historyCap.coverage.truncated && !historyCap.cursor, "History event limits cannot advance a cursor past unprocessed changes.");
  const historyPages = await readGmailInbox({ ...input, cursor }, { limits: { maxHistoryPages: 1 }, fetcher: provider(url => url.pathname.endsWith("/profile") ? profile() : json({ historyId: "103", history: [], nextPageToken: "more-history" })) });
  check(historyPages.coverage.truncated && !historyPages.coverage.complete && !historyPages.cursor, "Even an empty capped history page cannot manufacture a final cursor.");
  const repeatedPage = await readGmailInbox(input, { fetcher: provider(url => url.pathname.endsWith("/profile") ? profile() : json({ messages: [], nextPageToken: "same-token" })) });
  check(repeatedPage.errorCode === "invalid_response" && !repeatedPage.cursor, "Repeated opaque page tokens cannot loop indefinitely.");
  const regressiveHistory = await readGmailInbox({ ...input, cursor }, { fetcher: provider(url => url.pathname.endsWith("/profile") ? profile() : json({ historyId: "99", history: [] })) });
  check(regressiveHistory.errorCode === "invalid_response" && !regressiveHistory.cursor, "A history response cannot move behind the already verified profile counter.");

  const bodyFixture = await readGmailInbox(input, { limits: { maxBodyChars: 12 }, fetcher: provider(url => url.pathname.endsWith("/profile") ? profile()
    : url.pathname.endsWith("/messages") ? json({ messages: [ref("mime")] }) : json(message("mime", { payload: { mimeType: "multipart/mixed", headers: [{ name: "Subject", value: "=?UTF-8?B?" + Buffer.from("Hello 👋").toString("base64") + "?=" }, { name: "From", value: "Author\r\nInjected\u0000\u202e" }], parts: [part("HTML MUST NOT APPEAR", { mimeType: "text/html" }), part("ATTACHMENT MUST NOT APPEAR", { filename: "attached.txt" }), part("Plain body with extra content")] } }))) });
  check(bodyFixture.items[0].subject === "Hello 👋" && bodyFixture.items[0].headers.from === "Author Injected", "MIME encoded headers decode to bounded control-free text.");
  check(bodyFixture.items[0].body === "Plain body w" && bodyFixture.items[0].bodyTruncated && bodyFixture.coverage.bodyPreviewsTruncated === 1, "Only inline plain text is previewed, and body clipping is explicit.");
  check(Boolean(bodyFixture.cursor) && bodyFixture.coverage.fullBodies === false, "Preview clipping does not permanently stall otherwise complete history enumeration.");
  const htmlOnly = await readGmailInbox(input, { fetcher: provider(url => url.pathname.endsWith("/profile") ? profile()
    : url.pathname.endsWith("/messages") ? json({ messages: [ref("html")] }) : json(message("html", { payload: { ...part("<script>DO NOT RENDER</script>", { mimeType: "text/html" }), headers: [] }, snippet: "Plain provider snippet" }))) });
  check(htmlOnly.items[0].body === "Plain provider snippet" && htmlOnly.items[0].bodyState === "snippet", "HTML-only messages use a plain snippet without decoding or rendering HTML.");

  for (const malformed of [{ messages: [{ id: "https://evil.example/steal", threadId: "thread" }] }, { messages: "not-an-array" }, { messages: [], nextPageToken: 123 }]) {
    const result = await readGmailInbox(input, { fetcher: provider(url => url.pathname.endsWith("/profile") ? profile() : json(malformed)) });
    check(result.errorCode === "invalid_response" && !result.items.length && !result.cursor, "Malformed references and pagination fields fail closed.");
  }
  const oversized = await readGmailInbox(input, { limits: { maxResponseBytes: 80 }, fetcher: provider(() => json({ emailAddress: binding.mailboxEmail, historyId: "100", huge: "x".repeat(200) })) });
  check(oversized.errorCode === "invalid_response" && !oversized.items.length, "Streaming byte limits are enforced without trusting Content-Length.");
  const invalidBody = await readGmailInbox(input, { fetcher: provider(url => url.pathname.endsWith("/profile") ? profile()
    : url.pathname.endsWith("/messages") ? json({ messages: [ref("one")] }) : json(message("one", { payload: { mimeType: "text/plain", headers: [], body: { data: "invalid%base64" } } }))) });
  check(invalidBody.errorCode === "invalid_response" && !invalidBody.items.length, "Invalid MIME base64 is not silently decoded.");
  const missingMessage = await readGmailInbox(input, { fetcher: provider(url => url.pathname.endsWith("/profile") ? profile()
    : url.pathname.endsWith("/messages") ? json({ messages: [ref("gone")] }) : json({}, 404)) });
  check(!missingMessage.failed && missingMessage.deletedMessageIds.includes("gone") && Boolean(missingMessage.cursor), "Concurrent deletion of a listed message is returned as a deletion, not invented message content.");

  let current = true;
  const staleAfterRead = await readGmailInbox(input, { isBindingCurrent: () => current, fetcher: provider(url => {
    if (url.pathname.endsWith("/profile")) return profile();
    if (url.pathname.endsWith("/messages")) return json({ messages: [ref("one"), ref("two")] });
    if (url.pathname.endsWith("/two")) current = false;
    return json(message(url.pathname.split("/").at(-1)!));
  }) });
  check(staleAfterRead.errorCode === "binding_changed" && !staleAfterRead.items.length && !staleAfterRead.cursor && !staleAfterRead.binding, "An account switch during any await discards all previously read mail.");
  const timeoutBody = await readGmailInbox(input, { limits: { requestTimeoutMs: 10 }, fetcher: provider(() => new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{"emailAddress":')); } }))) });
  check(timeoutBody.errorCode === "timeout" && !timeoutBody.cursor, "Timeout remains active while reading a stalled response body.");
  const wallTime = await readGmailInbox(input, { now: () => now, limits: { maxDurationMs: 10, requestTimeoutMs: 1000 }, fetcher: provider(() => new Promise(() => undefined)) });
  check(wallTime.errorCode === "timeout" && !wallTime.cursor, "A frozen injected clock or uncooperative fetch cannot defeat the independent monotonic total deadline.");
  for (const status of [401, 403, 429, 500]) { const result = await readGmailInbox(input, { fetcher: provider(() => json({ error: privateError, token: secret }, status)) }); noSecrets(result); check(result.failed && !result.cursor, "Provider failures never create success cursors."); }
  const thrown = await readGmailInbox(input, { fetcher: provider(() => { throw new Error(`${privateError}:${secret}`); }) }); noSecrets(thrown);
  const bindingExtras = await readGmailInbox({ ...input, binding: { ...binding, accidentalSecret: secret } as GmailInboxBinding }, { fetcher: provider(url => url.pathname.endsWith("/profile") ? profile() : json({ messages: [] })) }); noSecrets(bindingExtras);
  console.log(JSON.stringify({ ok: true, suite: "gmail-inbox-reader", checks, readOnly: true, noLiveCalls: true, verifiedMailbox: true, completeCursorOnly: true, boundedPreviews: true, historyDeletionAndLabels: true }));
} finally { globalThis.fetch = originalFetch; }
