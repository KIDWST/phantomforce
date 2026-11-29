/* Gmail read transport only. No persistence, OAuth refresh, draft/send, labels,
   or mailbox writes. Authorization proof MUST come from a trusted internal
   verifier; never construct this input directly from an HTTP request body.

   Official contracts: developers.google.com/workspace/gmail/api/reference/rest/v1/
   users/getProfile, users.messages/list, users.messages/get, users.history/list.
   A caller may commit a cursor only atomically with its successfully stored
   results. Snapshot cursors precede enumeration, so concurrent arrivals are
   replayed by the next history read rather than silently skipped. */
export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export type GmailInboxBinding = { tenantId: string; connectionId: string; principalId: string; mailboxEmail: string; revision: string };
/** Trusted verifier output, not a user-supplied scope assertion. */
export type GmailReadProof = { verified: true; principalId: string; mailboxEmail: string; scopes: string[] };
export type GmailInboxCursor = GmailInboxBinding & { historyId: string };
export type GmailInboxItem = {
  id: string; sourceId: string; threadId: string; historyId: string; mailboxEmail: string;
  subject: string; body: string; bodyState: "plain" | "snippet" | "unavailable"; bodyTruncated: boolean;
  headers: { from: string; to: string; cc: string; replyTo: string; date: string; messageId: string; inReplyTo: string };
  labels: string[]; occurredAt: string;
};
export type GmailInboxLabelChange = { messageId: string; threadId: string; historyId: string; added: string[]; removed: string[] };
export type GmailInboxLimits = {
  maxMessagePages: number; maxHistoryPages: number; maxMessages: number; maxRequests: number; pageSize: number;
  maxDurationMs: number; requestTimeoutMs: number; maxResponseBytes: number; maxBodyChars: number; maxHeaderChars: number;
  maxMimeParts: number; maxMimeDepth: number; maxHistoryEvents: number;
};
export type GmailInboxResult = {
  failed: boolean; errorCode: GmailReaderCode | null; binding: GmailInboxBinding | null; items: GmailInboxItem[];
  deletedMessageIds: string[]; labelChanges: GmailInboxLabelChange[]; cursor: GmailInboxCursor | null; resyncNeeded: boolean;
  coverage: { mode: "snapshot" | "history"; complete: boolean; truncated: boolean; reasons: string[]; pages: number; requests: number; messages: number; fullBodies: false; bodyPreviewsTruncated: number };
};
type GmailReaderCode = "invalid_input" | "scope_required" | "mailbox_mismatch" | "binding_changed" | "cursor_mismatch"
  | "cross_resource" | "invalid_response" | "authentication_required" | "access_denied" | "rate_limited" | "provider_unavailable"
  | "timeout" | "request_limit" | "message_limit" | "page_limit" | "history_limit" | "not_found" | "history_resync_required";
type Json = Record<string, unknown>;
class ReaderFailure extends Error { constructor(readonly code: GmailReaderCode) { super(`gmail_reader_${code}`); } }
const defaults: GmailInboxLimits = {
  maxMessagePages: 3, maxHistoryPages: 3, maxMessages: 50, maxRequests: 60, pageSize: 50,
  maxDurationMs: 15000, requestTimeoutMs: 8000, maxResponseBytes: 2_000_000, maxBodyChars: 12000, maxHeaderChars: 1000,
  maxMimeParts: 100, maxMimeDepth: 12, maxHistoryEvents: 500,
};
const hardMax: GmailInboxLimits = { ...defaults, maxMessagePages: 10, maxHistoryPages: 10, maxMessages: 200, maxRequests: 220, pageSize: 100,
  maxDurationMs: 30000, requestTimeoutMs: 15000, maxMimeParts: 200, maxMimeDepth: 20, maxHistoryEvents: 2000 };
