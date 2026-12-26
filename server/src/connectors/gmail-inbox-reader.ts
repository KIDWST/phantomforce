/* Gmail read transport only. No persistence, OAuth refresh, draft/send, labels,
   or mailbox writes. Authorization proof MUST come from a trusted internal
   verifier; never construct this input directly from an HTTP request body.

   Official contracts: developers.google.com/workspace/gmail/api/reference/rest/v1/
   users/getProfile, users.messages/list, users.messages/get, users.history/list.
   A caller may commit a cursor only atomically with its successfully stored
   results. Snapshot cursors precede enumeration, so concurrent arrivals are
   replayed by the next history read rather than silently skipped. Continuations
   are INTERNAL encrypted-cache checkpoints, never public HTTP DTOs. Persist
   each batch's deltas and replacement checkpoint atomically with binding/CAS. */
import { createHash } from "node:crypto";
export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export type GmailInboxBinding = { tenantId: string; connectionId: string; principalId: string; mailboxEmail: string; revision: string };
/** Trusted verifier output, not a user-supplied scope assertion. */
export type GmailReadProof = { verified: true; principalId: string; mailboxEmail: string; scopes: string[] };
export type GmailInboxCursor = GmailInboxBinding & { historyId: string };
type MessageRef = { id: string; threadId: string };
type HistoryOperation = { kind: "record"; historyId: string }
  | (MessageRef & { kind: "upsert" | "delete"; historyId: string })
  | (MessageRef & { kind: "label"; historyId: string; added: string[]; removed: string[] });
/** Sensitive server-owned checkpoint; no credentials, headers or message bodies.
 * The caller stores this only inside its encrypted account-bound cache. */
export type GmailInboxContinuation = GmailInboxBinding & {
  version: 1; mode: "snapshot" | "history"; baselineHistoryId: string; initialProfileHistoryId: string;
  latestHistoryId: string | null; previousHistoryId: string; nextPageToken: string | null; enumerationDone: boolean;
  pendingMessages: MessageRef[]; pendingHistory: HistoryOperation[]; pageTokenDigests: string[];
  pages: number; batches: number; createdAt: number; expiresAt: number; paused: boolean;
};
export type GmailInboxItem = {
  id: string; sourceId: string; threadId: string; historyId: string; mailboxEmail: string;
  subject: string; body: string; bodyState: "plain" | "snippet" | "unavailable"; bodyTruncated: boolean;
  headers: { from: string; to: string; cc: string; bcc?: string; replyTo: string; date: string; messageId: string; inReplyTo: string };
  labels: string[]; occurredAt: string;
};
/** Historical deltas: apply before newer authoritative items/labels, using
 * historyId to avoid rolling a newer cached message back to older labels. */
