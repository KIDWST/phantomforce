import { getStoredSocialConnection, LegacySocialStorageError } from "./social-connection-store.js";
import { getContentAssetStorageProvider, type ContentAssetStorageProvider } from "../phantom-ai/content-asset-storage.js";
import type { ContentPublication } from "../content/content-publication-store.js";

// Official Pages API: https://developers.facebook.com/docs/pages-api/posts/
// and https://developers.facebook.com/docs/graph-api/reference/page/photos/ .
// Tokens and private originals stay on the server. No public media bucket needed.
const FACEBOOK_SCOPES = ["pages_manage_posts", "pages_read_engagement", "pages_show_list"];
const GRAPH_VERSION = "v21.0"; // Same supported Graph version as the existing Meta OAuth connector.
type StoredConnection = NonNullable<ReturnType<typeof getStoredSocialConnection>>;
type NativeDependencies = {
  fetcher?: typeof fetch;
  storage?: ContentAssetStorageProvider;
  connection?: StoredConnection | null;
  now?: Date;
};

function facebookConnection(tenantId: string, dependencies: NativeDependencies) {
  return dependencies.connection === undefined ? getStoredSocialConnection("facebook", tenantId) : dependencies.connection;
}

export function getNativeSocialPublishingStatus(tenantId: string, dependencies: NativeDependencies = {}) {
  let connection: StoredConnection | null, custodyUnavailable = false;
  try { connection = facebookConnection(tenantId, dependencies); }
  catch (error) { if (!(error instanceof LegacySocialStorageError)) throw error; connection = null; custodyUnavailable = true; }
  const missingScopes = custodyUnavailable ? [] : FACEBOOK_SCOPES.filter((scope) => !connection?.scopes?.includes(scope));
  const expiry = connection?.expiresAt ? Date.parse(connection.expiresAt) : null;
  const expired = expiry !== null && (!Number.isFinite(expiry) || expiry <= (dependencies.now || new Date()).getTime());
  const accountReady = Boolean(connection?.accessToken && /^\d+$/.test(connection.pageId || "") && !expired);
  const ready = accountReady && missingScopes.length === 0;
  return {
    provider: "meta_pages_native",
    supportedChannels: ["facebook"],
    supportedPostTypes: ["text", "image"],
    publishReady: ready,
    state: custodyUnavailable ? "unavailable" : ready ? "ready" : "connection_required",
    accountName: connection?.pageName || connection?.accountName || null,
    missingScopes,
    reason: custodyUnavailable ? "Private social custody is paused. Complete controlled custody review before native Facebook publishing."
      : !connection?.accessToken || !connection.pageId
      ? "Connect and select this business's Facebook Page in Social accounts."
      : expired ? "Reconnect this business's Facebook Page; its authorization expired."
        : missingScopes.length ? "Reconnect the Facebook Page with permission to publish posts and read Page engagement."
          : !accountReady ? "Select a valid Facebook Page in Social accounts." : null,
    approvalRequired: true,
    platformReceiptRequired: true,
    storedAuthorizationReady: ready,
    deliveryVerified: false,
    secretsExposed: false,
  };
}

export type NativeSocialPublishResult = {
  channel: "facebook";
  provider: "meta_pages_native";
  submissionId: string;
  platformPostId: string;
  publicUrl: string | null;
  verified: boolean;
};

export class SocialDeliveryError extends Error {
  constructor(public readonly code: string, public readonly outcomeUnknown: boolean) {
    super(code);
  }
}

