import assert from "node:assert/strict";
import { GMAIL_READONLY_SCOPE, readGmailInbox, type GmailInboxBinding, type GmailInboxContinuation, type GmailInboxCursor, type GmailReadProof } from "../src/connectors/gmail-inbox-reader.js";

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

  // Batches are checkpoint/delta transactions at the caller. The reader never
  // exposes a cursor until every page and queued message has been completed.
  let continuation: GmailInboxContinuation | null = null, finishedCursor: GmailInboxCursor | null = null, run = 0;
  const allMessages = Array.from({ length: 123 }, (_, index) => ref(`mail-${index}`));
  const imported = new Set<string>(), listedOffsets: number[] = [], readIds: string[] = [];
  const pagedMailbox = provider(url => {
    if (url.pathname.endsWith("/profile")) return profile({ historyId: run === 0 ? "100" : "150" });
    if (url.pathname.endsWith("/messages")) {
      const offset = Number(url.searchParams.get("pageToken")?.replace("offset-", "") || 0), size = Number(url.searchParams.get("maxResults"));
      listedOffsets.push(offset);
      return json({ messages: allMessages.slice(offset, offset + size), ...(offset + size < allMessages.length ? { nextPageToken: `offset-${offset + size}` } : {}) });
    }
    const messageId = url.pathname.split("/").at(-1)!; readIds.push(messageId); return json(message(messageId, { historyId: "150" }));
  });
  for (; run < 150; run++) {
    const batch = await readGmailInbox({ ...input, continuation }, { now: () => now + run * 1000, limits: { maxMessages: 7, pageSize: 7, maxRequests: 4 }, fetcher: pagedMailbox });
    for (const item of batch.items) imported.add(item.id);
    if (batch.cursor) { check(batch.coverage.complete && !batch.continuation, "Only the terminal batch promotes a cursor."); finishedCursor = batch.cursor; break; }
    check(!batch.coverage.complete && Boolean(batch.continuation), "A capped batch retains an internal continuation and cannot claim a complete mailbox.");
    continuation = batch.continuation;
    if (!continuation) break;
  }
  check(run > 1 && run < 150 && imported.size === 123 && readIds.length === 123, "Small request/message budgets eventually read every message beyond the initial 50-message window without restarting completed gets.");
  check(listedOffsets.filter(offset => offset === 0).length === 1 && new Set(listedOffsets).size === listedOffsets.length, "Pagination advances across invocations rather than replaying the first window.");
  check(finishedCursor?.historyId === "100", "A resumed snapshot preserves the original pre-enumeration history counter despite later profile counters.");
  check(continuation !== null && continuation.createdAt === now && continuation.expiresAt === now + 86_400_000, "Checkpoint expiry remains fixed at run creation rather than rolling forward with each batch.");
  check(!JSON.stringify(continuation).includes("Plain body") && !JSON.stringify(continuation).includes("A fixture subject"), "Internal continuation contains no message bodies or headers."); noSecrets(continuation);

  let finalPageLists = 0;
  const pendingProvider = provider(url => {
    if (url.pathname.endsWith("/profile")) return profile();
    if (url.pathname.endsWith("/messages")) { finalPageLists++; return json({ messages: [ref("pending-one"), ref("pending-two")] }); }
    return json(message(url.pathname.split("/").at(-1)!));
  });
  const pendingFirst = await readGmailInbox(input, { now: () => now, limits: { maxRequests: 2 }, fetcher: pendingProvider });
  check(pendingFirst.errorCode === "request_limit" && pendingFirst.continuation?.enumerationDone && pendingFirst.continuation.pendingMessages.length === 2 && !pendingFirst.cursor,
    "Exhausting requests after the final list page retains all unfinished gets and no cursor.");
  const pendingSecond = await readGmailInbox({ ...input, continuation: pendingFirst.continuation }, { now: () => now, limits: { maxRequests: 2 }, fetcher: pendingProvider });
  const pendingLast = await readGmailInbox({ ...input, continuation: pendingSecond.continuation }, { now: () => now, limits: { maxRequests: 2 }, fetcher: pendingProvider });
  check(pendingSecond.items.length === 1 && pendingLast.items.length === 1 && pendingLast.coverage.complete && pendingLast.cursor?.historyId === "100" && finalPageLists === 1,
    "Pending gets drain over later batches without relisting the already final page.");
  const checkpoint = structuredClone(pendingFirst.continuation!);

  let historyContinuation: GmailInboxContinuation | null = null, historyComplete: GmailInboxCursor | null = null;
  const historyCache = new Map<string, unknown>(), historyLabels: string[] = [], historyStarts: string[] = [];
  const continuedHistoryProvider = provider(url => {
    if (url.pathname.endsWith("/profile")) return profile({ historyId: "110" });
    if (url.pathname.endsWith("/history")) {
      historyStarts.push(url.searchParams.get("startHistoryId")!);
      if (!url.searchParams.has("pageToken")) return json({ historyId: "110", history: [{ id: "101", messagesAdded: [{ message: ref("history-one") }] }], nextPageToken: "history-two" });
      if (url.searchParams.get("pageToken") === "history-two") return json({ historyId: "110", history: [{ id: "102", messagesAdded: [{ message: ref("history-two") }], labelsAdded: [{ message: ref("history-one"), labelIds: ["STARRED"] }] }], nextPageToken: "history-three" });
      return json({ historyId: "110", history: [{ id: "103", messagesDeleted: [{ message: ref("history-one") }], labelsRemoved: [{ message: ref("history-two"), labelIds: ["UNREAD"] }] }] });
    }
    return json(message(url.pathname.split("/").at(-1)!, { historyId: "110", labelIds: ["INBOX"] }));
  });
  for (let batchIndex = 0; batchIndex < 20; batchIndex++) {
    const batch = await readGmailInbox({ ...input, cursor, continuation: historyContinuation }, { now: () => now, limits: { maxMessages: 1, maxHistoryEvents: 2, maxRequests: 3 }, fetcher: continuedHistoryProvider });
    for (const item of batch.items) historyCache.set(item.id, item);
    for (const messageId of batch.deletedMessageIds) historyCache.delete(messageId);
    for (const change of batch.labelChanges) historyLabels.push(...change.added, ...change.removed);
    check(!batch.items.some(item => batch.deletedMessageIds.includes(item.id)), "Every batch has disjoint current upserts and final deletions.");
    if (batch.cursor) { historyComplete = batch.cursor; break; }
    historyContinuation = batch.continuation; if (!historyContinuation) break;
  }
  check(historyStarts.length === 3 && historyStarts.every(start => start === "90") && historyComplete?.historyId === "110", "History resumes every page from the original start and promotes only the final response counter after queued work drains.");
  check(historyCache.size === 1 && historyCache.has("history-two") && historyLabels.includes("STARRED") && historyLabels.includes("UNREAD"), "Cross-batch additions, labels and later deletion retain event order without resurrecting deleted mail.");
  const finalHistoryPending = await readGmailInbox({ ...input, cursor }, { now: () => now, limits: { maxRequests: 2 }, fetcher: provider(url => url.pathname.endsWith("/profile") ? profile()
    : json({ historyId: "110", history: [{ id: "105", messagesAdded: [{ message: ref("history-final-pending") }] }] })) });
  check(!finalHistoryPending.cursor && finalHistoryPending.continuation?.enumerationDone && finalHistoryPending.continuation.latestHistoryId === "110", "A final history response counter is checkpointed while its final message read is still pending.");
  const finalHistoryDrained = await readGmailInbox({ ...input, continuation: finalHistoryPending.continuation }, { now: () => now, fetcher: provider(url => url.pathname.endsWith("/profile") ? profile({ historyId: "120" })
    : json(message("history-final-pending", { historyId: "120" }))) });
  check(finalHistoryDrained.cursor?.historyId === "110" && finalHistoryDrained.items[0].historyId === "120", "A later profile/current message counter cannot replace the saved final history response counter.");

  for (const changed of [{ tenantId: "foreign-brand" }, { connectionId: "foreign-account" }, { principalId: "foreign-principal" }, { mailboxEmail: "foreign@example.com" }, { revision: "foreign-revision" }]) {
    const result = await readGmailInbox({ ...input, continuation: { ...checkpoint, ...changed } }, { now: () => now, fetcher: forbidden });
    check(result.errorCode === "continuation_mismatch" && !result.continuation && !result.items.length && calls === 0, "Every continuation binding field must match before transport.");
  }
  const staleContinuation = await readGmailInbox({ ...input, binding: { ...binding, revision: "reconnected-revision" }, continuation: checkpoint }, { now: () => now, fetcher: forbidden });
  check(staleContinuation.errorCode === "continuation_mismatch" && !staleContinuation.continuation && calls === 0, "Reconnect revisions cannot consume an earlier grant's checkpoint.");
  const expiredContinuation = await readGmailInbox({ ...input, continuation: checkpoint }, { now: () => checkpoint.expiresAt, fetcher: forbidden });
  check(expiredContinuation.errorCode === "continuation_expired" && !expiredContinuation.continuation && !expiredContinuation.cursor && calls === 0, "Expired checkpoints fail closed without a reset-loop or provider read.");
  const noScopeResume = await readGmailInbox({ ...input, continuation: checkpoint, proof: { ...proof, scopes: [] } }, { now: () => now, fetcher: forbidden });
  const wrongMailboxResume = await readGmailInbox({ ...input, continuation: checkpoint }, { now: () => now, fetcher: provider(() => profile({ emailAddress: "foreign@example.com" })) });
  check(noScopeResume.errorCode === "scope_required" && !noScopeResume.continuation && wrongMailboxResume.errorCode === "mailbox_mismatch" && !wrongMailboxResume.continuation,
    "Every resume rechecks trusted scopes and the live token's mailbox before retaining progress.");
  for (const malformed of [
    { ...checkpoint, version: 2 }, { ...checkpoint, baselineHistoryId: "not-history" }, { ...checkpoint, credential: secret },
    { ...checkpoint, pendingMessages: [ref("https://evil.example/steal")] }, { ...checkpoint, pendingMessages: [ref("duplicate"), ref("duplicate")] },
    { ...checkpoint, pendingMessages: Array.from({ length: 501 }, (_, index) => ref(`overflow-${index}`)) },
    { ...checkpoint, pendingHistory: Array.from({ length: 2001 }, () => ({ kind: "record", historyId: "100" })) },
    { ...checkpoint, pages: 257 }, { ...checkpoint, batches: 4097 }, { ...checkpoint, expiresAt: checkpoint.expiresAt + 1 },
    { ...checkpoint, enumerationDone: false, nextPageToken: null }, { ...checkpoint, pageTokenDigests: ["not-a-digest"] },
  ]) {
    const result = await readGmailInbox({ ...input, continuation: malformed as GmailInboxContinuation }, { now: () => now, fetcher: forbidden });
    check(result.errorCode === "invalid_continuation" && !result.continuation && !result.items.length && calls === 0, "Malformed/oversized continuation fields are rejected before transport and never echoed."); noSecrets(result);
  }
  const wrongModeResume = await readGmailInbox({ ...input, mode: "history", continuation: checkpoint }, { now: () => now, fetcher: forbidden });
  check(wrongModeResume.errorCode === "continuation_mismatch" && !wrongModeResume.continuation && calls === 0, "Snapshot checkpoints cannot be reinterpreted as history checkpoints.");
  const mutableCheckpoint = structuredClone(checkpoint), resumedIds: string[] = [];
  const immutableResume = await readGmailInbox({ ...input, continuation: mutableCheckpoint }, { now: () => now, fetcher: provider(url => {
    if (url.pathname.endsWith("/profile")) { mutableCheckpoint.pendingMessages[0].id = "foreign-mutated-id"; mutableCheckpoint.baselineHistoryId = "99999"; mutableCheckpoint.pageTokenDigests.push("not-a-digest"); return profile(); }
    const messageId = url.pathname.split("/").at(-1)!; resumedIds.push(messageId); return json(message(messageId));
  }) });
  check(immutableResume.cursor?.historyId === "100" && resumedIds.join(",") === "pending-one,pending-two", "Nested checkpoint arrays and original baseline are copied before a pending profile request.");
  const clockMutableCheckpoint = structuredClone(checkpoint);
  const clockImmutableResume = await readGmailInbox({ ...input, continuation: clockMutableCheckpoint }, { now: () => {
    clockMutableCheckpoint.baselineHistoryId = "99999"; clockMutableCheckpoint.pendingMessages[0].id = "clock-mutated-id"; return now;
  }, fetcher: pendingProvider });
  check(clockImmutableResume.cursor?.historyId === "100" && clockImmutableResume.items[0]?.id === "pending-one", "Checkpoint identity, nested work and baseline are copied before even an injected clock callback.");
  const longLabels = Array.from({ length: 200 }, (_, index) => `label-${String(index).padStart(3, "0")}-${"x".repeat(190)}`);
  const oversizedState = { ...historyContinuation!, pendingHistory: Array.from({ length: 30 }, () => ({ kind: "label", historyId: "103", id: "large-state", threadId: "thread-large-state", added: longLabels, removed: [] })) };
  const oversizedCheckpoint = await readGmailInbox({ ...input, continuation: oversizedState as GmailInboxContinuation }, { now: () => now, fetcher: forbidden });
  check(oversizedCheckpoint.errorCode === "invalid_continuation" && !oversizedCheckpoint.continuation && calls === 0, "The serialized checkpoint byte cap is enforced even when individual arrays fit their limits.");

  const repeatedAcrossCalls = await readGmailInbox(input, { now: () => now, limits: { maxMessagePages: 1 }, fetcher: provider(url => url.pathname.endsWith("/profile") ? profile() : json({ messages: [], nextPageToken: "repeated-across-calls" })) });
  const repeatedResume = await readGmailInbox({ ...input, continuation: repeatedAcrossCalls.continuation }, { now: () => now, fetcher: provider(url => url.pathname.endsWith("/profile") ? profile() : json({ messages: [], nextPageToken: "repeated-across-calls" })) });
  check(repeatedResume.errorCode === "invalid_response" && !repeatedResume.continuation && !repeatedResume.cursor, "Repeated opaque page tokens are detected across calls, not only inside one batch.");
  const historyBefore404 = await readGmailInbox({ ...input, cursor }, { now: () => now, limits: { maxHistoryPages: 1 }, fetcher: provider(url => url.pathname.endsWith("/profile") ? profile() : json({ historyId: "100", history: [], nextPageToken: "expires-later" })) });
  const historyAfter404 = await readGmailInbox({ ...input, continuation: historyBefore404.continuation }, { now: () => now, fetcher: provider(url => url.pathname.endsWith("/profile") ? profile() : json({ error: privateError }, 404)) });
  check(historyAfter404.resyncNeeded && historyAfter404.errorCode === "history_resync_required" && !historyAfter404.continuation && !historyAfter404.items.length,
    "A later history-page 404 discards the checkpoint and requires a separate bounded resync."); noSecrets(historyAfter404);
  let pausedRequests = 0;
  const maximumPages = { ...structuredClone(repeatedAcrossCalls.continuation!), pages: 256 };
  const paused = await readGmailInbox({ ...input, continuation: maximumPages }, { now: () => now, fetcher: provider(url => { pausedRequests++; assert.ok(url.pathname.endsWith("/profile")); return profile(); }) });
  check(pausedRequests === 1 && paused.continuation?.paused && paused.coverage.reasons.includes("continuation_limit") && !paused.coverage.complete && !paused.cursor,
    "The hard run-page bound pauses explicitly without restarting at page one or claiming success.");
  const excessiveHistory = await readGmailInbox({ ...input, cursor }, { now: () => now, fetcher: provider(url => url.pathname.endsWith("/profile") ? profile({ historyId: "1000" })
    : json({ historyId: "1000", history: Array.from({ length: 500 }, (_, index) => ({ id: String(101 + index), messagesAdded: Array.from({ length: 4 }, (_, item) => ({ message: ref(`large-${index}-${item}`) })) })), nextPageToken: "must-not-skip" })) });
  check(excessiveHistory.errorCode === "continuation_limit" && excessiveHistory.continuation?.pages === 0 && excessiveHistory.continuation.nextPageToken === null && excessiveHistory.continuation.paused && !excessiveHistory.cursor,
    "A single history page exceeding normalized queue capacity pauses before advancing its page token.");
  console.log(JSON.stringify({ ok: true, suite: "gmail-inbox-reader", checks, readOnly: true, noLiveCalls: true, verifiedMailbox: true, completeCursorOnly: true, boundedPreviews: true, historyDeletionAndLabels: true }));
} finally { globalThis.fetch = originalFetch; }