export type GmailInboxLabelChange = { messageId: string; threadId: string; historyId: string; added: string[]; removed: string[] };
export type GmailInboxLimits = {
  maxMessagePages: number; maxHistoryPages: number; maxMessages: number; maxRequests: number; pageSize: number;
  maxDurationMs: number; requestTimeoutMs: number; maxResponseBytes: number; maxBodyChars: number; maxHeaderChars: number;
  maxMimeParts: number; maxMimeDepth: number; maxHistoryEvents: number;
};
export type GmailInboxResult = {
  failed: boolean; errorCode: GmailReaderCode | null; binding: GmailInboxBinding | null; items: GmailInboxItem[];
  deletedMessageIds: string[]; labelChanges: GmailInboxLabelChange[]; cursor: GmailInboxCursor | null; continuation: GmailInboxContinuation | null; resyncNeeded: boolean;
  coverage: { mode: "snapshot" | "history"; complete: boolean; truncated: boolean; reasons: string[]; pages: number; requests: number; messages: number; fullBodies: false; bodyPreviewsTruncated: number };
};
type GmailReaderCode = "invalid_input" | "scope_required" | "mailbox_mismatch" | "binding_changed" | "cursor_mismatch"
  | "cross_resource" | "invalid_response" | "authentication_required" | "access_denied" | "rate_limited" | "provider_unavailable"
  | "timeout" | "request_limit" | "message_limit" | "page_limit" | "history_limit" | "not_found" | "history_resync_required"
  | "invalid_continuation" | "continuation_mismatch" | "continuation_expired" | "continuation_limit";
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
const continuationMax = { references: 500, operations: 2000, pages: 256, batches: 4096, bytes: 1_000_000, lifetimeMs: 86_400_000 };
const bindingKeys = ["tenantId", "connectionId", "principalId", "mailboxEmail", "revision"] as const;
const tokenDigest = (value: string) => createHash("sha256").update(value).digest("hex");
const pageToken = (value: unknown): value is string => typeof value === "string" && /^[\x21-\x7e]{1,4096}$/u.test(value);
function exactKeys(value: Json, allowed: readonly string[]) {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new ReaderFailure("invalid_continuation");
}
function cloneContinuation(raw: unknown, binding: GmailInboxBinding, mode: "snapshot" | "history", cursor?: GmailInboxCursor): GmailInboxContinuation {
  const value = ownRecord(raw);
  if (!value) throw new ReaderFailure("invalid_continuation");
  exactKeys(value, [...bindingKeys, "version", "mode", "baselineHistoryId", "initialProfileHistoryId", "latestHistoryId", "previousHistoryId", "nextPageToken", "enumerationDone",
    "pendingMessages", "pendingHistory", "pageTokenDigests", "pages", "batches", "createdAt", "expiresAt", "paused"]);
  if (bindingKeys.some(key => value[key] !== binding[key]) || value.mode !== mode) throw new ReaderFailure("continuation_mismatch");
  if (value.version !== 1 || !historyId(value.baselineHistoryId) || !historyId(value.initialProfileHistoryId) || !historyId(value.previousHistoryId)
    || (value.latestHistoryId !== null && !historyId(value.latestHistoryId)) || (value.nextPageToken !== null && !pageToken(value.nextPageToken))
    || typeof value.enumerationDone !== "boolean" || typeof value.paused !== "boolean"
    || !Number.isSafeInteger(value.pages) || Number(value.pages) < 0 || Number(value.pages) > continuationMax.pages
    || !Number.isSafeInteger(value.batches) || Number(value.batches) < 1 || Number(value.batches) > continuationMax.batches
    || !Number.isSafeInteger(value.createdAt) || Number(value.createdAt) < 1
    || !Number.isSafeInteger(value.expiresAt) || Number(value.expiresAt) !== Number(value.createdAt) + continuationMax.lifetimeMs)
    throw new ReaderFailure("invalid_continuation");
  const baseline = value.baselineHistoryId as string, initial = value.initialProfileHistoryId as string, previous = value.previousHistoryId as string;
  if (BigInt(baseline) > BigInt(initial) || BigInt(previous) < BigInt(baseline)
    || (cursor && mode === "history" && cursor.historyId !== baseline)) throw new ReaderFailure("continuation_mismatch");
  if (!Array.isArray(value.pendingMessages) || value.pendingMessages.length > continuationMax.references
    || !Array.isArray(value.pendingHistory) || value.pendingHistory.length > continuationMax.operations
    || !Array.isArray(value.pageTokenDigests) || value.pageTokenDigests.length > continuationMax.pages
    || value.pageTokenDigests.some(digest => typeof digest !== "string" || !/^[a-f0-9]{64}$/u.test(digest))
    || new Set(value.pageTokenDigests).size !== value.pageTokenDigests.length || value.pageTokenDigests.length > Number(value.pages)) throw new ReaderFailure("invalid_continuation");
  const refs = new Map<string, string>();
  const reference = (candidate: unknown) => {
    const ref = ownRecord(candidate); if (!ref || !id(ref.id) || !id(ref.threadId)) throw new ReaderFailure("invalid_continuation");
    const thread = refs.get(ref.id as string); if (thread && thread !== ref.threadId) throw new ReaderFailure("invalid_continuation");
    refs.set(ref.id as string, ref.threadId as string); return { id: ref.id as string, threadId: ref.threadId as string };
  };
  const pendingMessages = value.pendingMessages.map(candidate => {
    const record = ownRecord(candidate); if (!record) throw new ReaderFailure("invalid_continuation"); exactKeys(record, ["id", "threadId"]); return reference(record);
  });
  if (new Set(pendingMessages.map(ref => ref.id)).size !== pendingMessages.length) throw new ReaderFailure("invalid_continuation");
  let lastOperationHistory = baseline;
  const pendingHistory: HistoryOperation[] = value.pendingHistory.map(candidate => {
    const operation = ownRecord(candidate);
    if (!operation || !historyId(operation.historyId) || !["record", "upsert", "delete", "label"].includes(String(operation.kind))
      || BigInt(operation.historyId as string) < BigInt(lastOperationHistory) || BigInt(operation.historyId as string) > BigInt(previous)) throw new ReaderFailure("invalid_continuation");
    lastOperationHistory = operation.historyId as string;
    if (operation.kind === "record") { exactKeys(operation, ["kind", "historyId"]); return { kind: "record", historyId: operation.historyId as string }; }
    exactKeys(operation, operation.kind === "label" ? ["kind", "historyId", "id", "threadId", "added", "removed"] : ["kind", "historyId", "id", "threadId"]);
    const ref = reference(operation);
    if (operation.kind === "label") {
      let added: string[], removed: string[];
      try { added = stringArray(operation.added); removed = stringArray(operation.removed); } catch { throw new ReaderFailure("invalid_continuation"); }
      if ((added.length > 0 && removed.length > 0) || (!added.length && !removed.length)) throw new ReaderFailure("invalid_continuation");
      return { ...ref, kind: "label", historyId: operation.historyId as string, added, removed };
    }
    return { ...ref, kind: operation.kind as "upsert" | "delete", historyId: operation.historyId as string };
  });
  const latest = value.latestHistoryId as string | null;
  if ((latest && (BigInt(latest) < BigInt(initial) || BigInt(previous) > BigInt(latest)))
    || (value.enumerationDone && value.nextPageToken !== null) || (!value.enumerationDone && Number(value.pages) > 0 && value.nextPageToken === null)
    || (value.nextPageToken && !value.pageTokenDigests.includes(tokenDigest(value.nextPageToken as string)))
    || (mode === "snapshot" && (baseline !== initial || previous !== baseline || latest !== null || pendingHistory.length > 0))
    || (mode === "history" && Number(value.pages) > 0 && !latest)
    || (Number(value.pages) === 0 && (value.enumerationDone || value.nextPageToken !== null || pendingMessages.length || pendingHistory.length || latest || previous !== baseline))) throw new ReaderFailure("invalid_continuation");
  const result: GmailInboxContinuation = { ...binding, version: 1, mode, baselineHistoryId: baseline, initialProfileHistoryId: initial, latestHistoryId: latest,
    previousHistoryId: previous, nextPageToken: value.nextPageToken as string | null, enumerationDone: value.enumerationDone,
    pendingMessages, pendingHistory, pageTokenDigests: [...value.pageTokenDigests] as string[], pages: Number(value.pages), batches: Number(value.batches),
    createdAt: Number(value.createdAt), expiresAt: Number(value.expiresAt), paused: value.paused };
  if (Buffer.byteLength(JSON.stringify(result)) > continuationMax.bytes) throw new ReaderFailure("invalid_continuation");
  return result;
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
    headers: { from: getHeader("from"), to: getHeader("to"), cc: getHeader("cc"), bcc: getHeader("bcc"), replyTo: getHeader("reply-to"), date: getHeader("date"), messageId: getHeader("message-id"), inReplyTo: getHeader("in-reply-to") },
    labels, occurredAt: occurred.toISOString() };
}

