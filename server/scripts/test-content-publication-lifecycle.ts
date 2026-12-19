import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import {
  approveContentPublication,
  blockContentPublication,
  cancelContentPublication,
  claimContentPublicationDispatch,
  createContentPublication,
  listApprovedDueContentPublications,
  listContentPublications,
  markContentPublicationDispatchUncertain,
  recordPublicationChannelResult,
  recordPublicationSubmission,
} from "../src/content/content-publication-store.js";

// A fresh process has its own in-memory locks. These workers exercise the actual
// on-disk dispatch claim, rather than only Promise concurrency in one process.
if (process.argv[2] === "--claim-worker") {
  const [root, tenantId, publicationId, now] = process.argv.slice(3);
  assert.ok(root && tenantId && publicationId && now);
  const result = await claimContentPublicationDispatch({ root, tenantId, publicationId, now, actor: `worker-${process.pid}` });
  process.stdout.write(JSON.stringify({ claimed: result.claimed, reason: result.reason, pid: process.pid }));
} else {
const root = await mkdtemp(path.join(os.tmpdir(), "phantom-content-publications-"));
const before = "2030-06-01T10:00:00.000Z", dueAt = "2030-06-01T11:00:00.000Z";
const create = async (key: string, tenantId = "tenant-schedule", scheduledFor: string | null = dueAt, channels = ["facebook"]) =>
  (await createContentPublication({ tenantId, actor: "author", idempotencyKey: key,
    input: { status: scheduledFor ? "scheduled" : "draft", channels, caption: "First line\r\n\r\nSecond line  stays spaced", scheduledFor }, root })).publication;
const approve = (publication: { id: string; tenantId: string }) => approveContentPublication({
  tenantId: publication.tenantId, publicationId: publication.id, approvalId: `manager:${publication.id}`, actor: "manager", now: before, root,
});
function claimFromFreshProcess(tenantId: string, publicationId: string) {
  return new Promise<{ claimed: boolean; reason: string | null; pid: number }>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--claim-worker", root, tenantId, publicationId, dueAt], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    const timeout = setTimeout(() => { child.kill(); reject(new Error("isolated claim worker timed out")); }, 15_000);
    child.stdout.on("data", (chunk) => { out += chunk; }); child.stderr.on("data", (chunk) => { err += chunk; });
    child.on("error", (error) => { clearTimeout(timeout); reject(error); });
    child.on("exit", (code) => {
      clearTimeout(timeout);
      if (code !== 0) return reject(new Error(`claim worker ${code}: ${err}`));
      try { resolve(JSON.parse(out)); } catch (error) { reject(error); }
    });
  });
}
try {
  const created = await createContentPublication({
    tenantId: "tenant-a",
    actor: "author-a",
    idempotencyKey: "draft-1",
    input: {
      status: "scheduled",
      channels: ["instagram", "linkedin"],
      caption: "A reviewed launch post",
      campaignId: "campaign-saved-plan-1",
      projectId: "11111111-1111-4111-8111-111111111111",
      clientContactId: "22222222-2222-4222-8222-222222222222",
      sourceAssetId: "asset-source",
      thumbnailAssetId: "asset-thumbnail",
      postType: "image",
      timezone: "America/Chicago",
      scheduledFor: "2026-07-24T14:00:00.000Z",
    },
    root,
  });
  assert.equal(created.created, true);
  assert.equal(created.publication.externalSent, false);
  assert.equal(created.publication.thumbnailAssetId, "asset-thumbnail");
  assert.equal(created.publication.timezone, "America/Chicago");
  assert.equal(created.publication.campaignId, "campaign-saved-plan-1", "campaign attribution survives durable publication storage");
  assert.equal(created.publication.projectId, "11111111-1111-4111-8111-111111111111", "project attribution survives durable publication storage");
  assert.equal(created.publication.clientContactId, "22222222-2222-4222-8222-222222222222", "client attribution survives durable publication storage");

  const duplicate = await createContentPublication({
    tenantId: "tenant-a",
    actor: "author-a",
    idempotencyKey: "draft-1",
    input: { status: "draft", channels: ["x"], caption: "Must not replace" },
    root,
  });
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.publication.id, created.publication.id);
  assert.deepEqual(duplicate.publication.channels, ["instagram", "linkedin"]);
  assert.equal(duplicate.publication.campaignId, "campaign-saved-plan-1", "idempotent reads preserve the original campaign link");
  assert.equal(duplicate.publication.projectId, "11111111-1111-4111-8111-111111111111", "idempotent reads preserve the original project link");
  assert.equal(duplicate.publication.clientContactId, "22222222-2222-4222-8222-222222222222", "idempotent reads preserve the original client link");

  await assert.rejects(
    recordPublicationChannelResult({
      tenantId: "tenant-a",
      publicationId: created.publication.id,
      actor: "provider-worker",
      channel: "instagram",
      status: "published",
      providerReceiptId: "receipt-before-approval",
      root,
    }),
    /approval_required/u,
  );

  const approved = await approveContentPublication({
    tenantId: "tenant-a",
    publicationId: created.publication.id,
    approvalId: "approval-verified-1",
    actor: "manager-a",
    root,
  });
  assert.equal(approved.status, "approval_required", "manager approval alone does not dispatch");
  const initialClaim = await claimContentPublicationDispatch({ tenantId: "tenant-a", publicationId: approved.id, actor: "worker", root });
  assert.equal(initialClaim.claimed, true);
  await assert.rejects(cancelContentPublication("tenant-a", approved.id, root), /cannot_be_cancelled/u, "a claimed outbound operation cannot be cancelled locally");

  const submitted = await recordPublicationSubmission({
    tenantId: "tenant-a",
    publicationId: created.publication.id,
    channel: "instagram",
    accepted: true,
    provider: "meta",
    submissionReceiptId: "ig-submission-1",
    submittedAt: "2026-07-24T14:00:01.000Z",
    root,
  });
  assert.equal(submitted.channelResults.find((row) => row.channel === "instagram")?.status, "submitted");
  await assert.rejects(cancelContentPublication("tenant-a", approved.id, root), /cannot_be_cancelled/u);

  await assert.rejects(
    recordPublicationChannelResult({
      tenantId: "tenant-a",
      publicationId: created.publication.id,
      actor: "provider-worker",
      channel: "instagram",
      status: "published",
      root,
    }),
    /provider_receipt_required/u,
  );

  const oneSuccess = await recordPublicationChannelResult({
    tenantId: "tenant-a",
    publicationId: created.publication.id,
    actor: "provider-worker",
    channel: "instagram",
    status: "published",
    providerReceiptId: "ig-receipt-1",
    publicUrl: "https://example.invalid/post/1",
    eventId: "ig-event-1",
    submissionReceiptId: "ig-submission-1",
    root,
  });
  assert.equal(oneSuccess.status, "publishing");
  assert.equal(oneSuccess.externalSent, true, "one published channel is already an external effect");
  await assert.rejects(cancelContentPublication("tenant-a", approved.id, root), /cannot_be_cancelled/u);

  const partial = await recordPublicationChannelResult({
    tenantId: "tenant-a",
    publicationId: created.publication.id,
    actor: "provider-worker",
    channel: "linkedin",
    status: "failed",
    errorCode: "provider_timeout",
    errorMessage: "LinkedIn did not acknowledge the request.",
    root,
  });
  assert.equal(partial.status, "partial");
  assert.equal(partial.externalSent, true);

  await assert.rejects(cancelContentPublication("tenant-a", created.publication.id, root), /published_content_cannot_be_cancelled/u);
  assert.equal((await listContentPublications("tenant-b", root)).length, 0);
  assert.equal((await listContentPublications("tenant-a", root)).length, 1);

  const draft = await createContentPublication({
    tenantId: "tenant-a",
    actor: "author-a",
    idempotencyKey: "draft-2",
    input: { status: "draft", channels: ["x"], caption: "Safe local draft" },
    root,
  });
  const cancelled = await cancelContentPublication("tenant-a", draft.publication.id, root);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.externalSent, false);

  const blockedDraft = await createContentPublication({
    tenantId: "tenant-a",
    actor: "author-a",
    idempotencyKey: "draft-3",
    input: { status: "approval_required", channels: ["youtube"], caption: "Executor-gated video" },
    root,
  });
  const blocked = await blockContentPublication({
    tenantId: "tenant-a",
    publicationId: blockedDraft.publication.id,
    approvalId: "approval-blocked-1",
    reason: "No verified executor.",
    remediation: "Connect a verified executor and retry.",
    root,
  });
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.externalSent, false);

  const unapproved = await create("historical-unapproved");
  assert.equal(unapproved.caption, "First line\n\nSecond line  stays spaced", "caption line breaks and internal spacing survive storage");
  assert.deepEqual(await listApprovedDueContentPublications({ root, now: dueAt }), [], "historical unapproved planner records never auto-post");
  assert.equal((await claimContentPublicationDispatch({ tenantId: unapproved.tenantId, publicationId: unapproved.id, root, now: dueAt })).reason, "approval_required");

  const scheduled = await create("manager-approved");
  const scheduledApproval = await approveContentPublication({ tenantId: scheduled.tenantId, publicationId: scheduled.id,
    approvalId: "manager-native-page", actor: "manager", now: before, root,
    approvedTargets: { facebook: " facebook_page:12345 ", unselected: "must-not-persist" } });
  assert.equal(scheduledApproval.status, "scheduled");
  assert.equal(scheduledApproval.approvedBy, "manager");
  assert.equal(scheduledApproval.dispatchClaimId, null);
  assert.deepEqual(scheduledApproval.approvedTargets, { facebook: "facebook_page:12345" });
  assert.equal((await claimContentPublicationDispatch({ tenantId: scheduled.tenantId, publicationId: scheduled.id, now: before, root })).reason, "not_due");
  assert.deepEqual(await listApprovedDueContentPublications({ root, now: before }), []);
  const due = await listApprovedDueContentPublications({ root, now: dueAt });
  assert.deepEqual(due.map((row) => row.id), [scheduled.id]);
  const persisted = JSON.parse(await readFile(path.join(root, `${scheduled.tenantId}.json`), "utf8"));
  assert.ok(persisted.publications.find((row: { id: string }) => row.id === scheduled.id).approvedAt, "approval is durable on disk");
  assert.deepEqual(persisted.publications.find((row: { id: string }) => row.id === scheduled.id).approvedTargets, { facebook: "facebook_page:12345" }, "the server-resolved destination is durably bound to approval");
  await assert.rejects(claimContentPublicationDispatch({ tenantId: "other-tenant", publicationId: scheduled.id, now: dueAt, root }), /publication_not_found/u);

  const competingClaims = await Promise.all([claimFromFreshProcess(scheduled.tenantId, scheduled.id), claimFromFreshProcess(scheduled.tenantId, scheduled.id)]);
  assert.equal(competingClaims.filter((claim) => claim.claimed).length, 1, "two server processes dispatch at most once");
  assert.equal((await claimFromFreshProcess(scheduled.tenantId, scheduled.id)).claimed, false, "a restart cannot reclaim the persisted dispatch");
  await writeFile(path.join(root, "tenant-recovered.json.lock"), JSON.stringify({ pid: competingClaims[0].pid }));
  const recovered = await create("after-writer-crash", "tenant-recovered");
  assert.ok(recovered.id, "a known dead writer's lock can be recovered without stealing a live lock");
  assert.deepEqual(await listApprovedDueContentPublications({ root, now: dueAt }), []);
  await assert.rejects(approve(scheduled), /dispatch_already_claimed/u);
  const uncertain = await markContentPublicationDispatchUncertain({ tenantId: scheduled.tenantId, publicationId: scheduled.id, reason: "Provider request timed out; reconcile its outcome before another attempt.", root });
  assert.equal(uncertain.status, "publishing");
  assert.equal(uncertain.blockedReason, "external_outcome_unknown");
  assert.ok(uncertain.dispatchClaimId);
  assert.equal((await claimFromFreshProcess(scheduled.tenantId, scheduled.id)).claimed, false, "unknown external outcomes never auto-retry");
  await assert.rejects(cancelContentPublication(scheduled.tenantId, scheduled.id, root), /cannot_be_cancelled/u);

  const cancelledSchedule = await create("cancel-before-dispatch", "tenant-second");
  await approve(cancelledSchedule);
  assert.equal((await cancelContentPublication(cancelledSchedule.tenantId, cancelledSchedule.id, root)).status, "cancelled");
  assert.deepEqual(await listApprovedDueContentPublications({ root, now: dueAt }), []);

  const otherTenant = await create("other-approved-tenant", "tenant-z");
  await approve(otherTenant);
  assert.deepEqual((await listApprovedDueContentPublications({ root, now: dueAt, limit: 1 })).map((row) => [row.tenantId, row.id]), [[otherTenant.tenantId, otherTenant.id]], "due enumeration finds an approved record in another tenant document");
  await cancelContentPublication(otherTenant.tenantId, otherTenant.id, root);
  const forged = await createContentPublication({ tenantId: "tenant-forged", actor: "author", idempotencyKey: "forged", root,
    input: { status: "scheduled", channels: ["facebook"], scheduledFor: dueAt, caption: "Needs a real manager decision", approvalId: "not-a-real-approval", approvedAt: before, approvedTargets: { facebook: "facebook_page:spoof" }, dispatchClaimId: "spoof" } });
  assert.equal(forged.publication.approvalId, null);
  assert.equal(forged.publication.approvedAt, null);
  assert.equal(forged.publication.dispatchClaimId, null);
  assert.deepEqual(forged.publication.approvedTargets, {}, "draft input cannot approve its own destination");

  const immediate = await create("immediate", "tenant-race", null);
  await approve(immediate);
  const claims = await Promise.all(Array.from({ length: 8 }, () => claimContentPublicationDispatch({ tenantId: immediate.tenantId, publicationId: immediate.id, actor: "http-worker", root })));
  assert.equal(claims.filter((claim) => claim.claimed).length, 1, "concurrent approvals cannot dispatch twice");
  const finalEvent = { tenantId: immediate.tenantId, publicationId: immediate.id, actor: "provider", channel: "facebook", status: "published" as const,
    providerReceiptId: "facebook-post-1", publicUrl: "https://example.invalid/post/fast", eventId: "fast-event", submissionReceiptId: "fast-submission", root };
  const [fastFinal, lateAck] = await Promise.all([
    recordPublicationChannelResult(finalEvent),
    recordPublicationSubmission({ tenantId: immediate.tenantId, publicationId: immediate.id, channel: "facebook", accepted: true, submissionReceiptId: "fast-submission", provider: "meta", root }),
  ]);
  assert.equal(fastFinal.status, "published");
  assert.equal(lateAck.status, "published", "late HTTP acknowledgment cannot downgrade the fast webhook");
  assert.equal(lateAck.channelResults[0].providerReceiptId, "facebook-post-1");
  assert.equal(lateAck.channelResults[0].submissionReceiptId, "fast-submission");
  assert.equal((await recordPublicationChannelResult(finalEvent)).status, "published", "event replay works after the publication becomes terminal");
  const sameReceipt = await recordPublicationChannelResult({ ...finalEvent, eventId: "same-platform-receipt-new-delivery" });
  assert.equal(sameReceipt.channelResults[0].providerReceiptId, "facebook-post-1");
  await assert.rejects(recordPublicationChannelResult({ ...finalEvent, eventId: "conflicting-receipt", providerReceiptId: "another-post" }), /already_final/u);
  await assert.rejects(recordPublicationSubmission({ tenantId: immediate.tenantId, publicationId: immediate.id, channel: "facebook", accepted: true, submissionReceiptId: "wrong-submission", root }), /submission_receipt_mismatch/u);
  assert.equal((await markContentPublicationDispatchUncertain({ tenantId: immediate.tenantId, publicationId: immediate.id, root })).status, "published", "a late network error cannot overwrite a platform receipt");

  const rejected = await create("known-rejection", "tenant-rejected", null);
  await approve(rejected);
  await claimContentPublicationDispatch({ tenantId: rejected.tenantId, publicationId: rejected.id, root });
  const rejection = await recordPublicationSubmission({ tenantId: rejected.tenantId, publicationId: rejected.id, channel: "facebook", accepted: false, errorCode: "invalid_media", root });
  assert.equal(rejection.status, "failed");
  assert.equal(rejection.externalSent, false);
  assert.equal((await claimContentPublicationDispatch({ tenantId: rejected.tenantId, publicationId: rejected.id, root })).claimed, false);
  assert.equal((await blockContentPublication({ tenantId: rejected.tenantId, publicationId: rejected.id, approvalId: "duplicate", reason: "later error", remediation: "inspect", root })).status, "failed", "a known rejection does not become an unknown retryable outcome");

  const retentionTenant = "tenant-retention";
  const futureObligation = await create("old-approved-future", retentionTenant, "2030-06-02T11:00:00.000Z");
  await approve(futureObligation);
  const unknownObligation = await create("old-unknown-outcome", retentionTenant, null);
  await approve(unknownObligation);
  await claimContentPublicationDispatch({ tenantId: retentionTenant, publicationId: unknownObligation.id, root });
  await markContentPublicationDispatchUncertain({ tenantId: retentionTenant, publicationId: unknownObligation.id, root });
  const submittedObligation = await create("old-submitted", retentionTenant, null);
  await approve(submittedObligation);
  await claimContentPublicationDispatch({ tenantId: retentionTenant, publicationId: submittedObligation.id, root });
  await recordPublicationSubmission({ tenantId: retentionTenant, publicationId: submittedObligation.id, channel: "facebook", accepted: true, submissionReceiptId: "old-retained-submission", root });
  const approvedPendingClaim = await create("old-approved-before-claim", retentionTenant, null);
  await approve(approvedPendingClaim);
  const obligations = await listContentPublications(retentionTenant, root);
  const obligationIds = obligations.map((publication) => publication.id);
  const history = Array.from({ length: 2_005 }, (_, index) => ({
    ...obligations[0], id: `history-${index}`, idempotencyKey: `history-key-${index}`,
    status: index % 3 === 0 ? "published" : index % 3 === 1 ? "scheduled" : "draft",
    approvalId: index % 3 === 0 ? "completed-approval" : null,
    approvedAt: index % 3 === 0 ? before : null,
    dispatchClaimId: index % 3 === 0 ? `completed-claim-${index}` : null,
    blockedReason: null, remediation: null, externalSent: index % 3 === 0,
    channelResults: [{ ...obligations[0].channelResults[0], status: index % 3 === 0 ? "published" : "pending" }],
  }));
  // Put every live obligation beyond the old read/write truncation boundary.
  await writeFile(path.join(root, `${retentionTenant}.json`), JSON.stringify({ schemaVersion: 1, tenantId: retentionTenant, publications: [...history, ...obligations] }));
  const normalizedRetention = await listContentPublications(retentionTenant, root);
  assert.equal(normalizedRetention.length, 2_000 + obligationIds.length, "read normalization caps history without spending the active-obligation budget");
  assert.ok(obligationIds.every((id) => normalizedRetention.some((record) => record.id === id)), "normalization retains old approved, unknown, submitted and pending-claim obligations");
  const newest = await create("new-draft-after-history-limit", retentionTenant, null);
  const retainedOnDisk = JSON.parse(await readFile(path.join(root, `${retentionTenant}.json`), "utf8")) as { publications: Array<{ id: string }> };
  assert.equal(retainedOnDisk.publications.length, 2_000 + obligationIds.length, "writes also cap only historical and unapproved rows");
  assert.ok(retainedOnDisk.publications.some((record) => record.id === newest.id));
  assert.ok(obligationIds.every((id) => retainedOnDisk.publications.some((record) => record.id === id)), "a newer draft cannot evict an existing obligation");
  assert.equal((await claimFromFreshProcess(retentionTenant, futureObligation.id)).reason, "not_due", "a restarted process still finds the old approved future schedule");
  assert.equal((await claimFromFreshProcess(retentionTenant, unknownObligation.id)).reason, "already_claimed", "a restarted process retains the unknown-outcome claim and cannot resend it");
  const afterRetentionRestart = await listContentPublications(retentionTenant, root);
  assert.ok(obligationIds.every((id) => afterRetentionRestart.some((record) => record.id === id)), "obligations survive the next read after process restart");
  assert.ok((await listApprovedDueContentPublications({ root, now: "2030-06-02T11:00:00.000Z" })).some((record) => record.id === futureObligation.id), "the preserved approved schedule remains discoverable when due");

  console.log("content publication lifecycle tests passed");
} finally {
  await rm(root, { recursive: true, force: true });
}
}