const ownRecord = (value: unknown): Json | null => value && typeof value === "object" && !Array.isArray(value) ? value as Json : null;
const id = (value: unknown) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,200}$/u.test(value) ? value : null;
const historyId = (value: unknown) => typeof value === "string" && /^[1-9][0-9]{0,39}$/u.test(value) ? value : null;
const email = (value: unknown) => typeof value === "string" && value.length <= 254 && /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,63}$/u.test(value) ? value.toLowerCase() : null;
const safeReference = (value: unknown, max = 180) => typeof value === "string" && value.length >= 1 && value.length <= max && !/[\s\u0000-\u001f\u007f]/u.test(value);
function stringArray(value: unknown, max = 200): string[] {
  if (!Array.isArray(value) || value.length > max || value.some(item => !id(item))) throw new ReaderFailure("invalid_response");
  return [...new Set(value as string[])];
}
function limitValues(input?: Partial<GmailInboxLimits>): GmailInboxLimits {
  const limits = { ...defaults };
  for (const key of Object.keys(defaults) as (keyof GmailInboxLimits)[]) {
    const value = input?.[key];
    if (value === undefined) continue;
    if (!Number.isInteger(value) || value < 1 || value > hardMax[key]) throw new ReaderFailure("invalid_input");
    limits[key] = value;
  }
  return limits;
}
function text(value: string, max: number, multiline = false) {
  const normalized = value.replace(multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu : /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, multiline ? "" : " ");
  const clean = (multiline ? normalized : normalized.replace(/\s+/gu, " ")).replace(/\r\n?/g, "\n").trim();
  let end = Math.min(max, clean.length);
  if (end && /[\ud800-\udbff]/u.test(clean[end - 1])) end--;
  return { value: clean.slice(0, end), truncated: clean.length > end };
}
function charsetDecode(bytes: Uint8Array, charset: string): string | null {
  const normalized = charset.trim().toLowerCase();
  if (!["utf-8", "utf8", "us-ascii", "ascii", "iso-8859-1", "latin1", "windows-1252"].includes(normalized)) return null;
  try { return new TextDecoder(normalized === "utf8" ? "utf-8" : normalized, { fatal: true }).decode(bytes); } catch { return null; }
}
function decodeHeader(value: string) {
  return value.replace(/=\?([^?\s]{1,40})\?([bBqQ])\?([^?]{1,4096})\?=/gu, (whole, charset: string, encoding: string, data: string) => {
    try {
      let bytes: Uint8Array;
      if (encoding.toLowerCase() === "b") {
        if (!/^[a-zA-Z0-9+/]*={0,2}$/u.test(data) || data.length % 4 === 1) return whole;
        bytes = Buffer.from(data, "base64");
      } else {
        const quoted = data.replace(/_/g, " "), decoded: number[] = [];
        for (let position = 0; position < quoted.length; position++) {
          if (quoted[position] === "=") {
            const pair = quoted.slice(position + 1, position + 3); if (!/^[a-fA-F0-9]{2}$/u.test(pair)) return whole;
            decoded.push(parseInt(pair, 16)); position += 2;
          } else { const code = quoted.charCodeAt(position); if (code > 127) return whole; decoded.push(code); }
        }
        bytes = Uint8Array.from(decoded);
      }
      return charsetDecode(bytes, charset) ?? whole;
    } catch { return whole; }
  });
}
function parseMessage(raw: Json, expected: { id: string; threadId: string }, binding: GmailInboxBinding, limits: GmailInboxLimits): GmailInboxItem {
  if (raw.id !== expected.id || raw.threadId !== expected.threadId) throw new ReaderFailure("cross_resource");
  const messageHistoryId = historyId(raw.historyId), payload = ownRecord(raw.payload);
  if (!messageHistoryId || !payload || typeof raw.internalDate !== "string" || !/^[0-9]{1,16}$/u.test(raw.internalDate)) throw new ReaderFailure("invalid_response");
  const occurred = new Date(Number(raw.internalDate)); if (!Number.isFinite(occurred.getTime())) throw new ReaderFailure("invalid_response");
  const labels = raw.labelIds === undefined ? [] : stringArray(raw.labelIds);
  const headers = new Map<string, string>();
  if (!Array.isArray(payload.headers) || payload.headers.length > 500) throw new ReaderFailure("invalid_response");
  for (const candidate of payload.headers) {
    const header = ownRecord(candidate);
    if (!header || typeof header.name !== "string" || typeof header.value !== "string" || header.name.length > 120 || header.value.length > 20000) throw new ReaderFailure("invalid_response");
    const name = header.name.toLowerCase();
    if (["from", "to", "cc", "reply-to", "subject", "date", "message-id", "in-reply-to", "content-type"].includes(name) && !headers.has(name)) headers.set(name, header.value);
  }
  const getHeader = (name: string) => text(decodeHeader(headers.get(name) || ""), limits.maxHeaderChars).value;
  let parts = 0, truncated = false, plain = "";
  function visit(value: unknown, depth: number) {
    if (depth > limits.maxMimeDepth || ++parts > limits.maxMimeParts) { truncated = true; return; }
    const part = ownRecord(value); if (!part || typeof part.mimeType !== "string" || part.mimeType.length > 120) throw new ReaderFailure("invalid_response");
    if (part.filename !== undefined && (typeof part.filename !== "string" || part.filename.length > 1024)) throw new ReaderFailure("invalid_response");
    if (part.filename) return; // Attachments and attached forwarded messages never enter the preview.
    const mime = part.mimeType.toLowerCase();
    if (mime.startsWith("multipart/")) {
      if (part.parts === undefined) return;
      if (!Array.isArray(part.parts)) throw new ReaderFailure("invalid_response");
      for (const child of part.parts) { if (parts >= limits.maxMimeParts) { truncated = true; break; } visit(child, depth + 1); }
      return;
    }
    if (mime !== "text/plain") return; // HTML is never decoded or rendered.
    const body = ownRecord(part.body); if (!body) return;
    if (body.attachmentId) return; // Attachment endpoint is intentionally outside this transport.
    if (body.data === undefined || body.data === "") return;
    if (typeof body.data !== "string" || !/^[a-zA-Z0-9_-]*={0,2}$/u.test(body.data) || body.data.length % 4 === 1) throw new ReaderFailure("invalid_response");
    const bytes = Buffer.from(body.data, "base64url");
    if (body.size !== undefined && (!Number.isInteger(body.size) || Number(body.size) !== bytes.length)) throw new ReaderFailure("invalid_response");
    let contentType = headers.get("content-type") || "";
    if (Array.isArray(part.headers)) {
      const entry = part.headers.map(ownRecord).find(header => typeof header?.name === "string" && header.name.toLowerCase() === "content-type");
      if (typeof entry?.value === "string") contentType = entry.value;
    }
    const charset = /charset\s*=\s*"?([^\s;"']+)/iu.exec(contentType)?.[1] || "utf-8";
    const decoded = charsetDecode(bytes, charset); if (decoded === null) { truncated = true; return; }
    const next = text((plain ? plain + "\n\n" : "") + decoded, limits.maxBodyChars, true);
    plain = next.value; truncated ||= next.truncated;
  }
  visit(payload, 0);
  const snippet = typeof raw.snippet === "string" ? text(raw.snippet, Math.min(limits.maxBodyChars, 1000), true) : { value: "", truncated: false };
  return { id: expected.id, sourceId: `gmail:${binding.connectionId}:${expected.id}`, threadId: expected.threadId, historyId: messageHistoryId,
    mailboxEmail: binding.mailboxEmail, subject: getHeader("subject") || "(No subject)", body: plain || snippet.value,
    bodyState: plain ? "plain" : snippet.value ? "snippet" : "unavailable", bodyTruncated: truncated || (!plain && snippet.truncated),
    headers: { from: getHeader("from"), to: getHeader("to"), cc: getHeader("cc"), replyTo: getHeader("reply-to"), date: getHeader("date"), messageId: getHeader("message-id"), inReplyTo: getHeader("in-reply-to") },
    labels, occurredAt: occurred.toISOString() };
}

