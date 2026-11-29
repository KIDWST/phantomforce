import { getCustomerSocialConnectionStatus } from "../connectors/social-analytics-connector.js";
import { getYouTubeInboxBinding, getYouTubeInboxSource, isYouTubeInboxBindingCurrent, readYouTubeInbox, type YouTubeInboxBinding } from "../connectors/social-inbox-reader.js";
import { listChicagoShotsInquiries } from "../phantom-ai/chicagoshots-inquiry-store.js";
import { readWorkGraphDocument, type WorkGraphDocument } from "../workforce/work-graph.js";
import { projectChicagoShotsFeedbackForInbox } from "./chicagoshots-feedback-inbox.js";
import type { OperationsInboxOptions, OperationsInboxProjection, OperationsInboxSource } from "./operations-inbox.js";

type Source = Omit<OperationsInboxSource, "lastSyncedAt">;
const source = (id: string, label: string, detail: string, inboxState: Source["inboxState"], available = false): Source => ({
  id, label, detail, inboxState, available, connectionState: "not_connected", analyticsState: "not_applicable",
});

/** Only verified reply events already attached to this tenant's submitted messages are projected. */
export function projectVerifiedOperationsEmailReplies(tenantId: string, document: WorkGraphDocument | null): OperationsInboxProjection[] {
  if (!document) return [];
  if (document.tenantId !== tenantId) throw new Error("email_receipt_scope_invalid");
  return document.actions.flatMap(action => {
    if (action.tenantId !== tenantId) throw new Error("email_action_scope_invalid");
    const receipt = action.receipt?.providerReceipt;
    if (action.type !== "email.send" || !receipt?.messageId || action.receipt?.outcome !== "verified_complete") return [];
    return receipt.events.filter(event => event.eventType === "replied").map(event => ({
      sourceId: `${receipt.provider}:${receipt.messageId}:${event.eventId}`,
      kind: "reply" as const, title: `Reply: ${String(action.payload.subject || "Email conversation").slice(0, 280)}`,
      body: event.replyPreview || "A verified reply was received. This receipt does not contain the full message.",
      author: "", occurredAt: event.occurredAt, url: null,
    }));
  });
}

