/** Pure transforms of the encrypted app document. Signature/current-secret,
 * app-gate and durable-save authority belong to the calling core. These helpers
 * perform no I/O and never infer ASID/PSID equivalence or consent ordering.
 * https://developers.facebook.com/docs/graph-api/webhooks/reference/page/
 * https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/data-deletion-callback */
import { createHash } from "node:crypto";
import type { NativeMetaDocument } from "./native-meta-foundation.js";
import { NATIVE_META_GRAPH_VERSION, NATIVE_META_LIMITS, type NativeMetaVerifiedWebhook, type NativeMetaVerifiedSignedRequest, type NativeMetaWebhookReceipt, type NativeMetaDeletionReceipt } from "./native-meta-contracts.js";
import { NativeMetaPagesStateSchema, NativeMetaPageItemSchema, type NativeMetaPageRecord, type NativeMetaStoredPageItem } from "./native-meta-pages-state.js";
import { NativeInstagramStateSchema, emptyNativeInstagramState } from "./native-instagram-state.js";
import { applyNativeInstagramSignedCleanup, applyNativeInstagramWebhookInvalidation } from "./native-instagram-callback-state.js";

const DAY = 86400000, idPattern = /^[1-9][0-9]{0,79}$/u, objectPattern = /^[1-9][0-9]{0,79}(?:_[1-9][0-9]{0,79})?$/u, digestPattern = /^[a-f0-9]{64}$/u;
function fail(code: "META_INPUT" | "META_CAPACITY" = "META_INPUT"): never { throw Object.assign(new Error(code === "META_CAPACITY" ? "Callback storage needs administrator review." : "Verified callback data is unavailable."), { code, statusCode: 503 }); }
function canonical(value: unknown): unknown { if (Array.isArray(value)) return value.map(canonical); if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])); return value; }
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const objectId = (value: unknown): string | null => typeof value === "string" && objectPattern.test(value) ? value : null;
const personId = (value: unknown): string | null => typeof value === "string" && idPattern.test(value) ? value : null;
function time(at: number) { if (!Number.isSafeInteger(at) || at < 0 || at > 8640000000000000 - 30 * DAY) fail(); return at; }
function draftFor(document: NativeMetaDocument, at: number, payloadDigest: string) {
  time(at); if (!digestPattern.test(payloadDigest)) fail(); const draft = structuredClone(document);
  draft.facebookPages = NativeMetaPagesStateSchema.parse(draft.facebookPages);
  draft.instagram = NativeInstagramStateSchema.parse(draft.instagram ?? emptyNativeInstagramState());
  draft.facebookPages.eventReceipts = draft.facebookPages.eventReceipts.filter(row => row.expiresAt > at);
  draft.facebookPages.deletionReceipts = draft.facebookPages.deletionReceipts.filter(row => row.expiresAt > at).map(row => ({ ...row, requestDigest: row.digestExpiresAt > at ? row.requestDigest : null }));
  return draft;
}
function commit(document: NativeMetaDocument, draft: NativeMetaDocument) {
  const state = NativeMetaPagesStateSchema.safeParse(draft.facebookPages); if (!state.success) fail();
  if (state.data.records.reduce((sum, row) => sum + row.cache.items.length, 0) > NATIVE_META_LIMITS.itemsPerApp || state.data.records.reduce((sum, row) => sum + (row.cache.stage?.items.length || 0), 0) > NATIVE_META_LIMITS.stageItemsPerApp) fail("META_CAPACITY");
  const instagram = NativeInstagramStateSchema.safeParse(draft.instagram); if (!instagram.success) fail();
  document.grants = draft.grants; document.attempts = draft.attempts; document.retirementReceipts = draft.retirementReceipts; document.facebookPages = state.data; document.instagram = instagram.data;
}
function bump(record: NativeMetaPageRecord) { if (record.cache.revision >= Number.MAX_SAFE_INTEGER) fail("META_CAPACITY"); record.cache.revision++; record.cache.stage = null; if (record.worker?.kind === "sync") record.worker = null; }
function gap(record: NativeMetaPageRecord, origin: "feed" | "ratings", detail: string) {
  record.cache.coverage.liveUpdates.state = "attention"; record.cache.coverage.liveUpdates.detail = detail;
  if (origin === "ratings") { record.cache.coverage.reviews.state = "attention"; record.cache.coverage.reviews.detail = detail; }
  else { record.cache.coverage.comments.state = "partial"; record.cache.coverage.comments.bounded = true; record.cache.coverage.comments.detail = detail; }
}
function actualBinding(document: NativeMetaDocument, record: NativeMetaPageRecord) {
  const grant = document.grants.find(row => row.id === record.grantId && row.tenantId === record.tenantId && row.authModel === "facebook_page_linked" && row.principal.kind === "facebook_user");
  const binding = grant?.bindings.find(row => row.id === record.bindingId && row.recordId === record.recordId && row.asset.kind === "facebook_page");
  return grant && binding ? { grant, binding } : null;
}
function eligible(document: NativeMetaDocument, record: NativeMetaPageRecord, at: number, origin: "feed" | "ratings") {
  const pair = actualBinding(document, record); if (!pair || !document.app?.enabled || document.app.authModel !== "facebook_page_linked" || document.app.graphVersion !== NATIVE_META_GRAPH_VERSION || document.facebookPages.callbackPrivacyRepairRequired || document.facebookPages.contentPrivacyRepairRequired) return null;
  const { grant, binding } = pair;
  if (!record.features.liveUpdates || !record.requestedFeatures.liveUpdates || origin === "feed" && (!record.features.comments || !record.requestedFeatures.comments) || record.cache.coverage.liveUpdates.state !== "ready" || record.cache.coverage.liveUpdates.confirmedAt === null || Date.parse(record.cache.coverage.liveUpdates.confirmedAt) > at || Date.parse(record.cache.coverage.liveUpdates.confirmedAt) <= at - NATIVE_META_LIMITS.cachedDataMs || origin === "ratings" && record.cache.coverage.reviews.state !== "events_ready" || record.verifiedAt > at || record.verificationDeadlineAt <= at || record.verificationLostAt !== null || grant.verifiedAt > at || grant.verifiedDataExpiresAt <= at || [binding.expiresAt, binding.dataAccessExpiresAt].some(value => value !== null && value <= at) || !binding.capabilities.includes(origin === "ratings" ? "facebook.reviews.read" : "facebook.comments.read")) return null;
  return pair;
}
function eventTime(value: unknown, at: number): string | null {
  let parsed: number;
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 8640000000000) parsed = value * 1000;
  else if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})$/u.test(value)) { parsed = Date.parse(value); const day = value.slice(0, 10); if (!Number.isFinite(parsed) || new Date(day + "T00:00:00Z").toISOString().slice(0, 10) !== day) return null; }
  else return null;
  return parsed >= at - NATIVE_META_LIMITS.cachedDataMs && parsed <= at ? new Date(parsed).toISOString() : null;
}
function text(value: string, maximum: number, secrets: string[]) { const clean = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, " ").trim(); return secrets.some(secret => secret && clean.includes(secret)) ? null : { value: clean.slice(0, maximum), truncated: clean.length > maximum }; }
function normalized(document: NativeMetaDocument, pair: NonNullable<ReturnType<typeof actualBinding>>, value: Record<string, unknown>, origin: "feed" | "ratings", at: number): NativeMetaStoredPageItem | null {
  const pageId = pair.binding.asset.id, postId = objectId(value.post_id), providerId = origin === "ratings" ? postId : objectId(value.comment_id);
  if (!postId || !postId.startsWith(pageId + "_") || !providerId) return null;
  const parentProviderId = origin === "ratings" ? null : value.parent_id === undefined ? postId : objectId(value.parent_id); if (origin === "feed" && parentProviderId === null) return null;
  const occurredAt = eventTime(value.created_time, at); if (!occurredAt) return null;
  const from = object(value.from), authorId = origin === "ratings" ? personId(value.reviewer_id) : personId(from?.id ?? value.sender_id), rawAuthor = origin === "ratings" ? value.reviewer_name : from?.name ?? value.sender_name;
  const rawBody = origin === "ratings" ? value.review_text === null ? "" : value.review_text : value.message;
  if (!authorId || typeof rawBody !== "string" || typeof rawAuthor !== "string" || origin === "ratings" && value.recommendation_type !== "positive" && value.recommendation_type !== "negative") return null;
  const secrets = [document.app!.appSecret, pair.binding.accessToken], body = text(rawBody, 12000, secrets), author = text(rawAuthor, 300, secrets); if (!body || !author || !author.value) return null;
  const isReply = origin === "feed" && parentProviderId !== postId, recommendation = origin === "ratings" ? value.recommendation_type as "positive" | "negative" : null;
  const payload = { providerId, postId, parentProviderId, body: body.value, authorId, occurredAt, author: author.value }, url = new URL("https://www.facebook.com/permalink.php");
  url.searchParams.set("story_fbid", postId.split("_")[1]!); url.searchParams.set("id", pageId); if (origin === "feed") url.searchParams.set("comment_id", providerId);
  return NativeMetaPageItemSchema.parse({ id: origin === "ratings" ? "rating_" + providerId : providerId, ...payload, origin, kind: origin === "ratings" ? "review" : isReply ? "reply" : "comment", version: 1, parentId: isReply ? parentProviderId : null, title: origin === "ratings" ? "Facebook recommendation" : isReply ? "Facebook reply" : "Facebook comment", bodyTruncated: body.truncated, authorNamespace: authorId === pageId ? "page" : "unknown", observedAt: new Date(at).toISOString(), expiresAt: new Date(at + NATIVE_META_LIMITS.cachedDataMs).toISOString(), sourceUrl: origin === "ratings" ? `https://www.facebook.com/${pageId}/reviews/` : url.href, verification: "signed_webhook", recommendation, contentDigest: hash(origin === "ratings" ? { ...payload, recommendation } : payload), status: "new", priority: "normal", categoryId: "general", assignee: "", notes: "" });
}
function invalidate(record: NativeMetaPageRecord, value: Record<string, unknown>, origin: "feed" | "ratings", pageId: string) {
  const providerId = objectId(origin === "ratings" ? value.post_id : value.comment_id), postId = objectId(value.post_id);
  // IDs alone select only already-bound local cache rows. No foreign URL or Page
  // reference becomes a network resource. Descendants are removed transitively.
  const removed = new Set<string>();
  if (providerId) removed.add(providerId);
  for (const item of record.cache.items) if (item.origin === origin && (providerId ? item.providerId === providerId : postId?.startsWith(pageId + "_") && item.postId === postId)) removed.add(item.providerId);
  const children = new Map<string, string[]>();
  for (const item of record.cache.items) if (item.origin === origin && item.parentProviderId !== null) { const ids = children.get(item.parentProviderId) || []; ids.push(item.providerId); children.set(item.parentProviderId, ids); }
  const queue = [...removed]; for (let index = 0; index < queue.length; index++) for (const child of children.get(queue[index]!) || []) if (!removed.has(child)) { removed.add(child); queue.push(child); }
  record.cache.items = record.cache.items.filter(item => item.origin !== origin || !removed.has(item.providerId));
}

