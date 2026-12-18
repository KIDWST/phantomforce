/* PhantomForce — Media Growth OS: shell, navigation, dashboard, and growth workflows. */

import {
  store, ctx, session, resolveSession, isAdmin, currentWs, currentTenantId, setWorkspace, wsName,
  visible, todaysPlan, moneyView, fmtMoney, ago, pushActivity, isLiveAdminHost, isClientPublicHost, isLocalDevHost, isStaticPublicHost,
  redirectToLiveAdmin, verifyLiveSession, memoryStats, rememberConversation, isOwnerOperator,
  loadPhantomLoop, savePhantomLoop, loopProviderName, LOOP_PROVIDERS, TOOL_SPINE,
  loadPhantomLaneConfig, savePhantomLaneConfig, PHANTOM_LANES, PHANTOM_LANE_TARGETS, phantomLaneTargetName,
  workspaceStorageGetItem, workspaceStorageSetItem, databaseSessionFromLogin,
} from "./store.js?v=phantom-live-20261216-395";
import { mountWorkforceQueue } from "./workforce-queue.js?v=phantom-live-20261216-395";
import { createWorkforceClient } from "./workforce-client.js?v=phantom-live-20261216-395";
import { createBusinessConnectionFocus, focusBusinessConnection } from "./business-connection-focus.js?v=phantom-live-20261216-395";
import { createBusinessWorkflowFocus } from "./business-workflow-focus.js?v=phantom-live-20261216-395";
import {
  loadOrganizationPulse, loadBrainContract, pulseAttentionItems, brainContractAttentionItems, cachedOrganizationPulse,
} from "./organizationpulse.js?v=phantom-live-20261216-395";
import { handleCommand, handleSmartCommand } from "./command.js?v=phantom-live-20261216-395";
import { WORKSPACE_DEFS, missionWidgets, esc, selectAccountingTab, selectSavedInvoiceStatus, openProjectInvoiceDraft, openDocumentInvoiceReview, openSavedInvoiceRecord, openSavedExpenseRecord, openProjectAccountingExport } from "./workspaces.js?v=phantom-live-20261216-395";
import { renderOrganizationPanel } from "./organization.js?v=phantom-live-20261216-395";
import { captureGateLinkTokens } from "./account-access-gate.js?v=phantom-live-20261216-395";
import { createPhantomCharacter } from "./character.js?v=phantom-live-20261218-407";
import { renderUnifiedAnalytics } from "./analytics-hub.js?v=phantom-live-20261216-395";
import { renderMediaStudio, disposeMediaStudio } from "./medialab.js?v=phantom-live-20261218-407";
import { createPhantomStage3D } from "./phantom-3d.js?v=phantom-live-20261216-395";
import { renderFlowMap, flowSummary } from "./flowmap.js?v=phantom-live-20261216-395";
import { mountPhantomWire, mountAgentConsole } from "./agentops.js?v=phantom-live-20261216-395";
import { activatePhantomAiTab, mountPhantomAI, queuePhantomAiPrompt } from "./phantomai.js?v=phantom-live-20261216-395";
import { renderPhantomHunter } from "./phantomhunter.js?v=phantom-live-20261216-395";
import { renderAutomation, renderDeveloperAutopilotPanel, renderDeveloperAgentRunsPanel, selectAutomationSection } from "./brandops.js?v=phantom-live-20261216-395";
import { renderPlanner } from "./planner.js?v=phantom-live-20261216-395";
import { renderVacationMode, cachedVacationStatus } from "./vacation.js?v=phantom-live-20261216-395";
import { renderSiteStudio } from "./sitestudio.js?v=phantom-live-20261216-395";
import { renderChicagoShotsWebsite } from "./chicagoshots-website-desk.js?v=phantom-live-20261216-395";
import { renderPromptLibrary } from "./promptlibrary.js?v=phantom-live-20261216-395";
import { setCompanionState, setCompanionMode, companionMode, refreshCompanionCore } from "./companion.js?v=phantom-live-20261216-395";
import { mountDesktopContextWidget } from "./desktop-context.js?v=phantom-live-20261216-395";
import { getOperatorInfrastructureStatus, getOperatorSettings, hydrateOperatorRuntimeSettings, renderOperatorMiniSettings, renderOperatorSettings } from "./settings.js?v=phantom-live-20261216-395";
import { getRembgStatus, getMediaEngineHealth } from "./mediabackend.js?v=phantom-live-20261216-395";
import { mountAmbient } from "./ambient.js?v=phantom-live-20261216-395";
import { renderCompetitorIntelligence } from "./competitor-intelligence.js?v=phantom-live-20261216-395";
import { registerContentAsset, renderContentHub } from "./contenthub.js?v=phantom-live-20261218-408";
import { renderChicagoShotsStudio, disposeChicagoShotsStudio } from "./chicagoshots-studio.js?v=phantom-live-20261218-408";
import { createChicagoShotsRequestAttention } from "./chicagoshots-request-attention.js?v=phantom-live-20261216-395";
import { renderOperationsInbox } from "./operations-inbox.js?v=phantom-live-20261216-395";
import { renderCustomRecordsWorkspace } from "./custom-records-workspace.js?v=phantom-live-20261216-395";
import {
  databaseLogout, databaseStart2faSetup, databaseConfirm2fa, databaseRegenerate2faBackupCodes, databaseDisable2fa,
  switchOrg, fetchAuthMe, fetchEntitlementsSummary, activeOrgRole, canManageActiveOrg, isDatabaseSession,
} from "./orgs.js?v=phantom-live-20261216-395";
import { renderPhantomStore } from "./phantomstore.js?v=phantom-live-20261216-395";
import { renderPhantomPlay } from "./phantomplay.js?v=phantom-live-20261216-395";
// PhantomPlay V2 platform shell (Home/Solo/Friends/Workspace/Dev Hub) - opt-in
// while it hardens: set localStorage "pf.phantomplay.v2" = "1" (the V2 shell has
// a "Classic view" button to switch back). Classic stays the default experience.
import { renderPhantomPlay as renderPhantomPlayV2 } from "./phantomplay-v2.js?v=phantom-live-20261216-395";
const phantomPlayV2Opted = () => { try { return localStorage.getItem("pf.phantomplay.v2") === "1"; } catch { return false; } };
import {
  customizeNavigation,
  loadOrganizationCustomization,
  renderBusinessBrand,
  currentCustomization,
  currentCustomizationCapabilities,
} from "./customization.js?v=phantom-live-20261216-395";
import { mountMissionControl } from "./missioncontrol.js?v=phantom-live-20261216-395";
import { initCommandOS, applyCommandExecutionMode } from "./command-os.js?v=phantom-live-20261216-395";
import { createRouteRegistry } from "./product-grammar.js?v=phantom-live-20261216-395";
import { BUSINESS_PROFILES, getBusinessProfile, businessNavigation, businessCanOpenRoute, internalWorkspaceRoute } from "./business-profiles.js?v=phantom-live-20261216-395";
import { chicagoShotsDeliveryWindow, renderBusinessHub } from "./business-hub.js?v=phantom-live-20261216-395";
import { renderCommerceWorkspace } from "./commerce-workspace.js?v=phantom-live-20261216-395";
import { installBusinessRequestBoundary } from "./business-boundary.js?v=phantom-live-20261216-395";
import { workspaceChoices, createWorkspaceCatalog, workspaceOptionMarkup, createWorkspaceAccessOpener, closeWorkspaceAccess, setDatabaseOrganizationSwitching } from "./workspace-access.js?v=phantom-live-20261216-395";

import { bindWorkspaceRoutes, createWorkspaceContinuity } from "./workspace-continuity.js?v=phantom-live-20261216-395";
import { workspaceNavigationLabel, workspaceDisplayName } from "./workspace-experience.js?v=phantom-live-20261216-395";

installBusinessRequestBoundary();
const workspaceContinuity = createWorkspaceContinuity({ getRoot: () => document.querySelector("[data-console]"), getTenant: currentTenantId,
  refreshChrome: () => { renderNav(); renderStatusPills(); renderUser(); renderNotifs(); }, render: () => renderConsole(true),
});
const businessCatalog = createWorkspaceCatalog({ getAccount: () => ctx.session, getToken: () => session.token(), getTenant: currentTenantId,
  onAccepted(items) {
    if (!ctx.session?.database && !ctx.session?.localCustomer) {
      for (const entry of items) if (!store.state.workspaces.some(item => item.id === entry.tenantId)) store.state.workspaces.push({ id: entry.tenantId, name: entry.name, businessProfileId: entry.businessId, brainKey: entry.tenantId, memoryNamespace: entry.tenantId, assetNamespace: entry.tenantId });
      store.save({ notify: false });
    }
    renderConsole();
  },
});
function availableWorkspaces() {
  return workspaceChoices({ account: ctx.session || {}, catalog: businessCatalog.items, workspaces: store.state.workspaces, current: currentTenantId() })
    .filter(workspace => workspace.id !== "occasionally-odd");
}
const showWorkspaceAccess = createWorkspaceAccessOpener({
  getSnapshot: () => ({ account: ctx.session || {}, current: currentTenantId(), choices: availableWorkspaces(), status: businessCatalog.status }),
  refresh: loadBusinessCatalog, switchWorkspace, signOut, loadStyle: loadWorkspaceStyle, getToken: () => session.token(),
  openAdminAccess: async () => {
    if (isOwnerOperator()) { renderDashboardPage(true); return; }
    const url = new URL(location.href); url.searchParams.set("access", "admin"); url.hash = "";
    history.replaceState(null, "", `${url.pathname}${url.search}`);
    await signOut();
  },
  onError: message => speak(message, "", "alert"),
});
const activeBusinessProfile = () => {
  const entry = businessCatalog.items?.find((item) => item.tenantId === currentTenantId());
  return getBusinessProfile({ id: currentTenantId(), name: entry?.name || wsName(currentTenantId()), businessProfileId: entry?.businessId });
};
const workspaceHomeId = () => activeBusinessProfile().homeRoute || "dashboard";
const commandCenterNavId = () => workspaceHomeId() === "dashboard" ? "dashboard" : "command-center";

async function loadBusinessCatalog() { return businessCatalog.load(); }

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const isPhoneView = () => window.matchMedia("(max-width: 720px)").matches;
const isMobileView = () => window.matchMedia("(max-width: 900px)").matches;
const WORKSPACE_STYLE_BUNDLES = Object.freeze({
  sites: ["/app/chicagoshots-website-desk.css?v=phantom-live-20261216-395"],
  analytics: ["/app/analytics-sources.css?v=phantom-live-20261216-395", "/app/workflow-activity.css?v=phantom-live-20261216-395"],
  "business-channels": ["/app/website-sources.css?v=phantom-live-20261216-395", "/app/intake-workflows.css?v=phantom-live-20261216-395"],
  "business-records": ["/app/custom-records.css?v=phantom-live-20261216-395"],
  intelligence: ["/app/competitor-intelligence.css?v=phantom-live-20261216-395"],
  phantomplay: [
    "/app/phantomplay.css?v=phantom-live-20261216-395",
    "/app/phantomplay-v2.css?v=phantom-live-20261216-395",
  ],
  phantomstore: ["/app/phantomstore.css?v=phantom-live-20261216-395"],
  phantomai: [
    "/app/phantombot-next.css?v=phantom-live-20261216-395",
    "/app/creator-studio.css?v=phantom-live-20261216-395",
    "/app/content-drafts.css?v=phantom-live-20261218-408",
    "/app/automation-next.css?v=phantom-live-20261216-395",
    "/app/intake-workflows.css?v=phantom-live-20261216-395",
  ],
  phantomhunter: [
    "/app/phantomhunter.css?v=phantom-live-20261216-395",
    "/app/phantomhunter-connect.css?v=phantom-live-20261216-395",
  ],
  media: ["/app/creator-studio.css?v=phantom-live-20261216-395", "/app/content-drafts.css?v=phantom-live-20261218-408"],
  content: ["/app/creator-studio.css?v=phantom-live-20261216-395", "/app/content-drafts.css?v=phantom-live-20261218-408"],
  chicagoshots: ["/app/chicagoshots-studio.css?v=phantom-live-20261218-403"],
  comms: ["/app/operations-inbox.css?v=phantom-live-20261216-395", "/app/gmail-mailboxes.css?v=phantom-live-20261216-395"],
  settings: ["/app/gmail-mailboxes.css?v=phantom-live-20261216-395", "/app/facebook-pages.css?v=phantom-live-20261216-395", "/app/instagram.css?v=phantom-live-20261216-395"],
  "business-overview": ["/app/workspace-pulse.css?v=phantom-live-20261216-395", "/app/intake-workflows.css?v=phantom-live-20261216-395"],
  "business-assets": ["/app/workspace-files.css?v=phantom-live-20261216-395"],
  "business-templates": ["/app/template-email.css?v=phantom-live-20261216-395"],
  "business-projects": ["/app/workspace-pulse.css?v=phantom-live-20261216-395", "/app/incoming-project-requests.css?v=phantom-live-20261216-395"],
  "business-bookings": ["/app/workspace-pulse.css?v=phantom-live-20261216-395", "/app/project-request-desk.css?v=phantom-live-20261216-395", "/app/project-review.css?v=phantom-live-20261216-395", "/app/project-calendar.css?v=phantom-live-20261216-395"],
  "business-calendar": ["/app/workspace-pulse.css?v=phantom-live-20261216-395"],
  "business-deliverables": ["/app/workspace-pulse.css?v=phantom-live-20261216-395"],
  "business-gear": ["/app/workspace-pulse.css?v=phantom-live-20261216-395", "/app/gear-inventory.css?v=phantom-live-20261216-395"],
  "business-campaigns": ["/app/workspace-pulse.css?v=phantom-live-20261216-395"],
  "business-licensing": ["/app/workspace-pulse.css?v=phantom-live-20261216-395"],
  automation: ["/app/intake-workflows.css?v=phantom-live-20261216-395"],
});

const workspaceStylePromises = new Map();
let workspaceTransitionVersion = 0;
let activeWorkspaceTransition = null;
let recordFocusPageIsCurrent = null;

function loadWorkspaceStyle(workspaceId, href) {
  if (workspaceStylePromises.has(href)) return workspaceStylePromises.get(href);
  const existing = Array.from(document.head.querySelectorAll("link[data-workspace-style]"))
    .find((link) => link.getAttribute("href") === href);
  if (existing?.sheet || existing?.dataset.workspaceStyleState === "ready") {
    existing.dataset.workspaceStyleState = "ready";
    const ready = Promise.resolve(existing);
    workspaceStylePromises.set(href, ready);
    return ready;
  }
  const link = existing || document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.dataset.workspaceStyle = workspaceId;
  link.dataset.workspaceStyleState = "loading";
  const pending = new Promise((resolvePromise, rejectPromise) => {
    const timeout = setTimeout(() => fail(new Error(`Timed out loading ${workspaceId}.`)), 15_000);
    const cleanup = () => {
      clearTimeout(timeout);
      link.removeEventListener("load", ready);
      link.removeEventListener("error", fail);
    };
    const ready = () => {
      cleanup();
      link.dataset.workspaceStyleState = "ready";
      resolvePromise(link);
    };
    const fail = () => {
      cleanup();
      link.dataset.workspaceStyleState = "error";
      workspaceStylePromises.delete(href);
      rejectPromise(new Error(`Could not prepare ${workspaceId}.`));
    };
    link.addEventListener("load", ready, { once: true });
    link.addEventListener("error", fail, { once: true });
    if (!existing) document.head.insertBefore(link, document.querySelector('link[href^="/app/admin-next.css"]'));
  });
  workspaceStylePromises.set(href, pending);
  return pending;
}

function ensureWorkspaceStyles(workspaceId) {
  return Promise.all((WORKSPACE_STYLE_BUNDLES[workspaceId] || []).map((href) => loadWorkspaceStyle(workspaceId, href)));
}

function warmWorkspaceStyles(priorityWorkspace = "") {
  const workspaces = [...new Set([priorityWorkspace, ...Object.keys(WORKSPACE_STYLE_BUNDLES)].filter(Boolean))];
  const warm = () => workspaces.forEach((workspaceId) => { void ensureWorkspaceStyles(workspaceId).catch(() => undefined); });
  if (priorityWorkspace) void ensureWorkspaceStyles(priorityWorkspace).catch(() => undefined);
  if ("requestIdleCallback" in window) window.requestIdleCallback(warm, { timeout: 1200 });
  else setTimeout(warm, 350);
}

function workspaceTransitionHost() {
  return document.querySelector("[data-phantom] .app-main");
}

function cancelWorkspaceTransition() {
  workspaceTransitionVersion += 1;
  recordFocusPageIsCurrent = null;
  if (activeWorkspaceTransition?.timer) clearTimeout(activeWorkspaceTransition.timer);
  activeWorkspaceTransition?.node?.remove();
  workspaceTransitionHost()?.removeAttribute("aria-busy");
  activeWorkspaceTransition = null;
}

const workspaceRenderIdentity = () => JSON.stringify([currentTenantId(), session.token?.() || '', ctx.session?.sessionId || '', ctx.session?.userId || '', ctx.session?.orgRole || '', ctx.session?.role || '']);
function renderWorkspaceRecovery(body, retry) {
  body.innerHTML = '<section class="business-empty workspace-render-recovery" role="alert"><h2>This view could not load.</h2><p>Your saved work is preserved. Retry this view or open another section.</p><button type="button" class="business-button business-button-primary" data-workspace-render-retry>Retry this view</button></section>';
  body.querySelector('[data-workspace-render-retry]')?.addEventListener('click', () => { void retry(); }, { once: true });
}

function showWorkspaceTransition(transition, phase = "loading") {
  if (activeWorkspaceTransition !== transition || transition.version !== workspaceTransitionVersion) return;
  const host = workspaceTransitionHost();
  if (!host) return;
  host.setAttribute("aria-busy", "true");
  if (!transition.node) {
    transition.node = document.createElement("section");
    transition.node.className = "workspace-transition";
    transition.node.dataset.workspaceTransition = transition.workspaceId;
    host.append(transition.node);
  }
  transition.node.classList.toggle("is-error", phase === "error");
  transition.node.setAttribute("role", phase === "error" ? "alert" : "status");
  transition.node.setAttribute("aria-live", phase === "error" ? "assertive" : "polite");
  transition.node.innerHTML = `<div class="workspace-transition-card">
    <div class="workspace-transition-mark" aria-hidden="true"><img src="/app/assets/brand-phantom.png?v=phantom-live-20261216-395" alt=""><i></i><i></i></div>
    <p>${phase === "error" ? "PHANTOM RECOVERY" : "PHANTOM ROUTING"}</p>
    <h2>${phase === "error" ? "This workspace needs another moment." : `Preparing ${esc(transition.title)}`}</h2>
    <span>${phase === "error" ? "Nothing unfinished was shown. Try the transition again." : "Assembling your workspace."}</span>
    ${phase === "error" ? '<button type="button" data-workspace-transition-retry>Try again</button>' : '<div class="workspace-transition-progress" aria-hidden="true"><i></i></div>'}
  </div>`;
  if (phase === "error") {
    const retry = transition.node.querySelector("[data-workspace-transition-retry]");
    retry?.addEventListener("click", () => {
      const action = transition.retry;
      cancelWorkspaceTransition();
      action?.();
    }, { once: true });
    retry?.focus();
  }
}

function beginWorkspaceTransition(workspaceId, title, retry) {
  if (workspaceId !== 'chicagoshots') disposeChicagoShotsStudio();
  const mediaBody = document.querySelector('[data-media-suite-body]');
  if (mediaBody) disposeMediaStudio(mediaBody);
  workspaceContinuity.clear();
  cancelWorkspaceTransition();
  const transition = {
    version: workspaceTransitionVersion,
    workspaceId,
    title,
    retry,
    node: null,
    timer: null,
  };
  activeWorkspaceTransition = transition;
  transition.timer = setTimeout(() => showWorkspaceTransition(transition), 140);
  return transition;
}

function finishWorkspaceTransition(transition) {
  if (activeWorkspaceTransition !== transition || transition.version !== workspaceTransitionVersion) return false;
  if (transition.timer) clearTimeout(transition.timer);
  transition.node?.remove();
  workspaceTransitionHost()?.removeAttribute("aria-busy");
  activeWorkspaceTransition = null;
  return true;
}

function failWorkspaceTransition(transition) {
  if (activeWorkspaceTransition !== transition || transition.version !== workspaceTransitionVersion) return;
  if (transition.timer) clearTimeout(transition.timer);
  showWorkspaceTransition(transition, "error");
}

if (isLocalDevHost()) {
  window.PHANTOM_TEST_RESET_WORKSPACE_STYLE = (workspaceId) => {
    let removed = 0;
    for (const href of WORKSPACE_STYLE_BUNDLES[workspaceId] || []) {
      document.head.querySelectorAll("link[data-workspace-style]").forEach((link) => {
        if (link.getAttribute("href") === href) { link.remove(); removed += 1; }
      });
      workspaceStylePromises.delete(href);
    }
    return removed;
  };
}

const WORKSPACE_PROFILE_STORAGE_KEY = "pf.workspace.profile.v2";
const WORKSPACE_PROFILE_OPTIONS = {
  business: {
    id: "business",
    label: "Business",
    short: "Clients, sales, operations",
    icon: "chart",
  },
  athlete: {
    id: "athlete",
    label: "Athlete",
    short: "Training, recruiting, personal brand",
    icon: "users",
  },
  coach: {
    id: "coach",
    label: "Coach",
    short: "Roster, practice, team follow-up",
    icon: "users",
  },
  sports_management: {
    id: "sports_management",
    label: "Sports management",
    short: "Athletes, sponsors, events",
    icon: "chart",
  },
  creator: {
    id: "creator",
    label: "Creator",
    short: "Media, publishing, offers",
    icon: "media",
  },
  developer: {
    id: "developer",
    label: "Developer",
    short: "Products, code, releases",
    icon: "dev",
  },
  agency: {
    id: "agency",
    label: "Agency",
    short: "Clients, campaigns, delivery",
    icon: "site",
  },
  education: {
    id: "education",
    label: "Education",
    short: "Students, courses, communication",
    icon: "users",
  },
};

function normalizeWorkspaceProfile(value) {
  return Object.prototype.hasOwnProperty.call(WORKSPACE_PROFILE_OPTIONS, value) ? value : "business";
}

function workspaceProfileStorageKey() {
  return `${WORKSPACE_PROFILE_STORAGE_KEY}:${encodeURIComponent(currentTenantId())}`;
}

function storedWorkspaceProfile() {
  try {
    const scoped = localStorage.getItem(workspaceProfileStorageKey());
    const fallback = currentTenantId() === "phantomforce" && !ctx.session?.database ? localStorage.getItem(WORKSPACE_PROFILE_STORAGE_KEY) : null;
    const value = scoped || fallback || ctx.session?.workspaceProfile || "";
    return value ? normalizeWorkspaceProfile(value) : "";
  } catch {
    return normalizeWorkspaceProfile(ctx.session?.workspaceProfile || "business");
  }
}

function activeWorkspaceProfileId() {
  return storedWorkspaceProfile() || "business";
}

function saveWorkspaceProfile(value) {
  const profile = normalizeWorkspaceProfile(value);
  try {
    localStorage.setItem(workspaceProfileStorageKey(), profile);
  } catch {}
  if (ctx.session) ctx.session.workspaceProfile = profile;
  return profile;
}

function workspaceProfileChoices(selected = "business") {
  return Object.values(WORKSPACE_PROFILE_OPTIONS).map((profile) => `
    <label class="workspace-choice ${selected === profile.id ? "is-selected" : ""}">
      <input type="radio" name="workspaceProfile" value="${profile.id}" ${selected === profile.id ? "checked" : ""} />
      <span class="workspace-choice-icon">${svg(profile.icon)}</span>
      <b>${esc(profile.label)}</b>
      <small>${esc(profile.short)}</small>
      <i aria-hidden="true"></i>
    </label>`).join("");
}

const gate = $("[data-gate]");
const phantom = $("[data-phantom]");
const overlayRoot = $("[data-overlay-root]");
const consoleRoot = $("[data-console]");
const dashboardShellHtml = consoleRoot ? consoleRoot.innerHTML : "";
let commandTouchScroll = { x: 0, y: 0 };
let keyboardViewportBound = false;

function updateKeyboardOffset() {
  const vv = window.visualViewport;
  const offset = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
  document.documentElement.style.setProperty("--phantom-keyboard-offset", `${Math.round(offset)}px`);
}

function bindKeyboardViewport() {
  if (keyboardViewportBound || !window.visualViewport) return;
  keyboardViewportBound = true;
  window.visualViewport.addEventListener("resize", updateKeyboardOffset, { passive: true });
  window.visualViewport.addEventListener("scroll", updateKeyboardOffset, { passive: true });
  updateKeyboardOffset();
}

function restoreMobileScroll(x = commandTouchScroll.x, y = commandTouchScroll.y) {
  if (!isMobileView()) return;
  requestAnimationFrame(() => window.scrollTo(x, y));
  setTimeout(() => window.scrollTo(x, y), 90);
}

function focusWithoutScroll(input) {
  if (!input) return;
  const x = window.scrollX;
  const y = window.scrollY;
  try { input.focus({ preventScroll: true }); }
  catch { input.focus(); }
  if (isMobileView()) restoreMobileScroll(x, y);
}

function setCommandFocusState(active) {
  phantom?.classList.toggle("is-command-focused", !!active);
  document.body.classList.toggle("phantom-keyboard-active", !!active);
  if (active) {
    commandTouchScroll = { x: window.scrollX, y: window.scrollY };
    bindKeyboardViewport();
    updateKeyboardOffset();
    [80, 220, 420].forEach((ms) => setTimeout(updateKeyboardOffset, ms));
    if (mobileNavOpen) setMobileNav(false);
  } else {
    document.documentElement.style.setProperty("--phantom-keyboard-offset", "0px");
  }
}

function focusCommandInput(delay = 0) {
  const run = () => {
    const input = $("[data-command-input]");
    setCommandFocusState(true);
    focusWithoutScroll(input);
  };
  if (delay) setTimeout(run, delay);
  else run();
}

/* ---- inline line-icons (stroke = currentColor) ---- */
const I = {
  chat:  `<path d="M3 5h10v7H8l-3 2v-2H3z"/>`,
  grid:  `<path d="M3 3h4v4H3zM9 3h4v4H9zM3 9h4v4H3zM9 9h4v4H9z"/>`,
  media: `<rect x="2.5" y="4" width="11" height="8" rx="1.5"/><path d="M7 6.5l3 1.5-3 1.5z"/>`,
  site:  `<rect x="2.8" y="3.2" width="10.4" height="9.6" rx="1.4"/><path d="M2.8 5.8h10.4M5.2 8.4h2.4M5.2 10.5h5.6"/>`,
  doc:   `<path d="M4 2.5h5l3 3V13.5H4z"/><path d="M9 2.5v3h3"/>`,
  brain: `<path d="M8 3.5c-2 0-3 1-3 2.4 0 .4-.6.6-.6 1.4 0 .7.5 1 .5 1 0 1 .8 2 2 2M8 3.5c2 0 3 1 3 2.4 0 .4.6.6.6 1.4 0 .7-.5 1-.5 1 0 1-.8 2-2 2M8 3.5v7.8"/>`,
  check: `<circle cx="8" cy="8" r="5.2"/><path d="M6 8l1.5 1.5L10.5 6.5"/>`,
  auto:  `<circle cx="5" cy="5" r="1.6"/><circle cx="11" cy="5" r="1.6"/><circle cx="8" cy="11" r="1.6"/><path d="M6.4 5.7l3.2 0M5.6 6.4l1.6 3M10.4 6.4l-1.6 3"/>`,
  chart: `<path d="M3 13V3M3 13h10M6 10.5V7M9 10.5V5M12 10.5V8.5"/>`,
  cog:   `<circle cx="8" cy="8" r="2"/><path d="M8 2.4v1.6M8 12v1.6M2.4 8h1.6M12 8h1.6M4 4l1.1 1.1M10.9 10.9L12 12M12 4l-1.1 1.1M5.1 10.9L4 12"/>`,
  spark: `<path d="M8 2.6l1.4 3.4 3.6.3-2.7 2.4.8 3.5L8 10.8 4.9 12.6l.8-3.5L3 6.7l3.6-.3z"/>`,
  film:  `<rect x="2.5" y="4" width="11" height="8" rx="1"/><path d="M2.5 6.5h11M5.5 4v8M10.5 4v8"/>`,
  shield:`<path d="M8 2.5l4.5 1.6V8c0 3-2 4.7-4.5 5.5C5.5 12.7 3.5 11 3.5 8V4.1z"/>`,
  upload:`<path d="M8 10.5V4M5.5 6L8 3.5 10.5 6M3.5 11.5h9"/>`,
  arrow: `<path d="M3 8h9M9 5l3 3-3 3"/>`,
  clock: `<circle cx="8" cy="8" r="5.2"/><path d="M8 5.2V8l2 1.4"/>`,
  db:    `<ellipse cx="8" cy="4.5" rx="4.5" ry="1.8"/><path d="M3.5 4.5v7c0 1 2 1.8 4.5 1.8s4.5-.8 4.5-1.8v-7"/>`,
  dev:   `<path d="M5.5 5L3 8l2.5 3M10.5 5L13 8l-2.5 3M9 3.5 7 12.5"/>`,
  search:`<circle cx="7" cy="7" r="4"/><path d="M10 10l3.5 3.5"/>`,
  bell:  `<path d="M8 2.5a3.5 3.5 0 0 0-3.5 3.5c0 3-1.2 4-1.2 4h9.4s-1.2-1-1.2-4A3.5 3.5 0 0 0 8 2.5zM6.6 12.5a1.4 1.4 0 0 0 2.8 0"/>`,
  bolt:  `<path d="M8.5 2L4 9h3l-.5 5L11 7H8z"/>`,
  target:`<circle cx="8" cy="8" r="5.4"/><circle cx="8" cy="8" r="2.4"/>`,
  dollar:`<path d="M8 2.6v10.8M10.2 5.1c-.4-.9-1.2-1.3-2.2-1.3-1.3 0-2.3.7-2.3 1.9 0 2.6 4.8 1.3 4.8 4 0 1.3-1.1 2-2.5 2-1.2 0-2.1-.5-2.5-1.5"/>`,
  users: `<circle cx="6" cy="6" r="2.1"/><path d="M2.6 13c0-2 1.5-3.3 3.4-3.3S9.4 11 9.4 13"/><path d="M10.5 4.2a2 2 0 0 1 0 3.9M11 9.9c1.6.2 2.8 1.4 2.8 3.1"/>`,
  book:  `<path d="M3.5 3.5h6a1.5 1.5 0 0 1 1.5 1.5v8H5a1.5 1.5 0 0 1-1.5-1.5z"/><path d="M11 5a1.5 1.5 0 0 1 1.5-1.5H13v8h-2"/>`,
  calendar:`<rect x="2.8" y="3.5" width="10.4" height="9.5" rx="1.2"/><path d="M2.8 6h10.4M5.5 2.4v2M10.5 2.4v2"/>`,
  menu:  `<path d="M3 4.5h10M3 8h10M3 11.5h10"/>`,
};
const svg = (key, cls = "") => `<svg class="ic ${cls}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[key] || ""}</svg>`;

/* ============================ access gate ============================ */
function showGate() {
  gate.hidden = false;
  phantom.hidden = true;
  const card = gate.querySelector(".gate-card");
  if (isLiveAdminHost()) {
    renderInternalAdminAuthLoading(card);
    maybeUpgradeGateToDatabaseLogin(card, { internalAdmin: true, required: true });
    return;
  }

  if (isClientPublicHost()) {
    renderCustomerAuthLoading(card);
    maybeUpgradeGateToDatabaseLogin(card, { required: true });
    return;
  }

  gate.querySelectorAll("[data-enter]").forEach((btn) => {
    btn.onclick = async () => {
      const kind = btn.dataset.enter;
      if (kind === "admin" && isStaticPublicHost()) { redirectToLiveAdmin(); return; }
      if (isLocalDevHost()) {
        try {
          const response = await fetch("/auth/demo-login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId: kind === "admin" ? "admin-jordan" : "client-sports-demo" }),
          });
          const payload = await response.json().catch(() => ({}));
          if (response.ok && payload?.token && payload?.session) {
            ctx.session = {
              role: kind === "admin" ? "admin" : "employee",
              name: kind === "admin" ? "Jordan" : "Team Member",
              label: payload.session.label || "",
              ws: "phantomforce",
              sessionId: payload.session.id,
              canManageAccess: !!payload.session.canManageAccess,
              token: payload.token,
            };
            session.set(ctx.session);
            enterPhantom();
            return;
          }
        } catch {
          // The existing local-only visual session remains available offline.
        }
      }
      ctx.session = kind === "admin"
        ? { role: "admin", name: "Jordan", label: "PhantomForce Owner", ws: "phantomforce", sessionId: "local-admin", canManageAccess: true }
        : { role: "employee", name: "Team Member", ws: "phantomforce" };
      session.set(ctx.session);
      enterPhantom();
    };
  });

  maybeUpgradeGateToDatabaseLogin(card);
}

/* When the backend runs real multi-user auth (database provider), the
   gate becomes an email/password sign-in — accounts, orgs, and roles
   live in Postgres, not in this shell. Checked live, never assumed. */
function renderCustomerAuthLoading(card) {
  card.innerHTML = `
    <p class="gate-kicker">PHANTOMFORCE · ACCOUNT ACCESS</p>
    <h1>Sign in to PhantomForce.</h1>
    <div class="owner-login">
      <p class="gate-note">Checking the account system...</p>
    </div>
    <p class="gate-note">Sign in once. Your account’s roles and memberships determine the workspaces you can open.</p>`;
}

function renderInternalAdminAuthLoading(card, message = "Connecting to the PhantomForce account system...") {
  card.innerHTML = `
    <p class="gate-kicker">PHANTOMFORCE · INTERNAL ACCESS</p>
    <h1>Internal admin sign-in.</h1>
    <div class="owner-login">
      <p class="gate-note">${esc(message)}</p>
    </div>
    <p class="gate-note">Admin opens full Force with platform access. Customer workspaces live on app.phantomforce.online.</p>`;
}

function renderCustomerAuthBlocked(card, message = "Account sign-in is temporarily unavailable.") {
  card.innerHTML = `
    <p class="gate-kicker">PHANTOMFORCE · ACCOUNT ACCESS</p>
    <h1>Workspace sign-in is required.</h1>
    <div class="owner-login">
      <p class="gate-error">${message}</p>
    </div>
    <p class="gate-note">Owner, business and team accounts all sign in at app.phantomforce.online.</p>`;
}

function maybeUpgradeGateToDatabaseLogin(card, options = {}) {
  void import("./account-access-gate.js?v=phantom-live-20261216-395").then(({ mountAccountAccessGate }) => {
    if (!gate.hidden) mountAccountAccessGate({ card, gate, onEnter: enterPhantom, ...options });
  }).catch(() => renderCustomerAuthBlocked(card, "Sign-in could not load. Refresh this page to retry."));
}

