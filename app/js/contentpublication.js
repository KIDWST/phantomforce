import { currentTenantId, session } from "./store.js?v=phantom-live-20261219-414";

function publicationError(payload, fallback) {
  const code = payload?.error;
  const approvalDenied = code === "manager_approval_required" || code === "manager_permission_required";
  const messages = {
    manager_approval_required: "An owner or administrator of this business must approve this post.",
    manager_permission_required: "An owner or administrator of this business must manage this publication.",
    published_content_cannot_be_cancelled: "Already submitted; PhantomForce cannot cancel it here. Check the destination.",
    publication_dispatch_in_progress: "Already submitted; PhantomForce cannot cancel it here. Check the destination.",
    publication_dispatch_already_claimed: "This post was already submitted. Check its existing publication instead of sending it again.",
    publication_terminal: "This publication is already complete or cancelled. Review its status before starting a separate post.",
  };
  return Object.assign(new Error(payload?.publication?.remediation || messages[code] || payload?.connector?.reason || code || fallback), {
    code, publication: payload?.publication,
    provider_called: payload?.provider_called ?? (approvalDenied ? false : undefined), outbound_action_executed: payload?.outbound_action_executed ?? (approvalDenied ? false : undefined),
    public_exposure_changed: payload?.public_exposure_changed,
  });
}

function authHeaders() {
  const token = session.token();
  return {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export async function persistContentPublication(draft) {
  const tenant = currentTenantId(), identity = session.token();
  const status = draft.status === "scheduled"
    ? "scheduled"
    : draft.status === "approval" || draft.status === "live"
      ? "approval_required"
    : ["posted", "manual-posted"].includes(draft.status)
      ? "manual_record"
      : "draft";
  const response = await fetch("/api/content-publications", {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      tenant_id: tenant,
      idempotency_key: draft.id,
      status,
      channels: draft.platforms,
      caption: draft.caption,
      campaign_id: draft.campaignId || "",
      source_asset_id: draft.serverSourceAssetId || (String(draft.sourceKey || "").startsWith("asset:") ? String(draft.sourceKey).slice(6) : ""),
      thumbnail_asset_id: draft.serverThumbnailAssetId || (String(draft.thumbnailKey || "").startsWith("asset:") ? String(draft.thumbnailKey).slice(6) : ""),
      post_type: draft.postType || "auto",
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      scheduled_for: status === "scheduled" ? draft.scheduledFor : "",
    }),
  });
  const payload = await response.json().catch(() => null);
  if (tenant !== currentTenantId() || identity !== session.token()) throw new Error("The business changed. Refresh the composer before approving.");
  if (payload?.tenant_id && payload.tenant_id !== tenant) throw new Error("The publication belongs to another business.");
  if (!response.ok || !payload?.ok) throw publicationError(payload, `publication_http_${response.status}`);
  return payload.publication;
}

export async function listChicagoShotsCampaignOptions() {
  const tenant = currentTenantId(), identity = session.token();
  if (tenant !== "client-chicagoshots") return [];
  const current = session.get?.() || {};
  const sessionId = current.sessionId || current.id || "";
  const response = await fetch("/phantom-ai/ops/chicagoshots/campaign-options", {
    headers: {
      ...authHeaders(),
      "x-phantomforce-business": tenant,
      ...(sessionId ? { "x-phantomforce-session": sessionId } : {}),
    },
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(12_000),
  });
  const payload = await response.json().catch(() => null);
  if (tenant !== currentTenantId() || identity !== session.token()) throw new Error("The business changed. Reopen the publisher.");
  if (payload?.tenant_id && payload.tenant_id !== tenant) throw new Error("Campaigns belong to another business.");
  if (!response.ok || !payload?.ok || !Array.isArray(payload.campaigns)) throw new Error(payload?.error || `campaign_options_http_${response.status}`);
  return payload.campaigns
    .filter((campaign) => typeof campaign?.id === "string" && typeof campaign?.name === "string")
    .map(({ id, name, attributionTag }) => ({
      id,
      name,
      attributionTag: typeof attributionTag === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u.test(attributionTag) ? attributionTag : "",
    }));
}

