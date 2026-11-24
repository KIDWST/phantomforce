import {
  approveContentPublication, blockContentPublication, claimContentPublicationDispatch,
  listApprovedDueContentPublications, listContentPublications, markContentPublicationDispatchUncertain,
  recordPublicationChannelResult, recordPublicationSubmission, type ContentPublication,
} from "./content-publication-store.js";
import { getSocialPublishingConnectorStatus, SOCIAL_CHANNELS, submitSocialPublication } from "../connectors/social-publishing-connector.js";
import { getNativeSocialPublishingStatus, prepareNativeSocialPublication, reconcileNativeFacebookPublication, SocialDeliveryError } from "../connectors/social-native-publisher.js";
import { getContentAssetStorageProvider } from "../phantom-ai/content-asset-storage.js";
import { getStoredSocialConnection } from "../connectors/social-connection-store.js";

export function getSocialPublicationReadiness(tenantId: string) {
  const executor = getSocialPublishingConnectorStatus();
  return {
    native: getNativeSocialPublishingStatus(tenantId),
    executor: { ...executor, configurationReady: executor.state === "ready", deliveryVerified: false },
    scheduling: { available: true, managerApprovalRequired: true, intervalSeconds: 30, dispatchClaimsPersisted: true },
  };
}

async function validatePrivateMedia(publication: ContentPublication) {
  if (!publication.caption.trim() && !publication.sourceAssetId) throw new SocialDeliveryError("publication_content_required", false);
  if (!publication.channels.every((channel) => SOCIAL_CHANNELS.includes(channel as typeof SOCIAL_CHANNELS[number]))) throw new SocialDeliveryError("publication_channel_not_supported", false);
  if (["image", "photo", "video", "reel", "story"].includes(publication.postType) && !publication.sourceAssetId) throw new SocialDeliveryError("publication_media_required", false);
  for (const id of [publication.sourceAssetId, publication.thumbnailAssetId].filter((value): value is string => Boolean(value))) {
    const source = await getContentAssetStorageProvider().getAssetFile(id, publication.tenantId);
    if (!source.ok) throw new SocialDeliveryError("publication_media_unavailable", false);
    const requiredUntil = Math.max(Date.now(), Date.parse(publication.scheduledFor || "") || 0);
    if (!Number.isFinite(Date.parse(source.asset.expires_at)) || Date.parse(source.asset.expires_at) <= requiredUntil) throw new SocialDeliveryError("publication_media_expired", false);
  }
}

const errorCode = (error: unknown) => error instanceof SocialDeliveryError ? error.code : "social_delivery_unavailable";
const explanation = (code: string) => ({
  facebook_publishing_connection_required: "Connect this business's Facebook Page with publishing permission in Social accounts.",
  facebook_authorization_expires_before_schedule: "This Page's authorization expires before the scheduled post. Reconnect it or choose an earlier time.",
  social_publishing_not_configured: "Connect a Facebook Page for text and image posts, or configure an operational publishing integration for other destinations.",
  publication_media_unavailable: "The original media is missing, archived, or belongs to another business. Upload it to this workspace again.",
  publication_media_expired: "The original media expires before this post can be published. Upload a fresh original or choose an earlier date.",
  facebook_post_type_not_supported: "Direct Facebook delivery currently supports text and single-image posts. This media type needs another publishing adapter.",
  facebook_image_format_not_supported: "Use a JPEG, PNG, or GIF image for direct Facebook delivery.",
  facebook_image_size_limit: "Facebook photo uploads must be 10 MB or smaller.",
  publication_media_required: "Attach an original image or video before publishing this post type.",
  publication_content_required: "Add a caption or original media before publishing.",
  publication_destination_changed: "The connected Page changed after approval. Review the new destination and approve this post again.",
} as Record<string, string>)[code] || "Review the destination, permissions, and original media before approving this post again.";