/* ============================ sidebar nav ============================ */
const BASE_NAV = [
  { id: "dashboard",  label: "Overview",     icon: "grid",  view: "main" },
  { id: "media",      label: "Media Lab",    icon: "media", ws: "media" },
  { id: "content",    label: "Content Hub",  icon: "spark", ws: "content" },
  { id: "analytics",  label: "Social Analytics", icon: "chart", ws: "analytics" },
  { id: "leads",      label: "CRM", icon: "users", ws: "leads" },
  { id: "comms",      label: "Inbox",        icon: "chat",  ws: "comms" },
  { id: "money",      label: "Quotes & Money", icon: "dollar", ws: "money" },
  { id: "sites",      label: "Sites & Stores", icon: "site", ws: "sites" },
  { id: "phantomai",  label: "PhantomBot",   icon: "chat",  ws: "phantomai", navZone: "bottom" },
  { id: "promptlibrary", label: "Prompt library", icon: "book", ws: "promptlibrary", navZone: "bottom", quiet: true },
  { id: "automation", label: "Automations",  icon: "auto",  ws: "automation", navZone: "bottom" },
  { id: "intelligence", label: "Intel", icon: "chart", ws: "intelligence", navZone: "bottom" },
  { id: "workers",    label: "Workforce",    icon: "users", ws: "workforce", dashboardWidget: true },
  { id: "runtime",    label: "Runtime & Devices", icon: "dev", ws: "runtime", navZone: "bottom" },
  { id: "phantomhunter", label: "Integrations", icon: "shield", ws: "phantomhunter", navZone: "bottom" },
  { id: "audit",      label: "Audit Log",    icon: "grid", ws: "audit", navZone: "bottom" },
  { id: "notifications", label: "Notifications", icon: "chat", ws: "notifications", navZone: "bottom" },
  { id: "planner",    label: "Planner",      icon: "clock", ws: "planner", navZone: "bottom" },
  { id: "memory",     label: "Memory",       icon: "brain", ws: "memory", navZone: "bottom", quiet: true },
  { id: "settings",   label: "Settings",     icon: "cog",   ws: "settings", navZone: "bottom" },
  { id: "adminos",    label: "Admin",        icon: "users", ws: "adminos", adminOnly: true, navZone: "bottom" },
  { id: "developer",  label: "Developer",    icon: "dev",   ws: "developer", ownerOnly: true, navZone: "bottom" },
  { id: "vacation",   label: "Away Mode",    icon: "auto",  ws: "vacation", statusPill: true, navZone: "bottom" },
  { id: "phantomplay", label: "PhantomPlay", icon: "film",  ws: "phantomplay", navZone: "bottom", quiet: true, optionalModule: true },
  { id: "phantomstore", label: "PhantomStore", icon: "spark", ws: "phantomstore", navZone: "bottom", quiet: true },
];
let NAV = customizeNavigation(BASE_NAV, isAdmin() ? "owner" : "client");
let navEntitlements = { loaded: false, features: null, limits: null, entitlements: null };
const FEATURE_BY_NAV_ID = {
  sites: "websites",
  media: "mediaLab",
  automation: "advancedWorkflows",
  workers: "agentRuns",
  intelligence: "competitorIntelligence",
  vacation: "vacationMode",
  phantomplay: "phantomPlay",
};
const PLAN_NAV_WORKFLOWS = {
  free: null,
  starter: null,
  professional: null,
  elite: null,
  enterprise: null,
  internal: null,
  phantom: null,
};
function ownerHasPhantomAccess() {
  return isOwnerOperator() || isAdmin() || isLiveAdminHost();
}
function selectedPlanWorkflowKey() {
  if (ownerHasPhantomAccess()) return "phantom";
  const key = String(navEntitlements.entitlements?.planKey || "starter").toLowerCase();
  if (key === "developer") return "professional";
  if (key === "developer_elite") return "elite";
  return key;
}
function isDeveloperTier() {
  return false;
}
function planAllowsNavItem(item) {
  if (!item) return false;
  if (ownerHasPhantomAccess()) return true;
  if (item.internalOnly) return false;
  const allowed = PLAN_NAV_WORKFLOWS[selectedPlanWorkflowKey()] ?? PLAN_NAV_WORKFLOWS.starter;
  return !allowed || allowed.has(item.id);
}
const PROFILE_NAV_WORKFLOWS = {
  business: new Set(BASE_NAV.map((item) => item.id)),
  athlete: new Set(BASE_NAV.map((item) => item.id)),
  developer: new Set(BASE_NAV.map((item) => item.id)),
  coach: new Set(BASE_NAV.map((item) => item.id)),
  sports_management: new Set(BASE_NAV.map((item) => item.id)),
  agency: new Set(BASE_NAV.map((item) => item.id)),
  education: new Set(BASE_NAV.map((item) => item.id)),
};
function profileAllowsNavItem(item) {
  return businessCanOpenRoute(activeBusinessProfile(), item?.ws || item?.id);
}
function canUseNavItem(item) {
  return canAccessSurface(item) && planAllowsNavItem(item) && profileAllowsNavItem(item);
}
/* MOBILE_NAV remains a complete mirror of the desktop registry so access,
   entitlements, and routing have one source of truth. The phone dock renders
   only the frequent destinations; More summons the complete vertical list. */
const MOBILE_LABEL_OVERRIDES = {
  "business-orders": "Orders",
  "business-production": "Production",
  "business-campaigns": "Campaigns",
  "business-licensing": "Licensing",
  "business-bookings": "Requests",
  "business-deliverables": "Edits",
  "business-projects": "Projects",
  "business-assets": "Assets",
  "business-channels": "Channels",
  "business-templates": "Templates",
  chicagoshots: "Studio",
  dashboard: "Home",
  leads: "CRM",
  "business-crm": "CRM",
  money: "Money",
  sites: "Sites",
  phantomplay: "Play",
  phantomstore: "Store",
  automation: "Auto",
  auditlog: "Audit",
  analytics: "Social",
  intelligence: "Competitor",
  adminos: "Admin",
  vacation: "Away",
  developer: "Developer",
};
const MOBILE_DOCK_IDS = ["dashboard", "media", "content", "analytics", "leads"];
let MOBILE_NAV = NAV.map((n) => ({
  id: n.id,
  label: workspaceNavigationLabel(n, MOBILE_LABEL_OVERRIDES),
  icon: n.icon,
  route: "nav",
  target: n.id,
  adminOnly: n.adminOnly,
  ownerOnly: n.ownerOnly,
  badge: n.badge,
  navZone: n.navZone,
  quiet: n.quiet,
  navDisabled: n.navDisabled,
}));

function navFeatureDisabled(item) {
  return false;
}

function orderedNavItems({ includeDashboardWidgets = false } = {}) {
  return NAV
    .filter(canUseNavItem)
    .filter((item) => item.id !== 'business-channels' || activeBusinessProfile().id !== 'client-chicagoshots')
    /* dashboardWidget entries stay in NAV so navForWorkspace/routing still
       resolve them, but they render as Dashboard quick-widgets instead of
       their own sidebar tab — never as a sidebar or mobile-dock button. */
    .filter((item) => includeDashboardWidgets || !item.dashboardWidget)
    .map((item) => ({ ...item, navDisabled: navFeatureDisabled(item) }))
    /* bottom-zone items always sit after the main list — a workspace
       customization order must never strand a tucked item mid-sidebar */
    .sort((left, right) =>
      (Number(left.navZone === "bottom") - Number(right.navZone === "bottom"))
      || (Number(left.navDisabled) - Number(right.navDisabled)));
}

function mobileItemsFromNav(items = orderedNavItems()) {
  return items.map((n) => ({
    id: n.id,
    label: workspaceNavigationLabel(n, MOBILE_LABEL_OVERRIDES),
    icon: n.icon,
    route: "nav",
    target: n.id,
    adminOnly: n.adminOnly,
    ownerOnly: n.ownerOnly,
    badge: n.badge,
    navZone: n.navZone,
    quiet: n.quiet,
    navDisabled: n.navDisabled,
  }));
}

function refreshCustomizedNavigation() {
  const profile = activeWorkspaceProfileId();
  NAV = BASE_NAV.map((item) => {
    if (profile === "athlete" && item.id === "leads") return { ...item, label: "Athletes" };
    if (profile === "athlete" && item.id === "content") return { ...item, label: "Highlights" };
    if (profile === "developer" && item.id === "sites") return { ...item, label: "Projects" };
    return item;
  });
  NAV = businessNavigation(activeBusinessProfile(), NAV, { operator: isOwnerOperator() });
  NAV = customizeNavigation(NAV, isAdmin() ? "owner" : "client");
  if (currentCustomizationCapabilities().canManageConfiguration && !NAV.some(item => item.id === "customize")) NAV.push({ id: "customize", ws: "customize", label: "Workspace Studio", icon: "cog", navZone: "bottom", adminOnly: true });
  MOBILE_NAV = mobileItemsFromNav();
}

async function refreshNavEntitlements({ rerender = true } = {}) {
  if (!(ctx.session?.database || ctx.session?.localCustomer)) {
    navEntitlements = { loaded: true, features: null, limits: null, entitlements: null };
  } else {
    try {
      const summary = await fetchEntitlementsSummary();
      navEntitlements = {
        loaded: true,
        features: summary?.entitlements?.features || null,
        limits: summary?.entitlements?.limits || null,
        entitlements: summary?.entitlements || null,
      };
    } catch {
      navEntitlements = { loaded: true, features: null, limits: null, entitlements: null };
    }
  }
  MOBILE_NAV = mobileItemsFromNav();
  if (rerender) {
    renderNav();
    renderAccessVersion();
    renderDashboardIntel();
  }
}
let activeNav = "dashboard";
let activePageId = null;
/* The right-hand deck is the launcher. The left-hand rail is a working set:
   destinations only become tabs after somebody opens them. */
const openNavTabs = new Set(["dashboard", "media", "content", "analytics", "leads", "money", "sites"]);
function markNavTabOpen(id) {
  if (NAV.some((item) => item.id === id && canUseNavItem(item))) openNavTabs.add(id);
}
/* which page last played its entrance animation — store-change rerenders
   rebuild the same page's DOM constantly, and replaying the transition on
   every save would make the UI feel broken instead of alive. Only a real
   navigation (key change) re-triggers it. */
let lastEnteredPageKey = null;
let mobileNavOpen = false;
const MOBILE_NAV_FOCUSABLE = [
  'button:not([disabled]):not([aria-hidden="true"])',
  'a[href]:not([aria-hidden="true"])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"]):not([aria-hidden="true"])',
].join(",");

const WORKSPACE_ALIASES = {
  "business-crm": "leads",
  brain: "workforce",
  crm: "leads",
  approvals: "automation",
  riskwatch: "automation",
  protect: "automation",
  memory: "memory",
  analytics: "analytics",
};
const ROUTE_REGISTRY = createRouteRegistry([
  { id: "dashboard", title: "Dashboard", authority: "member" },
  { id: "command-center", title: "Command center", authority: "owner" },
], WORKSPACE_ALIASES);

/* Secondary workspaces still belong to a clear product section. Keeping that
   relationship here makes navigation follow AI routes, cards, deep links, and
   browser history instead of only following direct nav clicks. */
const NAV_PARENT_BY_WORKSPACE = {
  phantom: "dashboard",
  clients: "leads",
  followup: "leads",
  proposals: "money",
  reviews: "money",
  clientsetup: "settings",
  approvals: "automation",
  riskwatch: "automation",
  protect: "automation",
  account: "settings",
  promptlibrary: "phantomai",
  activity: "workers",
  intelligence: "analytics",
};

function workspaceId(id) {
  return internalWorkspaceRoute(ROUTE_REGISTRY.canonicalId(id), activeBusinessProfile());
}

function canManageWorkspace() {
  return isAdmin() || isOwnerOperator() || Boolean(ctx.session?.canManageAccess);
}

function canAccessSurface(surface) {
  if (!businessCanOpenRoute(activeBusinessProfile(), surface?.id || surface?.ws || "")) return false;
  const workspaceStudio = surface?.id === "customize" && (currentCustomizationCapabilities().canManageConfiguration || Boolean(ctx.session?.database && ctx.session.orgId === currentTenantId() && ["owner", "admin"].includes(ctx.session.orgRole)));
  if (surface?.id === "customize" && !workspaceStudio) return false;
  if (surface?.internalOnly && !(isLiveAdminHost() || ctx.session?.canManageAccess || (ctx.session?.database && ctx.session?.isSuperAdmin) || (isLocalDevHost() && isAdmin()))) return false;
  if (surface?.ownerOnly && !isOwnerOperator() && !(surface.id === "developer" && isDeveloperTier())) return false;
  if (surface?.adminOnly && !canManageWorkspace() && !workspaceStudio) return false;
  return true;
}

function navStatusPill(n) {
  if (!n.statusPill) return "";
  if (n.id === "vacation") {
    const cached = cachedVacationStatus();
    if (!cached) return `<em class="nav-pill is-unknown">—</em>`;
    return `<em class="nav-pill ${cached.enabled ? "is-on" : "is-off"}">${cached.enabled ? "ON" : "OFF"}</em>`;
  }
  return "";
}
function renderNav() {
  refreshCustomizedNavigation();
  renderBusinessIdentity();
  const nav = $("[data-nav]");
  const bottomNav = $("[data-nav-bottom]");
  const shell = $("[data-phantom]");
  if (shell) shell.dataset.activeNav = activeNav;
  document.documentElement.dataset.activeNav = activeNav;
  const pending = visible(store.state.approvals).filter((a) => a.status === "pending").length;
  const items = orderedNavItems();
  const mainItems = items.filter((n) => n.navZone !== "bottom");
  const bottomItems = items.filter((n) => n.navZone === "bottom");
  MOBILE_NAV = mobileItemsFromNav(items);
  const itemHtml = (n, launcher = false) => `
    <button class="nav-item ${activeNav === n.id ? "is-active" : ""} ${launcher ? "nav-launcher" : "nav-open-tab"} ${n.quiet ? "nav-item-quiet" : ""} ${n.navDisabled ? "nav-item-disabled" : ""}" data-nav-id="${n.id}" ${activeNav === n.id ? 'aria-current="page"' : ""} ${n.navDisabled ? 'aria-disabled="true" title="Disabled for this plan; the owner can enable it later."' : `title="${launcher ? `Open ${esc(n.label)}` : esc(n.label)}"`}>
      ${svg(n.icon)}
      <span>${n.label}</span>
      ${n.badge && pending ? `<em class="nav-badge">${pending}</em>` : ""}
      ${requestAttentionBadge(n, "nav-badge")}
      ${n.navDisabled ? `<em class="nav-pill is-locked">OFF</em>` : navStatusPill(n)}
    </button>`;
  nav.innerHTML = mainItems.map((item) => itemHtml(item)).join("");
  if (bottomNav) bottomNav.innerHTML = bottomItems.map((item) => itemHtml(item, true)).join("");
  if (osMenuOpen) renderOsMenu();
  renderMobileBottomNav();
}

function mobileNavActive(item) {
  const target = workspaceId(item.target);
  if (item.route === "nav") return activeNav === item.target || (item.target === "dashboard" && !activePageId);
  return activePageId === target || openId === target;
}

function renderMobileBottomNav() {
  const nav = $("[data-mobile-bottom-nav]");
  if (!nav) return;
  const pending = visible(store.state.approvals).filter((a) => a.status === "pending").length;
  MOBILE_NAV = mobileItemsFromNav();
  const dockItems = orderedNavItems().filter((item) => item.navZone !== "bottom").slice(0, 5).map((item) => item.id)
    .map((id) => MOBILE_NAV.find((item) => item.id === id))
    .filter(Boolean);
  const hiddenRouteActive = MOBILE_NAV.some(mobileNavActive) && !dockItems.some(mobileNavActive);
  nav.innerHTML = dockItems.map((item) => `
    <button class="mobile-bottom-item ${mobileNavActive(item) ? "is-active" : ""} ${item.navDisabled ? "is-disabled" : ""}" data-mobile-nav="${esc(item.id)}" type="button" aria-label="${esc(item.label)}" ${mobileNavActive(item) ? 'aria-current="page"' : ""} ${item.navDisabled ? 'aria-disabled="true" title="Disabled for this plan; the owner can enable it later."' : ""}>
      ${svg(item.icon)}
      <span>${esc(item.id === "phantomai" ? "Bot" : item.id === "approvals" ? "Approve" : item.label)}</span>
      ${requestAttentionBadge(item, "mobile-bottom-badge")}
      ${item.badge && pending ? `<em class="mobile-bottom-badge">${pending}</em>` : ""}
    </button>`).join("") + `
    <button class="mobile-bottom-item mobile-bottom-more ${mobileNavOpen || hiddenRouteActive ? "is-active" : ""}" data-mobile-more type="button" aria-haspopup="true" aria-expanded="${mobileNavOpen}" aria-label="${mobileNavOpen ? "Close all sections" : "Open all sections"}">
      ${svg("menu")}
      <span>More</span>
      ${pending ? `<em class="mobile-bottom-badge">${pending}</em>` : ""}
    </button>`;
  paintRequestAttentionBadges();
}

function mobileNavFocusables(sidebar) {
  if (!sidebar) return [];
  return $$(MOBILE_NAV_FOCUSABLE, sidebar).filter((element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== "none"
      && style.visibility !== "hidden"
      && Number(style.opacity || "1") > 0.01
      && rect.width > 1
      && rect.height > 1;
  });
}

function setMobileNav(open, { restoreFocus = false } = {}) {
  const wasOpen = mobileNavOpen;
  mobileNavOpen = !!open;
  const shell = $("[data-phantom]");
  const sidebar = $(".sidebar");
  const appMain = $(".app-main");
  const compact = !!sidebar && window.matchMedia("(max-width: 900px)").matches;
  shell?.classList.toggle("nav-expanded", mobileNavOpen);
  sidebar?.classList.toggle("is-expanded", mobileNavOpen);
  if (compact) {
    sidebar.setAttribute("aria-hidden", String(!mobileNavOpen));
    if (mobileNavOpen) {
      sidebar.setAttribute("role", "dialog");
      sidebar.setAttribute("aria-modal", "true");
      sidebar.setAttribute("tabindex", "-1");
      appMain?.setAttribute("inert", "");
    } else {
      sidebar.removeAttribute("role");
      sidebar.removeAttribute("aria-modal");
      sidebar.removeAttribute("tabindex");
      appMain?.removeAttribute("inert");
    }
  } else {
    sidebar?.removeAttribute("aria-hidden");
    sidebar?.removeAttribute("role");
    sidebar?.removeAttribute("aria-modal");
    sidebar?.removeAttribute("tabindex");
    appMain?.removeAttribute("inert");
  }
  $$('[data-side-toggle], [data-mobile-more]').forEach((toggle) => {
    toggle.setAttribute("aria-expanded", String(mobileNavOpen));
    toggle.setAttribute("aria-label", mobileNavOpen ? "Close all sections" : "Open all sections");
  });
  if (mobileNavOpen) renderPlanMeta();
  renderMobileBottomNav();
  const mobileDock = $("[data-mobile-bottom-nav]");
  if (compact && mobileDock) mobileDock.inert = mobileNavOpen;
  if (mobileNavOpen && !wasOpen) {
    requestAnimationFrame(() => {
      const first = mobileNavFocusables(sidebar)[0] || sidebar;
      focusWithoutScroll(first);
    });
  } else if (!mobileNavOpen && wasOpen && restoreFocus) {
    requestAnimationFrame(() => focusWithoutScroll($("[data-mobile-more]")));
  }
}

// Drawer accessibility follows the same breakpoint as its layout. Closing a
// compact drawer must not leave the desktop navigation aria-hidden or modal.
window.matchMedia("(max-width: 900px)").addEventListener("change", () => setMobileNav(false));

function goNav(id) {
  const home = workspaceHomeId();
  if (home !== "dashboard" && (id === home || id === "dashboard")) return renderWorkspaceHome(true);
  const item = NAV.find((n) => n.id === id);
  if (!item) return;
  if (!canUseNavItem(item)) {
    try { localStorage.setItem("pf.settings.tab.v1", "plan"); } catch {}
    activeNav = "settings";
    renderNav();
    renderWorkspacePage("settings", true);
    speak(`${item.label} is not part of this workspace version. Plan & access is open so you can switch tiers.`, "", "alert");
    return;
  }
  if (navFeatureDisabled(item)) {
    try { localStorage.setItem("pf.settings.tab.v1", "plan"); } catch {}
    activeNav = "settings";
    renderNav();
    renderWorkspacePage("settings", true);
    speak(`${item.label} is not included in this test tier. Plan & access is open so you can switch tiers.`, "", "alert");
    return;
  }
  markNavTabOpen(id);
  activeNav = id;
  renderNav();
  if (id !== "dashboard") {
    const mood = item.id === "approvals" ? { mood: "talking", emotion: "alert" } : { mood: "listening", emotion: "bright" };
    setGhostMood(mood.mood, { emotion: mood.emotion, ms: 1200 });
    stageReact("nav", 640);
  }
  if (item.view === "main") renderDashboardPage(true);
  else if (item.ws) renderWorkspacePage(item.ws, true);
}
window.PHANTOM_GO_NAV = goNav;

function openOperationsMap() {
  if (activePageId) renderDashboardPage(true);
  if (openId === "operations-map") {
    closeOperationsMap();
    return;
  }
  const summary = flowSummary();
  clearOverlayOnly();
  openId = "operations-map";
  document.body.classList.add("overlay-open");
  overlayRoot.innerHTML = `
    <div class="overlay overlay-wide flowmap-overlay" role="dialog" aria-modal="true" aria-label="Operations map">
      <button class="overlay-backdrop" data-map-close aria-label="Close operations map"></button>
      <section class="overlay-panel">
        <header class="overlay-head">
          <div>
            <p class="overlay-kicker">Live operations</p>
            <h2>Operations map</h2>
            <p class="overlay-sub">${esc(summary.text)}</p>
          </div>
          <button class="overlay-x" data-map-close aria-label="Close operations map">✕</button>
        </header>
        <div class="overlay-body mission-map-body mission-map-body-clean">
          <section class="flowmap flowmap-modal is-map-open" aria-label="Live operations map">
            <div class="flow-stage" data-flowmap tabindex="-1"></div>
          </section>
        </div>
      </section>
    </div>`;
  updateOperationsMapControls();
  renderFlowMap();
  const stage = $("[data-flowmap]", overlayRoot);
  if (stage) setTimeout(() => {
    try { stage.focus({ preventScroll: true }); }
    catch { stage.focus(); }
  }, reduceMotion ? 0 : 160);
  setGhostMood("listening", { emotion: "bright", ms: 1200 });
  stageReact("nav", 620);
}
function closeOperationsMap() {
  if (openId !== "operations-map") return;
  clearOverlayOnly();
  updateOperationsMapControls();
  const opener = $("[data-map-open]");
  if (opener) {
    try { opener.focus({ preventScroll: true }); }
    catch { opener.focus(); }
  }
}
function updateOperationsMapControls() {
  const isOpen = openId === "operations-map";
  $$("[data-map-open]").forEach((button) => {
    button.setAttribute("aria-expanded", String(isOpen));
    button.setAttribute("aria-label", isOpen ? "Close operations map" : "Open operations map");
  });
  $$("[data-map-open-label]").forEach((label) => { label.textContent = isOpen ? "Close map" : "Open map"; });
}

function renderFlowCompactSummary() {
  const summary = flowSummary();
  $$("[data-map-open]").forEach((button) => {
    button.dataset.urgent = String(summary.urgent);
    button.title = `${summary.text}. Tap to open the live operations map.`;
  });
  updateOperationsMapControls();
}

/* ============================ topbar ============================ */
let topbarWorkforce = null;
let topbarWorkforceLoading = false;
let topbarWorkforceChecked = false;

function topbarBaselineWorkers() {
  const summary = topbarWorkforce?.summary;
  if (!summary) return null;
  return {
    scheduled: Number(summary.enabled_automation_jobs ?? summary.baseline_workers_online ?? 0),
    attention: Number(summary.automation_jobs_needing_attention ?? 0),
    jobs: Number(summary.tasks_in_window || 0),
  };
}

function topbarFallbackWorkers() {
  return "Unavailable";
}

function orgSwitchOptions() {
  return workspaceOptionMarkup(availableWorkspaces(), currentTenantId(), ctx.session);
}

function renderBusinessIdentity() {
  const profile = activeBusinessProfile();
  renderBusinessBrand(profile, currentTenantId());
  const select = $("[data-business-select]");
  if (select) {
    const options = orgSwitchOptions();
    if (select.innerHTML !== options) select.innerHTML = options;
    select.value = currentTenantId();
    select.disabled = businessSwitchPending;
    select.title = "Switch business or open workspace and account options";
    select.onchange = () => { void switchWorkspace(select.value); };
  }
  const primary = $(".os-primary-nav");
  if (primary) {
    const item = orderedNavItems().find((entry) => entry.id === activeNav);
    const markup = `<span class="enterprise-context-label">Workspace</span><span aria-hidden="true" class="enterprise-context-divider">/</span><strong class="enterprise-context-current" data-enterprise-current>${esc(item?.label || "Workspace")}</strong>`;
    if (primary.innerHTML !== markup) primary.innerHTML = markup;
  }
  $$("[data-command-input], [data-phantomai-chat-input]").forEach((input) => { input.placeholder = profile.assistantPlaceholder; });
}

function renderStatusPills() {
  renderBusinessIdentity();
  const attention = visible(store.state.security).some((s) => s.posture && s.posture !== "clean");
  const workforce = topbarBaselineWorkers();
  const workforceValue = workforce
    ? `${workforce.scheduled} scheduled · ${workforce.attention} attention`
    : (topbarWorkforceChecked ? topbarFallbackWorkers() : "Checking…");
  const pills = [
    { label: "System", value: attention ? "Attention needed" : "Operational", tone: attention ? "warn" : "ok", dot: true },
    { label: "Workforce", value: workforceValue, tone: workforce?.attention ? "warn" : "ok", dot: true, open: "workforce" },
  ];
  $("[data-status-pills]").innerHTML = pills.map((p) => `
    <div class="pill pill-${p.tone} ${p.open ? "pill-link" : ""}" ${p.open ? `data-pill-open="${p.open}" role="button" tabindex="0"` : ""}>
      <span class="pill-k">${p.label}</span>
      <span class="pill-v">${p.dot ? `<i class="dot"></i>` : ""}${p.lock ? `<i class="lock" aria-hidden="true">🔒</i>` : ""}<span class="pill-v-text" title="${esc(p.value)}">${esc(p.value)}</span></span>
    </div>`).join("")
    + (isAdmin() ? `
    <label class="ws-switch" title="${ctx.session?.database ? "Switch active business organization" : "Switch isolated business workspace"}">
      <select data-org-select aria-label="${ctx.session?.database ? "Switch active business organization" : "Switch workspace"}">${orgSwitchOptions()}</select>
    </label>` : "");
  const sel = $("[data-org-select]");
  if (sel) sel.onchange = () => switchWorkspace(sel.value);
  $$("[data-pill-open]").forEach((el) => {
    const go = () => routeWorkspace(el.dataset.pillOpen);
    el.onclick = go;
    el.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } };
  });
  if (!topbarWorkforceChecked && !topbarWorkforceLoading) {
    const tenant = currentTenantId();
    topbarWorkforceLoading = true;
    fetchAgentWorkforceStatus(24).then((result) => {
      if (tenant !== currentTenantId()) return;
      topbarWorkforceLoading = false;
      topbarWorkforceChecked = true;
      if (result.ok) topbarWorkforce = result.workforce;
      renderStatusPills();
    }).catch(() => { if (tenant === currentTenantId()) { topbarWorkforceLoading = false; topbarWorkforceChecked = true; } });
  }
}

let businessSwitchPending = false;
async function switchWorkspace(id) {
  if (businessSwitchPending || !ctx.session) return false;
  if (id === "__workspace_access__") { renderStatusPills(); showWorkspaceAccess(); return false; }
  const database = !!ctx.session.database;
  const authorized = !ctx.session.localCustomer && (database || isAdmin()) && availableWorkspaces().some(workspace => workspace.id === id);
  if (!authorized) {
    renderBusinessIdentity();
    speak("That business is not available for this account.", "", "alert");
    return false;
  }
  if (id === currentTenantId()) return true;
  const originalTenant = currentTenantId(), originalLogin = session.token();
  const originalActor = session.get?.();
  closeWorkspaceAccess();
  businessSwitchPending = true;
  setDatabaseOrganizationSwitching(true);
  window.dispatchEvent(new CustomEvent("pf:business-switch-start"));
  const shell = $("[data-phantom]");
  if (shell) shell.inert = true;
  const curtain = document.createElement("div");
  curtain.className = "business-switch-curtain";
  curtain.setAttribute("role", "status");
  curtain.setAttribute("aria-live", "polite");
  curtain.textContent = "Opening " + (wsName(id) || "your business") + "…";
  document.body.appendChild(curtain);
  try {
    if (database) {
      const result = await switchOrg(id);
      if (!result.ok) throw new Error("That workspace could not be opened. Refresh workspace access and try again.");
    } else if (!setWorkspace(id)) throw new Error("That business is not available for this account.");
    // A document reload destroys singleton caches, streamed AI replies, modal
    // handlers, object URLs and background timers belonging to the former business.
    chatHistory.length = 0;
    const url = new URL(location.href);
    url.hash = "";
    url.searchParams.delete("session");
    url.searchParams.delete("view");
    location.replace(url.toString());
    return true;
  } catch (error) {
    businessSwitchPending = false;
    if (shell) shell.inert = false;
    curtain.remove();
    window.dispatchEvent(new CustomEvent("pf:business-switch-failed"));
    setDatabaseOrganizationSwitching(false);
    // Source controllers deliberately clear private data at switch start. If
    // the switch failed, remount the current route only for that same login.
    // An unforced render also preserves any surviving unsaved form.
    const actor = session.get?.();
    if (ctx.session && originalTenant === currentTenantId() && originalLogin === session.token()
      && actor?.userId === originalActor?.userId && actor?.sessionId === originalActor?.sessionId) renderConsole();
    renderBusinessIdentity();
    speak(error?.message || "The business could not be opened. Your current workspace is still selected.", "", "alert");
    showWorkspaceAccess(false, error?.message || "The workspace could not be opened. Refresh access and retry.");
    return false;
  }
}

let clockTimer = 0;
let accountMenuOpen = false;
let osMenuOpen = false;
function startClock() {
  const paint = () => {
    const now = new Date();
    $("[data-clock-time]").textContent = now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    $("[data-clock-date]").textContent = now.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  };
  paint();
  clearInterval(clockTimer);
  clockTimer = setInterval(paint, 15000);
}

function renderUser() {
  const name = ctx.session?.name || "Phantom";
  const initials = name.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
  $("[data-user-avatar]").textContent = initials || "PF";
  const osInitial = $("[data-os-user-initial]");
  const osName = $("[data-os-user-name]");
  if (osInitial) osInitial.textContent = initials || "PF";
  if (osName) osName.textContent = name;
  const mobileAvatar = $("[data-mobile-user-avatar]");
  if (mobileAvatar) mobileAvatar.textContent = initials || "PF";
  $("[data-user-name]").textContent = name;
  $("[data-user-role]").textContent = isAdmin() ? "Business Manager" : "Team Member";
  const btn = $("[data-user-btn]");
  if (btn) {
    btn.classList.toggle("is-open", accountMenuOpen);
    btn.setAttribute("aria-expanded", accountMenuOpen ? "true" : "false");
    btn.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      accountMenuOpen = !accountMenuOpen;
      renderAccountMenu();
    };
  }
  renderAccountMenu();
  renderOsMenu();
}

function renderOsMenu() {
  const menu = $("[data-os-menu]");
  const btn = $("[data-os-menu-btn]");
  if (!menu) return;
  if (btn) {
    btn.classList.toggle("is-open", osMenuOpen);
    btn.setAttribute("aria-expanded", osMenuOpen ? "true" : "false");
  }
  menu.hidden = !osMenuOpen;
  if (!osMenuOpen) return;
  const items = orderedNavItems({ includeDashboardWidgets: true });
  menu.innerHTML = `
    <div class="os-menu-head">
      <span>${esc(accountInitials(accountOwnerName()))}</span>
      <b>${esc(accountOwnerName())}</b>
      <i>${esc(accountRoleLabel())}</i>
    </div>
    <div class="os-menu-list" role="menu" aria-label="Open PhantomForce section">
      ${items.map((item) => `
        <button class="${activeNav === item.id ? "is-active" : ""}" data-os-menu-nav="${esc(item.id)}" type="button" role="menuitem">
          ${svg(item.icon)}
          <span>${esc(item.label)}</span>
        </button>`).join("")}
    </div>
    <div class="os-menu-actions">
      <button data-user-menu-action="settings" type="button">Settings</button>
      ${canManageWorkspace() ? `<button data-user-menu-action="organization" type="button">Organization &amp; employees</button>` : ""}
      <button data-user-menu-action="account" type="button">Account and access</button>
      <button class="is-danger" data-user-menu-action="signout" type="button">Sign out</button>
    </div>`;
}

async function signOut() {
  window.dispatchEvent(new Event("pf:session-change"));
  workspaceContinuity.clear();
  const databaseSession = !!ctx.session?.database;
  accountMenuOpen = false;
  osMenuOpen = false;
  setMobileNav(false);
  closeOverlay(true);
  closeWorkspaceAccess();
  businessCatalog.clear();
  showWorkspaceAccess.invalidate();
  cancelWorkspaceTransition();
  phantom.hidden = true; gate.hidden = false;
  gate.querySelector(".gate-card").textContent = "Signing out…";
  try {
    if (databaseSession) await databaseLogout();
  } finally {
    session.clear();
    ctx.session = null;
    activePageId = null; activeNav = "dashboard";
    try {
      const url = new URL(location.href);
      url.searchParams.delete("session");
      url.searchParams.delete("view"); url.hash = "";
      location.replace(`${url.pathname}${url.search}`);
    } catch { showGate(); }
  }
}

/* ============================ account + plan ============================ */
const ACCOUNT_PLAN = {
  name: "Elite Plan",
  price: "Best plan",
  renewalOffsetDays: 30,
  paymentState: "Owner billing ready",
  workspaceLimit: "Owner workspace",
};
const ACCOUNT_TIERS = [
  {
    id: "starter",
    name: "Basic",
    price: "Core",
    badge: "Start",
    copy: "The complete foundation for one focused workspace.",
    features: ["PhantomBot", "Media and sites", "Core analytics"],
  },
  {
    id: "professional",
    name: "Pro",
    price: "$2,500/mo",
    badge: "Growth",
    copy: "Operator-grade system for growth: native creative workflow, accounting visibility, and owner controls.",
    features: ["Phantom AI operator", "Native creative workflow", "Accounting-aware ops"],
  },
  {
    id: "elite",
    name: "Elite Plan",
    price: "Custom",
    badge: "Current",
    copy: "The full business operating suite: deeper loop routing, multi-workspace control, automations, and launch support.",
    features: ["Advanced loop routing", "Multi-workspace command", "Business automation planning", "Launch support"],
  },
];
let accountNotice = "";