/** Status is capability-specific. Analytics authorization never implies a comments or mailbox adapter. */
export function defaultOperationsInboxSources(tenantId: string): OperationsInboxOptions {
  const youtubeEnabled = process.env.PHANTOMFORCE_YOUTUBE_INBOX_ENABLED === "true";
  const sources: Source[] = [
    { ...source("manual", "Manual entries", "Notes and manually recorded questions, reviews, and concerns for this workspace.", "ready", true), connectionState: "local" },
    { ...source("website", "Website inquiries", tenantId === "client-chicagoshots"
      ? "The most recent 200 ChicagoShots website inquiries. Triage here preserves the original inquiry and CRM workflow."
      : "Connect a website intake source for this workspace.", tenantId === "client-chicagoshots" ? "ready" : "not_configured", tenantId === "client-chicagoshots"), connectionState: tenantId === "client-chicagoshots" ? "connected" : "not_connected" },
    { ...source("website-feedback", "Website feedback", tenantId === "client-chicagoshots"
      ? "Private feedback submitted through ChicagoShots' website, including concerns and negative experiences. Quote permission never publishes a testimonial automatically."
      : "Connect a feedback intake source for this workspace.", tenantId === "client-chicagoshots" ? "ready" : "not_configured", tenantId === "client-chicagoshots"), connectionState: tenantId === "client-chicagoshots" ? "connected" : "not_connected" },
    source("email", "Email replies", "Verified replies to messages sent through PhantomForce only. A full mailbox reader is not connected.", "partial", true),
  ];
  try {
    const status = getCustomerSocialConnectionStatus(tenantId);
    for (const provider of status.providers) {
      if (provider.provider === "youtube") continue; // The comment reader reports its own capability, separately from analytics.
      const connected = ["CONNECTED", "LIMITED_PERMISSIONS"].includes(provider.connectionStatus);
      const analytics = connected && ["ANALYTICS_READY", "FULL"].includes(provider.capabilityStatus);
      sources.push({ ...source(provider.provider, provider.name, connected
        ? "Account authorization is saved. Comments, direct messages, and replies require a dedicated inbox adapter."
        : "Authorize this workspace's account in Social accounts. Comments and messages also require a dedicated inbox adapter.", "adapter_required"),
        connectionState: provider.connectionStatus.toLowerCase(), analyticsState: analytics ? "connected" : "not_connected" });
    }
  } catch {
    // A connection-status outage does not erase the inbox or hide the other sources.
    for (const [id, name] of [["instagram", "Instagram"], ["facebook", "Facebook"], ["tiktok", "TikTok"], ["x", "X"], ["linkedin", "LinkedIn"], ["pinterest", "Pinterest"]]) {
      sources.push({ ...source(id, name, "Account status could not be read. Saved inbox items remain available.", "adapter_required"), connectionState: "unavailable", analyticsState: "not_connected" });
    }
  }
  try { const youtube = getYouTubeInboxSource(tenantId); sources.push({ ...youtube,
    ...(youtubeEnabled ? {} : { available: false, inboxState: "not_configured" as const }),
    detail: (youtubeEnabled ? youtube.detail : "A platform administrator must finish YouTube inbox activation before comments can sync. Social analytics remain separate.")
      + " Cached comments are retained for up to 30 days; refreshing renews observed items." }); }
  catch { sources.push({ ...source("youtube-comments", "YouTube comments", "Account status could not be read. Saved inbox items remain available.", "not_configured"), connectionState: "unavailable", analyticsState: "not_connected" }); }
  let visibilityBinding: YouTubeInboxBinding | null | undefined;
  return { sources, suppressSources: sources.find(row => row.id === "youtube-comments")?.available ? [] : ["youtube-comments"],
    sourceItemVisible: item => {
      if (item.source !== "youtube-comments") return true;
      if (!youtubeEnabled) return false;
      if (visibilityBinding === undefined) { try { visibilityBinding = getYouTubeInboxBinding(tenantId); } catch { visibilityBinding = null; } }
      return Boolean(visibilityBinding && item.sourceId.startsWith(`youtube:${visibilityBinding.accountId}:`));
    }, projectors: [
    ...(tenantId === "client-chicagoshots" ? [{ source: sources.find(row => row.id === "website")!, load: async () => {
      const inquiries = await listChicagoShotsInquiries(2000);
      return inquiries.map(inquiry => ({ sourceId: inquiry.id, kind: "inquiry" as const,
        title: `${inquiry.projectType || "Website"} inquiry: ${inquiry.name}`.slice(0, 300), body: inquiry.message,
        author: `${inquiry.name}${inquiry.email ? ` <${inquiry.email}>` : ""}`.slice(0, 300), occurredAt: inquiry.createdAt, url: "https://chicagoshots.com/" }));
    } }] : []),
    ...(tenantId === "client-chicagoshots" ? [{ source: sources.find(row => row.id === "website-feedback")!, load: projectChicagoShotsFeedbackForInbox }] : []),
    { source: sources.find(row => row.id === "email")!, load: async () => projectVerifiedOperationsEmailReplies(tenantId, await readWorkGraphDocument(tenantId)) },
  ], syncSources: async scope => {
    if (!youtubeEnabled) return [{ source: sources.find(row => row.id === "youtube-comments")!, items: [], failed: true }];
    const result = await readYouTubeInbox(scope);
    return [{ ...result, source: { ...result.source, detail: result.source.detail + " Cached comments are retained for up to 30 days; refreshing renews observed items." },
      isCurrent: () => isYouTubeInboxBindingCurrent(result.binding) }];
  } };
}
