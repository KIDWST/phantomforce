/* Normalize the admin connector payload and the customer-safe Social Connect
   v2 payload into one UI shape. */

const CONNECTED_STATES = new Set(["CONNECTED", "LIMITED_PERMISSIONS"]);
const GENERIC_PROVIDERS = ["tiktok", "x", "linkedin", "pinterest"];
const STATES = new Set(["PLATFORM_UNCONFIGURED", "PROVIDER_REVIEW_PENDING", "AVAILABLE_TO_CONNECT", "CONNECTING", "ASSET_SELECTION_REQUIRED", "CONNECTED", "LIMITED_PERMISSIONS", "DEGRADED", "REAUTH_REQUIRED", "DISCONNECTED"]);
const CAPABILITIES = new Set(["NONE", "IDENTITY_ONLY", "ANALYTICS_READY", "PUBLISH_READY", "FULL"]);
const opaque = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const fail = () => { throw new Error("The saved social accounts could not be verified. Refresh their status."); };
function accountConnector(row, provider) {
  if (!row || !opaque(row.connectionId) || !Number.isSafeInteger(row.revision) || row.revision < 1 || !STATES.has(row.connectionStatus) || !CAPABILITIES.has(row.capabilityStatus) || typeof row.canReconnect !== "boolean" || row.provider !== undefined && row.provider !== provider.provider) fail();
  for (const key of ["displayName", "username", "customerMessage", "connectionUpdatedAt", "selectedAssetName", "avatarUrl", "reconnectReason"]) if (row[key] !== undefined && (typeof row[key] !== "string" || row[key].length > 16384)) fail();
  const configured = CONNECTED_STATES.has(row.connectionStatus);
  return { id: provider.provider, platform: provider.provider, name: provider.name, connectionId: row.connectionId, revision: row.revision, canReconnect: row.canReconnect, reconnectReason: row.reconnectReason || "", multiAccount: true, configured, live: configured,
    oauthConfigured: provider.globallyAvailable, handle: row.username || "", reason: row.customerMessage || "", connectionStatus: row.connectionStatus, capabilityStatus: row.capabilityStatus, action: row.action,
    authorizationPending: provider.pendingAttempts.some(attempt => attempt.connectionId === row.connectionId), connectionUpdatedAt: row.connectionUpdatedAt || "",
    savedConnection: { connected: configured, accountName: row.displayName || "", accountHandle: row.username || "", accountId: row.accountId || "", selectedAssetName: row.selectedAssetName || "", avatarUrl: row.avatarUrl || "", updatedAt: row.connectionUpdatedAt || "", grantedScopes: row.grantedCapabilities || [] } };
}
function modernProviders(payload) {
  if (payload.ok !== true || typeof payload.tenant_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(payload.tenant_id) || typeof payload.can_manage_accounts !== "boolean") fail();
  const providers = payload.social_connections.providers;
  if (!Array.isArray(providers) || providers.length !== 4) fail();
  const seen = new Set(), connections = new Set(), attempts = new Set();
  return providers.map(provider => {
    if (!provider || !GENERIC_PROVIDERS.includes(provider.provider) || seen.has(provider.provider) || typeof provider.name !== "string" || provider.name.length > 200 || typeof provider.globallyAvailable !== "boolean" || !Array.isArray(provider.accounts) || provider.accounts.length > 16 || !Array.isArray(provider.pendingAttempts) || provider.pendingAttempts.length > 16) fail();
    seen.add(provider.provider);
    const setup = provider.setup;
    if (!setup || !["configuration_required", "review_pending", "app_available"].includes(setup.state) || setup.maxAccounts !== 16 || !Number.isSafeInteger(setup.reservedCount) || setup.reservedCount < 0 || setup.reservedCount > 16 || !Number.isSafeInteger(setup.remainingSlots) || setup.remainingSlots < 0 || setup.remainingSlots > 16 || setup.reservedCount + setup.remainingSlots !== 16 || setup.canConnect !== undefined && typeof setup.canConnect !== "boolean") fail();
    for (const attempt of provider.pendingAttempts) {
      if (!attempt || !opaque(attempt.attemptId) || attempts.has(attempt.attemptId) || !opaque(attempt.connectionId) || attempt.attemptVersion !== 1 || attempt.platform !== provider.provider || !["add", "reconnect"].includes(attempt.intent) || !["pending", "exchanging", "selecting", "completed", "failed", "cancelled"].includes(attempt.phase) || !Number.isSafeInteger(attempt.expiresAt) || attempt.expiresAt <= 0 || typeof attempt.freshAuthRequired !== "boolean") fail();
      attempts.add(attempt.attemptId);
      if (attempt.organizationSelection != null) { const choice = attempt.organizationSelection; if (attempt.platform !== "linkedin" || attempt.phase !== "selecting" || !opaque(choice.selectionId) || !Number.isSafeInteger(choice.expiresAt) || choice.expiresAt > attempt.expiresAt || !Array.isArray(choice.organizations) || !choice.organizations.length || choice.organizations.length > 100) fail(); const ids = new Set(); for (const org of choice.organizations) { if (!org || typeof org.id !== "string" || !/^[0-9]{1,30}$/.test(org.id) || ids.has(org.id) || typeof org.name !== "string" || org.name.length > 16384) fail(); ids.add(org.id); } }
    }
    const accounts = provider.accounts.map(row => { if (connections.has(row?.connectionId)) fail(); const result = accountConnector(row, provider); connections.add(row.connectionId); return result; });
    // A provider envelope is never an implicit publishing or analytics target.
    return { id: provider.provider, name: provider.name, multiAccount: true, configured: false, live: false, oauthConfigured: provider.globallyAvailable, setup: { ...setup }, accounts, pendingAttempts: provider.pendingAttempts, reason: provider.customerMessage || "", authorizationPending: provider.pendingAttempts.length > 0 };
  });
}