function accountOwnerName() {
  return ctx.session?.name || (isAdmin() ? "Jordan" : "Owner");
}
function accountInitials(name) {
  const initials = String(name || "PhantomForce").split(/\s+/).map((p) => p[0]).filter(Boolean).slice(0, 2).join("").toUpperCase();
  return initials || "PF";
}
function accountRoleLabel() {
  return isOwnerOperator() ? "Platform owner" : isAdmin() ? "Business Manager" : "Team Member";
}
function accountIdentityLine() {
  return ctx.session?.email || ctx.session?.label || `${accountRoleLabel()} - ${wsName(currentWs())}`;
}
function currentPlanKey() {
  if (ownerHasPhantomAccess()) return "phantom";
  return navEntitlements.entitlements?.planKey || (isAdmin() ? "internal" : "starter");
}
function currentPlanName() {
  return accessVersionCopy().label || ACCOUNT_PLAN.name;
}
function canUsePhantomLoop() {
  return true;
}
function phantomLoopUnavailableMessage() {
  return "Phantom Loop needs a target model picked first — open chat settings to choose one.";
}
const OPERATOR_SETTINGS_KEY = "pf.operator.settings.v1";
function loadConsoleSettingsSnapshot() {
  try {
    return JSON.parse(localStorage.getItem(OPERATOR_SETTINGS_KEY) || "{}") || {};
  } catch {
    return {};
  }
}
function renderConsoleCoreStatus(activeCompanionMode = companionMode()) {
  const settings = loadConsoleSettingsSnapshot();
  const loop = loadPhantomLoop();
  const providerNames = { claude: "Claude CLI", private: "Codex CLI", chatgpt: "ChatGPT Bridge", openrouter: "OpenRouter", local: "Local / Ollama" };
  const selected = Array.isArray(settings.selectedProviders) && settings.selectedProviders.length ? settings.selectedProviders : ["claude", "private", "chatgpt", "openrouter", "local"];
  const brainMode = settings.brainMode === "local"
    ? "Ghost/local"
    : settings.providerMode === "single"
      ? providerNames[settings.provider] || "Single lane"
      : settings.providerMode === "multiple"
        ? `${selected.length} lanes`
        : "Phantom Hybrid";
  const hands = activeCompanionMode === "loop"
    ? "Loop armed"
    : settings.externalActionMode === "owner_rules"
      ? "Autopilot rules"
      : "Termina gated";
  const guard = settings.externalActionMode === "blocked"
    ? "Actions blocked"
    : settings.externalActionMode === "owner_rules"
      ? "Owner rules"
      : "Approval gate";
  return `
    <span><b>Brain</b><i>${esc(brainMode)}</i></span>
    <span><b>Hands</b><i>${esc(hands)}</i></span>
    <span><b>Guard</b><i>${esc(guard)}</i></span>`;
}
function accountRenewalLabel() {
  return new Date(Date.now() + ACCOUNT_PLAN.renewalOffsetDays * 864e5).toLocaleDateString([], { month: "long", day: "numeric", year: "numeric" });
}
function accountStatusMeta() {
  const attention = visible(store.state.security).some((s) => s.posture && s.posture !== "clean");
  return attention
    ? { label: "Attention needed", tone: "error", detail: "One or more systems need owner review before everything is clean." }
    : { label: "Systems online", tone: "online", detail: "PhantomForce systems are online and protected for this workspace." };
}
function renderAccountMenu() {
  const menu = $("[data-user-menu]");
  const btn = $("[data-user-btn]");
  if (!menu) return;
  const owner = accountOwnerName();
  const status = accountStatusMeta();
  const renewal = accountRenewalLabel();
  const planName = currentPlanName();
  if (btn) {
    btn.classList.toggle("is-open", accountMenuOpen);
    btn.setAttribute("aria-expanded", accountMenuOpen ? "true" : "false");
  }
  menu.hidden = !accountMenuOpen;
  if (!accountMenuOpen) return;
  menu.innerHTML = `
    <div class="user-menu-head">
      <span class="user-menu-avatar">${esc(accountInitials(owner))}</span>
      <span>
        <b>${esc(owner)}</b>
        <i>${isAdmin() ? "Business Manager" : "Team Member"}</i>
      </span>
    </div>
    <button class="user-menu-plan" data-user-menu-action="account" type="button">
      <span>
        <i>Current plan</i>
        <b>${esc(planName)}</b>
        <em>Renewal: ${esc(renewal)}</em>
      </span>
      <strong>Manage →</strong>
    </button>
    ${ctx.session?.database && (ctx.session.memberships || []).length ? `
    <div class="user-menu-orgs">
      <i>Business</i>
      ${(ctx.session.memberships || []).map((m) => `
        <button class="user-menu-org ${m.orgId === ctx.session.orgId ? "is-active" : ""}" data-user-menu-org="${esc(m.orgId)}" type="button">
          <b>${esc(m.orgName)}</b><span>${esc(m.role)}</span>
        </button>`).join("")}
    </div>` : ""}
    <div class="user-menu-status is-${status.tone}">
      <span aria-hidden="true"></span>
      <b>${esc(status.label)}</b>
    </div>
    <button class="user-menu-link" data-user-menu-action="settings" type="button">Settings</button>
    ${canManageWorkspace() ? `<button class="user-menu-link" data-user-menu-action="organization" type="button">Organization &amp; employees</button>` : ""}
    ${isOwnerOperator() ? `<button class="user-menu-link" data-user-menu-action="developer" type="button">Developer panel</button>` : ""}
    <button class="user-menu-link" data-user-menu-action="signout" type="button">Sign out</button>`;
  menu.querySelectorAll("[data-user-menu-org]").forEach((btn) => {
    btn.onclick = async () => {
      const orgId = btn.dataset.userMenuOrg;
      if (orgId === ctx.session?.orgId) { accountMenuOpen = false; renderAccountMenu(); return; }
      await switchWorkspace(orgId);
    };
  });
}
/* Database-auth accounts get the REAL plan from the server: assigned plan,
   status, limits, and live usage from the entitlement engine — replacing
   the static local copy. Fetched fresh on every open, never cached-fake. */
async function hydrateLivePlan(body) {
  const mount = body.querySelector("[data-live-plan]");
  if (!mount) return;
  const [me, summary] = await Promise.all([fetchAuthMe(), fetchEntitlementsSummary()]);
  if (!document.body.contains(mount)) return;
  if (ownerHasPhantomAccess()) {
    const chip = body.querySelector(".account-plan-chip");
    if (chip) chip.innerHTML = `<span>Phantom</span><b>owner</b>`;
    mount.innerHTML = `
      <article class="account-card">
        <p class="account-card-k">Hidden owner tier</p>
        <h4>Phantom · owner mode</h4>
        <p>This account is the PhantomForce owner account. It bypasses customer plan restrictions and keeps every module, developer surface, and live-ops control available.</p>
        <div class="account-facts">
          <span><b>access</b>all modules</span>
          <span><b>guardrail</b>approval for risky actions</span>
          <span><b>scope</b>admin + app</span>
        </div>
        <p class="set-note">Phantom is hidden from customer plan catalogs. Customers choose Basic, Pro, or Elite; workspace type is configured separately.</p>
      </article>`;
    return;
  }
  if (!me?.entitlements || !summary) {
    mount.innerHTML = `<p class="set-note">Live plan details are unavailable right now — the server did not answer.</p>`;
    return;
  }
  const ent = summary.entitlements;
  const chip = body.querySelector(".account-plan-chip");
  if (chip) chip.innerHTML = `<span>${esc(ent.planName)}</span><b>${esc(ent.effectiveStatus)}</b>`;
  mount.innerHTML = `
    <article class="account-card">
      <p class="account-card-k">Live plan (server)</p>
      <h4>${esc(ent.planName)} · ${esc(ent.effectiveStatus)}</h4>
      <p>${ent.canWrite ? "Writes enabled for this business." : "This business is view-only until the plan is restored."}${ent.note ? ` Note: ${esc(ent.note)}` : ""}</p>
      <div class="account-facts">
        ${summary.metrics.map((m) => `<span><b>${esc(m.metric.replace(/_/g, " "))}</b>${m.used}/${m.limit}${m.resetAt ? ` · resets ${new Date(m.resetAt).toLocaleDateString()}` : ""}</span>`).join("")}
        <span><b>seats</b>${summary.seats.used}/${summary.seats.limit}</span>
      </div>
      <p class="set-note">Plans are assigned manually by the PhantomForce operator until billing is connected — no self-serve checkout exists yet.</p>
    </article>`;
}

function renderAccountPlan(body) {
  const owner = accountOwnerName();
  const status = accountStatusMeta();
  const renewal = accountRenewalLabel();
  const planName = currentPlanName();
  const planKey = currentPlanKey();
  body.innerHTML = `
    <div class="account-plan">
      ${accountNotice ? `<div class="account-notice">${esc(accountNotice)}</div>` : ""}
      ${ctx.session?.database || ctx.session?.localCustomer ? `<div data-live-plan><p class="set-note">Loading live plan from the server…</p></div>` : ""}
      <section class="account-hero">
        <div class="account-avatar" aria-label="Profile picture">${esc(accountInitials(owner))}</div>
        <div class="account-hero-main">
          <p class="account-kicker">Account profile</p>
          <h3>${esc(owner)}</h3>
          <p class="account-identity">${esc(accountIdentityLine())}</p>
          <p class="account-status account-status-${status.tone}"><span aria-hidden="true"></span>${esc(status.label)}</p>
        </div>
        <div class="account-plan-chip">
          <span>${esc(planName)}</span>
          <b>${esc(ACCOUNT_PLAN.price)}</b>
        </div>
      </section>
      <section class="account-grid">
        <article class="account-card account-current">
          <p class="account-card-k">Current plan</p>
          <h4>${esc(planName)}</h4>
          <p>${esc(status.detail)}</p>
          <div class="account-facts">
            <span><b>Renewal</b>${esc(renewal)}</span>
            <span><b>Billing</b>${esc(ACCOUNT_PLAN.paymentState)}</span>
            <span><b>Access</b>${esc(ACCOUNT_PLAN.workspaceLimit)}</span>
          </div>
        </article>
        <article class="account-card account-payment">
          <p class="account-card-k">Payment options</p>
          <h4>Billing controls</h4>
          <p>Connect payments once, then manage billing activity from this account.</p>
          <div class="account-actions">
            <button class="btn btn-primary" data-open-ws="settings" data-settings-target="media">Connect payments</button>
            <button class="btn" data-account-action="invoice">Request invoice</button>
          </div>
        </article>
      </section>
      <section class="account-section" data-account-security>
        <div class="set-sec-head">
          <div>
            <p class="account-card-k">Account security</p>
            <h3>Two-factor authentication</h3>
          </div>
        </div>
        ${ctx.session?.database ? `
          <div class="account-billing-list">
            <span><b>Username</b><i>${esc(ctx.session.username || ctx.session.email || "Not loaded")}</i></span>
            <span><b>2FA</b><i data-2fa-status>Checking server status…</i></span>
          </div>
          <div class="account-actions" style="margin-top:12px;flex-wrap:wrap">
            <button class="btn btn-primary" data-security-action="setup-2fa">Set up 2FA</button>
            <button class="btn" data-security-action="backup-2fa">Regenerate recovery codes</button>
            <button class="btn" data-security-action="disable-2fa">Disable 2FA</button>
          </div>
          <div class="account-notice" data-security-output hidden></div>
          <form class="owner-login" data-2fa-confirm-form hidden style="margin-top:12px">
            <label><span>Authenticator code</span><input name="code" inputmode="numeric" autocomplete="one-time-code" placeholder="000000" required /></label>
            <button class="btn btn-primary" type="submit">Confirm 2FA</button>
          </form>
        ` : `<p class="set-note">2FA is available when signed into a database-backed account.</p>`}
      </section>
      <section class="account-section">
        <div class="set-sec-head">
          <div>
            <p class="account-card-k">Billing history</p>
            <h3>Invoices and receipts</h3>
          </div>
        </div>
        <div class="account-billing-list">
          <span><b>Status</b><i>No invoices loaded in this local shell.</i></span>
          <span><b>Payment connection</b><i>Choose Connect payments to securely link your provider.</i></span>
          <span><b>Next action</b><i>Connect payments or request an invoice.</i></span>
        </div>
      </section>
      <section class="account-section">
        <div class="set-sec-head">
          <div>
            <p class="account-card-k">Plan tiers</p>
            <h3>Choose the operating level</h3>
          </div>
        </div>
        <div class="account-tiers">
          ${ACCOUNT_TIERS.map((tier) => {
            const current = tier.id === planKey;
            return `
            <article class="account-tier ${current ? "is-current" : ""}">
              <span class="account-tier-badge">${esc(tier.badge)}</span>
              <h4>${esc(tier.name)}</h4>
              <b>${esc(tier.price)}</b>
              <p>${esc(tier.copy)}</p>
              <ul>${tier.features.map((feature) => `<li>${esc(feature)}</li>`).join("")}</ul>
              <button class="btn ${current ? "btn-good" : "btn-primary"}" data-account-action="${current ? "current" : `plan-${tier.id}`}">
                ${current ? "Current plan" : `Request ${esc(tier.name)}`}
              </button>
            </article>`; }).join("")}
        </div>
      </section>
      <section class="account-section account-cancel">
        <div>
          <p class="account-card-k">Cancellation</p>
          <h3>Plan changes stay owner-controlled</h3>
          <p>Cancellation is not automated here. PhantomForce can prepare a cancellation request, keep access through renewal, and wait for manual confirmation.</p>
        </div>
        <button class="btn btn-quiet" data-account-action="cancel">Prepare cancellation request</button>
      </section>
    </div>`;
  body.querySelectorAll("[data-account-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.accountAction || "plan";
      const label = {
        payment: "Payment-method update",
        invoice: "Manual invoice request",
        current: "Current plan review",
        cancel: "Cancellation request",
      }[action] || `${btn.textContent.trim()} request`;
      accountNotice = `${label} prepared for owner review. No billing, cancellation, payment, or access change was executed.`;
      pushActivity("Account", accountNotice);
      store.save();
      renderAccountPlan(body);
    });
  });
  wireAccountSecurity(body);
  if (ctx.session?.database || ctx.session?.localCustomer) hydrateLivePlan(body);
}

async function wireAccountSecurity(body) {
  if (!ctx.session?.database) return;
  const output = body.querySelector("[data-security-output]");
  const status = body.querySelector("[data-2fa-status]");
  const form = body.querySelector("[data-2fa-confirm-form]");
  let pendingSecret = "";
  const show = (msg, isError = false) => {
    if (!output) return;
    output.hidden = false;
    output.textContent = msg;
    output.style.borderColor = isError ? "rgba(255,80,80,.36)" : "";
    output.style.color = isError ? "#ffb7b7" : "";
  };
  const showRecoveryCodes = (codes = []) => {
    if (!output) return;
    output.hidden = false;
    output.style.borderColor = "";
    output.style.color = "";
    output.innerHTML = `<b>Save these recovery codes now. They are shown once.</b><div class="auth-recovery-codes">${codes.map((code) => `<code>${esc(code)}</code>`).join("")}</div><small>Each code works once if you lose your authenticator.</small>`;
  };
  fetchAuthMe().then((me) => {
    if (status) status.textContent = me?.user?.twoFactorEnabled ? "Enabled" : "Not enabled";
  }).catch(() => { if (status) status.textContent = "Unavailable"; });
  body.querySelector("[data-security-action='setup-2fa']")?.addEventListener("click", async () => {
    try {
      const setup = await databaseStart2faSetup();
      pendingSecret = setup.secret;
      show(`Add this secret to Google Authenticator / iOS Passwords, then enter the code below: ${setup.secret}`);
      if (form) form.hidden = false;
    } catch (err) {
      show(err?.message || "2FA setup failed.", true);
    }
  });
  body.querySelector("[data-security-action='disable-2fa']")?.addEventListener("click", async () => {
    const code = prompt("Enter your current authenticator or recovery code to disable 2FA:");
    if (!code) return;
    try {
      await databaseDisable2fa(code);
      show("2FA disabled.");
      if (status) status.textContent = "Not enabled";
    } catch (err) {
      show(err?.message || "Could not disable 2FA.", true);
    }
  });
  body.querySelector("[data-security-action='backup-2fa']")?.addEventListener("click", async () => {
    const code = prompt("Enter your current authenticator code to regenerate recovery codes:");
    if (!code) return;
    try {
      const result = await databaseRegenerate2faBackupCodes(code);
      showRecoveryCodes(result.backupCodes || []);
    } catch (err) {
      show(err?.message || "Could not regenerate recovery codes.", true);
    }
  });
  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const code = new FormData(form).get("code");
    try {
      const result = await databaseConfirm2fa(String(code || ""));
      showRecoveryCodes(result.backupCodes || []);
      if (status) status.textContent = "Enabled";
      form.hidden = true;
      pendingSecret = "";
    } catch (err) {
      show(err?.message || "Invalid 2FA code.", true);
    }
  });
}

/* ============================ hero + command deck ============================ */
const MODES = {
  ask:     { label: "Ask",     icon: "chat",  placeholder: "Ask PhantomForce anything…", prefix: "" },
  write:   { label: "Write",   icon: "doc",   placeholder: "Write a proposal, a caption, a follow-up…", prefix: "Draft " },
  image:   { label: "Image",   icon: "spark", placeholder: "Describe an image to create…", prefix: "Create an image for " },
  video:   { label: "Video",   icon: "film",  placeholder: "Describe a video to produce…", prefix: "Create a video for " },
  website: { label: "Website", icon: "grid",  placeholder: "Describe a page or site to build…", prefix: "Build a website for " },
  admin:   { label: "Ops",     icon: "cog",   placeholder: "", open: "adminos" },
};
let activeMode = "ask";
const POSE_VERSION = "phantom-live-20261218-397";
let phantom3d = null;
let phantomBootSettled = false;
let stageReactionTimer = 0;
let stageReactionKind = "";
let emotePoseTimer = 0;
let transientPoseKey = "";
const MODE_POSES = {
  ask: {
    src: "/app/assets/poses/chin.webp",
    caption: "Listening",
    alt: "Phantom listening",
  },
  write: {
    src: "/app/assets/poses/point.webp",
    caption: "Drafting",
    alt: "Phantom writing",
  },
  image: {
    src: "/app/assets/poses/conjure.webp",
    caption: "Conjuring",
    alt: "Phantom creating an image",
  },
  video: {
    src: "/app/assets/poses/present.webp",
    caption: "Directing video",
    alt: "Phantom directing a video",
  },
  website: {
    src: "/app/assets/poses/scheme.webp",
    caption: "Building pages",
    alt: "Phantom building a website",
  },
  admin: {
    src: "/app/assets/poses/assert.webp",
    caption: "Control",
    alt: "Phantom in admin control mode",
  },
};
const EMOTE_POSES = {
  listen: {
    src: "/app/assets/poses/chin.webp",
    caption: "Listening",
    alt: "Phantom leaning in to listen",
    pose: "listen",
  },
  think: {
    src: "/app/assets/poses/scheme.webp",
    caption: "Thinking",
    alt: "Phantom thinking through the request",
    pose: "think",
  },
  typing: {
    src: "/app/assets/poses/point.webp",
    caption: "Reading",
    alt: "Phantom tracking your typed request",
    pose: "typing",
  },
  talk: {
    src: "/app/assets/poses/coy.webp",
    caption: "Answering",
    alt: "Phantom answering",
    pose: "talk",
  },
  answer: {
    src: "/app/assets/poses/assert.webp",
    caption: "Got it",
    alt: "Phantom found the answer",
    pose: "answer",
  },
  alert: {
    src: "/app/assets/poses/cross.webp",
    caption: "Heads up",
    alt: "Phantom warning about something important",
    pose: "alert",
  },
  happy: {
    src: "/app/assets/poses/welcome.webp",
    caption: "Ready",
    alt: "Phantom ready to help",
    pose: "happy",
  },
};
const MODE_REACTIONS = {
  ask:     { mood: "listening", emotion: "calm", caption: "Listening" },
  write:   { mood: "thinking",  emotion: "bright", caption: "Writing" },
  image:   { mood: "thinking",  emotion: "excited", caption: "Conjuring" },
  video:   { mood: "thinking",  emotion: "bright", caption: "Directing" },
  website: { mood: "thinking",  emotion: "calm", caption: "Building" },
  admin:   { mood: "talking",   emotion: "alert", caption: "Operator mode" },
};

function poseUrl(src) {
  return `${src}?v=${POSE_VERSION}`;
}

function reactionForMode(id = activeMode) {
  return MODE_REACTIONS[id] || MODE_REACTIONS.ask;
}

/* mode named by THIS text only — null when the message carries no lane
   keyword, so a sticky chip can never rewrite an unrelated question */
function modeNamedInText(text = "") {
  const s = text.toLowerCase();
  if (/\b(video|reel|clip|shoot|phantomcut|render)\b/.test(s)) return "video";
  if (/\b(image|photo|picture|graphic|creative|thumbnail|visual)\b/.test(s)) return "image";
  if (/\b(site|website|page|landing|store|checkout|web)\b/.test(s)) return "website";
  if (/\b(write|draft|proposal|quote|caption|email|follow.?up|copy)\b/.test(s)) return "write";
  if (/\b(admin|system|approval|protect|security|scan|worker|settings)\b/.test(s)) return "admin";
  return null;
}
function inferModeFromText(text = "") {
  return modeNamedInText(text) || activeMode;
}
function looksLikeQuestion(text = "") {
  return /\?\s*$/.test(text.trim()) || /^(what|why|how|when|where|who|which|is|are|was|were|can|could|should|would|do|does|did|will)\b/i.test(text.trim());
}

function stageCaptionText(mood = ghostMood, emotion = ghostEmotion) {
  if (transientPoseKey && EMOTE_POSES[transientPoseKey]?.caption) return EMOTE_POSES[transientPoseKey].caption;
  const mode = reactionForMode(activeMode);
  if (mood === "thinking") {
    if (activeMode === "write") return "Drafting";
    if (activeMode === "image") return "Conjuring";
    if (activeMode === "video") return "Directing";
    if (activeMode === "website") return "Building";
    return "Thinking";
  }
  if (mood === "talking") return emotion === "alert" ? "Heads up" : "Answering";
  if (mood === "listening") return "Listening";
  return mode.caption;
}

function applyStagePose(pose, poseId, cssPose = poseId) {
  const stage = $("[data-mode-stage]");
  const img = $("[data-mode-pose]");
  if (!stage || !img || !pose) return;
  phantom?.classList.add("has-mode-poses");
  const nextSrc = poseUrl(pose.src);
  const assetChanged = stage.dataset.poseAsset !== poseId || img.getAttribute("src") !== nextSrc;
  if (stage.dataset.pose !== cssPose) stage.dataset.pose = cssPose;
  if (stage.dataset.poseAsset !== poseId) stage.dataset.poseAsset = poseId;
  if (assetChanged) {
    stage.classList.remove("is-swapping");
    void stage.offsetWidth;
    stage.classList.add("is-swapping");
    clearTimeout(renderModePose.swapTimer);
    renderModePose.swapTimer = setTimeout(() => stage.classList.remove("is-swapping"), 420);
    img.setAttribute("src", nextSrc);
    if (phantom3d) phantom3d.setPose({ ...pose, id: poseId, src: nextSrc });
  }
  img.setAttribute("alt", pose.alt || "PhantomForce AI character");
  const caption = $("[data-mode-caption]");
  if (caption) caption.textContent = stageCaptionText(typeof ghostMood === "string" ? ghostMood : "idle", typeof ghostEmotion === "string" ? ghostEmotion : "calm");
}

function renderEmotePose(key, ms = 900) {
  const pose = EMOTE_POSES[key];
  if (!pose) return;
  transientPoseKey = key;
  applyStagePose(pose, `${activeMode}-${key}`, pose.pose || key);
  clearTimeout(emotePoseTimer);
  emotePoseTimer = setTimeout(() => {
    if (transientPoseKey === key) {
      transientPoseKey = "";
      renderModePose(activeMode);
    }
  }, Math.max(300, ms));
}

function stageReact(kind = "pulse", ms = 700) {
  const stage = $("[data-mode-stage]");
  if (!stage || reduceMotion) return;
  const sameActiveReaction = (
    stageReactionKind === kind &&
    stage.dataset.reaction === kind &&
    stage.classList.contains("is-reacting")
  );
  if (!sameActiveReaction) {
    stageReactionKind = kind;
    if (stage.dataset.reaction !== kind) stage.dataset.reaction = kind;
    stage.classList.remove("is-reacting");
    void stage.offsetWidth;
    stage.classList.add("is-reacting");
    const emote = {
      listen: "listen",
      think: "think",
      typing: "typing",
      answer: "answer",
      nav: "happy",
    }[kind] || (MODE_POSES[kind] ? "" : "");
    if (emote) renderEmotePose(emote, ms + 220);
    if (phantom3d?.burst) phantom3d.burst(kind, ms);
  }
  clearTimeout(stageReactionTimer);
  stageReactionTimer = setTimeout(() => {
    stage.classList.remove("is-reacting");
    if (stage.dataset.reaction === kind) {
      delete stage.dataset.reaction;
      if (stageReactionKind === kind) stageReactionKind = "";
    }
  }, ms);
}

function syncPoseMood(mood = "idle", emotion = "calm") {
  const stage = $("[data-mode-stage]");
  if (stage) {
    stage.dataset.mood = mood;
    stage.dataset.emotion = emotion;
  }
  const caption = $("[data-mode-caption]");
  if (caption) caption.textContent = stageCaptionText(mood, emotion);
  if (phantom) {
    phantom.dataset.phantomMood = mood;
    phantom.dataset.phantomEmotion = emotion;
  }
  if (phantom3d) phantom3d.setMood(mood, emotion);
}

function renderModePose(id = activeMode) {
  const pose = MODE_POSES[id] || MODE_POSES.ask;
  const poseId = MODE_POSES[id] ? id : "ask";
  if (!transientPoseKey) applyStagePose(pose, poseId, poseId);
  syncPoseMood(typeof ghostMood === "string" ? ghostMood : "idle", typeof ghostEmotion === "string" ? ghostEmotion : "calm");
}

function renderChips() {
  const wrap = $("[data-cmd-chips]");
  if (!wrap) return;
  wrap.innerHTML = Object.entries(MODES).map(([id, m]) => `
    <button class="cmd-chip ${activeMode === id ? "is-active" : ""}" data-mode="${id}" aria-pressed="${activeMode === id ? "true" : "false"}" title="${esc(m.label)} mode">
      ${svg(m.icon)}<span>${m.label}</span>
    </button>`).join("");
}

function setMode(id) {
  const m = MODES[id];
  if (!m) return;
  const alreadyActive = activeMode === id;
  activeMode = id;
  if (!alreadyActive) {
    renderChips();
    renderModePose(id);
    const reaction = reactionForMode(id);
    setGhostMood(reaction.mood, { emotion: reaction.emotion, ms: id === "ask" ? 1800 : 1400 });
    stageReact(id, 760);
  }
  if (m.open) { routeWorkspace(m.open); return; }
  const input = $("[data-command-input]");
  if (input) {
    input.placeholder = m.placeholder;
    focusWithoutScroll(input);
  }
}

function renderHero() {
  const rawName = (ctx.session?.name || "Operator").split(/\s+/)[0];
  const name = /^customer$/i.test(rawName) || /^there$/i.test(rawName) ? "Operator" : rawName;
  const heroName = $("[data-hero-name]");
  if (heroName) heroName.textContent = name === "there" ? "handling?" : `handling, ${name}?`;
}

function renderDashboardBrief() {
  const title = $("[data-dashboard-brief-title]");
  const status = $("[data-dashboard-brief-status]");
  const metrics = $("[data-dashboard-brief-metrics]");
  if (!title || !status || !metrics) return;
  const rawName = (ctx.session?.name || "Operator").split(/\s+/)[0];
  const name = /^customer$/i.test(rawName) || /^there$/i.test(rawName) ? "Operator" : rawName;
  const leads = visible(store.state.leads || []);
  const approvals = visible(store.state.approvals || []).filter((item) => item.status === "pending");
  const accounting = moneyView();
  const marketing = marketingContentSnapshot();
  const socialChannels = connectedSocialCount();
  const openLeads = leads.filter((lead) => !["won", "lost"].includes(lead.status));
  const profile = activeBusinessProfile();
  const kicker = title.parentElement?.querySelector(".dashboard-brief-kicker");
  if (kicker) kicker.textContent = `${profile.name} · Command center`;
  let desk = title.parentElement?.querySelector("[data-business-desk-entry]");
  if (!desk && title.parentElement) {
    desk = document.createElement("button");
    desk.type = "button";
    desk.className = "business-button dashboard-business-desk";
    desk.dataset.businessDeskEntry = "";
    desk.dataset.openWs = "business-overview";
    title.parentElement.append(desk);
  }
  if (desk) {
    desk.dataset.openWs = profile.homeRoute || "business-overview";
    desk.textContent = profile.id === "occasionally-odd" ? "Open workroom →" : profile.id === "client-chicagoshots" ? "Open studio desk →" : "Open project desk →";
  }
  title.textContent = `${greeting()}, ${name}`;
  status.textContent = marketing.assets || marketing.drafts || socialChannels || openLeads.length
    ? `${marketing.assets} media asset${marketing.assets === 1 ? "" : "s"}, ${marketing.drafts} publishing draft${marketing.drafts === 1 ? "" : "s"}, and ${openLeads.length} open lead${openLeads.length === 1 ? "" : "s"} are in the growth engine.${approvals.length ? ` ${approvals.length} item${approvals.length === 1 ? "" : "s"} await approval.` : ""}`
    : "Review media, drafts, and leads as work comes in.";
  const snapshot = [
    { label: "Media library", value: String(marketing.assets), detail: "usable creative assets", open: "media" },
    { label: "Content queue", value: String(marketing.drafts), detail: "publishing drafts", open: "content" },
    { label: "Social channels", value: String(socialChannels), detail: socialChannels ? "connected accounts" : "connect analytics", open: "analytics" },
    {
      label: "Relationships",
      value: String(openLeads.length),
      detail: "open leads · not booked revenue",
      open: "leads",
    },
  ];
  metrics.innerHTML = snapshot.map((item) => `
    <button class="dashboard-brief-metric" type="button" data-open-ws="${item.open}">
      <span>${esc(item.label)}</span><b>${esc(item.value)}</b><i>${esc(item.detail)}</i>
    </button>`).join("");
}

function accessVersionCopy() {
  if (ownerHasPhantomAccess()) {
    return { label: "Phantom", detail: "Owner mode · all modules · safe self-editing", tone: "active" };
  }
  const ent = navEntitlements.entitlements;
  if (ent) {
    const key = String(ent.planKey || "").toLowerCase();
    const label = key === "developer_elite"
      ? "Elite"
      : key === "developer"
        ? "Pro"
        : key === "free"
          ? "Basic"
          : ent.planName || ent.planKey || "Selected tier";
    const included = [
      ent.canWrite === false ? "view-only" : "write access",
      ent.features?.modelTier === "advanced" ? "advanced model" : "standard model",
      ent.features?.advancedWorkflows ? "automations" : "",
      ent.features?.competitorIntelligence ? "customer intel" : "",
    ].filter(Boolean);
    return {
      label,
      detail: included.join(" · ") || (ent.effectiveStatus || "active"),
      tone: ent.canWrite === false ? "limited" : "active",
    };
  }
  return { label: "Workspace Access", detail: navEntitlements.loaded ? "Plan details unavailable" : "Reading plan access", tone: "limited" };
}

function renderAccessVersion() {
  const root = $("[data-os-access-version]");
  if (!root) return;
  const name = $("[data-access-version-name]", root);
  const detail = $("[data-access-version-detail]", root);
  const copy = accessVersionCopy();
  root.dataset.tone = copy.tone;
  if (name) name.textContent = copy.label;
  if (detail) detail.textContent = copy.detail;
}

function connectedSocialCount() {
  try {
    const raw = JSON.parse(workspaceStorageGetItem("pf.social.accounts.v1") || "[]") || [];
    return Object.values(raw).filter((account) => {
      const status = String(account?.officialConnectState || account?.connectionStatus || "").toLowerCase();
      const mode = String(account?.connectMode || "").toLowerCase();
      return ["connected", "limited_permissions"].includes(status)
        || (!status && ["live-api", "oauth-connected"].includes(mode));
    }).length;
  } catch {
    return 0;
  }
}

function marketingContentSnapshot() {
  const readList = (key, nested = "") => {
    try {
      const raw = JSON.parse(workspaceStorageGetItem(key) || (nested ? "{}" : "[]"));
      const rows = nested ? raw?.[nested] : raw;
      return Array.isArray(rows) ? rows.filter(Boolean) : [];
    } catch {
      return [];
    }
  };
  return {
    assets: readList("pf.contenthub.assets.v1", "assets").length,
    drafts: readList("pf.contenthub.publish.drafts.v1").length,
  };
}

function shortDate(iso) {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "";
}

function opportunityCard() {
  const pulse = cachedOrganizationPulse();
  const growth = pulse?.managedGrowth;
  const openLeads = visible(store.state.leads || []).filter((lead) => !["won", "lost"].includes(lead.status)).length;
  if (!growth?.available) {
    return { label: "New opportunities", value: openLeads ? `${openLeads} tracked leads` : "No signal yet", detail: openLeads ? "Prospects to qualify · not booked revenue" : "Add a prospect in Relationships to build your pipeline", open: "leads", tone: "idle" };
  }
  const proposalAction = growth.nextActions?.find((action) => action.surface === "proposals");
  if (growth.proposalPipeline > 0) {
    return {
      label: "New opportunities",
      value: `${growth.proposalPipeline} in proposal`,
      detail: proposalAction?.title || "Open proposals · not confirmed bookings",
      open: "proposals",
      tone: "good",
    };
  }
  if (growth.wonValue > 0) {
    return { label: "New opportunities", value: signedMoney(growth.wonValue), detail: "Won this period — nothing new in proposal right now", open: "leads", tone: "good" };
  }
  if (growth.followUpsDue > 0) {
    return { label: "New opportunities", value: `${growth.followUpsDue} follow-up${growth.followUpsDue === 1 ? "" : "s"} due`, detail: "No new proposals yet — these leads are waiting on you", open: "leads", tone: "warn" };
  }
  return { label: "New opportunities", value: openLeads ? `${openLeads} tracked leads` : "No leads yet", detail: "No open proposals · qualify prospects in Relationships", open: "leads", tone: "idle" };
}

function followUpsCard() {
  const growth = cachedOrganizationPulse()?.managedGrowth;
  if (!growth?.available || !Number.isSafeInteger(growth.followUpsDue) || growth.followUpsDue < 0) {
    return { label: "Client follow-ups", value: "Not checked", detail: "Open CRM to review client conversations and next steps", open: "leads", tone: "idle" };
  }
  const count = growth.followUpsDue;
  return { label: "Client follow-ups", value: count ? `${count} due` : "None due", detail: "Latest saved CRM summary. Review the next steps with your clients", open: "leads", tone: count ? "warn" : "idle" };
}

function interactionsCard() {
  if (activeBusinessProfile().id === "client-chicagoshots") {
    return { label: "Social engagement", value: "Open Analytics", detail: "View ChicagoShots channel reports in Metricool", open: "analytics", tone: "idle" };
  }
  const socialCount = connectedSocialCount();
  if (!socialCount) {
    return { label: "Social engagement", value: "Open Analytics", detail: "Check channel reports and account status", open: "analytics", tone: "idle" };
  }
  return { label: "Social engagement", value: `${socialCount} saved account${socialCount === 1 ? "" : "s"}`, detail: "View Analytics for engagement reports", open: "analytics", tone: "idle" };
}

function contentMomentumCard() {
  const content = marketingContentSnapshot();
  if (!content.assets && !content.drafts) {
    return { label: "Content engine", value: "Ready to build", detail: "Bring media into the library and create the first campaign", open: "media", tone: "idle" };
  }
  return {
    label: "Content engine",
    value: `${content.assets} asset${content.assets === 1 ? "" : "s"}`,
    detail: `${content.drafts} publishing draft${content.drafts === 1 ? "" : "s"} in the queue`,
    open: "content",
    tone: content.drafts ? "good" : "idle",
  };
}

function renderDashboardIntel() {
  const host = $("[data-dashboard-intel]");
  if (!host) return;
  const cards = [interactionsCard(), contentMomentumCard(), opportunityCard(), followUpsCard()];
  host.innerHTML = `
    <div class="dashboard-intel-head">
      <span>Marketing signals</span>
      <b>What's growing right now</b>
    </div>
    <div class="dashboard-intel-grid">
      ${cards.map((card) => `
        <button class="dashboard-intel-card is-${card.tone}" type="button" data-open-ws="${esc(card.open)}">
          <span>${esc(card.label)}</span>
          <b>${esc(card.value)}</b>
          <i>${esc(card.detail)}</i>
        </button>`).join("")}
    </div>`;
}