export async function dispatchApprovedContentPublication(options: { tenantId: string; publicationId: string; actor?: string; root?: string; now?: string }) {
  const publication = (await listContentPublications(options.tenantId, options.root)).find((row) => row.id === options.publicationId);
  if (!publication) throw new Error("publication_not_found");
  if (!publication.approvalId) throw new Error("approval_required");
  if (publication.dispatchClaimId || ["published", "partial", "cancelled"].includes(publication.status)) {
    return { ok: true, publication, provider_called: false, outbound_action_executed: false, public_exposure_changed: false, already_claimed: true };
  }
  let nativeDispatch: Awaited<ReturnType<typeof prepareNativeSocialPublication>> | null = null;
  try {
    await validatePrivateMedia(publication);
    const native = getNativeSocialPublishingStatus(options.tenantId);
    const approvedTarget = publication.approvedTargets?.facebook;
    if (approvedTarget?.startsWith("facebook_page:")) {
      if (!native.publishReady || approvedTarget !== `facebook_page:${getStoredSocialConnection("facebook", options.tenantId)?.pageId || ""}`) throw new SocialDeliveryError("publication_destination_changed", false);
      nativeDispatch = await prepareNativeSocialPublication(publication);
    } else if (getSocialPublishingConnectorStatus().state !== "ready") {
      throw new SocialDeliveryError(publication.channels.length === 1 && publication.channels[0] === "facebook" ? "facebook_publishing_connection_required" : "social_publishing_not_configured", false);
    }
  } catch (error) {
    const code = errorCode(error);
    const blocked = await blockContentPublication({ tenantId: options.tenantId, publicationId: publication.id, approvalId: publication.approvalId, reason: code, remediation: explanation(code), root: options.root });
    return { ok: false, error: code, publication: blocked, provider_called: false, outbound_action_executed: false, public_exposure_changed: false };
  }
  const claimed = await claimContentPublicationDispatch({ ...options, actor: options.actor || "social-scheduler" });
  if (!claimed.claimed) return { ok: true, publication: claimed.publication, provider_called: false, outbound_action_executed: false, public_exposure_changed: false, already_claimed: true };
  let updated = claimed.publication;
  try {
    if (nativeDispatch) {
      const result = await nativeDispatch();
      updated = await recordPublicationSubmission({ ...options, channel: result.channel, accepted: true, provider: result.provider, submissionReceiptId: result.submissionId });
      if (result.verified) updated = await recordPublicationChannelResult({ ...options, actor: options.actor || "native-meta-receipt", channel: result.channel, status: "published", providerReceiptId: result.platformPostId, publicUrl: result.publicUrl || undefined, eventId: `native:${publication.id}:${result.platformPostId}`, submissionReceiptId: result.submissionId });
      return { ok: true, publication: updated, receipts: [result], provider_called: true, outbound_action_executed: true, public_exposure_changed: result.verified };
    }
    const receipts = await submitSocialPublication({
      tenantId: options.tenantId, publicationId: publication.id, idempotencyKey: publication.idempotencyKey,
      correlationId: `content-publication:${publication.id}`, channels: publication.channels, caption: publication.caption,
      sourceAssetId: publication.sourceAssetId, thumbnailAssetId: publication.thumbnailAssetId, postType: publication.postType,
      scheduledFor: publication.scheduledFor, timezone: publication.timezone,
    });
    for (const receipt of receipts) updated = await recordPublicationSubmission({
      ...options, channel: receipt.channel, accepted: receipt.accepted, provider: receipt.provider,
      submissionReceiptId: receipt.submissionId || undefined, submittedAt: receipt.submittedAt,
      errorCode: receipt.errorCode || undefined, errorMessage: receipt.errorMessage || undefined,
    });
    return { ok: true, publication: updated, receipts, provider_called: true, outbound_action_executed: receipts.some((row) => row.accepted), public_exposure_changed: false };
  } catch (error) {
    const code = errorCode(error);
    if (error instanceof SocialDeliveryError && !error.outcomeUnknown) {
      updated = await recordPublicationSubmission({ ...options, channel: "facebook", accepted: false, provider: "meta_pages_native", errorCode: code, errorMessage: "Meta rejected the post. Review permissions and content before creating a new publication." });
    } else {
      updated = await markContentPublicationDispatchUncertain({ ...options, claimId: claimed.publication.dispatchClaimId || undefined, reason: "The provider outcome is uncertain. Check the destination and reconcile this publication before any retry." });
    }
    return { ok: false, error: code, publication: updated, provider_called: true, outbound_action_executed: null, public_exposure_changed: null };
  }
}