export function socialConnectorsFromResponse(payload = {}) {
  const legacy = payload?.social_analytics?.connectors;
  const providers = payload?.social_connections?.providers;
  if (payload?.social_connections?.schemaVersion !== undefined) { if (payload.social_connections.schemaVersion !== 3) fail(); return modernProviders(payload); }
  if (!Array.isArray(providers)) return Array.isArray(legacy) ? legacy : [];

  return providers.map((provider) => {
    const configured = CONNECTED_STATES.has(provider.connectionStatus);
    return {
      id: provider.provider,
      name: provider.name,
      configured,
      live: configured,
      oauthConfigured: Boolean(provider.globallyAvailable),
      handle: provider.username || provider.savedHandleReference || "",
      reason: provider.customerMessage || "",
      connectionStatus: provider.connectionStatus,
      capabilityStatus: provider.capabilityStatus,
      action: provider.action,
      authorizationPending: Boolean(provider.authorizationPending),
      connectionUpdatedAt: provider.connectionUpdatedAt || "",
      savedConnection: configured ? {
        connected: true,
        accountName: provider.displayName || "",
        accountHandle: provider.username || "",
        avatarUrl: provider.avatarUrl || "",
        selectedAssetName: provider.selectedAssetName || "",
        updatedAt: provider.connectionUpdatedAt || "",
        grantedScopes: provider.grantedCapabilities || [],
      } : null,
    };
  });
}

/** Analytics must choose a concrete account. Empty provider envelopes remain
 * useful setup rows, with configured:false and no connection identity. */
export function socialAccountConnectorsFromResponse(payload = {}) {
  return socialConnectorsFromResponse(payload).flatMap(provider => provider.multiAccount && provider.accounts.length ? provider.accounts : [provider]);
}

export function socialPreflightFromResponse(payload = {}, connectors = socialConnectorsFromResponse(payload)) {
  if (!Array.isArray(payload?.social_connections?.providers) && payload?.social_analytics?.oauthPreflight) return payload.social_analytics.oauthPreflight;
  return {
    readyCount: connectors.filter((connector) => connector.oauthConfigured).length,
    authorizedCount: connectors.flatMap(connector => Array.isArray(connector.accounts) ? connector.accounts : [connector]).filter(connector => connector.configured).length,
    totalCount: connectors.length,
    platforms: connectors.map((connector) => ({
      id: connector.id,
      name: connector.name,
      oauthAppReady: connector.oauthConfigured,
      accountAuthorized: connector.configured,
      canStartOAuth: Boolean(connector.oauthConfigured),
      canSync: connector.configured,
      nextAction: connector.configured ? "sync_live_feed" : connector.oauthConfigured ? "connect_signed_in_account" : "configure_provider_app",
      nextLabel: connector.configured ? "Sync live feed" : connector.oauthConfigured ? "Connect account" : "Set up provider",
      nextDetail: connector.reason,
    })),
  };
}