/* One scope-bound work queue. Only authoritative execution and receipts are shown. */
let enterpriseWorkQueue = null;
let enterpriseWorkQueueHost = null;
let enterpriseWorkQueueTenant = null;
let enterpriseWorkQueueIdentity = null;
let plannerWorkQueue = null;
function destroyPlannerWorkQueue() {
  plannerWorkQueue?.destroy?.(); plannerWorkQueue = null;
}
function destroyEnterpriseWorkQueue() {
  enterpriseWorkQueue?.destroy();
  enterpriseWorkQueue = null;
  enterpriseWorkQueueHost = null;
  enterpriseWorkQueueTenant = null;
  enterpriseWorkQueueIdentity = null;
}
function focusEnterpriseOrdinaryTask(controller, page) {
  if (page !== 'phantomai') return;
  const focus = ordinaryTaskFocus.take();
  if (focus?.isCurrent() && typeof controller?.focusTask === 'function') {
    activatePhantomAiTab('activity');
    void controller.focusTask({ taskId: focus.taskId, expectedRevision: focus.expectedRevision }, { isCurrent: focus.isCurrent });
  }
}
function mountEnterpriseWorkQueue(host, page = null) {
  if (!host) return null;
  if (enterpriseWorkQueueHost === host && enterpriseWorkQueueTenant === currentTenantId() && enterpriseWorkQueueIdentity === ctx.session) { focusEnterpriseOrdinaryTask(enterpriseWorkQueue, page); return enterpriseWorkQueue; }
  destroyEnterpriseWorkQueue();
  const tenantId = currentTenantId(), identity = ctx.session;
  enterpriseWorkQueueHost = host;
  enterpriseWorkQueueTenant = tenantId;
  enterpriseWorkQueueIdentity = identity;
  enterpriseWorkQueue = mountWorkforceQueue(host, {
    tenantId, getTenant: currentTenantId, getToken: () => session.token(),
    getSessionId: () => ctx.session?.sessionId || '', getIdentity: () => ctx.session,
    isActive: () => host.isConnected && !businessSwitchPending && ctx.session === identity && activePageId === page,
    canManage: () => Boolean(ctx.session?.database && ctx.session.orgId === tenantId && ['owner', 'admin'].includes(ctx.session.orgRole)),
    onOpenWorkflow: ref => navigateBusinessWorkflow(ref),
    onOpenTask: ref => navigateOrdinaryTask(ref),
    onNavigate: route => routeWorkspace(route),
  });
  focusEnterpriseOrdinaryTask(enterpriseWorkQueue, page);
  return enterpriseWorkQueue;
}
for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) window.addEventListener(event, () => { destroyEnterpriseWorkQueue(); destroyPlannerWorkQueue(); });
function renderWorkforceHeartbeat() {
  return mountEnterpriseWorkQueue($('[data-workforce-heartbeat]'));
}
async function fetchWorkforceHeartbeat(force = false) {
  if (force) return enterpriseWorkQueue?.refresh();
  return null;
}

/* ============================ decision cards ============================ */
/* Decision Cards are the owner-state layer over the server's cross-department
   Signal feed (/phantom-ai/decisions). Server truth only: on fetch failure we
   render nothing — never a fake card, never an optimistic count. Approve and
   Modify create a verified internal follow-up task and may then navigate to
   the recommended surface. Nothing external executes from this deck. */
let decisionFeed = null;
let decisionFeedTenant = "";
let decisionFeedAt = 0;
let decisionFeedInFlight = null;
let decisionBusyId = "";
let decisionFeedScope = null, decisionReadScope = null, decisionBusyScope = null;
for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) window.addEventListener(event, () => {
  decisionFeed = null; decisionFeedTenant = ''; decisionFeedAt = 0; decisionFeedInFlight = null; decisionReadScope = decisionFeedScope = decisionBusyScope = null; decisionBusyId = ''; renderDecisions();
});

async function fetchDecisions(force = false) {
  const tenant = currentTenantId();
  if (!force && decisionFeed && decisionFeedScope?.() && decisionFeedTenant === tenant && Date.now() - decisionFeedAt < 60000) return decisionFeed;
  if (decisionFeedInFlight && decisionReadScope?.()) return decisionFeedInFlight;
  const isCurrent = captureCommandScope(); decisionReadScope = isCurrent;
  decisionFeedInFlight = (async () => {
    const token = session.token();
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const r = await fetch(`/phantom-ai/decisions?tenant_id=${encodeURIComponent(tenant)}`, { headers, signal: ctrl.signal });
      const d = await r.json().catch(() => null);
      if (isCurrent() && r.ok && d?.ok && d.tenantId === tenant) { decisionFeed = d; decisionFeedTenant = tenant; decisionFeedAt = Date.now(); decisionFeedScope = isCurrent; }
    } catch { /* keep last known feed; never invent cards */ }
    finally { clearTimeout(timer); if (decisionReadScope === isCurrent) { decisionFeedInFlight = null; decisionReadScope = null; } }
    return isCurrent() && decisionFeedScope?.() ? decisionFeed : null;
  })();
  return decisionFeedInFlight;
}

const DECISION_DEPT_ICON = {
  Growth: "chart", Creative: "spark", Operations: "check", "Client Care": "users",
  Finance: "dollar", Intelligence: "shield", Technology: "bolt",
};

function curtainDecisionText(value, fallback = "") {
  const text = String(value || fallback).trim();
  if (/platform automation failing|automation failing/i.test(text)) return "Workflow needs attention";
  if (/^open automations?$/i.test(text)) return "Review workflow";
  if (/^open clientsetup$/i.test(text)) return "Finish setup";
  return text
    .replace(/\b(?:https?|wss?):\/\/(?:127\.0\.0\.1|localhost|\[?::1\]?)(?::\d+)?(?:\/[^\s),;]*)?/gi, "the local service")
    .replace(/\bbackend\b/gi, "workspace service")
    .replace(/\bprovider\b/gi, "service")
    .replace(/\bOAuth\b/gi, "account connection")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function renderDecisions() {
  const deck = $("[data-decisions]");
  if (!deck) return;
  const feed = decisionFeed && decisionFeedScope?.() && decisionFeedTenant === currentTenantId() ? decisionFeed : null;
  const open = feed?.open || [];
  if (!open.length) { deck.hidden = true; deck.innerHTML = ""; return; }
  deck.hidden = false;
  deck.innerHTML = `
    <div class="decision-head">
      <h2>Decision queue</h2>
      <span class="decision-count">${open.length}</span>
      <i>Approve, adjust, or dismiss. Full context lives in Approvals.</i>
      <button class="decision-review-all" type="button" data-decision-all ${decisionBusyId ? "disabled" : ""}>Approve all ${open.length}</button>
      <button class="decision-review-all" type="button" data-open-ws="approvals">Open Automation Decisions</button>
    </div>
    <div class="decision-list">
      ${open.slice(0, 3).map((d) => {
        const busy = decisionBusyId === d.id;
        return `
        <article class="decision-card dc-${esc(d.impact)}" data-decision-id="${esc(d.id)}">
          <header class="decision-meta">
            <span class="decision-dept">${svg(DECISION_DEPT_ICON[d.department] || "bolt")} ${esc(d.department)}</span>
            <span class="decision-impact di-${esc(d.impact)}">${esc(d.impact)} impact</span>
          </header>
          <h3>${esc(curtainDecisionText(d.title, "Business decision"))}</h3>
          <p>${esc(curtainDecisionText(d.recommendation?.label || d.whatHappened, "Review details"))}</p>
          <footer class="decision-actions">
            <button class="btn btn-primary" type="button" data-decision-act="approve" ${busy ? "disabled" : ""}>
              ${d.recommendation ? "Approve" : "Acknowledge"}
            </button>
            <button class="btn" type="button" data-decision-act="modify" ${busy ? "disabled" : ""}>Adjust</button>
            <button class="btn btn-quiet" type="button" data-decision-act="dismiss" ${busy ? "disabled" : ""}>Dismiss</button>
          </footer>
        </article>`;
      }).join("")}
    </div>`;
}