export async function fetchContentPublishingStatus() {
  const response = await fetch(`/api/connections/status?tenant_id=${encodeURIComponent(currentTenantId())}`, {
    headers: authHeaders(),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.ok) throw new Error(payload?.error || `publishing_status_http_${response.status}`);
  return payload.social_publishing || {
    state: "configuration_required",
    publishReady: false,
    trackingReady: false,
    reason: "Social publishing status is unavailable.",
  };
}

export async function listContentPublications() {
  const tenant = currentTenantId(), identity = session.token();
  const response = await fetch(`/api/content-publications?tenant_id=${encodeURIComponent(tenant)}`, {
    headers: authHeaders(),
  });
  const payload = await response.json().catch(() => null);
  if (tenant !== currentTenantId() || identity !== session.token()) throw new Error("The business changed. Refresh publication history.");
  if (payload?.tenant_id && payload.tenant_id !== tenant) throw new Error("The publication history belongs to another business.");
  if (!response.ok || !payload?.ok) throw new Error(payload?.error || `publication_list_http_${response.status}`);
  return Array.isArray(payload.publications) ? payload.publications : [];
}

export async function approveAndSubmitContentPublication(draft, { scheduled = false } = {}) {
  const tenant = currentTenantId(), identity = session.token();
  if (scheduled && (!Number.isFinite(Date.parse(draft.scheduledFor)) || Date.parse(draft.scheduledFor) <= Date.now())) {
    throw new Error("Choose a future time before approving this scheduled post.");
  }
  const publication = await persistContentPublication({ ...draft, status: scheduled ? "scheduled" : "approval" });
  if (tenant !== currentTenantId() || identity !== session.token()) throw new Error("The business changed. Refresh the composer before approving.");
  if (publication.dispatchClaimId || publication.externalSent || ['published', 'partial', 'publishing'].includes(publication.status)
    || publication.channelResults?.some(row => ['submitted', 'published'].includes(row.status))) {
    return { ok: true, publication, already_claimed: true, provider_called: false, outbound_action_executed: false };
  }
  const response = await fetch(`/api/content-publications/${encodeURIComponent(publication.id)}/approve`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      tenant_id: tenant,
      approval_id: `live-post:${draft.id}`,
    }),
  });
  const payload = await response.json().catch(() => null);
  if (tenant !== currentTenantId() || identity !== session.token()) throw new Error("The business changed. Check this attempt in the original business.");
  if (payload?.tenant_id && payload.tenant_id !== tenant) throw new Error("The publication belongs to another business.");
  if (!response.ok || !payload?.ok) {
    const error = publicationError(payload, `publication_approval_http_${response.status}`);
    error.publication ||= publication;
    throw error;
  }
  return payload;
}

export async function reconcileContentPublication(publicationId) {
  const tenant = currentTenantId(), identity = session.token();
  const response = await fetch(`/api/content-publications/${encodeURIComponent(publicationId)}/reconcile`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ tenant_id: tenant }),
  });
  const payload = await response.json().catch(() => null);
  if (tenant !== currentTenantId() || identity !== session.token()) throw new Error("The business changed. Refresh publication history.");
  if (!response.ok || !payload?.ok) throw publicationError(payload, `publication_check_http_${response.status}`);
  if (payload.tenant_id && payload.tenant_id !== tenant) throw new Error("The publication belongs to another business.");
  return payload.publication;
}

export async function cancelContentPublication(publicationId) {
  const tenant = currentTenantId(), identity = session.token();
  const response = await fetch(`/api/content-publications/${encodeURIComponent(publicationId)}?tenant_id=${encodeURIComponent(tenant)}`, {
    method: "DELETE", headers: authHeaders(),
  });
  const payload = await response.json().catch(() => null);
  if (tenant !== currentTenantId() || identity !== session.token()) throw new Error("The business changed. Refresh publication history.");
  if (payload?.tenant_id && payload.tenant_id !== tenant) throw new Error("The publication belongs to another business.");
  if (!response.ok || !payload?.ok) throw publicationError(payload, `publication_cancel_http_${response.status}`);
  return payload.publication;
}