export async function readGmailInbox(input: { binding: GmailInboxBinding; proof: GmailReadProof; accessToken: string; cursor?: GmailInboxCursor; mode?: "snapshot" | "history"; continuation?: GmailInboxContinuation | null }, options: {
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
  const rawContinuation = input?.continuation;
  const mode = input?.mode || rawContinuation?.mode || (cursor ? "history" : "snapshot");
  const coverage: GmailInboxResult["coverage"] = { mode, complete: false, truncated: false, reasons: [], pages: 0, requests: 0, messages: 0, fullBodies: false, bodyPreviewsTruncated: 0 };
  let binding: GmailInboxBinding | null = null, limits = defaults;
  let checkpoint: GmailInboxContinuation | null = null;
  const items: GmailInboxItem[] = [], deleted = new Set<string>(), changes: GmailInboxLabelChange[] = [];
  const now = options.now || Date.now, fetcher = options.fetcher || globalThis.fetch, isBindingCurrent = options.isBindingCurrent;
  const requestedLimits = options.limits ? { ...options.limits } : undefined;
  const fail = (code: GmailReaderCode, discard = false, resyncNeeded = false): GmailInboxResult => ({ failed: true, errorCode: code, binding: discard ? null : binding,
    items: discard ? [] : items, deletedMessageIds: discard ? [] : [...deleted], labelChanges: discard ? [] : changes.filter(change => !deleted.has(change.messageId)), cursor: null, continuation: discard ? null : checkpoint, resyncNeeded,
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
    if (mode === "history" && !cursor && !rawContinuation) throw new ReaderFailure("invalid_input");
    if (cursor && (!historyId(cursor.historyId) || bindingKeys.some(key => cursor[key] !== binding![key]))) throw new ReaderFailure("cursor_mismatch");
    // All nested checkpoint data is validated and copied before callbacks/awaits.
    if (rawContinuation !== undefined && rawContinuation !== null) checkpoint = cloneContinuation(rawContinuation, binding, mode, cursor);
    const startedAt = now(); if (!Number.isSafeInteger(startedAt) || startedAt <= 0) throw new ReaderFailure("invalid_input");
    if (checkpoint && checkpoint.createdAt > startedAt + 60_000) throw new ReaderFailure("invalid_continuation");
    if (checkpoint && startedAt >= checkpoint.expiresAt) throw new ReaderFailure("continuation_expired");
    deadline = startedAt + limits.maxDurationMs; monotonicStarted = performance.now(); current();
    const profile = await request("profile");
    if (email(profile.emailAddress) !== binding.mailboxEmail) throw new ReaderFailure("mailbox_mismatch");
    const profileHistory = historyId(profile.historyId); if (!profileHistory) throw new ReaderFailure("invalid_response");
    if (cursor && BigInt(cursor.historyId) > BigInt(profileHistory)) throw new ReaderFailure("cursor_mismatch");
    if (checkpoint && (BigInt(checkpoint.initialProfileHistoryId) > BigInt(profileHistory)
      || (checkpoint.latestHistoryId && BigInt(checkpoint.latestHistoryId) > BigInt(profileHistory)))) throw new ReaderFailure("continuation_mismatch");
    if (!checkpoint) checkpoint = { ...binding, version: 1, mode, baselineHistoryId: mode === "snapshot" ? profileHistory : cursor!.historyId,
      initialProfileHistoryId: profileHistory, latestHistoryId: null, previousHistoryId: mode === "snapshot" ? profileHistory : cursor!.historyId,
      nextPageToken: null, enumerationDone: false, pendingMessages: [], pendingHistory: [], pageTokenDigests: [],
      pages: 0, batches: 1, createdAt: startedAt, expiresAt: startedAt + continuationMax.lifetimeMs, paused: false };
    else checkpoint.batches = Math.min(continuationMax.batches, checkpoint.batches + 1);
    const state = checkpoint;
    const pending = new Map(state.pendingMessages.map(ref => [ref.id, ref]));
    const references = new Map<string, string>();
    const synchronize = () => { state.pendingMessages = [...pending.values()]; };
    function target(value: unknown): MessageRef {
      const message = ownRecord(value), messageId = id(message?.id), threadId = id(message?.threadId);
      if (!messageId || !threadId) throw new ReaderFailure("invalid_response");
      const existing = references.get(messageId); if (existing && existing !== threadId) throw new ReaderFailure("cross_resource");
      references.set(messageId, threadId); return { id: messageId, threadId };
    }
    for (const ref of state.pendingMessages) target(ref);
    for (const operation of state.pendingHistory) if (operation.kind !== "record") target(operation);
    function addTarget(value: unknown) {
      const ref = target(value);
      if (!pending.has(ref.id) && pending.size >= continuationMax.references) throw new ReaderFailure("continuation_limit");
      pending.set(ref.id, ref); synchronize();
    }
    function partial(reason: string) { coverage.truncated = true; coverage.reasons.push(reason); }
    function operation(value: HistoryOperation, queue: HistoryOperation[]) {
      if (queue.length >= continuationMax.operations) throw new ReaderFailure("continuation_limit");
      queue.push(value);
    }
    const maxPages = mode === "snapshot" ? limits.maxMessagePages : limits.maxHistoryPages;
    let eventCount = 0;
    while (true) {
      while (state.pendingHistory.length) {
        if (eventCount >= limits.maxHistoryEvents) { partial("history_limit"); break; }
        const next = state.pendingHistory[0];
        if (next.kind !== "record" && next.kind !== "delete" && !pending.has(next.id) && pending.size >= limits.maxMessages) { partial("message_limit"); break; }
        state.pendingHistory.shift(); eventCount++;
        if (next.kind === "record") continue;
        if (next.kind === "delete") { deleted.add(next.id); pending.delete(next.id); synchronize(); }
        else {
          if (next.kind === "upsert") deleted.delete(next.id);
          if (!deleted.has(next.id)) addTarget(next);
          if (next.kind === "label") changes.push({ messageId: next.id, threadId: next.threadId, historyId: next.historyId, added: next.added, removed: next.removed });
        }
      }
      if (state.pendingHistory.length || state.enumerationDone) break;
      if (pending.size >= limits.maxMessages) { partial("message_limit"); break; }
      if (coverage.pages >= maxPages) { partial("page_limit"); break; }
      if (state.paused || state.pages >= continuationMax.pages || state.batches >= continuationMax.batches) { state.paused = true; partial("continuation_limit"); break; }
      const nextToken = state.nextPageToken;
      const pageResult = mode === "snapshot" ? await request("messages", { maxResults: String(Math.min(limits.pageSize, limits.maxMessages)), includeSpamTrash: "true", ...(nextToken ? { pageToken: nextToken } : {}) })
        : await request("history", { startHistoryId: state.baselineHistoryId, maxResults: String(limits.pageSize), ...(nextToken ? { pageToken: nextToken } : {}) })
          .catch(error => { if (error instanceof ReaderFailure && error.code === "not_found") throw new ReaderFailure("history_resync_required"); throw error; });
      const rows = pageResult[mode === "snapshot" ? "messages" : "history"] ?? [];
      if (!Array.isArray(rows) || rows.length > 500) throw new ReaderFailure("invalid_response");
      if (pageResult.nextPageToken !== undefined && !pageToken(pageResult.nextPageToken)) throw new ReaderFailure("invalid_response");
      const followingToken = pageResult.nextPageToken === undefined ? null : pageResult.nextPageToken as string;
      const followingDigest = followingToken ? tokenDigest(followingToken) : null;
      if (followingDigest && state.pageTokenDigests.includes(followingDigest)) throw new ReaderFailure("invalid_response");
      // Validate the entire page before committing its next token. A page that
      // cannot fit the bounded queue is never skipped or silently truncated.
      const refs: MessageRef[] = [], operations: HistoryOperation[] = [];
      let latest = state.latestHistoryId, previous = state.previousHistoryId;
      if (mode === "snapshot") for (const row of rows) refs.push(target(row));
      else {
        latest = historyId(pageResult.historyId);
        if (!latest || BigInt(latest) < BigInt(state.initialProfileHistoryId)
          || (state.latestHistoryId && BigInt(latest) < BigInt(state.latestHistoryId))) throw new ReaderFailure("invalid_response");
        for (const raw of rows) {
          const entry = ownRecord(raw), entryHistory = historyId(entry?.id);
          if (!entry || !entryHistory || BigInt(entryHistory) < BigInt(previous) || BigInt(entryHistory) > BigInt(latest)) throw new ReaderFailure("invalid_response");
          previous = entryHistory; operation({ kind: "record", historyId: entryHistory }, operations);
          let specific = false;
          for (const field of ["messagesAdded", "labelsAdded", "labelsRemoved", "messagesDeleted"] as const) {
            const entries = entry[field]; if (entries === undefined) continue; specific = true;
            if (!Array.isArray(entries) || entries.length > 500) throw new ReaderFailure("invalid_response");
            for (const change of entries) {
              const record = ownRecord(change), ref = target(record?.message);
              if (field === "labelsAdded" || field === "labelsRemoved") {
                const labels = stringArray(record?.labelIds);
                if (labels.length) operation({ ...ref, kind: "label", historyId: entryHistory, added: field === "labelsAdded" ? labels : [], removed: field === "labelsRemoved" ? labels : [] }, operations);
              } else operation({ ...ref, kind: field === "messagesDeleted" ? "delete" : "upsert", historyId: entryHistory }, operations);
            }
          }
          if (!specific && entry.messages !== undefined) {
            if (!Array.isArray(entry.messages) || entry.messages.length > 500) throw new ReaderFailure("invalid_response");
            for (const message of entry.messages) operation({ ...target(message), kind: "upsert", historyId: entryHistory }, operations);
          }
        }
      }
      if (new Set([...pending.keys(), ...refs.map(ref => ref.id)]).size > continuationMax.references) throw new ReaderFailure("continuation_limit");
      const nextState = { ...state, pendingMessages: [...pending.values(), ...refs], pendingHistory: operations,
        nextPageToken: followingToken, enumerationDone: !followingToken, latestHistoryId: latest, previousHistoryId: previous,
        pageTokenDigests: [...state.pageTokenDigests, ...(followingDigest ? [followingDigest] : [])], pages: state.pages + 1 };
      if (Buffer.byteLength(JSON.stringify(nextState)) > continuationMax.bytes) throw new ReaderFailure("continuation_limit");
      for (const ref of refs) addTarget(ref);
      state.pendingHistory = operations; state.nextPageToken = followingToken; state.enumerationDone = !followingToken;
      state.latestHistoryId = latest; state.previousHistoryId = previous;
      if (followingDigest) state.pageTokenDigests.push(followingDigest);
      state.pages++; coverage.pages++;
    }
    let messageReads = 0;
    for (const ref of [...pending.values()]) {
      if (messageReads >= limits.maxMessages) { partial("message_limit"); break; }
      try {
        const message = await request("message", { format: "full" }, ref.id);
        items.push(parseMessage(message, ref, binding, limits)); deleted.delete(ref.id); messageReads++;
      } catch (error) {
        if (error instanceof ReaderFailure && error.code === "not_found") { deleted.add(ref.id); messageReads++; }
        else throw error;
      }
      pending.delete(ref.id); synchronize();
    }
    current(); if (now() >= state.expiresAt) throw new ReaderFailure("continuation_expired");
    coverage.messages = items.length; coverage.bodyPreviewsTruncated = items.filter(item => item.bodyTruncated).length;
    coverage.complete = state.enumerationDone && !state.pendingHistory.length && !pending.size;
    if (!coverage.complete) {
      coverage.truncated = true;
      if (!coverage.reasons.length) coverage.reasons.push("batch_limit");
      if ((!state.enumerationDone && state.pages >= continuationMax.pages) || state.batches >= continuationMax.batches) { state.paused = true; coverage.reasons.push("continuation_limit"); }
    }
    coverage.reasons = [...new Set(coverage.reasons)];
    return { failed: false, errorCode: null, binding, items, deletedMessageIds: [...deleted], labelChanges: changes.filter(change => !deleted.has(change.messageId)),
      cursor: coverage.complete ? { ...binding, historyId: mode === "snapshot" ? state.baselineHistoryId : state.latestHistoryId! } : null,
      continuation: coverage.complete ? null : state, resyncNeeded: false, coverage };
  } catch (error) {
    let code = error instanceof ReaderFailure ? error.code : "provider_unavailable";
    if (binding) { try { current(); } catch { code = "binding_changed"; } }
    coverage.messages = items.length; coverage.bodyPreviewsTruncated = items.filter(item => item.bodyTruncated).length;
    if (["request_limit", "message_limit", "page_limit", "history_limit", "continuation_limit"].includes(code)) coverage.truncated = true;
    if (code === "continuation_limit" && checkpoint) checkpoint.paused = true;
    return fail(code, ["invalid_input", "scope_required", "mailbox_mismatch", "binding_changed", "cursor_mismatch", "cross_resource", "invalid_response",
      "invalid_continuation", "continuation_mismatch", "continuation_expired", "history_resync_required"].includes(code), code === "history_resync_required");
  }
}