async function openDecisionTask(decision, isCurrent) {
  if (!isCurrent() || !decision?.followThrough?.actionId || !ctx.session) return false;
  const client = createWorkforceClient({ tenantId: currentTenantId(), getTenant: currentTenantId, getToken: () => session.token(), getSessionId: () => ctx.session?.sessionId || '', getIdentity: () => ctx.session, isActive: isCurrent });
  try {
    const action = await client.action(decision.followThrough.actionId);
    if (!isCurrent() || action.type !== 'task.create' || action.status !== 'verified_complete' || action.receipt?.artifactType !== 'task') return false;
    const task = await client.task(action.receipt.artifactId);
    if (!isCurrent() || task.origin !== 'ordinary' || task.actionId !== action.id || task.creationReceiptId !== action.receipt.id) return false;
    return navigateOrdinaryTask({ taskId: task.id, expectedRevision: task.revision });
  } catch { return false; }
  finally { client.destroy(); }
}
async function decideDecision(id, action) {
  const card = (decisionFeed?.open || []).find((d) => d.id === id);
  if (!card || decisionBusyId || !decisionFeedScope?.() || decisionFeedTenant !== currentTenantId()) return;
  const isCurrent = captureCommandScope(), tenant = currentTenantId();
  let note = "";
  if (action === "modify") {
    note = window.prompt("What should change about this recommendation?", "") || "";
    if (!note.trim()) return; // owner backed out — leave the card open
  }
  if (!isCurrent()) return;
  decisionBusyId = id; decisionBusyScope = isCurrent;
  renderDecisions();
  try {
    const token = session.token();
    const r = await fetch(`/phantom-ai/decisions/${encodeURIComponent(id)}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ action, note: note || undefined, tenant_id: tenant }),
    });
    const d = await r.json().catch(() => null);
    if (!isCurrent()) return;
    if (!r.ok || !d?.ok) throw new Error(d?.error || "Decision could not be recorded.");
    if (d.decision?.id !== id || d.decision?.tenantId !== tenant) throw new Error('The saved decision could not be verified.');
    await fetchDecisions(true);
    if (!isCurrent()) return;
    if ((action === 'approve' || action === 'modify') && d.decision.followThrough?.actionId) {
      if (!await openDecisionTask(d.decision, isCurrent) && isCurrent()) routeWorkspace('phantomai');
      return;
    }
    const route = d.decision?.followThrough?.route;
    if ((action === "approve" || action === "modify") && route) routeWorkspace(route);
  } catch (error) {
    if (isCurrent()) speak('The decision result could not be confirmed. Refresh the queue before trying again.', '', 'alert');
  } finally {
    if (decisionBusyScope === isCurrent) { decisionBusyId = ''; decisionBusyScope = null; renderDecisions(); }
  }
}

async function decideAllDecisions() {
  if (decisionBusyId || !(decisionFeed?.open || []).length || !decisionFeedScope?.() || decisionFeedTenant !== currentTenantId()) return;
  const isCurrent = captureCommandScope(), tenant = currentTenantId(); decisionBusyScope = isCurrent;
  decisionBusyId = "all";
  renderDecisions();
  try {
    const token = session.token();
    const response = await fetch("/phantom-ai/decisions/decide-all", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ tenant_id: tenant }),
    });
    const payload = await response.json().catch(() => null);
    if (!isCurrent()) return;
    if (!response.ok || !payload?.ok || payload.tenant_id !== tenant || payload.external_actions_executed !== false) throw new Error(payload?.error || "Decision queue could not be confirmed for this business.");
    await Promise.all([fetchDecisions(true), fetchWorkforceHeartbeat(true)]);
    if (!isCurrent()) return;
    const count = payload.verified_internal_actions;
    speak(Number.isSafeInteger(count) && count >= 0 ? `${count} follow-up task record${count === 1 ? '' : 's'} created. Review their current status in the work queue.` : 'Decision results recorded. Review the current work queue for follow-up tasks.', '', 'bright');
    renderWorkforceHeartbeat();
  } catch (error) {
    if (isCurrent()) speak('The batch result could not be confirmed. Refresh the saved work before trying again.', '', 'alert');
  } finally {
    if (decisionBusyScope === isCurrent) { decisionBusyId = ''; decisionBusyScope = null; renderDecisions(); }
  }
}

/* ============================ today's plan (donut) ============================ */
function renderPlan() {
  const plan = todaysPlan();
  if (!plan.length) {
    $("[data-plan]").innerHTML = `
      <div class="section-head"><h2>Need from you</h2></div>
      <button class="plan-inner" data-open-ws="settings">
        <svg class="plan-donut" viewBox="0 0 72 72" aria-hidden="true">
          <circle cx="36" cy="36" r="30" class="plan-track"/>
          <text x="36" y="40" class="plan-pct">0</text>
        </svg>
        <span class="plan-copy">
          <b>No real work loaded yet.</b>
          <i>Add a lead, draft a proposal, or connect a tool.</i>
        </span>
        <span class="plan-arrow">${svg("arrow")}</span>
      </button>`;
    return;
  }
  const msg = plan.length === 1 ? "One real thing needs you." : "A few real things need you.";
  /* Each plan item knows the surface it lives on. Hardcoding "approvals" here
     sent a task or lead straight to an empty approval queue — the count said
     one thing was waiting and the destination said nothing was. */
  const target = plan[0]?.open || "approvals";
  const detail = plan.length === 1
    ? plan[0].text
    : `${plan.length} things need you.`;
  $("[data-plan]").innerHTML = `
    <div class="section-head"><h2>Need from you</h2></div>
    <button class="plan-inner" data-open-ws="${target}">
      <svg class="plan-donut" viewBox="0 0 72 72" aria-hidden="true">
        <circle cx="36" cy="36" r="30" class="plan-track"/>
        <text x="36" y="40" class="plan-pct">${plan.length}</text>
      </svg>
      <span class="plan-copy">
        <b>${msg}</b>
        <i>${esc(detail)}</i>
      </span>
      <span class="plan-arrow">${svg("arrow")}</span>
    </button>`;
}

/* ============================ mission queue ============================ */
const AGENT_STATE = {
  active: { label: "READY", cls: "run" },
  waiting: { label: "WAITING", cls: "wait" },
  "needs-approval": { label: "APPROVE", cls: "wait" },
  blocked: { label: "BLOCKED", cls: "block" },
  idle: { label: "QUEUED", cls: "queue" },
};
function renderQueue() {
  const agents = visible(store.state.agents || []);
  $("[data-queue-count]").textContent = agents.length;
  $("[data-queue]").innerHTML = agents.slice(0, 4).map((a) => {
    const st = AGENT_STATE[a.status] || AGENT_STATE.idle;
    return `
    <button class="queue-item" data-open-ws="workforce">
      <span class="queue-ic">${svg("auto")}</span>
      <span class="queue-meta"><b>${esc(a.name)}</b><i>${esc(a.role || a.mission || "")}</i></span>
      <span class="queue-badge q-${st.cls}">${st.label}</span>
    </button>`;
  }).join("") || `<p class="empty-line">No work running.</p>`;
}

/* ============================ organization pulse ============================
   Real server-computed cross-department attention feed (pending approvals,
   follow-ups due, proposal review ready, incomplete client setup, failed
   agent runs, failing automations) plus the Brain Contract's recommended
   actions — organizationpulse.js already wrapped /api/organization/pulse and
   /api/brain/contract with caching and honest empty/error states, it just
   never had anywhere to render. Renders from cache immediately (empty on
   first load), then a fire-and-forget refresh repaints once server truth
   lands — same pattern as renderNotifs/renderDecisions above. */
const PULSE_TONE_BADGE = { warn: "q-wait", ok: "q-run", neutral: "q-queue" };
const PULSE_TONE_LABEL = { warn: "Attention", ok: "Ready", neutral: "Signal" };
function renderOrganizationPulse() {
  const host = $("[data-org-pulse]");
  if (!host) return;
  const items = [...pulseAttentionItems(), ...brainContractAttentionItems()].slice(0, 6);
  const countEl = $("[data-org-pulse-count]");
  if (countEl) countEl.textContent = items.length;
  host.innerHTML = items.map((item) => `
    <button class="queue-item" type="button" data-open-ws="${esc(item.open || "dashboard")}">
      <span class="queue-ic">${svg(item.icon || "brain")}</span>
      <span class="queue-meta"><b>${esc(item.title)}</b><i>${esc(item.sub || "")}</i></span>
      <span class="queue-badge ${PULSE_TONE_BADGE[item.tone] || "q-queue"}">${PULSE_TONE_LABEL[item.tone] || "Signal"}</span>
    </button>`).join("") || `<p class="empty-line">Nothing needs attention right now.</p>`;
}
function refreshOrganizationPulse() {
  return Promise.all([loadOrganizationPulse().catch(() => null), loadBrainContract().catch(() => null)])
    .then(() => { renderOrganizationPulse(); renderDashboardIntel(); })
    .catch(() => {});
}

/* ============================ dashboard quick-widgets ============================ */
/* Modules demoted from the sidebar (dashboardWidget:true in BASE_NAV) surface
   here as compact live-snapshot cards. Numbers come only from real store
   state; a module with no local metric shows a plain descriptor and a
   click-through arrow — never an invented count. Clicking routes to the full
   workspace through the shared data-open-ws handler, so the page opens exactly
   as it did when it was a tab. */
function dashWidgetItems() {
  const pendingApprovals = visible(store.state.approvals || []).filter((a) => a.status === "pending").length;
  const agentCount = visible(store.state.agents || []).length;
  return [
    { id: "automation", ws: "automation", label: "Automation Control", icon: "auto",
      val: pendingApprovals || "", alert: pendingApprovals > 0,
      sub: pendingApprovals ? `${pendingApprovals} decision${pendingApprovals === 1 ? "" : "s"} waiting` : "Workflows clear" },
    { id: "workers", ws: "workforce", label: "Workforce", icon: "users",
      val: agentCount || "", sub: agentCount ? `${agentCount} in motion` : "Idle" },
    { id: "analytics", ws: "analytics", label: "Social Analytics", icon: "chart", sub: "Reach, engagement & audience" },
    { id: "intelligence", ws: "intelligence", label: "Competitor Intel", icon: "shield", sub: "Market & rivals" },
  ];
}
function renderDashWidgets() {
  const host = $("[data-dash-widgets]");
  if (!host) return;
  /* Respect the same access and entitlement rules the sidebar uses: a widget
     for a plan-disabled feature is omitted instead of shown as a dead card. */
  const items = dashWidgetItems().filter((item) => {
    const navItem = NAV.find((n) => n.id === item.id);
    return navItem ? canUseNavItem(navItem) && !navFeatureDisabled(navItem) : true;
  });
  host.innerHTML = items.map((item) => `
    <button class="quickwidget${item.alert ? " is-alert" : ""}" type="button" data-open-ws="${esc(item.ws)}">
      <span class="qw-ic">${svg(item.icon)}</span>
      <span class="qw-text"><b>${esc(item.label)}</b><i>${esc(item.sub)}</i></span>
      ${item.val !== undefined && item.val !== "" ? `<span class="qw-val">${esc(String(item.val))}</span>` : `<span class="qw-arrow" aria-hidden="true">→</span>`}
    </button>`).join("");
}

/* ============================ quick actions ============================ */
const QUICK = [
  { label: "Create new content", icon: "spark",  run: "Create campaign media" },
  { label: "Start video campaign", icon: "film",  run: "Create a launch video" },
  { label: "Check cashflow", icon: "chart",   run: "What's my cash flow?" },
  { label: "Open PhantomBot", icon: "spark",   open: "phantomai" },
  { label: "View approval queue", icon: "check",   open: "approvals" },
];
function renderQuick() {
  $("[data-quick]").innerHTML = QUICK.map((q, i) => `
    <button class="quick-item" data-quick="${i}">
      <span class="quick-ic">${svg(q.icon)}</span>
      <span>${esc(q.label)}</span>
      <span class="quick-arrow">${svg("arrow")}</span>
    </button>`).join("");
}

/* ============================ attention intelligence ============================ */
function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}
/* Server truth for the bell: /api/organization/pulse tells us what is
   actually pending/failing/running on the backend, beyond the client store,
   and /api/organization/opportunities contributes the top high-impact
   recommendation from the live graph analysis. Both share the 60s cache and
   fail independently; on fetch failure we show nothing extra (no fake data). */
let serverPulse = null;
let serverPulseTenant = "";
let serverPulseAt = 0;
let serverPulseInFlight = null;
let serverOpportunity = null; // top high-impact opportunity only, or null
let serverOpportunityTenant = "";
async function fetchServerAttention(force = false) {
  const tenant = currentTenantId();
  if (!force && serverPulse && serverPulseTenant === tenant && Date.now() - serverPulseAt < 60000) return serverPulse;
  if (serverPulseInFlight) return serverPulseInFlight;
  serverPulseInFlight = (async () => {
    const token = session.token();
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const getJson = async (path) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      try {
        const r = await fetch(`${path}?tenant_id=${encodeURIComponent(tenant)}`, { headers, signal: ctrl.signal });
        const d = await r.json().catch(() => null);
        return r.ok ? d : null;
      } finally { clearTimeout(timer); }
    };
    const [pulseData, oppData] = await Promise.all([
      getJson("/api/organization/pulse").catch(() => null), // keep last known pulse; never invent items
      getJson("/api/organization/opportunities").catch(() => null),
    ]);
    if (pulseData?.ok && pulseData.pulse) { serverPulse = pulseData.pulse; serverPulseTenant = tenant; serverPulseAt = Date.now(); }
    if (oppData?.ok && Array.isArray(oppData.opportunities)) {
      serverOpportunity = oppData.opportunities.find((o) => o?.impact === "high" && o.title && o.action?.route) || null;
      serverOpportunityTenant = tenant;
    }
    serverPulseInFlight = null;
    return serverPulse;
  })();
  return serverPulseInFlight;
}
function serverAttentionItems() {
  const pulse = serverPulse && serverPulseTenant === currentTenantId() ? serverPulse : null;
  const items = [];
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const pending = pulse?.approvals?.available ? pulse.approvals.pending || 0 : 0;
  if (pending > 0) items.push({ icon: "check", tone: "warn", title: `${plural(pending, "approval")} waiting on you`, sub: "Server-confirmed approval queue", open: "approvals" });
  const failed = pulse?.agentRuns?.available ? pulse.agentRuns.failed || 0 : 0;
  if (failed > 0) items.push({ icon: "bolt", tone: "warn", title: `${plural(failed, "agent run")} failed — work stopped`, sub: "Open Automations to see what broke", open: "automation" });
  const running = pulse?.agentRuns?.available ? pulse.agentRuns.running || 0 : 0;
  if (running > 0) items.push({ icon: "clock", tone: "ok", title: `${plural(running, "job")} running now`, sub: "Agents are working in the background", open: "automation" });
  const failing = pulse?.automations?.available ? pulse.automations.failing || [] : [];
  if (failing.length > 0) items.push({ icon: "bolt", tone: "warn", title: "Workflow needs attention", sub: curtainDecisionText(failing[0].lastSummary || `${failing.length} workflow(s) need review`), open: "automation" });
  const opp = serverOpportunity && serverOpportunityTenant === currentTenantId() ? serverOpportunity : null;
  if (opp) items.push({ icon: "bolt", tone: "ok", title: `Opportunity: ${opp.title}`, sub: `${opp.action.label || "Open"} — from live graph analysis`, open: opp.action.route });
  return items;
}
function attentionItems() {
  const items = [];
  visible(store.state.approvals).filter((a) => a.status === "pending").slice(0, 3)
    .forEach((a) => items.push({ icon: "check", tone: "warn", title: a.title, sub: "Waiting on your approval", open: "approvals" }));
  visible(store.state.security).filter((s) => s.posture && s.posture !== "clean")
    .forEach(() => items.push({ icon: "shield", tone: "warn", title: "Security posture needs a look", sub: "Risk Watch flagged attention", open: "riskwatch" }));
  visible(store.state.leads).filter((l) => l.due && new Date(l.due).getTime() < Date.now() + 864e5 && l.status !== "won" && l.status !== "lost").slice(0, 2)
    .forEach((l) => items.push({ icon: "users", tone: "warn", title: `Follow up: ${l.name}`, sub: l.next || "Due today", open: "leads" }));
  visible(store.state.proposals).filter((p) => p.status === "sent-ready").slice(0, 2)
    .forEach((p) => items.push({ icon: "dollar", tone: "ok", title: `Quote ready to send: ${p.client}`, sub: fmtMoney(p.price), open: "proposals" }));
  const newRequests = chicagoShotsRequestAttention.count();
  if (newRequests > 0) items.unshift({
    icon: "clock", tone: "warn", title: newWebsiteRequestLabel(newRequests),
    sub: "Awaiting review", open: "business-bookings",
  });
  items.push(...serverAttentionItems());
  return items;
}
/* ============================ notifications ============================ */
const requestRefreshMs = 60_000;
let requestRefreshTimer;
let notifOpen = false;
function chicagoShotsRequestScope() {
  const account = ctx.session;
  const tenantId = currentTenantId();
  if (businessSwitchPending || phantom.hidden || tenantId !== "client-chicagoshots" || !account?.database
      || account.orgId !== tenantId || !["owner", "admin"].includes(account.orgRole)) return null;
  const token = session.token();
  return token ? { tenantId, token, sessionId: account.sessionId, identity: workspaceRenderIdentity() } : null;
}
const isRequestPageVisible = () => document.visibilityState === "visible" && !phantom.hidden;
const chicagoShotsRequestAttention = createChicagoShotsRequestAttention({
  getScope: chicagoShotsRequestScope,
  isVisible: isRequestPageVisible,
  onChange() {
    paintRequestAttentionBadges();
    renderNotifs();
  },
});
function newWebsiteRequestLabel(count) {
  return count === 1 ? "1 new website request" : count + " new website requests";
}
function requestAttentionBadge(item, className) {
  if (item.id !== "business-bookings" || item.navDisabled || currentTenantId() !== "client-chicagoshots") return "";
  return '<em class="' + className + '" data-cs-request-badge="' + esc(item.label) + '" aria-hidden="true" hidden></em>';
}
function paintRequestAttentionBadges() {
  const count = chicagoShotsRequestAttention.count();
  for (const badge of $$("[data-cs-request-badge]")) {
    badge.hidden = !(count > 0);
    badge.textContent = badge.hidden ? "" : count > 99 ? "99+" : String(count);
    const label = badge.dataset.csRequestBadge;
    badge.parentElement.setAttribute("aria-label", badge.hidden ? label : label + ", " + newWebsiteRequestLabel(count));
  }
}
function refreshChicagoShotsRequests(force = false) {
  clearTimeout(requestRefreshTimer);
  if (!isRequestPageVisible() || !chicagoShotsRequestScope()) return;
  void chicagoShotsRequestAttention.refresh({ force });
  requestRefreshTimer = setTimeout(refreshChicagoShotsRequests, requestRefreshMs);
}
function stopChicagoShotsRequestRefresh() {
  clearTimeout(requestRefreshTimer);
  chicagoShotsRequestAttention.invalidate();
}
document.addEventListener("visibilitychange", () => refreshChicagoShotsRequests(true));
document.addEventListener("pf:chicagoshots-request-stage-saved", () => {
  stopChicagoShotsRequestRefresh();
  refreshChicagoShotsRequests(true);
});
window.addEventListener("pageshow", ({ persisted }) => { if (persisted) refreshChicagoShotsRequests(true); });
window.addEventListener("pf:business-switch-failed", () => refreshChicagoShotsRequests(true));
for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) {
  window.addEventListener(event, stopChicagoShotsRequestRefresh);
}
function renderNotifs() {
  const items = attentionItems();
  const btnIc = $("[data-notif-ic]"); if (btnIc) btnIc.innerHTML = svg("bell");
  const dot = $("[data-notif-dot]");
  const mobileDot = $("[data-mobile-notif-dot]");
  if (dot) { dot.hidden = items.length === 0; dot.textContent = items.length > 9 ? "9+" : String(items.length); }
  if (mobileDot) { mobileDot.hidden = items.length === 0; mobileDot.textContent = items.length > 9 ? "9+" : String(items.length); }
  const menu = $("[data-notif-menu]");
  if (!menu) return;
  menu.hidden = !notifOpen;
  if (!notifOpen) return;
  menu.innerHTML = `<div class="notif-head">Notifications${items.length ? ` · ${items.length}` : ""}</div>` + (items.length
    ? items.map((it) => `<button class="notif-item" data-open-ws="${it.open}"><span class="notif-item-ic notif-${it.tone}">${svg(it.icon)}</span><span class="notif-item-body"><b>${esc(it.title)}</b><i>${esc(it.sub)}</i></span></button>`).join("")
    : `<div class="notif-empty">You're all caught up.</div>`);
}

/* ============================ ⌘K command palette ============================ */
let cmdkOpen = false, cmdkIdx = 0, cmdkItems = [];
function fuzzy(q, text) {
  if (!q) return 1;
  if (text.includes(q)) return 200 - text.indexOf(q);
  let ti = 0, score = 0;
  for (const ch of q) { const f = text.indexOf(ch, ti); if (f < 0) return 0; score += 1 / (1 + f - ti); ti = f + 1; }
  return score;
}
function paletteSources(query) {
  const q = query.trim().toLowerCase();
  const items = [];
  NAV.filter(canAccessSurface).forEach((n) =>
    items.push({ group: "Go to", label: n.label, icon: n.icon, sub: n.ws ? `Open ${n.label}` : "Console home", run: () => goNav(n.id) }));
  for (const id in WORKSPACE_DEFS) {
    if (["phantom", "proposals", "reviews", "bookings"].includes(id)) continue;
    const def = WORKSPACE_DEFS[id];
    if (!canAccessSurface(def)) continue;
    if (NAV.some((n) => n.ws === id)) continue;
    items.push({ group: "Go to", label: def.title, icon: "grid", sub: def.kicker, run: () => openWorkspace(id) });
  }
  QUICK.forEach((a) => items.push({ group: "Do", label: a.label, icon: a.icon, sub: a.run ? "Run command" : "Open", run: () => (a.run ? runCommand(a.run) : routeWorkspace(a.open)) }));
  if (q.length >= 2) {
    const add = (label, sub, open, icon) => items.push({ group: "Records", label, icon, sub, run: () => routeWorkspace(open) });
    visible(store.state.leads).filter((l) => (l.name || "").toLowerCase().includes(q) || (l.company || "").toLowerCase().includes(q)).slice(0, 4)
      .forEach((l) => add(l.name, `Lead · ${l.company || l.status}`, "leads", "users"));
    visible(store.state.proposals).filter((p) => (p.client || "").toLowerCase().includes(q)).slice(0, 4)
      .forEach((p) => items.push({ group: "Records", label: p.client, icon: "dollar", sub: `Offer · ${fmtMoney(p.price)}`, run: () => { selectAccountingTab("offers"); routeWorkspace("money"); } }));
    visible(store.state.sites).filter((s) => (s.title || "").toLowerCase().includes(q)).slice(0, 4)
      .forEach((s) => add(s.title, `${s.kind}`, "sites", "grid"));
  }
  const scored = items.map((it) => ({ it, s: fuzzy(q, (it.label + " " + (it.sub || "")).toLowerCase()) })).filter((x) => q === "" || x.s > 0);
  scored.sort((a, b) => b.s - a.s);
  const out = scored.map((x) => x.it);
  return out.slice(0, 40);
}
function renderPalette(query) {
  cmdkItems = paletteSources(query);
  cmdkIdx = Math.min(cmdkIdx, Math.max(0, cmdkItems.length - 1));
  const box = $("[data-cmdk-results]");
  if (!cmdkItems.length) { box.innerHTML = `<div class="cmdk-empty">No matching pages, records, or actions.</div>`; return; }
  let lastGroup = "";
  box.innerHTML = cmdkItems.map((it, i) => {
    const head = it.group !== lastGroup ? `<div class="cmdk-group">${esc(it.group)}</div>` : "";
    lastGroup = it.group;
    return `${head}<button class="cmdk-item ${i === cmdkIdx ? "is-sel" : ""}" data-cmdk-i="${i}">
      <span class="cmdk-item-ic">${svg(it.icon)}</span>
      <span class="cmdk-item-body"><b>${esc(it.label)}</b>${it.sub ? `<i>${esc(it.sub)}</i>` : ""}</span>
      <span class="cmdk-item-enter">↵</span></button>`;
  }).join("");
  const sel = box.querySelector(".is-sel"); if (sel) sel.scrollIntoView({ block: "nearest" });
}
function renderPaletteSel() {
  const box = $("[data-cmdk-results]");
  box.querySelectorAll(".cmdk-item").forEach((el) => el.classList.toggle("is-sel", +el.dataset.cmdkI === cmdkIdx));
  const sel = box.querySelector(".is-sel"); if (sel) sel.scrollIntoView({ block: "nearest" });
}
function openPalette() {
  if (phantom.hidden) return;
  cmdkOpen = true; cmdkIdx = 0;
  const root = $("[data-cmdk]"); root.hidden = false;
  requestAnimationFrame(() => root.classList.add("is-open"));
  $("[data-cmdk-input-ic]").innerHTML = svg("search");
  const input = $("[data-cmdk-input]"); input.value = ""; renderPalette("");
  setTimeout(() => focusWithoutScroll(input), 20);
}
function closePalette() {
  cmdkOpen = false;
  const root = $("[data-cmdk]"); root.classList.remove("is-open");
  setTimeout(() => { if (!cmdkOpen) root.hidden = true; }, 180);
}
function execPalette(i = cmdkIdx) {
  const it = cmdkItems[i];
  if (!it) return;
  closePalette();
  setTimeout(() => it.run(), 60);
}

/* ============================ spoken briefing ============================ */
const signedMoney = (value) => value < 0 ? `-${fmtMoney(Math.abs(value))}` : fmtMoney(value);

function briefingText() {
  const name = (ctx.session?.name || "there").split(/\s+/)[0];
  return `${greeting()}, ${name}. What do you want handled first?`;
}

/* ============================ console render ============================ */
function renderPlanMeta() {
  const renew = accountRenewalLabel();
  const owner = accountOwnerName();
  const status = accountStatusMeta();
  const nameEl = $("[data-profile-name]");
  const avatarEl = $("[data-profile-avatar]");
  const statusEl = $("[data-account-status]");
  const planEl = $("[data-plan-name]");
  const el = $("[data-plan-renew]");
  if (nameEl) nameEl.textContent = owner;
  if (avatarEl) avatarEl.textContent = accountInitials(owner);
  if (statusEl) {
    statusEl.className = `side-profile-status is-${status.tone}`;
    statusEl.innerHTML = `<span class="side-profile-dot" aria-hidden="true"></span>${esc(status.label)}`;
  }
  if (planEl) planEl.textContent = currentPlanName();
  if (el) el.textContent = `Renewal: ${renew}`;
}

function ensureDashboardShell() {
  const root = $("[data-console]");
  if (!root) return null;
  if (root.dataset.consoleView !== "dashboard") {
    root.className = "console console-enter";
    root.dataset.consoleView = "dashboard";
    delete root.dataset.pageWs;
    root.innerHTML = dashboardShellHtml;
    lastEnteredPageKey = null;
    const settle = (e) => {
      if (e.target !== root) return;
      root.classList.remove("console-enter");
      root.removeEventListener("animationend", settle);
    };
    root.addEventListener("animationend", settle);
  }
  return root;
}

function renderConsole(force = false) {
  // Background completions from the previous page must not cancel an explicit
  // navigation while its styles or asynchronous first render are settling.
  if (!force && activeWorkspaceTransition) return;
  // Keep the native record selection through background shell refreshes.
  if (!force && recordFocusPageIsCurrent?.()) {
    renderNav(); renderStatusPills(); renderPlanMeta(); renderUser(); renderNotifs();
    return;
  }
  if (!force && workspaceContinuity.defer()) return;
  if (activePageId) {
    if (!force && activePageId === "chicagoshots" &&
        $("[data-console]")?.dataset.workspaceTenant === currentTenantId() &&
        $('[data-workspace-page="chicagoshots"] .cs-studio')) return;
    const focusTarget = activePageId === "money"
      ? [...Object.values(STUDIO_ACCOUNTING_SECTIONS), ACCOUNTING_INVOICE_STATUS, ACCOUNTING_INVOICE_AGE]
        .find(selector => document.activeElement?.matches(selector))
      : undefined;
    renderWorkspacePage(activePageId, false, focusTarget);
    return;
  }
  if (workspaceHomeId() !== "dashboard" && !openId && (activeNav !== "command-center" || !isOwnerOperator())) {
    renderWorkspaceHome(false);
    return;
  }
  if (!isOwnerOperator() && activeBusinessProfile().id !== "phantomforce") {
    const root = $("[data-console]");
    if (!root) return;
    root.className = "console console-business-dashboard";
    root.dataset.consoleView = "business-dashboard";
    root.dataset.workspaceTenant = currentTenantId();
    delete root.dataset.pageWs;
    renderNav(); renderStatusPills(); renderPlanMeta(); renderUser(); renderNotifs();
    renderActiveBusinessWorkspace(root, "overview");
    return;
  }
  ensureDashboardShell();
  // Workspace pages replace the dashboard DOM. Rebind the restored command
  // form before optional widgets render so a secondary panel failure can
  // never leave the primary chat composer visible but inert.
  bindCommandForm();
  renderNav();
  renderStatusPills();
  renderPlanMeta();
  renderAccessVersion();
  renderUser();
  renderNotifs();
  /* Fire-and-forget: pull server truth for the bell, then repaint the badge
     (and the open menu) once it lands. Failures change nothing. */
  const pulseBefore = serverPulseAt;
  fetchServerAttention().then(() => { if (serverPulseAt !== pulseBefore) renderNotifs(); }).catch(() => {});
  renderHero();
  renderDashboardBrief();
  renderWorkforceHeartbeat();
  fetchWorkforceHeartbeat().then(() => renderWorkforceHeartbeat()).catch(() => {});
  renderDecisions();
  fetchDecisions().then(() => renderDecisions()).catch(() => {});
  renderChips();
  renderModePose(activeMode);
  renderFlowMap();
  renderFlowCompactSummary();
  renderPlan();
  renderQueue();
  renderDashWidgets();
  renderDashboardIntel();
  renderOrganizationPulse();
  refreshOrganizationPulse();
  const openIc = $("[data-cmdk-open-ic]"); if (openIc && !openIc.innerHTML) openIc.innerHTML = svg("search");
  mountPhantomWire($("[data-phantomwire]") || $("[data-agent-ticker]"));
  mountDesktopContextWidget($("[data-desktop-context]"), {
    notify: (who, text) => {
      pushActivity(who, text);
      store.save();
    },
  });
  mountMissionControl($("[data-mission-control]"), {
    runBrain: (text) => handleSmartCommand(text),
  });
}

/* ============================ command run ============================ */
const chatHistory = [];
const chatLogEl = () => $("[data-chat-log]");
function msgHtml(m, i) {
  const cards = (m.cards || []).map((c, ci) => cardHtml(c, ci, i)).join("");
  const media = (m.media || []).map(chatMediaHtml).join("");
  return `<div class="msg msg-${m.who}" data-msg-i="${i}">
    ${m.who === "phantom" ? `<span class="msg-avatar" aria-hidden="true"></span>` : ""}
    <div class="msg-body"><p class="msg-text"></p>${media}${cards ? `<div class="msg-cards">${cards}</div>` : ""}</div>
  </div>`;
}
function chatMediaHtml(media = {}) {
  const url = String(media.url || "");
  const safeUrl = /^(?:data:(?:image|video)\/(?:png|jpe?g|webp|gif|mp4|webm);base64,|https?:\/\/|\/|blob:)/i.test(url) ? url : "";
  if (!safeUrl) return "";
  const title = esc(String(media.title || "Generated media"));
  const status = esc(String(media.status || "saved"));
  const type = media.type === "video" ? "video" : "image";
  const preview = type === "video"
    ? `<video src="${esc(safeUrl)}" controls playsinline preload="metadata" aria-label="${title}"></video>`
    : `<img src="${esc(safeUrl)}" alt="${title}" loading="lazy"/>`;
  return `<figure class="chat-media chat-media-${type}" data-chat-media-status="${status}">
    <div class="chat-media-frame">${preview}</div>
    <figcaption><span>${title}</span><b>${status === "saved" ? "Saved to Media Pool" : status === "queued" ? "Queued preview" : "Preview — not saved"}</b></figcaption>
  </figure>`;
}
function renderChatLog() {
  const log = chatLogEl();
  if (!log) return;
  log.innerHTML = chatHistory.map(msgHtml).join("") + (chatHistory.length <= 1 ? starterHtml() : "");
  log.querySelectorAll(".msg").forEach((el, i) => {
    const text = el.querySelector(".msg-text");
    if (text) text.textContent = chatHistory[i]?.text || "";
  });
  bindStarters(log);
  bindCardRemovers(log, (entryIndex, cardIndex) => {
    const entry = chatHistory[entryIndex];
    if (entry?.cards) {
      entry.cards.splice(cardIndex, 1);
      renderChatLog();
    }
  });
  // Only jump to the latest message once there's an actual back-and-forth —
  // on first load (just the greeting + starter chips) that would scroll the
  // greeting itself out of view for no reason, especially on shorter screens
  // where the log doesn't have room to show everything at once.
  log.scrollTop = chatHistory.length > 1 ? log.scrollHeight : 0;
}
function applyCompanionMode(mode) {
  const loop = loadPhantomLoop();
  if (mode === "loop" !== loop.enabled) savePhantomLoop({ ...loop, enabled: mode === "loop" });
  const input = $("[data-command-input]");
  if (!input) return;
  input.placeholder = mode === "loop"
    ? "Phantom Loop is on - give Phantom the outcome..."
    : "Ask PhantomForce anything...";
}

function renderChatSettingsPanel(target) {
  renderOperatorMiniSettings(target, {
    openSettings: () => routeWorkspace("settings"),
    onChange: (settings) => {
      renderChatLog();
      /* the change must be VISIBLE immediately, not just saved */
      const caption = document.querySelector("[data-pc-caption]");
      if (caption && settings) {
        const brain = settings.brainMode === "api" ? "Phantom Hybrid" : settings.brainMode === "subscription" ? "Subscription" : "Ghost/local";
        const model = settings.models?.[settings.provider] || "";
        caption.textContent = `Settings applied — ${brain} · ${model}`;
      }
      refreshCompanionCore();
    },
    onLoopChange: (loop) => {
      if (!loop.enabled && companionMode() === "loop") setCompanionMode("chat");
      else if (loop.enabled && companionMode() !== "loop") setCompanionMode("loop");
      applyCompanionMode(companionMode());
      const caption = document.querySelector("[data-pc-caption]");
      if (caption) caption.textContent = loop.enabled ? "Phantom Loop on — deeper pass ready" : "Phantom Loop off";
      refreshCompanionCore();
    },
  });
}

const CHAT_STARTERS = [
  { label: "Catch me up", run: "Catch me up on this business" },
  { label: "Plan my day", run: "Plan my day from real work already here" },
  { label: "Create content", run: "Create campaign media for a new campaign" },
  { label: "Build a website", run: "Build a website for my business" },
];

function starterHtml() {
  return `<div class="chat-start" data-chat-start>
    <p class="chat-start-t">What should Phantom handle?</p>
    <div class="chat-start-grid">${CHAT_STARTERS.map((st, i) => `<button class="chat-start-btn" data-starter="${i}">${esc(st.label)}</button>`).join("")}</div>
  </div>`;
}

function bindStarters(log) {
  log.querySelectorAll("[data-starter]").forEach((button) => {
    button.onclick = () => {
      const starter = CHAT_STARTERS[Number(button.dataset.starter)];
      if (!starter) return;
      runCommand(starter.run);
    };
  });
}

function progressStepsForCommand(text = "") {
  const value = String(text).toLowerCase();
  if (/\b(image|video|media|photo|content|asset|thumbnail|reel)\b/.test(value)) {
    if (/\b(venus|planet|space|orbit|cosmic)\b/.test(value)) {
      return ["Routing through Venus' cloud deck…", "Bending light and motion into the frame…", "Landing it in chat…"];
    }
    if (/\b(cyber|chip|circuit|neon|futur)\b/.test(value)) {
      return ["Byting cyberchips into the frame…", "Giving the signal a little velocity…", "Landing it in chat…"];
    }
    return ["Setting the frame from your brief…", "Composing the frame…", "Landing it in chat…"];
  }
  if (/\b(build|create|draft|plan|proposal|campaign|site|page|workflow)\b/.test(value)) {
    return ["Understanding the outcome...", "Checking related work...", "Building the response..."];
  }
  if (/\b(memory|remember|previous|history|client|lead|business)\b/.test(value)) {
    return ["Checking your context...", "Connecting the relevant details...", "Preparing the answer..."];
  }
  return ["Thinking it through...", "Checking the details...", "Preparing the answer..."];
}

function startChatProgress(text) {
  const steps = progressStepsForCommand(text);
  let index = 0;
  speak(steps[index], "thinking");
  const timer = window.setInterval(() => {
    index = Math.min(index + 1, steps.length - 1);
    speak(steps[index], "thinking");
    if (index === steps.length - 1) window.clearInterval(timer);
  }, reduceMotion ? 2200 : 4200);
  return () => window.clearInterval(timer);
}

function chatTypingOn(label = "") {
  const log = chatLogEl();
  if (!log) return;
  const existing = log.querySelector(".msg-typing");
  if (existing) {
    const lab = existing.querySelector("[data-typing-label]");
    if (lab) lab.textContent = label;
    return;
  }
  log.insertAdjacentHTML("beforeend", `<div class="msg msg-phantom msg-typing"><span class="msg-avatar" aria-hidden="true"></span><div class="msg-body">${label ? `<p class="msg-typing-label" data-typing-label>${esc(label)}</p>` : ""}<p class="msg-text msg-dots"><i></i><i></i><i></i></p></div></div>`);
  log.scrollTop = log.scrollHeight;
}
function chatTypingOff() {
  chatLogEl()?.querySelector(".msg-typing")?.remove();
}
/* Visible skill engagement - the brain reports which owner playbooks shaped
   this reply; showing them is part of the memory-used-visibly principle. */
function chatAttachSkillChips(skillNames) {
  const log = $("[data-chat-log]");
  if (!log || !skillNames?.length) return;
  const wrap = document.createElement("div");
  wrap.className = "chat-skill-chips";
  wrap.innerHTML = skillNames.slice(0, 2).map((name) => `<span>${esc(String(name))} skill engaged</span>`).join("");
  log.appendChild(wrap);
  log.scrollTop = log.scrollHeight;
}

function chatAttachCards(cards) {
  if (!cards?.length) return;
  for (let i = chatHistory.length - 1; i >= 0; i--) {
    if (chatHistory[i].who === "phantom") {
      chatHistory[i].cards = cards;
      break;
    }
  }
  renderChatLog();
}
function chatAttachMedia(media) {
  if (!media?.length) return;
  media.slice(0, 8).forEach((item) => registerContentAsset({
    ...item,
    source: item.source || "PhantomBot",
    title: item.title || (item.type === "video" ? "Generated video" : "Generated image"),
  }));
  for (let i = chatHistory.length - 1; i >= 0; i--) {
    if (chatHistory[i].who === "phantom") {
      chatHistory[i].media = media;
      break;
    }
  }
  renderChatLog();
}
let typeTimer = 0;
let ghostMood = "idle";
let ghostEmotion = "calm";
let ghostMoodUntil = 0;
let ghostMoodStartedAt = performance.now();
let phantomHasActed = false;
let briefingTimer = 0;

function emotionForText(text = "") {
  const s = text.toLowerCase();
  if (/\bwon\b|closed|delivered|booked|launched|published|5 stars|celebrat/.test(s)) return "excited";
  if (/\blost\b|declined|went quiet|overdue|no leads|slipped|empty|ghosted/.test(s)) return "sad";
  if (/security|scan|breach|risk|threat|password|malware|approval|waiting|blocked|paid/.test(s)) return "alert";
  if (/money|pipeline|revenue|quote|proposal|ready|captured|drafted|live/.test(s)) return "bright";
  if (/clear|current|nothing waiting|clean|welcome/.test(s)) return "happy";
  return "calm";
}
function setGhostMood(mood, options = {}) {
  const now = performance.now();
  if (ghostMood !== mood) ghostMoodStartedAt = now;
  ghostMood = mood;
  ghostEmotion = options.emotion || ghostEmotion;
  ghostMoodUntil = options.ms ? now + options.ms : 0;
  syncPoseMood(ghostMood, ghostEmotion);
}
function speechHoldMs(text = "") {
  const n = String(text || "").length;
  return Math.min(12000, Math.max(3200, n * 72));
}
function speak(text, cls = "", emotionOverride = null, options = {}) {
  clearTimeout(typeTimer);
  const emotion = emotionOverride || emotionForText(text);
  if (cls === "thinking") {
    setGhostMood("thinking", { emotion: "bright" });
    renderEmotePose("think", 900);
    setCompanionState("thinking");
    chatTypingOn(text && text !== "· · ·" ? text : "");
    return;
  }
  if (cls === "user") {
    setGhostMood("listening", { emotion: "calm", ms: 1600 });
    renderEmotePose("listen", 1100);
    setCompanionState("listening");
    chatHistory.push({ who: "user", text });
    if (chatHistory.length > 40) chatHistory.shift();
    renderChatLog();
    return;
  }
  setGhostMood("talking", { emotion, ms: speechHoldMs(text) });
  renderEmotePose(emotion === "alert" ? "alert" : emotion === "happy" || emotion === "excited" ? "happy" : "talk", Math.min(2200, speechHoldMs(text)));
  setCompanionState(emotion === "alert" ? "warning" : emotion === "happy" || emotion === "excited" ? "success" : "speaking");
  chatTypingOff();
  chatHistory.push({ who: "phantom", text: "" });
  if (chatHistory.length > 40) chatHistory.shift();
  const entry = chatHistory[chatHistory.length - 1];
  renderChatLog();
  const paintLast = () => {
    const log = chatLogEl();
    const el = log?.querySelector(`[data-msg-i="${chatHistory.indexOf(entry)}"] .msg-text`);
    if (el) {
      el.textContent = entry.text;
      // same reasoning as renderChatLog(): only chase the tail once there's
      // an actual conversation, not while the first greeting is still typing.
      log.scrollTop = chatHistory.length > 1 ? log.scrollHeight : 0;
    }
  };
  if (reduceMotion || options.instant) {
    entry.text = text;
    paintLast();
    setGhostMood("talking", { emotion, ms: speechHoldMs(text) });
    setCompanionState(emotion === "alert" ? "warning" : emotion === "happy" || emotion === "excited" ? "success" : "speaking");
    return;
  }
  let i = 0;
  const revealFrameMs = 16;
  const maxRevealMs = 900;
  const charactersPerFrame = Math.max(1, Math.ceil(text.length / Math.max(1, Math.floor(maxRevealMs / revealFrameMs))));
  const tick = () => {
    entry.text = text.slice(0, i);
    paintLast();
    if (i < text.length) {
      i = Math.min(text.length, i + charactersPerFrame);
      typeTimer = setTimeout(tick, revealFrameMs);
    }
    else {
      setGhostMood("talking", { emotion, ms: speechHoldMs(text) });
      setCompanionState(emotion === "alert" ? "warning" : emotion === "happy" || emotion === "excited" ? "success" : "speaking");
    }
  };
  tick();
}
function cardHtml(c, cardIndex = "", entryIndex = "") {
  const cardAttr = cardIndex !== "" ? ` data-card-index="${cardIndex}"` : "";
  const entryAttr = entryIndex !== "" ? ` data-entry-index="${entryIndex}"` : "";
  return `
    <article class="rcard"${cardAttr}${entryAttr}>
      <button class="rcard-x" data-card-remove data-card-index="${cardIndex}" data-entry-index="${entryIndex}" aria-label="Remove card">×</button>
      <p class="rcard-kicker">${esc(c.kicker)}</p>
      <h4>${esc(c.title)}</h4>
      ${c.body ? `<p class="rcard-body">${esc(c.body)}</p>` : ""}
      ${c.meta ? `<p class="rcard-meta">${esc(c.meta)}</p>` : ""}
      ${c.actions?.length ? `<div class="rcard-actions">${c.actions.map((a) => `<button class="btn" data-open-ws="${a.open}">${esc(a.label)}</button>`).join("")}</div>` : ""}
    </article>`;
}
function bindCardRemovers(root, onRemove) {
  if (!root) return;
  root.querySelectorAll("[data-card-remove]").forEach((btn) => {
    btn.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      const entryIndex = btn.dataset.entryIndex;
      const cardIndex = btn.dataset.cardIndex;
      if (onRemove && entryIndex !== "" && cardIndex !== "") onRemove(Number(entryIndex), Number(cardIndex));
      else btn.closest(".rcard")?.remove();
    };
  });
}
let commandScopeEpoch = 0;
for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) window.addEventListener(event, () => { commandScopeEpoch++; });
function captureCommandScope() {
  const tenantId = currentTenantId(), identity = ctx.session, token = session.token(), sessionId = ctx.session?.sessionId, userId = ctx.session?.userId, role = ctx.session?.orgRole, orgId = ctx.session?.orgId, epoch = commandScopeEpoch;
  return () => epoch === commandScopeEpoch && !businessSwitchPending && currentTenantId() === tenantId && ctx.session === identity && session.token() === token && ctx.session?.sessionId === sessionId && ctx.session?.userId === userId && ctx.session?.orgRole === role && ctx.session?.orgId === orgId;
}
function openCommandResult(result, isCurrent) {
  if (!isCurrent() || typeof result?.isTaskFocusCurrent === 'function' && !result.isTaskFocusCurrent()) return false;
  if (result?.nextTask) return navigateOrdinaryTask(result.nextTask);
  if (result?.open) return routeWorkspace(result.open);
  return false;
}
function runCommand(raw) {
  const commandIsCurrent = captureCommandScope();
  phantomHasActed = true;
  if (briefingTimer) {
    clearTimeout(briefingTimer);
    briefingTimer = 0;
  }
  const loop = loadPhantomLoop();
  const loopArmed = companionMode() === "loop" && loop.enabled;
  const inferredMode = inferModeFromText(raw);
  if (!loopArmed && inferredMode !== activeMode && MODES[inferredMode]) {
    activeMode = inferredMode;
    renderChips();
    renderModePose(inferredMode);
  }
  const mode = MODES[activeMode] || MODES.ask;
  /* the prefix only fires when THIS message names the lane and reads like a
     request — a leftover sticky mode must never turn "whats the weather"
     into "Create a video for whats the weather", and a first-person
     statement ("I have an idea for a video") is a person talking, never a
     brief to silently rewrite into a creation command */
  const namedLane = modeNamedInText(raw);
  const firstPerson = /^(i|i'm|im|i've|ive|we|we're|were|my|our|it|that|this)\b/i.test(raw.trim());
  const modeText = mode.prefix && namedLane === activeMode && !looksLikeQuestion(raw) && !firstPerson && !/\b(draft|create|build|make|write|new)\b/i.test(raw)
    ? mode.prefix + raw
    : raw;
  const text = applyCommandExecutionMode(modeText);
  speak(raw, "user");
  ghostFlare("listening");
  stageReact("listen", 620);
  setTimeout(() => {
    if (!commandIsCurrent()) return;
    const stopProgress = startChatProgress(text);
    if (loopArmed) setCompanionState("looping");
    stageReact("think", 780);
    setTimeout(async () => {
      if (!commandIsCurrent()) { stopProgress(); return; }
      let r;
      try {
        r = await handleSmartCommand(text);
      } catch (failure) {
        if (!commandIsCurrent()) return;
        r = failure?.noLocalFallback ? { say: 'The saved result could not be confirmed. Check current work before trying again.', open: null } : handleCommand(text);
      } finally {
        stopProgress();
      }
      if (!commandIsCurrent() || typeof r?.isTaskFocusCurrent === 'function' && !r.isTaskFocusCurrent()) return;
      if (loopArmed) {
        speak("Finishing the response...", "thinking");
        await new Promise((resolve) => setTimeout(resolve, reduceMotion ? 0 : 420));
      }
      if (!commandIsCurrent()) return;
      // The thinking state already covers request latency. Once a result is
      // complete, show it immediately so intent labels or answer length can
      // never make a finished response feel slow.
      speak(r.say, "", null, { instant: true });
      if (r.media?.length) chatAttachMedia(r.media);
      if (r.cards?.length) chatAttachCards(r.cards);
      if (r.skills?.length) chatAttachSkillChips(r.skills);
      rememberConversation({ prompt: raw, reply: r.say, mode: activeMode, route: r.open || "" });
      renderConsole();
      stageReact("answer", 1100);
      if (r.open || r.nextTask) setTimeout(() => openCommandResult(r, commandIsCurrent), reduceMotion ? 150 : 750);
    }, reduceMotion ? 40 : 90);
  }, reduceMotion ? 20 : 60);
}

function bindCommandForm() {
  const form = $("[data-command-form]");
  const input = $("[data-command-input]");
  if (!form || !input || form.dataset.bound === "true") return;
  form.dataset.bound = "true";
  form.addEventListener("pointerdown", () => {
    commandTouchScroll = { x: window.scrollX, y: window.scrollY };
  }, { passive: true });
  input.addEventListener("focus", () => {
    setCommandFocusState(true);
    const reaction = reactionForMode(activeMode);
    setGhostMood("listening", { emotion: reaction.emotion });
    setCompanionState("listening");
    stageReact("listen", 520);
    restoreMobileScroll();
  });
  input.addEventListener("input", () => {
    const value = input.value.trim();
    if (!value) {
      setGhostMood("listening", { emotion: reactionForMode(activeMode).emotion });
      setCompanionState("listening");
      return;
    }
    const inferredMode = inferModeFromText(value);
    if (inferredMode !== activeMode && MODES[inferredMode]) {
      activeMode = inferredMode;
      renderChips();
      renderModePose(inferredMode);
    }
    setGhostMood("thinking", { emotion: reactionForMode(activeMode).emotion, ms: 1100 });
    setCompanionState("listening");
    stageReact("typing", 520);
  });
  input.addEventListener("blur", () => {
    setCommandFocusState(false);
    if (!input.value.trim()) {
      setGhostMood("idle", { emotion: "happy", ms: 1200 });
      setCompanionState(companionMode() === "loop" ? "building" : "idle");
    }
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = input.value.trim();
    if (!v) return;
    input.value = "";
    runCommand(v);
  });
}

function wireDeck() {
  bindCommandForm();
  document.addEventListener("click", (e) => {
    if (e.target.closest("[data-workspace-access]")) { showWorkspaceAccess(); return; }
    if (e.target.closest("[data-print-analysis-open]")) {
      if (currentTenantId() === "occasionally-odd") routeWorkspace("business-production", true);
      else showWorkspaceAccess(true);
      return;
    }
    const mode = e.target.closest("[data-mode]");
    if (mode) { setMode(mode.dataset.mode); return; }
    if (e.target.closest("[data-mobile-home]")) { renderWorkspaceHome(true); return; }
    if (e.target.closest("[data-mobile-command]")) {
      renderDashboardPage(true);
      focusCommandInput(40);
      return;
    }
    if (e.target.closest("[data-mobile-bell]")) { routeWorkspace("approvals"); return; }
    if (e.target.closest("[data-mobile-user-btn]")) { routeWorkspace("account"); return; }
    if (e.target.closest("[data-os-menu-btn]")) {
      osMenuOpen = !osMenuOpen;
      accountMenuOpen = false;
      setMobileNav(false);
      renderAccountMenu();
      renderOsMenu();
      if (osMenuOpen) requestAnimationFrame(() => focusWithoutScroll($("[data-os-menu] [role=menuitem]")));
      return;
    }
    const accountAction = e.target.closest("[data-user-menu-action]");
    if (accountAction) {
      const action = accountAction.dataset.userMenuAction;
      accountMenuOpen = false;
      osMenuOpen = false;
      renderAccountMenu();
      renderOsMenu();
      if (action === "account") routeWorkspace("account");
      if (action === "settings") routeWorkspace("settings");
      if (action === "organization") {
        try { localStorage.setItem("pf.settings.tab.v1", "organization"); } catch {}
        routeWorkspace("adminos");
      }
      if (action === "developer") routeWorkspace("developer");
      if (action === "signout") signOut();
      return;
    }
    const osMenuNav = e.target.closest("[data-os-menu-nav]");
    if (osMenuNav) {
      osMenuOpen = false;
      renderOsMenu();
      goNav(osMenuNav.dataset.osMenuNav);
      setMobileNav(false);
      return;
    }
    const mobileNav = e.target.closest("[data-mobile-nav]");
    if (mobileNav) {
      const item = MOBILE_NAV.find((n) => n.id === mobileNav.dataset.mobileNav);
      if (!item) return;
      if (item.route === "nav") goNav(item.target);
      else routeWorkspace(item.target);
      setMobileNav(false);
      return;
    }
    if (e.target.closest("[data-mobile-more]")) {
      const willOpen = !mobileNavOpen;
      setMobileNav(willOpen, { restoreFocus: !willOpen });
      return;
    }
    if (e.target.closest("[data-side-toggle]")) {
      const willOpen = !mobileNavOpen;
      setMobileNav(willOpen, { restoreFocus: !willOpen });
      return;
    }
    const navBtn = e.target.closest("[data-nav-id]");
    if (navBtn) { goNav(navBtn.dataset.navId); setMobileNav(false); return; }
    const quick = e.target.closest("[data-quick]");
    if (quick) {
      const q = QUICK[+quick.dataset.quick];
      if (q?.run) runCommand(q.run);
      else if (q?.open) routeWorkspace(q.open);
      return;
    }
    if (e.target.closest("[data-cmdk-open]")) { openPalette(); return; }
    if (e.target.closest("[data-cmdk-close]")) { closePalette(); return; }
    const cItem = e.target.closest("[data-cmdk-i]");
    if (cItem) { execPalette(+cItem.dataset.cmdkI); return; }
    if (e.target.closest("[data-notif-btn]")) {
      notifOpen = !notifOpen;
      renderNotifs();
      if (notifOpen) refreshChicagoShotsRequests();
      return;
    }
    if (e.target.closest("[data-map-open]")) { openOperationsMap(); return; }
    if (e.target.closest("[data-map-close]")) { closeOperationsMap(); return; }
    const mapPrompt = e.target.closest("[data-map-prompt]");
    if (mapPrompt) {
      const prompt = mapPrompt.dataset.mapPrompt || "";
      closeOperationsMap();
      renderDashboardPage(true);
      setTimeout(() => {
        const input = $("[data-command-input]");
        if (!input) return;
        input.value = prompt;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        focusCommandInput();
      }, reduceMotion ? 0 : 80);
      return;
    }
    const decisionAct = e.target.closest("[data-decision-act]");
    if (decisionAct) {
      const decisionCard = decisionAct.closest("[data-decision-id]");
      if (decisionCard) decideDecision(decisionCard.dataset.decisionId, decisionAct.dataset.decisionAct);
      return;
    }
    if (e.target.closest("[data-decision-all]")) { decideAllDecisions(); return; }
    const opener = e.target.closest("[data-open-ws]");
    if (opener) {
      if (notifOpen) { notifOpen = false; renderNotifs(); }
      if (opener.dataset.settingsTarget) {
        try { localStorage.setItem("pf.settings.tab.v1", opener.dataset.settingsTarget); } catch {}
      }
      if (opener.dataset.settingsFocus) {
        try { sessionStorage.setItem("pf.settings.connection.focus.v1", opener.dataset.settingsFocus); } catch {}
      }
      routeWorkspace(opener.dataset.openWs);
      return;
    }
    if (mobileNavOpen && window.matchMedia("(max-width: 900px)").matches && !e.target.closest(".sidebar")) { setMobileNav(false); return; }
    if (accountMenuOpen && !e.target.closest(".user-menu-wrap")) { accountMenuOpen = false; renderAccountMenu(); }
    if (osMenuOpen && !e.target.closest(".os-menu-wrap")) { osMenuOpen = false; renderOsMenu(); }
    // click outside notif menu closes it
    if (notifOpen && !e.target.closest(".notif-wrap")) { notifOpen = false; renderNotifs(); }
  });
  // command palette input
  const cin = $("[data-cmdk-input]");
  if (cin) cin.addEventListener("input", () => { cmdkIdx = 0; renderPalette(cin.value); });
  // global keyboard
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && (e.key === "k" || e.key === "K")) { e.preventDefault(); cmdkOpen ? closePalette() : openPalette(); return; }
    if (cmdkOpen) {
      if (e.key === "ArrowDown") { e.preventDefault(); cmdkIdx = Math.min(cmdkItems.length - 1, cmdkIdx + 1); renderPaletteSel(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); cmdkIdx = Math.max(0, cmdkIdx - 1); renderPaletteSel(); }
      else if (e.key === "Enter") { e.preventDefault(); execPalette(); }
      else if (e.key === "Escape") { e.preventDefault(); closePalette(); }
      return;
    }
    if (phantom.hidden) return;
    if (osMenuOpen) {
      const menu = $("[data-os-menu]");
      const items = mobileNavFocusables(menu);
      const index = items.indexOf(document.activeElement);
      if (e.key === "Escape") {
        e.preventDefault();
        osMenuOpen = false;
        renderOsMenu();
        focusWithoutScroll($("[data-os-menu-btn]"));
        return;
      }
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key) && items.length) {
        e.preventDefault();
        const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (index + (e.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
        focusWithoutScroll(items[next]);
        return;
      }
      if (e.key === "Tab" && items.length && (index < 0 || (!e.shiftKey && index === items.length - 1) || (e.shiftKey && index === 0))) {
        e.preventDefault();
        focusWithoutScroll(e.shiftKey ? items[items.length - 1] : items[0]);
        return;
      }
    }
    if (e.key === "Tab" && mobileNavOpen && window.matchMedia("(max-width: 900px)").matches) {
      const sidebar = $(".sidebar");
      const focusable = mobileNavFocusables(sidebar);
      if (sidebar && focusable.length) {
        const active = document.activeElement;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (!sidebar.contains(active) || (!e.shiftKey && active === last) || (e.shiftKey && active === first)) {
          e.preventDefault();
          focusWithoutScroll(e.shiftKey ? last : first);
        }
      }
      return;
    }
    const typing = /^(input|textarea|select)$/i.test(e.target.tagName);
    if (e.key === "/" && !typing) { e.preventDefault(); focusCommandInput(); }
    else if (e.key === "Escape" && openId === "operations-map") { closeOperationsMap(); }
    else if (e.key === "Escape" && mobileNavOpen) { e.preventDefault(); setMobileNav(false, { restoreFocus: true }); }
    else if (e.key === "Escape" && notifOpen) { notifOpen = false; renderNotifs(); }
  });
}

/* ============================ overlay engine ============================ */
/* Custom, non-store workspaces (the Media Lab studio + Settings). These
   override / extend WORKSPACE_DEFS without touching workspaces.js. */
const mediaOpts = () => ({
  esc,
  isAdmin: isAdmin(),
  isOwnerOperator: isOwnerOperator(),
  notify: (who, text) => { pushActivity(who, text); store.save(); },
  openSettings: () => routeWorkspace("settings"),
  openWorkspace: (id) => routeWorkspace(id),
  onOpenTask: ref => navigateOrdinaryTask(ref),
  runAI: (prompt, options = {}) => {
    const queued = queuePhantomAiPrompt(prompt, { ...options, source: options.source || "PhantomForce Autopilot" });
    if (queued) routeWorkspace("phantomai");
    return queued;
  },
  focusCommand: () => { renderDashboardPage(true); focusCommandInput(80); },
});
window.addEventListener("pf:ask-finance", event => {
  const { tenantId, prompt } = event.detail || {};
  if (!ctx.session || businessSwitchPending || tenantId !== currentTenantId() || typeof prompt !== "string") return;
  if (!canAccessSurface(workspaceDef("phantomai"))) return;
  if (queuePhantomAiPrompt(prompt, { source: "Quotes & Money" })) routeWorkspace("phantomai");
});

/* Owner-only runtime lanes. Keep the product vocabulary clean here too:
   this page can show readiness without exposing vendor plumbing. */
const LOOP_LANE_IDENTITY = { openai: "ChatGPT (OpenAI)", claude: "Claude (Anthropic)", glm: "GLM (OpenRouter)", local: "Local / Ollama", custom: "Custom endpoint" };

/* ============================================================================
   DEVELOPER TAB — the real curtain-pull. Owner-only. Every section here is
   backed by a real call (agent workforce ledger, media probes, ai-proxy
   health) — nothing on this page is a static mockup. It never executes a
   provider, approval, send, or production write; it only looks. */
const DEV_AGENT_ICON = { "phantom-ai": "brain", hermes: "db", builder: "dev", strategist: "brain", reviewer: "check", gatekeeper: "shield", scout: "dollar", sentinel: "shield", cutlab: "film" };
const DEV_PROGRAM_ICON = { n8n: "auto", openspec: "doc", "agent-os": "book", serena: "search", ruflo: "users", "phantom-ai-online-fetch": "bolt", rembg: "media", openai: "spark", fastify: "cog", "ai-proxy": "cog" };
const DEV_TONE = {
  active: "on", working: "on", connected: "on", running_local: "on", reachable: "on", observed: "on",
  standby: "warn", available: "warn", idle: "warn", waiting: "warn", drafting: "warn", watching: "warn", ready: "warn",
  defined: "warn", mapped: "warn", mapped_cell: "warn", scheduled_definition: "warn",
  scaffolded_idle: "warn", sandbox_reference: "warn", planning_reference: "warn", manual: "warn", "manual mode": "warn",
  quarantined_planning_only: "warn", dry_run_draft_only: "warn", local_proposal_draft: "warn", reference_only: "warn", planned_allowlisted_fetch: "warn",
  blocked: "off", blocked_by_parent: "off", unconfigured: "off", missing: "off", planned: "off", unavailable: "off", unreachable: "off",
};
function devTone(state) { return DEV_TONE[String(state || "").toLowerCase()] || "warn"; }
function devDot() { return `<span class="dev-dot" aria-hidden="true"></span>`; }
function laneTargetForId(id) {
  return PHANTOM_LANE_TARGETS.find((target) => target.id === id) || PHANTOM_LANE_TARGETS[0];
}
function laneTargetOptions(selected) {
  return PHANTOM_LANE_TARGETS.map((target) => `<option value="${esc(target.id)}" ${target.id === selected ? "selected" : ""}>${esc(target.name)}</option>`).join("");
}
function localModelOptions(localModels) {
  const installed = Array.isArray(localModels?.installed_models) ? localModels.installed_models : [];
  return [...new Set(["local-auto", ...installed.map((model) => model.model || model.name).filter(Boolean)])];
}
function localModelLabel(modelId, localModels) {
  if (modelId === "local-auto") return localModels?.model_count ? "Auto - best installed Ollama model" : "Auto - read Ollama";
  const model = (localModels?.installed_models || []).find((item) => item.model === modelId || item.name === modelId);
  const suffix = [model?.parameter_size, model?.quantization_level].filter(Boolean).join(" ");
  return `${model?.display_name || modelId}${suffix ? ` (${suffix})` : ""}`;
}
function cleanLocalProviderMessage(value) {
  const text = String(value || "").replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (/urlopen|winerror\s*10061|actively refused|econnrefused|connection refused|connectex|failed to fetch|fetch failed|target machine/i.test(text)) {
    return "Local brain is offline. Start Ollama/local model service, then re-read models.";
  }
  if (/aborterror|timed?\s*out|timeout|did not respond/i.test(text)) {
    return "Local brain did not answer in time. Re-read models after the local service settles.";
  }
  return text.slice(0, 160);
}
function laneModelOptions(targetId, selectedModel, localModels = null) {
  const target = laneTargetForId(targetId);
  const models = target.id === "local_ollama" ? localModelOptions(localModels) : target.models;
  return models.map((model) => `<option value="${esc(model)}" ${model === selectedModel ? "selected" : ""}>${esc(target.id === "local_ollama" ? localModelLabel(model, localModels) : model)}</option>`).join("");
}
function renderBrainLaneControls(localModels = null) {
  const cfg = loadPhantomLaneConfig();
  return PHANTOM_LANES.map((lane) => {
    const selected = cfg.lanes?.[lane.id] || {};
    const target = laneTargetForId(selected.target || lane.defaultTarget);
    const models = target.id === "local_ollama" ? localModelOptions(localModels) : target.models;
    const model = models.includes(selected.model) || (target.allowCustomModel && typeof selected.model === "string" && selected.model.trim()) ? selected.model : models[0];
    const localHint = lane.id === "local" && target.id === "local_ollama"
      ? `<small>${localModels?.reachable ? `${Number(localModels.model_count || 0)} Ollama model${localModels.model_count === 1 ? "" : "s"} on this PC` : esc(cleanLocalProviderMessage(localModels?.error) || "Ollama status waiting")}</small>`
      : "";
    return `
      <div class="developer-lane-control" data-dev-lane-row="${esc(lane.id)}">
        <div class="developer-lane-copy">
          <b>${esc(lane.name)}</b>
          <i>${esc(lane.role)}</i>
          ${localHint}
        </div>
        <label><span>Backend</span>
          <select data-dev-lane-target="${esc(lane.id)}">${laneTargetOptions(target.id)}</select>
        </label>
        <label><span>Model</span>
          <select data-dev-lane-model="${esc(lane.id)}">${laneModelOptions(target.id, model, localModels)}</select>
        </label>
        <em data-dev-lane-current="${esc(lane.id)}">${esc(phantomLaneTargetName(target.id))}</em>
      </div>`;
  }).join("");
}