export function applyNativeMetaWebhook(document: NativeMetaDocument, verified: NativeMetaVerifiedWebhook, at: number): NativeMetaWebhookReceipt {
  const draft = draftFor(document, at, verified.payloadDigest), state = draft.facebookPages, receiptDigest = hash(["meta-webhook-v1", draft.appId, verified.payloadDigest]);
  if (state.eventReceipts.some(row => row.digest === receiptDigest)) { commit(document, draft); return { accepted: true, duplicate: true, acceptedUpdates: 0, ignoredUpdates: 0, coverageGap: false }; }
  if (verified.payload.object === "instagram") {
    if (state.eventReceipts.length >= 4096) fail("META_CAPACITY");
    const result = applyNativeInstagramWebhookInvalidation(draft, verified, at); state.eventReceipts.push({ digest: receiptDigest, expiresAt: at + NATIVE_META_LIMITS.graphEventDedupMs });
    commit(document, draft); return { accepted: true, duplicate: false, ...result };
  }
  const payload = object(verified.payload); if (!payload || payload.object !== "page" || !Array.isArray(payload.entry) || payload.entry.length > NATIVE_META_LIMITS.webhookUpdates) fail();
  const updates: Array<{ pageId: string | null; field: string | null; value: Record<string, unknown> | null }> = [];
  for (const raw of payload.entry) { const entry = object(raw); if (!entry || !Array.isArray(entry.changes)) fail(); for (const rawChange of entry.changes) { const change = object(rawChange); if (updates.length >= NATIVE_META_LIMITS.webhookUpdates) fail("META_CAPACITY"); updates.push({ pageId: personId(entry.id), field: typeof change?.field === "string" ? change.field : null, value: object(change?.value) }); } }
  let acceptedUpdates = 0, ignoredUpdates = 0, coverageGap = state.eventReceipts.length >= 4096;
  const touched = new Set<NativeMetaPageRecord>();
  for (const update of updates) {
    const origin = update.field === "ratings" ? "ratings" : "feed", relevant = update.field === "feed" || update.field === "ratings";
    const targets = relevant && update.pageId ? state.records.filter(record => actualBinding(draft, record)?.binding.asset.id === update.pageId) : [];
    let accepted = false;
    for (const record of targets) {
      // Page subscription POST happens outside the gate. A verified push may
      // beat its readback commit; do not ACK-and-lose future-only ratings.
      const pair = eligible(draft, record, at, origin);
      if (!pair) {
        const current = actualBinding(draft, record), live = current && draft.app?.enabled && !state.callbackPrivacyRepairRequired && !state.contentPrivacyRepairRequired && record.features.liveUpdates && record.requestedFeatures.liveUpdates && (origin === "ratings" || record.features.comments && record.requestedFeatures.comments) && record.verifiedAt <= at && record.verificationDeadlineAt > at && record.verificationLostAt === null && current.grant.verifiedAt <= at && current.grant.verifiedDataExpiresAt > at && [current.binding.expiresAt, current.binding.dataAccessExpiresAt].every(value => value === null || value > at) && current.binding.capabilities.includes(origin === "ratings" ? "facebook.reviews.read" : "facebook.comments.read");
        if (live && (record.cache.coverage.liveUpdates.state !== "ready" || origin === "ratings" && record.cache.coverage.reviews.state !== "events_ready")) fail();
        coverageGap = true; continue;
      }
      const value = update.value, verb = value?.verb, isComment = origin === "ratings" ? value?.item === "rating" : value?.item === "comment", isAdd = verb === "add";
      if (!value) { gap(record, origin, "A signed update was incomplete. Current coverage requires attention."); touched.add(record); coverageGap = true; accepted = true; continue; }
      // The ratings field also carries reactions to a recommendation. Reaction
      // counts/identities are not represented here, and no review text changed.
      if (origin === "ratings" && value.item === "reaction") continue;
      if (origin === "ratings" && !isComment) { invalidate(record, value, origin, pair.binding.asset.id); gap(record, origin, "This signed ratings update was not a complete recommendation event. Fresh coverage requires attention."); touched.add(record); coverageGap = true; accepted = true; continue; }
      if (!isComment && value?.item !== "post") continue;
      if (!value || !isAdd || !isComment) { if (value) invalidate(record, value, origin, pair.binding.asset.id); gap(record, origin, "A signed update requires a fresh bounded read. Missing or out-of-order content was not reconstructed."); touched.add(record); coverageGap = true; accepted = true; continue; }
      const item = normalized(draft, pair, value, origin, at), existing = item ? record.cache.items.find(row => row.id === item.id) : null;
      if (!item || existing && existing.contentDigest !== item.contentDigest) { invalidate(record, value, origin, pair.binding.asset.id); gap(record, origin, "A signed update was incomplete or disagreed with saved content. Fresh verification is required."); touched.add(record); coverageGap = true; accepted = true; continue; }
      if (existing) { accepted = true; continue; } // A repeat never extends data TTL or resets triage.
      if (record.cache.items.length >= NATIVE_META_LIMITS.itemsPerBinding || state.records.reduce((sum, row) => sum + row.cache.items.length, 0) >= NATIVE_META_LIMITS.itemsPerApp) { gap(record, origin, "The private forward-event cache reached its bounded capacity. Coverage is partial."); touched.add(record); coverageGap = true; accepted = true; continue; }
      record.cache.items.push(item); touched.add(record); accepted = true;
    }
    if (accepted) acceptedUpdates++; else ignoredUpdates++;
  }
  for (const record of touched) { bump(record); if (coverageGap && state.eventReceipts.length >= 4096) gap(record, "feed", "The bounded event receipt window is full. Forward-event coverage requires attention."); }
  if (state.eventReceipts.length < 4096) state.eventReceipts.push({ digest: receiptDigest, expiresAt: at + NATIVE_META_LIMITS.graphEventDedupMs });
  commit(document, draft); return { accepted: true, duplicate: false, acceptedUpdates, ignoredUpdates, coverageGap };
}

