/** Preparatory helper: not wired into generic disconnect or enabled by default.
 * Explicit user disconnect only; never call this from GET, sync or a timer.
 * Google revocation affects the user's entire grant to the OAuth project,
 * potentially including other selected channels and Google scopes.
 * https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke
 * https://developers.google.com/youtube/terms/developer-policies#handling-youtube-data-and-content
 */
import { getStoredSocialConnection, safeSocialWorkspaceKey, socialAuthorizationPending } from "./social-connection-store.js";
import type { YouTubeInboxBinding } from "./social-inbox-reader.js";

export type YouTubeRevocationResult = {
  state: "revoked" | "not_connected" | "revoke_unconfirmed" | "connection_changed" | "confirmation_required";
  providerRevoked: boolean; binding: YouTubeInboxBinding | null; connectionCurrent: boolean;
  revokesProjectAuthorization: true; detail: string;
};
export type YouTubeRevocationOptions = { revokeGoogleGrant?: true; fetcher?: typeof fetch; timeoutMs?: number; expectedRevision?: string };
function validTenant(tenantId: string) {
  return typeof tenantId === "string" && /^[a-z0-9][a-z0-9_.-]{0,79}$/u.test(tenantId) && safeSocialWorkspaceKey(tenantId) === tenantId;
}
/** Expired access tokens still need explicit revocation; this intentionally does
 * not require an unexpired grant as the read/persistence guard does. */
export function isYouTubeRevocationBindingCurrent(binding: YouTubeInboxBinding | null): boolean {
  if (!binding || !validTenant(binding.tenantId) || socialAuthorizationPending("youtube", binding.tenantId)) return false;
  const current = getStoredSocialConnection("youtube", binding.tenantId);
  return Boolean(current && current.accountId === binding.accountId && current.updatedAt === binding.revision);
}

/** No local mutation. The route must purge local API data and disconnect its
 * captured grant, rechecking this binding immediately before either operation.
 * A timeout/error is an unconfirmed remote outcome, never a successful revoke. */
export async function revokeYouTubeAuthorization(tenantId: string, options: YouTubeRevocationOptions = {}): Promise<YouTubeRevocationResult> {
  const result = (state: YouTubeRevocationResult["state"], detail: string, binding: YouTubeInboxBinding | null = null, providerRevoked = false): YouTubeRevocationResult => ({
    state, detail, binding, providerRevoked, connectionCurrent: isYouTubeRevocationBindingCurrent(binding), revokesProjectAuthorization: true,
  });
  if (!validTenant(tenantId)) return result("not_connected", "Choose an authorized business workspace before disconnecting YouTube.");
  if (socialAuthorizationPending("youtube", tenantId)) return result("connection_changed", "YouTube authorization is changing. Finish or cancel that connection before disconnecting.");
  const connection = getStoredSocialConnection("youtube", tenantId);
  if (!connection || !connection.accountId) return result("not_connected", "This business has no saved YouTube authorization.");
  const binding = { tenantId, accountId: connection.accountId, revision: connection.updatedAt };
  if (options.revokeGoogleGrant !== true) return result("confirmation_required",
    "Confirm removal of this Google user's entire authorization to the OAuth project. Other channels and Google scopes using that grant may need reconnection.", binding);
  if (options.expectedRevision !== undefined && options.expectedRevision !== binding.revision) return result("connection_changed", "The selected YouTube connection changed. Refresh before disconnecting.");
  const token = connection.refreshToken || connection.accessToken;
  if (!token) return result("revoke_unconfirmed", "No saved token is available to confirm revocation. Remove this app's access in your Google Account permissions.", binding);
  if (!isYouTubeRevocationBindingCurrent(binding)) return result("connection_changed", "The selected YouTube connection changed. Refresh before disconnecting.");
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const suppliedTimeout = options.timeoutMs;
  const timeoutMs = typeof suppliedTimeout === "number" && Number.isFinite(suppliedTimeout) ? Math.max(1, Math.min(5000, suppliedTimeout)) : 4000;
  let revoked = false;
  try {
    const response = await Promise.race([
      (options.fetcher ?? fetch)("https://oauth2.googleapis.com/revoke", { method: "POST", redirect: "error", signal: controller.signal,
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams({ token }).toString() }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error("revoke_timeout")); }, timeoutMs); }),
    ]);
    // Do not read/log provider error bodies; status 200 is Google's documented
    // success. Even a 400 is not represented as proof that access was removed.
    revoked = response.status === 200;
    void response.body?.cancel().catch(() => {});
  } catch { /* The outcome is intentionally sanitized and unconfirmed. */ }
  finally { if (timer) clearTimeout(timer); controller.abort(); }
  if (!isYouTubeRevocationBindingCurrent(binding)) return result("connection_changed",
    "YouTube authorization changed during revocation. Refresh connected accounts before continuing; Google may have revoked this user's other grants to the same project.", binding, revoked);
  return revoked ? result("revoked", "Google confirmed revocation of this user's authorization to the OAuth project. Other channels or Google scopes using that grant may need reconnection.", binding, true)
    : result("revoke_unconfirmed", "Google revocation could not be confirmed. Remove this app's access in your Google Account permissions; local disconnection does not prove provider access was revoked.", binding);
}