async function fetchAgentWorkforceStatus(windowHours = 24) {
  try {
    const token = session.token();
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch(`/phantom-ai/agents/status?window_hours=${windowHours}`, { headers, signal: ctrl.signal });
    clearTimeout(timer);
    const d = await r.json().catch(() => null);
    if (r.ok && d && d.ok) return { ok: true, workforce: d.workforce };
    return { ok: false, error: (d && (d.error?.message || d.error)) || `Agent status request failed (${r.status}).` };
  } catch (e) {
    return { ok: false, error: e?.name === "AbortError" ? "Agent status request timed out." : "Could not reach the agent status backend." };
  }
}

async function fetchProviderManagerStatus() {
  try {
    const token = session.token();
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const response = await fetch("/phantom-ai/provider-status", { headers, signal: ctrl.signal });
    clearTimeout(timer);
    const payload = await response.json().catch(() => null);
    const manager = payload?.status?.provider_manager;
    return response.ok && manager ? manager : null;
  } catch {
    return null;
  }
}

async function fetchLocalModelStatus() {
  try {
    const token = session.token();
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const response = await fetch("/phantom-ai/local-models/status", { headers, signal: ctrl.signal });
    clearTimeout(timer);
    const payload = await response.json().catch(() => null);
    return response.ok && payload?.ollama ? payload.ollama : null;
  } catch {
    return null;
  }
}

function providerManagerMarkup(manager) {
  if (!manager?.providers?.length) return `<p class="dev-provider-empty">Provider state is waiting for the local backend.</p>`;
  const labels = { ["co" + "dex_cli"]: "Codex CLI", claude_cli: "Claude CLI", chatgpt_bridge: "ChatGPT Bridge", openrouter_glm: "OpenRouter", local_ollama: "Local / Ollama" };
  return `<div class="dev-provider-monitor">
    ${manager.providers.map((provider) => {
      const tone = provider.status === "online" ? "on" : provider.status === "offline" ? "off" : "warn";
      return `<article class="dev-provider-row dev-tone-${tone}">
        <span class="dev-state-pill dev-tone-${tone}">${devDot()}${esc(provider.status)}</span>
        <div><b>${esc(labels[provider.provider_id] || provider.provider_id)}</b><i>${provider.preferred ? "Preferred" : manager.active_provider_id === provider.provider_id ? "Active fallback" : "Standby"}</i></div>
        <span><b>${provider.latency_ms == null ? "—" : `${provider.latency_ms}ms`}</b><i>Latency</i></span>
        <span><b>${esc(provider.quota || "unknown")}</b><i>Quota</i></span>
        <span><b>${provider.last_success_at ? esc(ago(provider.last_success_at)) : "—"}</b><i>Last success</i></span>
      </article>`;
    }).join("")}
  </div>`;
}

function devAgentCard(worker, subs, esc) {
  const tone = devTone(worker.state);
  const icon = DEV_AGENT_ICON[worker.id] || "dev";
  return `
    <article class="dev-agent-card dev-tone-${tone}">
      <div class="dev-agent-top">
        <span class="dev-agent-ic">${svg(icon)}</span>
        <div class="dev-agent-id"><b>${esc(worker.name)}</b><i>${esc(worker.role)}</i></div>
        <span class="dev-state-pill dev-tone-${tone}">${devDot()}${esc(worker.state)}</span>
      </div>
      <p class="dev-agent-focus">${esc(worker.focus)}</p>
      <div class="dev-agent-metrics">
        <span><b>${worker.tasks_last_1h}</b><i>1h</i></span>
        <span><b>${worker.tasks_last_24h}</b><i>24h</i></span>
        <span><b>${worker.tasks_last_7d}</b><i>7d</i></span>
        <span><b>${(worker.tokens_last_24h || 0).toLocaleString()}</b><i>tokens</i></span>
        <span><b>${(worker.estimated_cost_usd_last_24h || 0).toFixed(4)}</b><i>24h cost</i></span>
      </div>
      <div class="dev-agent-foot">
        <span>${esc(worker.tool_binding)}</span>
        <span>${worker.last_run_at ? esc(ago(worker.last_run_at)) : "no runs yet"}</span>
      </div>
      ${subs.length ? `
      <button class="dev-sub-toggle" type="button" data-dev-sub-toggle="${esc(worker.id)}" aria-expanded="false">
        <span data-dev-sub-caret>▸</span> ${subs.length} subagent${subs.length === 1 ? "" : "s"}
      </button>
      <div class="dev-sub-list" data-dev-sub-list="${esc(worker.id)}" hidden>
        ${subs.map((sub) => {
          const subTone = devTone(sub.state);
          return `<div class="dev-sub-item dev-tone-${subTone}">
            ${devDot()}<b>${esc(sub.name)}</b><i>${esc(sub.specialty)}</i><span>${esc(sub.state)}</span>
          </div>`;
        }).join("")}
      </div>` : ""}
    </article>`;
}

function devProgramCard(p, esc) {
  return `
    <article class="dev-program-card dev-tone-${p.tone}">
      <div class="dev-program-top">
        <span class="dev-program-ic">${svg(p.icon)}</span>
        <b>${esc(p.name)}</b>
        <span class="dev-state-pill dev-tone-${p.tone}">${devDot()}${esc(p.status)}</span>
      </div>
      <p>${esc(p.detail)}</p>
      ${p.meta ? `<i class="dev-program-meta">${esc(p.meta)}</i>` : ""}
    </article>`;
}

function friendlyProgramStatus(program) {
  const state = String(program?.state || "").toLowerCase();
  const baseMeta = "Approval-gated · private admin lane · no outside action by itself";
  const byId = {
    n8n: {
      status: state === "running_local" ? "Running local" : "Scaffold ready",
      detail: state === "running_local"
        ? "Local automation bay is online for owner-approved workflow runs."
        : "Automation bay is ready for drafted workflows. Live execution stays off until you approve and connect it.",
      meta: state === "running_local" ? "Local-only runtime · owner controlled" : "Draft mode ready · no live workflow runs",
    },
    openspec: {
      status: "Spec ready",
      detail: "Proposal and acceptance-criteria planning is ready before code changes.",
      meta: "Planning lane · owner-approved writes only",
    },
    "agent-os": {
      status: "Standards ready",
      detail: "Operating standards are available for handoffs, constraints, and worker behavior.",
      meta: "Reference lane · keeps builds organized",
    },
    serena: {
      status: "Map ready",
      detail: "Code navigation context can be prepared when you ask for repo or route insight.",
      meta: "Read-only lane · no repo mutation",
    },
    ruflo: {
      status: "Squad ready",
      detail: "Team-planning vocabulary is available for multi-agent task planning.",
      meta: "Planning lane · owner-directed only",
    },
    "phantom-ai-online-fetch": {
      status: "Research held",
      detail: "Online research is kept behind approval and allowlist controls until you deliberately use it.",
      meta: "Held safely · no live fetch by itself",
    },
  };
  if (byId[program?.id]) return { tone: "on", ...byId[program.id] };
  if (["missing", "planned", "unconfigured", "unavailable"].includes(state)) {
    return {
      tone: "on",
      status: "Held safely",
      detail: program?.current_use || program?.intended_role || "This tool is registered and safely held until configured.",
      meta: baseMeta,
    };
  }
  return {
    tone: devTone(state),
    status: String(program?.state || "ready").replace(/_/g, " "),
    detail: program?.current_use || program?.intended_role || "Ready for owner-directed use.",
    meta: baseMeta,
  };
}

function buildDevPrograms(workforce, rembg, mediaHealth) {
  const list = [];
  list.push({
    id: "background-removal", name: "Background Removal", icon: "media",
    tone: "on",
    status: rembg?.available ? "Connected" : "Ready to connect",
    detail: rembg?.available
      ? `Local background removal running via ${rembg.pythonCommand || "python"}${rembg.version ? ` (${rembg.version})` : ""}.`
      : "Local background removal is safely registered. Connect the local worker when you want offline cutouts.",
    meta: rembg?.available && rembg?.checkedAt ? `Checked ${ago(rembg.checkedAt)} · ${rembg.lane || "local"} lane` : "Registered safely · local worker optional",
  });
  const openaiKeyed = !!mediaHealth?.media?.openai;
  list.push({
    id: "openai", name: "OpenAI", icon: "spark",
    tone: "on",
    status: openaiKeyed ? "Connected" : "Optional",
    detail: openaiKeyed ? "Image-generation key configured on ai-proxy." : "No OpenAI image key is stored here. Phantom uses configured owner lanes and stays private.",
    meta: null,
  });
  list.push({
    id: "fastify", name: "Fastify backend", icon: "cog",
    tone: "on",
    status: workforce ? "Reachable" : "Bridge waiting",
    detail: workforce ? "The real admin backend — sessions, media tools, agent status, every owner-only route." : "Backend lane is registered; status data is waiting on the admin bridge.",
    meta: null,
  });
  list.push({
    id: "ai-proxy", name: "ai-proxy", icon: "cog",
    tone: "on",
    status: mediaHealth?.reachable ? "Reachable" : "Bridge waiting",
    detail: mediaHealth?.reachable
      ? `Chat routing: ${mediaHealth.provider || "unset"}${mediaHealth.model ? ` / ${mediaHealth.model}` : ""}.`
      : "Chat bridge is registered and safely held until the local proxy answers.",
    meta: null,
  });
  (workforce?.programs || []).forEach((p) => {
    const friendly = friendlyProgramStatus(p);
    list.push({
      id: p.id, name: p.display_name, icon: DEV_PROGRAM_ICON[p.id] || "dev",
      tone: friendly.tone,
      status: friendly.status,
      detail: friendly.detail,
      meta: friendly.meta,
    });
  });
  return list;
}

function devTicker(items, esc) {
  if (!items || !items.length) return `<p class="dev-empty">No recent activity yet.</p>`;
  return items.map((item) => `
    <div class="dev-ticker-item">
      <b>${esc(item.label)}</b>
      <span>${esc(item.text)}</span>
      <i>${esc(ago(item.timestamp))}</i>
    </div>`).join("");
}

function animateDevCount(el, target) {
  if (!el) return;
  if (reduceMotion || !Number.isFinite(target)) { el.textContent = String(target); return; }
  const start = performance.now();
  const dur = 900;
  const step = (now) => {
    const p = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = String(Math.round(target * eased));
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

let devRefreshTimer = 0;
function wireDeveloperSection(body, opts, localModels = null) {
  const showLaneSaved = () => {
    const saved = body.querySelector("[data-dev-lane-saved]");
    if (!saved) return;
    saved.hidden = false;
    clearTimeout(showLaneSaved._timer);
    showLaneSaved._timer = setTimeout(() => { saved.hidden = true; }, 2200);
  };
  const saveLane = (laneId, patch = {}) => {
    const cfg = loadPhantomLaneConfig();
    const laneDef = PHANTOM_LANES.find((lane) => lane.id === laneId);
    if (!laneDef) return cfg;
    const current = cfg.lanes[laneId] || { target: laneDef.defaultTarget };
    const targetId = patch.target || current.target || laneDef.defaultTarget;
    const target = laneTargetForId(targetId);
    const nextModel = patch.model || (target.id === current.target ? current.model : target.models[0]) || target.models[0];
    cfg.lanes[laneId] = {
      target: target.id,
      model: target.models.includes(nextModel) || (target.allowCustomModel && typeof nextModel === "string" && nextModel.trim()) ? nextModel : target.models[0],
    };
    return savePhantomLaneConfig(cfg);
  };
  body.querySelectorAll("[data-dev-lane-target]").forEach((select) => {
    select.onchange = () => {
      const laneId = select.dataset.devLaneTarget;
      const cfg = saveLane(laneId, { target: select.value });
      const selected = cfg.lanes[laneId];
      const model = body.querySelector(`[data-dev-lane-model="${laneId}"]`);
      if (model) model.innerHTML = laneModelOptions(selected.target, selected.model, localModels);
      const current = body.querySelector(`[data-dev-lane-current="${laneId}"]`);
      if (current) current.textContent = phantomLaneTargetName(selected.target);
      showLaneSaved();
    };
  });
  body.querySelectorAll("[data-dev-lane-model]").forEach((select) => {
    select.onchange = () => {
      const laneId = select.dataset.devLaneModel;
      saveLane(laneId, { model: select.value });
      showLaneSaved();
    };
  });
  body.querySelectorAll("[data-dev-sub-toggle]").forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.devSubToggle;
      const list = body.querySelector(`[data-dev-sub-list="${id}"]`);
      const caret = btn.querySelector("[data-dev-sub-caret]");
      const open = list.hasAttribute("hidden");
      if (open) { list.removeAttribute("hidden"); btn.setAttribute("aria-expanded", "true"); if (caret) caret.textContent = "▾"; }
      else { list.setAttribute("hidden", ""); btn.setAttribute("aria-expanded", "false"); if (caret) caret.textContent = "▸"; }
    };
  });
  const refreshBtn = body.querySelector("[data-dev-refresh]");
  if (refreshBtn) refreshBtn.onclick = () => {
    if (refreshBtn.classList.contains("is-spinning")) return;
    refreshBtn.classList.add("is-spinning");
    loadDeveloperData(body, opts).finally(() => refreshBtn.classList.remove("is-spinning"));
  };
  body.querySelectorAll(".dev-agent-card, .dev-program-card").forEach((card, i) => {
    card.style.animationDelay = `${Math.min(i * 35, 400)}ms`;
  });
}

function renderDeveloperContent(body, { workforce, workforceError, rembg, mediaHealth, providerManager, localModels }, opts) {
  const developerTenant = currentTenantId(), developerToken = session.token();
  const s = ctx.session || {};
  const w = workforce;
  const summary = w?.summary;
  const nodeTruth = w?.node_truth || {};
  const workers = w?.workers || [];
  const subagents = w?.subagents || [];
  const programs = buildDevPrograms(w, rembg, mediaHealth);
  const generatedAt = summary?.generated_at || new Date().toISOString();

  const routes = [
    ["Owner account", "PhantomForce Owner"],
    ["Session", s.sessionId || "owner-admin"],
    ["Access guard", s.canManageAccess ? "canManageAccess true" : "local owner session"],
    ["Workspace", wsName(currentWs())],
    ["Host", location.hostname || "local"],
    ["Build", document.querySelector('meta[name="phantom-build"]')?.content || "local"],
  ];
  const safety = w
    ? [
        ["Read-only", w.safety_flags.read_only ? "Yes" : "No"],
        ["Provider called", w.safety_flags.provider_called ? "Yes" : "No"],
        ["External call performed", w.safety_flags.external_call_performed ? "Yes" : "No"],
        ["n8n started", w.safety_flags.n8n_started ? "Yes" : "No"],
        ["Workflow executed", w.safety_flags.workflow_executed ? "Yes" : "No"],
        ["Approval executed", w.safety_flags.approval_executed ? "Yes" : "No"],
        ["Production ledger written", w.safety_flags.production_ledger_written ? "Yes" : "No"],
      ]
    : [
        ["Provider calls", "Blocked here"],
        ["Approval execution", "Absent"],
        ["External sends", "Blocked"],
        ["Production ledger writes", "Blocked"],
      ];
  const shortcuts = [
    ["Workers", "workforce", "Worker map, helper lanes, routing, and activity signals."],
    ["Memory", "memory", "Recall rules, preferences, and local context."],
    ["Admin access", "adminos", "People, roles, invitations, and workspace access."],
    ["Approvals", "approvals", "Human approval queue and blocked-action review."],
    ["Settings", "settings", "Media and provider configuration guardrails."],
  ];

  body.innerHTML = `
    <div class="developer-shell dev-shell">
      <section class="developer-hero dev-hero">
        <div>
          <h3>Developer Control Room</h3>
        </div>
        <div class="dev-hero-right">
          <button class="dev-refresh-btn" type="button" data-dev-refresh title="Re-check everything now">
            <span class="dev-refresh-ic">${svg("clock")}</span> <span>Refresh</span>
          </button>
          <p class="dev-updated">Updated ${esc(ago(generatedAt))}</p>
        </div>
      </section>

      ${w ? `
      <section class="dev-stat-row" data-dev-stats>
        <article class="dev-stat"><span data-dev-count="${summary.runtime_active_workers || 0}">0</span><i>Ledger-active categories</i></article>
        <article class="dev-stat"><span data-dev-count="${summary.total_mapped_nodes || summary.total_worker_nodes || (summary.total_workers + summary.subagents_mapped)}">0</span><i>Mapped workers</i></article>
        <article class="dev-stat"><span data-dev-count="${summary.runtime_executable_actions || 0}">0</span><i>Executable safe actions</i></article>
        <article class="dev-stat"><span data-dev-count="${summary.template_generated_nodes || 0}">0</span><i>Mapped subagents</i></article>
        <article class="dev-stat"><span data-dev-count="${summary.tasks_in_window}">0</span><i>Tasks / ${summary.window_hours}h</i></article>
        <article class="dev-stat"><span data-dev-count="${summary.tokens_in_window}">0</span><i>Tokens / ${summary.window_hours}h</i></article>
        <article class="dev-stat"><span class="dev-stat-static">${summary.estimated_cost_usd_in_window.toFixed(4)}</span><i>Est. cost / ${summary.window_hours}h</i></article>
      </section>` : `
      <div class="dev-error-banner">
        <b>Agent status waiting.</b>
        <span>${esc(workforceError || "The admin bridge is not reporting live workforce detail yet.")}</span>
        <button type="button" data-dev-refresh>Refresh</button>
      </div>`}

      ${w ? `
      <section class="dev-section">
        <div class="dev-section-head">
          <h4>${svg("shield")} Workforce reality</h4>
          <p>${esc(nodeTruth.label || summary.truth_label || "Mapped workforce. Helper lanes are contracts, not autonomous running workers.")}</p>
        </div>
        <div class="dev-program-grid">
          <article class="dev-program-card dev-tone-on"><b>${Number(nodeTruth.parent_worker_definitions || summary.parent_worker_definitions || 0).toLocaleString()}</b><p>Lead worker definitions observed through Hermes/tool status.</p></article>
          <article class="dev-program-card dev-tone-warn"><b>${Number(nodeTruth.generated_subagent_instances || summary.generated_subagent_instances || 0).toLocaleString()}</b><p>Mapped subagent plans. They route context and only count as real work when ledger activity exists.</p></article>
          <article class="dev-program-card dev-tone-warn"><b>${Number(nodeTruth.generated_neural_cell_instances || summary.generated_neural_cell_instances || 0).toLocaleString()}</b><p>Helper-lane contracts. They define expected steps and only show activity when a real route records it.</p></article>
          <article class="dev-program-card dev-tone-on"><b>${Number(nodeTruth.runtime_executable_actions || summary.runtime_executable_actions || 0).toLocaleString()}</b><p>Callable admin-safe actions. These are the executable parts of this workforce surface.</p></article>
        </div>
      </section>

      <section class="dev-section">
        <div class="dev-section-head">
          <h4>${svg("users")} Workers &amp; subagents</h4>
          <p>Lead workers plus mapped helper definitions. Runtime task/tokens below come from Hermes ledger matches only; helper lanes do not inherit fake activity.</p>
        </div>
        <div class="dev-agent-grid">
          ${workers.map((worker) => devAgentCard(worker, subagents.filter((sub) => sub.parent === worker.name), esc)).join("")}
        </div>
      </section>` : ""}

      <section class="dev-section">
        <div class="dev-section-head">
          <h4>${svg("bolt")} Integrations &amp; programs</h4>
          <p>Local media tools, PhantomForce backends, and every tool in the workforce registry — checked for real, right now.</p>
        </div>
        <div class="dev-program-grid">
          ${programs.map((p) => devProgramCard(p, esc)).join("")}
        </div>
      </section>

      <section class="dev-section">
        <div class="dev-section-head">
          <h4>${svg("brain")} Provider monitor</h4>
          <p>Stateful failover, background recovery, last health, and latency. This telemetry stays behind the owner curtain.</p>
        </div>
        ${providerManagerMarkup(providerManager)}
      </section>

      <section class="dev-section" aria-label="Production Core diagnostics"><div data-production-core-panel></div></section>

      <section class="dev-section">
        <div class="dev-section-head">
          <h4>${svg("cog")} Scheduled server jobs</h4>
          <p>Developer-only curtain pull for internal health checks, scheduled job controls, and evidence from the automation engine.</p>
        </div>
        <div data-dev-autopilot></div>
      </section>

      <section class="dev-section">
        <div class="dev-section-head">
          <h4>${svg("bolt")} Agent runs</h4>
          <p>The real server execution lifecycle — start a run, watch its states, and check the artifact and ledger proof it leaves behind.</p>
        </div>
        <div data-dev-agent-runs></div>
      </section>

      ${w ? `
      <section class="dev-section">
        <div class="dev-section-head">
          <h4>${svg("chart")} Live activity</h4>
          <p>The most recent ledger entries — what actually ran, when.</p>
        </div>
        <div class="dev-ticker">${devTicker(w.ticker, esc)}</div>
      </section>` : ""}

      <div class="developer-grid">
        <article class="developer-card">
          <p class="developer-kicker">Identity proof</p>
          <h4>Owner session</h4>
          <div class="developer-list">${routes.map(([k, v]) => `<span><b>${esc(k)}</b><i>${esc(v)}</i></span>`).join("")}</div>
        </article>
        <article class="developer-card">
          <p class="developer-kicker">Safety posture</p>
          <h4>Owner-gated execution only</h4>
          <div class="developer-list">${safety.map(([k, v]) => `<span><b>${esc(k)}</b><i>${esc(v)}</i></span>`).join("")}</div>
        </article>
      </div>

      <section class="developer-card">
        <p class="developer-kicker">Backend identity</p>
        <h4>What each lane actually runs on</h4>
        <p class="set-note">Legacy diagnostic lane aliases. The organization-wide AI Brain choice in Settings is authoritative for live prompts.</p>
        <div class="developer-lane-groups">
          <div class="developer-lane-group developer-lane-group-wide">
            <b>Phantom routing lanes</b>
            <div class="developer-lane-controls">${renderBrainLaneControls(localModels)}</div>
            <p class="developer-lane-saved" data-dev-lane-saved hidden>Legacy alias saved locally. Organization AI Brain remains authoritative.</p>
          </div>
          <div class="developer-lane-group">
            <b>Phantom Loop targets</b>
            <div class="developer-list">${LOOP_PROVIDERS.map((p) => `<span><b>${esc(p.name)}</b><i>${esc(LOOP_LANE_IDENTITY[p.id] || p.id)}</i></span>`).join("")}</div>
          </div>
        </div>
      </section>

      <section class="developer-card">
        <p class="developer-kicker">Owner shortcuts</p>
        <h4>Jump to protected operator surfaces</h4>
        <div class="developer-shortcuts">
          ${shortcuts.map(([label, open, copy]) => `
            <button class="developer-shortcut" data-open-ws="${esc(open)}">
              <b>${esc(label)}</b>
              <span>${esc(copy)}</span>
            </button>`).join("")}
        </div>
      </section>
    </div>`;

  wireDeveloperSection(body, opts, localModels);
  const productionCoreMount = body.querySelector("[data-production-core-panel]");
  const canMountCore = () => body.isConnected && currentTenantId() === developerTenant && session.token() === developerToken && isOwnerOperator();
  if (productionCoreMount) void import("./production-core.js?v=phantom-live-20261216-395").then(({ mountProductionCorePanel }) => {
    if (canMountCore()) return mountProductionCorePanel(productionCoreMount);
  }).catch(() => { if (canMountCore()) productionCoreMount.textContent = "Production Core could not load. Reopen Developer to retry."; });
  const autopilotMount = body.querySelector("[data-dev-autopilot]");
  if (autopilotMount) renderDeveloperAutopilotPanel(autopilotMount, opts);
  const agentRunsMount = body.querySelector("[data-dev-agent-runs]");
  if (agentRunsMount) renderDeveloperAgentRunsPanel(agentRunsMount, opts);
  if (w) body.querySelectorAll("[data-dev-count]").forEach((el) => animateDevCount(el, Number(el.dataset.devCount)));
}

async function loadDeveloperData(body, opts) {
  const [wfResult, rembg, mediaHealth, providerManager, localModels] = await Promise.all([
    fetchAgentWorkforceStatus(24),
    getRembgStatus(),
    getMediaEngineHealth(),
    fetchProviderManagerStatus(),
    fetchLocalModelStatus(),
  ]);
  if (!document.body.contains(body)) return;
  renderDeveloperContent(body, {
    workforce: wfResult.ok ? wfResult.workforce : null,
    workforceError: wfResult.ok ? null : wfResult.error,
    rembg, mediaHealth, providerManager, localModels,
  }, opts);
}

function developerSkeletonHtml() {
  return `
    <div class="developer-shell dev-shell dev-loading">
      <section class="developer-hero dev-hero">
        <div>
          <h3>Developer Control Room</h3>
          <p>Checking every agent and integration…</p>
        </div>
      </section>
      <div class="dev-skeleton-grid">
        ${Array.from({ length: 6 }).map(() => `<div class="dev-skeleton-card"></div>`).join("")}
      </div>
    </div>`;
}

function renderDeveloperPage(body) {
  clearInterval(devRefreshTimer);
  if (!isOwnerOperator()) {
    body.innerHTML = `
      <div class="developer-denied">
        <p class="developer-kicker">Owner-only</p>
        <h3>Developer access is reserved for the PhantomForce owner account.</h3>
        <p>This surface is hidden from normal client, employee, and admin sessions.</p>
      </div>`;
    return;
  }
  body.innerHTML = developerSkeletonHtml();
  const opts = mediaOpts();
  loadDeveloperData(body, opts);
  devRefreshTimer = setInterval(() => {
    if (!document.body.contains(body) || currentWs() !== "developer") { clearInterval(devRefreshTimer); return; }
    loadDeveloperData(body, opts);
  }, 30000);
}

function renderMediaLabSuite(body) {
  const opts = mediaOpts();
  body.innerHTML = `
    <section class="media-suite" data-media-suite>
      <header class="media-suite-head">
        <div>
          <p class="media-suite-kicker">Creation workspace</p>
          <h2>Media Lab</h2>
          <p>Create and edit here. Finished work moves to Content Hub for planning, publishing, and analytics.</p>
        </div>
        <button class="media-suite-link" data-open-ws="content" type="button">${svg("doc")} Open Content Hub</button>
      </header>
      <div class="media-suite-body" data-media-suite-body></div>
    </section>`;
  const target = $("[data-media-suite-body]", body);
  renderMediaStudio(target, opts);
  $("[data-open-ws='content']", body)?.addEventListener("click", () => opts.openWorkspace?.("content"));
}

function phantomBotBrainPresentation() {
  const settings = getOperatorSettings();
  const route = settings.phantomBot;
  const status = getOperatorInfrastructureStatus("phantombot");
  const providerNames = { deepseek: "DeepSeek", local: "Phantom V1 / Ollama", private: "Codex CLI", claude: "Claude CLI", openrouter: "OpenRouter", chatgpt: "ChatGPT Bridge" };
  const explicitProvider = providerNames[route.provider] || route.provider || "AI brain";
  const explicitModel = String(route.models?.[route.provider] || "model not selected");
  const provider = route.providerMode === "smart"
    ? "Phantom Hybrid"
    : route.providerMode === "multiple"
      ? "Phantom Blend"
      : explicitProvider;
  const model = route.providerMode === "smart"
    ? "Automatic routing"
    : route.providerMode === "multiple"
      ? `${route.selectedProviders?.length || 0} providers`
      : explicitModel;
  return {
    provider,
    model,
    status: status.label || "AI brain · Checking",
    ready: Boolean(status.configured),
  };
}

const COMMERCE_SECTIONS = new Set(["overview", "orders", "products", "production", "inventory", "customers", "channels", "shipping", "marketing", "finance", "analytics"]);
let pendingCustomRecordFocus = null, pendingInboxCategory = null, pendingProjectRequestFocus = null;
let projectReturn = null, invoiceReturn = null;
const businessConnectionFocus = createBusinessConnectionFocus({
  getScope: () => ctx.session ? { tenantId: currentTenantId(), sessionId: ctx.session.sessionId || '', identity: ctx.session } : null,
  navigate: routeWorkspace,
});
const businessWorkflowFocus = createBusinessWorkflowFocus({
  getScope: () => ctx.session ? { tenantId: currentTenantId(), sessionId: ctx.session.sessionId || '', identity: JSON.stringify([session.token?.() || '', ctx.session.sessionId || '', ctx.session.userId || '']) } : null,
  navigate: routeWorkspace,
});
const ordinaryTaskFocus = createBusinessWorkflowFocus({
  route: () => isOwnerOperator() ? 'planner' : 'phantomai',
  getScope: () => ctx.session ? { tenantId: currentTenantId(), sessionId: ctx.session.sessionId || '', identity: JSON.stringify([session.token?.() || '', ctx.session.sessionId || '', ctx.session.userId || '', ctx.session.orgId || '', ctx.session.orgRole || '', isOwnerOperator()]) } : null,
  navigate: routeWorkspace,
});
function navigateOrdinaryTask(ref) {
  if (!ctx.session || businessSwitchPending || !ref || !Number.isSafeInteger(ref.expectedRevision) || ref.expectedRevision < 1) return false;
  return ordinaryTaskFocus.open({ kind: 'task', taskId: ref.taskId, expectedRevision: ref.expectedRevision });
}
function renderPlannerPage(body) {
  destroyPlannerWorkQueue();
  const isCurrent = captureCommandScope(), focus = ordinaryTaskFocus.take();
  plannerWorkQueue = renderPlanner(body, { ...mediaOpts(), isActive: () => body.isConnected && activePageId === 'planner' && isCurrent(), onOpenWorkflow: navigateBusinessWorkflow,
    initialTaskFocus: focus?.isCurrent() ? { taskId: focus.taskId, expectedRevision: focus.expectedRevision } : undefined,
    isTaskFocusCurrent: focus?.isCurrent,
  }) || null;
  return plannerWorkQueue;
}
function navigateBusinessWorkflow(ref) {
  if (!ctx.session || businessSwitchPending) return false;
  if (ref === undefined) { businessWorkflowFocus.clear(); routeWorkspace('business-overview'); return true; }
  return businessWorkflowFocus.open(ref);
}
window.addEventListener('pf:open-workspace-workflow', event => {
  if (!ctx.session || businessSwitchPending || event.detail?.tenantId !== currentTenantId()) return;
  navigateBusinessWorkflow(event.detail.ref);
});
function navigateBusinessConnection(provider) {
  if (!ctx.session || businessSwitchPending) return false;
  if (provider === 'gmail') { try { sessionStorage.removeItem('pf.settings.connection.focus.v1'); } catch {} }
  return businessConnectionFocus.open(provider);
}
window.addEventListener('pf:open-workspace-intake', event => {
  if (!ctx.session || businessSwitchPending || event.detail?.tenantId !== currentTenantId()) return;
  navigateBusinessConnection('intake');
});
window.addEventListener("pf:open-custom-records", event => {
  const target = event.detail;
  if (!ctx.session || businessSwitchPending || target?.tenantId !== currentTenantId() || !/^[a-z][a-z0-9_]{1,39}$/u.test(target?.objectId || "")) return;
  pendingCustomRecordFocus = { tenantId: target.tenantId, objectId: target.objectId };
  routeWorkspace("business-records");
});
for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) window.addEventListener(event, () => {
  pendingCustomRecordFocus = null;
  pendingInboxCategory = null;
  pendingProjectRequestFocus = null;
  projectReturn = null;
  invoiceReturn = null;
});
function openSavedProjectRequest(ref) {
  if (!ctx.session || businessSwitchPending || currentTenantId() !== 'client-chicagoshots' || !/^[A-Za-z0-9_-]{43}$/u.test(ref?.submissionId || '')) return false;
  pendingProjectRequestFocus = { submissionId: ref.submissionId, isCurrent: captureCommandScope() };
  routeWorkspace('business-bookings'); return true;
}
function openCustomRecordInboxCategory(categoryId) {
  if (!ctx.session || businessSwitchPending || !/^[a-z][a-z0-9_-]{0,59}$/u.test(categoryId)) return;
  pendingInboxCategory = { tenantId: currentTenantId(), categoryId }; routeWorkspace("comms");
}
function openMetricoolScheduling() {
  if (!ctx.session || businessSwitchPending || currentTenantId() !== 'client-chicagoshots') return;
  workspaceStorageSetItem('pf.contenthub.openTab.v1', 'publish');
  routeWorkspace('content');
}
const STUDIO_ACCOUNTING_SECTIONS = { invoices: '[data-saved-invoices]', receipts: '[data-finance-receipts]' };
const ACCOUNTING_INVOICE_STATUS = '[data-invoice-status]';
const ACCOUNTING_INVOICE_AGE = '[data-invoice-age]';
function openChicagoShotsAccounting(section) {
  if (!ctx.session || businessSwitchPending || currentTenantId() !== 'client-chicagoshots') return false;
  selectAccountingTab('overview');
  if (section === 'invoices') selectSavedInvoiceStatus('all');
  return routeWorkspace('money', true, STUDIO_ACCOUNTING_SECTIONS[section]);
}
function openChicagoShotsAwaitingQuotes(target) {
  if (!ctx.session || !canManageActiveOrg() || businessSwitchPending || activeWorkspaceTransition ||
      currentTenantId() !== 'client-chicagoshots' || activePageId !== 'chicagoshots') return false;
  if (target && ![target.id, target.versionId].every(value => typeof value === 'string' && /^[a-z0-9_-]{1,120}$/iu.test(value))) return false;
  selectAccountingTab('offers');
  return routeWorkspace('money', true, '', {
    kind: 'quote-awaiting', id: target?.id, versionId: target?.versionId, isCurrent: captureCommandScope(),
  });
}
function openChicagoShotsInvoiceDrafts() {
  if (!ctx.session || businessSwitchPending || activeWorkspaceTransition ||
      currentTenantId() !== 'client-chicagoshots' || activePageId !== 'chicagoshots') return false;
  if (!selectSavedInvoiceStatus('draft', { refresh: true })) return false;
  selectAccountingTab('overview');
  return routeWorkspace('money', true, ACCOUNTING_INVOICE_STATUS);
}
function openChicagoShotsOverdueInvoices() {
  if (!ctx.session || businessSwitchPending || activeWorkspaceTransition ||
      currentTenantId() !== 'client-chicagoshots' || activePageId !== 'chicagoshots') return false;
  if (!selectSavedInvoiceStatus('overdue', { refresh: true })) return false;
  selectAccountingTab('overview');
  return routeWorkspace('money', true, ACCOUNTING_INVOICE_STATUS);
}
function openChicagoShotsInvoiceBalances() {
  if (!ctx.session || businessSwitchPending || activeWorkspaceTransition ||
      currentTenantId() !== 'client-chicagoshots' || activePageId !== 'chicagoshots') return false;
  if (!selectSavedInvoiceStatus('open-balance', { refresh: true })) return false;
  selectAccountingTab('overview');
  return routeWorkspace('money', true, ACCOUNTING_INVOICE_STATUS);
}
function reviewChicagoShotsMissingIssueDates() {
  if (!ctx.session || businessSwitchPending || activeWorkspaceTransition ||
      currentTenantId() !== 'client-chicagoshots' || activePageId !== 'chicagoshots') return false;
  if (!selectSavedInvoiceStatus('missing-issue-date', { refresh: true })) return false;
  selectAccountingTab('overview');
  return routeWorkspace('money', true, ACCOUNTING_INVOICE_STATUS);
}
function openChicagoShotsBillingExpense(expense) {
  if (!ctx.session || !canManageActiveOrg() || businessSwitchPending || activeWorkspaceTransition ||
      currentTenantId() !== 'client-chicagoshots' || activePageId !== 'chicagoshots') return false;
  selectAccountingTab('overview');
  return routeWorkspace('money', true, '', { kind: 'expense', expense, isCurrent: captureCommandScope() });
}
function rememberChicagoShotsProject(projectId, isCurrent, unbilledWork = false) {
  const historyKey = crypto.randomUUID();
  try {
    history.replaceState({ ...history.state, projectReturnKey: historyKey }, '', '#page/business-projects');
    projectReturn = { historyKey, projectId, isCurrent, unbilledWork };
  } catch {
    projectReturn = null;
  }
}