// All account, scope, ownership, retention and media checks precede dispatch claim.
// The returned closure is private process memory, never an API response.
export async function prepareNativeSocialPublication(publication: ContentPublication, dependencies: NativeDependencies = {}) {
  if (publication.channels.length !== 1 || publication.channels[0] !== "facebook") {
    throw new SocialDeliveryError("native_channel_not_supported", false);
  }
  const status = getNativeSocialPublishingStatus(publication.tenantId, dependencies);
  if (!status.publishReady) throw new SocialDeliveryError("facebook_publishing_connection_required", false);
  const connection = facebookConnection(publication.tenantId, dependencies)!;
  if (publication.scheduledFor && connection.expiresAt && Date.parse(connection.expiresAt) <= Date.parse(publication.scheduledFor)) {
    throw new SocialDeliveryError("facebook_authorization_expires_before_schedule", false);
  }
  const caption = publication.caption.trim();
  if (!["auto", "text", "image", "photo", "post"].includes(publication.postType)) {
    throw new SocialDeliveryError("facebook_post_type_not_supported", false);
  }
  let image: { bytes: Uint8Array; mime: string; name: string } | null = null;
  if (publication.sourceAssetId) {
    const source = await (dependencies.storage || getContentAssetStorageProvider()).getAssetFile(publication.sourceAssetId, publication.tenantId);
    if (!source.ok) throw new SocialDeliveryError("publication_media_unavailable", false);
    if (!Number.isFinite(Date.parse(source.asset.expires_at)) || Date.parse(source.asset.expires_at) <= Math.max((dependencies.now || new Date()).getTime(), Date.parse(publication.scheduledFor || "") || 0)) {
      throw new SocialDeliveryError("publication_media_expired", false);
    }
    if (!["image/jpeg", "image/png", "image/gif"].includes(source.asset.mime_type)) {
      throw new SocialDeliveryError("facebook_image_format_not_supported", false);
    }
    const match = /^data:[\w./+-]+;base64,([a-z0-9+/=\r\n]+)$/iu.exec(source.dataUrl);
    if (!match) throw new SocialDeliveryError("publication_media_invalid", false);
    const bytes = new Uint8Array(Buffer.from(match[1], "base64"));
    if (!bytes.length || bytes.length > 10_000_000) throw new SocialDeliveryError("facebook_image_size_limit", false);
    image = { bytes, mime: source.asset.mime_type, name: source.asset.original_name };
  } else if (["image", "photo"].includes(publication.postType)) {
    throw new SocialDeliveryError("publication_media_required", false);
  }
  if (!caption && !image) throw new SocialDeliveryError("publication_content_required", false);
  const fetcher = dependencies.fetcher || fetch;
  return async (): Promise<NativeSocialPublishResult> => {
    const headers = { authorization: `Bearer ${connection.accessToken}` };
    let body: FormData | URLSearchParams;
    if (image) {
      body = new FormData();
      body.set("source", new Blob([image.bytes as Uint8Array<ArrayBuffer>], { type: image.mime }), image.name);
      body.set("message", caption);
      body.set("published", "true");
    } else {
      body = new URLSearchParams({ message: caption, published: "true" });
    }
    let response: Response;
    let payload: Record<string, unknown>;
    try {
      response = await fetcher(`https://graph.facebook.com/${GRAPH_VERSION}/${connection.pageId}/${image ? "photos" : "feed"}`, {
        method: "POST", headers, body, signal: AbortSignal.timeout(45_000), redirect: "error",
      });
      payload = await response.json() as Record<string, unknown>;
    } catch {
      // Timeout/disconnect/malformed reply may happen AFTER Meta creates the post.
      throw new SocialDeliveryError("social_delivery_outcome_unknown", true);
    }
    if (!response.ok || payload.error) {
      // Even 5xx can follow a successful write. Never blindly resubmit.
      throw new SocialDeliveryError(response.status >= 500 ? "social_delivery_outcome_unknown" : "facebook_publish_rejected", response.status >= 500);
    }
    const postId = typeof (image ? payload.post_id : payload.id) === "string" ? String(image ? payload.post_id : payload.id) : "";
    if (!/^\d+(?:_\d+)?$/.test(postId)) throw new SocialDeliveryError("social_delivery_outcome_unknown", true);
    const result: NativeSocialPublishResult = {
      channel: "facebook", provider: "meta_pages_native", submissionId: `meta:${postId}`,
      platformPostId: postId, publicUrl: null, verified: false,
    };
    // A create acknowledgement is not yet a read-back publication confirmation.
    try {
      const verification = await fetcher(`https://graph.facebook.com/${GRAPH_VERSION}/${postId}?fields=id,permalink_url,is_published`, {
        headers, signal: AbortSignal.timeout(20_000), redirect: "error",
      });
      const receipt = await verification.json() as Record<string, unknown>;
      if (verification.ok && receipt.id === postId && receipt.is_published === true) {
        result.verified = true;
        if (typeof receipt.permalink_url === "string") {
          const url = new URL(receipt.permalink_url);
          if (url.protocol === "https:" && (url.hostname === "facebook.com" || url.hostname.endsWith(".facebook.com"))) result.publicUrl = url.href;
        }
      }
    } catch { /* Preserve the real platform ID for reconciliation, never republish. */ }
    return result;
  };
}

export async function reconcileNativeFacebookPublication(tenantId: string, postId: string, dependencies: NativeDependencies = {}) {
  const connection = facebookConnection(tenantId, dependencies);
  if (!connection?.accessToken || !/^\d+(?:_\d+)?$/.test(postId)) return null;
  try {
    const response = await (dependencies.fetcher || fetch)(`https://graph.facebook.com/${GRAPH_VERSION}/${postId}?fields=id,permalink_url,is_published`, {
      headers: { authorization: `Bearer ${connection.accessToken}` }, signal: AbortSignal.timeout(20_000), redirect: "error",
    });
    const receipt = await response.json() as Record<string, unknown>;
    if (!response.ok || receipt.id !== postId || receipt.is_published !== true) return null;
    let publicUrl: string | null = null;
    if (typeof receipt.permalink_url === "string") {
      const url = new URL(receipt.permalink_url);
      if (url.protocol === "https:" && (url.hostname === "facebook.com" || url.hostname.endsWith(".facebook.com"))) publicUrl = url.href;
    }
    return { postId, publicUrl };
  } catch { return null; }
}