export function applyNativeMetaSignedCallback(document: NativeMetaDocument, kind: "deauthorization" | "data_deletion", verified: NativeMetaVerifiedSignedRequest, options: { at: number; confirmationCode: string; publicOrigin: string }): { accepted: true; privacyComplete: boolean; deletion?: NativeMetaDeletionReceipt } {
  const at = time(options.at); if (kind !== "deauthorization" && kind !== "data_deletion" || verified.subject.kind !== "facebook_login_asid" || !personId(verified.subject.id) || !/^[A-Za-z0-9]{43}$/u.test(options.confirmationCode) || !["https://app.phantomforce.online", "https://admin.phantomforce.online"].includes(options.publicOrigin)) fail();
  const draft = draftFor(document, at, verified.payloadDigest), state = draft.facebookPages, requestDigest = hash(["meta-signed-callback-v1", draft.appId, kind, verified.payloadDigest]), oldReceipt = state.deletionReceipts.find(row => row.requestDigest === requestDigest);
  if (kind === "data_deletion" && !oldReceipt && state.deletionReceipts.length >= 200) fail("META_CAPACITY");
  const oldEventReceipt = state.eventReceipts.find(row => row.digest === requestDigest), duplicate = !!oldReceipt || !!oldEventReceipt, subject = verified.subject.id;
  const instagram = applyNativeInstagramSignedCleanup(draft, verified, { at });
  const ownedGrants = draft.grants.filter(grant => grant.principal.kind === "facebook_user" && grant.principal.appScopedUserId === subject), grantIds = new Set([...ownedGrants.map(grant => grant.id), ...instagram.ownedGrantIds]), bindingIds = new Set([...ownedGrants.flatMap(grant => grant.bindings.map(binding => binding.id)), ...instagram.ownedBindingIds]), attemptIds = new Set([...ownedGrants.map(grant => grant.attemptId), ...instagram.ownedAttemptIds]);
  const ownedRecords = state.records.filter(record => grantIds.has(record.grantId) || bindingIds.has(record.bindingId)), recordIds = new Set(ownedRecords.map(record => record.recordId));
  const ownedPageAttempts = state.attempts.filter(attempt => attempt.candidate?.principalId === subject || attemptIds.has(attempt.attemptId) || attempt.recordId !== null && recordIds.has(attempt.recordId) && attempt.candidate === null && ["completed", "failed", "cancelled"].includes(attempt.phase));
  for (const attempt of ownedPageAttempts) attemptIds.add(attempt.attemptId);
  const hadOwnedRefs = ownedGrants.length > 0 || ownedRecords.length > 0 || ownedPageAttempts.length > 0 || instagram.hadOwnedRefs;
  const unknownAttempts = instagram.unknownPendingPrincipal || state.attempts.some(attempt => !attemptIds.has(attempt.attemptId) && !attempt.candidate && !["failed", "cancelled", "completed"].includes(attempt.phase)) || draft.attempts.some(attempt => !attemptIds.has(attempt.id) && !grantIds.has(attempt.grantId || "") && attempt.phase !== "installed" && !state.attempts.some(pageAttempt => pageAttempt.attemptId === attempt.id && pageAttempt.candidate) && !draft.instagram.attempts.some(instagramAttempt => instagramAttempt.attemptId === attempt.id && instagramAttempt.candidate));
  const unknownPrincipal = draft.grants.some(grant => grant.principal.kind !== "facebook_user");
  draft.grants = draft.grants.filter(grant => !grantIds.has(grant.id));
  draft.attempts = draft.attempts.filter(attempt => !attemptIds.has(attempt.id) && !grantIds.has(attempt.grantId || ""));
  state.records = state.records.filter(record => !recordIds.has(record.recordId));
  state.attempts = state.attempts.filter(attempt => !attemptIds.has(attempt.attemptId));
  draft.retirementReceipts = draft.retirementReceipts.filter(receipt => !bindingIds.has(receipt.bindingId));
  // A peer's comment author may be Page-scoped and cannot be matched to this
  // login ASID. Keep peer credentials/metrics, but block content re-import until
  // an explicit verified repair can resolve that coverage.
  const contentPeers = state.records.filter(record => record.features.comments || record.requestedFeatures.comments || (record.features.liveUpdates || record.requestedFeatures.liveUpdates) && !!actualBinding(draft, record)?.binding.capabilities.includes("facebook.reviews.read") || record.cache.items.length > 0 || (record.cache.stage?.items.length || 0) > 0), contentRecords = new Set(contentPeers);
  const contentCandidates = state.attempts.some(attempt => attempt.candidate && attempt.candidate.expiresAt > at && attempt.candidate.assets.some(asset =>
    attempt.features.comments && asset.capabilities.includes("facebook.comments.read") || attempt.features.liveUpdates && asset.capabilities.includes("facebook.reviews.read")));
  if (contentPeers.length || contentCandidates) state.contentPrivacyRepairRequired = true;
  if (unknownAttempts || unknownPrincipal || duplicate && hadOwnedRefs || state.eventReceipts.length >= 4096) state.callbackPrivacyRepairRequired = true;
  for (const record of state.records) {
    if (state.contentPrivacyRepairRequired && (contentRecords.has(record) || record.cache.stage !== null)) { record.cache.items = []; bump(record); gap(record, "feed", "Unmapped Page-scoped content was cleared. A verified privacy repair is required before content can be read again."); record.cache.coverage.reviews.state = "attention"; record.cache.coverage.reviews.detail = "Reviewer and login identifier namespaces cannot be assumed equivalent. Verified privacy repair is required."; }
    if (state.callbackPrivacyRepairRequired) record.worker = null;
  }
  const privacyComplete = !state.contentPrivacyRepairRequired && !state.callbackPrivacyRepairRequired && instagram.privacyComplete;
  if (!privacyComplete) for (const receipt of state.deletionReceipts) if (receipt.state === "complete") { receipt.state = "repair_required"; receipt.updatedAt = new Date(at).toISOString(); }
  // Graph delivery hashes can derive deleted bodies/identifiers. Their bounded
  // lifetime is not a deletion exception, and the old schema has no provenance
  // to select them safely. Drop them all; retain only this request's bounded
  // operational acceptance fingerprint, without renewing it on a retry.
  state.eventReceipts = [{ digest: requestDigest, expiresAt: oldEventReceipt?.expiresAt ?? oldReceipt?.digestExpiresAt ?? at + NATIVE_META_LIMITS.graphEventDedupMs }];
  let deletion: NativeMetaDeletionReceipt | undefined;
  if (kind === "data_deletion") {
    const receipt = oldReceipt || { confirmationCode: options.confirmationCode, state: privacyComplete ? "complete" as const : "repair_required" as const, updatedAt: new Date(at).toISOString(), requestDigest, digestExpiresAt: at + NATIVE_META_LIMITS.graphEventDedupMs, expiresAt: at + 30 * DAY };
    if (!oldReceipt) state.deletionReceipts.push(receipt);
    if (!privacyComplete && receipt.state !== "repair_required") { receipt.state = "repair_required"; receipt.updatedAt = new Date(at).toISOString(); }
    deletion = { accepted: true, confirmationCode: receipt.confirmationCode, statusUrl: `${options.publicOrigin}/api/native-meta/deletion-status/${receipt.confirmationCode}`, state: receipt.state, privacyComplete: receipt.state === "complete" && privacyComplete };
  }
  commit(document, draft); return { accepted: true, privacyComplete, ...(deletion ? { deletion } : {}) };
}