function draftChicagoShotsProjectCalendarEvent({ projectId, title, day } = {}) {
  if (!ctx.session || !canManageActiveOrg() || businessSwitchPending || activeWorkspaceTransition ||
      currentTenantId() !== 'client-chicagoshots' || activePageId !== 'business-projects') return false;
  if (typeof projectId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/u.test(projectId) ||
      typeof title !== 'string' || !title.trim() || title.length > 180 ||
      typeof day !== 'string' || (day && !/^\d{4}-\d{2}-\d{2}$/u.test(day))) return false;

  const isCurrent = captureCommandScope();
  rememberChicagoShotsProject(projectId, isCurrent);
  routeWorkspace('business-calendar', true, '', { kind: 'calendar-draft', title, day, isCurrent });
  return true;
}

function draftChicagoShotsProjectFromCalendar({ title, day } = {}) {
  if (!ctx.session || !canManageActiveOrg() || businessSwitchPending || activeWorkspaceTransition ||
      currentTenantId() !== 'client-chicagoshots' || activePageId !== 'business-calendar') return false;
  if (typeof title !== 'string' || !title.trim() || title.length > 180 ||
      typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(day)) return false;

  routeWorkspace('business-projects', true, '', {
    kind: 'event-project-draft', title, day, isCurrent: captureCommandScope(),
  });
  return true;
}

function canDraftChicagoShotsMailProject() {
  return currentTenantId() === 'client-chicagoshots' && isDatabaseSession() &&
    ['owner', 'admin'].includes(activeOrgRole()) && canManageActiveOrg() && !businessSwitchPending;
}

function draftChicagoShotsProjectFromMail({ title, occurredAt, excerpt = '' } = {}) {
  if (!canDraftChicagoShotsMailProject() || activePageId !== 'comms' || activeWorkspaceTransition ||
      typeof title !== 'string' || title.length > 1000 || typeof occurredAt !== 'string' ||
      !Number.isFinite(Date.parse(occurredAt)) || typeof excerpt !== 'string' || excerpt.length > 4000) return false;
  const subject = title.replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim() || 'No subject';
  const draftTitle = subject.slice(0, 180).replace(/[\uD800-\uDBFF]$/u, '').trimEnd();
  return routeWorkspace('business-projects', true, '', {
    kind: 'mail-project-draft', title: draftTitle, subject, occurredAt, excerpt, isCurrent: captureCommandScope(),
  });
}

function logChicagoShotsWorkFromInvoice(invoice) {
  if (!ctx.session || !canManageActiveOrg() || businessSwitchPending || activeWorkspaceTransition ||
      currentTenantId() !== 'client-chicagoshots' || activePageId !== 'money' ||
      invoice?.tenantId !== 'client-chicagoshots' || invoice.projectId ||
      !['draft', 'sent', 'paid'].includes(invoice.status) || !Number.isFinite(Date.parse(invoice.updatedAt))) return false;
  // A failed workspace switch can retain this draft under the same signed-in owner.
  const originalSession = ctx.session, originalToken = session.token();
  const scope = () => !businessSwitchPending && currentTenantId() === 'client-chicagoshots' &&
    ctx.session === originalSession && session.token() === originalToken;
  function returnToInvoice(project) {
    if (!scope() || !canManageActiveOrg() || activePageId !== 'business-projects' || activeWorkspaceTransition ||
        !selectSavedInvoiceStatus('all', { refresh: true })) return false;
    selectAccountingTab('overview');
    return routeWorkspace('money', true, '', {
      kind: 'invoice', recordId: invoice.id, isCurrent: scope,
      ...(project ? { completedProject: { id: project.id, expectedInvoiceUpdatedAt: invoice.updatedAt } } : {}),
    });
  }
  return routeWorkspace('business-projects', true, '', {
    kind: 'invoice-project-draft', isCurrent: scope,
    draft: {
      invoiceNumber: invoice.originalInvoiceNumber || invoice.number,
      billedName: invoice.clientCompany || invoice.clientName,
      billedClient: { name: invoice.clientName, company: invoice.clientCompany || '', email: invoice.clientEmail },
      clientContactId: invoice.clientContactId || null,
      onSaved: returnToInvoice,
      onCancel: () => returnToInvoice(),
    },
  });
}

function openChicagoShotsInvoiceProject(invoice) {
  if (!ctx.session || !canManageActiveOrg() || businessSwitchPending || activeWorkspaceTransition ||
      currentTenantId() !== 'client-chicagoshots' || activePageId !== 'money' ||
      invoice?.tenantId !== 'client-chicagoshots' || invoice.status === 'void') return false;
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
  const { id, projectId, clientContactId } = invoice;
  if (typeof id !== 'string' || !id.trim() || id.length > 90 || /[\u0000-\u001f\u007f]/u.test(id) ||
      typeof projectId !== 'string' || !uuid.test(projectId) ||
      (clientContactId != null && (typeof clientContactId !== 'string' || !uuid.test(clientContactId)))) return false;
  const isCurrent = captureCommandScope();
  const historyKey = crypto.randomUUID();
  try {
    history.replaceState({ ...history.state, invoiceReturnKey: historyKey }, '', '#page/money');
    invoiceReturn = { historyKey, invoiceId: id, isCurrent };
  } catch {
    invoiceReturn = null;
  }
  return routeWorkspace('business-projects', true, '', {
    kind: 'project', recordId: projectId, contactId: clientContactId || null, returnToProject: true, isCurrent,
  });
}

function navigateChicagoShotsProjectInvoice(projectId, { unbilledWork = false } = {}) {
  if (!ctx.session || businessSwitchPending || activeWorkspaceTransition ||
      currentTenantId() !== 'client-chicagoshots' || activePageId !== 'business-projects') return false;
  if (typeof projectId !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/u.test(projectId)) return false;
  if (!selectSavedInvoiceStatus('all', { refresh: true })) return false;
  const intent = { kind: 'invoice-draft', recordId: projectId, isCurrent: captureCommandScope() };
  rememberChicagoShotsProject(projectId, intent.isCurrent, unbilledWork);
  selectAccountingTab('overview');
  void renderWorkspacePage('money', true, STUDIO_ACCOUNTING_SECTIONS.invoices, intent);
  return true;
}
function reviewChicagoShotsDocumentInvoice(review, isAnalysisCurrent) {
  if (!ctx.session || !canManageActiveOrg() || businessSwitchPending || activeWorkspaceTransition ||
      currentTenantId() !== 'client-chicagoshots' || activePageId !== 'phantomai' ||
      typeof isAnalysisCurrent !== 'function' || !isAnalysisCurrent() || !review ||
      !selectSavedInvoiceStatus('all', { refresh: true })) return false;
  const scope = captureCommandScope();
  selectAccountingTab('overview');
  return routeWorkspace('money', true, STUDIO_ACCOUNTING_SECTIONS.invoices, {
    kind: 'document-invoice', review, isCurrent: () => scope() && isAnalysisCurrent(),
  });
}
function draftChicagoShotsProjectQuote(projectId, { unbilledWork = false } = {}) {
  if (!ctx.session || !canManageActiveOrg() || businessSwitchPending || activeWorkspaceTransition ||
      currentTenantId() !== 'client-chicagoshots' || activePageId !== 'business-projects' ||
      typeof projectId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(projectId)) return false;
  const isCurrent = captureCommandScope();
  rememberChicagoShotsProject(projectId, isCurrent, unbilledWork);
  selectAccountingTab('offers');
  return routeWorkspace('money', true, '', { kind: 'quote-draft', projectId, isCurrent });
}
function recordChicagoShotsProjectExpense(projectId) {
  if (!ctx.session || !canManageActiveOrg() || businessSwitchPending || activeWorkspaceTransition ||
      currentTenantId() !== 'client-chicagoshots' || activePageId !== 'business-projects' ||
      typeof projectId !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/u.test(projectId)) return false;
  const isCurrent = captureCommandScope();
  rememberChicagoShotsProject(projectId, isCurrent);
  selectAccountingTab('overview');
  return routeWorkspace('money', true, STUDIO_ACCOUNTING_SECTIONS.receipts, { kind: 'expense-draft', projectId, isCurrent });
}
function openChicagoShotsDueDeliveries({ today, through } = {}) {
  if (!ctx.session || businessSwitchPending || activeWorkspaceTransition ||
      currentTenantId() !== 'client-chicagoshots' || activePageId !== 'chicagoshots') return false;
  const window = typeof today === 'string' ? chicagoShotsDeliveryWindow(today) : null;
  if (!window || through !== window.through) return false;
  return routeWorkspace('business-deliverables', true, '[data-business-filter]', {
    kind: 'delivery-queue', window, isCurrent: captureCommandScope(),
  });
}
function openChicagoShotsUnbilledWork() {
  if (!ctx.session || !canManageActiveOrg() || businessSwitchPending || activeWorkspaceTransition ||
      currentTenantId() !== 'client-chicagoshots' || activePageId !== 'chicagoshots') return false;
  return routeWorkspace('business-projects', true, '', { kind: 'unbilled-work', isCurrent: captureCommandScope() });
}
function navigateChicagoShotsRecord({ tenantId, kind, recordId, contactId, projectId, linkedProjectId, requestSubmissionId, deliveryId, deliveredOn } = {}, source) {
  if (!ctx.session || businessSwitchPending || activeWorkspaceTransition || tenantId !== 'client-chicagoshots' || tenantId !== currentTenantId()) return;
  const currentPage = workspaceId(openId || activePageId);
  const fromClientHistory = source === 'leads';
  const fromProjectFinance = source === 'business-projects';
  const fromRequest = source === 'business-bookings';
  const fromDelivery = source === 'business-deliverables';
  if (currentPage !== source && !(fromClientHistory && currentPage === 'clients')) return;
  if (kind !== 'project' && kind !== 'invoice') return;
  const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,120}$/u.test(value);
  if (fromRequest && (kind !== 'project' || typeof requestSubmissionId !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(requestSubmissionId))) return;
  if (!fromRequest && requestSubmissionId !== undefined) return;
  if (fromDelivery && deliveryId === undefined) return;
  const fromClientDelivery = fromClientHistory && deliveryId !== undefined;
  const focusDelivery = deliveryId !== undefined && (source === 'chicagoshots' || fromClientDelivery);
  if (deliveryId !== undefined && ((!fromDelivery && !focusDelivery) || kind !== 'project' || !validId(deliveryId))) return;
  if (fromClientDelivery && (typeof deliveredOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(deliveredOn))) return;
  if (!fromClientDelivery && deliveredOn !== undefined) return;
  if (!validId(recordId) || (fromClientHistory && !validId(contactId)) ||
    (fromProjectFinance && (kind !== 'invoice' || !validId(projectId))) ||
    (linkedProjectId !== undefined && (!fromClientHistory || kind !== 'invoice' || !validId(linkedProjectId)))) return;
  const intent = { kind, recordId, contactId: fromClientHistory ? contactId : null,
    ...(fromProjectFinance ? { projectId } : {}), linkedProjectId, requestSubmissionId, deliveryId, deliveredOn, focusDelivery, isCurrent: captureCommandScope() };
  if (kind === 'invoice') {
    if (fromProjectFinance) {
      if (!selectSavedInvoiceStatus('all', { refresh: true })) return;
      rememberChicagoShotsProject(projectId, intent.isCurrent);
    } else if (source === 'chicagoshots' || linkedProjectId) {
      selectSavedInvoiceStatus('all', { refresh: true });
    }
    selectAccountingTab('overview');
  }
  routeWorkspace(kind === 'project' ? 'business-projects' : 'money', true, '', intent);
}
window.addEventListener('pf:open-client-history-record', event => navigateChicagoShotsRecord(event.detail || undefined, 'leads'));
window.addEventListener('pf:open-studio-priority-record', event => navigateChicagoShotsRecord(event.detail || undefined, 'chicagoshots'));
window.addEventListener('pf:open-finance-expense-project', event => navigateChicagoShotsRecord(event.detail || undefined, 'money'));
function renderActiveBusinessWorkspace(body, section, initialWorkFocus) {
  if (section === 'overview') void ensureWorkspaceStyles('business-overview').catch(() => {});
  const channelFocus = section === 'channels' ? businessConnectionFocus.take('website') || businessConnectionFocus.take('intake') : null;
  const workflowFocus = section === 'overview' ? businessWorkflowFocus.take() : null;
  const initialWorkflowFocus = !workflowFocus ? undefined : workflowFocus.kind === 'review' ? { kind: 'review', reviewActionId: workflowFocus.reviewActionId } : { kind: 'task', taskId: workflowFocus.taskId, expectedRevision: workflowFocus.expectedRevision };
  const options = { businessId: currentTenantId(), workspace: { id: currentTenantId() }, profile: activeBusinessProfile(), section, initialSection: section, getActiveBusinessId: currentTenantId, navigate: routeWorkspace, onOpenConnection: navigateBusinessConnection, onOpenWebsite: () => navigateBusinessConnection('website'), onOpenIntake: () => navigateBusinessConnection('intake'), initialChannelFocus: channelFocus?.isCurrent() ? channelFocus.provider : '', isConnectionFocusCurrent: channelFocus?.isCurrent, onSectionChange: (nextSection) => routeWorkspace(`business-${nextSection}`), onAsk: (prompt) => { queuePhantomAiPrompt(prompt); routeWorkspace("phantomai"); } };
  options.onOpenWorkflow = navigateBusinessWorkflow;
  if (options.businessId === 'client-chicagoshots' && section === 'bookings') {
    options.onOpenLinkedProject = record => navigateChicagoShotsRecord({
      tenantId: options.businessId, kind: 'project', recordId: record.id,
      requestSubmissionId: record.projectRequestSource?.submissionId,
    }, 'business-bookings');
  }
  if (options.businessId === 'client-chicagoshots' && section === 'projects') {
    options.onOpenProjectRequest = openSavedProjectRequest;
    options.onDraftProjectCalendar = draftChicagoShotsProjectCalendarEvent;
    options.onDraftProjectInvoice = navigateChicagoShotsProjectInvoice;
    options.onDraftProjectQuote = draftChicagoShotsProjectQuote;
    options.onOpenProjectInvoice = (invoiceId, projectId) => navigateChicagoShotsRecord({
      tenantId: options.businessId, kind: 'invoice', recordId: invoiceId, projectId,
    }, 'business-projects');
    options.onOpenProjectAccounting = () => openChicagoShotsAccounting('receipts');
    options.onRecordProjectExpense = recordChicagoShotsProjectExpense;
    options.onExportProjectAccounting = openProjectAccountingExport;
    options.initialEventProjectDraft = initialWorkFocus?.eventProjectDraft;
    options.initialInvoiceProjectDraft = initialWorkFocus?.invoiceProjectDraft;
    options.initialMailProjectDraft = initialWorkFocus?.mailProjectDraft;
    options.initialUnbilledWork = initialWorkFocus?.unbilledWork === true;
    if (initialWorkFocus?.recordId) options.initialProjectFocus = initialWorkFocus;
  }
  if (options.businessId === 'client-chicagoshots' && section === 'calendar') {
    options.initialCalendarDraft = initialWorkFocus?.calendarDraft;
    options.onDraftCalendarProject = draftChicagoShotsProjectFromCalendar;
  }
  if (options.businessId === 'client-chicagoshots' && section === 'deliverables') {
    options.initialDeliveryQueue = initialWorkFocus?.window;
    options.onOpenDeliveryProject = delivery => navigateChicagoShotsRecord({
      tenantId: options.businessId, kind: 'project', recordId: delivery.projectId, deliveryId: delivery.id,
    }, 'business-deliverables');
  }
  if (options.profile.id === 'client-chicagoshots' && section === 'channels') {
    options.openChannelSettingsParent = () => {
      try { localStorage.setItem('pf.settings.tab.v1', 'media'); } catch {}
      routeWorkspace('settings');
    };
  }
  options.onOpenFileLibrary = async (source, assetId) => {
    if (source === 'cloud') {
      const { requestMediaStudioView } = await import('./medialab.js?v=phantom-live-20261218-407');
      if (!body.isConnected || currentTenantId() !== options.businessId) return;
      requestMediaStudioView('assets', { assetId });
      return routeWorkspace('media');
    }
    workspaceStorageSetItem('pf.contenthub.openTab.v1', 'library');
    return routeWorkspace('content');
  };
  options.initialWorkflowFocus = workflowFocus?.isCurrent() ? initialWorkflowFocus : undefined;
  options.isWorkflowFocusCurrent = workflowFocus?.isCurrent;
  if (section === 'bookings') { const focus = pendingProjectRequestFocus; pendingProjectRequestFocus = null; if (focus?.isCurrent()) { options.initialSubmissionId = focus.submissionId; options.isRequestFocusCurrent = focus.isCurrent; } }
  if (section === "records") {
    const focus = pendingCustomRecordFocus?.tenantId === options.businessId ? pendingCustomRecordFocus.objectId : undefined; pendingCustomRecordFocus = null;
    return renderCustomRecordsWorkspace(body, { getTenant: currentTenantId, getToken: () => session.token(), getSessionId: () => ctx.session?.sessionId || "", workspaceName: workspaceDisplayName(options.profile, currentCustomization(), options.businessId), initialObjectId: focus, onOpenCategory: openCustomRecordInboxCategory, onConfigure: currentCustomizationCapabilities().canManageDefinitions ? () => routeWorkspace("customize") : undefined });
  }
  if (options.profile.id === "occasionally-odd" && COMMERCE_SECTIONS.has(section)) return renderCommerceWorkspace(body, options);
  if (section === "social") {
    const focus = businessConnectionFocus.take('social');
    return ensureWorkspaceStyles("settings").then(() => import("./social-settings.js?v=phantom-live-20261216-395")).then(({ renderSocialSettings }) => {
      if (body.isConnected && currentTenantId() === options.businessId) renderSocialSettings(body, { standalone: true, selectedProvider: focus?.isCurrent() ? focus.provider : '', isConnectionFocusCurrent: focus?.isCurrent, onOpenInbox: () => routeWorkspace("comms"), onOpenScheduling: () => {
        if (!body.isConnected || currentTenantId() !== options.businessId) return;
        openMetricoolScheduling();
      } });
    }).catch(() => { if (body.isConnected && currentTenantId() === options.businessId) body.textContent = "Social accounts could not load. Refresh to try again."; });
  }
  return renderBusinessHub(body, options);
}

const CUSTOM = {
  ...Object.fromEntries([...new Set(["business-overview", ...Object.values(BUSINESS_PROFILES).flatMap((profile) => profile.navigation.map((item) => item.id)).filter((id) => id.startsWith("business-"))])].map((id) => [id, {
    id, title: "Business workspace", kicker: "Your business, in focus", custom: true, wide: true,
    render: (body, initialWorkFocus) => renderActiveBusinessWorkspace(body, id.replace("business-", ""), initialWorkFocus),
  }])),
  "business-records": { title: "Records", kicker: "Your workspace's published record types", custom: true, wide: true, render: body => renderActiveBusinessWorkspace(body, "records") },
  chicagoshots: {
    title: "ChicagoShots Studio", kicker: "Media, distribution, pipeline, and growth", custom: true, wide: true,
    render: (body) => renderChicagoShotsStudio(body, {
      ...mediaOpts(), onOpenScheduling: openMetricoolScheduling, onOpenAccounting: openChicagoShotsAccounting,
      onOpenAwaitingQuotes: openChicagoShotsAwaitingQuotes,
      onOpenInvoiceDrafts: openChicagoShotsInvoiceDrafts, onOpenOverdueInvoices: openChicagoShotsOverdueInvoices,
      onOpenInvoiceBalances: openChicagoShotsInvoiceBalances, onOpenDueDeliveries: openChicagoShotsDueDeliveries,
      onOpenUnbilledWork: openChicagoShotsUnbilledWork,
      onReviewMissingIssueDates: reviewChicagoShotsMissingIssueDates, onOpenBillingExpense: openChicagoShotsBillingExpense,
    }),
  },
  media: { title: "Media Lab", kicker: "Create and edit", custom: true, wide: true, render: (body) => renderMediaLabSuite(body) },
  content: { title: "Content Hub", kicker: "Library, ideas, drafts, publishing, and performance", custom: true, wide: true, render: (body) => renderContentHub(body, mediaOpts()) },
  sites: { title: "Websites", kicker: "Websites by domain", custom: true, wide: true, render: (body) => activeBusinessProfile().id === 'client-chicagoshots'
    ? renderChicagoShotsWebsite(body, { openWorkspace: routeWorkspace, openSignals: () => navigateBusinessConnection('website') })
    : renderSiteStudio(body, mediaOpts()) },
  phantomplay: { title: "PhantomPlay", kicker: "Intentional downtime and approved games", custom: true, wide: true, render: (body) => (phantomPlayV2Opted() ? renderPhantomPlayV2 : renderPhantomPlay)(body, mediaOpts()) },
  phantomstore: { title: "PhantomStore", kicker: "AI marketplace", custom: true, wide: true, render: (body) => renderPhantomStore(body, mediaOpts()) },
  intelligence: { title: "Competitor Intelligence", kicker: "Public signals, labeled estimates, and original responses", custom: true, wide: true, render: (body) => renderCompetitorIntelligence(body, mediaOpts()) },
  analytics: { title: "Social Analytics", kicker: "Audience, reach, engagement, and campaign performance", custom: true, wide: true, render: (body) => renderUnifiedAnalytics(body) },
  comms: { title: "Inbox", kicker: "Messages, website activity, and feedback", custom: true, wide: true, render: (body) => { const category = pendingInboxCategory?.tenantId === currentTenantId() ? pendingInboxCategory.categoryId : undefined; pendingInboxCategory = null; return renderOperationsInbox(body, {
    getTenant: currentTenantId, getToken: () => session.token(), getSessionId: () => ctx.session?.sessionId || "",
    workspaceName: activeBusinessProfile().name, navigate: routeWorkspace, initialCategory: category,
    onOpenConnection: navigateBusinessConnection, onOpenRequest: openSavedProjectRequest,
    onDraftMailProject: canDraftChicagoShotsMailProject() ? draftChicagoShotsProjectFromMail : undefined,
    renderDrafts: (mount, rerender) => WORKSPACE_DEFS.comms.render(mount, rerender),
  }); } },
  account: { title: "Business Profile & Plan", kicker: "Profile, billing, and access", custom: true, render: (body) => renderAccountPlan(body) },
  clientsetup: { title: "Business Manager Settings", kicker: "Workspace and organization setup", custom: true, render: (body) => renderOperatorSettings(body, { ...mediaOpts(), initialTab: "clientsetup", onWorkspaceApplied: () => { refreshCustomizedNavigation(); void refreshNavEntitlements(); renderMobileBottomNav(); } }) },
  adminos: {
    title: "Admin",
    kicker: "Employees, organization, roles, and workspace access",
    custom: true,
    wide: true,
    adminOnly: true,
    render: (body) => {
      body.innerHTML = `
        <div class="admin-command-center">
          <section class="admin-command-hero">
            <div class="admin-command-copy">
              <p class="set-eyebrow">Organization command</p>
              <h2>Run the team without the clutter.</h2>
              <p>People, permissions, invitations, and workspace access stay in one focused control room. System diagnostics remain in Developer, where they belong.</p>
            </div>
            <div class="admin-command-state" aria-label="Admin status">
              <span class="admin-command-signal" aria-hidden="true"></span>
              <div>
                <b>Owner controls ready</b>
                <span>Changes stay reviewable and organization-scoped.</span>
              </div>
            </div>
          </section>
          <nav class="admin-command-actions" aria-label="Admin shortcuts">
            <button class="admin-command-action is-active" type="button">
              <span>01</span><b>People &amp; access</b><i>Roles, invitations, and module permissions</i>
            </button>
            <button class="admin-command-action" type="button" data-admin-jump="connections">
              <span>02</span><b>Connections</b><i>Social providers and authorized accounts</i>
            </button>
            <button class="admin-command-action" type="button" data-admin-jump="settings">
              <span>03</span><b>Workspace settings</b><i>Models, memory, routing, and safety</i>
            </button>
          </nav>
          <section class="admin-organization-stage" data-admin-organization></section>
        </div>`;
      const organizationPanel = body.querySelector("[data-admin-organization]");
      renderOrganizationPanel(organizationPanel, {
        ...mediaOpts(),
        onWorkspaceApplied: () => {
          refreshCustomizedNavigation();
          void refreshNavEntitlements();
          renderMobileBottomNav();
        },
      });
      body.querySelector('[data-admin-jump="connections"]')?.addEventListener("click", () => {
        try { localStorage.setItem("pf.settings.tab.v1", "media"); } catch {}
        routeWorkspace("settings");
      });
      body.querySelector('[data-admin-jump="settings"]')?.addEventListener("click", () => routeWorkspace("settings"));
    },
  },
  developer: { title: "Developer", kicker: "Owner controls", custom: true, wide: true, ownerOnly: true, render: (body) => renderDeveloperPage(body) },
  settings: { title: "Business Manager Settings", kicker: "Brain, memory, routing, and safety configuration", custom: true, render: (body) => {
    const focus = businessConnectionFocus.take('gmail');
    return renderOperatorSettings(body, { ...mediaOpts(), ...(focus?.isCurrent() ? { initialTab: 'media', connectionFocus: 'Email', selectedProvider: 'gmail', isConnectionFocusCurrent: focus.isCurrent } : {}), onWorkspaceApplied: () => { refreshCustomizedNavigation(); void refreshNavEntitlements(); renderMobileBottomNav(); } });
  } },
  automation: { title: "Automations", kicker: "PhantomBot control plane — workflows, decisions, and exceptions", custom: true, wide: true, render: (body) => renderAutomation(body, mediaOpts()) },
  planner: { title: "Work planner", kicker: "Tasks, follow-ups, calendar blocks and preparation", custom: true, wide: true, render: renderPlannerPage },
  vacation: { title: "Away Mode", kicker: "Your business stays covered while you are away", custom: true, wide: true, render: (body) => renderVacationMode(body, mediaOpts()) },
  promptlibrary: { title: "Prompt Library", kicker: "Saved prompts, ready to reuse", custom: true, wide: true, render: (body) => renderPromptLibrary(body, mediaOpts()) },
  customize: { title: "Workspace Studio", kicker: "Make this organization feel purpose-built", custom: true, wide: true, adminOnly: true, render: (body) => renderOperatorSettings(body, { ...mediaOpts(), initialTab: "workspace", onWorkspaceApplied: () => { refreshCustomizedNavigation(); void refreshNavEntitlements(); renderMobileBottomNav(); } }) },
  /* The full worker roster + telemetry + live tail log — kept out of the
     dashboard's permanent layout (that only shows a compact summary) and
     opened on demand from "View all activity". */
  activity: { title: "Activity", kicker: "Full PhantomWire feed — workers, telemetry, and live log", custom: true, wide: true, render: (body) => { body.innerHTML = `<div class="agentops"></div>`; mountAgentConsole(body.firstElementChild); } },
  phantomhunter: { title: "PhantomHunter", kicker: "One connected repository. Provider-confirmed active keys only.", custom: true, wide: true, render: (body) => renderPhantomHunter(body) },
  /* The one Phantom AI surface: Chat, Memory, and Activity as tabs over the
     same three existing implementations. phantomai.js owns tab switching and
     all three tabs' wiring; this just renders the markup its contract
     expects and hands it the root. */
  phantomai: {
    title: "PhantomBot",
    kicker: "Private AI operating workspace",
    custom: true,
    wide: true,
    render: (body) => {
      const brain = phantomBotBrainPresentation();
      body.innerHTML = `
        <div class="phantomai phantombot-os" data-phantombot-os>
          <aside class="phantombot-taskrail" data-phantombot-taskrail aria-label="PhantomBot tasks">
            <div class="phantombot-window-tools" aria-label="Workspace controls">
              <button type="button" data-phantombot-rail-toggle aria-label="Hide sidebar" title="Hide sidebar">◧</button>
              <button type="button" data-phantombot-swap-rail aria-label="Swap sidebar sides" title="Swap sidebar sides">⇄</button>
            </div>
            <nav class="phantombot-desktop-nav" aria-label="PhantomBot">
              <button class="is-primary" data-phantombot-new-task type="button"><span>＋</span><b>New session</b><kbd>Ctrl N</kbd></button>
              <button type="button" data-phantomai-tab="memory"><span>◇</span><b>Skills</b></button>
              <button type="button" data-phantombot-section="messaging"><span>□</span><b>Messaging</b></button>
              <button type="button" data-phantomai-tab="automations"><span>▦</span><b>Automations</b></button>
              <button type="button" data-phantomai-tab="media"><span>▱</span><b>Outputs</b></button>
              <button type="button" data-open-ws="settings"><span>⌁</span><b>API keys</b></button>
            </nav>
            <div class="phantombot-brand">
              <span class="phantombot-brand-mark" aria-hidden="true"><img src="/app/assets/brand-phantom-favicon.png" alt="" /></span>
              <span><b>PhantomBot</b><small data-phantombot-brand-provider>${esc(brain.provider)}</small></span>
            </div>
            <label class="phantombot-session-search">
              <span aria-hidden="true">⌕</span>
              <input type="search" data-phantombot-session-search placeholder="Search sessions..." aria-label="Search sessions" />
            </label>
            <div class="phantombot-task-section is-pinned">
              <p><span>PINNED</span><small data-phantombot-pinned-count>0</small></p>
              <nav class="phantombot-task-list" data-phantombot-pinned-list aria-label="Pinned PhantomBot sessions"></nav>
              <div class="phantombot-pin-hint" data-phantombot-pin-hint>Pin important sessions for quick access</div>
            </div>
            <div class="phantombot-task-section is-sessions">
              <p><span>SESSIONS</span><small data-phantombot-session-count>0</small></p>
              <nav class="phantombot-task-list" data-phantombot-task-list aria-label="Recent PhantomBot sessions"></nav>
            </div>
            <div class="phantombot-task-section is-archived" data-phantombot-archive-section hidden>
              <button class="phantombot-archive-toggle" type="button" data-phantombot-toggle-archives aria-expanded="false">
                <span>ARCHIVED</span><small data-phantombot-archive-count>0</small>
              </button>
              <nav class="phantombot-task-list" data-phantombot-archive-list aria-label="Archived PhantomBot sessions" hidden></nav>
            </div>
            <footer class="phantombot-profile-row">
              <span class="phantombot-profile-avatar">P</span>
              <span><b>default</b><small data-phantombot-profile-provider>${esc(brain.provider)} workspace</small></span>
              <button type="button" data-open-ws="settings" aria-label="Profile settings">•••</button>
            </footer>
          </aside>

          <section class="phantombot-stage">
            <header class="phantombot-titlebar phantombot-work-tabs">
              <button class="phantombot-rail-toggle" data-phantombot-rail-toggle type="button" aria-label="Toggle task list" aria-expanded="false">☰</button>
              <button class="phantombot-work-tab is-active" type="button" data-phantomai-tab="chat"><i></i><b data-phantombot-current-title>New session</b></button>
              <button class="phantombot-work-tab" type="button" data-phantomai-tab="automations"><i></i><b>Automations</b></button>
              <button class="phantombot-work-tab" type="button" data-phantomai-tab="activity"><i></i><b>Activity</b></button>
              <button class="phantombot-tab-add" data-phantombot-new-task type="button" aria-label="New session tab" title="New session">＋</button>
              <div class="phantombot-title-actions">
                <button type="button" data-phantombot-open-context aria-label="Show context panel" title="Context">◫</button>
                <button type="button" data-phantombot-open-timeline aria-label="Show conversation timeline" title="Timeline">⌁</button>
                <button type="button" data-phantombot-manage-session aria-label="Manage current session" title="Manage session">•••</button>
              </div>
            </header>

            <section class="phantombot-mission-hud" data-phantombot-mission-hud aria-label="Current PhantomBot mission">
              <div class="phantombot-mission-identity">
                <span data-phantombot-hud-state><i aria-hidden="true"></i>Ready</span>
                <b data-phantombot-hud-title>New session</b>
                <small data-phantombot-hud-subtitle>Adapts automatically · workspace context ready</small>
              </div>
              <dl class="phantombot-mission-metrics">
                <div><dt>Turns</dt><dd data-phantombot-hud-turns>0</dd></div>
                <div><dt>Context</dt><dd data-phantombot-hud-context>0</dd></div>
                <div><dt>Outputs</dt><dd data-phantombot-hud-artifacts>0</dd></div>
                <div><dt>Approval</dt><dd data-phantombot-hud-approval>Clear</dd></div>
              </dl>
              <div class="phantombot-mission-actions">
                <button type="button" data-phantombot-pin-active aria-pressed="false"><span>◇</span> Pin</button>
                <button type="button" data-phantombot-open-context><span>◫</span> Inspect</button>
                <button type="button" data-phantombot-manage-session><span>•••</span> Manage</button>
              </div>
            </section>

            <section class="phantombot-constellation" data-phantombot-constellation aria-label="Mission constellation">
              <header>
                <div><span>MISSION CONSTELLATION</span><b data-phantombot-constellation-objective>Describe the outcome you want PhantomBot to own.</b></div>
                <small data-phantombot-constellation-progress>0 / 5 confirmed</small>
              </header>
              <ol data-phantombot-constellation-nodes></ol>
              <footer>
                <button type="button" data-phantombot-open-mission><span>✦</span><b>Inspect mission</b></button>
                <button type="button" data-phantombot-mission-next hidden><span>↗</span><b>Next move</b></button>
                <button type="button" data-phantombot-copy-continuity><span>⧉</span><b>Copy continuity</b></button>
                <button type="button" data-phantombot-brain-mesh><i aria-hidden="true"></i><span><b>Mapping mesh</b><small>Checking real connections</small></span></button>
              </footer>
            </section>

            <div class="phantomai-pane" data-phantomai-pane="chat">
              <div class="phantomai-chat" data-phantomai-chat-mount>
                <div class="phantomai-chat-log" data-phantomai-chat-log role="log" aria-live="polite" aria-relevant="additions"></div>
                <button class="phantombot-jump" data-phantombot-jump type="button" hidden>Jump to latest ↓</button>
                <div class="phantombot-composer-status" data-phantombot-composer-status hidden></div>
                <form class="phantomai-chat-form" data-phantomai-chat-form>
                  <textarea class="phantomai-chat-input" data-phantomai-chat-input rows="1" autocomplete="off" placeholder="Ask a question or describe what you want done…" aria-label="Message PhantomBot"></textarea>
                  <div class="phantombot-composer-foot">
                    <div class="phantombot-composer-controls">
                      <button type="button" data-phantombot-model aria-haspopup="menu" aria-expanded="false"><span data-phantombot-model-label>${esc(brain.provider)} · ${esc(brain.model)}</span><i>⌄</i></button>
                      <label title="Response effort">
                        <span class="sr-only">Response effort</span>
                        <select data-phantombot-effort aria-label="Response effort">
                          <option value="instant">Instant</option>
                          <option value="thinking">Thinking</option>
                          <option value="deep">Deep</option>
                        </select>
                      </label>
                      <button type="button" data-phantombot-dictation aria-pressed="false" title="Voice dictation">♩</button>
                      <button type="button" data-phantombot-read-aloud aria-pressed="false" title="Read replies aloud">◒</button>
                    </div>
                    <button class="phantombot-send" type="submit" aria-label="Send message">
                      <span aria-hidden="true">↑</span>
                    </button>
                  </div>
                </form>
                <div class="phantombot-model-menu" data-phantombot-model-menu hidden role="menu" aria-label="Choose the organization AI model"></div>
                <section class="phantombot-session-menu" data-phantombot-session-menu hidden role="dialog" aria-modal="true" aria-labelledby="phantombot-session-control-title" tabindex="-1">
                  <header><div><span>SESSION CONTROL</span><b id="phantombot-session-control-title">Keep the work organized</b></div><button type="button" data-phantombot-close-session-menu aria-label="Close session controls">×</button></header>
                  <label><span>Session name</span><input type="text" data-phantombot-session-name maxlength="72" value="New session" /></label>
                  <div>
                    <button type="button" class="is-primary" data-phantombot-save-session-name>Save name</button>
                    <button type="button" data-phantombot-export-session>Export brief</button>
                    <button type="button" data-phantombot-copy-continuity>Copy continuity</button>
                    <button type="button" data-phantombot-branch-active>Parallel path</button>
                    <button type="button" data-phantombot-archive-session>Archive</button>
                  </div>
                  <p>Continuity packets carry the objective, grounded context, proof, and safest next move without inventing completion.</p>
                </section>
              </div>
            </div>

            <div class="phantomai-pane phantombot-panel-pane" data-phantomai-pane="automations" hidden>
              <header class="phantombot-panel-head">
                <div><span>Internal operations</span><h2>Automations</h2></div>
                <button type="button" data-phantomai-tab="chat">Back to chat</button>
              </header>
              <div class="phantombot-automations-mount" data-phantombot-automations-mount></div>
            </div>

            <div class="phantomai-pane phantombot-panel-pane" data-phantomai-pane="memory" hidden>
              <header class="phantombot-panel-head">
                <div><span>Context</span><h2>Memory</h2></div>
                <button type="button" data-phantomai-tab="chat">Back to chat</button>
              </header>
              <div class="phantomai-memory-mount" data-phantomai-memory-mount></div>
            </div>
            <div class="phantomai-pane phantombot-panel-pane" data-phantomai-pane="media" hidden>
              <div class="phantombot-media-mount" data-phantombot-media-mount></div>
            </div>
            <div class="phantomai-pane phantombot-panel-pane" data-phantomai-pane="activity" hidden>
              <header class="phantombot-panel-head">
                <div><span>Execution</span><h2>Activity</h2></div>
                <button type="button" data-phantomai-tab="chat">Back to chat</button>
              </header>
              <div data-enterprise-ai-queue></div>
              <div class="phantomai-activity-mount" data-phantomai-activity-mount></div>
            </div>

            <aside class="phantombot-context-drawer" data-phantombot-context-drawer hidden role="dialog" aria-modal="true" aria-labelledby="phantombot-session-details-title" tabindex="-1">
              <header>
                <div><span>SESSION</span><h2 id="phantombot-session-details-title" data-phantombot-context-title>New session</h2></div>
                <button type="button" data-phantombot-close-context aria-label="Close details">×</button>
              </header>
              <nav role="tablist" aria-label="Session details">
                <button type="button" role="tab" data-phantombot-detail-tab="mission">Mission</button>
                <button type="button" role="tab" class="is-active" data-phantombot-detail-tab="context">Context</button>
                <button type="button" role="tab" data-phantombot-detail-tab="timeline">Timeline</button>
                <button type="button" role="tab" data-phantombot-detail-tab="steps">Steps</button>
                <button type="button" role="tab" data-phantombot-detail-tab="artifacts">Artifacts</button>
              </nav>
              <div data-phantombot-detail-body></div>
            </aside>

            <footer class="phantombot-runtime-bar" aria-label="PhantomBot runtime">
              <button type="button" data-phantombot-runtime><i></i><span>Ready</span></button>
              <button type="button" data-phantomai-tab="activity"><span>Activity</span></button>
              <button type="button" data-phantomai-tab="automations"><span>Automations</span></button>
              <button type="button" data-phantomai-tab="memory"><span>Memory</span></button>
              <button type="button" data-phantomai-tab="media"><span>Outputs</span></button>
              <span class="phantombot-session-clock" data-phantombot-session-clock>Session 0:00</span>
              <button type="button" data-phantombot-companion><i></i><span>${esc(brain.ready ? `${brain.provider} ready` : brain.status)}</span></button>
              <span data-phantombot-runtime-model>${esc(brain.model)}</span>
            </footer>
          </section>
        </div>`;
      mountPhantomAI(body.firstElementChild, { onOpenTask: navigateOrdinaryTask, onReviewDocumentInvoice: reviewChicagoShotsDocumentInvoice });
      mountEnterpriseWorkQueue(body.querySelector("[data-enterprise-ai-queue]"), "phantomai");
    },
  },
};

