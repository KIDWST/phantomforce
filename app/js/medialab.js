/* PhantomForce — Media Lab: native image/video creation and editing.
 *
 * The browser only talks to PhantomForce lanes. Vendor routing stays behind
 * the server boundary, so the admin UI never turns into a provider console.
 * When generation is not connected, the UI renders a clear preview state
 * instead of sending people out to another product.
 */

import { GENERIC_SOCIAL_CHANGED_EVENT } from "./social-oauth-client.js?v=phantom-live-20261209-294";
import { currentTenantId, ctx, session as accessSession, workspaceStorageGetItem, workspaceStorageRemoveItem, workspaceStorageSetItem } from "./store.js?v=phantom-live-20261209-294";
import {
  PLATFORMS, registerContentAsset, loadSocialAccounts, saveSocialAccounts, socialStatus,
  loadContentAssets, saveContentAssets, contentAssetDisplayUrl, hydrateContentAssetUrl,
  loadRecycledContentAssets, recycleContentAssets, restoreRecycledContentAssets, purgeRecycledContentAssets,
} from "./contenthub.js?v=phantom-live-20261209-294";
import { freshEditState, applyFilterPreset, paintEdit, heuristicAiEdit, addBokehSpot, removeBokehSpotNear, estimateSubjectPoint } from "./imagefilters.js?v=phantom-live-20261209-294";
import {
  addImageLayer, addTextLayer, alignSelectedLayers, applyLayerDragWithSnap, cloneImageEditState, compositionSnapshot, distributeSelectedLayers, duplicateLayer,
  canvasPoint, drawCompositionOverlay, freshComposition, hitTestLayer, hitTestResizeHandle,
  loadCompositionImages, moveLayerOrder, moveLayerToIndex, pushEditorSnapshot, removeSelectedLayers,
  renderComposition, restoreComposition, selectAllLayers, selectLayer, selectedLayers,
} from "./content-editor.js?v=phantom-live-20261209-294";
import { loadImageForEditing, exportCanvas, requestAiEdit, requestRemoveBackground } from "./mediabackend.js?v=phantom-live-20261209-294";
import { createMediaJob, listMediaJobs, retryMediaJob, transitionMediaJob } from "./mediageneration.js?v=phantom-live-20261209-294";
import { mountVideoEditor } from "./videocut.js?v=phantom-live-20261209-294";
import {
  assetsAvailable, listAssets, recordAssetUsage, saveToAssetCloud,
  listLocalAssets, refreshLocalAssets,
} from "./orgs.js?v=phantom-live-20261209-294";

const CFG_KEY = "pf.medialab.v1";
const EDIT_INTENT_KEY = "pf.medialab.editIntent.v1";
const PROMPT_INTENT_KEY = "pf.medialab.promptIntent.v1";
const CONTENT_HUB_OPEN_TAB_KEY = "pf.contenthub.openTab.v1";
const CONTENT_HUB_OPEN_ASSET_KEY = "pf.contenthub.openAsset.v1";
const TAU = Math.PI * 2;

const IMAGE_MEDIA_LANE = "chatgpt_bridge";
const PRIMARY_MEDIA_LANE = "higgsfield";
const LEGACY_MEDIA_LANE = "cinematic";
const normalizeLaneId = (id = "") => {
  const lane = String(id || "").toLowerCase();
  return lane === LEGACY_MEDIA_LANE ? PRIMARY_MEDIA_LANE : lane;
};

/* ---------------- media lane registry ---------------- */
export const DEFAULT_PROVIDERS = [
  {
    id: IMAGE_MEDIA_LANE, name: "ChatGPT Bridge", tagline: "Photos and still images through your signed-in ChatGPT session",
    brand: "#10a37f", keyEnv: "PHANTOM_AGENT_ASSIST_BRIDGE_URL", enabled: true,
    modalities: ["image", "edit"],
    models: {
      image: ["chatgpt_image", "chatgpt_image_high"],
      edit: ["chatgpt_image_edit"],
    },
  },
  {
    id: PRIMARY_MEDIA_LANE, name: "Higgsfield Video", tagline: "Premium motion generation",
    brand: "#8b7bff", keyEnv: "PHANTOM_MEDIA_KEY", enabled: true,
    modalities: ["video"],
    models: {
      video: ["seedance_2_0", "seedance_2_0_pro", "kling3_0", "soul_v2", "cinema", "cast", "location", "marketing_studio_video"],
    },
  },
  {
    id: "claude", name: "Creative Director", tagline: "Prompt intelligence and art direction",
    brand: "#d97757", keyEnv: "ANTHROPIC_API_KEY", enabled: true,
    modalities: ["enhance", "caption", "direct"],
    models: { enhance: ["claude-sonnet-5", "claude-opus-4-8"] },
  },
  {
    id: "openai", name: "Image Engine", tagline: "Stills, video, and inline edits",
    brand: "#3210a3", keyEnv: "OPENAI_API_KEY", enabled: false,
    modalities: ["image", "video", "edit"],
    models: { image: ["gpt-image-1"], video: ["sora-2"], edit: ["gpt-image-1"] },
  },
  {
    id: "runway", name: "Motion Engine", tagline: "Premium generated video",
    brand: "#ff5c00", keyEnv: "RUNWAY_API_KEY", enabled: false,
    modalities: ["video", "image"],
    models: { video: ["gen-4", "gen-3-alpha-turbo"], image: ["frames"] },
  },
  {
    id: "flux", name: "Still Engine", tagline: "Photoreal stills",
    brand: "#4c8dff", keyEnv: "BFL_API_KEY", enabled: false,
    modalities: ["image", "edit"],
    models: { image: ["flux-1.1-pro", "flux-dev"], edit: ["flux-kontext"] },
  },
];

const STYLES = ["None", "Cinematic", "Product", "Portrait", "Neon", "Editorial", "3D render", "Analog film"];
const EDIT_PROMPT_LANGUAGES = [
  {
    id: "camera-raw",
    label: "Camera Raw clean",
    prompt: "Camera Raw style cleanup: correct exposure, white balance, contrast, color, texture, and clarity while keeping the subject realistic.",
  },
  {
    id: "brand-pack",
    label: "Brand pack match",
    prompt: "Use the workspace asset pack direction: preserve brand colors, premium dark/mint PhantomForce contrast, clean commercial composition, and usable negative space.",
  },
  {
    id: "higgsfield",
    label: "Premium product polish",
    prompt: "Premium product/ad finish: realistic lighting, sharp subject separation, clean background control, and no fake text.",
  },
  {
    id: "chicagoshots",
    label: "ChicagoShots social punch",
    prompt: "ChicagoShots style: energetic local business promo look, social-first crop, strong subject, crisp color, and scroll-stopping but realistic finish.",
  },
  {
    id: "ecommerce",
    label: "Ecommerce clean",
    prompt: "Commercial ecommerce cleanup: accurate product/person, clean edges, neutral distraction-free presentation, and marketplace-safe polish.",
  },
];
const IMG_ASPECTS = [["1:1", 1], ["4:5", 0.8], ["3:2", 1.5], ["16:9", 1.777], ["9:16", 0.5625]];
const VID_ASPECTS = [["16:9", 1.777], ["9:16", 0.5625], ["4:5", 0.8], ["1:1", 1]];
const DURATIONS = [4, 6, 8, 10, 15, 30];
const MEDIA_PRESETS = [
  {
    id: "portrait-ad", label: "Portrait Ad", use: "Paid social", modality: "image", aspect: "4:5", count: 2, style: "Product",
    note: "Clean offer image", prompt: "Premium 4:5 paid social image with one clear offer, strong product or service focal point, polished lighting, and room for a short headline",
  },
  {
    id: "square-brand-post", label: "Square Brand Post", use: "Feed social", modality: "image", aspect: "1:1", count: 2, style: "Editorial",
    note: "Polished feed creative", prompt: "Clean square brand post image with one strong subject, balanced negative space, premium lighting, and no tiny text",
  },
  {
    id: "story-poster", label: "Story Poster", use: "Story cover", modality: "image", aspect: "9:16", count: 2, style: "Neon",
    note: "Vertical hero still", prompt: "Vertical story poster with cinematic depth, bold central subject, premium neon accents, and safe space for large mobile text",
  },
  {
    id: "youtube-thumbnail", label: "YouTube Thumbnail", use: "Video cover", modality: "image", aspect: "16:9", count: 2, style: "Neon",
    note: "High contrast cover", prompt: "Bold wide YouTube thumbnail composition with a clear focal subject, high contrast lighting, expressive emotion, and room for a short headline",
  },
  {
    id: "website-hero", label: "Website Hero", use: "Landing page", modality: "image", aspect: "16:9", count: 2, style: "3D render",
    note: "Premium site header", prompt: "Premium website hero image with cinematic depth, clean product space, dark polished background, and room for interface copy",
  },
  {
    id: "carousel-slide", label: "Carousel Slide", use: "Carousel", modality: "image", aspect: "4:5", count: 3, style: "Editorial",
    note: "Swipeable visual set", prompt: "Premium carousel slide visual with editorial composition, clean information hierarchy, consistent visual system, and strong first-card impact",
  },
  {
    id: "reels-tiktok", label: "Reels / TikTok", use: "Short social", modality: "video", aspect: "9:16", duration: 8, style: "Cinematic",
    note: "Hook-first vertical", prompt: "Fast vertical social clip with a strong first-second hook, premium motion, bold subject, quick cuts, and a clear end card",
  },
  {
    id: "story-ad", label: "Story Ad", use: "Paid social", modality: "video", aspect: "9:16", duration: 6, style: "Product",
    note: "Mobile ad creative", prompt: "Vertical story ad with a simple product reveal, clear benefit moment, clean background, and room for headline text",
  },
  {
    id: "feed-clip", label: "Feed Clip", use: "Feed social", modality: "video", aspect: "4:5", duration: 10, style: "Editorial",
    note: "Professional feed cut", prompt: "Polished feed video with a premium business visual, readable center framing, smooth camera motion, and a confident call-to-action finish",
  },
  {
    id: "launch-teaser", label: "Launch Teaser", use: "Product launch", modality: "video", aspect: "16:9", duration: 15, style: "Neon",
    note: "Punchy reveal clip", prompt: "Short launch teaser with dramatic lighting, one memorable visual idea, controlled camera movement, and a punchy ending",
  },
  {
    id: "youtube-trailer", label: "YouTube Trailer", use: "Wide trailer", modality: "video", aspect: "16:9", duration: 30, style: "Cinematic",
    note: "Full trailer arc", prompt: "Cinematic wide trailer with establishing shot, product reveal, proof moments, and a confident final title card",
  },
  {
    id: "product-demo", label: "Product Demo", use: "Sales enablement", modality: "video", aspect: "16:9", duration: 15, style: "Product",
    note: "Feature walkthrough", prompt: "Clean product demo video showing the interface or offer in motion, clear feature beats, realistic pacing, and a polished final frame",
  },
];

/* Customer-safe display names for render lanes; option values stay untouched
   so requests keep sending model ids the backend understands. */
const LANE_LABELS = {
  "gpt_image_2": "GPT Image 2",
  "nano_banana_2": "Nano Banana 2",
  "chatgpt_image": "ChatGPT Images",
  "chatgpt_image_high": "ChatGPT Images · high detail",
  "chatgpt_image_edit": "ChatGPT Image Edit",
  "marketing_studio_image": "Campaign image",
  "seedance_2_0": "Seedance 2.0",
  "seedance_2_0_pro": "Seedance 2.0 Pro",
  "kling3_0": "Kling 3.0",
  "soul_v2": "Soul V2",
  "cinema": "Cinema",
  "cast": "Cast",
  "location": "Location",
  "marketing_studio_video": "Campaign video",
  "gpt-image-1": "Generated stills",
  "sora-2": "Story motion",
  "gen-4": "Feature motion",
  "gen-3-alpha-turbo": "Rapid motion",
  "frames": "Frame stills",
  "flux-1.1-pro": "Photoreal pro",
  "flux-dev": "Photoreal draft",
  "flux-kontext": "Context retouch",
};
const laneLabel = (m) => LANE_LABELS[m] || String(m || "").replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const SOCIAL_LOGIN_URLS = {
  instagram: "https://www.instagram.com/accounts/login/",
  tiktok: "https://www.tiktok.com/login",
  youtube: "https://accounts.google.com/",
  facebook: "https://www.facebook.com/login",
  x: "https://x.com/i/flow/login",
  linkedin: "https://www.linkedin.com/login",
  pinterest: "https://www.pinterest.com/login/",
};
let socialNotice = "";
const HERMES_EXTENSION_PROTOCOL = "phantomforce.hermes.extension.v1";
const HERMES_EXTENSION_KEY = "pf.hermes.extension.connect.v1";
let mediaSettingsMount = null;
let mediaSettingsOpts = {};
let hermesExtensionListenerReady = false;
let socialOAuthListenerReady = false;
let socialBridgePollTimer = 0;
let mediaSettingsScope = "";
const currentSocialScope = () => JSON.stringify([currentTenantId(), accessSession.token?.() || "", accessSession.get?.()?.sessionId || ""]);
let socialOAuthState = {
  loaded: false,
  loading: false,
  error: "",
  connectors: [],
  preflight: null,
};

function cleanSocialHandle(value = "") {
  return String(value || "")
    .trim()
    .replace(/^https?:\/\/(www\.)?/i, "")
    .replace(/^(instagram\.com|tiktok\.com|youtube\.com|youtu\.be|facebook\.com|x\.com|twitter\.com|linkedin\.com|pinterest\.com)\//i, "")
    .replace(/^@+/, "")
    .replace(/^in\//i, "")
    .replace(/^company\//i, "")
    .replace(/[/?#].*$/, "")
    .trim();
}
function normalizeSocialUrl(value = "") {
  const text = String(value || "").trim();
  if (!text || text === "https://") return "";
  return /^https?:\/\//i.test(text) ? text : `https://${text}`;
}
function socialProfileFromHandle(platformId, handle = "") {
  const h = cleanSocialHandle(handle);
  if (!h) return "";
  if (platformId === "instagram") return `https://www.instagram.com/${h}/`;
  if (platformId === "tiktok") return `https://www.tiktok.com/@${h}`;
  if (platformId === "youtube") return `https://www.youtube.com/@${h}`;
  if (platformId === "facebook") return `https://www.facebook.com/${h}`;
  if (platformId === "x") return `https://x.com/${h}`;
  if (platformId === "linkedin") return `https://www.linkedin.com/company/${h}/`;
  if (platformId === "pinterest") return `https://www.pinterest.com/${h}/`;
  return "";
}
function socialProfileTarget(account) {
  return normalizeSocialUrl(account.url) || socialProfileFromHandle(account.id, account.handle);
}
function socialLoginTarget(account) {
  return SOCIAL_LOGIN_URLS[account.id] || socialProfileTarget(account) || "about:blank";
}
function socialAuthHeaders(extra = {}) {
  const token = typeof accessSession?.token === "function" ? accessSession.token() : "";
  const sessionId = typeof accessSession?.get === "function" ? accessSession.get()?.sessionId : "";
  return { ...extra, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(sessionId ? { "x-phantomforce-session": sessionId } : {}) };
}
function canManageSocialProviderApps() {
  const active = typeof accessSession?.get === "function" ? accessSession.get() : null;
  return Boolean(active?.canManageAccess || active?.isSuperAdmin);
}
async function beginSocialAccountConnection(account) {
  if (!["facebook", "instagram", "youtube", "tiktok", "x", "linkedin", "pinterest"].includes(account?.id)) return;
  mediaSettingsOpts.openWorkspace?.("business-social");
}
async function refreshSocialOAuthStatus({ force = false } = {}) {
  if (socialOAuthState.loading || (socialOAuthState.loaded && !force)) return socialOAuthState;
  const capturedScope = mediaSettingsScope, tenantId = currentTenantId();
  socialOAuthState = { ...socialOAuthState, loading: true, error: "" };
  try {
    const response = await fetch("/phantom-ai/ops/social-analytics/status", {
      cache: "no-store", headers: socialAuthHeaders({ "x-phantomforce-business": tenantId }),
    });
    const json = await response.json().catch(() => ({}));
    if (capturedScope !== currentSocialScope() || capturedScope !== mediaSettingsScope || !mediaSettingsMount?.isConnected) return socialOAuthState;
    if (!response.ok || json.tenant_id !== tenantId) throw new Error("Account connection status is unavailable. Open Social accounts and refresh.");
    socialOAuthState = {
      loaded: true,
      loading: false,
      error: "",
      connectors: Array.isArray(json?.social_analytics?.connectors) ? json.social_analytics.connectors : [],
      preflight: json?.social_analytics?.oauthPreflight || null,
    };
  } catch (error) {
    if (capturedScope !== currentSocialScope() || capturedScope !== mediaSettingsScope || !mediaSettingsMount?.isConnected) return socialOAuthState;
    socialOAuthState = {
      ...socialOAuthState,
      loaded: true,
      loading: false,
      error: error?.message || "OAuth status could not be checked.",
    };
  }
  rerenderMediaSettings();
  return socialOAuthState;
}
function socialConnectorFor(platform) {
  return socialOAuthState.connectors.find((connector) => connector.id === platform) || null;
}
function ensureSocialOAuthCompletionListener() {
  if (socialOAuthListenerReady || typeof window === "undefined") return;
  socialOAuthListenerReady = true;
  const refreshWhenReturned = () => {
    if (mediaSettingsMount?.isConnected && mediaSettingsScope === currentSocialScope()) void refreshSocialOAuthStatus({ force: true });
  };
  window.addEventListener(GENERIC_SOCIAL_CHANGED_EVENT, event => {
    if (event.detail?.tenant_id === currentTenantId() && ["tiktok", "x", "linkedin", "pinterest"].includes(event.detail?.platform)) refreshWhenReturned();
  });
  window.addEventListener("focus", refreshWhenReturned);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshWhenReturned(); });
}
function socialStatusLabel(account) {
  const connector = socialConnectorFor(account.id);
  if (connector?.configured) return "live authorized";
  if (socialOAuthState.loading) return "checking connection";
  const st = socialStatus(account);
  if (account.connectMode === "live-api" && account.analytics?.live) return "live OAuth";
  if (st === "linked") return "handle saved — not connected";
  if (account.handle) return "handle saved — not connected";
  if (st === "pending") return "connecting";
  return "ready to connect";
}
function socialPostingState(account) {
  const connector = socialConnectorFor(account.id);
  if (connector?.configured) return "live feed + posting gated";
  if (socialOAuthState.loading) return "checking connection";
  const st = socialStatus(account);
  if (account.connectMode === "live-api" && account.analytics?.live) return "live data";
  if (account.analytics) return "report imported";
  if (st === "linked") return "OAuth needed";
  if (account.handle) return "handle ready";
  if (st === "pending") return "connecting";
  return "connect account";
}
function socialActionLabel(account) {
  const connector = socialConnectorFor(account.id);
  if (account.connectMode === "live-api" && account.analytics?.live) return `Sync ${account.name}`;
  if (connector?.configured) return `Reconnect ${account.name}`;
  if (socialOAuthState.loading) return "Checking…";
  if (!connector?.oauthConfigured) return canManageSocialProviderApps() ? `Set up ${account.name}` : "Owner setup required";
  return `Connect ${account.name}`;
}
function clampHermesText(value = "", limit = 180) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}
function redactHermesVisibleText(value = "", limit = 180) {
  return clampHermesText(String(value || "")
    .replace(/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]")
    .replace(/\bBearer\s+[^\s'"`;&]+/gi, "Bearer [REDACTED_BEARER]")
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "[REDACTED_SECRET]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/g, "[REDACTED_SECRET]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[REDACTED_JWT]")
    .replace(/\b(api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|session[_-]?token|client[_-]?secret|password|passwd|secret|private[_-]?key)\b["'`]?\s*[:=]\s*["'`]?([^\s'"`;&]+)/gi, (_match, key) => `${key}=[REDACTED_SECRET]`), limit);
}
function loadHermesExtensionState() {
  try {
    return JSON.parse(workspaceStorageGetItem(HERMES_EXTENSION_KEY) || "{}") || {};
  } catch {
    return {};
  }
}
function saveHermesExtensionState(patch = {}) {
  const next = {
    ...loadHermesExtensionState(),
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  try { workspaceStorageSetItem(HERMES_EXTENSION_KEY, JSON.stringify(next)); } catch {}
  return next;
}
function sanitizeHermesProfilePacket(payload = {}) {
  const platform = String(payload.platform || "").toLowerCase().trim();
  if (!PLATFORMS.some((p) => p.id === platform)) {
    return { ok: false, reason: "unsupported platform" };
  }
  const url = normalizeSocialUrl(payload.url || "");
  const handle = cleanSocialHandle(payload.handle || url);
  return {
    ok: Boolean(url || handle),
    platform,
    handle,
    url,
    displayName: redactHermesVisibleText(payload.displayName || ""),
    pageTitle: redactHermesVisibleText(payload.pageTitle || ""),
    source: "hermes-extension",
    sourceTab: redactHermesVisibleText(payload.sourceTab || "visible social profile", 80),
    connectedAt: payload.capturedAt || new Date().toISOString(),
    userConfirmed: Boolean(payload.userConfirmed),
    safety: {
      cookiesRead: false,
      passwordsRead: false,
      tokensRead: false,
      privateMessagesRead: false,
      browserHistoryRead: false,
    },
  };
}
function rerenderMediaSettings() {
  if (mediaSettingsMount) renderMediaSettings(mediaSettingsMount, mediaSettingsOpts);
}
function socialAccountName(platform = "") {
  return PLATFORMS.find((p) => p.id === platform)?.name || "the platform";
}
function applyHermesProfilePacket(payload = {}) {
  const packet = sanitizeHermesProfilePacket(payload);
  const pendingPlatform = String(loadHermesExtensionState().pendingPlatform || "").toLowerCase().trim();
  if (!packet.ok) {
    socialNotice = pendingPlatform
      ? `${socialAccountName(pendingPlatform)} sign-in is open. PhantomForce will link it automatically when the browser bridge sees the signed-in public profile.`
      : "Sign-in did not find a supported public social profile yet. Open the platform sign-in once, then return here.";
    saveHermesExtensionState({ detected: true, lastSeenAt: new Date().toISOString(), lastResult: "unsupported" });
    rerenderMediaSettings();
    return;
  }
  if (pendingPlatform && packet.platform !== pendingPlatform) {
    socialNotice = `${socialAccountName(pendingPlatform)} is still waiting. Ignored a saved ${socialAccountName(packet.platform)} profile so the wrong profile was not changed.`;
    saveHermesExtensionState({ detected: true, lastSeenAt: new Date().toISOString(), lastResult: "platform_mismatch" });
    rerenderMediaSettings();
    return;
  }
  const accounts = loadSocialAccounts();
  const account = accounts.find((row) => row.id === packet.platform);
  if (!account) return;
  account.handle = packet.handle || account.handle || "";
  account.url = packet.url || socialProfileFromHandle(account.id, account.handle);
  account.enabled = true;
  account.connectMode = "hermes-extension";
  account.lastConnectAt = packet.connectedAt;
  account.hermesProof = packet;
  saveSocialAccounts(accounts);
  saveHermesExtensionState({
    detected: true,
    lastSeenAt: new Date().toISOString(),
    lastLinkedPlatform: packet.platform,
    pendingPlatform: "",
    lastResult: "linked",
  });
  socialNotice = `${account.name} profile saved from the visible browser page. This stores public identity fields only and does not authorize analytics APIs.`;
  rerenderMediaSettings();
}
function handleHermesExtensionPageMessage(event) {
  if (event.source !== window) return;
  const data = event.data || {};
  if (data.protocol !== HERMES_EXTENSION_PROTOCOL) return;
  if (data.type === "PF_HERMES_EXTENSION_READY") {
    saveHermesExtensionState({
      detected: true,
      version: redactHermesVisibleText(data.payload?.version || "", 80),
      lastSeenAt: new Date().toISOString(),
    });
    rerenderMediaSettings();
    return;
  }
  if (data.type === "PF_HERMES_LINK_CURRENT_TAB_RESULT") {
    applyHermesProfilePacket(data.payload || {});
  }
}
function ensureHermesExtensionListener() {
  if (hermesExtensionListenerReady || typeof window === "undefined") return;
  hermesExtensionListenerReady = true;
  window.addEventListener("message", handleHermesExtensionPageMessage);
  setTimeout(() => requestHermesExtensionPing(), 300);
}
function requestHermesExtensionPing() {
  if (typeof window === "undefined") return;
  window.postMessage({
    protocol: HERMES_EXTENSION_PROTOCOL,
    type: "PF_HERMES_EXTENSION_PING",
    requestedAt: new Date().toISOString(),
    forbiddenFields: ["cookies", "passwords", "tokens", "privateMessages", "browserHistory"],
  }, window.location.origin);
}
function requestHermesExtensionProfileLink(targetPlatform = "", options = {}) {
  if (typeof window === "undefined") return;
  if (!options.quiet) {
    socialNotice = `${socialAccountName(targetPlatform)} sign-in requested. PhantomForce will link it from the browser bridge using public profile fields only.`;
  }
  saveHermesExtensionState({ pendingPlatform: targetPlatform || "", lastLinkRequestedAt: new Date().toISOString() });
  window.postMessage({
    protocol: HERMES_EXTENSION_PROTOCOL,
    type: "PF_HERMES_LINK_CURRENT_TAB_REQUEST",
    requestedAt: new Date().toISOString(),
    userConfirmed: true,
    preferredPlatform: targetPlatform || "",
    allowedFields: ["platform", "handle", "url", "displayName", "pageTitle"],
    forbiddenFields: ["cookies", "passwords", "tokens", "privateMessages", "browserHistory"],
  }, window.location.origin);
  if (!options.quiet) rerenderMediaSettings();
}
function startSocialBridgePolling(targetPlatform = "") {
  if (typeof window === "undefined" || !targetPlatform) return;
  if (socialBridgePollTimer) clearInterval(socialBridgePollTimer);
  let attempts = 0;
  const tick = () => {
    attempts += 1;
    requestHermesExtensionProfileLink(targetPlatform, { quiet: true });
    if (attempts >= 24 && socialBridgePollTimer) {
      clearInterval(socialBridgePollTimer);
      socialBridgePollTimer = 0;
    }
  };
  setTimeout(tick, 900);
  socialBridgePollTimer = setInterval(tick, 2500);
}

/* ---------------- config ---------------- */
export function loadCfg() {
  let saved = {};
  try { saved = JSON.parse(workspaceStorageGetItem(CFG_KEY) || "{}"); } catch {}
  const providers = DEFAULT_PROVIDERS.map((p) => {
    const savedProviders = saved.providers || {};
    const s = savedProviders[p.id] || {};
    return {
      ...p,
      enabled: s.enabled != null ? s.enabled : p.enabled,
      endpoint: s.endpoint || "",
      localKey: s.localKey || "",
      defaultModel: s.defaultModel || {},
    };
  });
  // Keep older saved accounts working, but do not surface legacy provider ids.
  for (const c of saved.customProviders || []) {
    const id = normalizeLaneId(c.id);
    if (id === PRIMARY_MEDIA_LANE && providers.some((p) => p.id === PRIMARY_MEDIA_LANE)) continue;
    if (id === IMAGE_MEDIA_LANE && providers.some((p) => p.id === IMAGE_MEDIA_LANE)) continue;
    providers.push({ ...c, id, custom: true });
  }
  const savedRouting = saved.routing || {};
  return {
    providers,
    endpointBase: saved.endpointBase || "",
    routing: {
      image: normalizeLaneId(savedRouting.image || IMAGE_MEDIA_LANE) === PRIMARY_MEDIA_LANE ? IMAGE_MEDIA_LANE : normalizeLaneId(savedRouting.image || IMAGE_MEDIA_LANE),
      video: normalizeLaneId(savedRouting.video || PRIMARY_MEDIA_LANE),
      enhance: normalizeLaneId(savedRouting.enhance || "claude"),
    },
    customProviders: saved.customProviders || [],
    credits: saved.credits != null ? saved.credits : 480,
    requireApproval: saved.requireApproval != null ? saved.requireApproval : false,
  };
}
export function saveCfg(cfg) {
  const providers = {};
  for (const p of cfg.providers) {
    if (p.custom) continue;
    providers[p.id] = { enabled: p.enabled, endpoint: p.endpoint || "", localKey: p.localKey || "", defaultModel: p.defaultModel || {} };
  }
  const out = {
    providers,
    endpointBase: cfg.endpointBase || "",
    routing: cfg.routing,
    customProviders: cfg.providers.filter((p) => p.custom),
    credits: cfg.credits,
    requireApproval: cfg.requireApproval,
  };
  try { workspaceStorageSetItem(CFG_KEY, JSON.stringify(out)); } catch {}
}
const provider = (cfg, id) => cfg.providers.find((p) => p.id === id);
const providersFor = (cfg, modality) => cfg.providers.filter((p) => p.enabled && p.modalities.includes(modality));
function isOwnerMediaWorkspace(tenant = currentTenantId()) {
  return ["phantomforce", "phantomforce-owner", "phantomforce-internal"].includes(tenant);
}
function genBase(cfg) {
  if (cfg.endpointBase) return cfg.endpointBase.replace(/\/+$/, "");
  if (!isOwnerMediaWorkspace()) return "/api/business-workspaces/media";
  return (location.hostname === "127.0.0.1" || location.hostname === "localhost")
    ? "http://127.0.0.1:8788" : "https://ai.phantomforce.online";
}

/* ---------------- engine health (shared by doctor + generate) ----------------
   Lanes, best first:
   - Media service: same-origin /api/creative-engine/status for connected boxes.
   - API lane: the ai-proxy with a server-side media key.
   - Legacy bridge lane: same-origin Media Lab draft/status route for older boxes. */
let engineHealth = { scope: "", at: 0, engine: null, studio: false, proxy: false, media: {}, bridge: false, bridgeAuth: false, hasToken: false };
let lastRenderIssue = null;   // most recent failed render — the doctor reports it over a rosy probe
async function checkEngineHealth(cfg, force = false) {
  const now = Date.now();
  const scope = nativeMediaScope(), tenant = currentTenantId();
  const ownerLane = isOwnerMediaWorkspace(tenant);
  if (!force && scope === engineHealth.scope && now - engineHealth.at < 60000) return engineHealth;
  const next = { scope, at: now, engine: null, studio: false, studioCli: null, studioCliDetail: "", proxy: false, media: {}, bridge: false, bridgeAuth: false, hasToken: !!accessSession.token() };
  const probe = async (url, ms, headers) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ms);
    try { return await fetch(url, { signal: ctrl.signal, headers }); }
    finally { clearTimeout(t); }
  };
  const token = accessSession.token();
  const auth = { ...(token ? { Authorization: `Bearer ${token}` } : {}), "x-phantomforce-business": tenant };
  const jobs = [
    ...(ownerLane ? [(async () => {
      const r = await probe("/api/creative-engine/status", 9000, auth);
      const d = await r.json().catch(() => null);
      if (r.ok && d && d.transport) next.engine = d;
    })(),
    (async () => {
      const r = await probe("/health", 3000);
      const d = await r.json().catch(() => null);
      if (r.ok && d && d.ok && /admin-static/i.test(String(d.service || ""))) {
        next.studio = true;
        next.studioCli = null;
        next.studioCliDetail = "";
      }
    })(),
    (async () => {
      const r = await probe("/phantom-ai/media-lab/creative/status", 4000, auth);
      const d = await r.json().catch(() => null);
      if (!d) return;                                    // static 404 → no bridge
      if (r.ok && d.ok) { next.bridge = true; next.bridgeAuth = true; return; }
      // 401/403 JSON = Hermes answered, session just isn't authorized;
      // the proxy's 502 "Admin API unavailable." = Hermes is truly down.
      if ((r.status === 401 || r.status === 403) && !/unavailable/i.test(String(d.error || ""))) next.bridge = true;
    })()] : []),
    (async () => {   // API lane: remote ai-proxy
      const base = genBase(cfg);
      const r = await probe(`${base}/health`, 5000, base.startsWith("/") ? auth : undefined);
      const d = await r.json().catch(() => null);
      if (d && d.ok) { next.proxy = true; next.media = d.media || {}; }
    })(),
  ];
  await Promise.allSettled(jobs);
  if (scope === nativeMediaScope()) engineHealth = next;
  return next;
}
function renderLaneReady(health, providerId = PRIMARY_MEDIA_LANE) {
  const h = health || {};
  const engine = h.engine || null;
  const tools = Array.isArray(engine?.tools) ? engine.tools : [];
  const ownerRenderTool = tools.some((tool) => tool?.available !== false && /render/i.test(String(tool?.name || "")));
  const ownerCliReady = engine?.cliFallbackEnabled === true && engine?.higgsfield?.cli?.present !== false;
  if (providerId === IMAGE_MEDIA_LANE && h.bridge && h.bridgeAuth) return true;
  if (providerId === PRIMARY_MEDIA_LANE && engine?.status === "connected" && (ownerRenderTool || ownerCliReady || engine?.higgsfield?.availableThroughHermes)) return true;
  if (h.media?.[providerId]) return true;
  return false;
}
function engineAttention(health, providerId = PRIMARY_MEDIA_LANE) {
  const h = health || {};
  if (renderLaneReady(h, providerId)) return "";
  if (h.engine?.status === "error" || h.engine?.status === "not_configured") return h.engine?.message || "Media engine needs attention.";
  if (h.bridge && !h.bridgeAuth) return "Your admin session needs a refresh.";
  if (h.proxy) return "Media generation is not connected yet.";
  return "Media engine is offline.";
}
function updateEngineMini(root, state, label, title = "") {
  const mini = root?.querySelector?.("[data-ml-engine-mini]");
  if (!mini) return;
  mini.classList.toggle("is-ready", state === "ok");
  mini.classList.toggle("is-warn", state === "warn");
  mini.classList.toggle("is-down", state === "down");
  mini.classList.toggle("is-checking", state === "checking");
  mini.title = title || label || "";
  const text = mini.querySelector("[data-ml-engine-mini-label]");
  if (text) text.textContent = label;
}
async function refreshEngineMini(root, cfg, force = false) {
  const hasLane = providersFor(cfg, "image").length + providersFor(cfg, "video").length > 0;
  if (!hasLane) {
    updateEngineMini(root, "down", "Engine off", "No media engine is enabled.");
    return;
  }
  updateEngineMini(root, "checking", "Checking engine", "Checking the media engine.");
  const h = await checkEngineHealth(cfg, force).catch(() => engineHealth);
  const providerId = genState.provider || PRIMARY_MEDIA_LANE;
  if (lastRenderIssue) {
    updateEngineMini(root, "warn", "Needs attention", explainMediaFailure(lastRenderIssue.reason, lastRenderIssue.detail, lastRenderIssue.lane) || "The last render did not finish.");
  } else if (renderLaneReady(h, providerId)) {
    updateEngineMini(root, "ok", "Engine ready", "Media Lab can generate through the active owner render lane.");
  } else {
    const detail = engineAttention(h, providerId);
    updateEngineMini(root, /sign|session|auth/i.test(detail) ? "warn" : "down", /sign|session|auth/i.test(detail) ? "Needs sign-in" : "Engine offline", detail);
  }
}

/* ---------------- generation client ---------------- */
function cleanBrief(value = "", limit = 2200) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);
}
function normalizeCinematicModel(req = {}) {
  if (normalizeLaneId(req.provider) !== PRIMARY_MEDIA_LANE) return req.model || "";
  return ["seedance_2_0", "seedance_2_0_pro", "kling3_0", "soul_v2", "cinema", "cast", "location", "marketing_studio_video"].includes(req.model) ? req.model : "seedance_2_0";
}
function normalizeChatGptImageModel(req = {}) {
  return ["chatgpt_image", "chatgpt_image_high", "chatgpt_image_edit"].includes(req.model) ? req.model : "chatgpt_image";
}
function buildGenerationSpec(req = {}) {
  const params = req.params || {};
  const rawPrompt = cleanBrief(req.prompt);
  const negative = cleanBrief(req.negative, 700);
  const providerId = normalizeLaneId(req.provider || (req.modality === "video" ? PRIMARY_MEDIA_LANE : IMAGE_MEDIA_LANE));
  const model = providerId === IMAGE_MEDIA_LANE ? normalizeChatGptImageModel(req) : normalizeCinematicModel(req) || req.model || "";
  /* THE PROMPT IS THE PROMPT. Diffusion models are caption-matchers, not
     instruction-followers: meta-text like "Output: image. Frame: 1:1.
     Honor the request literally" gets DRAWN, not obeyed — it was actively
     destroying prompt fidelity. Aspect, count, duration, negative, and the
     reference image all travel as structured API fields; the only thing we
     may append is a short photography-language style tag. */
  const STYLE_TAGS = {
    "Cinematic": "cinematic lighting, film still",
    "Product": "clean product photography, studio lighting",
    "Portrait": "portrait photography, shallow depth of field",
    "Neon": "neon glow, night, vibrant colors",
    "Editorial": "editorial photography, magazine quality",
    "3D render": "polished 3d render",
    "Analog film": "analog film photo, natural grain",
  };
  const styleTag = req.style && req.style !== "None" && !rawPrompt.toLowerCase().includes(String(req.style).toLowerCase())
    ? (STYLE_TAGS[req.style] || String(req.style).toLowerCase())
    : "";
  const providerPromptParts = styleTag ? `${rawPrompt}, ${styleTag}` : rawPrompt;
  return {
    original_prompt: rawPrompt,
    provider_prompt: cleanBrief(providerPromptParts, 2600),
    negative_prompt: negative,
    modality: req.modality === "video" ? "video" : "image",
    provider: providerId,
    model,
    preset: req.preset || "Custom",
    style: req.style || "None",
    aspect: params.aspect || "1:1",
    count: Math.max(1, Math.min(4, Number(params.count || 1))),
    duration: Math.max(2, Math.min(30, Number(params.duration || 6))),
    quality: params.quality || "standard",
    reference_attached: !!req.ref,
  };
}
function normalizeGeneratedAssets(list = [], req = {}, spec = {}) {
  return (Array.isArray(list) ? list : [])
    .map((asset) => ({
      type: asset?.type || spec.modality || req.modality,
      url: asset?.url || asset?.image_url || asset?.video_url || asset?.src || "",
      meta: {
        ...(asset?.meta || {}),
        prompt: spec.original_prompt || req.prompt,
        provider_prompt: spec.provider_prompt,
        generation_spec: spec,
      },
    }))
    .filter((asset) => asset.url);
}
function cinematicDraftMode(req = {}, spec = {}) {
  const model = spec.model || normalizeCinematicModel(req);
  if (model === "marketing_studio_video") return "marketing";
  return spec.modality === "image" ? "image" : "video";
}
function cinematicResolution(spec = {}) {
  if (spec.quality === "high") return spec.modality === "image" ? "2k" : "1080p";
  return spec.modality === "image" ? "1k" : "720p";
}
async function draftCinematicRequest(req = {}, spec = {}) {
  const token = accessSession.token();
  if (normalizeLaneId(req.provider) !== PRIMARY_MEDIA_LANE) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const response = await fetch("/phantom-ai/media-lab/creative/draft", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        tenant_id: currentTenantId(),
        prompt: spec.provider_prompt,
        mode: cinematicDraftMode(req, spec),
        model: spec.model,
        duration: String(spec.duration),
        aspect_ratio: spec.aspect,
        resolution: cinematicResolution(spec),
        media_role: req.ref ? "start-image" : "image",
        product_url: "",
        generate_audio: "",
      }),
      signal: ctrl.signal,
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload?.ok) return null;
    return payload.draft || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
async function generateChatGptImageRequest(req = {}, spec = {}, externalSignal = null) {
  const token = accessSession.token();
  const ctrl = new AbortController();
  const signal = externalSignal && typeof AbortSignal.any === "function"
    ? AbortSignal.any([ctrl.signal, externalSignal])
    : externalSignal || ctrl.signal;
  const timer = setTimeout(() => ctrl.abort(), 12 * 60_000);
  try {
    const response = await fetch("/phantom-ai/media-lab/chatgpt-image/generate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        tenant_id: currentTenantId(),
        prompt: spec.provider_prompt,
        original_prompt: spec.original_prompt,
        model: spec.model,
        aspect_ratio: spec.aspect,
        count: spec.count,
        quality: spec.quality,
        reference_image: req.ref || "",
      }),
      signal,
    });
    const payload = await response.json().catch(() => null);
    if (payload?.approval_required) return { assets: [], live: false, approvalRequired: true, spec, message: payload.message || "" };
    if (!response.ok || !payload?.ok) {
      return {
        assets: [],
        live: false,
        spec,
        fallbackReason: payload?.error || `chatgpt_bridge_http_${response.status}`,
        fallbackDetail: cleanBrief(payload?.message || payload?.detail || "", 220),
      };
    }
    const assets = normalizeGeneratedAssets(payload.assets || [], req, spec);
    if (assets.length) return { assets, live: true, spec, provider: IMAGE_MEDIA_LANE, model: payload.model || spec.model };
    return {
      assets: [],
      live: false,
      spec,
      fallbackReason: "chatgpt_bridge_no_image",
      fallbackDetail: cleanBrief(payload.message || "ChatGPT Bridge completed without returning an image file.", 220),
    };
  } catch (error) {
    if (externalSignal?.aborted) throw error;
    return {
      assets: [],
      live: false,
      spec,
      fallbackReason: error?.name === "AbortError" ? "chatgpt_bridge_timeout" : "chatgpt_bridge_unreachable",
      fallbackDetail: cleanBrief(error?.message || "", 220),
    };
  } finally {
    clearTimeout(timer);
  }
}
// Returns { assets:[{type,url,meta}], live:boolean } — never throws; falls back
// to a procedural preview so Media Lab is always usable.
async function generate(cfg, req, externalSignal = null) {
  const base = genBase(cfg);
  req = { ...req, provider: normalizeLaneId(req.provider || (req.modality === "video" ? PRIMARY_MEDIA_LANE : IMAGE_MEDIA_LANE)) };
  const p = provider(cfg, req.provider) || {};
  const spec = buildGenerationSpec(req);
  const health = await checkEngineHealth(cfg).catch(() => engineHealth);
  const ownerLane = isOwnerMediaWorkspace();
  if (req.provider === IMAGE_MEDIA_LANE && ownerLane) {
    const out = await generateChatGptImageRequest(req, spec, externalSignal);
    if (out.assets?.length || out.approvalRequired) return out;
    const assets = [];
    for (let i = 0; i < spec.count; i++) assets.push(previewAsset({ ...req, prompt: spec.provider_prompt, params: { ...req.params } }, i, { spec, fallbackReason: out.fallbackReason || "chatgpt_bridge_no_image", fallbackDetail: out.fallbackDetail }));
    return { ...out, assets };
  }
  /* BACKEND LANE FIRST: the same-origin PhantomForce backend brokers the
     brief and returns either real assets or an approval-safe preview packet. */
  const backendLane = req.provider === PRIMARY_MEDIA_LANE && !p.endpoint
    && (!!health.engine || (health.studio && health.studioCli !== false));
  const url = p.endpoint || (backendLane ? "/generate" : `${base}/generate`);
  /* LEGACY DIRECT QUEUE: no newer backend on this origin, but the older
     same-origin draft route answers. */
  if (ownerLane && req.provider === PRIMARY_MEDIA_LANE && !backendLane && !health.media[PRIMARY_MEDIA_LANE] && health.bridge) {
    const draft = await draftCinematicRequest({ ...req, prompt: spec.provider_prompt, model: spec.model }, spec);
    if (draft) {
      const assets = [];
      for (let i = 0; i < (req.modality === "video" ? 1 : spec.count); i++) {
        assets.push(previewAsset({ ...req, prompt: spec.provider_prompt, params: { ...req.params } }, i, { spec, queued: true, draft }));
      }
      return { assets, live: false, queued: true, spec, draft };
    }
  }
  const providerReq = {
    ...req,
    tenant_id: currentTenantId(),
    model: spec.model,
    prompt: spec.provider_prompt,
    original_prompt: spec.original_prompt,
    negative: spec.negative_prompt,
    generation_spec: spec,
    params: {
      ...(req.params || {}),
      aspect: spec.aspect,
      count: spec.modality === "video" ? 1 : spec.count,
      quality: spec.quality,
      duration: spec.duration,
    },
  };
  const ctrl = new AbortController();
  const signal = externalSignal && typeof AbortSignal.any === "function"
    ? AbortSignal.any([ctrl.signal, externalSignal])
    : externalSignal || ctrl.signal;
  const timer = setTimeout(() => ctrl.abort(), spec.modality === "video" ? 31 * 60_000 : 16 * 60_000);
  let fallbackReason = "provider_unavailable";
  let fallbackDetail = "";
  try {
    const token = accessSession.token();
    const headers = {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(p.localKey ? { "x-provider-key": p.localKey } : {}),
      ...(url.startsWith("/") ? { "x-phantomforce-business": providerReq.tenant_id } : {}),
    };
    const r = await fetch(url, {
      method: "POST",
      headers,
      // async on the backend lane: the box answers instantly with a draft/job id
      // we poll, so a tunnel that cuts long requests can't kill it
      body: JSON.stringify(backendLane
        ? { ...providerReq, async: true, approved: req.approved === true, credit_warning_shown: req.creditWarningShown === true }
        : providerReq),
      signal,
    });
    let d = await r.json().catch(() => null);
    if (d && d.error === "approval_required") {
      return { assets: [], live: false, approvalRequired: true, transport: d.transport || "cli_fallback", spec, message: d.message || "" };
    }
    // background job: poll until it lands.
    // A draft packet is a quick tool call, not a render — it gets a
    // short leash so the UI never sits frozen for the render-length timeout.
    if (d && d.job && !d.queued && !(Array.isArray(d.assets) && d.assets.length)) {
      const jobKind = d.transport === "hermes_mcp" ? "draft" : "render";
      d = await pollStudioJob(d.job, spec, headers, jobKind, signal);
    }
    // Draft transport: the brief is queued as a draft — no credits spent
    if (d && d.queued && d.transport === "hermes_mcp") {
      const assets = [];
      for (let i = 0; i < (req.modality === "video" ? 1 : spec.count); i++) {
        assets.push(previewAsset({ ...req, prompt: spec.provider_prompt, params: { ...req.params } }, i, { spec, queued: true, draft: d.draft, via: "hermes" }));
      }
      return { assets, live: false, queued: true, transport: "hermes_mcp", spec, draft: d.draft };
    }
    if (d && Array.isArray(d.assets) && d.assets.length) {
      const assets = normalizeGeneratedAssets(d.assets, req, spec);
      if (assets.length) return { assets, live: true, spec, provider: d.provider || req.provider, model: d.model || spec.model };
    }
    fallbackReason = d?.blocked ? "blocked" : (d?.error || `provider_http_${r.status}`);
    fallbackDetail = cleanBrief(d?.message || "", 220);
  } catch (err) {
    if (externalSignal?.aborted) throw err;
    fallbackReason = err?.name === "AbortError" ? "provider_timeout" : "provider_unreachable";
  }
  finally { clearTimeout(timer); }
  const draft = ownerLane ? await draftCinematicRequest(providerReq, spec) : null;
  const assets = [];
  for (let i = 0; i < (providerReq.params.count || 1); i++) assets.push(previewAsset(providerReq, i, { spec, fallbackReason, draft }));
  return { assets, live: false, spec, fallbackReason, fallbackDetail, fallbackLane: url, draft };
}