export async function approveAndDispatchContentPublication(options: { tenantId: string; publicationId: string; approvalId: string; actor: string; root?: string }) {
  const existing = (await listContentPublications(options.tenantId, options.root)).find((row) => row.id === options.publicationId);
  const native = getNativeSocialPublishingStatus(options.tenantId);
  const approvedTargets: Record<string, string> = existing?.channels.length === 1 && existing.channels[0] === "facebook" && native.publishReady
    ? { facebook: `facebook_page:${getStoredSocialConnection("facebook", options.tenantId)?.pageId || ""}` } : {};
  const publication = await approveContentPublication({ ...options, approvedTargets });
  if (publication.status === "scheduled") {
    try {
      await validatePrivateMedia(publication);
      if (publication.approvedTargets?.facebook?.startsWith("facebook_page:")) {
        if (publication.approvedTargets.facebook !== `facebook_page:${getStoredSocialConnection("facebook", options.tenantId)?.pageId || ""}`) throw new SocialDeliveryError("publication_destination_changed", false);
        await prepareNativeSocialPublication(publication);
      }
      else if (getSocialPublishingConnectorStatus().state !== "ready") throw new SocialDeliveryError("social_publishing_not_configured", false);
    } catch (error) {
      const code = errorCode(error);
      const blocked = await blockContentPublication({ ...options, reason: code, remediation: explanation(code) });
      return { ok: false, error: code, publication: blocked, scheduled: false, provider_called: false, outbound_action_executed: false, public_exposure_changed: false };
    }
    return { ok: true, publication, scheduled: true, provider_called: false, outbound_action_executed: false, public_exposure_changed: false };
  }
  return dispatchApprovedContentPublication(options);
}

export async function reconcileContentPublication(tenantId: string, publicationId: string, root?: string) {
  let publication = (await listContentPublications(tenantId, root)).find((row) => row.id === publicationId);
  if (!publication) throw new Error("publication_not_found");
  for (const row of publication.channelResults) {
    if (row.status !== "submitted" || row.provider !== "meta_pages_native" || !row.submissionReceiptId?.startsWith("meta:")) continue;
    const result = await reconcileNativeFacebookPublication(tenantId, row.submissionReceiptId.slice(5));
    if (result) publication = await recordPublicationChannelResult({ tenantId, publicationId, root, actor: "native-meta-reconciliation", channel: "facebook", status: "published", providerReceiptId: result.postId, publicUrl: result.publicUrl || undefined, submissionReceiptId: row.submissionReceiptId, eventId: `native:${publicationId}:${result.postId}` });
  }
  return publication;
}

export async function dispatchDueSocialPublications(options: { now?: string; root?: string; shouldStop?: () => boolean } = {}) {
  const due = await listApprovedDueContentPublications({ now: options.now, root: options.root, limit: 20 });
  const results = [];
  for (const publication of due) {
    if (options.shouldStop?.()) break;
    try { results.push(await dispatchApprovedContentPublication({ tenantId: publication.tenantId, publicationId: publication.id, root: options.root, actor: "social-scheduler", now: options.now })); }
    catch { results.push({ ok: false, error: "scheduled_publication_dispatch_failed" }); }
  }
  return results;
}

export function startSocialPublicationScheduler(log: { warn: (message: string) => void }) {
  let running = false;
  let stopped = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void dispatchDueSocialPublications({ shouldStop: () => stopped }).catch(() => log.warn("Social publication queue could not be read; approved posts remain stored.")).finally(() => { running = false; });
  }, 30_000);
  timer.unref();
  return () => { stopped = true; clearInterval(timer); };
}