export async function readGmailInbox(input: { binding: GmailInboxBinding; proof: GmailReadProof; accessToken: string; cursor?: GmailInboxCursor; mode?: "snapshot" | "history" }, options: {
  fetcher?: typeof fetch; now?: () => number; isBindingCurrent?: (binding: GmailInboxBinding) => boolean; limits?: Partial<GmailInboxLimits>;
} = {}): Promise<GmailInboxResult> {
  // Capture primitive identity/credential/cursor values before the first await.
  // Caller-owned DTOs may be reused or mutated while a provider request is pending.
  const rawBinding = input?.binding, rawProof = input?.proof, rawCursor = input?.cursor;
  const accessToken = input?.accessToken;
  const source = rawBinding ? { tenantId: rawBinding.tenantId, connectionId: rawBinding.connectionId, principalId: rawBinding.principalId,
    mailboxEmail: rawBinding.mailboxEmail, revision: rawBinding.revision } : undefined;
  const proof = rawProof ? { verified: rawProof.verified, principalId: rawProof.principalId, mailboxEmail: rawProof.mailboxEmail,
    scopes: Array.isArray(rawProof.scopes) ? [...rawProof.scopes] : rawProof.scopes } : undefined;
  const cursor = rawCursor ? { tenantId: rawCursor.tenantId, connectionId: rawCursor.connectionId, principalId: rawCursor.principalId,
    mailboxEmail: rawCursor.mailboxEmail, revision: rawCursor.revision, historyId: rawCursor.historyId } : undefined;
  const mode = input?.mode || (cursor ? "history" : "snapshot");
  const coverage: GmailInboxResult["coverage"] = { mode, complete: false, truncated: false, reasons: [], pages: 0, requests: 0, messages: 0, fullBodies: false, bodyPreviewsTruncated: 0 };
  let binding: GmailInboxBinding | null = null, limits = defaults;
  const items: GmailInboxItem[] = [], deleted = new Set<string>(), changes: GmailInboxLabelChange[] = [];
  const now = options.now || Date.now, fetcher = options.fetcher || globalThis.fetch, isBindingCurrent = options.isBindingCurrent;
  const requestedLimits = options.limits ? { ...options.limits } : undefined;
  const fail = (code: GmailReaderCode, discard = false, resyncNeeded = false): GmailInboxResult => ({ failed: true, errorCode: code, binding: discard ? null : binding,
    items: discard ? [] : items, deletedMessageIds: discard ? [] : [...deleted], labelChanges: discard ? [] : changes, cursor: null, resyncNeeded,
    coverage: { ...coverage, complete: false, reasons: [...new Set([...coverage.reasons, code])] } });
  function current() {
    if (!binding) throw new ReaderFailure("invalid_input");
    try { if (isBindingCurrent && !isBindingCurrent({ ...binding })) throw new ReaderFailure("binding_changed"); }
    catch { throw new ReaderFailure("binding_changed"); }
  }
  let deadline = 0, monotonicStarted = 0;
  const remaining = () => Math.min(deadline - now(), limits.maxDurationMs - (performance.now() - monotonicStarted));
  function checkBudget() { current(); if (remaining() <= 0) throw new ReaderFailure("timeout"); if (coverage.requests >= limits.maxRequests) throw new ReaderFailure("request_limit"); }
  async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) throw new ReaderFailure("timeout");
    let listener: (() => void) | undefined;
    try { return await Promise.race([promise, new Promise<never>((_resolve, reject) => { listener = () => reject(new ReaderFailure("timeout")); signal.addEventListener("abort", listener, { once: true }); })]); }
    finally { if (listener) signal.removeEventListener("abort", listener); }
  }
  async function request(resource: "profile" | "messages" | "message" | "history", parameters: Record<string, string> = {}, messageId?: string): Promise<Json> {
    checkBudget();
    const suffix = resource === "profile" ? "profile" : resource === "history" ? "history" : resource === "message" ? `messages/${encodeURIComponent(messageId!)}` : "messages";
    const url = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/${suffix}`);
    for (const [key, value] of Object.entries(parameters)) url.searchParams.set(key, value);
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), Math.max(1, Math.min(limits.requestTimeoutMs, remaining())));
    coverage.requests++;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await abortable(fetcher(url, { method: "GET", redirect: "error", signal: controller.signal,
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" } }), controller.signal);
      current();
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        const code: GmailReaderCode = response.status === 401 ? "authentication_required" : response.status === 403 ? "access_denied" : response.status === 404 ? "not_found" : response.status === 429 ? "rate_limited" : "provider_unavailable";
        throw new ReaderFailure(code);
      }
      if (Number(response.headers.get("content-length") || 0) > limits.maxResponseBytes) throw new ReaderFailure("invalid_response");
      reader = response.body?.getReader(); if (!reader) throw new ReaderFailure("invalid_response");
      const decoder = new TextDecoder("utf-8", { fatal: true }); let data = "", bytes = 0;
      while (true) {
        const chunk = await abortable(reader.read(), controller.signal); current();
        if (chunk.done) break;
        bytes += chunk.value.byteLength; if (bytes > limits.maxResponseBytes) throw new ReaderFailure("invalid_response");
        data += decoder.decode(chunk.value, { stream: true });
      }
      data += decoder.decode(); current();
      let parsed: Json | null;
      try { parsed = ownRecord(JSON.parse(data)); } catch { throw new ReaderFailure("invalid_response"); }
      if (!parsed) throw new ReaderFailure("invalid_response"); return parsed;
    } catch (error) {
      if (error instanceof ReaderFailure) throw error;
      throw new ReaderFailure(controller.signal.aborted ? "timeout" : "provider_unavailable");
    } finally { clearTimeout(timeout); void reader?.cancel().catch(() => undefined); controller.abort(); }
  }
  try {
    if (!source || typeof source.tenantId !== "string" || !/^[a-z0-9][a-z0-9_-]{0,119}$/u.test(source.tenantId) || !safeReference(source.connectionId) || !safeReference(source.principalId, 256)
      || !safeReference(source.revision) || !email(source.mailboxEmail) || typeof accessToken !== "string" || !/^[^\s\u0000-\u001f\u007f]{1,8192}$/u.test(accessToken)
      || !["snapshot", "history"].includes(mode)) throw new ReaderFailure("invalid_input");
    binding = { tenantId: source.tenantId, connectionId: source.connectionId, principalId: source.principalId, mailboxEmail: email(source.mailboxEmail)!, revision: source.revision }; limits = limitValues(requestedLimits);
    if (!proof || proof.verified !== true || proof.principalId !== binding.principalId || email(proof.mailboxEmail) !== binding.mailboxEmail) throw new ReaderFailure("mailbox_mismatch");
    if (!Array.isArray(proof.scopes) || !proof.scopes.includes(GMAIL_READONLY_SCOPE)) throw new ReaderFailure("scope_required");
    if (mode === "history" && !cursor) throw new ReaderFailure("invalid_input");
    if (cursor && (!historyId(cursor.historyId) || ["tenantId", "connectionId", "principalId", "revision", "mailboxEmail"].some(key => cursor[key as keyof GmailInboxBinding] !== binding![key as keyof GmailInboxBinding]))) throw new ReaderFailure("cursor_mismatch");
    if (!Number.isFinite(now())) throw new ReaderFailure("invalid_input");
    deadline = now() + limits.maxDurationMs; monotonicStarted = performance.now(); current();
    const profile = await request("profile");
    if (email(profile.emailAddress) !== binding.mailboxEmail) throw new ReaderFailure("mailbox_mismatch");
    const initialHistory = historyId(profile.historyId); if (!initialHistory) throw new ReaderFailure("invalid_response");
    if (cursor && BigInt(cursor.historyId) > BigInt(initialHistory)) throw new ReaderFailure("cursor_mismatch");
    let completedHistory = initialHistory, pageToken = "", complete = false, eventCount = 0;
    const seenPages = new Set<string>(), targets = new Map<string, { id: string; threadId: string }>(), references = new Map<string, string>();
    function target(value: unknown) {
      const message = ownRecord(value), messageId = id(message?.id), threadId = id(message?.threadId);
      if (!messageId || !threadId) throw new ReaderFailure("invalid_response");
      const existing = references.get(messageId); if (existing && existing !== threadId) throw new ReaderFailure("cross_resource");
      references.set(messageId, threadId);
      return { id: messageId, threadId };
    }
    function addTarget(value: unknown) {
      const message = target(value);
      if (!targets.has(message.id) && targets.size >= limits.maxMessages) { coverage.truncated = true; coverage.reasons.push("message_limit"); return; }
      targets.set(message.id, message);
    }
    const maxPages = mode === "snapshot" ? limits.maxMessagePages : limits.maxHistoryPages;
    let previousHistory = cursor?.historyId || "0";
    for (let page = 0; page < maxPages; page++) {
      const pageResult = mode === "snapshot" ? await request("messages", { maxResults: String(Math.min(limits.pageSize, limits.maxMessages)), includeSpamTrash: "true", ...(pageToken ? { pageToken } : {}) })
        : await request("history", { startHistoryId: cursor!.historyId, maxResults: String(limits.pageSize), ...(pageToken ? { pageToken } : {}) }).catch(error => { if (error instanceof ReaderFailure && error.code === "not_found") throw new ReaderFailure("history_resync_required"); throw error; });
      coverage.pages++;
      const rows = pageResult[mode === "snapshot" ? "messages" : "history"] ?? [];
      if (!Array.isArray(rows) || rows.length > 500) throw new ReaderFailure("invalid_response");
      if (mode === "snapshot") for (const row of rows) addTarget(row);
      else {
        const currentHistory = historyId(pageResult.historyId); if (!currentHistory || BigInt(currentHistory) < BigInt(initialHistory)) throw new ReaderFailure("invalid_response"); completedHistory = currentHistory;
        for (const raw of rows) {
          if (++eventCount > limits.maxHistoryEvents) { coverage.truncated = true; coverage.reasons.push("history_limit"); break; }
          const entry = ownRecord(raw), entryHistory = historyId(entry?.id); if (!entry || !entryHistory || BigInt(entryHistory) < BigInt(previousHistory) || BigInt(entryHistory) > BigInt(currentHistory)) throw new ReaderFailure("invalid_response");
          previousHistory = entryHistory;
          let specific = false;
          for (const field of ["messagesAdded", "labelsAdded", "labelsRemoved", "messagesDeleted"] as const) {
            const entries = entry[field]; if (entries === undefined) continue; specific = true;
            if (!Array.isArray(entries) || entries.length > 500) throw new ReaderFailure("invalid_response");
            for (const change of entries) {
              if (++eventCount > limits.maxHistoryEvents) { coverage.truncated = true; coverage.reasons.push("history_limit"); break; }
              const record = ownRecord(change), message = target(record?.message);
              if (field === "messagesDeleted") { deleted.add(message.id); targets.delete(message.id); }
              else {
                if (field === "messagesAdded") deleted.delete(message.id);
                if (!deleted.has(message.id)) addTarget(record?.message);
                if (field === "labelsAdded" || field === "labelsRemoved") {
                  const labels = stringArray(record?.labelIds);
                  changes.push({ messageId: message.id, threadId: message.threadId, historyId: entryHistory, added: field === "labelsAdded" ? labels : [], removed: field === "labelsRemoved" ? labels : [] });
                }
              }
            }
          }
          if (!specific && entry.messages !== undefined) { if (!Array.isArray(entry.messages) || entry.messages.length > 500) throw new ReaderFailure("invalid_response"); for (const message of entry.messages) addTarget(message); }
        }
      }
      if (pageResult.nextPageToken !== undefined && (typeof pageResult.nextPageToken !== "string" || pageResult.nextPageToken.length < 1 || pageResult.nextPageToken.length > 4096)) throw new ReaderFailure("invalid_response");
      pageToken = typeof pageResult.nextPageToken === "string" ? pageResult.nextPageToken : "";
      if (!pageToken) { complete = !coverage.truncated; break; }
      if (seenPages.has(pageToken)) throw new ReaderFailure("invalid_response"); seenPages.add(pageToken);
      if (coverage.truncated || targets.size >= limits.maxMessages) { coverage.truncated = true; coverage.reasons.push("message_limit"); break; }
    }
    if (pageToken) { coverage.truncated = true; coverage.reasons.push("page_limit"); }
    for (const target of targets.values()) {
      try { const message = await request("message", { format: "full" }, target.id); items.push(parseMessage(message, target, binding, limits)); }
      catch (error) { if (error instanceof ReaderFailure && error.code === "not_found") { deleted.add(target.id); continue; } throw error; }
    }
    current(); coverage.messages = items.length; coverage.bodyPreviewsTruncated = items.filter(item => item.bodyTruncated).length;
    coverage.complete = complete && !coverage.truncated; coverage.reasons = [...new Set(coverage.reasons)];
    return { failed: false, errorCode: null, binding, items, deletedMessageIds: [...deleted], labelChanges: changes,
      cursor: coverage.complete ? { ...binding, historyId: mode === "snapshot" ? initialHistory : completedHistory } : null, resyncNeeded: false, coverage };
  } catch (error) {
    const code = error instanceof ReaderFailure ? error.code : "provider_unavailable";
    coverage.messages = items.length; coverage.bodyPreviewsTruncated = items.filter(item => item.bodyTruncated).length;
    if (["request_limit", "message_limit", "page_limit", "history_limit"].includes(code)) coverage.truncated = true;
    return fail(code, ["invalid_input", "scope_required", "mailbox_mismatch", "binding_changed", "cursor_mismatch", "cross_resource", "invalid_response"].includes(code), code === "history_resync_required");
  }
}