/* Poll a Media Lab background job until it lands. Transient network blips while
   polling must NOT kill a render that's still cooking on the box.
   A DRAFT packet is a quick request, not a render — it gets
   a short leash (3 min) instead of the render-length timeout, so a slow/dead
   MCP lane surfaces as an honest timeout instead of a silent, endless spinner.
   Callers show their own elapsed-time feedback while this awaits. */
async function pollStudioJob(jobId, spec, headers, kind = "render", signal = null) {
  const startedAt = Date.now();
  const deadline = kind === "draft" ? startedAt + 3 * 60_000 : startedAt + (spec.modality === "video" ? 31 : 16) * 60_000;
  let misses = 0;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new DOMException("Media generation cancelled.", "AbortError");
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 5000);
      signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new DOMException("Media generation cancelled.", "AbortError"));
      }, { once: true });
    });
    try {
      const r = await fetch(`/generate/job/${encodeURIComponent(jobId)}`, { headers, signal });
      const d = await r.json().catch(() => null);
      if (r.status === 404) return { error: "job_lost", message: d?.message || "Media Lab restarted mid-render" };
      if (!d) continue;
      misses = 0;
      if (d.status === "done" || d.status === "failed" || d.status === "blocked") return d;
    } catch {
      if (++misses >= 24) return { error: "provider_unreachable", message: "lost contact with Media Lab for 2 minutes" };
    }
  }
  if (kind === "draft") return { error: "provider_timeout", message: "the draft tool call took longer than 3 minutes — the operator lane may be stuck" };
  return { error: "provider_timeout", message: "" };
}

/* Turn a raw Media Lab failure into the exact next move for the owner. */
function explainMediaFailure(reason = "", detail = "", lane = "") {
  const text = `${reason} ${detail}`.toLowerCase();
  if (reason === "blocked")
    return detail || "Media Lab is blocked — open the banner above for the exact reason";
  if (/enoent|not recognized|command not found|no such file/.test(text))
    return "Connect Media Lab, then Re-check";
  if (/login|logged|sign[ -]?in|auth|unauthoriz|credential|expired|forbidden/.test(text))
    return "Media Lab sign-in needs attention on the admin box, then Re-check";
  if (/quota|credit|insufficient|billing|payment|limit reached/.test(text))
    return "Media Lab is out of render credits — check your plan";
  if (/job_lost/.test(text))
    return "Media Lab restarted mid-render — run it again";
  if (/unreachable/.test(text))
    return "Media Lab did not answer — restart the media service, then Re-check";
  if (/timeout/.test(text))
    return "Media Lab took too long — run it again or drop the quality a notch";
  if (/admin_session_required/.test(text))
    return "this session isn't signed in as admin — sign in and try again";
  if (/no_assets/.test(text))
    return "Media Lab finished but returned no files — run it again or simplify the prompt";
  return detail ? `Media Lab said: ${detail}` : "";
}

async function enhancePrompt(cfg, prompt) {
  const base = genBase(cfg);
  try {
    const r = await fetch(`${base}/chat`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenant_id: currentTenantId(), message: `Rewrite this into a single vivid, specific image/video generation prompt (one line, no preamble): ${prompt}` }),
    });
    const d = await r.json().catch(() => null);
    if (d && d.reply) return String(d.reply).replace(/^["']|["']$/g, "").trim();
  } catch {}
  // local enrichment fallback
  const extras = ["cinematic lighting", "sharp focus", "high detail", "volumetric glow", "shallow depth of field", "8k"];
  const add = extras.filter((e) => !prompt.toLowerCase().includes(e.split(" ")[0])).slice(0, 3).join(", ");
  return `${prompt.trim()}, ${add}`;
}