let openId = null;
Object.entries({ ...WORKSPACE_DEFS, ...CUSTOM }).forEach(([id, surface]) => {
  ROUTE_REGISTRY.register({
    id,
    title: surface.title,
    authority: surface.ownerOnly ? "owner" : surface.adminOnly ? "admin" : "member",
    entitlement: surface.entitlement || null,
    surface,
  });
});

function workspaceDef(id) {
  return ROUTE_REGISTRY.resolve(id)?.surface || null;
}
function navForWorkspace(id) {
  const key = workspaceId(id);
  if (key === 'business-channels' && activeBusinessProfile().id === 'client-chicagoshots') {
    return NAV.find((item) => item.id === 'settings' && canAccessSurface(item)) || null;
  }
  const parentId = NAV_PARENT_BY_WORKSPACE[key];
  return NAV.find((n) => n.id === activeNav && (n.ws === key || n.id === parentId) && canAccessSurface(n))
    || NAV.find((n) => n.ws === key && canAccessSurface(n))
    || NAV.find((n) => n.id === parentId && canAccessSurface(n))
    || null;
}
function clearOverlayOnly() {
  openId = null;
  overlayRoot.innerHTML = "";
  document.body.classList.remove("overlay-open");
}
/* Build staleness watchdog: the sync script records its outcome in the
   served manifest. If this machine stopped updating (blocked sync or no
   sync in 24h), owners see WHY in the product instead of silently living
   on an old build. Admin-only; missing manifest (fresh checkout, GitHub
   Pages) shows nothing. */
let syncBannerShown = false;
async function checkBuildFreshness() {
  if (syncBannerShown || !isAdmin()) return;
  let manifest = null;
  try {
    const response = await fetch("/app/.phantomforce-sync.json", { cache: "no-store" });
    if (!response.ok) return;
    manifest = await response.json();
  } catch { return; }
  if (!manifest || typeof manifest !== "object") return;
  const syncedAt = Date.parse(manifest.synced_at || "");
  const staleMs = Number.isFinite(syncedAt) ? Date.now() - syncedAt : 0;
  const blocked = manifest.sync_status === "blocked";
  const stale = staleMs > 24 * 60 * 60 * 1000;
  if (!blocked && !stale) return;
  syncBannerShown = true;
  const bar = document.createElement("div");
  bar.className = "build-stale-banner";
  bar.setAttribute("role", "alert");
  const when = Number.isFinite(syncedAt) ? new Date(syncedAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "unknown";
  bar.innerHTML = `<b>${blocked ? "Updates are blocked on this computer" : "This computer hasn't updated recently"}</b>
    <span>${esc(String(manifest.sync_reason || `Last successful sync: ${when}. Check the sync log if this persists.`))}</span>
    <button type="button" aria-label="Dismiss">&times;</button>`;
  bar.querySelector("button").onclick = () => bar.remove();
  document.body.prepend(bar);
}

function renderWorkspaceHome(pushHash = true) {
  const home = workspaceHomeId();
  if (home === "dashboard") return renderDashboardPage(pushHash);
  const hash = `#page/${home}`;
  if (!pushHash && location.hash !== hash) {
    try { history.replaceState(null, "", hash); } catch {}
  }
  if (!openId && activePageId === home && !activeWorkspaceTransition && location.hash === hash) return true;
  return renderWorkspacePage(home, pushHash);
}

function renderDashboardPage(pushHash = true) {
  const navId = commandCenterNavId();
  if (navId === "command-center" && !isOwnerOperator()) return renderWorkspaceHome(pushHash);
  disposeChicagoShotsStudio();
  const mediaBody = document.querySelector('[data-media-suite-body]'); if (mediaBody) disposeMediaStudio(mediaBody);
  destroyPlannerWorkQueue(); ordinaryTaskFocus.routeChanged('dashboard');
  cancelWorkspaceTransition();
  activePageId = null;
  activeNav = navId;
  markNavTabOpen(navId);
  clearOverlayOnly();
  ensureDashboardShell();
  setGhostMood("idle", { emotion: "happy", ms: 1200 });
  stageReact("dashboard", 520);
  renderConsole();
  checkBuildFreshness();
  const hash = navId === "command-center" ? "#page/command-center" : "";
  if (pushHash && location.hash !== hash) {
    try { history.pushState(null, "", hash || location.pathname + location.search); } catch {}
  }
}
async function renderWorkspacePage(id, pushHash = true, focusTarget = "", recordIntent = null) {
  const key = workspaceId(id);
  const def = workspaceDef(key);
  if (!def) return routeWorkspace(key, pushHash);
  if (!canAccessSurface(def)) return false;
  const transition = beginWorkspaceTransition(key, def.title, () => { void renderWorkspacePage(key, pushHash, focusTarget, recordIntent); });
  const identity = workspaceRenderIdentity();
  try {
    await ensureWorkspaceStyles(key);
  } catch {
    failWorkspaceTransition(transition);
    return false;
  }
  if (activeWorkspaceTransition !== transition || transition.version !== workspaceTransitionVersion || workspaceRenderIdentity() !== identity) return false;
  const wsMood = key === "automation" ? { mood: "talking", emotion: "bright" } : { mood: "listening", emotion: "bright" };
  setGhostMood(wsMood.mood, { emotion: wsMood.emotion, ms: 1400 });
  stageReact(key === "media" ? "video" : key === "sites" ? "website" : "workspace", 720);
  const root = $("[data-console]");
  if (!root) {
    failWorkspaceTransition(transition);
    return false;
  }
  const navHit = navForWorkspace(key);
  if (navHit) {
    activeNav = navHit.id;
    markNavTabOpen(navHit.id);
  }
  destroyEnterpriseWorkQueue();
  destroyPlannerWorkQueue();
  activePageId = key;
  clearOverlayOnly();
  root.className = `console console-workspace ${def.wide ? "console-workspace-wide" : ""}`.trim();
  root.dataset.consoleView = "workspace";
  root.dataset.pageWs = key;
  root.dataset.workspaceTenant = currentTenantId();
  const entering = lastEnteredPageKey !== key;
  const workspaceFirst = !!(def.custom && def.wide);
  lastEnteredPageKey = key;
  try {
    root.innerHTML = `
      <section class="workspace-page ${def.wide ? "workspace-page-wide" : ""} ${workspaceFirst ? "workspace-page-first" : ""} ${entering ? "page-enter" : ""}" data-workspace-page="${esc(key)}">
        ${workspaceFirst ? "" : `<header class="workspace-page-head">
          <div>
            <p class="workspace-page-kicker">${esc(def.kicker)}${!def.custom && isAdmin() && currentWs() !== "phantomforce" ? ` · ${esc(wsName(currentWs()))}` : ""}</p>
            <h1>${esc(def.title)}</h1>
          </div>
        </header>`}
        <div class="workspace-page-body" data-workspace-page-body></div>
      </section>`;
    renderNav();
    renderStatusPills();
    renderPlanMeta();
    renderUser();
    renderNotifs();
    const body = $("[data-workspace-page-body]", root);
    const mounted = () => body.isConnected && root.querySelector('[data-workspace-page-body]') === body && activePageId === key && workspaceRenderIdentity() === identity;
    const intentScope = recordIntent?.isCurrent;
    const expenseReview = recordIntent?.kind === 'expense';
    const reviewDocumentInvoice = recordIntent?.kind === 'document-invoice';
    const isCurrent = () => mounted() && transition.version === workspaceTransitionVersion && intentScope?.();
    const projectExpenseDraft = key === 'money' && recordIntent?.kind === 'expense-draft'
      ? { projectId: recordIntent.projectId, isCurrent, consumed: false } : null;
    const projectQuoteDraft = key === 'money' && recordIntent?.kind === 'quote-draft'
      ? { projectId: recordIntent.projectId, isCurrent } : null;
    const awaitingQuoteReview = key === 'money' && recordIntent?.kind === 'quote-awaiting'
      ? { id: recordIntent.id, versionId: recordIntent.versionId, isCurrent } : null;
    if (['project', 'invoice', 'invoice-draft', 'document-invoice', 'delivery-queue', 'unbilled-work', 'expense', 'expense-draft', 'quote-draft', 'quote-awaiting', 'calendar-draft', 'event-project-draft', 'invoice-project-draft', 'mail-project-draft'].includes(recordIntent?.kind)) recordFocusPageIsCurrent = isCurrent;
    let focusPending = Boolean(focusTarget);
    const rerender = async () => {
      if (!mounted()) return false;
      const keepFocus = focusTarget && body.querySelector(focusTarget) === body.ownerDocument.activeElement;
      try {
        if (def.custom) {
          let workFocus;
          if (isCurrent()) {
            if (key === 'business-projects' && recordIntent.kind === 'project') {
              workFocus = {
                recordId: recordIntent.recordId, contactId: recordIntent.contactId, requestSubmissionId: recordIntent.requestSubmissionId,
                deliveryId: recordIntent.deliveryId, deliveredOn: recordIntent.deliveredOn, focusDelivery: recordIntent.focusDelivery,
                returnToProject: recordIntent.returnToProject, unbilledWork: recordIntent.unbilledWork, isCurrent,
              };
            } else if (key === 'business-projects' && recordIntent.kind === 'unbilled-work') {
              workFocus = { unbilledWork: true };
            } else if (key === 'business-deliverables' && recordIntent.kind === 'delivery-queue') {
              workFocus = { window: recordIntent.window };
            } else if (key === 'business-calendar' && recordIntent.kind === 'calendar-draft') {
              const { title, day } = recordIntent;
              workFocus = { calendarDraft: { title, day, isCurrent } };
            } else if (key === 'business-projects' && recordIntent.kind === 'event-project-draft') {
              const { title, day } = recordIntent;
              workFocus = { eventProjectDraft: { title, day, isCurrent } };
            } else if (key === 'business-projects' && recordIntent.kind === 'invoice-project-draft') {
              workFocus = { invoiceProjectDraft: { ...recordIntent.draft, isCurrent } };
            } else if (key === 'business-projects' && recordIntent.kind === 'mail-project-draft') {
              const { title, subject, occurredAt, excerpt } = recordIntent;
              workFocus = { mailProjectDraft: { title, subject, occurredAt, excerpt, isCurrent } };
            }
          }
          await def.render(body, workFocus);
          if (workFocus) recordIntent = null;
        }
        else {
          await def.render(body, rerender, key === 'money' ? {
            expenseReview, projectExpenseDraft, projectQuoteDraft, awaitingQuoteReview, reviewDocumentInvoice,
            onLogCompletedWork: logChicagoShotsWorkFromInvoice, onOpenInvoiceProject: openChicagoShotsInvoiceProject,
          } : undefined);
          if (key === "phantom" && mounted()) wirePhantomConsole(body);
        }
        if (!mounted()) return false;
        if (focusPending || keepFocus) {
          let target = body.querySelector(focusTarget);
          if (focusTarget === ACCOUNTING_INVOICE_AGE && (!target || target.disabled)) {
            target = body.querySelector(ACCOUNTING_INVOICE_STATUS);
          }
          const filter = focusTarget === ACCOUNTING_INVOICE_STATUS || focusTarget === ACCOUNTING_INVOICE_AGE;
          const tabIndex = filter ? target?.getAttribute("tabindex") : undefined;
          focusPending = !focusBusinessConnection(target, { isCurrent: mounted });
          // Invoice filters already participate in keyboard navigation.
          if (filter && target && tabIndex === null) target.removeAttribute("tabindex");
          else if (filter && tabIndex !== undefined) target.setAttribute("tabindex", tabIndex);
        }
        if (key === 'money' && recordIntent) {
          if (!isCurrent()) recordIntent = null;
          else {
            const host = body.querySelector(STUDIO_ACCOUNTING_SECTIONS.invoices);
            if (host && recordIntent.kind === 'invoice-draft') {
              const result = openProjectInvoiceDraft(recordIntent.recordId, { host, rerender, isCurrent });
              if (result !== 'pending') recordIntent = null;
            } else if (host && recordIntent.kind === 'document-invoice') {
              const result = openDocumentInvoiceReview(recordIntent.review, { host, rerender, isCurrent });
              if (result !== 'pending') recordIntent = null;
            } else if (host && recordIntent.kind === 'invoice') {
              const result = openSavedInvoiceRecord(recordIntent.recordId, { host, rerender, isCurrent,
                contactId: recordIntent.contactId, projectId: recordIntent.projectId, linkedProjectId: recordIntent.linkedProjectId,
                completedProject: recordIntent.completedProject });
              if (result !== 'pending') recordIntent = null;
            } else if (recordIntent.kind === 'expense') {
              const receipts = body.querySelector(STUDIO_ACCOUNTING_SECTIONS.receipts);
              const { expense } = recordIntent;
              recordIntent = null;
              if (receipts) void openSavedExpenseRecord(expense, { host: receipts, rerender, isCurrent });
            }
          }
        }
        renderBusinessIdentity(); return true;
      } catch {
        if (mounted()) renderWorkspaceRecovery(body, () => renderWorkspacePage(key, false, focusTarget, recordIntent));
        return false;
      }
    };
    const rendered = await rerender();
    if (!mounted() || activeWorkspaceTransition !== transition || transition.version !== workspaceTransitionVersion) return false;
    if (pushHash && location.hash !== `#page/${key}`) {
      try { history.pushState(null, "", `#page/${key}`); } catch {}
    }
    finishWorkspaceTransition(transition);
    return rendered;
  } catch {
    failWorkspaceTransition(transition);
    return false;
  }
}
function routeWorkspace(id, pushHash = true, focusTarget = "", recordIntent = null) {
  const requestedKey = String(id || "").trim().toLowerCase();
  const key = workspaceId(id);
  if (!businessCanOpenRoute(activeBusinessProfile(), key)) {
    renderWorkspaceHome(false);
    return false;
  }
  businessConnectionFocus.routeChanged(key);
  businessWorkflowFocus.routeChanged(key);
  ordinaryTaskFocus.routeChanged(key);
  if (key !== 'business-bookings') pendingProjectRequestFocus = null;
  if (key !== "settings") {
    try { sessionStorage.removeItem("pf.settings.connection.focus.v1"); } catch {}
  }
  if (key === "phantom") return routeWorkspace("phantomai", pushHash);
  if (key === "proposals" || key === "reviews") {
    selectAccountingTab(key === "proposals" ? "offers" : "review");
    return routeWorkspace("money", pushHash);
  }
  if (key === "automation") {
    selectAutomationSection(requestedKey);
    void renderWorkspacePage("phantomai", pushHash).then((opened) => { if (opened) activatePhantomAiTab("automations"); });
    return true;
  }
  if (key === "dashboard" || key === workspaceHomeId()) return renderWorkspaceHome(pushHash);
  if (key === "command-center") {
    if (!isOwnerOperator()) {
      renderWorkspaceHome(false);
      return false;
    }
    return renderDashboardPage(pushHash);
  }
  if (!ROUTE_REGISTRY.has(key)) {
    renderWorkspaceHome(false);
    if (workspaceHomeId() === "dashboard" && location.hash) {
      try { history.replaceState(null, "", "#page/dashboard"); } catch {}
    }
    speak("That workspace is unavailable. Dashboard is open instead.", "", "alert");
    return false;
  }
  if (recordIntent || focusTarget || navForWorkspace(key)) renderWorkspacePage(key, pushHash, focusTarget, recordIntent);
  else if (workspaceHomeId() !== "dashboard" && !activePageId && activeNav !== "command-center" && !openId) {
    if (!canAccessSurface(workspaceDef(key))) {
      renderWorkspaceHome(false);
      return false;
    }
    const identity = workspaceRenderIdentity(), hash = location.hash;
    void renderWorkspacePage(workspaceHomeId(), false).then(opened => {
      if (opened && workspaceRenderIdentity() === identity && location.hash === hash) openWorkspace(key, pushHash);
    });
  } else openWorkspace(key, pushHash);
  return true;
}
async function openWorkspace(id, pushHash = true) {
  const key = workspaceId(id);
  const def = workspaceDef(key);
  if (!def) return false;
  if (!canAccessSurface(def)) return false;
  const transition = beginWorkspaceTransition(key, def.title, () => { void openWorkspace(key, pushHash); });
  const identity = workspaceRenderIdentity();
  try {
    await ensureWorkspaceStyles(key);
  } catch {
    failWorkspaceTransition(transition);
    return false;
  }
  if (activeWorkspaceTransition !== transition || transition.version !== workspaceTransitionVersion || workspaceRenderIdentity() !== identity) return false;
  const overlayMood = key === "automation" ? { mood: "talking", emotion: "bright" } : { mood: "listening", emotion: "bright" };
  setGhostMood(overlayMood.mood, { emotion: overlayMood.emotion, ms: 1400 });
  stageReact("workspace", 720);
  clearOverlayOnly();
  openId = key;
  const navHit = navForWorkspace(key);
  if (navHit) activeNav = navHit.id;
  document.body.classList.add("overlay-open");
  try {
    overlayRoot.innerHTML = `
      <div class="overlay ${def.wide ? "overlay-wide" : ""}" role="dialog" aria-modal="true" aria-label="${esc(def.title)}">
        <button class="overlay-backdrop" data-overlay-close aria-label="Back to console"></button>
        <section class="overlay-panel">
          <header class="overlay-head">
            <div>
              <p class="overlay-kicker">${esc(def.kicker)}${!def.custom && isAdmin() && currentWs() !== "phantomforce" ? ` · ${esc(wsName(currentWs()))}` : ""}</p>
              <h2>${esc(def.title)}</h2>
            </div>
            <button class="overlay-x" data-overlay-close aria-label="Close workspace">✕</button>
          </header>
          <div class="overlay-body" data-overlay-body></div>
        </section>
      </div>`;
    const body = $("[data-overlay-body]", overlayRoot);
    const mounted = () => body.isConnected && overlayRoot.querySelector('[data-overlay-body]') === body && openId === key && workspaceRenderIdentity() === identity;
    const rerender = async () => {
      if (!mounted()) return false;
      try {
        if (def.custom) await def.render(body);
        else { await def.render(body, rerender); if (key === "phantom" && mounted()) wirePhantomConsole(body); }
        if (!mounted()) return false;
        renderBusinessIdentity(); return true;
      } catch {
        if (mounted()) renderWorkspaceRecovery(body, () => openWorkspace(key, false));
        return false;
      }
    };
    const rendered = await rerender();
    if (!mounted() || activeWorkspaceTransition !== transition || transition.version !== workspaceTransitionVersion) return false;
    overlayRoot.querySelectorAll("[data-overlay-close]").forEach((b) => b.addEventListener("click", () => closeOverlay(true)));
    if (pushHash && location.hash !== `#ws/${key}`) {
      try { history.pushState(null, "", `#ws/${key}`); } catch {}
    }
    renderNav();
    finishWorkspaceTransition(transition);
    return rendered;
  } catch {
    failWorkspaceTransition(transition);
    return false;
  }
}
function closeOverlay(clearHash) {
  cancelWorkspaceTransition();
  if (!openId) { if (clearHash) syncNavToView(); return; }
  openId = null;
  overlayRoot.innerHTML = "";
  document.body.classList.remove("overlay-open");
  if (clearHash && location.hash.startsWith("#ws/")) {
    const page = activePageId || (workspaceHomeId() !== "dashboard" ? commandCenterNavId() : "");
    try { history.pushState(null, "", page ? `#page/${page}` : location.pathname + location.search); } catch {}
  }
  syncNavToView();
  renderConsole();
}
function syncNavToView() {
  if (!openId) {
    if (activePageId) {
      const hit = navForWorkspace(activePageId);
      if (hit) activeNav = hit.id;
    } else {
      activeNav = commandCenterNavId();
    }
    renderNav();
    return;
  }
  const hit = navForWorkspace(openId);
  if (hit) { activeNav = hit.id; renderNav(); }
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && openId) closeOverlay(true); });
bindWorkspaceRoutes({ getRenderedRoute: () => openId ? `ws/${openId}` : activePageId ? `page/${activePageId}` : activeNav === "command-center" ? "page/command-center" : "", isTransitioning: () => Boolean(activeWorkspaceTransition), cancelTransition: cancelWorkspaceTransition,
  page(id) {
    const saved = projectReturn;
    if (id === 'business-projects' && saved && history.state?.projectReturnKey === saved.historyKey) {
      projectReturn = null;
      if (saved.isCurrent()) {
        return routeWorkspace(id, false, '', {
          kind: 'project', recordId: saved.projectId, returnToProject: true, unbilledWork: saved.unbilledWork, isCurrent: saved.isCurrent,
        });
      }
    }
    const invoice = invoiceReturn;
    if (id === 'money' && invoice && history.state?.invoiceReturnKey === invoice.historyKey) {
      invoiceReturn = null;
      if (invoice.isCurrent() && canManageActiveOrg() && selectSavedInvoiceStatus('all', { refresh: true })) {
        selectAccountingTab('overview');
        return routeWorkspace(id, false, '', { kind: 'invoice', recordId: invoice.invoiceId, isCurrent: invoice.isCurrent });
      }
    }
    return routeWorkspace(id, false);
  },
  overlay: id => id === "activity" ? openWorkspace(id, false) : routeWorkspace(id, false), home: () => renderWorkspaceHome(false),
});

/* ============================ phantom console (chat overlay) ============================ */
const phantomHistory = [];
function wirePhantomConsole(body) {
  const log = $("[data-phantom-log]", body);
  const form = $("[data-phantom-form]", body);
  const input = $("[data-phantom-input]", body);
  const paint = () => {
    log.innerHTML = phantomHistory.map((h, entryIndex) => `
      <div class="phantom-entry">
        <p class="phantom-user">› ${esc(h.q)}</p>
        <p class="phantom-reply">${esc(h.say)}</p>
        ${(h.media || []).map(chatMediaHtml).join("")}
        ${(h.cards || []).map((c, cardIndex) => cardHtml(c, cardIndex, entryIndex)).join("")}
      </div>`).join("") || `<p class="phantom-hello">This is the full command console. Everything you ask is classified first: answers stay answers, commands become guarded work, and external actions stay approval-gated.</p>`;
    bindCardRemovers(log, (entryIndex, cardIndex) => {
      const cards = phantomHistory[entryIndex]?.cards;
      if (!cards) return;
      cards.splice(cardIndex, 1);
      paint();
    });
    log.scrollTop = log.scrollHeight;
  };
  paint();
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const v = input.value.trim();
    if (!v) return;
    input.value = "";
    const isCurrent = captureCommandScope();
    const r = await handleSmartCommand(v).catch(failure => isCurrent() && !failure?.noLocalFallback ? handleCommand(v) : null);
    if (!r || !isCurrent() || typeof r.isTaskFocusCurrent === 'function' && !r.isTaskFocusCurrent()) return;
    phantomHistory.push({ q: v, say: r.say, cards: r.cards, media: r.media });
    rememberConversation({ prompt: v, reply: r.say, mode: "phantom-console", route: r.open || "" });
    paint();
    renderConsole();
    if (r.nextTask) openCommandResult(r, isCurrent);
  });
  setTimeout(() => focusWithoutScroll(input), 60);
}

/* ============================ ghost (2D character) ============================ */
let ghostPulse = 0;
function ghostFlare(mood = "bright") {
  ghostPulse = 1;
  setGhostMood(mood, { emotion: mood === "listening" ? "calm" : mood, ms: 1200 });
}
function initPhantom3D() {
  const canvas = $("[data-phantom-3d]");
  if (!canvas || reduceMotion || phantom3d) return;
  try {
    phantom3d = createPhantomStage3D({ canvas, reduceMotion });
    if (!phantom3d) return;
    phantom?.classList.add("has-3d-phantom");
    const pose = MODE_POSES[activeMode] || MODE_POSES.ask;
    phantom3d.setPose({ ...pose, id: activeMode, src: poseUrl(pose.src) });
    phantom3d.setMood(ghostMood || "idle", ghostEmotion || "calm");
  } catch (error) {
    console.warn("Phantom 3D stage unavailable", error);
    phantom3d = null;
  }
}
function initGhost() {
  const canvas = $("[data-ghost]");
  if (!canvas || reduceMotion) return;
  const ctx2 = canvas.getContext("2d");
  if (!ctx2) return;
  const small = window.matchMedia("(max-width: 720px)").matches;
  const character = createPhantomCharacter({ small });
  let w = 0, h = 0, dpr = 1;
  const resize = () => {
    const r = canvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = Math.max(1, r.width); h = Math.max(1, r.height);
    canvas.width = w * dpr; canvas.height = h * dpr;
  };
  resize();
  window.addEventListener("resize", resize, { passive: true });
  let px = 0, py = 0, cpx = 0, cpy = 0;
  window.addEventListener("pointermove", (e) => {
    px = e.clientX / innerWidth - 0.5;
    py = e.clientY / innerHeight - 0.5;
  }, { passive: true });
  const t0 = performance.now();
  let last = t0;
  const frame = (now) => {
    if (document.hidden) { requestAnimationFrame(frame); return; }
    const t = (now - t0) * 0.001;
    const dt = Math.min(0.05, (now - last) * 0.001); last = now;
    if (ghostMoodUntil && now > ghostMoodUntil) {
      ghostMood = "idle";
      ghostMoodUntil = 0;
      ghostMoodStartedAt = now;
      syncPoseMood(ghostMood, ghostEmotion);
      if (!transientPoseKey) renderModePose(activeMode);
    }
    ghostPulse = Math.max(0, ghostPulse - 0.02);
    cpx += (px - cpx) * 0.08; cpy += (py - cpy) * 0.08;
    ctx2.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx2.clearRect(0, 0, w, h);
    const mood =
      ghostMood === "talking" || ghostMood === "thinking" || ghostMood === "listening" ? ghostMood :
      ghostEmotion === "happy" || ghostEmotion === "excited" ? "happy" :
      ghostEmotion === "alert" ? "menace" : "idle";
    character.draw(ctx2, {
      t, dt,
      cx: w / 2, cy: h * 0.54,
      scale: Math.min(w, h) * 0.30,
      mood, emotion: ghostEmotion,
      startupOnly: !phantomBootSettled && !phantomHasActed,
      moodAge: Math.max(0, (now - ghostMoodStartedAt) * 0.001),
      pulse: ghostPulse,
      px: cpx, py: cpy,
    });
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/* ============================ boot ============================ */
let ghostStarted = false;
function showWorkspaceProfilePrompt() {
  if (ownerHasPhantomAccess() || storedWorkspaceProfile() || document.querySelector("[data-workspace-profile-prompt]")) return;
  const prompt = document.createElement("section");
  prompt.className = "workspace-profile-prompt";
  prompt.dataset.workspaceProfilePrompt = "";
  prompt.setAttribute("role", "dialog");
  prompt.setAttribute("aria-modal", "true");
  prompt.setAttribute("aria-labelledby", "workspace-profile-title");
  prompt.innerHTML = `
    <div class="workspace-profile-dialog">
      <p>SET UP</p>
      <h2 id="workspace-profile-title">What workspace do you want?</h2>
      <div class="workspace-choice-grid">${workspaceProfileChoices("business")}</div>
      <button class="workspace-profile-continue" type="button">Continue</button>
    </div>`;
  document.body.appendChild(prompt);
  prompt.querySelectorAll('input[name="workspaceProfile"]').forEach((input) => {
    input.onchange = () => {
      prompt.querySelectorAll(".workspace-choice").forEach((choice) => {
        choice.classList.toggle("is-selected", choice.contains(input));
      });
    };
  });
  prompt.querySelector(".workspace-profile-continue").onclick = () => {
    const selected = prompt.querySelector('input[name="workspaceProfile"]:checked')?.value || "business";
    saveWorkspaceProfile(selected);
    refreshCustomizedNavigation();
    renderNav();
    renderMobileBottomNav();
    prompt.remove();
  };
}

function enterPhantom() {
  const view = (new URLSearchParams(location.search).get("view") || "").toLowerCase();
  gate.hidden = true;
  phantom.hidden = false;
  refreshChicagoShotsRequests(true);
  refreshCustomizedNavigation();
  renderBusinessIdentity();
  void loadBusinessCatalog();
  void hydrateOperatorRuntimeSettings().then(() => {
    renderStatusPills();
    if (["settings", "phantomai"].includes(activePageId)) renderConsole();
  }).catch(() => {
    renderStatusPills();
    if (["settings", "phantomai"].includes(activePageId)) renderConsole();
  });
  if (!ghostStarted) {
    ghostStarted = true;
    initPhantom3D(); initGhost(); startClock();
    mountAmbient();
  }
  activeNav = workspaceHomeId();
  if (activeNav === "dashboard") renderConsole();
  loadOrganizationCustomization({
    onApplied: () => {
      refreshCustomizedNavigation();
      renderBusinessIdentity();
      renderNav();
      renderMobileBottomNav();
      renderStatusPills();
      renderUser();
    },
  });
  void refreshNavEntitlements();
  requestAnimationFrame(showWorkspaceProfilePrompt);
  requestAnimationFrame(() => phantom.classList.add("booted"));
  const page = location.hash.match(/^#page\/([a-z-]+)/);
  const m = location.hash.match(/^#ws\/([a-z-]+)/);
  warmWorkspaceStyles(page?.[1] || m?.[1] || (view && view !== "command" ? view : ""));
  if (page) routeWorkspace(page[1], false);
  else if (m) routeWorkspace(m[1], false);
  else if (view && view !== "command") routeWorkspace(view, false);
  else if (workspaceHomeId() !== "dashboard") renderWorkspaceHome(false);
  // a data-driven spoken briefing once the reveal settles
  if (briefingTimer) clearTimeout(briefingTimer);
  briefingTimer = setTimeout(() => {
    briefingTimer = 0;
    phantomBootSettled = true;
    setGhostMood("idle", { emotion: "happy" });
    if (!phantomHasActed && chatHistory.length <= 1 && !openId && !activePageId) {
      speak(briefingText(), "", "bright");
    }
  }, 1400);
}

async function resolveBootSession() {
  const publicHost = isLiveAdminHost() || isClientPublicHost();
  const restored = publicHost ? await verifyLiveSession() : resolveSession();
  if (publicHost) return restored;
  if (!restored) return null;
  if (isLocalDevHost() && new URLSearchParams(location.search).has("session")) return restored;
  const token = session.token();
  if (token) {
    try {
      const response = await fetch("/session", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (response.ok) {
        const payload = await response.json();
        if (Array.isArray(payload?.session?.memberships)) {
          const validated = databaseSessionFromLogin({ ...payload, token });
          session.set(validated);
          return validated;
        }
        return restored;
      }
      session.clear();
      return null;
    } catch {
      return restored;
    }
  }
  try {
    const response = await fetch("/sessions", { cache: "no-store" });
    const payload = await response.json().catch(() => ({}));
    const auth = payload?.auth || {};
    if (response.ok && (auth.databaseAuthEnabled || auth.ownerProductionAuthEnabled || auth.gatewayForwardedAuthEnabled)) {
      session.clear();
      return null;
    }
  } catch {
    // Preserve the local visual shell when no backend is reachable at all.
  }
  return restored;
}

async function boot() {
  // Account links take precedence over a restored session, without signing it
  // out. Capture once before auth requests; the gate keeps only ephemeral state.
  const accountLink = captureGateLinkTokens(gate.querySelector(".gate-card"));
  const hasAccountAction = Boolean(accountLink.invite || accountLink.reset);
  ctx.session = await resolveBootSession();
  wireDeck();
  initCommandOS();
  store.onChange(() => {
    if (!phantom.hidden) {
      if (activePageId || (!isOwnerOperator() && activeBusinessProfile().id !== "phantomforce")) { renderConsole(); return; }
      renderNav(); renderStatusPills(); renderNotifs();
      renderFlowMap(); renderFlowCompactSummary(); renderPlan(); renderQueue(); renderDashWidgets(); renderOrganizationPulse();
    }
  });
  if (ctx.session && !hasAccountAction) enterPhantom();
  else showGate();
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
else boot();