/* ---------------- procedural preview (looks real, works offline) ---------------- */
function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0); }
function mulberry(seed) { return function () { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
function drawWrappedText(ctx, text, x, y, maxWidth, lineHeight, maxLines = 4) {
  const words = cleanBrief(text, 360).split(" ").filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width > maxWidth && line) {
      lines.push(line);
      line = word;
      if (lines.length >= maxLines) break;
    } else {
      line = next;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  lines.forEach((row, idx) => ctx.fillText(row, x, y + idx * lineHeight));
  return y + lines.length * lineHeight;
}
/* ---- prompt-aware sketching: the offline preview must LOOK like the ask.
   The prompt picks a palette and a scene archetype; the fallback becomes a
   directional storyboard frame instead of generic brand-colored noise. ---- */
const SCENE_PALETTES = [
  [/sunset|golden hour|dusk|dawn|sunrise|warm light|amber/i, ["#160802", "#5c1f06", "#c95d1a", "#ffb45e", "#ffe3b3"]],
  [/ocean|sea|beach|underwater|lake|river|wave|water/i, ["#0e021f", "#240555", "#3c0f8f", "#612fc9", "#2b2649"]],
  [/forest|jungle|garden|moss|greenery/i, ["#060414", "#130d3a", "#271f6b", "#564faf", "#2b2649"]],
  [/night|midnight|neon|cyber|synth|club|glow/i, ["#070313", "#1d0f3d", "#452a8a", "#8f5cff", "#8855f8"]],
  [/fire|flame|lava|explosion|crimson/i, ["#160303", "#4d0e05", "#a3300e", "#ff7a2f", "#ffd0a0"]],
  [/snow|winter|ice|arctic|frozen/i, ["#0e041c", "#29124e", "#633da0", "#2b2649", "#2b2649"]],
  [/luxury|gold|premium|elegant|champagne/i, ["#0a0804", "#2a2008", "#6b5316", "#c9a227", "#f4e3a1"]],
  [/city|urban|downtown|skyline|street|chicago|new york|architecture/i, ["#050a12", "#101d31", "#3c235e", "#623f96", "#2b2649"]],
];
function scenePalette(prompt) {
  for (const [re, pal] of SCENE_PALETTES) if (re.test(prompt)) return pal;
  return ["#060313", "#0f0730", "#201261", "#482fbf", "#2b2649"];   // brand emerald default
}
function sceneKind(prompt) {
  const s = String(prompt).toLowerCase();
  if (/skyline|cityscape|city|urban|downtown|street|building|chicago|new york|architecture/.test(s)) return "city";
  if (/portrait|person|man\b|woman|face|model|athlete|barber|chef|owner|team|people|client/.test(s)) return "portrait";
  if (/product|bottle|watch|shoe|sneaker|phone|device|\bcan\b|package|cosmetic|jar|box|merch|offer/.test(s)) return "product";
  if (/sunset|sunrise|mountain|beach|desert|ocean|lake|field|horizon|landscape|sky|forest|nature|road/.test(s)) return "landscape";
  if (/food|burger|pizza|coffee|plate|dish|restaurant|drink|cocktail|menu/.test(s)) return "food";
  return "abstract";
}
function drawScene(g, kind, pal, W, H, rng) {
  const glow = (x, y, r, color, a) => {
    const rad = g.createRadialGradient(x, y, 0, x, y, r);
    rad.addColorStop(0, color + Math.round(a * 255).toString(16).padStart(2, "0"));
    rad.addColorStop(1, color + "00");
    g.fillStyle = rad; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
  };
  if (kind === "landscape") {
    const horizon = H * (0.58 + rng() * 0.08);
    const sunX = W * (0.3 + rng() * 0.4);
    glow(sunX, horizon - H * 0.08, W * 0.34, pal[3], 0.55);
    g.fillStyle = pal[4]; g.beginPath(); g.arc(sunX, horizon - H * 0.08, W * 0.05, 0, TAU); g.fill();
    for (let band = 0; band < 3; band++) {          // layered terrain
      g.fillStyle = pal[Math.max(0, 1 - band)] + (band ? "e6" : "");
      g.beginPath(); g.moveTo(0, H);
      const by = horizon + band * H * 0.13;
      g.lineTo(0, by);
      for (let x = 0; x <= W; x += W / 7) g.lineTo(x, by - rng() * H * (0.06 - band * 0.015));
      g.lineTo(W, H); g.closePath(); g.fill();
    }
  } else if (kind === "city") {
    const horizon = H * 0.72;
    glow(W * 0.5, horizon - H * 0.2, W * 0.5, pal[3], 0.3);
    for (const [alpha, hMul, wMin] of [[0.75, 0.42, 26], [1, 0.3, 34]]) {   // two skyline depths
      g.globalAlpha = alpha;
      let x = -10;
      while (x < W) {
        const bw = wMin + rng() * 40, bh = H * (0.1 + rng() * hMul);
        g.fillStyle = pal[1];
        g.fillRect(x, horizon - bh, bw, bh);
        g.fillStyle = pal[4] + "55";                 // lit windows
        for (let wy = horizon - bh + 8; wy < horizon - 8; wy += 12) {
          for (let wx = x + 5; wx < x + bw - 6; wx += 11) if (rng() > 0.55) g.fillRect(wx, wy, 3.4, 4.6);
        }
        x += bw + 6 + rng() * 12;
      }
      g.globalAlpha = 1;
    }
    g.fillStyle = pal[0]; g.fillRect(0, horizon, W, H - horizon);
  } else if (kind === "portrait") {
    const cx = W / 2, cy = H * 0.46, r = Math.min(W, H) * 0.17;
    glow(cx - r * 1.6, cy - r, r * 3.4, pal[3], 0.4);        // key light
    g.fillStyle = pal[1];
    g.beginPath(); g.arc(cx, cy, r, 0, TAU); g.fill();       // head
    g.beginPath(); g.ellipse(cx, cy + r * 2.15, r * 1.9, r * 1.45, 0, Math.PI, 0); g.fill(); // shoulders
    g.strokeStyle = pal[4]; g.lineWidth = 3; g.lineCap = "round";
    g.beginPath(); g.arc(cx, cy, r + 2, -Math.PI * 0.85, -Math.PI * 0.15); g.stroke();       // rim light
  } else if (kind === "product") {
    const cx = W / 2, py = H * 0.72;
    glow(cx, H * 0.4, W * 0.3, pal[3], 0.5);                 // spotlight
    g.fillStyle = pal[1];
    g.beginPath(); g.ellipse(cx, py, W * 0.22, H * 0.045, 0, 0, TAU); g.fill();               // pedestal
    const pw = W * 0.16, ph = H * 0.34;
    const body = g.createLinearGradient(cx - pw / 2, 0, cx + pw / 2, 0);
    body.addColorStop(0, pal[2]); body.addColorStop(0.5, pal[4]); body.addColorStop(1, pal[1]);
    g.fillStyle = body;
    roundRect(g, cx - pw / 2, py - ph, pw, ph, 10); g.fill();                                 // the hero object
    g.globalAlpha = 0.25; g.scale(1, -0.4);
    roundRect(g, cx - pw / 2, -(py / 0.4) - ph, pw, ph, 10); g.fill();                        // reflection
    g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1;
  } else if (kind === "food") {
    const cx = W / 2, cy = H * 0.58;
    glow(cx, cy - H * 0.2, W * 0.3, pal[3], 0.4);
    g.fillStyle = pal[4]; g.beginPath(); g.ellipse(cx, cy, W * 0.26, W * 0.16, 0, 0, TAU); g.fill();  // plate
    g.fillStyle = pal[2]; g.beginPath(); g.ellipse(cx, cy - 6, W * 0.16, W * 0.1, 0, 0, TAU); g.fill(); // dish
    g.fillStyle = pal[1];
    for (let k = 0; k < 5; k++) { g.beginPath(); g.arc(cx + (rng() - 0.5) * W * 0.2, cy - 8 + (rng() - 0.5) * W * 0.09, 6 + rng() * 8, 0, TAU); g.fill(); }
  } else {
    for (let b = 0; b < 5; b++) {                            // abstract: palette-true blobs
      glow(rng() * W, rng() * H, (0.2 + rng() * 0.4) * W, pal[2 + Math.floor(rng() * 3)], 0.2 + rng() * 0.16);
    }
  }
}
function previewAsset(req, i, context = {}) {
  const spec = context.spec || buildGenerationSpec(req);
  const [, ar] = (req.modality === "video" ? VID_ASPECTS : IMG_ASPECTS).find(([k]) => k === req.params.aspect) || ["1:1", 1];
  const W = 640, H = Math.round(W / ar);
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d");
  const promptText = spec.original_prompt || req.prompt || "phantom";
  const seed = hashStr(promptText + "|" + req.style + "|" + i);
  const rng = mulberry(seed);
  const pal = scenePalette(promptText);
  const kind = sceneKind(promptText);
  // sky/base from the prompt's palette
  const g1 = g.createLinearGradient(0, 0, 0, H);
  g1.addColorStop(0, pal[0]); g1.addColorStop(0.55, pal[1]); g1.addColorStop(1, pal[0]);
  g.fillStyle = g1; g.fillRect(0, 0, W, H);
  drawScene(g, kind, pal, W, H, rng);
  // light flow-field haze for texture, tinted to the scene
  g.globalCompositeOperation = "screen";
  g.strokeStyle = pal[3];
  for (let s = 0; s < 120; s++) {
    let x = rng() * W, y = rng() * H;
    g.globalAlpha = 0.03 + rng() * 0.04;
    g.beginPath(); g.moveTo(x, y);
    for (let k = 0; k < 12; k++) {
      const a = (Math.sin(x * 0.01 + seed) + Math.cos(y * 0.012 - seed)) * Math.PI;
      x += Math.cos(a) * 7; y += Math.sin(a) * 7;
      g.lineTo(x, y);
    }
    g.lineWidth = 0.8 + rng() * 1.2; g.stroke();
  }
  g.globalAlpha = 1;
  g.globalCompositeOperation = "source-over";
  // vignette
  const vg = g.createRadialGradient(W / 2, H / 2, H * 0.2, W / 2, H / 2, H * 0.8);
  vg.addColorStop(0, "rgba(0,0,0,0)"); vg.addColorStop(1, "rgba(0,0,0,0.55)");
  g.fillStyle = vg; g.fillRect(0, 0, W, H);
  // video affordance
  if (req.modality === "video") {
    g.fillStyle = "rgba(4,2,10,0.5)"; g.beginPath(); g.arc(W / 2, H / 2, 34, 0, TAU); g.fill();
    g.fillStyle = "rgba(43,38,73,0.95)"; g.beginPath();
    g.moveTo(W / 2 - 10, H / 2 - 15); g.lineTo(W / 2 + 18, H / 2); g.lineTo(W / 2 - 10, H / 2 + 15); g.closePath(); g.fill();
  }
  // spec plate: the fallback should prove what was requested instead of posing
  // as a finished provider render.
  const plateW = Math.min(W - 32, Math.max(300, W * 0.74));
  const plateH = Math.min(H - 36, Math.max(118, H * 0.28));
  const px = 16;
  const py = Math.max(16, H - plateH - 18);
  g.fillStyle = "rgba(5,3,12, 0.72)";
  roundRect(g, px, py, plateW, plateH, 18);
  g.fill();
  g.strokeStyle = "rgba(43,38,73,0.36)";
  g.lineWidth = 1;
  roundRect(g, px, py, plateW, plateH, 18);
  g.stroke();
  g.fillStyle = "rgba(43,38,73,0.88)";
  g.font = "800 10px 'Spline Sans Mono', monospace";
  const plateTag = context.queued
    ? (context.via === "hermes" ? "QUEUED · FINAL REVIEW" : "RENDERING IN PHANTOMFORCE")
    : context.fallbackReason
      ? "OFFLINE SKETCH · " + String(context.fallbackReason).replace(/^provider_/i, "").replace(/_/g, " ").toUpperCase().slice(0, 26)
      : "PREVIEW";
  g.fillText(`${plateTag} · ${String(spec.aspect || "").toUpperCase()}`, px + 16, py + 25);
  g.fillStyle = "rgba(43,38,73,0.95)";
  g.font = "700 18px 'Instrument Sans', sans-serif";
  drawWrappedText(g, spec.original_prompt || req.prompt || "Untitled media generation", px + 16, py + 52, plateW - 32, 22, 3);
  g.fillStyle = "rgba(43,38,73,0.86)";
  g.font = "600 11px 'Spline Sans Mono', monospace";
  const tail = [
    spec.modality,
    spec.model ? laneLabel(spec.model) : "",
    spec.style && spec.style !== "None" ? spec.style : "",
    spec.duration && spec.modality === "video" ? `${spec.duration}s` : "",
  ].filter(Boolean).join(" · ");
  g.fillText(tail.slice(0, 78), px + 16, py + plateH - 18);
  return {
    type: req.modality,
    url: c.toDataURL("image/webp", 0.85),
    meta: {
      preview: true,
      prompt: spec.original_prompt || req.prompt,
      provider_prompt: spec.provider_prompt,
      generation_spec: spec,
      fallback_reason: context.fallbackReason || "",
      draft: context.draft || null,
      style: req.style,
      preset: req.preset || "Custom",
    },
  };
}

/* =========================================================================
   STUDIO
   ========================================================================= */
let session = { assets: [], tab: "generate", edit: null, editMode: null };
let requestedStudioView = null;

export function requestMediaStudioView(tab, { assetId } = {}) {
  if (!NAV_TABS.some(([id]) => id === tab)) return;
  requestedStudioView = {
    key: nativeMediaScope(), tab,
    assetId: typeof assetId === "string" && /^[A-Za-z0-9_-]{1,160}$/u.test(assetId) ? assetId : "",
  };
}

function consumeStudioView() {
  const intent = requestedStudioView;
  requestedStudioView = null;
  if (!intent || intent.key !== nativeMediaScope()) return;
  session.tab = intent.tab;
  if (intent.tab === "assets") {
    Object.assign(assetCatalogueState, { source: "cloud", search: "", kind: "all", view: "library", focusAssetId: intent.assetId, detailKey: "" });
  }
}
/* pool size for the tab badge — kept from register/render results so the
   topbar never has to parse the (potentially multi-MB) pool store itself */
let mlPoolCount = 0;

function consumeEditIntent(opts = {}) {
  let intent = null;
  try { intent = JSON.parse(workspaceStorageGetItem(EDIT_INTENT_KEY, { migrateGlobal: false }) || "null"); } catch {}
  if (!intent || !["image", "video"].includes(intent.type) || !intent.url) return;
  try { workspaceStorageRemoveItem(EDIT_INTENT_KEY); } catch {}
  const type = intent.type === "video" ? "video" : "image";
  const asset = {
    id: intent.id || `hub-edit-${Date.now()}`,
    type,
    url: intent.url,
    saved: true,
    meta: { prompt: intent.prompt || "", title: intent.title || "Content Hub edit" },
  };
  if (!session.assets.some((item) => item.id === asset.id)) session.assets.unshift(asset);
  session.edit = { url: asset.url, type, id: asset.id };
  session.tab = "edit";
  if (type === "image") resetEdit();
  opts.notify?.("Media Factory", `loaded ${intent.title || "Content Hub asset"} for local edit.`);
}

function consumePromptIntent(opts = {}) {
  let intent = null;
  try { intent = JSON.parse(workspaceStorageGetItem(PROMPT_INTENT_KEY, { migrateGlobal: false }) || "null"); } catch {}
  if (!intent || !intent.prompt) return;
  try { workspaceStorageRemoveItem(PROMPT_INTENT_KEY); } catch {}
  genState.modality = intent.modality === "video" ? "video" : "image";
  genState.prompt = intent.prompt;
  genState.preset = "custom";
  session.tab = "generate";
  opts.notify?.("Prompt Library", "Prompt loaded into the Shot Builder.");
}

const NAV_TABS = [
  ["assets", "Assets"],
  ["library", "Media Pool"],
  ["edit", "Edit"],
  ["generate", "Create"],
  ["pending", "Render queue"],
];
const NAV_DRAWERS = [
  ["templates", "Templates", "layout"],
  ["history", "History", "clock"],
  ["engine", "Engine", "cpu"],
];
let activeDrawer = null;
const localAssetsState = {
  loaded: false,
  loading: false,
  search: "",
  kind: "all",
  assets: [],
  count: 0,
  source: "",
  rootLabel: "",
  message: "",
  viewHash: "",
};
const assetCatalogueState = {
  queryKey: "",
  loadingKey: "",
  cloud: [],
  local: [],
  browserLocal: [],
  search: "",
  kind: "all",
  source: "all",
  view: "library",
  sort: "newest",
  display: "grid",
  selected: new Set(),
  detailKey: "",
  message: "",
  localMessage: "",
  upload: { active: false, done: 0, total: 0, failed: [] },
};
let assetCatalogueFetchSeq = 0;
const MEDIA_PAGE_LIMIT = 120, MEDIA_MAX_PAGES = 20, MEDIA_MAX_ROWS = 2000;
const mediaScopeDrafts = new Map(), mediaRequests = new Set(), mediaRoots = new Map();
let mediaActiveScope = "", mediaGeneration = 0;
function nativeMediaScope() { return JSON.stringify([currentTenantId(), accessSession.token?.() || "", accessSession.get?.()?.sessionId || "", ctx.session]); }
function captureMediaScope() { return { key: nativeMediaScope(), generation: mediaGeneration }; }
function mediaScopeCurrent(scope) { return scope.key === nativeMediaScope() && scope.key === mediaActiveScope && scope.generation === mediaGeneration; }
function pauseScopedVideo(host) {
  if (!host) return;
  host.querySelector('[data-vc-export-cancel]')?.click();
  const play = host.querySelector('[data-vc-play]'); if (play?.textContent === "❚❚") play.click();
  host.querySelectorAll('video,audio').forEach(node => node.pause()); host.remove();
}
function saveMediaDraftScope() {
  if (!mediaActiveScope) return;
  mediaScopeDrafts.set(mediaActiveScope, { session, gen: { ...genState }, editState, mlComposition, mlLayerEffects, mlEditHistory, mlEditFuture, mlAssetPicker, mlLayerClipboard, mlLastEditId, vcHost, vcMounted,
    catalogue: { ...assetCatalogueState, cloud: [], local: [], queryKey: "", loadingKey: "", selected: new Set(), detailKey: "", nextCursor: null, pages: 0, error: "", upload: { active: false, done: 0, total: 0, failed: [] } } });
}
export function disposeMediaStudio(root) {
  if (!mediaRoots.has(root)) return;
  pauseScopedVideo(vcHost); saveMediaDraftScope(); mediaRoots.delete(root);
  mediaRequests.forEach(controller => controller.abort()); mediaRequests.clear(); mediaGeneration++; assetCatalogueFetchSeq++; localAssetsFetchSeq++;
  pendingJobControllers.forEach(controller => controller.abort()); pendingJobControllers.clear();
  pendingJobsLoadedTenant = "";
  pendingJobsError = "";
  if (mlEditKeyHandler) document.removeEventListener('keydown', mlEditKeyHandler);
  if (mlEditResizeHandler) window.removeEventListener('resize', mlEditResizeHandler);
  root.replaceChildren();
}
function syncMediaStudioScope() {
  const next = nativeMediaScope(); if (next === mediaActiveScope) return;
  pauseScopedVideo(vcHost); saveMediaDraftScope(); mediaRequests.forEach(controller => controller.abort()); mediaRequests.clear();
  mediaGeneration++; assetCatalogueFetchSeq++; localAssetsFetchSeq++; pendingJobControllers.forEach(controller => controller.abort()); pendingJobControllers.clear();
  if (mlEditKeyHandler) document.removeEventListener('keydown', mlEditKeyHandler);
  if (mlEditResizeHandler) window.removeEventListener('resize', mlEditResizeHandler);
  const saved = mediaScopeDrafts.get(next); mediaActiveScope = next;
  session = saved?.session || { assets: [], tab: currentTenantId() === "client-chicagoshots" ? "assets" : "generate", edit: null, editMode: null };
  if (saved) Object.assign(genState, saved.gen); else Object.assign(genState, { prompt: "", negative: "", ref: null });
  editState = saved?.editState || { ...freshEditState(), loadedUrl: null }; mlComposition = saved?.mlComposition || freshComposition(); mlLayerEffects = saved?.mlLayerEffects || { base: editState };
  mlEditHistory = saved?.mlEditHistory || []; mlEditFuture = saved?.mlEditFuture || []; mlAssetPicker = saved?.mlAssetPicker || { search: "", source: "all" }; mlLayerClipboard = saved?.mlLayerClipboard || [];
  mlLastEditId = saved?.mlLastEditId; vcHost = saved?.vcHost || null; vcMounted = saved?.vcMounted || null; activeDrawer = null; mlInlineAssetsSyncedKind = null;
  Object.assign(localAssetsState, { loaded: false, loading: false, assets: [], count: 0, message: "", viewHash: "" });
  Object.assign(assetCatalogueState, saved?.catalogue || { queryKey: "", loadingKey: "", cloud: [], local: [], browserLocal: [], search: "", kind: "all", source: "all", view: "library", sort: "newest", display: "grid", selected: new Set(), detailKey: "", message: "", localMessage: "", upload: { active: false, done: 0, total: 0, failed: [] } }, { nextCursor: null, pages: 0, capped: false, error: "", focusAssetId: "" });
  mlAssetCache = { tenant: "", loading: false, loaded: false, assets: [], error: "" }; pendingJobs = []; recentMediaJobs = []; pendingJobsLoadedTenant = ""; pendingJobsError = "";
  return true;
}
if (typeof window !== "undefined") for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) window.addEventListener(event, () => {
  for (const root of [...mediaRoots.keys()]) disposeMediaStudio(root);
});

/** Fixed native asset requests retain status and never read denied private bodies. */
async function mediaAssetRequest(path, { method = "GET", body, blob = false } = {}, scope = captureMediaScope()) {
  if (!mediaScopeCurrent(scope)) throw Object.assign(new Error("The workspace or sign-in changed. Reopen Media Lab."), { name: "AbortError" });
  const controller = new AbortController(); mediaRequests.add(controller); const token = accessSession.token?.(), nativeSession = accessSession.get?.()?.sessionId || ctx.session?.sessionId;
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(path, { method, credentials: "same-origin", cache: "no-store", redirect: "error", signal: controller.signal,
      headers: { "x-phantomforce-business": currentTenantId(), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(nativeSession ? { "x-phantomforce-session": nativeSession } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!mediaScopeCurrent(scope)) throw Object.assign(new Error("Scope changed"), { name: "AbortError" });
    if ([401, 403].includes(response.status)) {
      try { void response.body?.cancel().catch(() => {}); } catch {}
      assetCatalogueState.cloud = []; assetCatalogueState.local = []; assetCatalogueState.selected.clear(); assetCatalogueState.detailKey = ""; assetCatalogueState.nextCursor = null;
      assetCatalogueState.error = "Current workspace access is required. Reopen Media Lab after signing in.";
      assetCatalogueState.denied = true;
      mediaRequests.forEach(other => { if (other !== controller) other.abort(); });
      for (const [root, entry] of mediaRoots) if (entry.scope.key === scope.key) { const body = root.querySelector('[data-ml-body]'); if (body) { body.replaceChildren(); body.textContent = assetCatalogueState.error; } }
      throw Object.assign(new Error(assetCatalogueState.error), { status: response.status });
    }
    if (!response.ok) { try { void response.body?.cancel().catch(() => {}); } catch {} throw Object.assign(new Error("The asset source is unavailable. Retry to check saved files."), { status: response.status }); }
    let result;
    if (blob) result = await response.blob();
    else {
      const reader = response.body?.getReader(), chunks = []; let size = 0;
      if (!reader) throw new Error("The asset response could not be verified.");
      try { for (;;) { const part = await reader.read(); if (!mediaScopeCurrent(scope)) throw Object.assign(new Error('Scope changed'), { name: 'AbortError' }); if (part.done) break; size += part.value.byteLength; if (size > 2 * 1024 * 1024) throw new Error('The asset response is too large. Narrow the search.'); chunks.push(part.value); } }
      finally { void reader.cancel().catch(() => {}); }
      const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      result = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (!result || typeof result !== 'object' || result.ok === false) throw new Error('The saved asset source is unavailable. Retry the listing.');
    }
    if (!mediaScopeCurrent(scope)) throw Object.assign(new Error("Scope changed"), { name: "AbortError" });
    return result;
  } finally { clearTimeout(timer); mediaRequests.delete(controller); }
}
const scopedMediaBlobs = new Map();
async function mediaBlobUrl(path) {
  const scope = captureMediaScope(), key = scope.key + path;
  if (!mediaScopeCurrent(scope)) return null;
  if (scopedMediaBlobs.has(key)) return scopedMediaBlobs.get(key);
  try { const blob = await mediaAssetRequest(path, { blob: true }, scope); if (!mediaScopeCurrent(scope)) return null; const url = URL.createObjectURL(blob); scopedMediaBlobs.set(key, url); return url; } catch { return null; }
}
function assetBlobUrl(id, variant = "thumbnail") { const org = ctx.session?.orgId; return org ? mediaBlobUrl(`/orgs/${encodeURIComponent(org)}/assets/${encodeURIComponent(id)}/${variant === 'file' ? 'file' : 'thumbnail'}`) : Promise.resolve(null); }
function localAssetBlobUrl(id) { return mediaBlobUrl(`/phantom-ai/local-assets/${encodeURIComponent(id)}/file`); }
function localAssetThumbnailBlobUrl(id) { return mediaBlobUrl(`/phantom-ai/local-assets/${encodeURIComponent(id)}/thumbnail`); }
async function mediaAssetMutation(suffix, body) {
  const scope = captureMediaScope(), org = ctx.session?.orgId;
  if (!org || !mediaScopeCurrent(scope)) return { ok: false, error: 'The current business is unavailable.' };
  try { return { ...(await mediaAssetRequest(`/orgs/${encodeURIComponent(org)}/assets${suffix}`, { method: 'POST', body }, scope)), ok: true }; }
  catch (error) { return { ok: false, status: error.status, error: error.message }; }
}
function uploadAsset(dataUrl, name, options = {}) { return mediaAssetMutation('', { data_url: dataUrl, name, source: options.source, tags: options.tags, on_duplicate: options.onDuplicate }); }
function patchAsset(id, patch) { return mediaAssetMutation('/' + encodeURIComponent(id), patch); }
function assetLifecycle(id, action) { return mediaAssetMutation('/' + encodeURIComponent(id) + '/lifecycle', { action }); }
/* test/diagnostics hook: how much of the local-assets panel came from cache */
const mlLocalStats = { paintedFromCache: false, thumbCacheHits: 0 };
if (typeof window !== "undefined") window.__mlLocalStats = mlLocalStats;

/* ---- instant open: the last successful listing per search+kind lives in
   sessionStorage so reopening the drawer paints immediately, then a silent
   background refresh reconciles. Capped so it never eats the storage quota. */
const LOCAL_ASSETS_CACHE_KEY = "pf.medialab.localAssets.cache.v1";
const LOCAL_ASSETS_CACHE_MAX_ENTRIES = 24;
const LOCAL_ASSETS_CACHE_BUDGET = 50_000; // ~50KB of serialized listings
let localAssetsFetchSeq = 0;
/* the Edit tab shows local assets inline (no separate drawer needed to start
   editing) — filtered to whatever the current editor context wants */
let mlInlineAssetsSyncedKind = null;
let mlLastEditId = undefined;

function localAssetsCacheKey() {
  return `${hashStr(nativeMediaScope())}::${localAssetsState.kind}::${String(localAssetsState.search || "").trim().toLowerCase()}`;
}
function localAssetsCacheReadAll() {
  try { return JSON.parse(sessionStorage.getItem(LOCAL_ASSETS_CACHE_KEY) || "{}") || {}; } catch { return {}; }
}
function localAssetsCacheGet(key) {
  const entry = localAssetsCacheReadAll()[key];
  return entry && Array.isArray(entry.assets) ? entry : null;
}
function localAssetsCachePut(key, result) {
  const all = localAssetsCacheReadAll();
  all[key] = {
    assets: result.assets || [],
    count: result.count || (result.assets || []).length || 0,
    root_label: result.root_label || "",
    source: result.source || "",
    at: Date.now(),
  };
  const oldestFirst = () => Object.keys(all).sort((a, b) => (all[a]?.at || 0) - (all[b]?.at || 0));
  while (Object.keys(all).length > LOCAL_ASSETS_CACHE_MAX_ENTRIES) delete all[oldestFirst()[0]];
  let payload = JSON.stringify(all);
  while (payload.length > LOCAL_ASSETS_CACHE_BUDGET && Object.keys(all).length > 1) {
    delete all[oldestFirst()[0]];
    payload = JSON.stringify(all);
  }
  if (payload.length > LOCAL_ASSETS_CACHE_BUDGET) return; // one oversized listing isn't worth caching
  try { sessionStorage.setItem(LOCAL_ASSETS_CACHE_KEY, payload); } catch {}
}
/* cheap change detector so background refreshes only repaint when the data moved */
function localAssetsSnapshotHash() {
  const s = localAssetsState;
  return String(hashStr(JSON.stringify([
    s.assets.map((a) => [a.id, a.title, a.size_label, a.updated_at]),
    s.count, s.rootLabel, s.source, s.message, s.loading,
  ])));
}
let pendingJobs = [];
let recentMediaJobs = [];
let pendingJobsLoadedTenant = "";
let pendingJobsError = "";
const pendingJobControllers = new Map();

function normalizePendingJob(job) {
  return {
    id: job.id,
    prompt: job.prompt,
    modality: job.modality,
    aspect: job.parameters?.aspect || "custom",
    style: job.parameters?.style || "Custom",
    startedAt: Date.parse(job.startedAt || job.createdAt) || Date.now(),
    status: job.status,
    retryOf: job.retryOf || null,
    attempt: Number(job.attempt) || 1,
    provider: job.provider || PRIMARY_MEDIA_LANE,
    model: job.model || "",
    parameters: job.parameters || {},
    referenceAssetIds: Array.isArray(job.referenceAssetIds) ? job.referenceAssetIds : [],
    errorCode: job.errorCode || "",
    errorMessage: job.errorMessage || "",
    finishedAt: Date.parse(job.finishedAt || job.updatedAt) || 0,
  };
}

async function hydratePendingJobs(root, opts) {
  const scope = captureMediaScope();
  if (pendingJobsLoadedTenant === scope.key) return;
  pendingJobsLoadedTenant = scope.key;
  pendingJobsError = "";
  try {
    const jobs = (await listMediaJobs()).map(normalizePendingJob); if (!mediaScopeCurrent(scope)) return;
    pendingJobs = jobs.filter((job) => job.status === "queued" || job.status === "running");
    recentMediaJobs = jobs
      .filter((job) => job.status === "failed" || job.status === "cancelled")
      .sort((a, b) => b.finishedAt - a.finishedAt)
      .slice(0, 6);
    if (root?.isConnected) renderMediaStudio(root, opts);
  } catch (error) {
    if (!mediaScopeCurrent(scope)) return;
    pendingJobsError = error?.status ? error.message : "Render queue could not be checked. Try again.";
    if (root?.isConnected && session.tab === "pending") renderMediaStudio(root, opts);
  }
}

export function renderMediaStudio(el, opts = {}) {
  if (opts.mediaScope && !mediaScopeCurrent(opts.mediaScope)) return;
  if (syncMediaStudioScope()) delete el.dataset.mlInitialTab;
  const mediaScope = captureMediaScope(), originalOpts = opts;
  opts = { ...opts, mediaScope, notify: (...args) => { if (mediaScopeCurrent(mediaScope)) originalOpts.notify?.(...args); }, openWorkspace: (...args) => { if (mediaScopeCurrent(mediaScope)) originalOpts.openWorkspace?.(...args); } };
  mediaRoots.set(el, { scope: mediaScope, opts });
  if (opts.initialTab && el.dataset.mlInitialTab !== opts.initialTab) {
    session.tab = opts.initialTab;
    el.dataset.mlInitialTab = opts.initialTab;
  }
  consumeStudioView();
  consumeEditIntent(opts);
  consumePromptIntent(opts);
  const esc = opts.esc || ((s) => String(s));
  const cfg = loadCfg();
  mlPoolCount = loadContentAssets().length;
  hydratePendingJobs(el, opts);
  if (session.tab === "briefs") session.tab = "pending";
  if (session.tab !== "edit") mlInlineAssetsSyncedKind = null;
  /* while a local-asset drag is live, the tab buttons stand in as drop targets
     for surfaces that only exist on their own tab */
  const tabDropAttrs = (id) => {
    if (id === "edit" && session.tab !== "edit") return ` data-ml-dropzone="edit" data-ml-dropzone-label="Drop to open in editor"`;
    if (id === "generate" && session.tab !== "generate") return ` data-ml-dropzone="ref" data-ml-dropzone-label="Drop to use as reference"`;
    return "";
  };
  el.innerHTML = `
    <div class="ml">
      <div class="ml-topbar">
        <nav class="ml-tabs" role="tablist" aria-label="Media Lab views">
          ${NAV_TABS.map(([id, label]) => `<button class="ml-tab ${session.tab === id && !activeDrawer ? "is-active" : ""}" role="tab" aria-selected="${session.tab === id && !activeDrawer}" data-ml-tab="${id}"${tabDropAttrs(id)}>${label}${id === "library" && mlPoolCount ? ` · ${mlPoolCount}` : ""}${id === "pending" && pendingJobs.length ? ` · ${pendingJobs.length}` : ""}</button>`).join("")}
        </nav>
        <button class="ml-settings-gear ${activeDrawer === "settings" ? "is-active" : ""}" data-ml-open-local-settings type="button" title="Media Lab settings" aria-label="Media Lab settings">${svgIc("gear")}</button>
      </div>
      <div class="ml-body" data-ml-body></div>
      ${activeDrawer ? drawerHtml(activeDrawer, cfg, esc, opts) : ""}
    </div>`;
  el.querySelectorAll("[data-ml-tab]").forEach((b) => b.onclick = () => { session.tab = b.dataset.mlTab; activeDrawer = null; renderMediaStudio(el, opts); });
  el.querySelectorAll("[data-ml-drawer-open]").forEach((b) => b.onclick = () => { activeDrawer = activeDrawer === b.dataset.mlDrawerOpen ? null : b.dataset.mlDrawerOpen; renderMediaStudio(el, opts); });
  el.querySelector("[data-ml-open-local-settings]")?.addEventListener("click", () => { activeDrawer = activeDrawer === "settings" ? null : "settings"; renderMediaStudio(el, opts); });
  el.querySelector("[data-ml-drawer-close]")?.addEventListener("click", () => { activeDrawer = null; renderMediaStudio(el, opts); });
  el.querySelector("[data-ml-drawer-backdrop]")?.addEventListener("click", () => { activeDrawer = null; renderMediaStudio(el, opts); });
  ensureMediaLabDnd(el, opts);
  wireDrawer(el, activeDrawer, cfg, opts, esc);
  const body = el.querySelector("[data-ml-body]");
  if (session.tab === "generate") renderGenerate(body, cfg, opts, el);
  else if (session.tab === "pending") (opts.renderPending ? opts.renderPending(body) : renderPending(body, cfg, opts, el));
  else if (session.tab === "edit") renderEdit(body, cfg, opts, el);
  else if (session.tab === "library") renderMediaPool(body, cfg, opts, el);
  else if (session.tab === "assets") renderAssetCatalogue(body, cfg, opts, el);
}

/* ---- drawers: Templates / History / Engine / Settings — local Media Lab only ---- */
function drawerHtml(kind, cfg, esc, opts) {
  const titleFor = { templates: "Templates", history: "History", engine: "Engine", settings: "Media Lab settings" };
  return `
    <div class="ml-drawer-backdrop" data-ml-drawer-backdrop></div>
    <aside class="ml-drawer" role="dialog" aria-label="${titleFor[kind]}">
      <header class="ml-drawer-head"><b>${titleFor[kind]}</b><button class="ml-drawer-x" data-ml-drawer-close aria-label="Close">${svgIc("close")}</button></header>
      <div class="ml-drawer-body">${kind === "templates" ? templatesDrawerHtml(esc) : kind === "history" ? historyDrawerHtml(esc) : kind === "settings" ? mediaSettingsDrawerHtml(cfg, esc) : engineDrawerHtml(cfg, esc)}</div>
    </aside>`;
}
function localAssetCardHtml(asset, esc) {
  const canUse = asset.kind === "image" && (!!asset.has_preview || !!asset.previewable);
  return `
    <article class="ml-local-asset" data-local-asset="${esc(asset.id)}"${canUse ? ` draggable="true" title="Drag onto the editor or the reference slot"` : ""}>
      <div class="ml-local-thumb" data-local-thumb="${esc(asset.id)}" data-previewable="${canUse ? "1" : "0"}">
        ${canUse ? `<span>${svgIc(asset.kind === "video" ? "film" : "image")}</span>` : `<span>${svgIc("layout")}</span>`}
      </div>
      <div class="ml-local-copy">
        <b>${esc(asset.title || asset.name)}</b>
        <span>${esc(asset.category || asset.kind)}${asset.app ? ` · ${esc(asset.app)}` : ""}</span>
        <i>${esc(asset.size_label || "")} ${asset.safety ? `· ${esc(asset.safety)}` : ""}</i>
      </div>
      <div class="ml-local-actions">
        ${canUse ? `<button type="button" data-ml-local-use="${esc(asset.id)}">Edit</button><button type="button" data-ml-local-ref="${esc(asset.id)}">Ref</button>` : `<em>Indexed</em>`}
      </div>
    </article>`;
}
/* ---- Edit tab: local assets inline, no separate drawer to open first.
   `kind` narrows to what the current editor context can use ("image" while
   editing a photo, "video" for PhantomCut, "all" on the chooser screen). */
function ensureInlineAssetsSynced(root, opts, kind) {
  if (mlInlineAssetsSyncedKind === kind) return;
  mlInlineAssetsSyncedKind = kind;
  localAssetsState.kind = kind;
  loadLocalAssetsForDrawer(root, opts);
}
function editInlineAssetsHtml(esc, kind) {
  const s = localAssetsState;
  const rows = (s.assets || []).filter((a) => kind === "all" || a.kind === kind);
  const noun = kind === "video" ? "video" : kind === "image" ? "image" : "media";
  return `
    <div class="ml-inline-local" data-ml-inline-local>
      <div class="ml-inline-local-head">
        <b>${svgIc("image")} From your local library</b>
        <input class="ml-text-in ml-inline-local-search" data-ml-inline-local-search placeholder="Search local ${noun}..." value="${esc(s.search)}"/>
      </div>
      ${s.loading && !rows.length
        ? `<div class="ml-local-empty">Scanning local assets...</div>`
        : rows.length
          ? `<div class="ml-local-assets ml-inline-assets">${rows.slice(0, 10).map((a) => localAssetCardHtml(a, esc)).join("")}</div>`
          : `<div class="ml-local-empty">No local ${noun} assets indexed yet${s.message ? ` — ${esc(s.message)}` : "."}</div>`}
    </div>`;
}
function wireInlineLocalAssets(container, root, opts) {
  hydrateLocalAssetThumbs(container);
  const search = container.querySelector("[data-ml-inline-local-search]");
  if (search) {
    let timer = null;
    search.oninput = () => {
      localAssetsState.search = search.value;
      clearTimeout(timer);
      timer = setTimeout(() => loadLocalAssetsForDrawer(root, opts, true), 250);
    };
  }
  container.querySelectorAll("[data-ml-local-use]").forEach((b) => b.onclick = () => useLocalAsset(b.dataset.mlLocalUse, "edit", root, opts));
  container.querySelectorAll("[data-ml-local-ref]").forEach((b) => b.onclick = () => useLocalAsset(b.dataset.mlLocalRef, "ref", root, opts));
}
function templatesDrawerHtml(esc) {
  const visible = MEDIA_PRESETS.filter((p) => p.modality === genState.modality);
  return `
    <p class="ml-drawer-note">Pro formats for ${genState.modality === "video" ? "video" : "image"} — pick one to prefill the Shot Builder.</p>
    <div class="ml-presets" data-ml-presets>
      ${visible.map((p) => `<button class="ml-preset is-${p.modality} ${genState.preset === p.id ? "is-on" : ""}" data-v="${p.id}" title="${esc(p.prompt)}">
        <span class="ml-preset-kicker">${svgIc(p.modality === "video" ? "film" : "image")} ${esc(p.use)}</span>
        <b>${esc(p.label)}</b>
        <span class="ml-preset-meta">${presetCardMeta(p).map((m) => `<i>${esc(m)}</i>`).join("")}</span>
        <em>${esc(p.note || presetSpec(p))}</em>
      </button>`).join("")}
    </div>`;
}
function historyDrawerHtml(esc) {
  if (!jobLog.length) return `<p class="ml-drawer-note">No activity yet — your render history will show up here.</p>`;
  return `<div class="ml-history-rows">${jobLog.map((e) => `<div class="ml-history-row is-${e.kind}"><i></i><div><b>${esc(e.text)}</b><span>${new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span></div></div>`).join("")}</div>`;
}
function engineDrawerHtml(cfg, esc) {
  const provs = providersFor(cfg, genState.modality);
  return `
    <div class="ml-engine-drawer-rows">
      <span><b>Active engine</b><i>${esc((provider(cfg, genState.provider) || {}).name || "None configured")}</i></span>
      <span><b>Render lane</b><i>${esc(laneLabel(genState.model) || "—")}</i></span>
      <span><b>Mode</b><i>${genState.modality === "video" ? "Video" : "Image"}</i></span>
      <span><b>Production credits</b><i>${cfg.credits} available</i></span>
      <span><b>Approval</b><i>${cfg.requireApproval ? "Required before paid renders" : "Owner-approved"}</i></span>
    </div>
    ${provs.length > 1 ? `<p class="ml-drawer-note">${provs.length} engines available for ${genState.modality}. Use the Media Lab gear to change creative defaults.</p>` : ""}`;
}
function mediaSettingsDrawerHtml(cfg, esc) {
  const provs = providersFor(cfg, genState.modality);
  const p = provider(cfg, genState.provider) || provs[0] || {};
  const models = (p.models && p.models[genState.modality]) || [];
  const aspects = genState.modality === "video" ? VID_ASPECTS : IMG_ASPECTS;
  return `
    <p class="ml-drawer-note">Local settings for this Media Lab session. This does not open the full app settings page.</p>
    <div class="ml-drawer-settings">
      <section class="ml-drawer-section">
        <span class="ml-drawer-label">Create</span>
        <div class="ml-seg ml-seg-sm" data-ml-set-modality>
          <button class="${genState.modality === "image" ? "is-on" : ""}" data-v="image">${svgIc("image")} Image</button>
          <button class="${genState.modality === "video" ? "is-on" : ""}" data-v="video">${svgIc("film")} Video</button>
        </div>
      </section>

      <section class="ml-drawer-section">
        <span class="ml-drawer-label">Format</span>
        <div class="ml-settings-grid">
          <label class="ml-field"><span>Ratio</span>
            <select class="ml-select ml-select-pill" data-ml-set-aspect>${aspectOptions(aspectGroups(aspects), esc)}</select>
          </label>
          ${genState.modality === "video" ? `<label class="ml-field"><span>Length</span>
            <div class="ml-chips" data-ml-set-dur>${DURATIONS.map((d) => `<button class="${genState.duration === d ? "is-on" : ""}" data-v="${d}">${d}s</button>`).join("")}</div></label>`
          : `<label class="ml-field"><span>Takes</span>
            <div class="ml-chips" data-ml-set-count>${[1, 2, 3, 4].map((n) => `<button class="${genState.count === n ? "is-on" : ""}" data-v="${n}">${n}</button>`).join("")}</div></label>`}
        </div>
        <label class="ml-field"><span>Style</span>
          <select class="ml-select ml-select-pill" data-ml-set-style>${STYLES.map((s) => `<option value="${esc(s)}" ${genState.style === s ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
        </label>
      </section>

      <section class="ml-drawer-section">
        <span class="ml-drawer-label">Quality</span>
        <div class="ml-seg ml-seg-sm" data-ml-set-quality>
          <button class="${genState.quality === "standard" ? "is-on" : ""}" data-v="standard">Standard</button>
          <button class="${genState.quality === "high" ? "is-on" : ""}" data-v="high">High</button>
        </div>
      </section>

      <section class="ml-drawer-section">
        <span class="ml-drawer-label">Engine</span>
        ${provs.length ? `<label class="ml-field"><span>Lane</span>
          <select class="ml-select ml-select-pill" data-ml-set-provider>${provs.map((x) => `<option value="${x.id}" ${genState.provider === x.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>
        </label>` : `<div class="ml-settings-empty">No Media Lab engine is connected yet.</div>`}
        ${models.length ? `<label class="ml-field"><span>Model</span>
          <select class="ml-select ml-select-pill" data-ml-set-model>${models.map((m) => `<option value="${esc(m)}" ${genState.model === m ? "selected" : ""}>${esc(laneLabel(m) || m)}</option>`).join("")}</select>
        </label>` : ""}
        <button class="ml-generate ml-ghost ml-inline" data-ml-set-recheck type="button">${svgIc("spark")} Re-check Media Lab</button>
      </section>

      <section class="ml-drawer-section">
        <span class="ml-drawer-label">Avoid</span>
        <textarea class="ml-prompt ml-settings-textarea" data-ml-set-neg rows="3" placeholder="Optional: words, styles, or details to avoid...">${esc(genState.negative)}</textarea>
      </section>

      <section class="ml-drawer-section">
        <span class="ml-drawer-label">Status</span>
        <div class="ml-engine-drawer-rows">
          <span><b>Credits</b><i>${cfg.credits} available</i></span>
          <span><b>Approval</b><i>${cfg.requireApproval ? "Required before paid renders" : "Owner-approved"}</i></span>
        </div>
      </section>
    </div>`;
}
function applyLocalAssetsResult(result = {}) {
  localAssetsState.assets = result.assets || [];
  localAssetsState.count = result.count || localAssetsState.assets.length || 0;
  localAssetsState.source = result.source || "";
  localAssetsState.rootLabel = result.root_label || "";
  // the server's `detail` is the admin's next move — surface it when present
  localAssetsState.message = result.ok === false
    ? (String(result.detail || "").trim() || "Local asset lane is not reachable from this session yet.")
    : "";
}
function paintLocalAssets(el, opts) {
  localAssetsState.viewHash = localAssetsSnapshotHash();
  renderMediaStudio(el, opts);
}
async function loadLocalAssetsForDrawer(el, opts, refresh = false) {
  const scope = captureMediaScope();
  const seq = ++localAssetsFetchSeq; // newest request wins; stale responses are dropped
  const cacheKey = localAssetsCacheKey();
  const cached = localAssetsCacheGet(cacheKey);
  localAssetsState.message = "";
  if (cached) {
    // instant open: paint the last successful listing, no "Scanning..." flash
    applyLocalAssetsResult({ ok: true, ...cached });
    localAssetsState.loading = false;
    localAssetsState.loaded = true;
    mlLocalStats.paintedFromCache = true;
  } else {
    localAssetsState.loading = true;
  }
  if (localAssetsState.viewHash !== localAssetsSnapshotHash()) paintLocalAssets(el, opts);
  const query = { search: localAssetsState.search, kind: localAssetsState.kind, limit: 60 };
  const result = refresh
    ? await refreshLocalAssets().then(() => listLocalAssets(query))
    : await listLocalAssets(query);
  if (seq !== localAssetsFetchSeq || !mediaScopeCurrent(scope)) return;
  localAssetsState.loading = false;
  localAssetsState.loaded = true;
  applyLocalAssetsResult(result);
  if (result.ok !== false) localAssetsCachePut(cacheKey, result);
  // background refresh repaints only when the data actually changed, and only
  // while something is actually showing it — the drawer or the Edit tab's
  // inline picker (which has no separate "open" state to gate on)
  const visible = session.tab === "assets"
    || activeDrawer === "assets"
    || (session.tab === "edit" && (!session.editMode || (session.editMode === "photo" && !session.edit)));
  if (visible && localAssetsState.viewHash !== localAssetsSnapshotHash()) paintLocalAssets(el, opts);
}

/* ---- Assets workspace ---------------------------------------------------
   One catalogue over three honest sources:
   - Asset Cloud: permanent, tenant-scoped uploads with lifecycle controls.
   - Local library: read-only files indexed by the local PhantomForce server.
   - Media Pool: generated/saved work already available to this workspace.
   Local files are never copied to Asset Cloud until the user chooses Import. */
const CATALOGUE_UPLOAD_LIMIT = 12 * 1024 * 1024;
const CATALOGUE_ACCEPT = [
  "image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml",
  "video/mp4", "video/webm", "video/quicktime",
  "audio/mpeg", "audio/wav", "audio/ogg", "audio/webm",
].join(",");

function assetCatalogueQueryKey() {
  const s = assetCatalogueState;
  return JSON.stringify([currentTenantId(), s.search.trim().toLowerCase(), s.kind, s.source, s.view, s.sort]);
}
function catalogueKind(value = "") {
  const kind = String(value || "").toLowerCase();
  return kind === "video" ? "video" : kind === "audio" ? "audio" : "image";
}
function cataloguePoolRows() {
  if (assetCatalogueState.view !== "library" || !["all", "pool"].includes(assetCatalogueState.source)) return [];
  return loadContentAssets().map((asset) => ({
    key: `pool:${asset.id}`,
    id: asset.id,
    sourceType: "pool",
    sourceLabel: "Media Pool",
    kind: catalogueKind(asset.type),
    title: asset.title || asset.prompt || "Media Pool asset",
    originalName: asset.title || "Media Pool asset",
    mimeType: asset.type === "video" ? "video/webm" : asset.type === "audio" ? "audio/mpeg" : "image/webp",
    sizeBytes: 0,
    sizeLabel: "Saved in workspace",
    tags: ["media-pool"],
    createdAt: asset.createdAt || 0,
    updatedAt: asset.createdAt || 0,
    previewUrl: contentAssetDisplayUrl(asset),
    readOnly: true,
  })).filter((row) => !!row.previewUrl);
}
function catalogueRows({ ignoreKind = false } = {}) {
  const cloud = assetCatalogueState.cloud.map((asset) => ({
    ...asset,
    key: `cloud:${asset.id}`,
    sourceType: "cloud",
    sourceLabel: asset.brand ? "Brand asset" : "Asset Cloud",
    kind: catalogueKind(asset.kind),
    originalName: asset.originalName || asset.title,
    sizeLabel: formatCatalogueBytes(Number(asset.sizeBytes) || 0),
    readOnly: false,
  }));
  const indexedLocal = assetCatalogueState.local.map((asset) => ({
        ...asset,
        key: `local:${asset.id}`,
        sourceType: "local",
        sourceLabel: assetCatalogueState.localRootLabel || "Local library",
        kind: catalogueKind(asset.kind),
        originalName: asset.name || asset.title,
        mimeType: asset.mime,
        sizeBytes: Number(asset.size_bytes) || 0,
        sizeLabel: asset.size_label || formatCatalogueBytes(Number(asset.size_bytes) || 0),
        createdAt: asset.updated_at || 0,
        updatedAt: asset.updated_at || 0,
        readOnly: true,
      }));
  const local = assetCatalogueState.view === "library" && ["all", "local"].includes(assetCatalogueState.source)
    ? [...assetCatalogueState.browserLocal, ...indexedLocal]
    : [];
  const query = assetCatalogueState.search.trim().toLowerCase();
  const rows = [...cloud, ...local, ...cataloguePoolRows()].filter((row) => {
    if (!ignoreKind && assetCatalogueState.kind !== "all" && row.kind !== assetCatalogueState.kind) return false;
    if (assetCatalogueState.source !== "all" && row.sourceType !== assetCatalogueState.source) return false;
    if (!query) return true;
    return [row.title, row.originalName, row.sourceLabel, ...(row.tags || [])].join(" ").toLowerCase().includes(query);
  });
  const time = (row) => Date.parse(row.updatedAt || row.createdAt || 0) || Number(row.updatedAt || row.createdAt) || 0;
  rows.sort((a, b) => assetCatalogueState.sort === "oldest" ? time(a) - time(b)
    : assetCatalogueState.sort === "name" ? String(a.title).localeCompare(String(b.title))
    : assetCatalogueState.sort === "largest" ? (b.sizeBytes || 0) - (a.sizeBytes || 0)
    : time(b) - time(a));
  return rows;
}
function formatCatalogueBytes(bytes = 0) {
  if (!bytes) return "Size unavailable";
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(1)} GB`;
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(bytes >= 10485760 ? 0 : 1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}
function catalogueRow(key) {
  return catalogueRows().find((row) => row.key === key) || null;
}
function catalogueMediaIcon(kind) {
  return kind === "video" ? svgIc("film") : kind === "audio" ? svgIc("music") : svgIc("image");
}
function catalogueFallbackThumbnail(row) {
  const xml = (value) => String(value || "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&apos;",
  })[character] || character);
  const title = xml(String(row?.title || row?.originalName || "Untitled asset").slice(0, 54));
  const kind = xml(String(row?.kind || "asset").toUpperCase()).slice(0, 18);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><rect width="640" height="360" fill="#071018"/><path d="M0 300H640M0 240H640M0 180H640M0 120H640M0 60H640M80 0V360M160 0V360M240 0V360M320 0V360M400 0V360M480 0V360M560 0V360" stroke="#173229" opacity=".55"/><rect x="42" y="42" width="92" height="28" rx="4" fill="#102b22" stroke="#2ba976"/><text x="88" y="61" fill="#8fffd0" font-family="Arial,sans-serif" font-size="13" font-weight="700" text-anchor="middle">${kind}</text><path d="M274 130h92v72h-92z" fill="#0b1815" stroke="#36dc99" stroke-width="3"/><path d="m309 150 32 16-32 16z" fill="#53f5a4"/><text x="42" y="306" fill="#edf8f3" font-family="Arial,sans-serif" font-size="22" font-weight="700">${title}</text><text x="42" y="332" fill="#7f9a90" font-family="Arial,sans-serif" font-size="13">PHANTOMFORCE MEDIA LAB</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
function catalogueThumbnailHtml(row) {
  return `<img src="${catalogueFallbackThumbnail(row)}" alt="" data-catalog-fallback/>`;
}
function catalogueDate(row) {
  const stamp = Date.parse(row.updatedAt || row.createdAt || 0) || Number(row.updatedAt || row.createdAt) || 0;
  return stamp ? new Date(stamp).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) : "Date unavailable";
}
function catalogueAssetCard(row, esc) {
  const selected = assetCatalogueState.selected.has(row.key);
  const detail = assetCatalogueState.detailKey === row.key;
  return `<article class="ml-catalog-card ${selected ? "is-selected" : ""} ${detail ? "is-active" : ""}" data-catalog-card="${esc(row.key)}">
    <label class="ml-catalog-check" title="Select ${esc(row.title)}"><input type="checkbox" data-catalog-select="${esc(row.key)}" ${selected ? "checked" : ""}/><span></span></label>
    <button class="ml-catalog-preview" type="button" data-catalog-open="${esc(row.key)}" aria-label="Open details for ${esc(row.title)}">
      <span data-catalog-thumb="${esc(row.key)}">${catalogueThumbnailHtml(row)}</span>
      ${row.kind !== "image" ? `<i>${row.kind === "video" ? "Video" : "Audio"}</i>` : ""}
    </button>
    <div class="ml-catalog-card-copy">
      <button type="button" data-catalog-open="${esc(row.key)}"><b>${esc(row.title || row.originalName)}</b></button>
      <span>${esc(row.sourceLabel)} · ${esc(row.sizeLabel || "Size unavailable")}</span>
      <i>${esc(catalogueDate(row))}</i>
    </div>
    ${row.sourceType === "cloud" ? `<button class="ml-catalog-favorite ${row.favorite ? "is-on" : ""}" type="button" data-catalog-favorite="${esc(row.key)}" title="${row.favorite ? "Remove from favorites" : "Add to favorites"}">${svgIc("heart")}</button>` : ""}
  </article>`;
}
function catalogueDetailHtml(row, esc) {
  if (!row) return `<div class="ml-catalog-detail-empty">${svgIc("image")}<b>Select an asset</b><span>Preview it, inspect metadata, or send it into Create and Edit.</span></div>`;
  const tags = (row.tags || []).join(", ");
  const dimensions = row.width && row.height ? `${row.width} x ${row.height}` : "Dimensions unavailable";
  const canEdit = row.kind === "image" || row.kind === "video";
  return `<div class="ml-catalog-detail-head"><div><span>${esc(row.sourceLabel)}</span><h3>${esc(row.title || row.originalName)}</h3></div><button type="button" data-catalog-close-detail aria-label="Close details">${svgIc("close")}</button></div>
    <div class="ml-catalog-detail-preview" data-catalog-detail-preview="${esc(row.key)}">${catalogueThumbnailHtml(row)}</div>
    <dl class="ml-catalog-meta">
      <div><dt>Type</dt><dd>${esc(row.kind)}</dd></div>
      <div><dt>Size</dt><dd>${esc(row.sizeLabel || "Unavailable")}</dd></div>
      <div><dt>${row.kind === "image" ? "Frame" : "Updated"}</dt><dd>${esc(row.kind === "image" ? dimensions : catalogueDate(row))}</dd></div>
      <div><dt>Source</dt><dd>${esc(row.sourceLabel)}</dd></div>
    </dl>
    ${row.sourceType === "cloud" ? `<form class="ml-catalog-meta-form" data-catalog-meta-form="${esc(row.key)}">
      <label><span>Name</span><input name="title" value="${esc(row.title || "")}" maxlength="200"/></label>
      <label><span>Tags</span><input name="tags" value="${esc(tags)}" placeholder="campaign, logo, product"/></label>
      <button type="submit">${svgIc("check")} Save details</button>
    </form>` : `<div class="ml-catalog-readonly"><b>${row.sourceType === "local" ? "Local, read-only" : "Workspace source"}</b><span>${row.sourceType === "local" ? "Import it to Asset Cloud to rename, tag, favorite, archive, or share it across the organization." : "This item remains managed by Media Pool."}</span></div>`}
    <div class="ml-catalog-detail-actions">
      ${canEdit ? `<button type="button" data-catalog-edit="${esc(row.key)}">${svgIc("edit")} Edit</button>` : ""}
      ${row.kind === "image" ? `<button type="button" data-catalog-reference="${esc(row.key)}">${svgIc("target")} Use in Create</button>` : ""}
      <button type="button" data-catalog-download="${esc(row.key)}">${svgIc("download")} Download</button>
      ${row.sourceType === "local" ? `<button type="button" class="is-primary" data-catalog-import="${esc(row.key)}">${svgIc("upload")} Import</button>` : ""}
      ${row.sourceType === "cloud" && assetCatalogueState.view === "library" ? `<button type="button" data-catalog-lifecycle="archive" data-key="${esc(row.key)}">${svgIc("archive")} Archive</button><button type="button" class="is-danger" data-catalog-lifecycle="trash" data-key="${esc(row.key)}">${svgIc("trash")} Trash</button>` : ""}
      ${row.sourceType === "cloud" && assetCatalogueState.view === "archived" ? `<button type="button" data-catalog-lifecycle="unarchive" data-key="${esc(row.key)}">${svgIc("refresh")} Restore to library</button>` : ""}
      ${row.sourceType === "cloud" && assetCatalogueState.view === "trash" ? `<button type="button" data-catalog-lifecycle="restore" data-key="${esc(row.key)}">${svgIc("refresh")} Restore</button>` : ""}
    </div>`;
}
function assetCatalogueHtml(esc) {
  const allKindRows = assetCatalogueState.denied ? [] : catalogueRows({ ignoreKind: true });
  const rows = assetCatalogueState.denied ? [] : catalogueRows();
  const detail = catalogueRow(assetCatalogueState.detailKey);
  const counts = allKindRows.reduce((memo, row) => ({ ...memo, [row.kind]: (memo[row.kind] || 0) + 1 }), {});
  const selected = [...assetCatalogueState.selected].map(catalogueRow).filter(Boolean);
  const upload = assetCatalogueState.upload;
  const loading = !!assetCatalogueState.loadingKey || assetCatalogueState.queryKey !== assetCatalogueQueryKey();
  const unavailable = assetCatalogueState.error && !rows.length;
  return `<div class="ml-asset-catalogue ${assetCatalogueState.display === "list" ? "is-list" : ""}" data-ml-catalog-drop>
    <header class="ml-catalog-command">
      <div><h2>Asset Catalogue</h2></div>
      <div class="ml-catalog-command-actions">
        <button type="button" data-catalog-upload>${svgIc("upload")} Upload files</button>
        <button type="button" data-catalog-sync>${svgIc("folder")} Sync a folder</button>
        <button type="button" data-catalog-refresh title="Refresh cloud and local libraries">${svgIc("refresh")} Refresh</button>
      </div>
      <input type="file" hidden multiple accept="${CATALOGUE_ACCEPT}" data-catalog-upload-input/>
      <input type="file" hidden multiple webkitdirectory directory accept="${CATALOGUE_ACCEPT}" data-catalog-folder-input/>
    </header>
    ${upload.active || upload.total ? `<div class="ml-catalog-upload-status ${upload.failed.length ? "has-errors" : ""}"><span>${upload.active ? "Importing" : "Import complete"}</span><b>${upload.done}/${upload.total}</b><i style="--progress:${upload.total ? Math.round((upload.done / upload.total) * 100) : 0}%"></i>${upload.failed.length ? `<em>${upload.failed.length} skipped or failed</em>` : ""}</div>` : ""}
    ${assetCatalogueState.message ? `<div class="ml-catalog-notice">${esc(assetCatalogueState.message)}</div>` : ""}${assetCatalogueState.error ? `<div class="ml-catalog-notice" role="alert">${esc(assetCatalogueState.error)} <button type="button" data-catalog-retry>Retry saved files</button></div>` : ""}
    <div class="ml-catalog-stats" role="group" aria-label="Asset type filters">
      ${[["all", allKindRows.length, "All assets"], ["image", counts.image || 0, "Images"], ["video", counts.video || 0, "Video"], ["audio", counts.audio || 0, "Audio"]].map(([kind, count, label]) => `<button type="button" data-catalog-kind="${kind}" class="${assetCatalogueState.kind === kind ? "is-on" : ""}" aria-pressed="${assetCatalogueState.kind === kind}"><span>${label}</span><b>${loading && !allKindRows.length || unavailable ? "—" : count}</b></button>`).join("")}
    </div>
    <div class="ml-catalog-toolbar">
      <label class="ml-catalog-search">${svgIc("search")}<input type="search" data-catalog-search value="${esc(assetCatalogueState.search)}" placeholder="Search names, tags, and sources"/></label>
      <select data-catalog-sort aria-label="Sort assets"><option value="newest" ${assetCatalogueState.sort === "newest" ? "selected" : ""}>Newest</option><option value="oldest" ${assetCatalogueState.sort === "oldest" ? "selected" : ""}>Oldest</option><option value="name" ${assetCatalogueState.sort === "name" ? "selected" : ""}>Name</option><option value="largest" ${assetCatalogueState.sort === "largest" ? "selected" : ""}>Largest</option></select>
      <div class="ml-catalog-view" role="group" aria-label="Catalogue layout"><button type="button" data-catalog-display="grid" class="${assetCatalogueState.display === "grid" ? "is-on" : ""}" title="Grid view">${svgIc("grid")}</button><button type="button" data-catalog-display="list" class="${assetCatalogueState.display === "list" ? "is-on" : ""}" title="List view">${svgIc("list")}</button></div>
    </div>
    <div class="ml-catalog-layout">
      <aside class="ml-catalog-filters" aria-label="Asset filters">
        <section><b>Location</b>${[["all", "Everything"], ["cloud", "Asset Cloud"], ["local", "Local PC"], ["pool", "Media Pool"]].map(([id, label]) => `<button type="button" data-catalog-source="${id}" class="${assetCatalogueState.source === id ? "is-on" : ""}"><span>${label}</span>${id === "local" && assetCatalogueState.localRootLabel ? `<i>${esc(assetCatalogueState.localRootLabel)}</i>` : ""}</button>`).join("")}</section>
        <section><b>Status</b>${[["library", "Library"], ["favorites", "Favorites"], ["archived", "Archived"], ["trash", "Trash"]].map(([id, label]) => `<button type="button" data-catalog-view="${id}" class="${assetCatalogueState.view === id ? "is-on" : ""}">${label}</button>`).join("")}</section>
        <p>${assetCatalogueState.localMessage ? esc(assetCatalogueState.localMessage) : "Local files stay on this PC until you import them."}</p>
      </aside>
      <main class="ml-catalog-results">
        <div class="ml-catalog-results-head"><div><b>${loading ? "Updating catalogue" : `${rows.length} asset${rows.length === 1 ? "" : "s"}`}</b><span>${assetCatalogueState.view === "library" ? "Ready to use" : assetCatalogueState.view}</span></div>${selected.length ? `<div class="ml-catalog-bulk"><b>${selected.length} selected</b><button type="button" data-catalog-clear-selection>Clear</button>${selected.some((row) => row.sourceType === "cloud") ? `<button type="button" data-catalog-bulk-favorite>${svgIc("heart")} Favorite</button><button type="button" data-catalog-bulk-trash>${svgIc("trash")} Trash</button>` : ""}</div>` : ""}</div>
        ${assetCatalogueState.nextCursor ? `<p><button type="button" data-catalog-load-more ${loading ? "disabled" : ""}>Load more saved assets</button> · ${assetCatalogueState.cloud.length} loaded</p>` : assetCatalogueState.capped ? `<p role="status">Showing a bounded selection of saved files. Search to narrow the library.</p>` : ""}${loading && !rows.length ? `<div class="ml-catalog-empty is-loading"><i></i><b>Loading your assets</b><span>Connecting Asset Cloud, Media Pool, and the local library.</span></div>` : rows.length ? `<div class="ml-catalog-grid">${rows.map((row) => catalogueAssetCard(row, esc)).join("")}</div>` : `<div class="ml-catalog-empty">${svgIc("image")}<b>${assetCatalogueState.error ? "Saved files could not be verified" : "No assets match this view"}</b><span>Upload files, sync a local folder, or clear the current filters.</span><button type="button" data-catalog-upload>Upload files</button></div>`}
      </main>
      <aside class="ml-catalog-detail ${detail ? "is-open" : ""}" aria-label="Asset details">${catalogueDetailHtml(detail, esc)}</aside>
    </div>
  </div>`;
}
async function loadAssetCatalogue(root, opts, force = false, more = false) {
  const scope = captureMediaScope(), key = assetCatalogueQueryKey();
  const focusAssetId = assetCatalogueState.focusAssetId;
  if (!mediaScopeCurrent(scope) || assetCatalogueState.loadingKey || !force && !more && !focusAssetId && assetCatalogueState.queryKey === key) return;
  if (more && (!assetCatalogueState.nextCursor || assetCatalogueState.capped)) return;
  const seq = ++assetCatalogueFetchSeq, sameQuery = assetCatalogueState.queryKey === key, cursor = more ? assetCatalogueState.nextCursor : null;
  if (!sameQuery || !more) { assetCatalogueState.cloud = []; assetCatalogueState.local = []; assetCatalogueState.pages = 0; assetCatalogueState.cursors = []; assetCatalogueState.nextCursor = null; assetCatalogueState.capped = false; }
  assetCatalogueState.loadingKey = key; assetCatalogueState.error = '';
  if (root?.isConnected) renderMediaStudio(root, opts);
  const query = { view: assetCatalogueState.view, sort: assetCatalogueState.sort, search: assetCatalogueState.search || undefined, limit: MEDIA_PAGE_LIMIT, ...(cursor ? { cursor } : {}) };
  const params = new URLSearchParams(Object.entries(query).filter(([,v]) => v !== undefined).map(([k,v]) => [k,String(v)]));
  const orgId = ctx.session?.orgId;
  const cloudEnabled = assetsAvailable() && ["all", "cloud"].includes(assetCatalogueState.source);
  const localEnabled = !more && isOwnerMediaWorkspace() && assetCatalogueState.view === "library" && ["all", "local"].includes(assetCatalogueState.source);
  const results = await Promise.allSettled([
    cloudEnabled ? mediaAssetRequest(`/orgs/${encodeURIComponent(orgId)}/assets?${params}`, {}, scope) : Promise.resolve({ assets: [], next_cursor: null }),
    localEnabled ? mediaAssetRequest(`/phantom-ai/local-assets?${new URLSearchParams({kind:'all',search:assetCatalogueState.search || '',limit:String(MEDIA_PAGE_LIMIT)})}`, {}, scope) : Promise.resolve(null),
    cloudEnabled && focusAssetId ? mediaAssetRequest(`/orgs/${encodeURIComponent(orgId)}/assets/${encodeURIComponent(focusAssetId)}`, {}, scope) : Promise.resolve(null),
  ]);
  if (!mediaScopeCurrent(scope) || seq !== assetCatalogueFetchSeq) return;
  const [cloud, local, focused] = results, errors = [];
  if (cloud.status === 'fulfilled') {
    const value = cloud.value, next = value.next_cursor ?? null;
    if (!Array.isArray(value.assets) || value.assets.length > MEDIA_PAGE_LIMIT || !(next === null || typeof next === 'string' && next.length > 0 && next.length <= 2048 && /^[\x21-\x7e]+$/u.test(next)) || next && (next === cursor || assetCatalogueState.cursors?.includes(next))) errors.push('The next asset page could not be verified. Retry the listing.');
    else {
      const rows = new Map((more ? assetCatalogueState.cloud : []).map(row => [row.id,row]));
      for (const row of value.assets) if (row && typeof row.id === 'string' && ['image','video','audio'].includes(String(row.kind || ''))) rows.set(row.id,row);
      assetCatalogueState.cloud = [...rows.values()].slice(0, MEDIA_MAX_ROWS); assetCatalogueState.pages = (assetCatalogueState.pages || 0) + (cloudEnabled ? 1 : 0);
      assetCatalogueState.capped = rows.size > MEDIA_MAX_ROWS || !!next && (rows.size >= MEDIA_MAX_ROWS || assetCatalogueState.pages >= MEDIA_MAX_PAGES);
      assetCatalogueState.nextCursor = assetCatalogueState.capped ? null : next;
      if (cursor) (assetCatalogueState.cursors ||= []).push(cursor);
    }
  } else errors.push(cloud.reason?.message || 'Asset Cloud is unavailable. Retry to check saved files.');
  if (local.status === 'fulfilled' && local.value) {
    if (local.value.ok === false || !Array.isArray(local.value.assets)) errors.push('The local library is unavailable. Selected-folder files are still on this device.');
    else { assetCatalogueState.local = local.value.assets; assetCatalogueState.localRootLabel = local.value.root_label || 'Local library'; assetCatalogueState.localMessage = `${local.value.count ?? local.value.assets.length} file(s) indexed on this PC.`; }
  } else if (local.status === 'rejected') errors.push(local.reason?.message || 'The local library is unavailable.');
  if (focusAssetId && focusAssetId === assetCatalogueState.focusAssetId) {
    assetCatalogueState.focusAssetId = "";
    const asset = focused.status === "fulfilled" ? focused.value?.asset : null;
    if (asset?.id === focusAssetId && ["image", "video", "audio"].includes(asset.kind)) {
      if (!assetCatalogueState.cloud.some((row) => row.id === focusAssetId)) assetCatalogueState.cloud.unshift(asset);
      assetCatalogueState.detailKey = `cloud:${focusAssetId}`;
    } else {
      errors.push("The selected file could not be opened.");
    }
  }
  const denied = results.some(result => result.status === 'rejected' && [401,403].includes(result.reason?.status));
  if (denied) { assetCatalogueState.cloud = []; assetCatalogueState.local = []; assetCatalogueState.nextCursor = null; assetCatalogueState.selected.clear(); assetCatalogueState.detailKey = ''; }
  assetCatalogueState.denied = denied; assetCatalogueState.error = [...new Set(errors)].join(' '); assetCatalogueState.queryKey = key; assetCatalogueState.loadingKey = '';
  assetCatalogueState.selected = new Set([...assetCatalogueState.selected].filter(item => catalogueRow(item)));
  if (!catalogueRow(assetCatalogueState.detailKey)) assetCatalogueState.detailKey = '';
  if (root?.isConnected) renderMediaStudio(root, opts);
}
function renderAssetCatalogue(body, cfg, opts, root) {
  const esc = opts.esc || ((value) => String(value));
  body.innerHTML = assetCatalogueHtml(esc);
  wireAssetCatalogue(body, root, opts);
  hydrateAssetCataloguePreviews(body);
  const key = assetCatalogueQueryKey();
  if ((assetCatalogueState.queryKey !== key || assetCatalogueState.focusAssetId) && !assetCatalogueState.loadingKey) {
    queueMicrotask(() => loadAssetCatalogue(root, opts));
  }
}
function resetAssetCatalogueQuery(root, opts) {
  assetCatalogueState.queryKey = "";
  assetCatalogueState.detailKey = "";
  assetCatalogueState.selected = new Set();
  renderMediaStudio(root, opts);
}
async function catalogueUrl(row, preferThumbnail = false) {
  if (!row) return null;
  if (row.previewUrl) {
    if (preferThumbnail && row.kind === "video") return captureCatalogueVideoPoster(row.previewUrl);
    if (preferThumbnail && row.kind === "audio") return null;
    return row.previewUrl;
  }
  if (row.sourceType === "cloud") return assetBlobUrl(row.id, preferThumbnail ? "thumbnail" : "file");
  if (row.sourceType === "local") return preferThumbnail ? localAssetThumbnailBlobUrl(row.id) : localAssetBlobUrl(row.id);
  return null;
}
const catalogueVideoPosterCache = new Map();
function captureCatalogueVideoPoster(sourceUrl) {
  const key = String(sourceUrl || "");
  if (!key) return Promise.resolve(null);
  if (catalogueVideoPosterCache.has(key)) return catalogueVideoPosterCache.get(key);
  const job = new Promise((resolveP) => {
    const video = document.createElement("video");
    const canvas = document.createElement("canvas");
    let settled = false;
    const finish = (value = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeAttribute("src");
      video.load();
      resolveP(value);
    };
    const capture = () => {
      if (!video.videoWidth || !video.videoHeight) return finish();
      canvas.width = 640;
      canvas.height = 360;
      const context = canvas.getContext("2d");
      if (!context) return finish();
      const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
      const width = Math.round(video.videoWidth * scale);
      const height = Math.round(video.videoHeight * scale);
      context.fillStyle = "#071018";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(video, Math.round((canvas.width - width) / 2), Math.round((canvas.height - height) / 2), width, height);
      try { finish(canvas.toDataURL("image/jpeg", 0.82)); } catch { finish(); }
    };
    const timer = setTimeout(() => finish(), 8_000);
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
    video.addEventListener("error", () => finish(), { once: true });
    video.addEventListener("loadedmetadata", () => {
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      const target = Math.min(0.75, Math.max(0, duration * 0.15));
      if (target > 0.05) {
        video.addEventListener("seeked", capture, { once: true });
        video.currentTime = target;
      } else {
        video.addEventListener("loadeddata", capture, { once: true });
      }
    }, { once: true });
    video.src = key;
  });
  catalogueVideoPosterCache.set(key, job);
  return job;
}
function paintCataloguePreview(node, row, url, detail = false) {
  if (!node || !url) return;
  if (row.kind === "video" && detail) node.innerHTML = `<video src="${url}" muted playsinline controls preload="metadata"></video>`;
  else if (row.kind === "audio") node.innerHTML = detail ? `<div class="ml-catalog-audio-art">${svgIc("music")}</div><audio src="${url}" controls preload="metadata"></audio>` : `<img src="${url}" alt=""/>`;
  else node.innerHTML = `<img src="${url}" alt=""/>`;
  const image = node.querySelector("img");
  if (image) image.addEventListener("error", () => { image.src = catalogueFallbackThumbnail(row); }, { once: true });
}
async function hydrateAssetCataloguePreviews(body) {
  const scope = captureMediaScope();
  const cards = [...body.querySelectorAll("[data-catalog-thumb]")];
  let next = 0;
  const worker = async () => {
    while (next < cards.length) {
      const node = cards[next++];
      const row = catalogueRow(node.dataset.catalogThumb);
      if (!row) continue;
      if (row.kind === "audio" && row.sourceType !== "local") continue;
      const url = await catalogueUrl(row, true);
      if (mediaScopeCurrent(scope) && node.isConnected && url) paintCataloguePreview(node, row, url, false);
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, cards.length) }, () => worker()));
  const detailNode = body.querySelector("[data-catalog-detail-preview]");
  const detailRow = detailNode ? catalogueRow(detailNode.dataset.catalogDetailPreview) : null;
  if (detailNode && detailRow) {
    const url = await catalogueUrl(detailRow);
    if (mediaScopeCurrent(scope) && detailNode.isConnected && url) paintCataloguePreview(detailNode, detailRow, url, true);
  }
}
function fileAsDataUrl(file) {
  return new Promise((resolveP, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolveP(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("file_read_failed"));
    reader.readAsDataURL(file);
  });
}
function supportedCatalogueFile(file) {
  const mime = String(file.type || "").toLowerCase();
  if (CATALOGUE_ACCEPT.split(",").includes(mime)) return true;
  return /\.(png|jpe?g|webp|gif|svg|mp4|webm|mov|mp3|wav|ogg)$/i.test(String(file.name || ""));
}
async function uploadCatalogueFiles(files, root, opts, source = "upload") {
  const scope = captureMediaScope();
  const candidates = [...(files || [])].filter((file) => file && file.size > 0);
  if (!candidates.length) return;
  if (!assetsAvailable()) {
    assetCatalogueState.message = "Choose a business workspace before importing files to Asset Cloud. You can still sync a local folder without uploading it.";
    renderMediaStudio(root, opts);
    return;
  }
  const picked = candidates.slice(0, 250);
  const accepted = picked.filter(supportedCatalogueFile);
  const unsupported = picked.filter((file) => !supportedCatalogueFile(file)).map((file) => file.name);
  assetCatalogueState.upload = { active: true, done: unsupported.length, total: picked.length, failed: unsupported };
  assetCatalogueState.message = candidates.length > 250 ? "The first 250 files were queued. Upload additional files in a second pass." : "";
  renderMediaStudio(root, opts);
  for (const file of accepted) { if (!mediaScopeCurrent(scope)) return;
    if (file.size > CATALOGUE_UPLOAD_LIMIT) {
      assetCatalogueState.upload.failed.push(`${file.name} (over 12 MB)`);
      assetCatalogueState.upload.done += 1;
      renderMediaStudio(root, opts);
      continue;
    }
    try {
      const dataUrl = await fileAsDataUrl(file); if (!mediaScopeCurrent(scope)) return;
      const kind = catalogueKind(file.type.split("/")[0]);
      const result = await uploadAsset(dataUrl, file.name, { source, tags: ["media-lab", kind], onDuplicate: "skip" });
      if (!mediaScopeCurrent(scope)) return; if (!result.ok) assetCatalogueState.upload.failed.push(file.name);
    } catch {
      if (!mediaScopeCurrent(scope)) return;
      assetCatalogueState.upload.failed.push(file.name);
    }
    assetCatalogueState.upload.done += 1;
    renderMediaStudio(root, opts);
  }
  assetCatalogueState.upload.done = picked.length;
  assetCatalogueState.upload.active = false;
  assetCatalogueState.message = assetCatalogueState.upload.failed.length
    ? `${assetCatalogueState.upload.failed.length} file${assetCatalogueState.upload.failed.length === 1 ? " was" : "s were"} skipped. Supported media up to 12 MB imports to Asset Cloud; larger files remain available through the local library.`
    : `${picked.length} asset${picked.length === 1 ? "" : "s"} imported to Asset Cloud.`;
  resetAssetCatalogueQuery(root, opts, true);
}
function syncCatalogueFolder(files, root, opts) {
  const candidates = [...(files || [])].filter((file) => file && file.size > 0 && supportedCatalogueFile(file));
  const picked = candidates.slice(0, 500);
  for (const row of assetCatalogueState.browserLocal) {
    if (row.previewUrl?.startsWith?.("blob:")) URL.revokeObjectURL(row.previewUrl);
  }
  assetCatalogueState.browserLocal = picked.map((file, index) => {
    const folder = String(file.webkitRelativePath || "").split("/")[0] || "Selected folder";
    const kind = catalogueKind(String(file.type || "").split("/")[0] || (/\.(mp4|webm|mov)$/i.test(file.name) ? "video" : /\.(mp3|wav|ogg)$/i.test(file.name) ? "audio" : "image"));
    return {
      key: `local:browser-${index}-${file.lastModified}-${file.size}`,
      id: `browser-${index}-${file.lastModified}-${file.size}`,
      sourceType: "local",
      sourceLabel: folder,
      kind,
      title: file.name.replace(/\.[^.]+$/, ""),
      originalName: file.name,
      mimeType: file.type || (kind === "video" ? "video/mp4" : kind === "audio" ? "audio/mpeg" : "image/png"),
      sizeBytes: file.size,
      sizeLabel: formatCatalogueBytes(file.size),
      tags: ["local", "folder-sync", kind],
      createdAt: file.lastModified || Date.now(),
      updatedAt: file.lastModified || Date.now(),
      previewUrl: URL.createObjectURL(file),
      browserFile: file,
      readOnly: true,
    };
  });
  assetCatalogueState.source = "local";
  assetCatalogueState.view = "library";
  assetCatalogueState.message = picked.length
    ? `${picked.length} file${picked.length === 1 ? "" : "s"} synced from the selected folder for this session. Large media stays on this PC until you choose Import.`
    : "No supported photo, video, or audio files were found in that folder.";
  assetCatalogueState.localMessage = picked.length ? "Selected folder is synced for this session; server-indexed files remain available too." : assetCatalogueState.localMessage;
  assetCatalogueState.queryKey = "";
  renderMediaStudio(root, opts);
}
async function importCatalogueRow(row, root, opts) {
  const scope = captureMediaScope();
  const url = await catalogueUrl(row); if (!mediaScopeCurrent(scope)) return;
  if (!url) return opts.notify?.("Asset Catalogue", "That local file could not be opened for import.");
  try {
    const blob = await fetch(url).then((response) => response.blob());
    if (!mediaScopeCurrent(scope)) return;
    if (blob.size > CATALOGUE_UPLOAD_LIMIT) {
      opts.notify?.("Asset Catalogue", "That file is over 12 MB. Keep it in the indexed local library for editing without copying it to Asset Cloud.");
      return;
    }
    const file = new File([blob], row.originalName || row.title || "asset", { type: row.mimeType || blob.type });
    await uploadCatalogueFiles([file], root, opts, "local-import");
  } catch {
    opts.notify?.("Asset Catalogue", "The local file could not be imported.");
  }
}
async function openCatalogueRow(row, mode, root, opts) {
  const scope = captureMediaScope();
  const url = await catalogueUrl(row); if (!mediaScopeCurrent(scope)) return;
  if (!url) return opts.notify?.("Asset Catalogue", "That asset is not available in this session.");
  if (mode === "reference") {
    if (row.kind !== "image") return;
    genState.ref = url;
    session.tab = "generate";
    opts.notify?.("Media Lab", `using ${row.title} as the shot reference.`);
  } else if (mode === "edit") {
    if (!["image", "video"].includes(row.kind)) return;
    session.edit = { url, type: row.kind, id: row.key };
    session.tab = "edit";
    resetEdit();
    opts.notify?.("Media Lab", `opened ${row.title} in the editor.`);
  } else if (mode === "download") {
    const link = document.createElement("a");
    link.href = url;
    link.download = row.originalName || row.title || "phantomforce-asset";
    document.body.appendChild(link); link.click(); link.remove();
  }
  if (row.sourceType === "cloud" && mode !== "download") recordAssetUsage(row.id, `media-lab-${mode}`, row.id, row.title).catch(() => {});
  if (mode !== "download") renderMediaStudio(root, opts);
}
async function mutateCatalogueAsset(row, action, root, opts) {
  const scope = captureMediaScope();
  if (!row || row.sourceType !== "cloud") return;
  const result = action === "favorite"
    ? await patchAsset(row.id, { favorite: !row.favorite })
    : await assetLifecycle(row.id, action);
  if (!mediaScopeCurrent(scope)) return; assetCatalogueState.message = result.ok ? "Asset updated." : (result.error || "The asset could not be updated.");
  resetAssetCatalogueQuery(root, opts, true);
}
function wireAssetCatalogue(body, root, opts) {
  const scope = captureMediaScope();
  for (const event of ["click", "submit", "change"]) body.addEventListener(event, e => { if (!mediaScopeCurrent(scope)) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  const uploadInput = body.querySelector("[data-catalog-upload-input]");
  const folderInput = body.querySelector("[data-catalog-folder-input]");
  body.querySelectorAll("[data-catalog-upload]").forEach((button) => button.onclick = () => uploadInput?.click());
  body.querySelector("[data-catalog-sync]")?.addEventListener("click", () => folderInput?.click());
  if (uploadInput) uploadInput.onchange = () => uploadCatalogueFiles(uploadInput.files, root, opts, "upload");
  if (folderInput) folderInput.onchange = () => syncCatalogueFolder(folderInput.files, root, opts);
  body.querySelector("[data-catalog-refresh]")?.addEventListener("click", async () => {
    await loadAssetCatalogue(root, opts, true);
  });
  body.querySelector('[data-catalog-load-more]')?.addEventListener('click', () => void loadAssetCatalogue(root, opts, false, true));
  body.querySelector('[data-catalog-retry]')?.addEventListener('click', () => void loadAssetCatalogue(root, opts, true));
  const search = body.querySelector("[data-catalog-search]");
  if (search) {
    let timer = null;
    search.oninput = () => {
      assetCatalogueState.search = search.value;
      clearTimeout(timer);
      timer = setTimeout(() => resetAssetCatalogueQuery(root, opts), 220);
    };
  }
  body.querySelectorAll("[data-catalog-kind]").forEach((button) => button.onclick = () => { assetCatalogueState.kind = button.dataset.catalogKind || "all"; resetAssetCatalogueQuery(root, opts); });
  body.querySelectorAll("[data-catalog-source]").forEach((button) => button.onclick = () => { assetCatalogueState.source = button.dataset.catalogSource || "all"; resetAssetCatalogueQuery(root, opts); });
  body.querySelectorAll("[data-catalog-view]").forEach((button) => button.onclick = () => { assetCatalogueState.view = button.dataset.catalogView || "library"; if (assetCatalogueState.view !== "library") assetCatalogueState.source = "cloud"; resetAssetCatalogueQuery(root, opts); });
  const sort = body.querySelector("[data-catalog-sort]");
  if (sort) sort.onchange = () => { assetCatalogueState.sort = sort.value; resetAssetCatalogueQuery(root, opts); };
  body.querySelectorAll("[data-catalog-display]").forEach((button) => button.onclick = () => { assetCatalogueState.display = button.dataset.catalogDisplay || "grid"; renderMediaStudio(root, opts); });
  body.querySelectorAll("[data-catalog-open]").forEach((button) => button.onclick = () => { assetCatalogueState.detailKey = button.dataset.catalogOpen || ""; renderMediaStudio(root, opts); });
  body.querySelector("[data-catalog-close-detail]")?.addEventListener("click", () => { assetCatalogueState.detailKey = ""; renderMediaStudio(root, opts); });
  body.querySelectorAll("[data-catalog-select]").forEach((input) => input.onchange = () => {
    if (input.checked) assetCatalogueState.selected.add(input.dataset.catalogSelect);
    else assetCatalogueState.selected.delete(input.dataset.catalogSelect);
    renderMediaStudio(root, opts);
  });
  body.querySelector("[data-catalog-clear-selection]")?.addEventListener("click", () => { assetCatalogueState.selected = new Set(); renderMediaStudio(root, opts); });
  body.querySelectorAll("[data-catalog-favorite]").forEach((button) => button.onclick = () => mutateCatalogueAsset(catalogueRow(button.dataset.catalogFavorite), "favorite", root, opts));
  body.querySelectorAll("[data-catalog-edit]").forEach((button) => button.onclick = () => openCatalogueRow(catalogueRow(button.dataset.catalogEdit), "edit", root, opts));
  body.querySelectorAll("[data-catalog-reference]").forEach((button) => button.onclick = () => openCatalogueRow(catalogueRow(button.dataset.catalogReference), "reference", root, opts));
  body.querySelectorAll("[data-catalog-download]").forEach((button) => button.onclick = () => openCatalogueRow(catalogueRow(button.dataset.catalogDownload), "download", root, opts));
  body.querySelectorAll("[data-catalog-import]").forEach((button) => button.onclick = () => importCatalogueRow(catalogueRow(button.dataset.catalogImport), root, opts));
  body.querySelectorAll("[data-catalog-lifecycle]").forEach((button) => button.onclick = () => mutateCatalogueAsset(catalogueRow(button.dataset.key), button.dataset.catalogLifecycle, root, opts));
  const form = body.querySelector("[data-catalog-meta-form]");
  if (form) form.onsubmit = async (event) => {
    event.preventDefault();
    const row = catalogueRow(form.dataset.catalogMetaForm);
    const data = new FormData(form);
    const result = await patchAsset(row.id, { title: String(data.get("title") || "").trim(), tags: String(data.get("tags") || "").split(",").map((tag) => tag.trim()).filter(Boolean).slice(0, 20) });
    if (!mediaScopeCurrent(scope)) return; assetCatalogueState.message = result.ok ? "Asset details saved." : (result.error || "Details could not be saved.");
    resetAssetCatalogueQuery(root, opts, true);
  };
  body.querySelector("[data-catalog-bulk-favorite]")?.addEventListener("click", async () => {
    const cloudRows = [...assetCatalogueState.selected].map(catalogueRow).filter((row) => row?.sourceType === "cloud");
    await Promise.all(cloudRows.map((row) => patchAsset(row.id, { favorite: true })));
    if (!mediaScopeCurrent(scope)) return; assetCatalogueState.message = `${cloudRows.length} asset${cloudRows.length === 1 ? "" : "s"} added to favorites.`;
    resetAssetCatalogueQuery(root, opts, true);
  });
  body.querySelector("[data-catalog-bulk-trash]")?.addEventListener("click", async () => {
    const cloudRows = [...assetCatalogueState.selected].map(catalogueRow).filter((row) => row?.sourceType === "cloud");
    if (!cloudRows.length || !window.confirm(`Move ${cloudRows.length} selected asset${cloudRows.length === 1 ? "" : "s"} to Trash?`)) return;
    await Promise.all(cloudRows.map((row) => assetLifecycle(row.id, "trash")));
    if (!mediaScopeCurrent(scope)) return; assetCatalogueState.message = `${cloudRows.length} asset${cloudRows.length === 1 ? "" : "s"} moved to Trash.`;
    resetAssetCatalogueQuery(root, opts, true);
  });
}
async function useLocalAsset(assetId, mode, el, opts) {
  const scope = captureMediaScope();
  const asset = localAssetsState.assets.find((item) => item.id === assetId);
  const url = await localAssetBlobUrl(assetId); if (!mediaScopeCurrent(scope)) return;
  if (!url) {
    opts.notify?.("Media Lab", "That local asset cannot be opened in the browser editor.");
    return;
  }
  if (mode === "ref") {
    genState.ref = url;
    session.tab = "generate";
    activeDrawer = null;
    opts.notify?.("Media Lab", `using ${asset?.title || "local asset"} as reference.`);
    renderMediaStudio(el, opts);
    return;
  }
  session.edit = { url, type: asset?.kind === "video" ? "video" : "image", id: assetId };
  session.tab = "edit";
  activeDrawer = null;
  resetEdit();
  opts.notify?.("Media Lab", `opened ${asset?.title || "local asset"} in the editor.`);
  renderMediaStudio(el, opts);
}
/* assetId -> object URL, reused across drawer opens so reopening is instant */
const localThumbUrlCache = new Map();
function paintLocalThumb(node, asset, url) {
  node.innerHTML = asset.kind === "video"
    ? `<video src="${url}" muted playsinline preload="metadata"></video>`
    : `<img src="${url}" alt=""/>`;
}
async function hydrateLocalAssetThumbs(el) {
  const scope = captureMediaScope();
  const nodes = [...el.querySelectorAll("[data-local-thumb][data-previewable='1']")].slice(0, 24);
  const pending = [];
  for (const node of nodes) {
    const id = node.dataset.localThumb;
    const asset = localAssetsState.assets.find((item) => item.id === id);
    if (!id || !asset || asset.kind === "audio") continue;
    const cachedUrl = localThumbUrlCache.get(scope.key + id);
    if (cachedUrl) {
      mlLocalStats.thumbCacheHits += 1;
      paintLocalThumb(node, asset, cachedUrl);
      continue;
    }
    pending.push({ node, asset, id });
  }
  // small fetch pool: at most 4 blob loads in flight, top (first visible) cards first
  let next = 0;
  const worker = async () => {
    while (next < pending.length) {
      const job = pending[next++];
      const url = await localAssetBlobUrl(job.id).catch(() => null);
      if (!url) continue;
      localThumbUrlCache.set(scope.key + job.id, url);
      if (job.node.isConnected) paintLocalThumb(job.node, job.asset, url);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, pending.length) }, () => worker()));
}
/* ---- drag & drop: local-asset cards onto editor/reference, plus OS files ----
   All listeners are delegated on the studio mount and bound exactly once
   (the mount survives re-renders even though innerHTML is replaced often). */
const LOCAL_ASSET_DRAG_MIME = "application/x-pf-local-asset";
let mlDragAssetId = null;
let mlOsDragDepth = 0;

function mlDropzones(el) { return [...el.querySelectorAll("[data-ml-dropzone]")]; }
function mlSetDropzonesActive(el, on) {
  el.classList.toggle("ml-asset-dragging", on);
  mlDropzones(el).forEach((zone) => {
    zone.classList.toggle("is-ml-droptarget", on);
    if (!on) zone.classList.remove("is-dragover");
  });
}
function mlOsOverlay(el, show) {
  let overlay = el.querySelector("[data-ml-os-overlay]");
  if (show && !overlay) {
    overlay = document.createElement("div");
    overlay.className = "ml-os-drop-overlay";
    overlay.setAttribute("data-ml-os-overlay", "");
    overlay.innerHTML = `<b>${session.tab === "assets" ? "Drop media to upload to Asset Cloud" : "Drop media to open in the editor"}</b>`;
    el.appendChild(overlay);
  }
  if (!show && overlay) overlay.remove();
}
function mlEndDrag(el) {
  mlDragAssetId = null;
  mlOsDragDepth = 0;
  mlSetDropzonesActive(el, false);
  mlOsOverlay(el, false);
}
function openDroppedFileInEditor(fileObj, el, opts) {
  const type = /^video\//i.test(fileObj.type || "") ? "video" : "image";
  const url = URL.createObjectURL(fileObj);
  session.edit = { url, type, id: `dropped-${fileObj.name}` };
  session.tab = "edit";
  activeDrawer = null;
  resetEdit();
  renderMediaStudio(el, opts);
  opts.notify?.("Media Lab", `opened ${fileObj.name} in the editor.`);
}
function ensureMediaLabDnd(el, opts) {
  el.__mlDndOpts = opts; // handlers always read the latest render's opts
  if (el.dataset.mlDndBound === "1") return;
  el.dataset.mlDndBound = "1";
  const currentOpts = () => el.__mlDndOpts || {};
  const isFileDrag = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  const isAssetDrag = (e) => mlDragAssetId != null || [...(e.dataTransfer?.types || [])].includes(LOCAL_ASSET_DRAG_MIME);

  el.addEventListener("dragstart", (e) => {
    const card = e.target?.closest?.("[data-local-asset][draggable='true']");
    if (!card || !e.dataTransfer) return;
    mlDragAssetId = card.dataset.localAsset || null;
    if (!mlDragAssetId) return;
    try {
      e.dataTransfer.setData(LOCAL_ASSET_DRAG_MIME, mlDragAssetId);
      e.dataTransfer.effectAllowed = "copy";
      const thumb = card.querySelector("[data-local-thumb] img, [data-local-thumb] video");
      if (thumb) e.dataTransfer.setDragImage(thumb, 28, 28);
    } catch {}
    mlSetDropzonesActive(el, true);
  });
  el.addEventListener("dragend", () => mlEndDrag(el));
  el.addEventListener("dragenter", (e) => {
    if (!isFileDrag(e) || isAssetDrag(e)) return;
    e.preventDefault();
    mlOsDragDepth += 1;
    mlOsOverlay(el, true);
  });
  el.addEventListener("dragleave", (e) => {
    if (!isFileDrag(e) || isAssetDrag(e)) return;
    mlOsDragDepth = Math.max(0, mlOsDragDepth - 1);
    if (!mlOsDragDepth) mlOsOverlay(el, false);
  });
  // preventDefault scoped to the studio root — never let the browser navigate
  // away to a dropped file anywhere on the Media Lab surface
  el.addEventListener("dragover", (e) => {
    const asset = isAssetDrag(e);
    const files = !asset && isFileDrag(e);
    if (!asset && !files) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    if (asset) {
      const zone = e.target?.closest?.("[data-ml-dropzone]");
      mlDropzones(el).forEach((z) => z.classList.toggle("is-dragover", z === zone));
    } else {
      mlOsOverlay(el, true);
    }
  });
  el.addEventListener("drop", (e) => {
    const dndOpts = currentOpts();
    let assetId = "";
    try { assetId = e.dataTransfer?.getData?.(LOCAL_ASSET_DRAG_MIME) || ""; } catch {}
    if (!assetId && isAssetDrag(e)) assetId = mlDragAssetId || "";
    if (assetId) {
      e.preventDefault();
      const zone = e.target?.closest?.("[data-ml-dropzone]");
      mlEndDrag(el);
      // same code path as the card buttons — drop is just another way in
      if (zone) useLocalAsset(assetId, zone.dataset.mlDropzone === "ref" ? "ref" : "edit", el, dndOpts);
      return;
    }
    if (!isFileDrag(e)) return;
    e.preventDefault();
    mlEndDrag(el);
    const catalogue = e.target?.closest?.("[data-ml-catalog-drop]");
    if (catalogue || session.tab === "assets") {
      uploadCatalogueFiles(e.dataTransfer?.files || [], el, dndOpts, "drag-drop");
      return;
    }
    if (e.target?.closest?.("[data-ml-drop]")) return; // Shot Builder's reference uploader owns drops on itself
    const fileObj = [...(e.dataTransfer?.files || [])].find((f) => /^(image|video)\//i.test(f.type || ""));
    if (!fileObj) {
      dndOpts.notify?.("Media Lab", "Only image or video files can be dropped into the editor.");
      return;
    }
    openDroppedFileInEditor(fileObj, el, dndOpts);
  });
}

function wireDrawer(el, kind, cfg, opts, esc) {
  if (kind === "templates") {
    el.querySelectorAll(".ml-drawer [data-ml-presets] button").forEach((b) => b.onclick = () => {
      const preset = MEDIA_PRESETS.find((p) => p.id === b.dataset.v);
      if (preset) applyPreset(preset);
      session.tab = "generate"; activeDrawer = null;
      renderMediaStudio(el, opts);
    });
  }
  if (kind === "settings") {
    el.querySelectorAll("[data-ml-set-modality] button").forEach((b) => b.onclick = () => { setModality(b.dataset.v); renderMediaStudio(el, opts); });
    const aspect = el.querySelector("[data-ml-set-aspect]");
    if (aspect) aspect.onchange = () => { genState.aspect = aspect.value; markCustomPreset(); renderMediaStudio(el, opts); };
    el.querySelectorAll("[data-ml-set-count] button").forEach((b) => b.onclick = () => { genState.count = +b.dataset.v; markCustomPreset(); renderMediaStudio(el, opts); });
    el.querySelectorAll("[data-ml-set-dur] button").forEach((b) => b.onclick = () => { genState.duration = +b.dataset.v; markCustomPreset(); renderMediaStudio(el, opts); });
    const style = el.querySelector("[data-ml-set-style]");
    if (style) style.onchange = () => { genState.style = style.value; markCustomPreset(); renderMediaStudio(el, opts); };
    el.querySelectorAll("[data-ml-set-quality] button").forEach((b) => b.onclick = () => { genState.quality = b.dataset.v || "standard"; renderMediaStudio(el, opts); });
    const prov = el.querySelector("[data-ml-set-provider]");
    if (prov) prov.onchange = () => { genState.provider = prov.value; genState.model = ""; renderMediaStudio(el, opts); };
    const model = el.querySelector("[data-ml-set-model]");
    if (model) model.onchange = () => { genState.model = model.value; };
    const neg = el.querySelector("[data-ml-set-neg]");
    if (neg) neg.oninput = () => { genState.negative = neg.value; };
    const recheck = el.querySelector("[data-ml-set-recheck]");
    if (recheck) recheck.onclick = async () => {
      recheck.disabled = true;
      recheck.innerHTML = `${svgIc("spark")} Checking...`;
      await checkEngineHealth(cfg, true).catch(() => null);
      opts.notify?.("Media Lab", "Media Lab status refreshed.");
      renderMediaStudio(el, opts);
    };
  }
}

function applyJobToGenerator(job) {
  genState.modality = job.modality === "video" ? "video" : "image";
  genState.provider = job.provider || PRIMARY_MEDIA_LANE;
  genState.model = job.model || "";
  genState.prompt = job.prompt || "";
  genState.aspect = job.parameters?.aspect || "1:1";
  genState.style = job.parameters?.style || "Cinematic";
  genState.quality = job.parameters?.quality || "standard";
  genState.count = Math.max(1, Number(job.parameters?.count) || 1);
  genState.duration = Math.max(1, Number(job.parameters?.duration) || 6);
  genState.preset = "custom";
}

function renderPending(body, cfg, opts, root) {
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const activeHtml = pendingJobs.length
    ? `
      <div class="ml-pending-list" aria-label="Pending media jobs">
        ${pendingJobs.map((job) => `
          <article class="ml-pending-card">
            <img class="ml-pending-phantom" src="/app/assets/poses/conjure.webp" alt="" loading="lazy" />
            <div class="ml-pending-copy">
              <span>Generating</span>
              <b>${esc(job.prompt || "Untitled media request")}</b>
              <i>${esc(job.modality)} · ${esc(job.aspect)} · ${esc(job.style)} · ${esc(job.status || "running")} · started ${Math.max(1, Math.round((Date.now() - job.startedAt) / 60000))}m ago</i>
            </div>
            <button class="ml-pool-act is-danger" type="button" data-ml-cancel-job="${esc(job.id)}">Cancel</button>
          </article>`).join("")}
      </div>`
    : pendingJobsError ? `<div class="ml-idle" role="alert"><b>${esc(pendingJobsError)}</b><button type="button" class="ml-pool-act" data-ml-queue-retry>Retry queue</button></div>`
      : `<div class="ml-idle"><b>No pending media.</b><i>Active renders appear here.</i></div>`;
  const recentHtml = recentMediaJobs.length
    ? `<section class="ml-recent-jobs" aria-label="Recent media attempts">
        <div class="ml-section-head"><div><span>Recent attempts</span><b>Retry without rebuilding the brief</b></div></div>
        <div class="ml-pending-list">
          ${recentMediaJobs.map((job) => `
            <article class="ml-pending-card is-terminal">
              <img class="ml-pending-phantom" src="/app/assets/poses/inspect.webp" alt="" loading="lazy" />
              <div class="ml-pending-copy">
                <span>${esc(job.status)} · attempt ${esc(job.attempt)}</span>
                <b>${esc(job.prompt || "Untitled media request")}</b>
                <i>${esc(job.errorMessage || (job.status === "cancelled" ? "Cancelled before completion." : "No verified media output was returned."))}</i>
              </div>
              <button class="ml-pool-act" type="button" data-ml-retry-job="${esc(job.id)}">Retry</button>
            </article>`).join("")}
        </div>
      </section>`
    : "";
  body.innerHTML = `<div class="ml-pending-stack">${activeHtml}${recentHtml}</div>`;
  body.querySelector("[data-ml-queue-retry]")?.addEventListener("click", (event) => {
    event.currentTarget.disabled = true;
    pendingJobsLoadedTenant = "";
    void hydratePendingJobs(root, opts);
  });
  body.querySelectorAll("[data-ml-cancel-job]").forEach((button) => {
    button.addEventListener("click", async () => {
      const jobId = button.dataset.mlCancelJob;
      const cancelledJob = pendingJobs.find((job) => job.id === jobId);
      button.disabled = true;
      pendingJobControllers.get(jobId)?.abort();
      try {
        const stored = await transitionMediaJob(jobId, "cancelled");
        recentMediaJobs = [normalizePendingJob(stored), ...recentMediaJobs].slice(0, 6);
      } catch {
        if (cancelledJob) recentMediaJobs = [{ ...cancelledJob, status: "cancelled", finishedAt: Date.now() }, ...recentMediaJobs].slice(0, 6);
      }
      pendingJobs = pendingJobs.filter((job) => job.id !== jobId);
      renderPending(body, cfg, opts, root);
    });
  });
  body.querySelectorAll("[data-ml-retry-job]").forEach((button) => {
    button.addEventListener("click", async () => {
      const source = recentMediaJobs.find((job) => job.id === button.dataset.mlRetryJob);
      if (!source) return;
      button.disabled = true;
      try {
        const retry = await retryMediaJob(source.id);
        applyJobToGenerator(normalizePendingJob(retry));
        session.tab = "generate";
        renderMediaStudio(root, opts);
        const liveBody = root.querySelector("[data-ml-body]");
        await runGenerate(liveBody, cfg, opts, root, esc, retry);
      } catch (error) {
        button.disabled = false;
        opts.notify?.("Media Factory", `Retry did not start: ${error?.message || "unknown error"}.`);
      }
    });
  });
}

/* ---- Generate ---- */
const genState = { modality: "image", provider: IMAGE_MEDIA_LANE, model: "", prompt: "", negative: "", aspect: "1:1", count: 2, quality: "standard", style: "Cinematic", duration: 6, ref: null, showNeg: false, preset: "custom", stageFull: false };

function activePreset() {
  return MEDIA_PRESETS.find((p) => p.id === genState.preset) || null;
}
function presetSpec(p) {
  return `${p.modality === "video" ? "Video" : "Image"} · ${p.aspect}${p.modality === "video" ? ` · ${p.duration}s` : ` · ${p.count || 1} take${(p.count || 1) > 1 ? "s" : ""}`}`;
}
function presetCardMeta(p) {
  return [
    p.aspect,
    p.modality === "video" ? `${p.duration}s` : `${p.count || 1} take${(p.count || 1) > 1 ? "s" : ""}`,
    p.style,
  ].filter(Boolean);
}
function applyPreset(p) {
  genState.preset = p.id;
  genState.modality = p.modality;
  genState.aspect = p.aspect;
  genState.style = p.style || genState.style;
  if (p.modality === "video") genState.duration = p.duration || genState.duration;
  else genState.count = p.count || genState.count;
  if (!genState.prompt.trim()) genState.prompt = p.prompt || "";
}
function setModality(v) {
  genState.modality = v;
  markCustomPreset();
  if (v === "video") {
    genState.aspect = "9:16";
    genState.duration = 8;
  } else {
    genState.aspect = "1:1";
    genState.count = 2;
  }
}
function markCustomPreset() {
  genState.preset = "custom";
}

function aspectGroups(aspects) {
  return {
    landscape: aspects.filter(([, r]) => r > 1.2),
    square: aspects.filter(([, r]) => r >= 0.9 && r <= 1.2),
    portrait: aspects.filter(([, r]) => r < 0.9),
  };
}
function aspectOptions(groups, esc) {
  const grp = (label, list) => list.length ? `<optgroup label="${label}">${list.map(([k]) => `<option value="${esc(k)}" ${genState.aspect === k ? "selected" : ""}>${esc(k)}</option>`).join("")}</optgroup>` : "";
  return `${grp("Landscape", groups.landscape)}${grp("Portrait", groups.portrait)}${grp("Square", groups.square)}`;
}

function renderGenerate(body, cfg, opts, root) {
  const esc = opts.esc || ((s) => String(s));
  const provs = providersFor(cfg, genState.modality);
  if (!provs.find((p) => p.id === genState.provider)) genState.provider = (provs[0] && provs[0].id) || "";
  const p = provider(cfg, genState.provider);
  const models = (p && p.models[genState.modality]) || [];
  if (!models.includes(genState.model)) genState.model = models[0] || "";
  const aspects = genState.modality === "video" ? VID_ASPECTS : IMG_ASPECTS;
  if (!aspects.find(([k]) => k === genState.aspect)) genState.aspect = aspects[0][0];

  body.innerHTML = `
    <div class="ml-workspace">
      <section class="ml-brief" aria-label="Shot Builder">
        <div class="ml-brief-head">
          <div class="ml-card-head"><b>Shot Builder</b></div>
          <button class="ml-setup-link" data-ml-open-settings type="button">${svgIc("gear")} ${genState.modality === "video" ? "Video" : "Image"} · ${genState.aspect} · ${esc(genState.style)}</button>
        </div>

        <label class="ml-field"><span>Reference</span>
          <div class="ml-drop ${genState.ref ? "has-ref" : ""}" data-ml-drop data-ml-dropzone="ref" data-ml-dropzone-label="Drop to use as reference">
            ${genState.ref
              ? `<img src="${genState.ref}" alt="reference"/><span class="ml-drop-copy"><b>Reference attached</b><i>Style, logo, continuity</i></span><button class="ml-drop-x" data-ml-clearref aria-label="Remove reference image">${svgIc("close")}</button>`
              : `<span class="ml-drop-ic">${svgIc("upload")}</span><span class="ml-drop-copy"><b>Add reference image</b><i>Optional — style, logo, continuity</i></span><button class="ml-drop-browse" type="button">Browse files</button>`}
            <input type="file" accept="image/*" data-ml-file hidden />
          </div>
        </label>

        <label class="ml-field ml-field-brief ml-field-hero"><span>Prompt</span>
          <div class="ml-prompt-wrap">
            <textarea class="ml-prompt" data-ml-prompt rows="3" placeholder="Describe the shot — subject, setting, light, mood, camera movement, style…">${esc(genState.prompt)}</textarea>
            <button class="ml-enhance" data-ml-enhance title="Improve prompt">${svgIc("spark")} Enhance</button>
          </div>
        </label>

        ${!genState.provider ? `<button class="ml-settings-needed" data-ml-open-settings type="button">${svgIc("gear")} Connect Media Lab</button>` : ""}
        <p class="ml-render-error" data-ml-render-error role="alert" hidden></p>

        <button class="ml-generate ml-hero" data-ml-generate ${!genState.provider ? "disabled" : ""}>
          <span class="ml-generate-glow" aria-hidden="true"></span>
          <span class="ml-generate-main">${pendingJobs.length ? `${svgIc("spark")} <span data-ml-busy-label>Working…</span>` : `${svgIc("bolt")} Generate ${genState.modality === "video" ? "cut" : "image"}`}</span>
          <i class="ml-generate-hint">${pendingJobs.length ? "Phantom is handling the rest" : "Phantom handles the rest"}</i>
        </button>
      </section>

      <section class="ml-stage" data-ml-results aria-label="Preview Stage">
        <div class="ml-stage-frame ${pendingJobs.length ? "is-busy" : ""} ${genState.stageFull ? "is-full" : ""}">
          <header class="ml-stage-top">
            <span class="ml-rec ${pendingJobs.length ? "is-live" : ""}"><i aria-hidden="true"></i><span data-ml-busy-stage>${pendingJobs.length ? "Rendering" : "Stage ready"}</span></span>
            <b>Preview Stage</b>
            <span class="ml-stage-tools">
              <span class="ml-stage-chip">${genState.aspect}${genState.modality === "video" ? ` · ${genState.duration}s` : ""}</span>
              <button class="ml-stage-ic" data-ml-fullscreen title="${genState.stageFull ? "Exit fullscreen" : "Fullscreen"}" aria-label="Toggle fullscreen preview">${svgIc(genState.stageFull ? "collapse" : "expand")}</button>
            </span>
          </header>
          <div class="ml-stage-view">
            ${resultsHtml(esc)}
          </div>
          <footer class="ml-stage-meta">${settingsChips(esc)}</footer>
        </div>
      </section>
    </div>
    ${nextStepsHtml(esc)}
    ${jobLogHtml(esc)}`;

  wireGenerate(body, cfg, opts, root, esc);
}

/* ---- Next steps: what to do with the latest cut, once one exists ---- */
function nextStepsHtml(esc) {
  const recent = session.assets.filter((a) => a.fromGen);
  if (pendingJobs.length || !recent.length) return "";
  const unsavedCount = recent.filter((a) => !a.saved).length;
  return `
    <div class="ml-next" aria-label="Next steps">
      <div class="ml-next-head">${svgIc("spark")}<b>Next steps</b><span>Choose what happens to this cut</span></div>
      <div class="ml-next-grid">
        <button class="ml-next-card is-neon" data-ml-next="save" ${unsavedCount ? "" : "disabled"}>
          ${svgIc("check")}<b>Save to Media Pool</b><span>${unsavedCount ? `${unsavedCount} unsaved` : "All saved"}</span>
        </button>
        <button class="ml-next-card is-cyan" data-ml-next="hub">
          ${svgIc("hub")}<b>Create post</b><span>Saves to the pool if needed</span>
        </button>
        <button class="ml-next-card is-gold" data-ml-next="ref">
          ${svgIc("image")}<b>Use as reference</b><span>Continuity for the next take</span>
        </button>
        <button class="ml-next-card is-ghost" data-ml-next="download">
          ${svgIc("download")}<b>Download</b><span>Save the file locally</span>
        </button>
      </div>
    </div>`;
}

/* ---- Job log: a slim, honest trail of what actually just happened ---- */
let jobLog = [];
function logJob(kind, text) {
  jobLog.unshift({ kind, text, at: Date.now() });
  jobLog = jobLog.slice(0, 40);
}
function jobLogHtml(esc) {
  if (!jobLog.length) return "";
  const recent = jobLog.slice(0, 6);
  return `<div class="ml-joblog" aria-label="Recent activity">
    <span class="ml-joblog-label">${svgIc("play")}Job log</span>
    <div class="ml-joblog-rows">${recent.map((e) => `<span class="ml-joblog-row is-${e.kind}"><i></i>${esc(e.text)}</span>`).join("")}</div>
    <button class="ml-joblog-clear" data-ml-joblog-clear type="button">Clear</button>
  </div>`;
}

function settingsChips(esc) {
  const preset = activePreset();
  const chips = [
    preset ? preset.label : "Custom",
    genState.modality === "video" ? "Video" : "Image",
    genState.style !== "None" ? genState.style : null,
    genState.aspect,
    genState.modality === "video" ? `${genState.duration}s` : `${genState.count} take${genState.count > 1 ? "s" : ""}`,
  ].filter(Boolean);
  return `<div class="ml-brief-chips" aria-label="Current generation settings">${chips.map((c) => `<span>${esc(String(c))}</span>`).join("")}</div>`;
}

/* one slim status strip, not a wall of cards — render mode is already shown
   in the stage's settings chips, and safeguards don't need their own card
   for something as low-stakes as generating an image. Queue tucks into a
   native <details> dropdown instead of always-on real estate. */
function railHtml(cfg, esc) {
  const queue = session.assets.slice(0, 6);
  const meterPct = Math.max(4, Math.min(100, Math.round((cfg.credits / 480) * 100)));
  return `
      <div class="ml-rail" aria-label="Production status">
        <div class="ml-rail-credit" title="Production credits">
          ${svgIc("bolt")}<b>${cfg.credits}</b><span>credits</span>
          <span class="ml-rail-credit-meter"><i style="width:${meterPct}%"></i></span>
        </div>
        <span class="ml-chip is-ready" title="Publish selects saved Media Pool sources; renders are not copied into a separate content library automatically.">${svgIc("hub")} Media Pool source</span>
        <details class="ml-queue-drop">
          <summary>${svgIc("play")} Queue <b>${queue.length}</b></summary>
          <div class="ml-queue-pop">
            ${queue.length
              ? `<div class="ml-queue">${queue.map((a) => queueRow(a, esc)).join("")}</div>`
              : `<p class="ml-rail-empty">Queue clear — the stage is yours.</p>`}
          </div>
        </details>
      </div>`;
}

function queueRow(a, esc) {
  const status = a.saved ? "saved" : (a.meta && a.meta.preview) ? "preview" : "live";
  const label = a.type === "video" ? "Video take" : "Still frame";
  return `<button class="ml-q-row" data-tile-act="edit" data-id="${a.id}" title="Open in editor" aria-label="Open ${label.toLowerCase()} in editor">
    <img src="${a.url}" alt=""/>
    <span class="ml-q-info"><b>${label}</b><i>${esc(String((a.meta && a.meta.prompt) || "Untitled shot").slice(0, 42))}</i></span>
    <em class="ml-q-badge is-${status}">${status}</em>
  </button>`;
}

const estCredits = () => genState.modality === "video" ? genState.duration * 4 : genState.count * (genState.quality === "high" ? 6 : 3);
function saveMediaPoolSource(asset, extra = {}) {
  const title = extra.title || (asset.type === "video" ? "Generated video" : "Generated image");
  /* Save the media as a reusable Media Pool source. Content Hub/Publish can
     select it later, but generated work no longer auto-fills a separate
     Content Hub library just because a render finished. */
  if (asset?.url && /^data:(image|video)\//.test(asset.url) && assetsAvailable()) {
    const ext = asset.type === "video" ? "mp4" : (asset.url.slice(5, asset.url.indexOf(";")).split("/")[1] || "png");
    saveToAssetCloud(asset.url, `${title.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.${ext}`, {
      source: "media-lab",
      tags: [extra.style || genState.style, extra.provider || genState.provider].filter(Boolean),
    }).catch(() => {});
  }
  try {
    const result = registerContentAsset({
      ...asset,
      title,
      prompt: extra.prompt || (asset.meta && asset.meta.prompt) || genState.prompt,
      source: "Media Pool",
      provider: extra.provider || asset.meta?.provider || genState.provider,
      model: extra.model || asset.meta?.model || genState.model,
      style: extra.style || asset.meta?.style || genState.style,
      aspect: extra.aspect || asset.meta?.aspect || genState.aspect,
      duration: extra.duration || asset.meta?.duration || genState.duration,
      live: !!extra.live,
      createdAt: asset.at || Date.now(),
    });
    if (result?.stats) mlPoolCount = result.stats.count;
    return result.stats;
  } catch {
    return null;
  }
}
/* Chat is another door into Media Lab, not a second image/video provider.
   Keep the request preparation, entitlement checks, job polling, honest
   preview state, and Media Pool registration in this module so a user can
   type a creative brief anywhere in PhantomForce and get the same result
   they would get from the Create tab. */
function chatMediaPlan(raw = "") {
  const text = cleanBrief(raw, 2200);
  if (!text) return null;
  const lower = text.toLowerCase();
  const artifact = /\b(?:image|photo|picture|portrait|graphic|illustration|artwork|art|thumbnail|cover|poster|banner|video|reel|clip|short|film|animation|motion|tiktok|story)\b/i;
  const create = /\b(?:create|make|generate|produce|design|shoot|render|animate)\b/i;
  const directAsk = /\b(?:i\s+(?:want|need)|give\s+me|show\s+me)\s+(?:an?\s+)?(?:image|photo|picture|portrait|graphic|illustration|artwork|art|thumbnail|cover|poster|banner|video|reel|clip|short|film|animation|motion|tiktok|story)\b/i;
  // "How do I make a video?" is a question about the product, not a spend.
  const howTo = /^\s*(?:how|what|why|when|where)\b/i.test(text);
  if ((!create.test(text) && !directAsk.test(text)) || !artifact.test(text) || howTo) return null;

  const modality = /\b(?:video|reel|clip|short|film|animation|animate|motion|tiktok|story)\b/i.test(text) ? "video" : "image";
  const aspect = /\b(?:vertical|portrait|reel|tiktok|short|story)\b/i.test(text)
    ? "9:16"
    : /\b(?:instagram|feed|social|portrait ad)\b/i.test(text)
      ? "4:5"
      : modality === "video" ? "16:9" : "1:1";
  const durationMatch = text.match(/\b(\d{1,2})\s*(?:seconds?|secs?|s)\b/i);
  const duration = Math.max(2, Math.min(30, Number(durationMatch?.[1] || 6)));
  const style = /\b(?:product|ecommerce|packshot)\b/i.test(lower)
    ? "Product"
    : /\b(?:portrait|headshot)\b/i.test(lower)
      ? "Portrait"
      : /\b(?:neon|cyber|futuristic|sci[ -]?fi)\b/i.test(lower)
        ? "Neon"
        : /\b(?:editorial|magazine)\b/i.test(lower)
          ? "Editorial"
          : "Cinematic";
  // Remove only the command shell. The artistic brief remains literal.
  const prompt = cleanBrief(text
    .replace(/^(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+)?(?:create|make|generate|produce|design|shoot|render|animate)\s+(?:me\s+)?(?:an?\s+)?(?:image|photo|picture|portrait|graphic|illustration|artwork|art|thumbnail|cover|poster|banner|video|reel|clip|short|film|animation|motion|tiktok|story)\s*(?:of|for|showing)?\s*/i, "")
    .replace(/^(?:i\s+(?:want|need)|give\s+me|show\s+me)\s+(?:an?\s+)?(?:image|photo|picture|portrait|graphic|illustration|artwork|art|thumbnail|cover|poster|banner|video|reel|clip|short|film|animation|motion|tiktok|story)\s*(?:of|for|showing)?\s*/i, "")) || text;
  return { text, prompt, modality, aspect, duration, style };
}

function chatMediaTitle(plan) {
  const subject = cleanBrief(plan?.prompt || "", 58).replace(/[.?!]+$/, "");
  const kind = plan?.modality === "video" ? "Video" : "Image";
  return subject ? `${kind} · ${subject}` : `Generated ${kind.toLowerCase()}`;
}

function chatMediaCardAsset(asset, plan, title, state) {
  if (!asset?.url) return null;
  return {
    id: asset.id,
    // Offline/queued video previews are deliberately rendered as image data
    // URLs by Media Lab. Present that as a still preview, never as a broken
    // <video> element; a live video keeps its native player in chat.
    type: asset.type === "video" && !/^data:image\//i.test(asset.url) ? "video" : "image",
    url: asset.url,
    title,
    status: state,
    prompt: plan.prompt,
    saved: state === "saved",
  };
}

export async function generateMediaFromChat(raw = "") {
  const plan = chatMediaPlan(raw);
  if (!plan) return { handled: false };

  try {
    const cfg = loadCfg();
    const requestedLane = normalizeLaneId(cfg.routing?.[plan.modality] || PRIMARY_MEDIA_LANE);
    const enabledLane = provider(cfg, requestedLane)?.enabled
      ? requestedLane
      : providersFor(cfg, plan.modality)[0]?.id || "";
    if (!enabledLane) {
      return {
        handled: true,
        state: "unavailable",
        say: "Media Lab is not enabled for this workspace, so I did not send the brief anywhere.",
      };
    }
    const lane = normalizeLaneId(enabledLane);
    const laneConfig = provider(cfg, lane) || {};
    const model = laneConfig.defaultModel?.[plan.modality] || laneConfig.models?.[plan.modality]?.[0] || "";
    const health = await checkEngineHealth(cfg).catch(() => engineHealth);
    const spendLane = !!(health.media?.[lane] || health.engine?.cliFallbackEnabled);
    const out = await generate(cfg, {
      modality: plan.modality,
      provider: lane,
      model,
      prompt: plan.prompt,
      negative: "",
      style: plan.style,
      preset: "Chat brief",
      // Pressing Enter on an explicit creative request is the direct render
      // instruction. The backend remains the final entitlement/policy gate.
      approved: true,
      creditWarningShown: spendLane,
      ref: null,
      params: { aspect: plan.aspect, count: 1, quality: "standard", duration: plan.duration },
    });
    if (out.approvalRequired) {
      return {
        handled: true,
        state: "approval_required",
        say: out.message || "Media Lab requires an approval before it can render this brief. Nothing was generated or charged.",
      };
    }
    const title = chatMediaTitle(plan);
    const stamp = Date.now();
    const assets = (out.assets || []).map((asset, index) => ({
      id: `chat-gen-${stamp}-${index}`,
      ...asset,
      fromGen: true,
      at: stamp,
      meta: {
        ...(asset.meta || {}),
        title,
        prompt: out.spec?.original_prompt || plan.prompt,
        provider: lane,
        model: out.spec?.model || model,
        style: plan.style,
        aspect: plan.aspect,
        duration: plan.duration,
        live: !!out.live,
      },
    }));
    if (!assets.length) {
      return {
        handled: true,
        state: "failed",
        say: "Media Lab did not return a file for that brief, so I did not create a fake result. Try a more specific visual description in chat or open Media Lab to inspect the engine.",
      };
    }

    if (out.live) {
      assets.forEach((asset) => {
        asset.saved = true;
        saveMediaPoolSource(asset, {
          title,
          prompt: plan.prompt,
          provider: lane,
          model: out.spec?.model || model,
          style: plan.style,
          aspect: plan.aspect,
          duration: plan.duration,
          live: true,
        });
      });
      cfg.credits = Math.max(0, cfg.credits - (plan.modality === "video" ? plan.duration * 4 : 3));
      saveCfg(cfg);
      logJob("ok", `Chat generated and saved a ${plan.modality}`);
      return {
        handled: true,
        state: "saved",
        say: `Done — the ${plan.modality} is right here and saved to Media Pool. I kept your original brief as the source prompt.`,
        media: assets.map((asset) => chatMediaCardAsset(asset, plan, title, "saved")).filter(Boolean),
        title,
      };
    }

    const previewState = out.queued ? "queued" : "preview";
    const detail = explainMediaFailure(out.fallbackReason, out.fallbackDetail, out.fallbackLane);
    const reason = out.queued
      ? "Media Lab has the draft in its review lane, so this is a clearly labeled preview rather than a finished render."
      : `Media Lab could not finish the render${detail ? ` — ${detail}` : ""}.`;
    logJob(out.queued ? "ok" : "warn", out.queued ? "Chat brief queued for Media Lab review" : "Chat render fell back to an honest preview");
    return {
      handled: true,
      state: previewState,
      say: `${reason} I have not saved it to Media Pool as a completed asset.`,
      media: assets.map((asset) => chatMediaCardAsset(asset, plan, title, previewState)).filter(Boolean),
      title,
    };
  } catch (error) {
    return {
      handled: true,
      state: "failed",
      say: `Media Lab could not start that render: ${cleanBrief(error?.message || "the media connection was unavailable", 160)}. Nothing was saved to Media Pool.`,
    };
  }
}

/* Any store.save() anywhere in the app re-renders the whole active workspace
   page (see boot()'s store.onChange in main.js), which tears down and rebuilds
   the Media Lab DOM. A `body`/`root` reference captured before an `await` in
   runGenerate can go stale well before that job finishes. `[data-ml-body]` and
   `[data-media-suite-body]` stay unique while Media Lab is mounted, so re-query
   them live instead of trusting the closure-captured nodes. */
function liveMediaLabBody(body) {
  return document.body.contains(body) ? body : document.querySelector("[data-ml-body]");
}
function liveMediaLabRoot(root, liveBody) {
  if (document.body.contains(root)) return root;
  return liveBody?.closest("[data-media-suite-body]") || liveBody?.parentElement || null;
}
function refreshGeneratePanel(body, cfg, opts, root) {
  const liveBody = liveMediaLabBody(body);
  if (!liveBody) return; // Media Lab isn't on screen anymore -- nothing to paint
  const liveRoot = liveMediaLabRoot(root, liveBody);
  if (!liveRoot) return;
  renderMediaStudio(liveRoot, opts);
}
function skeletons(n) { return `<div class="ml-grid ml-stage-grid">${Array.from({ length: n }, () => `<div class="ml-skel"><div class="ml-skel-shim"></div></div>`).join("")}</div>`; }
const IDLE_HINTS = [
  "Game trailer teaser: neon dusk city",
  "Landing page hero for an indie game launch",
  "Social kit: three posts for a product drop",
  "Emerald smoke logo reveal",
];
function resultsHtml(esc) {
  const recent = session.assets.filter((a) => a.fromGen);
  if (pendingJobs.length) return `
    <div class="ml-wait-card">
      <img class="ml-wait-phantom" src="/app/assets/poses/conjure.webp" alt="" loading="lazy" />
      <div class="ml-wait-copy">
        <span>Media is generating</span>
        <b>Keep creating while Phantom works.</b>
        <i>Your media is being generated. Create more now while you wait. Jobs show up in Pending, and completed assets move into Media Pool. Happy creating.</i>
      </div>
    </div>`;
  if (!recent.length) return `
    <div class="ml-idle">
      <div class="ml-idle-orb" aria-hidden="true"><span></span><span></span><span></span></div>
      <b>Create with context</b>
      <i>Phantom preps the brief, creates the media, reviews the output, and keeps finished work in Media Pool so Publish can turn it into posts when you choose.</i>
      <div class="ml-board" aria-hidden="true">
        ${["1:1", "4:5", "16:9", "9:16", "3:2"].map((r, i) => `<span class="ml-board-cell" style="--d:${(i * 0.4).toFixed(1)}s" data-ratio="${r}"></span>`).join("")}
      </div>
      <div class="ml-idle-hints">
        ${IDLE_HINTS.map((h) => `<button data-ml-hint="${esc(h)}">${esc(h)}</button>`).join("")}
      </div>
    </div>`;
  return `<div class="ml-grid ml-stage-grid">${recent.slice(0, 8).map((a) => tileHtml(a, esc)).join("")}</div>`;
}
function tileHtml(a, esc) {
  return `<figure class="ml-tile ${a.meta && a.meta.preview ? "is-preview" : ""}" data-asset="${a.id}">
    <button class="ml-tile-x" data-tile-act="remove" data-id="${a.id}" title="Remove" aria-label="Remove generated asset">×</button>
    <img src="${a.url}" alt="${esc((a.meta && a.meta.prompt) || "generation")}" loading="lazy"/>
    ${a.type === "video" ? `<span class="ml-play">${svgIc("play")}</span>` : ""}
    ${a.meta && a.meta.preview ? `<span class="ml-badge">preview</span>` : `<span class="ml-badge ml-badge-live">live</span>`}
    <figcaption class="ml-tile-bar">
      <button data-tile-act="edit" data-id="${a.id}" title="Edit" aria-label="Edit">${svgIc("edit")}</button>
      <button data-tile-act="save" data-id="${a.id}" title="Save to Media Pool" aria-label="Save to Media Pool">${svgIc("check")}</button>
      <button data-tile-act="download" data-id="${a.id}" title="Download" aria-label="Download">${svgIc("upload")}</button>
      <button data-tile-act="regen" data-id="${a.id}" title="Regenerate" aria-label="Regenerate">${svgIc("spark")}</button>
      <button data-tile-act="ref" data-id="${a.id}" title="Use as reference" aria-label="Use as reference">${svgIc("image")}</button>
    </figcaption>
  </figure>`;
}

function wireGenerate(body, cfg, opts, root, esc) {
  const seg = (sel, fn) => body.querySelectorAll(`${sel} button`).forEach((b) => b.onclick = () => { fn(b.dataset.v); renderGenerate(body, cfg, opts, root); });
  seg("[data-ml-provs]", (v) => { genState.provider = v; });
  seg("[data-ml-quality]", (v) => { genState.quality = v; });
  if (body.querySelector("[data-ml-count]")) seg("[data-ml-count]", (v) => { genState.count = +v; markCustomPreset(); });
  if (body.querySelector("[data-ml-dur]")) seg("[data-ml-dur]", (v) => { genState.duration = +v; markCustomPreset(); });
  const aspectSel = body.querySelector("[data-ml-aspect-select]");
  if (aspectSel) aspectSel.onchange = () => { genState.aspect = aspectSel.value; markCustomPreset(); renderGenerate(body, cfg, opts, root); };
  const styleSel = body.querySelector("[data-ml-style-select]");
  if (styleSel) styleSel.onchange = () => { genState.style = styleSel.value; markCustomPreset(); renderGenerate(body, cfg, opts, root); };
  const modelSel = body.querySelector("[data-ml-model]");
  if (modelSel) modelSel.onchange = () => { genState.model = modelSel.value; };
  const pr = body.querySelector("[data-ml-prompt]"); if (pr) pr.oninput = () => { genState.prompt = pr.value; };
  const neg = body.querySelector("[data-ml-neg]"); if (neg) neg.oninput = () => { genState.negative = neg.value; };
  const tgl = body.querySelector("[data-ml-toggleneg]"); if (tgl) tgl.onclick = () => { genState.showNeg = !genState.showNeg; renderGenerate(body, cfg, opts, root); };
  const os = body.querySelector("[data-ml-open-settings]"); if (os) os.onclick = () => { activeDrawer = "settings"; if (root) renderMediaStudio(root, opts); };
  body.querySelectorAll("[data-ml-hint]").forEach((b) => b.onclick = () => { genState.prompt = b.dataset.mlHint; renderGenerate(body, cfg, opts, root); });

  const enh = body.querySelector("[data-ml-enhance]");
  if (enh) enh.onclick = async () => {
    if (!genState.prompt.trim()) return;
    enh.disabled = true; enh.innerHTML = `${svgIc("spark")} …`;
    genState.prompt = await enhancePrompt(cfg, genState.prompt);
    renderGenerate(body, cfg, opts, root);
  };

  // reference upload / drop
  const drop = body.querySelector("[data-ml-drop]");
  const file = body.querySelector("[data-ml-file]");
  const cx = body.querySelector("[data-ml-clearref]");
  if (cx) cx.onclick = (e) => { e.stopPropagation(); genState.ref = null; renderGenerate(body, cfg, opts, root); };
  if (drop && file) {
    drop.onclick = (e) => { if (!e.target.closest("[data-ml-clearref]")) file.click(); };
    file.onchange = () => readImage(file.files[0], (url) => { genState.ref = url; renderGenerate(body, cfg, opts, root); });
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("drag"); };
    drop.ondragleave = () => drop.classList.remove("drag");
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("drag"); readImage(e.dataTransfer.files[0], (url) => { genState.ref = url; renderGenerate(body, cfg, opts, root); }); };
  }

  const genBtn = body.querySelector("[data-ml-generate]");
  if (genBtn) genBtn.onclick = async () => {
    genBtn.disabled = true;
    try { await runGenerate(body, cfg, opts, root, esc); }
    finally { if (genBtn.isConnected) genBtn.disabled = !genState.provider; }
  };

  /* Engine Doctor: silent fallbacks looked like a dumb brain. Say EXACTLY
     what state the pipeline is in and what fixes it. */
  const doctor = body.querySelector("[data-ml-doctor]");
  /* the curtain stays down: the default view is a short state + a stats
     list, never a transport/vendor name. Anything genuinely technical
     (for whoever actually has to go fix it) lives behind the collapsed
     Details toggle instead of always being on screen. */
  const setDoctor = (state, titleText, stats, raw) => {
    doctor.dataset.state = state;
    doctor.querySelector("[data-ml-doctor-title]").textContent = titleText;
    doctor.querySelector("[data-ml-doctor-msg]").textContent = stats.filter(Boolean).join(" · ");
    const detailsEl = doctor.querySelector("[data-ml-doctor-details]");
    const rawEl = doctor.querySelector("[data-ml-doctor-raw]");
    if (raw) { rawEl.textContent = raw; detailsEl.hidden = false; }
    else { detailsEl.hidden = true; detailsEl.open = false; }
  };
  const runDoctor = async (force = false) => {
    if (!doctor) return;
    setDoctor("checking", "Checking the media engine…", []);
    const base = genBase(cfg).replace(/^https?:\/\//, "");
    const h = await checkEngineHealth(cfg, force).catch(() => engineHealth);
    if (!doctor.isConnected) return;
    const prov = genState.provider || PRIMARY_MEDIA_LANE;
    const ready = renderLaneReady(h, prov);
    if (force) lastRenderIssue = null;
    else if (ready && lastRenderIssue && Date.now() - (lastRenderIssue.at || 0) > 45000) lastRenderIssue = null;
    if (lastRenderIssue) {
      // a green "connected" banner must never contradict a failing render —
      // the most recent failure is THE state until it's cleared or fixed
      setDoctor("warn", "The last render didn't finish", ["Check the details, then re-check"],
        explainMediaFailure(lastRenderIssue.reason, lastRenderIssue.detail, lastRenderIssue.lane)
          || `${String(lastRenderIssue.reason || "unknown error")} — fix it on the admin box, then hit Re-check.`);
      return;
    }
    if (prov === IMAGE_MEDIA_LANE) {
      if (!h.hasToken && !h.bridgeAuth) {
        setDoctor("warn", "ChatGPT Bridge — Sign-in expired", ["Sign in, then re-check"],
          "Photos use the local ChatGPT Bridge. Refresh the admin session and ChatGPT browser session, then hit Re-check.");
      } else if (ready) {
        setDoctor("ok", "ChatGPT Bridge — Ready", ["Photos and still images use ChatGPT", "Higgsfield stays for video"]);
      } else {
        setDoctor("warn", "ChatGPT Bridge — Connect", ["Open Settings → ChatGPT Bridge"]);
      }
    } else if (h.engine && prov === PRIMARY_MEDIA_LANE) {
      const e = h.engine;
      const adminTail = null;
      // your session token lives in sessionStorage (tab-scoped) while "signed
      // in" state lives in localStorage (persists) — a new tab or a browser
      // restart can leave you looking signed in with no token to actually
      // authenticate render requests. Say THAT precisely, not a relayed
      // backend auth error that reads like a separate account is needed.
      if (!h.hasToken && e.status !== "connected") {
        setDoctor("warn", "Media Lab — Sign-in expired", ["Sign out, sign back in, then re-check"],
          "Your admin session needs a refresh. Sign out, sign back in, and hit Re-check.");
      } else if (ready) {
        setDoctor("ok", "Media Lab — Ready", ["Owner-approved", "Publish pulls from Media Pool"], adminTail);
      } else if (e.status === "not_configured") {
        setDoctor("warn", "Media Lab — Offline", ["Generation needs attention"], adminTail);
      } else {
        setDoctor("warn", "Media Lab — Blocked", ["Some creative tools need attention"], adminTail);
      }
    } else if (h.media[prov]) {
      setDoctor("ok", "Media Lab — Ready", ["Live generation enabled"]);
    } else if (h.bridge && !h.bridgeAuth) {
      setDoctor("warn", "Media Lab — Sign-in expired", ["Sign out, sign back in, then re-check"]);
    } else if (h.bridge) {
      setDoctor("ok", "Media Lab — Ready", ["Publish pulls from Media Pool"]);
    } else if (h.proxy) {
      setDoctor("warn", "Media Lab — Connect", ["Offline sketches only until connected"]);
    } else if (h.studio && prov === PRIMARY_MEDIA_LANE) {
      setDoctor("warn", "Media Lab — Connect", ["Media service is up", "render lane not ready"]);
    } else {
      setDoctor("down", "Media Lab — Unreachable", ["Generation needs attention"]);
    }
  };
  const runDoctorAndLog = async (force = false) => {
    await runDoctor(force);
    if (!doctor?.isConnected) return;
    const state = doctor.dataset.state;
    if (state === "checking" || (state === lastLoggedDoctorState && !force)) return;
    lastLoggedDoctorState = state;
    logJob(state === "ok" ? "ok" : state === "down" ? "down" : "warn", doctor.querySelector("[data-ml-doctor-title]")?.textContent || "Engine check");
    paintJobLog(body, esc);
  };
  doctor?.querySelector("[data-ml-doctor-retry]")?.addEventListener("click", async () => {
    await runDoctorAndLog(true);
    await refreshEngineMini(root, cfg, true);
  });
  runDoctorAndLog();

  body.querySelectorAll("[data-tile-act]").forEach((b) => b.onclick = () => tileAction(b.dataset.tileAct, b.dataset.id, cfg, opts, root, esc, body));

  /* stage fullscreen toggle — a real, self-contained UI state, not decoration */
  body.querySelector("[data-ml-fullscreen]")?.addEventListener("click", () => {
    genState.stageFull = !genState.stageFull;
    renderGenerate(body, cfg, opts, root);
  });

  /* Next steps: act on the freshest batch of generations */
  body.querySelector("[data-ml-next='save']")?.addEventListener("click", () => {
    const recent = session.assets.filter((a) => a.fromGen && !a.saved);
    recent.forEach((a) => { a.saved = true; saveMediaPoolSource(a); });
    if (opts.notify) opts.notify("Media Factory", `saved ${recent.length} generation${recent.length === 1 ? "" : "s"} to Media Pool.`);
    renderGenerate(body, cfg, opts, root);
  });
  body.querySelector("[data-ml-next='hub']")?.addEventListener("click", () => {
    const recent = session.assets.filter((a) => a.fromGen && !a.saved);
    recent.forEach((a) => { a.saved = true; saveMediaPoolSource(a); });
    if (recent.length && opts.notify) opts.notify("Media Factory", "saved the latest cut to Media Pool for Publish.");
    opts.openWorkspace && opts.openWorkspace("content");
  });
  body.querySelector("[data-ml-next='ref']")?.addEventListener("click", () => {
    const latest = session.assets.find((a) => a.fromGen);
    if (!latest) return;
    genState.ref = latest.url;
    renderGenerate(body, cfg, opts, root);
  });
  body.querySelector("[data-ml-next='download']")?.addEventListener("click", () => {
    const latest = session.assets.find((a) => a.fromGen);
    if (latest) downloadAsset(latest);
  });
  body.querySelector("[data-ml-joblog-clear]")?.addEventListener("click", () => { jobLog = []; paintJobLog(body, esc); });
}
let lastLoggedDoctorState = null;
function paintJobLog(body, esc) {
  const existing = body.querySelector(".ml-joblog");
  const html = jobLogHtml(esc);
  if (!html) { existing?.remove(); return; }
  if (existing) existing.outerHTML = html; else body.insertAdjacentHTML("beforeend", html);
  body.querySelector("[data-ml-joblog-clear]")?.addEventListener("click", () => { jobLog = []; paintJobLog(body, esc); });
}

async function runGenerate(body, cfg, opts, root, esc, existingLifecycleJob = null) {
  const scope = captureMediaScope();
  let pendingJob = null;
  let lifecycleJob = null;
  let lifecycleController = null;
  let lifecycleSettled = false;
  if (!genState.prompt.trim()) { const t = body.querySelector("[data-ml-prompt]"); if (t) { t.focus(); t.classList.add("shake"); setTimeout(() => t.classList.remove("shake"), 500); } return; }
  const errorSlot = body.querySelector("[data-ml-render-error]");
  const showError = (message) => {
    if (!errorSlot?.isConnected) return;
    errorSlot.textContent = message;
    errorSlot.hidden = !message;
  };
  showError("");
  /* Approval is opt-in (Settings > "Require approval before paid generation",
     off by default) — the owner already knows they're spending their own
     credits on their own account, so don't ask every single time unless
     they've explicitly turned that friction on for themselves or their team. */
  const health = await checkEngineHealth(cfg).catch(() => engineHealth); if (!mediaScopeCurrent(scope)) return;
  if (!isOwnerMediaWorkspace() && !health.media?.[genState.provider] && !provider(cfg, genState.provider)?.endpoint) {
    const message = "Connect a media generation provider for this workspace to render. You can upload and edit your files now.";
    showError(message);
    opts.notify?.("Media Lab", message);
    return;
  }
  const spendLane = !!(health.media?.[genState.provider] || health.engine?.cliFallbackEnabled);
  let approved = true;
  if (spendLane && cfg.requireApproval) {
    approved = window.confirm("This will use Media Lab credits. Approve render?");
    if (!approved) {
      if (opts.notify) opts.notify("Media Factory", "Render cancelled — nothing was charged.");
      return;
    }
  }
  const req = {
    modality: genState.modality, provider: genState.provider, model: genState.model,
    prompt: genState.prompt, negative: genState.negative, style: genState.style,
    preset: activePreset()?.label || "Custom",
    approved, creditWarningShown: spendLane,
    ref: genState.ref, params: { aspect: genState.aspect, count: genState.modality === "video" ? 1 : genState.count, quality: genState.quality, duration: genState.duration },
  };
  try {
    lifecycleJob = existingLifecycleJob || await createMediaJob({
        idempotencyKey: `media-${Date.now()}-${crypto.randomUUID?.() || Math.random().toString(16).slice(2)}`,
        modality: req.modality,
        prompt: req.prompt,
        provider: req.provider,
        model: req.model,
        parameters: { ...req.params, style: req.style, preset: req.preset },
        referenceAssetIds: [],
      });
    if (!mediaScopeCurrent(scope)) return; lifecycleJob = await transitionMediaJob(lifecycleJob.id, "running"); if (!mediaScopeCurrent(scope)) return;
  } catch (error) {
    if (!mediaScopeCurrent(scope)) return;
    const message = error?.status ? error.message : "Could not save the render request. Try again.";
    logJob("warn", message);
    showError(message);
    paintJobLog(body, esc);
    opts.notify?.("Media Lab", message);
    return;
  }
  lifecycleController = new AbortController();
  pendingJobControllers.set(lifecycleJob.id, lifecycleController);
  pendingJob = normalizePendingJob(lifecycleJob);
  pendingJobs.unshift(pendingJob);
  refreshGeneratePanel(body, cfg, opts, root);
  /* A draft/render can legitimately take a while — a frozen "Rendering…"
     button with no feedback reads as broken. Tick a live elapsed readout and
     step through reassuring copy the longer it runs, updated in place so we
     never disturb the mounted busy view with a full re-render. */
  const busyStartedAt = Date.now();
  const busyTick = () => {
    if (!mediaScopeCurrent(scope)) return;
    const liveBody = liveMediaLabBody(body);
    if (!liveBody) return;
    const s = Math.round((Date.now() - busyStartedAt) / 1000);
      const stageText = s < 15 ? "Rendering" : s < 45 ? "Still working" : s < 120 ? "Taking longer than usual — hang tight" : "Well past normal — checking Media Lab";
    const label = s < 60 ? `Working… ${s}s` : `Working… ${Math.floor(s / 60)}m ${s % 60}s`;
    const stageEl = liveBody.querySelector("[data-ml-busy-stage]");
    const labelEl = liveBody.querySelector("[data-ml-busy-label]");
    if (stageEl) stageEl.textContent = stageText;
    if (labelEl) labelEl.textContent = label;
  };
  const busyTimer = setInterval(busyTick, 1000);
  try {
    const out = await generate(cfg, req, lifecycleController.signal); if (!mediaScopeCurrent(scope)) return;
    if (out.approvalRequired) {
      // the backend refused to render without an explicit approval — honor it
      logJob("warn", "Awaiting your approval before this render can use credits");
      if (opts.notify) opts.notify("Media Factory", out.message || "This render needs your approval before it can use credits.");
      await transitionMediaJob(lifecycleJob.id, "failed", {
        errorCode: "approval_required",
        errorMessage: out.message || "Provider approval is required before generation.",
      });
      lifecycleSettled = true;
      return;
    }
    const stamp = Date.now();
    const created = out.assets.map((a, i) => ({
      id: `gen-${stamp}-${i}`,
      ...a,
      fromGen: true,
      at: stamp,
      meta: {
        ...(a.meta || {}),
        title: `${genState.modality === "video" ? "Generated video" : "Generated image"} · ${genState.style}`,
        prompt: out.spec?.original_prompt || genState.prompt,
        provider: genState.provider,
        model: out.spec?.model || genState.model,
        style: genState.style,
        aspect: genState.aspect,
        duration: genState.duration,
        preset: activePreset()?.label || "Custom",
        live: out.live,
      },
    }));
    created.forEach((asset) => {
      session.assets.unshift(asset);
    });
    session.assets = session.assets.slice(0, 60);
    /* Completed renders belong in Media Pool automatically — pending while
       rendering, in the pool the moment they land. Queued drafts and
       failed-render sketches stay out so the pool only holds real media. */
    if (out.live) {
      created.forEach((asset) => {
        asset.saved = true;
        saveMediaPoolSource(asset);
      });
      await transitionMediaJob(lifecycleJob.id, "completed", { outputAssetIds: created.map((asset) => asset.id) });
      lifecycleSettled = true;
    } else {
      await transitionMediaJob(lifecycleJob.id, "failed", {
        errorCode: out.queued ? "provider_queued_without_verified_output" : out.fallbackReason || "provider_failed",
        errorMessage: out.queued
          ? "The provider accepted a draft but did not return a verified media asset."
          : out.fallbackDetail || "The provider did not return a verified media asset.",
      });
      lifecycleSettled = true;
    }
    lastRenderIssue = out.live || out.queued
      ? null
      : { reason: out.fallbackReason || "unreachable", detail: out.fallbackDetail || "", lane: out.fallbackLane || "", at: Date.now() };
    logJob(out.live ? "ok" : out.queued ? "ok" : "warn",
      out.live ? `Generated ${out.assets.length} ${genState.modality}${out.assets.length > 1 ? "s" : ""}`
        : out.queued ? "Queued — waiting for final review in Media Lab"
        : `Render didn't complete — sketched locally (${out.fallbackReason || "unreachable"})`);
    if (opts.notify) {
      const why = out.live || out.queued ? "" : explainMediaFailure(out.fallbackReason, out.fallbackDetail, out.fallbackLane);
      const status = out.live
        ? "generated and saved to Media Pool:"
        : out.queued
          ? "queued in Media Lab — final review is waiting for"
          : `render failed (${out.fallbackReason || "unreachable"})${why ? ` — ${why};` : " —"} sketched the request locally for`;
      opts.notify("Media Factory", `${status} ${out.assets.length} ${genState.modality}${out.assets.length > 1 ? "s" : ""} - "${genState.prompt.slice(0, 40)}".`);
    }
    // spend credits only after a live provider asset returns; previews are free.
    if (out.live) {
      cfg.credits = Math.max(0, cfg.credits - estCredits());
      saveCfg(cfg);
    }
  } catch (error) {
    if (!mediaScopeCurrent(scope)) return; const cancelled = lifecycleController?.signal.aborted;
    if (!lifecycleSettled && lifecycleJob) {
      await transitionMediaJob(lifecycleJob.id, cancelled ? "cancelled" : "failed", {
        errorCode: cancelled ? "cancelled_by_user" : "generation_exception",
        errorMessage: cancelled ? "Cancelled by the operator." : (error?.message || "Media generation failed."),
      }).catch(() => null);
      lifecycleSettled = true;
    }
    logJob(cancelled ? "warn" : "error", cancelled ? "Render cancelled" : `Render failed: ${error?.message || "unknown error"}`);
    opts.notify?.("Media Factory", cancelled ? "Render cancelled — no result was saved." : "Render failed before a verified output was returned.");
  } finally {
    clearInterval(busyTimer);
    if (!mediaScopeCurrent(scope)) return;
    if (lifecycleJob) pendingJobControllers.delete(lifecycleJob.id);
    if (pendingJob) pendingJobs = pendingJobs.filter((job) => job.id !== pendingJob.id);
    pendingJobsLoadedTenant = "";
    refreshGeneratePanel(body, cfg, opts, root);
  }
}

function tileAction(act, id, cfg, opts, root, esc, body) {
  const a = session.assets.find((x) => x.id === id);
  if (!a) return;
  if (act === "download") return downloadAsset(a);
  if (act === "regen") { runGenerate(body, cfg, opts, root, esc); return; }
  if (act === "ref") { genState.ref = a.url; session.tab = "generate"; renderMediaStudio(root, opts); return; }
  if (act === "save") { a.saved = true; saveMediaPoolSource(a); if (opts.notify) opts.notify("Media Factory", "saved a generation to Media Pool."); renderMediaStudio(root, opts); return; }
  if (act === "edit") {
    session.edit = { url: a.url, type: a.type, id: a.id };
    session.tab = "edit";
    session.editMode = a.type === "video" ? "video" : "photo";
    if (a.type !== "video") {
      resetEdit();
      editState.loadedUrl = null;
    }
    renderMediaStudio(root, opts);
    return;
  }
  if (act === "remove") {
    session.assets = session.assets.filter((x) => x.id !== id);
    if (session.edit?.id === id) session.edit = null;
    if (opts.notify) opts.notify("Media Factory", "removed a local media asset.");
    renderMediaStudio(root, opts);
  }
}

/* ---- Library ---- */
/* ---- Media Pool: the workspace's persistent, publish-ready media ----
   Backed by the same store Content Hub publishes from (loadContentAssets),
   so anything visible here is selectable in Publish — one pool, no split
   truth. Pending renders show at the top and flip into the grid the moment
   they complete (runGenerate auto-saves live results). */
function poolAgeLabel(createdAt) {
  const mins = Math.max(1, Math.round((Date.now() - createdAt) / 60000));
  if (mins < 60) return `${mins}m ago`;
  if (mins < 1440) return `${Math.round(mins / 60)}h ago`;
  return `${Math.round(mins / 1440)}d ago`;
}
function poolPendingStrip(esc) {
  if (!pendingJobs.length) return "";
  return `<section class="ml-pool-pending" aria-label="Renders in progress">
    ${pendingJobs.map((job) => `
      <article class="ml-pool-pending-card">
        <span class="ml-rec is-live"><i aria-hidden="true"></i>Rendering</span>
        <b>${esc((job.prompt || "Untitled request").slice(0, 80))}</b>
        <i>${esc(job.modality)} · ${esc(job.aspect)} · started ${poolAgeLabel(job.startedAt)}</i>
      </article>`).join("")}
  </section>`;
}
function poolRecycleDaysLeft(asset) {
  const left = Math.ceil(((asset.trashExpiresAt || asset.trashedAt || Date.now()) - Date.now()) / 864e5);
  return Math.max(1, left);
}
function poolRecycleBinHtml(items, esc) {
  if (!items.length) return "";
  return `<details class="ml-recycle-bin">
    <summary>
      <span>${svgIc("close")} Recycle Bin</span>
      <b>${items.length} item${items.length === 1 ? "" : "s"} · ${30}-day recovery</b>
    </summary>
    <div class="ml-recycle-list">
      ${items.map((asset) => {
        const url = contentAssetDisplayUrl(asset);
        const media = url
          ? (asset.type === "video"
            ? `<video src="${esc(url)}" muted playsinline preload="metadata"></video>`
            : `<img src="${esc(url)}" alt="${esc(asset.title)}" loading="lazy"/>`)
          : `<span class="ml-pool-thumb-empty">No preview</span>`;
        return `<article class="ml-recycle-row">
          <figure>${media}</figure>
          <div>
            <b>${esc((asset.title || "Media item").slice(0, 64))}</b>
            <i>${esc(asset.type || "media")} · recoverable for ${poolRecycleDaysLeft(asset)}d</i>
          </div>
          <button class="ml-pool-act" data-pool-trash-act="restore" data-id="${esc(asset.id)}">Restore</button>
          <button class="ml-pool-act is-danger" data-pool-trash-act="purge" data-id="${esc(asset.id)}">Delete</button>
        </article>`;
      }).join("")}
    </div>
  </details>`;
}
function poolTileHtml(asset, esc) {
  const url = contentAssetDisplayUrl(asset);
  const media = url
    ? (asset.type === "video"
      ? `<video src="${esc(url)}" muted playsinline preload="metadata"></video>`
      : `<img src="${esc(url)}" alt="${esc(asset.title)}" loading="lazy"/>`)
    : `<span class="ml-pool-thumb-empty">${asset.syncedId ? "Loading preview…" : "Preview unavailable"}</span>`;
  return `<article class="ml-pool-card" data-pool-id="${esc(asset.id)}">
    <figure class="ml-pool-thumb" data-pool-media="${esc(asset.id)}" role="button" tabindex="0" title="Open in editor">${media}</figure>
    <div class="ml-pool-meta">
      <b>${esc(asset.title.slice(0, 60))}</b>
      <i>${esc(asset.source || "Media Lab")} · ${esc(asset.type)} · ${poolAgeLabel(asset.createdAt)} · ${asset.syncedId ? "backed up" : "this device"}</i>
    </div>
    <div class="ml-pool-actions">
      <button class="ml-pool-act is-primary" data-pool-act="publish" data-id="${esc(asset.id)}">${svgIc("hub")} Publish</button>
      ${asset.type === "image" ? `<button class="ml-pool-act" data-pool-act="edit" data-id="${esc(asset.id)}">${svgIc("edit")} Edit</button>` : ""}
      ${asset.type === "image" ? `<button class="ml-pool-act" data-pool-act="ref" data-id="${esc(asset.id)}" title="Use as generation reference">${svgIc("image")} Ref</button>` : ""}
      <button class="ml-pool-act" data-pool-act="download" data-id="${esc(asset.id)}" title="Download">${svgIc("download")}</button>
      <button class="ml-pool-act is-danger" data-pool-act="remove" data-id="${esc(asset.id)}" title="Remove from Media Pool">${svgIc("close")}</button>
    </div>
  </article>`;
}
async function poolAssetUrl(asset, opts) {
  const url = contentAssetDisplayUrl(asset) || await hydrateContentAssetUrl(asset);
  if (!url && opts.notify) opts.notify("Media Pool", "That media has no preview on this device and no backup to pull from.");
  return url;
}
function renderMediaPool(body, cfg, opts, root) {
  const scope = captureMediaScope();
  const esc = opts.esc || ((s) => String(s));
  const assets = loadContentAssets();
  const recycled = loadRecycledContentAssets();
  mlPoolCount = assets.length;
  body.innerHTML = `
    ${poolPendingStrip(esc)}
    ${assets.length
      ? `<div class="ml-pool-grid">${assets.map((a) => poolTileHtml(a, esc)).join("")}</div>`
      : `<div class="ml-empty" data-ml-dropzone="edit" data-ml-dropzone-label="Drop to add media">${svgIc("image")}<b>Media Pool is empty</b><i>Generate in Create — finished renders land here automatically and stay for ${30} days. Publish, edit, or reuse them any time.</i></div>`}
    ${poolRecycleBinHtml(recycled, esc)}`;
  const openPoolAssetForEdit = async (asset) => {
    const url = await poolAssetUrl(asset, opts); if (!mediaScopeCurrent(scope)) return;
    if (!url) return;
    session.edit = { url, type: asset.type, id: asset.id };
    session.tab = "edit";
    session.editMode = asset.type === "video" ? "video" : "photo";
    if (asset.type !== "video") {
      resetEdit();
      editState.loadedUrl = null;
    }
    renderMediaStudio(root, opts);
  };
  body.querySelectorAll("[data-pool-media]").forEach((tile) => {
    const open = () => {
      const asset = loadContentAssets().find((item) => item.id === tile.dataset.poolMedia);
      if (asset) openPoolAssetForEdit(asset);
    };
    tile.onclick = open;
    tile.onkeydown = (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        open();
      }
    };
  });
  body.querySelectorAll("[data-pool-act]").forEach((btn) => btn.onclick = async () => {
    const asset = loadContentAssets().find((item) => item.id === btn.dataset.id);
    if (!asset) return;
    const act = btn.dataset.poolAct;
    if (act === "publish") {
      try {
        workspaceStorageSetItem(CONTENT_HUB_OPEN_TAB_KEY, "publish");
        workspaceStorageSetItem(CONTENT_HUB_OPEN_ASSET_KEY, asset.id);
      } catch {}
      opts.openWorkspace?.("content");
      return;
    }
    if (act === "download") {
      const url = await poolAssetUrl(asset, opts); if (!mediaScopeCurrent(scope)) return;
      if (url) downloadAsset({ ...asset, url });
      return;
    }
    if (act === "edit") {
      await openPoolAssetForEdit(asset);
      return;
    }
    if (act === "ref") {
      const url = await poolAssetUrl(asset, opts); if (!mediaScopeCurrent(scope)) return;
      if (!url) return;
      genState.ref = url;
      session.tab = "generate";
      renderMediaStudio(root, opts);
      return;
    }
    if (act === "remove") {
      recycleContentAssets(asset);
      if (opts.notify) opts.notify("Media Pool", "removed the media from Media Pool.");
      renderMediaPool(body, cfg, opts, root);
    }
  });
  body.querySelectorAll("[data-pool-trash-act]").forEach((btn) => btn.onclick = () => {
    const id = btn.dataset.id;
    const act = btn.dataset.poolTrashAct;
    if (act === "restore") {
      const restored = restoreRecycledContentAssets(id);
      if (opts.notify) opts.notify("Media Pool", restored.length ? "restored the media to Media Pool." : "that media already expired.");
      renderMediaPool(body, cfg, opts, root);
      return;
    }
    if (act === "purge") {
      purgeRecycledContentAssets(id);
      if (opts.notify) opts.notify("Media Pool", "deleted the recycled media.");
      renderMediaPool(body, cfg, opts, root);
    }
  });
  /* pull trimmed previews back from the sync backend and patch tiles in place */
  (async () => {
    for (const asset of assets.filter((a) => !contentAssetDisplayUrl(a) && a.syncedId)) {
      const url = await hydrateContentAssetUrl(asset); if (!mediaScopeCurrent(scope)) return;
      const slot = body.querySelector(`[data-pool-media="${CSS.escape(asset.id)}"]`);
      if (!mediaScopeCurrent(scope) || !url || !slot || !slot.isConnected) continue;
      slot.innerHTML = asset.type === "video"
        ? `<video src="${esc(url)}" muted playsinline preload="metadata"></video>`
        : `<img src="${esc(url)}" alt="${esc(asset.title)}" loading="lazy"/>`;
    }
  })();
  /* keep the pending strip honest while renders finish in the background */
  if (pendingJobs.length) {
    setTimeout(() => {
      if (session.tab === "library" && body.isConnected) renderMediaPool(body, cfg, opts, root);
    }, 5000);
  }
}

/* ---- Edit (real client-side canvas editor) ---- */
let editState = { ...freshEditState(), loadedUrl: null };
let mlComposition = freshComposition();
let mlLayerEffects = { base: editState };
let mlEditResizeHandler = null;
let mlEditKeyHandler = null;
let mlBokehPicking = false;
let mlShowTutorial = false;
let mlEditLoadError = null;
let mlEditHistory = [];
let mlEditFuture = [];
let mlPaintMode = "select";
let mlPaintColor = "#6649f7";
let mlAssetCache = { tenant: "", loading: false, loaded: false, assets: [], error: "" };
let mlAssetPicker = { search: "", source: "all" };
let mlLayerClipboard = [];
let mlSnapGuides = [];

function cloneEditState(source = editState) {
  return cloneImageEditState(source);
}

function layerEffectsSnapshot() {
  return Object.fromEntries(Object.entries(mlLayerEffects || {}).map(([id, state]) => [id, cloneImageEditState(state, { includeMask: false })]));
}

function fullEditorSnapshot() {
  return {
    edit: cloneEditState(),
    composition: compositionSnapshot(mlComposition),
    layerEffects: layerEffectsSnapshot(),
  };
}

function rememberEdit() {
  pushEditorSnapshot(mlEditHistory, fullEditorSnapshot(), 30);
  mlEditFuture = [];
}

function restoreEdit(next) {
  if (next?.composition) {
    const loadedUrl = editState.loadedUrl;
    editState = cloneImageEditState(next.edit || {}, { includeMask: true });
    editState.loadedUrl = loadedUrl;
    mlComposition = restoreComposition(mlComposition, next.composition);
    mlLayerEffects = Object.fromEntries(Object.entries(next.layerEffects || { base: editState }).map(([id, state]) => [id, cloneImageEditState(state)]));
    mlLayerEffects.base = editState;
    return;
  }
  const loadedUrl = editState.loadedUrl;
  editState = cloneImageEditState(next);
  editState.loadedUrl = loadedUrl;
  mlLayerEffects.base = editState;
}
function editorPaintState() {
  editState.paint ||= { strokes: [], size: 26, opacity: 84 };
  if (!Array.isArray(editState.paint.strokes)) editState.paint.strokes = [];
  return editState.paint;
}
function canvasEditPoint(event, canvas) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width))),
    y: Math.max(0, Math.min(1, (event.clientY - rect.top) / Math.max(1, rect.height))),
  };
}
function drawPaintStrokes(canvas, state = editState) {
  const paint = state.paint;
  if (!paint?.strokes?.length) return;
  const ctx = canvas.getContext("2d");
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  paint.strokes.forEach((stroke) => {
    const points = stroke.points || [];
    if (!points.length) return;
    ctx.save();
    const erase = stroke.mode === "erase";
    const width = Math.max(2, Number(stroke.size || paint.size || 26));
    ctx.globalAlpha = erase ? 1 : Math.max(0.05, Math.min(1, (stroke.opacity ?? 84) / 100));
    ctx.globalCompositeOperation = erase ? "destination-out" : "source-over";
    ctx.strokeStyle = erase ? "rgba(0,0,0,1)" : (stroke.color || mlPaintColor);
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = width;
    ctx.beginPath();
    if (points.length === 1) {
      const p = points[0];
      ctx.arc(p.x * canvas.width, p.y * canvas.height, width / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }
    points.forEach((point, index) => {
      const x = point.x * canvas.width;
      const y = point.y * canvas.height;
      if (index) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    ctx.stroke();
    ctx.restore();
  });
  ctx.restore();
}
function fitEditorCanvas(canvas) {
  const wrap = canvas?.closest?.(".ml-canvas-wrap");
  if (!wrap || !canvas.width || !canvas.height) return;
  const cs = getComputedStyle(wrap);
  const padX = parseFloat(cs.paddingLeft || "0") + parseFloat(cs.paddingRight || "0");
  const padY = parseFloat(cs.paddingTop || "0") + parseFloat(cs.paddingBottom || "0");
  const availableW = Math.max(1, wrap.clientWidth - padX);
  const availableH = Math.max(1, wrap.clientHeight - padY);
  const scale = Math.min(availableW / canvas.width, availableH / canvas.height, 1.5);
  canvas.style.width = `${Math.max(1, Math.floor(canvas.width * scale))}px`;
  canvas.style.height = `${Math.max(1, Math.floor(canvas.height * scale))}px`;
  const overlay = wrap.querySelector("[data-ml-layer-overlay]");
  if (overlay) {
    overlay.width = canvas.width;
    overlay.height = canvas.height;
    overlay.style.width = canvas.style.width;
    overlay.style.height = canvas.style.height;
  }
}
function paintActiveCanvas(canvas, img, state = editState) {
  paintEdit(canvas, img, state);
  drawPaintStrokes(canvas, state);
  fitEditorCanvas(canvas);
}
function updateEditHistoryControls(body) {
  if (!body?.querySelector) return;
  const paint = editorPaintState();
  const strokes = paint.strokes.length;
  const undo = body.querySelector("[data-ml-undo]");
  const redo = body.querySelector("[data-ml-redo]");
  const paintSummary = body.querySelector("[data-ml-paint-summary]");
  const clearPaint = body.querySelector("[data-ml-clear-paint]");
  const flip = body.querySelector("[data-ml-flip]");
  if (undo) undo.disabled = !mlEditHistory.length;
  if (redo) redo.disabled = !mlEditFuture.length;
  if (paintSummary) paintSummary.textContent = strokes ? `${strokes} stroke${strokes === 1 ? "" : "s"}` : "Paint";
  if (clearPaint) clearPaint.disabled = !strokes;
  if (flip) flip.classList.toggle("is-on", !!editState.flip);
  const crop = { aspect: "original", x: 0.5, y: 0.5, zoom: 1, ...(editState.crop || {}) };
  const cropValues = {
    zoom: Math.round(crop.zoom * 100),
    x: Math.round(crop.x * 100),
    y: Math.round(crop.y * 100),
  };
  Object.entries(cropValues).forEach(([key, value]) => {
    const slider = body.querySelector(`[data-ml-crop-slider="${key}"]`);
    const out = body.querySelector(`[data-crop-out="${key}"]`);
    if (slider) slider.value = String(value);
    if (out) out.textContent = key === "zoom" ? `${value}%` : String(value);
  });
  const paintSize = body.querySelector("[data-ml-paint-size]");
  const paintOpacity = body.querySelector("[data-ml-paint-opacity]");
  const sizeOut = body.querySelector('[data-paint-out="size"]');
  const opacityOut = body.querySelector('[data-paint-out="opacity"]');
  if (paintSize) paintSize.value = String(paint.size);
  if (paintOpacity) paintOpacity.value = String(paint.opacity);
  if (sizeOut) sizeOut.textContent = String(paint.size);
  if (opacityOut) opacityOut.textContent = String(paint.opacity);
}
function editPromptLanguage(id = editState.promptLanguage || "camera-raw") {
  return EDIT_PROMPT_LANGUAGES.find((row) => row.id === id) || EDIT_PROMPT_LANGUAGES[0];
}
function buildEditPrompt(query = "") {
  const language = editPromptLanguage();
  const parts = [
    language.prompt,
    "Keep the original person/product identity and do not add fake logos, fake client proof, or unreadable text.",
    query.trim(),
  ].filter(Boolean);
  return parts.join("\n\n");
}
function resetCompositionForCurrentEdit() {
  mlComposition = freshComposition();
  mlLayerEffects = { base: editState };
}
function ensureEditorComposition() {
  if (!mlComposition || !Array.isArray(mlComposition.layers)) mlComposition = freshComposition();
  if (!mlComposition.layers.some((layer) => layer.id === "base")) mlComposition.layers.unshift(freshComposition().layers[0]);
  mlLayerEffects ||= {};
  mlLayerEffects.base = editState;
  mlComposition.selectedIds = Array.isArray(mlComposition.selectedIds) && mlComposition.selectedIds.length ? mlComposition.selectedIds : ["base"];
  return mlComposition;
}
function selectedEditLayer() {
  ensureEditorComposition();
  return selectedLayers(mlComposition)[0] || mlComposition.layers.find((layer) => layer.id === "base");
}
function layerKindLabel(layer) {
  if (!layer) return "Layer";
  if (layer.type === "base") return "Main image";
  if (layer.type === "image") return "Image";
  if (layer.type === "text") return "Text";
  return layer.type || "Layer";
}
function selectedLayerPanelHtml(esc) {
  ensureEditorComposition();
  const active = selectedEditLayer();
  const editableSelection = selectedLayers(mlComposition).filter((layer) => layer.id !== "base" && !layer.locked);
  const canDelete = active && active.id !== "base" && !active.locked;
  const canCopy = selectedLayers(mlComposition).some((layer) => layer.id !== "base");
  const canAlign = editableSelection.length > 0;
  const canDistribute = editableSelection.length >= 3;
  const canSelectAll = mlComposition.layers.some((layer) => layer.id !== "base" && !layer.locked && layer.visible !== false);
  const activeLocked = !!active?.locked;
  return `
    <details class="ml-edit-section" open>
      <summary><span>Layers</span><b>${mlComposition.layers.length}</b></summary>
      <div class="ml-edit-section-body">
        <div class="ml-layer-actions">
          <button type="button" data-ml-layer-add-text>${svgIc("edit")} Text</button>
          <button type="button" data-ml-layer-select-all ${canSelectAll ? "" : "disabled"}>Select all</button>
          <button type="button" data-ml-layer-copy ${canCopy ? "" : "disabled"}>${svgIc("copy")} Copy</button>
          <button type="button" data-ml-layer-paste ${mlLayerClipboard.length ? "" : "disabled"}>Paste</button>
          <button type="button" data-ml-layer-duplicate ${canDelete ? "" : "disabled"}>${svgIc("copy")} Duplicate</button>
          <button type="button" data-ml-layer-delete ${canDelete ? "" : "disabled"}>${svgIc("close")} Delete</button>
        </div>
        <div class="ml-layer-list">
          ${[...mlComposition.layers].reverse().map((layer) => {
            const realIndex = mlComposition.layers.findIndex((item) => item.id === layer.id);
            const selected = mlComposition.selectedIds.includes(layer.id);
            return `<div class="ml-layer-row ${selected ? "is-selected" : ""} ${layer.visible === false ? "is-off" : ""} ${layer.locked ? "is-locked" : ""}" data-ml-layer-row="${esc(layer.id)}" data-ml-layer-index="${realIndex}" draggable="${layer.locked ? "false" : "true"}">
              <button type="button" data-ml-layer-visible="${esc(layer.id)}" title="${layer.visible === false ? "Show layer" : "Hide layer"}">${layer.visible === false ? "○" : "●"}</button>
              <button type="button" class="ml-layer-name" data-ml-layer-select="${esc(layer.id)}"><b>${esc(layer.name || layerKindLabel(layer))}</b><i>${esc(layerKindLabel(layer))}</i></button>
              <span class="ml-layer-row-actions">
                <button type="button" data-ml-layer-lock="${esc(layer.id)}" title="${layer.locked ? "Unlock layer" : "Lock layer"}">${layer.locked ? "🔒" : "🔓"}</button>
                <button type="button" data-ml-layer-order="-1" data-layer-id="${esc(layer.id)}" ${layer.locked || realIndex <= 0 ? "disabled" : ""} title="Move down">↓</button>
                <button type="button" data-ml-layer-order="1" data-layer-id="${esc(layer.id)}" ${layer.locked || realIndex >= mlComposition.layers.length - 1 ? "disabled" : ""} title="Move up">↑</button>
              </span>
            </div>`;
          }).join("")}
        </div>
        ${active ? `<div class="ml-layer-inspector">
          <div class="ml-layer-inspector-head"><b>${esc(active.name || layerKindLabel(active))}</b><span>${activeLocked ? "Locked" : esc(layerKindLabel(active))}</span></div>
          <div class="ml-layer-transform-actions">
            <button type="button" data-ml-layer-center ${activeLocked ? "disabled" : ""}>Center</button>
            <button type="button" data-ml-layer-fit-canvas ${activeLocked ? "disabled" : ""}>Fill canvas</button>
            <button type="button" data-ml-layer-reset-transform ${activeLocked ? "disabled" : ""}>Reset</button>
          </div>
          <div class="ml-layer-align-actions" role="group" aria-label="Align selected layers">
            ${[
              ["left", "Left"],
              ["hcenter", "Center"],
              ["right", "Right"],
              ["top", "Top"],
              ["vcenter", "Middle"],
              ["bottom", "Bottom"],
            ].map(([mode, label]) => `<button type="button" data-ml-layer-align="${esc(mode)}" ${canAlign ? "" : "disabled"}>${esc(label)}</button>`).join("")}
            <button type="button" data-ml-layer-distribute="x" ${canDistribute ? "" : "disabled"}>Distribute X</button>
            <button type="button" data-ml-layer-distribute="y" ${canDistribute ? "" : "disabled"}>Distribute Y</button>
          </div>
          <label class="ml-layer-field"><span>Name</span><input data-ml-layer-field="name" value="${esc(active.name || "")}" ${activeLocked ? "disabled" : ""}/></label>
          <label class="ml-slider"><span>X <b data-layer-out="x">${Math.round(active.x * 100)}</b></span><input type="range" min="0" max="100" value="${Math.round(active.x * 100)}" data-ml-layer-prop="x" ${activeLocked ? "disabled" : ""}/></label>
          <label class="ml-slider"><span>Y <b data-layer-out="y">${Math.round(active.y * 100)}</b></span><input type="range" min="0" max="100" value="${Math.round(active.y * 100)}" data-ml-layer-prop="y" ${activeLocked ? "disabled" : ""}/></label>
          <label class="ml-slider"><span>Width <b data-layer-out="w">${Math.round(active.w * 100)}</b></span><input type="range" min="5" max="200" value="${Math.round(active.w * 100)}" data-ml-layer-prop="w" ${activeLocked ? "disabled" : ""}/></label>
          <label class="ml-slider"><span>Height <b data-layer-out="h">${Math.round(active.h * 100)}</b></span><input type="range" min="5" max="200" value="${Math.round(active.h * 100)}" data-ml-layer-prop="h" ${activeLocked ? "disabled" : ""}/></label>
          <label class="ml-slider"><span>Opacity <b data-layer-out="opacity">${Math.round((active.opacity ?? 1) * 100)}</b></span><input type="range" min="0" max="100" value="${Math.round((active.opacity ?? 1) * 100)}" data-ml-layer-prop="opacity" ${activeLocked ? "disabled" : ""}/></label>
          <label class="ml-layer-field"><span>Blend</span><select data-ml-layer-field="blend" ${activeLocked ? "disabled" : ""}>
            ${[
              ["source-over", "Normal"],
              ["multiply", "Multiply"],
              ["screen", "Screen"],
              ["overlay", "Overlay"],
              ["soft-light", "Soft light"],
              ["hard-light", "Hard light"],
              ["color-dodge", "Color dodge"],
              ["color-burn", "Color burn"],
              ["luminosity", "Luminosity"],
            ].map(([value, label]) => `<option value="${esc(value)}" ${(active.blend || "source-over") === value ? "selected" : ""}>${esc(label)}</option>`).join("")}
          </select></label>
          <label class="ml-slider"><span>Rotate <b data-layer-out="rotation">${Math.round(active.rotation || 0)}</b></span><input type="range" min="-180" max="180" value="${Math.round(active.rotation || 0)}" data-ml-layer-prop="rotation" ${activeLocked ? "disabled" : ""}/></label>
          ${active.type === "image" || active.type === "base" ? `<label class="ml-layer-field"><span>Fit</span><select data-ml-layer-field="fit" ${activeLocked ? "disabled" : ""}>
            <option value="cover" ${active.fit === "cover" ? "selected" : ""}>Cover frame</option>
            <option value="contain" ${active.fit === "contain" ? "selected" : ""}>Contain full image</option>
          </select></label>` : ""}
          ${active.type === "text" ? `<label class="ml-layer-field"><span>Text</span><textarea rows="3" data-ml-layer-field="text" ${activeLocked ? "disabled" : ""}>${esc(active.text || "")}</textarea></label>
            <label class="ml-slider"><span>Type size <b data-layer-out="fontSize">${Math.round(active.fontSize || 8)}</b></span><input type="range" min="3" max="18" value="${Math.round(active.fontSize || 8)}" data-ml-layer-prop="fontSize" ${activeLocked ? "disabled" : ""}/></label>
            <div class="ml-layer-text-grid">
              <label class="ml-layer-field"><span>Font</span><select data-ml-layer-field="font" ${activeLocked ? "disabled" : ""}>
                ${["Instrument Sans", "DM Sans", "Inter", "Georgia", "Arial Black"].map((font) => `<option value="${esc(font)}" ${(active.font || "Instrument Sans") === font ? "selected" : ""}>${esc(font)}</option>`).join("")}
              </select></label>
              <label class="ml-layer-field"><span>Align</span><select data-ml-layer-field="align" ${activeLocked ? "disabled" : ""}>
                ${["left", "center", "right"].map((align) => `<option value="${esc(align)}" ${(active.align || "center") === align ? "selected" : ""}>${esc(align)}</option>`).join("")}
              </select></label>
              <label class="ml-layer-field"><span>Text color</span><input type="color" data-ml-layer-field="color" value="${esc(active.color || "#ffffff")}" ${activeLocked ? "disabled" : ""}/></label>
              <label class="ml-layer-field"><span>Box color</span><input type="color" data-ml-layer-field="background" value="${esc(active.background || "#000000")}" ${activeLocked ? "disabled" : ""}/></label>
            </div>
            <label class="ml-slider"><span>Box opacity <b data-layer-out="backgroundOpacity">${Math.round((active.backgroundOpacity || 0) * 100)}</b></span><input type="range" min="0" max="100" value="${Math.round((active.backgroundOpacity || 0) * 100)}" data-ml-layer-prop="backgroundOpacity" ${activeLocked ? "disabled" : ""}/></label>
            <div class="ml-layer-toggle-row">
              <button type="button" class="${active.bold ? "is-on" : ""}" data-ml-layer-toggle="bold" ${activeLocked ? "disabled" : ""}>Bold</button>
              <button type="button" class="${active.shadow ? "is-on" : ""}" data-ml-layer-toggle="shadow" ${activeLocked ? "disabled" : ""}>Shadow</button>
            </div>` : ""}
        </div>` : ""}
      </div>
    </details>`;
}
function rowMatchesAssetSearch(row) {
  const query = String(mlAssetPicker.search || "").trim().toLowerCase();
  if (!query) return true;
  return `${row.title || ""} ${row.source || ""} ${row.prompt || ""}`.toLowerCase().includes(query);
}
function editorAssetRows() {
  const sessionRows = session.assets
    .filter((asset) => asset.type === "image" && asset.url)
    .map((asset) => ({
      id: asset.id,
      title: asset.meta?.title || asset.meta?.prompt || "Media Lab image",
      url: asset.url,
      source: "Media Pool",
      sourceType: "local",
      prompt: asset.meta?.prompt || "",
    }));
  /* the persistent pool, not just this session's renders */
  const poolRows = loadContentAssets()
    .filter((asset) => asset.type === "image" && contentAssetDisplayUrl(asset))
    .map((asset) => ({
      id: asset.id,
      title: asset.title || "Media Pool image",
      url: contentAssetDisplayUrl(asset),
      source: "Media Pool",
      sourceType: "local",
      prompt: asset.prompt || "",
    }));
  const local = [...sessionRows, ...poolRows];
  const cloud = (mlAssetCache.assets || [])
    .filter((asset) => asset.kind === "image" && asset.previewUrl)
    .map((asset) => ({
      id: `cloud:${asset.id}`,
      assetId: asset.id,
      title: asset.title || "Asset Cloud image",
      url: asset.previewUrl,
      source: asset.brand ? "Brand asset" : "Asset Cloud",
      sourceType: "cloud",
      prompt: (asset.tags || []).join(", "),
    }));
  const source = mlAssetPicker.source || "all";
  const seen = new Set();
  return [...local, ...cloud].filter((row) => {
    if (source !== "all" && row.sourceType !== source) return false;
    if (!rowMatchesAssetSearch(row)) return false;
    const key = row.url || row.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 60);
}
function assetCachePanelHtml(esc) {
  const rows = editorAssetRows();
  const cloudCount = (mlAssetCache.assets || []).length;
  const localCount = session.assets.filter((asset) => asset.type === "image" && asset.url).length;
  const cloudState = !assetsAvailable()
    ? "Sign in to a business workspace for Asset Cloud."
    : mlAssetCache.loading
      ? "Loading Asset Cloud..."
      : mlAssetCache.error
        ? mlAssetCache.error
        : `${cloudCount} cloud image${cloudCount === 1 ? "" : "s"} ready`;
  return `
    <details class="ml-edit-section" open>
      <summary><span>Asset Cloud</span><b>${rows.length || "Manager"}</b></summary>
      <div class="ml-edit-section-body">
        <div class="ml-asset-manager-tools">
          <input data-ml-asset-search type="search" placeholder="Search assets..." value="${esc(mlAssetPicker.search || "")}" />
          <select data-ml-asset-source aria-label="Asset source">
            <option value="all" ${mlAssetPicker.source === "all" ? "selected" : ""}>All</option>
            <option value="cloud" ${mlAssetPicker.source === "cloud" ? "selected" : ""}>Cloud</option>
            <option value="local" ${mlAssetPicker.source === "local" ? "selected" : ""}>Media Pool</option>
          </select>
          <button type="button" data-ml-asset-refresh title="Refresh Asset Cloud">${svgIc("refresh")}</button>
        </div>
        <p class="ml-hint">${esc(cloudState)}${localCount ? ` · ${localCount} Media Pool image${localCount === 1 ? "" : "s"}` : ""}</p>
        ${rows.length ? `<div class="ml-asset-cache-grid">
          ${rows.map((row) => `<button type="button" class="ml-asset-cache-card" data-ml-use-asset="${esc(row.id)}" title="Open ${esc(row.title)} as the main image. Hold Shift/Ctrl to add it as a layer.">
            <img src="${esc(row.url)}" alt="${esc(row.title)}"/>
            <span><b>${esc(row.title)}</b><i>${esc(row.source)}</i></span>
          </button>`).join("")}
        </div>` : `<div class="ml-hint">Upload assets to Asset Cloud, generate media, or save edits and they will appear here.</div>`}
      </div>
    </details>`;
}
async function loadEditorAssetCache(root, opts, force = false) {
  const scope = captureMediaScope();
  const tenant = currentTenantId();
  if (!assetsAvailable()) {
    mlAssetCache = { tenant, loading: false, loaded: true, assets: [], error: "" };
    return;
  }
  if (!force && mlAssetCache.tenant === tenant && (mlAssetCache.loaded || mlAssetCache.loading)) return;
  mlAssetCache = { tenant, loading: true, loaded: false, assets: [], error: "" };
  let result;
  try {
    result = await mediaAssetRequest(`/orgs/${encodeURIComponent(ctx.session.orgId)}/assets?${new URLSearchParams({
      kind: "image",
      view: "library",
      sort: "newest",
      search: mlAssetPicker.search || "",
      limit: "48",
    })}`, {}, scope);
    if (!mediaScopeCurrent(scope)) return;
    const assets = await Promise.all((result.assets || []).slice(0, 48).map(async (asset) => ({
      ...asset,
      previewUrl: await assetBlobUrl(asset.id, "thumbnail") || await assetBlobUrl(asset.id, "file"),
    })));
    if (!mediaScopeCurrent(scope)) return; mlAssetCache = { tenant, loading: false, loaded: true, assets: assets.filter((asset) => !!asset.previewUrl), error: "" };
  } catch (error) {
    if (!mediaScopeCurrent(scope)) return;
    mlAssetCache = { tenant, loading: false, loaded: true, assets: [], error: error?.message || "Asset Cloud could not load." };
  }
  if (root?.isConnected) renderMediaStudio(root, opts);
}
/* ---- PhantomCut mount: one persistent host so the project (clips, music,
   settings) survives tab and workspace switches within the session ---- */
let vcHost = null;
let vcMounted = null;
function poolMediaRows(kind) {
  const sess = session.assets
    .filter((a) => a.type === kind && a.url)
    .map((a) => ({ id: a.id, title: a.meta?.title || a.meta?.prompt || "Session render", url: a.url }));
  const pool = loadContentAssets()
    .filter((a) => a.type === kind)
    .map((a) => ({ id: a.id, title: a.title, url: contentAssetDisplayUrl(a) }))
    .filter((row) => row.url);
  const seen = new Set();
  return [...sess, ...pool].filter((row) => !seen.has(row.url) && seen.add(row.url));
}
function handleVideoExport(result, opts) {
  const title = result.title || "PhantomCut edit";
  if (result.dataUrl) {
    const registered = registerContentAsset({
      id: `cut-${Date.now()}`,
      type: "video",
      title,
      prompt: "Edited in PhantomCut.",
      source: "Media Pool",
      url: result.dataUrl,
      duration: result.duration,
      saved: true,
      createdAt: Date.now(),
    });
    if (registered?.stats) mlPoolCount = registered.stats.count;
    opts.notify?.("PhantomCut", `exported "${title}" and saved it to Media Pool.`);
  } else {
    opts.notify?.("PhantomCut", `exported "${title}" — too large to keep in Media Pool, so it downloaded to your device instead.`);
  }
}
/* PhantomCut's own "Generate with AI" entry point — the same pipeline Create
   uses (approval gate, live-vs-preview honesty, Media Pool save), scoped to
   one clip so it can hand straight back to the timeline instead of routing
   the admin out to the Create tab. Returns {url,type,title} or null. */
async function generateInlineClip(cfg, opts, prompt, modality) {
  const scope = captureMediaScope();
  const trimmed = String(prompt || "").trim();
  if (!trimmed) return null;
  const laneId = normalizeLaneId(PRIMARY_MEDIA_LANE);
  const health = await checkEngineHealth(cfg).catch(() => engineHealth); if (!mediaScopeCurrent(scope)) return;
  const spendLane = !!(health.media?.[laneId] || health.engine?.cliFallbackEnabled);
  let approved = true;
  if (spendLane && cfg.requireApproval) {
    approved = window.confirm("This will use Media Lab credits. Approve render?");
    if (!approved) {
      opts.notify?.("PhantomCut", "Generation cancelled — nothing was charged.");
      return null;
    }
  }
  const duration = 6;
  const req = {
    modality, provider: laneId, model: "",
    prompt: trimmed, negative: "", style: "Cinematic", preset: "Custom",
    approved, creditWarningShown: spendLane,
    ref: null, params: { aspect: "16:9", count: 1, quality: "standard", duration },
  };
  try {
    const out = await generate(cfg, req); if (!mediaScopeCurrent(scope)) return null;
    if (out.approvalRequired) {
      opts.notify?.("PhantomCut", out.message || "This render needs your approval before it can use credits.");
      return null;
    }
    if (!out.assets?.length) {
      opts.notify?.("PhantomCut", "Generation didn't return any media — try a different prompt.");
      return null;
    }
    const stamp = Date.now();
    const title = `${modality === "video" ? "Generated video" : "Generated image"} for PhantomCut`;
    const asset = {
      id: `gen-${stamp}-0`,
      ...out.assets[0],
      fromGen: true,
      at: stamp,
      meta: { ...(out.assets[0].meta || {}), title, prompt: out.spec?.original_prompt || trimmed, provider: laneId, model: out.spec?.model, style: "Cinematic", live: out.live },
    };
    session.assets.unshift(asset);
    session.assets = session.assets.slice(0, 60);
    if (out.live) {
      asset.saved = true;
      saveMediaPoolSource(asset);
      cfg.credits = Math.max(0, cfg.credits - (modality === "video" ? duration * 4 : 3));
      saveCfg(cfg);
    }
    logJob(out.live ? "ok" : "warn", out.live ? `PhantomCut generated a ${modality}` : "PhantomCut render didn't complete — sketched locally");
    opts.notify?.("PhantomCut", out.live
      ? `Generated and added to your timeline: "${trimmed.slice(0, 40)}".`
      : `Render didn't finish live — added a local preview for "${trimmed.slice(0, 40)}".`);
    return { url: asset.url, type: asset.type, title };
  } catch {
    opts.notify?.("PhantomCut", "Generation failed — try again in a moment.");
    return null;
  }
}
/* Local-disk assets, ready for PhantomCut's own picker — same registry the
   Edit tab's inline library uses, so the editor never needs a separate tab
   to reach what's already on this PC. */
async function localItemsForVideoEditor(kind) {
  try {
    const result = await listLocalAssets({ kind: kind === "all" ? "all" : kind, limit: 40 });
    if (result?.ok === false) return [];
    return (result.assets || [])
      .filter((asset) => asset.kind === "image" || asset.kind === "video")
      .filter((asset) => !!asset.has_preview || !!asset.previewable)
      .map((asset) => ({ id: asset.id, kind: asset.kind, title: asset.title || asset.name || "Local file" }));
  } catch {
    return [];
  }
}
function ensureVideoEditor(opts) {
  const capsuleKey = mediaActiveScope;
  if (!vcHost) {
    vcHost = document.createElement("div");
    vcHost.className = "ml-videocut-host";
  }
  if (!vcMounted) {
    vcMounted = mountVideoEditor(vcHost, {
      esc: opts.esc || ((s) => String(s)),
      notify: opts.notify,
      aspect: "16:9",
      tenantId: currentTenantId() + ':' + hashStr(String(ctx.session?.userId || ctx.session?.sessionId || accessSession.get?.()?.sessionId || 'local')),
      sources: {
        poolImages: () => poolMediaRows("image"),
        poolVideos: () => poolMediaRows("video"),
        listLocal: (kind) => localItemsForVideoEditor(kind),
        localBlobUrl: (id) => localAssetBlobUrl(id),
        generateClip: (prompt, modality) => generateInlineClip(loadCfg(), opts, prompt, modality),
      },
      onExported: (result) => { if (capsuleKey === nativeMediaScope() && capsuleKey === mediaActiveScope) handleVideoExport(result, opts); },
    });
  }
  return vcHost;
}

function editModeBar(active, esc) {
  return `<div class="ml-edit-mode-bar">
    <button type="button" data-ml-edit-back title="Back to editor choice">⟵ Editors</button>
    <span>${active === "video" ? "PhantomCut · video editor" : "Photo editor"}</span>
  </div>`;
}
function renderEdit(body, cfg, opts, root) {
  const scope = captureMediaScope();
  const esc = opts.esc || ((s) => String(s));
  /* external entry points (drag & drop, Media Pool "Edit", Content Hub, local
     asset picks) set session.edit — decypher photo vs. video from what was
     actually picked instead of always assuming photo, and only re-sync once
     per new asset so re-renders don't fight a mode the admin already changed */
  const isNewEdit = !!session.edit && session.edit.id !== mlLastEditId;
  if (isNewEdit) {
    mlLastEditId = session.edit.id;
    session.editMode = session.edit.type === "video" ? "video" : "photo";
  }
  if (!session.editMode) {
    ensureInlineAssetsSynced(root, opts, "all");
    body.innerHTML = `<div class="ml-edit-choose" role="group" aria-label="Choose an editor">
      <button type="button" class="ml-choose-card" data-ml-choose="photo">
        ${svgIc("image")}
        <b>Photo</b>
        <i>Retouch, filters, layers, background removal, and AI cleanup. Start from Media Pool, a new render, or a file.</i>
      </button>
      <button type="button" class="ml-choose-card" data-ml-choose="video">
        ${svgIc("film")}
        <b>Video</b>
        <i>PhantomCut: build a cut from photos, clips, or both — Ken Burns, crossfades, titles, music, and a real export.</i>
      </button>
    </div>
    <p class="ml-inline-local-hint">Or jump straight in — pick anything below and Phantom opens the right editor for it.</p>
    ${editInlineAssetsHtml(esc, "all")}`;
    body.querySelectorAll("[data-ml-choose]").forEach((btn) => btn.onclick = () => {
      session.editMode = btn.dataset.mlChoose;
      renderMediaStudio(root, opts);
    });
    wireInlineLocalAssets(body, root, opts);
    return;
  }
  if (session.editMode === "video") {
    body.innerHTML = editModeBar("video", esc);
    const host = ensureVideoEditor(opts);
    if (isNewEdit && session.edit?.type === "video" && session.edit.url) {
      vcMounted?.addClip?.("video", session.edit.url, session.edit.id || "Local video");
    }
    body.appendChild(host);
    body.querySelector("[data-ml-edit-back]").onclick = () => { session.editMode = null; renderMediaStudio(root, opts); };
    return;
  }
  if (!session.edit) {
    ensureInlineAssetsSynced(root, opts, "image");
    body.innerHTML = `${editModeBar("photo", esc)}<div class="ml-empty" data-ml-dropzone="edit" data-ml-dropzone-label="Drop to open in editor">${svgIc("edit")}<b>Pick something to edit</b><i>Generate an image, choose one from Media Pool, or upload.</i>
      <div class="ml-edit-pick"><button class="ml-generate ml-inline" data-ml-upload>${svgIc("upload")} Upload an image</button>
      ${session.assets[0] ? `<button class="ml-generate ml-inline ml-ghost" data-ml-fromlib>Use latest generation</button>` : ""}</div>
      <input type="file" accept="image/*" data-ml-editfile hidden /></div>
      ${editInlineAssetsHtml(esc, "image")}`;
    body.querySelector("[data-ml-edit-back]").onclick = () => { session.editMode = null; renderMediaStudio(root, opts); };
    const f = body.querySelector("[data-ml-editfile]");
    body.querySelector("[data-ml-upload]").onclick = () => f.click();
    f.onchange = () => readImage(f.files[0], (url) => { session.edit = { url, type: "image", id: `up-${Date.now()}` }; resetEdit(); renderMediaStudio(root, opts); });
    const fl = body.querySelector("[data-ml-fromlib]"); if (fl) fl.onclick = () => { const a = session.assets[0]; session.edit = { url: a.url, type: a.type, id: a.id }; resetEdit(); renderMediaStudio(root, opts); };
    wireInlineLocalAssets(body, root, opts);
    return;
  }
  const bSpots = editState.bokeh?.spots || [];
  const paintState = editorPaintState();
  ensureEditorComposition();
  body.innerHTML = `
    <div class="ml-editor">
      <div class="ml-canvas-wrap" data-ml-dropzone="edit" data-ml-dropzone-label="Drop to open in editor">
        ${mlEditLoadError ? `<div class="ch-lb-load-error"><b>Couldn't load this image</b><span>${esc(mlEditLoadError)}</span></div>` : ""}
        <div class="ml-edit-topbar" aria-label="Edit history and preview">
          <button type="button" data-ml-undo ${mlEditHistory.length ? "" : "disabled"} title="Undo">${svgIc("undo")}</button>
          <button type="button" data-ml-redo ${mlEditFuture.length ? "" : "disabled"} title="Redo">${svgIc("redo")}</button>
          <button type="button" data-ml-before title="Hold to see original">Before</button>
        </div>
        <canvas class="ml-canvas ${mlPaintMode !== "select" ? "is-painting" : ""}" data-ml-canvas></canvas>
        <canvas class="ml-layer-overlay ${mlPaintMode === "select" && !mlBokehPicking ? "is-active" : ""}" data-ml-layer-overlay aria-hidden="true"></canvas>
        <div class="ch-lb-bokeh-markers" data-ml-bokeh-markers></div>
        <div class="ch-lb-pick-hint" data-ml-pick-hint hidden>${svgIc("spark")} Click to add focus, right-click a spot to remove it</div>
      </div>
      <div class="ml-tools">
        <div class="ml-edit-title"><div><span><button type="button" class="ml-edit-back-inline" data-ml-edit-back title="Back to editor choice">⟵</button> Image editor</span><b>Make it ready to use.</b></div><button class="ml-tutorial-btn" type="button" data-ml-tutorial title="Help">?</button></div>
        ${mlShowTutorial ? tutorialMarkup() : ""}
        <div class="ml-quick-fixes">
          <button type="button" data-ml-clean>${svgIc("spark")} Clean up</button>
          <button type="button" data-ml-rembg>Remove background</button>
        </div>
        ${assetCachePanelHtml(esc)}
        ${selectedLayerPanelHtml(esc)}
        <details class="ml-edit-section" open>
          <summary><span>Crop & frame</span><b>${esc(editState.crop?.aspect || "original")}</b></summary>
          <div class="ml-edit-section-body">
            <div class="ml-crop-presets" data-ml-crop-presets>
              <button type="button" data-aspect="original" class="${editState.crop?.aspect === "original" ? "is-on" : ""}"><i class="ml-crop-shape is-original"></i>Original</button>
              <button type="button" data-aspect="1:1" class="${editState.crop?.aspect === "1:1" ? "is-on" : ""}"><i class="ml-crop-shape is-square"></i>Square</button>
              <button type="button" data-aspect="4:5" class="${editState.crop?.aspect === "4:5" ? "is-on" : ""}"><i class="ml-crop-shape is-portrait"></i>Post</button>
              <button type="button" data-aspect="9:16" class="${editState.crop?.aspect === "9:16" ? "is-on" : ""}"><i class="ml-crop-shape is-story"></i>Story</button>
              <button type="button" data-aspect="16:9" class="${editState.crop?.aspect === "16:9" ? "is-on" : ""}"><i class="ml-crop-shape is-wide"></i>Wide</button>
            </div>
            <button class="ml-smart-frame" type="button" data-ml-autoframe>${svgIc("spark")} Center on subject</button>
            ${cropSlider("Zoom", "zoom", 100, 300, Math.round((editState.crop?.zoom || 1) * 100), "%")}
            ${cropSlider("Left / right", "x", 0, 100, Math.round((editState.crop?.x ?? 0.5) * 100), "")}
            ${cropSlider("Up / down", "y", 0, 100, Math.round((editState.crop?.y ?? 0.5) * 100), "")}
          </div>
        </details>
        <details class="ml-edit-section">
          <summary><span>Quick looks</span><b>6</b></summary>
          <div class="ml-edit-section-body"><div class="ml-chips ml-chips-wrap" data-ml-filter>
            <button data-v="none">Clean</button><button data-v="vivid">Pop</button><button data-v="warm">Warm</button>
            <button data-v="cold">Cool</button><button data-v="noir">B&W</button><button data-v="emerald">Neon</button>
          </div></div>
        </details>
        <details class="ml-edit-section">
          <summary><span>Fine tune</span><b>Light + color</b></summary>
          <div class="ml-edit-section-body">
            ${slider("Brightness", "brightness", 0, 200, editState.brightness)}
            ${slider("Contrast", "contrast", 0, 200, editState.contrast)}
            ${slider("Color", "saturate", 0, 250, editState.saturate)}
            ${slider("Hue", "hue", 0, 360, editState.hue)}
            ${slider("Softness", "blur", 0, 12, editState.blur)}
            <div class="ml-chips"><button data-ml-rot="-90">${svgIc("undo")} Rotate</button><button data-ml-rot="90">Rotate ${svgIc("redo")}</button><button data-ml-flip class="${editState.flip ? "is-on" : ""}">Flip</button></div>
          </div>
        </details>
        <details class="ml-edit-section">
          <summary><span>Focus blur</span><b>${bSpots.length ? `${bSpots.length} spots` : "Off"}</b></summary>
          <div class="ml-edit-section-body">
            <p class="ch-lb-bokeh-note">${bSpots.length ? "Add more sharp areas or clear the effect." : "Tap the subject to keep it sharp and soften the background."}</p>
            <label class="ml-slider"><span>Brush size <b data-bout="r">${editState.bokehBrush || 24}</b></span><input type="range" min="8" max="45" value="${editState.bokehBrush || 24}" data-ml-bslider="r"/></label>
            ${bSpots.length ? `<label class="ml-slider"><span>Background blur <b data-bout="strength">${editState.bokeh.strength}</b></span><input type="range" min="4" max="32" value="${editState.bokeh.strength}" data-ml-bslider="strength"/></label>` : ""}
            <div class="ml-chips"><button data-ml-bokeh-auto>${svgIc("spark")} AI detect subject</button><button data-ml-bokeh-pick class="${mlBokehPicking ? "is-on" : ""}">${mlBokehPicking ? "Done" : "Add touch-up"}</button>${bSpots.length ? `<button data-ml-bokeh-off>Clear</button>` : ""}</div>
          </div>
        </details>
        <details class="ml-edit-section" ${mlPaintMode !== "select" ? "open" : ""}>
          <summary><span>Brush & eraser</span><b data-ml-paint-summary>${paintState.strokes.length ? `${paintState.strokes.length} strokes` : "Paint"}</b></summary>
          <div class="ml-edit-section-body">
            <div class="ml-seg ml-seg-sm ml-paint-mode" data-ml-paint-mode>
              <button type="button" class="${mlPaintMode === "select" ? "is-on" : ""}" data-v="select">Select</button>
              <button type="button" class="${mlPaintMode === "paint" ? "is-on" : ""}" data-v="paint">Brush</button>
              <button type="button" class="${mlPaintMode === "erase" ? "is-on" : ""}" data-v="erase">Eraser</button>
            </div>
            <div class="ml-paint-controls">
              <label class="ml-field"><span>Brush color</span><input type="color" data-ml-paint-color value="${esc(mlPaintColor)}"/></label>
              <label class="ml-slider"><span>Brush size <b data-paint-out="size">${paintState.size}</b></span><input type="range" min="4" max="90" value="${paintState.size}" data-ml-paint-size/></label>
              <label class="ml-slider"><span>Opacity <b data-paint-out="opacity">${paintState.opacity}</b></span><input type="range" min="10" max="100" value="${paintState.opacity}" data-ml-paint-opacity/></label>
            </div>
            <div class="ml-chips"><button type="button" data-ml-clear-paint ${paintState.strokes.length ? "" : "disabled"}>Clear strokes</button></div>
          </div>
        </details>
        <details class="ml-edit-section">
          <summary><span>Text</span><b>${editState.text ? "Added" : "Optional"}</b></summary>
          <div class="ml-edit-section-body"><input class="ml-text-in" data-ml-text placeholder="Add a headline…" value="${esc(editState.text)}"/></div>
        </details>
        <details class="ml-edit-section">
          <summary><span>Ask Phantom to edit</span><b>${svgIc("spark")}</b></summary>
          <div class="ml-edit-section-body">
            <p class="ml-hint">Uses the connected edit backend when available; otherwise it applies an honest local preview polish.</p>
            <label class="ml-field"><span>Prompt language</span><select class="ml-select ml-select-pill" data-ml-edit-language>${EDIT_PROMPT_LANGUAGES.map((row) => `<option value="${esc(row.id)}" ${editPromptLanguage().id === row.id ? "selected" : ""}>${esc(row.label)}</option>`).join("")}</select></label>
            <div class="ml-prompt-wrap"><input class="ml-text-in" data-ml-aiedit placeholder="Describe the finished image…"/><button class="ml-enhance" data-ml-runai>Apply</button></div>
          </div>
        </details>
        <div class="ml-editor-actions">
          <button class="ml-generate" data-ml-savedit>${svgIc("check")} Save to Media Pool</button>
          <button class="ml-generate ml-ghost" data-ml-layeredit>Open layer editor</button>
          <button class="ml-generate ml-ghost" data-ml-dledit>${svgIc("upload")} Download</button>
          <button class="ml-link" data-ml-resetedit>Reset</button>
          <button class="ml-link" data-ml-changeedit>Change image</button>
        </div>
      </div>
    </div>`;
  const canvas = body.querySelector("[data-ml-canvas]");
  const overlay = body.querySelector("[data-ml-layer-overlay]");
  const markerLayer = body.querySelector("[data-ml-bokeh-markers]");
  loadEditorAssetCache(root, opts);
  const repaint = () => {
    if (!mediaScopeCurrent(scope) || !body.isConnected || !canvas._img) return;
    ensureEditorComposition();
    loadCompositionImages(mlComposition, loadImageForEditing).finally(() => {
      if (!mediaScopeCurrent(scope) || !canvas.isConnected || !canvas._img) return;
      renderComposition(canvas, canvas._img, editState, mlComposition, mlLayerEffects);
      fitEditorCanvas(canvas);
      if (overlay) drawCompositionOverlay(overlay, canvas, mlComposition, mlSnapGuides);
      positionMarkers();
    });
  };
  const refreshEditor = () => { syncSliders(body); repaint(); updateEditHistoryControls(body); };
  const isEditorTypingTarget = (target) => !!(target && target.closest && target.closest("input, textarea, select, button, [contenteditable]"));
  const undoPhotoEdit = () => {
    if (!mlEditHistory.length) return false;
    mlEditFuture.push(fullEditorSnapshot());
    restoreEdit(mlEditHistory.pop());
    refreshEditor();
    return true;
  };
  const redoPhotoEdit = () => {
    if (!mlEditFuture.length) return false;
    mlEditHistory.push(fullEditorSnapshot());
    restoreEdit(mlEditFuture.pop());
    refreshEditor();
    return true;
  };
  const duplicateActiveLayer = () => {
    const active = selectedEditLayer();
    if (!active || active.id === "base") return false;
    rememberEdit();
    const copy = duplicateLayer(mlComposition, active.id);
    if (copy && mlLayerEffects[active.id]) mlLayerEffects[copy.id] = cloneImageEditState(mlLayerEffects[active.id]);
    renderMediaStudio(root, opts);
    return true;
  };
  const selectAllEditableLayers = () => {
    selectAllLayers(mlComposition);
    mlComposition.selectedIds = mlComposition.selectedIds.filter((id) => {
      const layer = mlComposition.layers.find((item) => item.id === id);
      return layer && layer.id !== "base" && !layer.locked && layer.visible !== false;
    });
    if (!mlComposition.selectedIds.length) {
      mlComposition.selectedIds = ["base"];
      return false;
    }
    renderMediaStudio(root, opts);
    return true;
  };
  const copySelectedEditableLayers = () => {
    const targets = selectedLayers(mlComposition).filter((layer) => layer.id !== "base");
    if (!targets.length) return false;
    mlLayerClipboard = targets.map((layer) => ({
      layer: { ...layer },
      effect: mlLayerEffects[layer.id] ? cloneImageEditState(mlLayerEffects[layer.id], { includeMask: false }) : null,
    }));
    updateEditHistoryControls(body);
    return true;
  };
  const pasteLayerClipboard = () => {
    if (!mlLayerClipboard.length) return false;
    rememberEdit();
    const stamp = Date.now().toString(36);
    const pastedIds = [];
    mlLayerClipboard.forEach((item, index) => {
      const source = item.layer || {};
      const copy = {
        ...source,
        id: `${source.type || "layer"}-paste-${stamp}-${index}`,
        name: `${source.name || layerKindLabel(source)} copy`,
        locked: false,
        x: Math.max(0, Math.min(1, (Number(source.x) || 0.5) + 0.035 * (index + 1))),
        y: Math.max(0, Math.min(1, (Number(source.y) || 0.5) + 0.035 * (index + 1))),
      };
      mlComposition.layers.push(copy);
      if (item.effect) mlLayerEffects[copy.id] = cloneImageEditState(item.effect, { includeMask: false });
      pastedIds.push(copy.id);
    });
    mlComposition.selectedIds = pastedIds;
    renderMediaStudio(root, opts);
    return true;
  };
  const deleteSelectedEditableLayers = () => {
    const editable = selectedLayers(mlComposition).some((layer) => layer.id !== "base" && !layer.locked);
    if (!editable) return false;
    rememberEdit();
    removeSelectedLayers(mlComposition);
    renderMediaStudio(root, opts);
    return true;
  };
  const nudgeSelectedLayers = (dx, dy) => {
    const targets = selectedLayers(mlComposition).filter((layer) => layer.id !== "base" && !layer.locked);
    if (!targets.length) return false;
    rememberEdit();
    targets.forEach((layer) => {
      layer.x = Math.max(0, Math.min(1, (Number(layer.x) || 0) + dx));
      layer.y = Math.max(0, Math.min(1, (Number(layer.y) || 0) + dy));
    });
    repaint();
    return true;
  };
  const resetLayerTransformDefaults = (layer) => {
    layer.x = 0.5;
    layer.y = 0.5;
    layer.rotation = 0;
    layer.opacity = 1;
    layer.blend = "source-over";
    if (layer.type === "text") {
      layer.w = 0.78;
      layer.h = 0.18;
    } else if (layer.type === "image") {
      layer.w = 0.52;
      layer.h = 0.52;
      layer.fit = "contain";
    } else {
      layer.w = 1;
      layer.h = 1;
    }
  };
  const positionMarkers = () => {
    if (!markerLayer) return;
    const spots = editState.bokeh?.spots || [];
    markerLayer.innerHTML = spots.map(() => `<div class="ch-lb-bokeh-marker"></div>`).join("");
    const canvasRect = canvas.getBoundingClientRect();
    const markerRect = markerLayer.getBoundingClientRect();
    [...markerLayer.children].forEach((el, i) => {
      el.style.left = `${canvasRect.left - markerRect.left + spots[i].x * canvasRect.width}px`;
      el.style.top = `${canvasRect.top - markerRect.top + spots[i].y * canvasRect.height}px`;
    });
  };
  if (window.ResizeObserver) {
    const fitObserver = new ResizeObserver(() => {
      if (!canvas.isConnected) { fitObserver.disconnect(); return; }
      if (canvas._img) {
        fitEditorCanvas(canvas);
        positionMarkers();
      }
    });
    fitObserver.observe(canvas.closest(".ml-canvas-wrap"));
  }
  if (mlBokehPicking) canvas.classList.add("is-picking");
  const pickHint = body.querySelector("[data-ml-pick-hint]");
  if (pickHint) pickHint.hidden = !mlBokehPicking;
  // loadImageForEditing (not a raw new Image()) — a cross-origin source drawn
  // straight onto the canvas taints it, and every later toDataURL()/save then
  // throws with no visible error. Routes anything not same-origin through our
  // own backend proxy instead.
  if (session.edit.url !== editState.loadedUrl || !canvas._img) {
    const targetUrl = session.edit.url;
    loadImageForEditing(targetUrl)
      .then((img) => {
        if (!mediaScopeCurrent(scope) || session.edit?.url !== targetUrl) return; // user picked a different image while this was loading
        mlEditLoadError = null;
        canvas._img = img;
        editState.loadedUrl = targetUrl;
        mlLayerEffects.base = editState;
        repaint();
      })
      .catch((error) => {
        if (!mediaScopeCurrent(scope) || session.edit?.url !== targetUrl) return;
        mlEditLoadError = error.message || "Could not load this image for editing — the source is on another host and the backend proxy couldn't reach it either.";
        renderMediaStudio(root, opts);
      });
  }
  if (mlEditResizeHandler) window.removeEventListener("resize", mlEditResizeHandler);
  mlEditResizeHandler = () => positionMarkers();
  window.addEventListener("resize", mlEditResizeHandler);
  if (mlEditKeyHandler) document.removeEventListener("keydown", mlEditKeyHandler);
  mlEditKeyHandler = (event) => {
    if (!body.isConnected || !session.edit || session.editMode !== "photo") {
      document.removeEventListener("keydown", mlEditKeyHandler);
      mlEditKeyHandler = null;
      return;
    }
    if (isEditorTypingTarget(event.target)) return;
    const key = String(event.key || "").toLowerCase();
    let handled = false;
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && key === "z") handled = undoPhotoEdit();
    else if (((event.ctrlKey || event.metaKey) && key === "y") || ((event.ctrlKey || event.metaKey) && event.shiftKey && key === "z")) handled = redoPhotoEdit();
    else if ((event.ctrlKey || event.metaKey) && key === "a") handled = selectAllEditableLayers();
    else if ((event.ctrlKey || event.metaKey) && key === "c") handled = copySelectedEditableLayers();
    else if ((event.ctrlKey || event.metaKey) && key === "v") handled = pasteLayerClipboard();
    else if ((event.ctrlKey || event.metaKey) && key === "d") handled = duplicateActiveLayer();
    else if (key === "backspace" || key === "delete") handled = deleteSelectedEditableLayers();
    else if (key === "arrowleft") handled = nudgeSelectedLayers(event.shiftKey ? -0.025 : -0.005, 0);
    else if (key === "arrowright") handled = nudgeSelectedLayers(event.shiftKey ? 0.025 : 0.005, 0);
    else if (key === "arrowup") handled = nudgeSelectedLayers(0, event.shiftKey ? -0.025 : -0.005);
    else if (key === "arrowdown") handled = nudgeSelectedLayers(0, event.shiftKey ? 0.025 : 0.005);
    if (handled) event.preventDefault();
  };
  document.addEventListener("keydown", mlEditKeyHandler);
  // wire tools
  body.querySelector("[data-ml-tutorial]")?.addEventListener("click", () => { mlShowTutorial = !mlShowTutorial; renderMediaStudio(root, opts); });
  body.querySelector("[data-ml-edit-back]")?.addEventListener("click", () => { session.editMode = null; renderMediaStudio(root, opts); });
  updateEditHistoryControls(body);
  body.querySelector("[data-ml-undo]")?.addEventListener("click", undoPhotoEdit);
  body.querySelector("[data-ml-redo]")?.addEventListener("click", redoPhotoEdit);
  const before = body.querySelector("[data-ml-before]");
  const showBefore = () => { if (canvas._img) paintEdit(canvas, canvas._img, { ...freshEditState(), loadedUrl: editState.loadedUrl }); fitEditorCanvas(canvas); };
  if (before) {
    before.onpointerdown = (event) => { event.preventDefault(); showBefore(); before.classList.add("is-on"); };
    before.onpointerup = before.onpointercancel = before.onpointerleave = () => { before.classList.remove("is-on"); repaint(); };
  }
  body.querySelectorAll("[data-ml-crop-presets] button").forEach((button) => button.onclick = () => {
    rememberEdit();
    editState.crop = { aspect: button.dataset.aspect || "original", x: 0.5, y: 0.5, zoom: 1 };
    renderMediaStudio(root, opts);
  });
  body.querySelectorAll("[data-ml-crop-slider]").forEach((slider) => {
    slider.onpointerdown = () => { rememberEdit(); updateEditHistoryControls(body); };
    slider.oninput = () => {
      const key = slider.dataset.mlCropSlider;
      editState.crop[key] = key === "zoom" ? (+slider.value / 100) : (+slider.value / 100);
      repaint();
      const out = body.querySelector(`[data-crop-out="${key}"]`);
      if (out) out.textContent = key === "zoom" ? `${slider.value}%` : slider.value;
      updateEditHistoryControls(body);
    };
  });
  body.querySelector("[data-ml-autoframe]")?.addEventListener("click", () => {
    if (!canvas._img) return;
    rememberEdit();
    const original = document.createElement("canvas");
    paintEdit(original, canvas._img, { ...freshEditState(), loadedUrl: editState.loadedUrl });
    const focus = estimateSubjectPoint(original) || { x: 0.5, y: 0.45 };
    editState.crop.x = focus.x;
    editState.crop.y = focus.y;
    editState.crop.zoom = Math.max(1.08, editState.crop.zoom || 1);
    renderMediaStudio(root, opts);
  });
  body.querySelector("[data-ml-clean]")?.addEventListener("click", () => {
    rememberEdit();
    Object.assign(editState, { brightness: 103, contrast: 108, saturate: 108, hue: 0, blur: 0 });
    refreshEditor();
    if (opts.notify) opts.notify("Media Lab", "Cleaned up light and color.");
  });
  body.querySelector("[data-ml-rembg]")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    if (!canvas._img) return;
    button.disabled = true; button.textContent = "Removing…";
    const exported = await exportCanvas(canvas, (img) => { canvas._img = img; repaint(); }, "image/png");
    if (!mediaScopeCurrent(scope) || !body.isConnected) return;
    const result = exported.ok ? await requestRemoveBackground(exported.url) : { ok: false, message: exported.error };
    if (!mediaScopeCurrent(scope) || !body.isConnected) return;
    if (result.ok) {
      rememberEdit();
      session.edit = { ...session.edit, url: result.image };
      editState = { ...freshEditState(), loadedUrl: null };
      resetCompositionForCurrentEdit();
      if (opts.notify) opts.notify("Media Lab", "Background removed.");
      renderMediaStudio(root, opts);
      return;
    }
    button.disabled = false; button.textContent = "Remove background";
    if (opts.notify) opts.notify("Media Lab", result.message || "Background removal is not connected.");
  });
  body.querySelectorAll("[data-ml-slider]").forEach((s) => {
    s.onpointerdown = () => { rememberEdit(); updateEditHistoryControls(body); };
    s.oninput = () => {
      editState[s.dataset.mlSlider] = +s.value;
      repaint();
      const o = body.querySelector(`[data-out="${s.dataset.mlSlider}"]`);
      if (o) o.textContent = s.value;
      updateEditHistoryControls(body);
    };
  });
  body.querySelectorAll("[data-ml-rot]").forEach((b) => b.onclick = () => { rememberEdit(); editState.rotate = (editState.rotate + (+b.dataset.mlRot) + 360) % 360; refreshEditor(); });
  const flip = body.querySelector("[data-ml-flip]"); if (flip) flip.onclick = () => { rememberEdit(); editState.flip = !editState.flip; refreshEditor(); };
  body.querySelectorAll("[data-ml-filter] button").forEach((b) => b.onclick = () => { rememberEdit(); applyFilterPreset(b.dataset.v, editState); refreshEditor(); });
  const tin = body.querySelector("[data-ml-text]"); if (tin) { tin.onfocus = () => { rememberEdit(); updateEditHistoryControls(body); }; tin.oninput = () => { editState.text = tin.value; repaint(); updateEditHistoryControls(body); }; }
  body.querySelectorAll("[data-ml-bokeh-pick]").forEach((b) => b.onclick = () => { mlBokehPicking = !mlBokehPicking; renderMediaStudio(root, opts); });
  body.querySelector("[data-ml-bokeh-auto]")?.addEventListener("click", () => {
    if (!canvas._img) return;
    rememberEdit();
    const focus = estimateSubjectPoint(canvas) || { x: 0.5, y: 0.45 };
    addBokehSpot(editState, focus.x, focus.y, Math.max(0.12, (editState.bokehBrush || 24) / 100));
    mlBokehPicking = false;
    repaint();
    renderMediaStudio(root, opts);
  });
  const bokehOff = body.querySelector("[data-ml-bokeh-off]");
  if (bokehOff) bokehOff.onclick = () => { rememberEdit(); editState.bokeh = null; repaint(); renderMediaStudio(root, opts); };
  body.querySelectorAll("[data-ml-bslider]").forEach((s) => s.oninput = () => {
    const key = s.dataset.mlBslider;
    if (key === "r") { editState.bokehBrush = +s.value; }
    else if (editState.bokeh) { editState.bokeh.strength = +s.value; if (canvas._img) paintActiveCanvas(canvas, canvas._img, editState); }
    const o = body.querySelector(`[data-bout="${key}"]`);
    if (o) o.textContent = s.value;
  });
  const assetSearch = body.querySelector("[data-ml-asset-search]");
  if (assetSearch) {
    assetSearch.onchange = () => {
      mlAssetPicker.search = assetSearch.value.trim();
      mlAssetCache = { tenant: "", loading: false, loaded: false, assets: [], error: "" };
      renderMediaStudio(root, opts);
    };
  }
  const assetSource = body.querySelector("[data-ml-asset-source]");
  if (assetSource) {
    assetSource.onchange = () => {
      mlAssetPicker.source = assetSource.value || "all";
      renderMediaStudio(root, opts);
    };
  }
  body.querySelector("[data-ml-asset-refresh]")?.addEventListener("click", () => {
    mlAssetCache = { tenant: "", loading: false, loaded: false, assets: [], error: "" };
    renderMediaStudio(root, opts);
  });
  body.querySelectorAll("[data-ml-use-asset]").forEach((button) => button.onclick = async (event) => {
    const row = editorAssetRows().find((item) => item.id === button.dataset.mlUseAsset);
    if (!row?.url) return;
    rememberEdit();
    if (!(event.shiftKey || event.ctrlKey || event.metaKey)) {
      session.tab = "edit";
      session.editMode = "photo";
      session.edit = { url: row.url, type: "image", id: row.id };
      resetEdit();
      editState.loadedUrl = null;
      if (row.assetId) {
        recordAssetUsage(row.assetId, "media-lab-editor-main", "base", row.title || "Media Lab edit").catch(() => {});
      }
      opts.notify?.("Media Lab", `opened ${row.title || "asset"} from ${row.source || "Media Pool"} as the main image.`);
      renderMediaStudio(root, opts);
      return;
    }
    const layer = addImageLayer(mlComposition, row.url, row.title || "Asset layer");
    mlLayerEffects[layer.id] = freshEditState();
    if (row.assetId) {
      recordAssetUsage(row.assetId, "media-lab-editor", layer.id, row.title || "Media Lab edit").catch(() => {});
    }
    opts.notify?.("Media Lab", `added ${row.title || "asset"} as a layer from ${row.source || "Asset Cloud"}.`);
    renderMediaStudio(root, opts);
  });
  body.querySelectorAll("[data-ml-paint-mode] button").forEach((button) => button.onclick = () => {
    mlPaintMode = button.dataset.v || "select";
    if (mlPaintMode !== "select") mlBokehPicking = false;
    renderMediaStudio(root, opts);
  });
  const paintColor = body.querySelector("[data-ml-paint-color]");
  if (paintColor) paintColor.oninput = () => { mlPaintColor = paintColor.value || mlPaintColor; };
  const paintSize = body.querySelector("[data-ml-paint-size]");
  if (paintSize) paintSize.oninput = () => {
    editorPaintState().size = +paintSize.value;
    const out = body.querySelector(`[data-paint-out="size"]`);
    if (out) out.textContent = paintSize.value;
    updateEditHistoryControls(body);
  };
  const paintOpacity = body.querySelector("[data-ml-paint-opacity]");
  if (paintOpacity) paintOpacity.oninput = () => {
    editorPaintState().opacity = +paintOpacity.value;
    const out = body.querySelector(`[data-paint-out="opacity"]`);
    if (out) out.textContent = paintOpacity.value;
    updateEditHistoryControls(body);
  };
  body.querySelector("[data-ml-clear-paint]")?.addEventListener("click", () => {
    rememberEdit();
    editorPaintState().strokes = [];
    refreshEditor();
  });
  body.querySelectorAll("[data-ml-layer-select]").forEach((button) => button.onclick = (event) => {
    selectLayer(mlComposition, button.dataset.mlLayerSelect, event.shiftKey || event.ctrlKey || event.metaKey);
    renderMediaStudio(root, opts);
  });
  body.querySelectorAll("[data-ml-layer-visible]").forEach((button) => button.onclick = () => {
    rememberEdit();
    const layer = mlComposition.layers.find((item) => item.id === button.dataset.mlLayerVisible);
    if (layer) layer.visible = layer.visible === false;
    renderMediaStudio(root, opts);
  });
  body.querySelectorAll("[data-ml-layer-lock]").forEach((button) => button.onclick = () => {
    rememberEdit();
    const layer = mlComposition.layers.find((item) => item.id === button.dataset.mlLayerLock);
    if (layer) layer.locked = !layer.locked;
    renderMediaStudio(root, opts);
  });
  body.querySelectorAll("[data-ml-layer-order]").forEach((button) => button.onclick = () => {
    rememberEdit();
    moveLayerOrder(mlComposition, button.dataset.layerId, Number(button.dataset.mlLayerOrder));
    renderMediaStudio(root, opts);
  });
  body.querySelector("[data-ml-layer-center]")?.addEventListener("click", () => {
    const layer = selectedEditLayer();
    if (!layer || layer.locked) return;
    rememberEdit();
    layer.x = 0.5;
    layer.y = 0.5;
    renderMediaStudio(root, opts);
  });
  body.querySelector("[data-ml-layer-fit-canvas]")?.addEventListener("click", () => {
    const layer = selectedEditLayer();
    if (!layer || layer.locked) return;
    rememberEdit();
    layer.x = 0.5;
    layer.y = 0.5;
    layer.w = 1;
    layer.h = 1;
    layer.rotation = 0;
    if (layer.type === "image" || layer.type === "base") layer.fit = "cover";
    renderMediaStudio(root, opts);
  });
  body.querySelector("[data-ml-layer-reset-transform]")?.addEventListener("click", () => {
    const layer = selectedEditLayer();
    if (!layer || layer.locked) return;
    rememberEdit();
    resetLayerTransformDefaults(layer);
    renderMediaStudio(root, opts);
  });
  body.querySelectorAll("[data-ml-layer-align]").forEach((button) => {
    button.onclick = () => {
      rememberEdit();
      if (!alignSelectedLayers(mlComposition, button.dataset.mlLayerAlign)) {
        mlEditHistory.pop();
        return;
      }
      renderMediaStudio(root, opts);
    };
  });
  body.querySelectorAll("[data-ml-layer-distribute]").forEach((button) => {
    button.onclick = () => {
      rememberEdit();
      if (!distributeSelectedLayers(mlComposition, button.dataset.mlLayerDistribute)) {
        mlEditHistory.pop();
        return;
      }
      renderMediaStudio(root, opts);
    };
  });
  const clearLayerDropState = () => body.querySelectorAll("[data-ml-layer-row]").forEach((row) => row.classList.remove("is-dragging", "is-drop-target"));
  body.querySelectorAll("[data-ml-layer-row]").forEach((row) => {
    row.addEventListener("dragstart", (event) => {
      const layer = mlComposition.layers.find((item) => item.id === row.dataset.mlLayerRow);
      if (!layer || layer.locked) {
        event.preventDefault();
        return;
      }
      row.classList.add("is-dragging");
      event.dataTransfer?.setData("text/x-phantom-layer", layer.id);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    });
    row.addEventListener("dragover", (event) => {
      const draggedId = event.dataTransfer?.getData("text/x-phantom-layer") || "";
      if (!draggedId || draggedId === row.dataset.mlLayerRow) return;
      event.preventDefault();
      body.querySelectorAll("[data-ml-layer-row].is-drop-target").forEach((item) => item.classList.remove("is-drop-target"));
      row.classList.add("is-drop-target");
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    });
    row.addEventListener("dragleave", () => row.classList.remove("is-drop-target"));
    row.addEventListener("dragend", clearLayerDropState);
    row.addEventListener("drop", (event) => {
      const draggedId = event.dataTransfer?.getData("text/x-phantom-layer") || "";
      const targetIndex = Number(row.dataset.mlLayerIndex);
      clearLayerDropState();
      if (!draggedId || draggedId === row.dataset.mlLayerRow) return;
      event.preventDefault();
      const dragged = mlComposition.layers.find((item) => item.id === draggedId);
      if (!dragged || dragged.locked) return;
      rememberEdit();
      moveLayerToIndex(mlComposition, draggedId, targetIndex);
      renderMediaStudio(root, opts);
    });
  });
  body.querySelector("[data-ml-layer-add-text]")?.addEventListener("click", () => {
    rememberEdit();
    addTextLayer(mlComposition, "Your headline");
    renderMediaStudio(root, opts);
  });
  body.querySelector("[data-ml-layer-select-all]")?.addEventListener("click", () => {
    selectAllEditableLayers();
  });
  body.querySelector("[data-ml-layer-copy]")?.addEventListener("click", () => {
    if (copySelectedEditableLayers()) renderMediaStudio(root, opts);
  });
  body.querySelector("[data-ml-layer-paste]")?.addEventListener("click", () => {
    pasteLayerClipboard();
  });
  body.querySelector("[data-ml-layer-duplicate]")?.addEventListener("click", () => {
    duplicateActiveLayer();
  });
  body.querySelector("[data-ml-layer-delete]")?.addEventListener("click", () => {
    deleteSelectedEditableLayers();
  });
  body.querySelectorAll("[data-ml-layer-prop]").forEach((input) => {
    input.onpointerdown = () => rememberEdit();
    input.oninput = () => {
      const layer = selectedEditLayer();
      if (!layer) return;
      const key = input.dataset.mlLayerProp;
      const raw = Number(input.value);
      layer[key] = ["x", "y", "w", "h", "opacity", "backgroundOpacity"].includes(key) ? raw / 100 : raw;
      const out = body.querySelector(`[data-layer-out="${key}"]`);
      if (out) out.textContent = input.value;
      repaint();
    };
  });
  body.querySelectorAll("[data-ml-layer-field]").forEach((field) => {
    let fieldRemembered = false;
    const rememberLayerFieldEdit = () => {
      if (fieldRemembered) return;
      const layer = selectedEditLayer();
      if (!layer || layer.locked) return;
      fieldRemembered = true;
      rememberEdit();
      updateEditHistoryControls(body);
    };
    field.onfocus = rememberLayerFieldEdit;
    field.onpointerdown = rememberLayerFieldEdit;
    field.onchange = field.oninput = () => {
      const layer = selectedEditLayer();
      if (!layer || layer.locked) return;
      rememberLayerFieldEdit();
      layer[field.dataset.mlLayerField] = field.value;
      repaint();
    };
  });
  body.querySelectorAll("[data-ml-layer-toggle]").forEach((button) => {
    button.onclick = () => {
      const layer = selectedEditLayer();
      if (!layer) return;
      rememberEdit();
      const key = button.dataset.mlLayerToggle;
      layer[key] = !layer[key];
      button.classList.toggle("is-on", !!layer[key]);
      repaint();
    };
  });
  if (overlay) overlay.onpointerdown = (event) => {
    if (mlPaintMode === "select" && !mlBokehPicking) {
      const point = canvasPoint(event, canvas);
      const rect = canvas.getBoundingClientRect();
      const handle = hitTestResizeHandle(mlComposition, point, canvas, rect.width / Math.max(1, canvas.width));
      const hit = handle?.layer || hitTestLayer(mlComposition, point, canvas);
      if (hit) {
        event.preventDefault();
        rememberEdit();
        selectLayer(mlComposition, hit.id, !handle && (event.shiftKey || event.ctrlKey || event.metaKey));
        const targets = selectedLayers(mlComposition).filter((layer) => !layer.locked);
        const starts = targets.map((layer) => ({ layer, x: layer.x, y: layer.y, w: layer.w, h: layer.h }));
        const start = point;
        overlay.setPointerCapture?.(event.pointerId);
        overlay.classList.add("is-dragging");
        overlay.onpointermove = (moveEvent) => {
          const p = canvasPoint(moveEvent, canvas);
          const dx = p.x - start.x;
          const dy = p.y - start.y;
          if (handle && starts.length === 1) {
            const item = starts[0];
            item.layer.w = Math.max(0.05, item.w + dx * (handle.index === 0 || handle.index === 3 ? -2 : 2));
            item.layer.h = Math.max(0.05, item.h + dy * (handle.index === 0 || handle.index === 1 ? -2 : 2));
          } else {
            mlSnapGuides = applyLayerDragWithSnap(mlComposition, starts, dx, dy);
          }
          repaint();
        };
        overlay.onpointerup = overlay.onpointercancel = () => {
          overlay.classList.remove("is-dragging");
          mlSnapGuides = [];
          overlay.onpointermove = null;
          overlay.onpointerup = null;
          overlay.onpointercancel = null;
          renderMediaStudio(root, opts);
        };
      }
    }
  };
  canvas.onpointerdown = (event) => {
    if (mlPaintMode === "select" || mlBokehPicking) return;
    event.preventDefault();
    rememberEdit();
    updateEditHistoryControls(body);
    const paint = editorPaintState();
    const stroke = { mode: mlPaintMode === "erase" ? "erase" : "paint", color: mlPaintColor, size: paint.size, opacity: mlPaintMode === "erase" ? 100 : paint.opacity, points: [canvasEditPoint(event, canvas)] };
    paint.strokes.push(stroke);
    updateEditHistoryControls(body);
    canvas.setPointerCapture?.(event.pointerId);
    canvas.onpointermove = (moveEvent) => {
      stroke.points.push(canvasEditPoint(moveEvent, canvas));
      repaint();
    };
    canvas.onpointerup = canvas.onpointercancel = () => {
      canvas.onpointermove = null;
      canvas.onpointerup = null;
      canvas.onpointercancel = null;
      repaint();
      updateEditHistoryControls(body);
    };
    repaint();
  };
  canvas.onclick = (event) => {
    if (!mlBokehPicking || mlPaintMode !== "select") return;
    const rect = canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    rememberEdit(); addBokehSpot(editState, x, y, (editState.bokehBrush || 24) / 100);
    if (canvas._img) paintActiveCanvas(canvas, canvas._img, editState);
    renderMediaStudio(root, opts);
  };
  canvas.oncontextmenu = (event) => {
    if (!editState.bokeh?.spots?.length) return;
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    rememberEdit(); if (removeBokehSpotNear(editState, x, y)) { repaint(); renderMediaStudio(root, opts); }
  };
  const runai = body.querySelector("[data-ml-runai]");
  if (runai) runai.onclick = async () => {
    const q = body.querySelector("[data-ml-aiedit]").value || "";
    const prompt = buildEditPrompt(q);
    runai.disabled = true; runai.textContent = "…";
    rememberEdit();
    const exported = await exportCanvas(canvas, (img) => { canvas._img = img; repaint(); }, "image/png");
    if (!mediaScopeCurrent(scope) || !body.isConnected) return;
    const aspect = canvas.width / Math.max(1, canvas.height) > 1.55 ? "16:9" : canvas.width / Math.max(1, canvas.height) < 0.7 ? "9:16" : canvas.width / Math.max(1, canvas.height) < 0.9 ? "4:5" : "1:1";
    const result = exported.ok ? await requestAiEdit({ dataUrl: exported.url, prompt, provider: "cinematic", aspect }) : { ok: false, message: exported.error };
    if (!mediaScopeCurrent(scope) || !body.isConnected) return;
    if (result.ok && result.url) {
      session.edit = { ...session.edit, url: result.url };
      resetEdit();
      opts.notify?.("Media Factory", `applied ${editPromptLanguage().label} through the edit backend.`);
      renderMediaStudio(root, opts);
      return;
    }
    heuristicAiEdit(prompt, editState);
    syncSliders(body); if (canvas._img) paintActiveCanvas(canvas, canvas._img, editState);
    runai.disabled = false; runai.textContent = "Apply";
    if (opts.notify) opts.notify("Media Factory", `edit backend unavailable; applied local ${editPromptLanguage().label} preview.`);
  };
  const language = body.querySelector("[data-ml-edit-language]");
  if (language) language.onchange = () => { editState.promptLanguage = language.value; };
  body.querySelector("[data-ml-resetedit]").onclick = () => { resetEdit(); renderMediaStudio(root, opts); };
  body.querySelector("[data-ml-changeedit]").onclick = () => { session.edit = null; mlBokehPicking = false; renderMediaStudio(root, opts); };
  const repaintWithImg = (img) => { if (!mediaScopeCurrent(scope)) return; canvas._img = img; repaint(); };
  const duplicateCurrentEdit = async () => {
    const exported = await exportCanvas(canvas, repaintWithImg, "image/webp", 0.9);
    if (!mediaScopeCurrent(scope) || !body.isConnected) return;
    if (!exported.ok) { opts.notify?.("Media Factory", `Couldn't duplicate this image: ${exported.error}`); return; }
    const at = Date.now();
    const asset = { id: `dup-${at}`, type: "image", url: exported.url, saved: true, at, meta: { edited: true, prompt: editState.text || "Duplicated image" } };
    session.assets.unshift(asset);
    saveMediaPoolSource(asset, { title: "Duplicated image", prompt: editState.text || "Duplicated image" });
    opts.notify?.("Media Factory", "duplicated the current image into Media Pool.");
    renderMediaStudio(root, opts);
  };
  body.querySelectorAll("[data-ml-duplicate-edit]").forEach((button) => button.onclick = duplicateCurrentEdit);
  body.querySelector("[data-ml-savedit]").onclick = async () => {
    const exported = await exportCanvas(canvas, repaintWithImg, "image/webp", 0.9);
    if (!mediaScopeCurrent(scope) || !body.isConnected) return;
    if (!exported.ok) { if (opts.notify) opts.notify("Media Factory", `Couldn't save this edit: ${exported.error}`); return; }
    const at = Date.now();
    const asset = { id: `edit-${at}`, type: "image", url: exported.url, saved: true, at, meta: { edited: true, prompt: editState.text || "Edited image" } };
    session.assets.unshift(asset);
    saveMediaPoolSource(asset, { title: "Edited image", prompt: editState.text || "Edited image" });
    // switch tab (and its rerender) before notify(): notify() triggers a global store-change
    // listener that can fully remount this page, invalidating this closure's stale DOM/root —
    // landing the tab switch on live DOM first avoids it getting silently overwritten.
    session.tab = "library";
    renderMediaStudio(root, opts);
    if (opts.notify) opts.notify("Media Factory", "saved an edited image to Media Pool.");
  };
  body.querySelector("[data-ml-dledit]").onclick = async () => {
    const exported = await exportCanvas(canvas, repaintWithImg, "image/webp", 0.92);
    if (!mediaScopeCurrent(scope) || !body.isConnected) return;
    if (!exported.ok) { if (opts.notify) opts.notify("Media Factory", `Couldn't download this edit: ${exported.error}`); return; }
    downloadAsset({ url: exported.url, type: "image", id: "edit" });
  };
  body.querySelector("[data-ml-layeredit]")?.addEventListener("click", async () => {
    if (!canvas._img) return;
    const exported = await exportCanvas(canvas, repaintWithImg, "image/webp", 0.9);
    if (!mediaScopeCurrent(scope) || !body.isConnected) return;
    if (!exported.ok) { if (opts.notify) opts.notify("Media Factory", `Couldn't open the layer editor: ${exported.error}`); return; }
    const at = Date.now();
    const title = editState.text ? `Layer edit - ${editState.text.slice(0, 36)}` : "Layer edit draft";
    const result = registerContentAsset({
      id: `layer-edit-${at}`,
      type: "image",
      title,
      prompt: editState.text || "Opened from Media Lab quick editor.",
      source: "Media Lab quick editor",
      url: exported.url,
      createdAt: at,
      saved: true,
    }, { skipSync: true });
    try {
      workspaceStorageSetItem(CONTENT_HUB_OPEN_TAB_KEY, "library");
      workspaceStorageSetItem(CONTENT_HUB_OPEN_ASSET_KEY, result.asset.id);
    } catch {}
    if (opts.notify) opts.notify("Media Factory", "Opened the current edit in Content Hub's layer editor. Nothing was posted.");
    opts.openWorkspace?.("content");
  });
}
function slider(label, key, min, max, val) {
  return `<label class="ml-slider"><span>${label} <b data-out="${key}">${val}</b></span>
    <input type="range" min="${min}" max="${max}" value="${val}" data-ml-slider="${key}"/></label>`;
}
function cropSlider(label, key, min, max, val, suffix) {
  return `<label class="ml-slider"><span>${label} <b data-crop-out="${key}">${val}${suffix}</b></span><input type="range" min="${min}" max="${max}" value="${val}" data-ml-crop-slider="${key}"/></label>`;
}
function tutorialMarkup() {
  const rows = [
    ["Crop first", "Pick Original, Square, Post, Story, or Wide. Center on subject finds a useful starting point, then Zoom and position finish the frame."],
    ["Fix it fast", "Clean up balances light and color. Remove background uses the connected local media engine when it is available."],
    ["Check your work", "Hold Before to compare with the original. Undo and redo are always above the image."],
    ["Go deeper only when needed", "Open Quick looks, Fine tune, Focus blur, Text, or Ask Phantom. Closed sections stay out of your way."],
    ["Keep the result", "Save to Media Pool keeps the edit inside PhantomForce. Download saves a WebP copy to your device."],
  ];
  return `
    <div class="ch-lb-tutorial">
      ${rows.map(([t, d]) => `<div class="ch-lb-tutorial-row"><b>${t}</b><span>${d}</span></div>`).join("")}
    </div>`;
}
function syncSliders(body) { ["brightness", "contrast", "saturate", "hue", "blur"].forEach((k) => { const s = body.querySelector(`[data-ml-slider="${k}"]`); if (s) s.value = editState[k]; const o = body.querySelector(`[data-out="${k}"]`); if (o) o.textContent = editState[k]; }); }
function resetEdit() {
  editState = { ...freshEditState(), loadedUrl: editState.loadedUrl };
  resetCompositionForCurrentEdit();
  mlBokehPicking = false;
  mlEditLoadError = null;
  mlEditHistory = [];
  mlEditFuture = [];
}

/* ---- helpers ---- */
function readImage(fileObj, cb) { if (!fileObj) return; const scope = captureMediaScope(); const r = new FileReader(); r.onload = () => { if (mediaScopeCurrent(scope)) cb(r.result); }; r.readAsDataURL(fileObj); }
function downloadAsset(a) {
  const link = document.createElement("a");
  link.href = a.url; link.download = `phantomforce-${a.id}.${a.type === "video" ? "webm" : "webp"}`;
  document.body.appendChild(link); link.click(); link.remove();
}

/* =========================================================================
   SETTINGS  (provider configuration)
   ========================================================================= */
/* Backend engine identity (Python command, connection lane, raw health) is
   owner-only surface area — it lives exclusively in the Developer tab
   (main.js buildDevPrograms). This tab never re-exposes it. */

function socialOAuthManagedPanel(esc) {
  const readyCount = socialOAuthState.connectors.filter((connector) => connector.oauthConfigured).length;
  const authorizedCount = socialOAuthState.connectors.filter((connector) => connector.configured).length;
  const totalCount = socialOAuthState.connectors.length || PLATFORMS.length;
  const preflight = socialOAuthState.preflight || {};
  const nextLabel = authorizedCount ? "Sync live feed" : "Connect accounts";
  const nextDetail = authorizedCount || preflight.nextGlobalAction === "sync_live_feed"
    ? "Authorized accounts can now pull official metrics."
    : readyCount || preflight.nextGlobalAction === "connect_signed_in_account"
      ? "Use the browser account you are already signed into; PhantomForce stores the resulting token server-side."
      : "Choose Connect. PhantomForce handles secure sign-in and account protection; nothing else is needed from you.";
  return `<div class="set-social-command">
    <div>
      <span>Account sign-in</span>
      <b>${esc(String(authorizedCount))}/${esc(String(totalCount))} live connections</b>
      <p>${esc(nextLabel)} · ${esc(nextDetail)}</p>
    </div>
    <button class="set-social-bolt" data-social-quick-connect type="button" title="Open workspace Social accounts">
      ${svgIc("spark")}
      <span>Connect accounts</span>
    </button>
  </div>`;
}

export function renderMediaSettings(el, opts = {}) {
  const nextScope = currentSocialScope();
  if (nextScope !== mediaSettingsScope) { socialOAuthState = { loaded: false, loading: false, error: "", connectors: [], preflight: null }; socialNotice = ""; }
  mediaSettingsScope = nextScope;
  mediaSettingsMount = el;
  mediaSettingsOpts = opts;
  ensureHermesExtensionListener();
  ensureSocialOAuthCompletionListener();
  if (!socialOAuthState.loaded && !socialOAuthState.loading) void refreshSocialOAuthStatus();
  const esc = opts.esc || ((s) => String(s));
  const cfg = loadCfg();
  const socialAccounts = loadSocialAccounts();
  const linkedCount = socialAccounts.filter((account) => socialStatus(account) === "linked" || account.handle).length;
  const oauthReadyCount = socialOAuthState.connectors.filter((connector) => connector.oauthConfigured).length;
  const authorizedCount = socialOAuthState.connectors.filter((connector) => connector.configured).length;
  const routeRow = (modality, label) => {
    const provs = providersFor(cfg, modality === "enhance" ? "enhance" : modality);
    return `<label class="set-route"><span>${label}</span>
      <select data-route="${modality}">${provs.length ? provs.map((p) => `<option value="${p.id}" ${cfg.routing[modality] === p.id ? "selected" : ""}>${esc(p.name)}</option>`).join("") : `<option>— none enabled —</option>`}</select></label>`;
  };
  el.innerHTML = `
    <div class="settings">
      <div class="set-section">
        <h3>Media generation</h3>
        <p class="set-note">Media Lab keeps generation inside PhantomForce. Pick the default lanes, set approval behavior, and let PhantomForce handle the routing behind the curtain.</p>
        <div class="set-rembg-rows">
          <div class="set-rembg-row"><span>Production credits</span><b>${esc(String(cfg.credits))}</b></div>
          <div class="set-rembg-row"><span>Default quality</span><b>${esc(genState.quality === "high" ? "High" : "Standard")}</b></div>
        </div>
        <div class="set-routes">
          ${routeRow("image", "Image engine")}
          ${routeRow("video", "Video engine")}
          ${routeRow("enhance", "Prompt intelligence")}
        </div>
        <div class="ml-seg ml-seg-sm set-quality-toggle" data-set-quality>
          <button class="${genState.quality === "standard" ? "is-on" : ""}" data-v="standard">Standard</button>
          <button class="${genState.quality === "high" ? "is-on" : ""}" data-v="high">High</button>
        </div>
        <label class="set-inline"><input type="checkbox" data-set-approval ${cfg.requireApproval ? "checked" : ""}/> Require approval before paid generation</label>
      </div>

      <div class="set-section set-social-section">
        <div class="set-sec-head">
          <div>
            <h3>Connect accounts</h3>
            <p class="set-note">Choose Connect, sign in, and approve. PhantomForce handles the secure provider handoff, account protection, and connection health.</p>
          </div>
          <span class="set-safe-pill">${authorizedCount}/${socialAccounts.length} live · ${oauthReadyCount}/${socialAccounts.length} ready</span>
        </div>
        ${socialNotice ? `<div class="set-social-notice">${esc(socialNotice)}</div>` : ""}
        ${socialOAuthState.error ? `<div class="set-social-notice">Connection check: ${esc(socialOAuthState.error)}</div>` : ""}
        ${socialOAuthManagedPanel(esc)}
        <div class="set-social-grid">
          ${socialAccounts.map((account) => socialCard(account, esc)).join("")}
        </div>
      </div>
    </div>`;

  // routing
  el.querySelectorAll("[data-route]").forEach((s) => s.onchange = () => { cfg.routing[s.dataset.route] = s.value; saveCfg(cfg); });
  el.querySelectorAll("[data-set-quality] button").forEach((b) => b.onclick = () => { genState.quality = b.dataset.v || "standard"; renderMediaSettings(el, opts); });
  const ap = el.querySelector("[data-set-approval]"); ap.onchange = () => { cfg.requireApproval = ap.checked; saveCfg(cfg); };
  const quickConnect = el.querySelector("[data-social-quick-connect]");
  if (quickConnect) quickConnect.onclick = () => { opts.openWorkspace?.("business-social"); };

  // social account linking stays local and never reads browser cookies/tokens.
  // OAuth/API tokens must stay server-side; this UI only captures editable public identity.
  el.querySelectorAll("[data-social-card]").forEach((card) => {
    const id = card.dataset.socialCard;
    const account = socialAccounts.find((row) => row.id === id);
    if (!account) return;
    const saveAndRender = () => { saveSocialAccounts(socialAccounts); renderMediaSettings(el, opts); };
    const clear = card.querySelector("[data-social-clear]");
    if (clear) clear.onclick = () => {
      account.handle = ""; account.url = ""; account.loginIdentity = ""; account.enabled = false; account.connectMode = "manual"; account.lastConnectAt = "";
      delete account.analytics;
      delete account.insights;
      delete account.metrics;
      delete account.hermesProof;
      socialNotice = `${account.name} link cleared locally. No remote account was changed.`;
      saveAndRender();
    };
    const open = card.querySelector("[data-social-open]");
    if (open) open.onclick = () => { void beginSocialAccountConnection(account); };
    const setup = card.querySelector("[data-social-setup]");
    if (setup) setup.onclick = () => {
      opts.openWorkspace?.("business-social");
    };
    const confirmForm = card.querySelector("[data-social-confirm-form]");
    if (confirmForm) confirmForm.onsubmit = (event) => {
      event.preventDefault();
      const input = confirmForm.querySelector("[data-social-confirm-input]");
      const value = input?.value.trim();
      if (!value) return;
      account.handle = cleanSocialHandle(value);
      account.url = normalizeSocialUrl(value) || socialProfileFromHandle(account.id, account.handle);
      account.enabled = true;
      account.connectMode = "manual-confirmed";
      account.lastConnectAt = new Date().toISOString();
      delete account.hermesProof;
      if (socialBridgePollTimer) { clearInterval(socialBridgePollTimer); socialBridgePollTimer = 0; }
      socialNotice = `${account.name} handle saved as a public reference. Choose Connect for live data and approved publishing.`;
      saveAndRender();
    };
  });

}

function socialCard(account, esc) {
  const status = socialStatus(account);
  const connector = socialConnectorFor(account.id);
  const profile = socialProfileTarget(account);
  const lastConnect = connector?.configured
    ? `Authorized account: ${connector.savedConnection?.accountHandle || connector.savedConnection?.accountName || connector.handle || account.name}`
    : connector?.oauthConfigured
      ? "OAuth app ready. Click connect and approve once."
      : status === "linked"
    ? (profile ? `Public handle saved: ${profile}` : "Public handle saved")
  : status === "pending"
      ? "Sign-in page opened. Save the visible handle below."
      : account.handle
        ? `Public handle ready: ${account.handle}`
        : "Choose Connect to continue";
  const providerUnavailableCopy = canManageSocialProviderApps() ? "Provider setup required" : "Owner setup required";
  const oauthDetail = connector
    ? `<div class="set-social-hermes-proof">${svgIc(connector.configured ? "check" : connector.oauthConfigured ? "lock" : "spark")} ${esc(connector.configured ? "Connected" : connector.oauthConfigured ? "Ready to connect" : providerUnavailableCopy)}</div>`
    : socialOAuthState.loading ? `<div class="set-social-hermes-proof">${svgIc("refresh")} Checking…</div>` : "";
  const targetHint = account.id === "facebook"
    ? `<div class="set-social-hermes-proof">${svgIc("lock")} Facebook connects to a selected Page, not your personal profile. Reconnect to choose a different Page in Meta.</div>`
    : account.id === "instagram"
      ? `<div class="set-social-hermes-proof">${svgIc("lock")} Instagram connects through the Meta Page's business account. Select the matching Page during Meta authorization.</div>`
      : "";
  const hermesProof = account.hermesProof
    ? `<div class="set-social-hermes-proof">${svgIc("spark")} Handle saved — not connected · ${esc(account.hermesProof.displayName || account.hermesProof.handle || account.name)}</div>`
    : "";
  return `<article class="set-social-card is-${status}" data-social-card="${account.id}">
    <button class="set-card-x" data-social-clear aria-label="Clear ${esc(account.name)} link" title="Clear ${esc(account.name)} link" type="button">×</button>
    <div class="set-social-top">
      <span class="set-social-dot" style="background:${account.color}"></span>
      <span><b>${esc(account.name)}</b><i>${esc(socialStatusLabel(account))}</i></span>
    </div>
    <div class="set-social-connect-state">
      <span>Analytics status</span>
      <b>${esc(socialPostingState(account))}</b>
    </div>
    ${oauthDetail}
    ${targetHint}
    ${hermesProof}
    <div class="set-social-actions">
      ${connector?.oauthConfigured
        ? `<button class="set-social-open set-social-action set-social-signin" data-social-open type="button">${esc(socialActionLabel(account))}</button>`
        : `<button class="set-social-open set-social-action set-social-signin" data-social-setup type="button">${esc(socialActionLabel(account))}</button>`}
      <span>${esc(lastConnect)}</span>
    </div>
    <form class="set-social-confirm" data-social-confirm-form>
      <label>Editable handle or profile URL</label>
      <div class="set-social-confirm-row">
        <input type="text" data-social-confirm-input placeholder="@officialchicagoshots or https://..." value="${esc(account.handle || account.url || "officialchicagoshots")}"/>
        <button class="btn btn-primary" type="submit">Save handle</button>
      </div>
    </form>
  </article>`;
}

/* ---------------- tiny icon set (self-contained) ---------------- */
function svgIc(k) {
  const P = {
    image: `<rect x="2.5" y="4" width="11" height="8" rx="1.5"/><path d="M7 6.5l3 1.5-3 1.5z"/>`,
    film: `<rect x="2.5" y="4" width="11" height="8" rx="1"/><path d="M2.5 6.5h11M5.5 4v8M10.5 4v8"/>`,
    spark: `<path d="M8 2.6l1.4 3.4 3.6.3-2.7 2.4.8 3.5L8 10.8 4.9 12.6l.8-3.5L3 6.7l3.6-.3z"/>`,
    bolt: `<path d="M8.5 2L4 9h3l-.5 5L11 7H8z"/>`,
    upload: `<path d="M8 10.5V4M5.5 6L8 3.5 10.5 6M3.5 11.5h9"/>`,
    check: `<circle cx="8" cy="8" r="5.2"/><path d="M6 8l1.5 1.5L10.5 6.5"/>`,
    edit: `<path d="M11 2.5l2.5 2.5L6 12.5l-3 .5.5-3z"/>`,
    copy: `<rect x="5" y="5" width="7.5" height="7.5" rx="1.2"/><path d="M3.5 10.5H3a1.2 1.2 0 0 1-1.2-1.2V3A1.2 1.2 0 0 1 3 1.8h6.3A1.2 1.2 0 0 1 10.5 3v.5"/>`,
    play: `<path d="M5 3.5l7 4.5-7 4.5z"/>`,
    lock: `<rect x="3.5" y="7" width="9" height="6" rx="1.4"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>`,
    undo: `<path d="M6 4L3 7l3 3M3 7h6a4 4 0 0 1 0 8H6"/>`,
    redo: `<path d="M10 4l3 3-3 3M13 7H7a4 4 0 0 0 0 8h3"/>`,
    refresh: `<path d="M13 5.2A5.3 5.3 0 0 0 4 4.3L3 5.4M3 3.2v2.2h2.2M3 10.8a5.3 5.3 0 0 0 9 1l1-1.2M13 12.8v-2.2h-2.2"/>`,
    expand: `<path d="M3 6V3h3M13 6V3h-3M3 10v3h3M13 10v3h-3"/>`,
    collapse: `<path d="M6 3v3H3M10 3v3h3M6 13v-3H3M10 13v-3h3"/>`,
    hub: `<circle cx="8" cy="3.6" r="1.5"/><circle cx="3.6" cy="11.4" r="1.5"/><circle cx="12.4" cy="11.4" r="1.5"/><path d="M8 5.1v3.4M8 8.5l-3.7 2M8 8.5l3.7 2"/>`,
    download: `<path d="M8 3v7.5M5.2 8l2.8 2.8L10.8 8M4 13.5h8"/>`,
    target: `<circle cx="8" cy="8" r="5.3"/><circle cx="8" cy="8" r="1.7"/>`,
    grid: `<rect x="2.4" y="2.4" width="4.6" height="4.6" rx="1"/><rect x="9" y="2.4" width="4.6" height="4.6" rx="1"/><rect x="2.4" y="9" width="4.6" height="4.6" rx="1"/><rect x="9" y="9" width="4.6" height="4.6" rx="1"/>`,
    list: `<path d="M5.5 4h8M5.5 8h8M5.5 12h8"/><circle cx="2.8" cy="4" r=".7"/><circle cx="2.8" cy="8" r=".7"/><circle cx="2.8" cy="12" r=".7"/>`,
    search: `<circle cx="6.8" cy="6.8" r="4.2"/><path d="M10 10l3.2 3.2"/>`,
    folder: `<path d="M2.5 4.5h4l1.2 1.4h5.8v6.8H2.5z"/>`,
    music: `<path d="M6 12V4l6-1v7M6 12a2 2 0 1 1-2-2 2 2 0 0 1 2 2zm6-2a2 2 0 1 1-2-2 2 2 0 0 1 2 2z"/>`,
    heart: `<path d="M8 13S2.7 9.8 2.7 5.8A2.8 2.8 0 0 1 8 4.5a2.8 2.8 0 0 1 5.3 1.3C13.3 9.8 8 13 8 13z"/>`,
    archive: `<path d="M3 5h10v8H3zM2.5 3h11v2h-11zM6 8h4"/>`,
    trash: `<path d="M3.5 4.5h9M6 4.5V3h4v1.5M5 6.5l.5 6h5l.5-6M7 7v4M9 7v4"/>`,
    clock: `<circle cx="8" cy="8" r="5.3"/><path d="M8 5.2v3.1l2.1 1.2"/>`,
    layout: `<rect x="2.4" y="2.4" width="11.2" height="11.2" rx="1.6"/><path d="M2.4 6.6h11.2M6.4 6.6v7"/>`,
    cpu: `<rect x="5" y="5" width="6" height="6" rx="1"/><path d="M8 2.5v2M8 11.5v2M2.5 8h2M11.5 8h2M5.1 5.1L3.8 3.8M10.9 5.1l1.3-1.3M5.1 10.9l-1.3 1.3M10.9 10.9l1.3 1.3"/>`,
    gear: `<circle cx="8" cy="8" r="2.2"/><path d="M8 2.8v1.5M8 11.7v1.5M2.8 8h1.5M11.7 8h1.5M4.5 4.5l1.1 1.1M10.4 10.4l1.1 1.1M11.5 4.5l-1.1 1.1M5.6 10.4l-1.1 1.1"/>`,
    close: `<path d="M4 4l8 8M12 4l-8 8"/>`,
  };
  return `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[k] || ""}</svg>`;
}
