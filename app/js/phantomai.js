/* PhantomBot OS — persistent task-based AI workspace.
   The page owns one focused conversation surface, with Memory and Activity
   available as contextual views. Tasks are stored locally per organization;
   real assistant behavior still routes through the existing Phantom brain. */

import {
  currentWs,
  currentTenantId,
  friendlyBackendError,
  isOwnerOperator,
  rememberConversation,
  uid,
  wsName,
  workspaceStorageGetItem,
  workspaceStorageSetItem,
  session,
  ctx,
} from "./store.js?v=phantom-live-20261219-415";
import { mountAgentConsole } from "./agentops.js?v=phantom-live-20261219-415";
import { renderAutomation } from "./brandops.js?v=phantom-live-20261219-415";
import { handleCommand, handleSmartCommand, handleInvoiceRequest, isInvoiceRequest } from "./command.js?v=phantom-live-20261219-415";
import { canManageActiveOrg } from "./orgs.js?v=phantom-live-20261219-415";
import { esc } from "./workspaces.js?v=phantom-live-20261219-415";
import { analyzeFile, humanSize } from "./docanalyzer.js?v=phantom-live-20261219-415";
import { openInvoicePrintable } from "./invoices.js?v=phantom-live-20261219-415";
import { getMediaRetentionDays, setMediaRetentionDays, MEDIA_RETENTION_OPTIONS, loadContentAssets, contentAssetDisplayUrl, registerContentAsset } from "./contenthub.js?v=phantom-live-20261219-415";
import { setCompanionState } from "./companion.js?v=phantom-live-20261219-415";
import { mountPhantomPresence } from "./phantom-presence.js?v=phantom-live-20261219-415";
import {
  getOperatorBrainChoices,
  getOperatorBrainMesh,
  getOperatorHermesRuntimeSelection,
  getOperatorInfrastructureStatus,
  hydrateOperatorBrainMesh,
  setOperatorBrainChoice,
} from "./settings.js?v=phantom-live-20261219-415";
import {
  buildPromptIntegrityEnvelope,
  MAX_PROMPT_CHARS,
  promptSizeError,
} from "./prompt-integrity.js?v=phantom-live-20261219-415";

const TABS = ["chat", "automations", "media", "memory", "activity"];
const TASKS_KEY = "pf.phantombot.tasks.v1";
const BRIDGE_PROMPT_KEY = "pf.phantombot.bridgePrompt.v1";
const MAX_TASKS = 30;
const MAX_MESSAGES = 80;
const CHICAGOSHOTS_TENANT = "client-chicagoshots";
const INVOICE_REVIEW_PREFIX = "review-invoice-";
const NEW_TASK_TITLE = "New session";
const INTERRUPTED_REPLY = "This response was interrupted before it finished. Retry the message when you are ready.";
const ACP_TERMINAL_STATES = new Set(["completed", "denied", "failed", "cancelled", "blocked"]);
const UNIFIED_STARTERS = Object.freeze([
  "Show me what needs attention today",
  "Build the highest-impact improvement in this workspace",
  "Research my market and recommend the best move",
  "Coordinate this week’s highest-priority work",
]);

const NEXT_MOVES = Object.freeze({
  answer: [
    ["Make it actionable", "Turn that into a short action plan with the first step ready to do."],
    ["Challenge it", "Challenge that answer, identify the weakest assumption, and improve the recommendation."],
  ],
  build: [
    ["Verify the result", "Verify the work end to end and show me the proof that it works."],
    ["Polish it", "Take the completed work one level higher in clarity, quality, and finish."],
  ],
  research: [
    ["Compare options", "Compare the strongest options side by side and recommend one."],
    ["Decision brief", "Turn this research into a concise decision brief with evidence, risks, and a recommendation."],
  ],
  operate: [
    ["Show approval gates", "Show every approval gate, the exact decision needed, and what remains safe before approval."],
    ["Prepare next action", "Prepare the next safe action and leave anything external ready for my approval."],
  ],
});

function inferredNextMoves(task, message) {
  const text = `${task.messages.at(-1)?.q || ""} ${message?.say || ""}`;
  if (/\b(?:build|create|implement|fix|repair|refactor|code|website|app|deliverable|deploy|publish)\b/i.test(text)) return NEXT_MOVES.build;
  if (/\b(?:research|compare|evidence|market|competitor|investigate|source|analysis)\b/i.test(text)) return NEXT_MOVES.research;
  if (/\b(?:operate|coordinate|schedule|send|post|invoice|approval|workflow|automation|campaign)\b/i.test(text)) return NEXT_MOVES.operate;
  return NEXT_MOVES.answer;
}

function selectedBrainIdentity() {
  const status = getOperatorInfrastructureStatus();
  const choices = getOperatorBrainChoices();
  return {
    provider: choices.current.provider,
    model: choices.current.model,
    status,
  };
}

let rootEl = null;
let taskState = { workspace: "", activeId: "", tasks: [] };
let chatBindings = null;
let runningRequest = null;
let queuedOperatorPrompt = null;
let keyboardBound = false;
let detailTab = "context";
let archivedExpanded = false;
let sessionStartedAt = Date.now();
let sessionClockTimer = 0;
let activePhantomAiTab = "chat";
let phantomMountOptions = {}, phantomRequestEpoch = 0;
if (typeof window !== 'undefined') for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) window.addEventListener(event, () => {
  phantomRequestEpoch++;
  runningRequest?.controller?.abort?.();
  documentInvoiceReviews.clear();
  pendingAttachments = [];
  chatBindings?.clearAttachments?.();
});
function capturePhantomRequestScope() {
  const tenant = currentTenantId(), identity = ctx.session, token = session.token(), sessionId = identity?.sessionId || '', userId = identity?.userId, role = identity?.orgRole, orgId = identity?.orgId, epoch = phantomRequestEpoch;
  return () => epoch === phantomRequestEpoch && tenant === currentTenantId() && identity === ctx.session && token === session.token() && sessionId === (ctx.session?.sessionId || '') && userId === ctx.session?.userId && role === ctx.session?.orgRole && orgId === ctx.session?.orgId;
}
function openPhantomSavedTask(result, isCurrent, callback) {
  const ref = result?.nextTask;
  try {
    if (isCurrent() !== true || typeof callback !== 'function' || typeof result?.isTaskFocusCurrent !== 'function' || result.isTaskFocusCurrent() !== true || !ref || typeof ref.taskId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(ref.taskId) || !Number.isSafeInteger(ref.expectedRevision) || ref.expectedRevision < 1) return false;
    return callback(Object.freeze({ taskId: ref.taskId, expectedRevision: ref.expectedRevision })) !== false;
  } catch { return false; }
}

function applyQueuedOperatorPrompt() {
  if (!queuedOperatorPrompt || !chatBindings?.input) return false;
  const queued = queuedOperatorPrompt;
  queuedOperatorPrompt = null;
  activatePhantomAiTab("chat");
  chatBindings.input.value = queued.prompt;
  chatBindings.resize();
  if (queued.autoSubmit && !runningRequest) {
    setComposerStatus(`${queued.source} handed this work to PhantomBot. Running now…`, "live", 0);
    void chatBindings.submitPrompt(queued.prompt, []);
  } else {
    setComposerStatus(
      runningRequest
        ? `${queued.source} prepared the next operation. Send it when the current run finishes.`
        : `${queued.source} prepared this operation. Review it, then send when ready.`,
      "live",
      6200,
    );
    setTimeout(() => {
      try { chatBindings?.input?.focus({ preventScroll: true }); } catch { chatBindings?.input?.focus(); }
    }, 40);
  }
  return true;
}

export function queuePhantomAiPrompt(prompt, options = {}) {
  const cleanPrompt = String(prompt || "").replace(/\u0000/g, "").trim().slice(0, MAX_PROMPT_CHARS);
  if (!cleanPrompt) return false;
  queuedOperatorPrompt = {
    prompt: cleanPrompt,
    autoSubmit: options.autoSubmit === true,
    source: cleanText(options.source || "PhantomForce", 80),
  };
  if (rootEl?.isConnected && chatBindings?.input) applyQueuedOperatorPrompt();
  return true;
}
let readRepliesAloud = false;
let dictationRecognition = null;
const overlayReturnFocus = { context: null, session: null, model: null, rail: null };
const PHANTOMBOT_FOCUSABLE = [
  "button:not([disabled])",
  "a[href]",
  "input:not([disabled])",
  "textarea:not([disabled])",
  "select:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

/* Dropped/attached files staged for the next message, plus lookup maps for the
   invoice-card actions (drafts extracted from documents, and created invoices
   available to re-open as a printable). */
let pendingAttachments = [];
let attachSeq = 0;
const draftStore = new Map();
const invoiceStore = new Map();
const documentInvoiceReviews = new Map();
const attachmentAnalysisScopes = new WeakMap();

function hasExplicitBillingAttachment(attachment) {
  const name = attachment.name || "";
  return Boolean(attachment.documentInvoiceReview ||
    /(?:^|[\s._-])(?:invoice|receipt)(?=[\s._-]|$)/iu.test(name) ||
    /^\s*(?:(?:tax|commercial|payment|purchase|sales) )?(?:invoice|receipt)(?:\s*$|\s*(?:#|no\.?\b|number\b))/imu.test(attachment.text || ""));
}

function addDocumentInvoiceReviewCard(task, message, attachment, requestIsCurrent) {
  const review = attachment.documentInvoiceReview;
  const analysisIsCurrent = attachmentAnalysisScopes.get(attachment);
  if (!review || !analysisIsCurrent?.() || !canManageActiveOrg() ||
      typeof phantomMountOptions.onReviewDocumentInvoice !== "function") return;
  const id = INVOICE_REVIEW_PREFIX + (++attachSeq);
  documentInvoiceReviews.set(id, {
    taskId: task.id, messageId: message.id, analysisIsCurrent, requestIsCurrent,
    review: Object.freeze({ ...review, lineItems: Object.freeze(review.lineItems.map(row => Object.freeze({ ...row }))) }),
  });
  if (documentInvoiceReviews.size > MAX_MESSAGES) documentInvoiceReviews.delete(documentInvoiceReviews.keys().next().value);
  message.cards.push({
    kicker: "Invoice review",
    title: review.fileName ? `Review “${review.fileName}”` : "Review invoice from document",
    body: review.lineItems.length ? `${review.lineItems.length} extracted line item${review.lineItems.length === 1 ? "" : "s"}` : "",
    meta: "Check the extracted details and fill in any missing fields.",
    actions: [{ label: "Review invoice draft", invoiceDraftId: id }],
  });
}

function documentInvoiceReviewCurrent(id, entry) {
  if (!entry || documentInvoiceReviews.get(id) !== entry || currentTenantId() !== CHICAGOSHOTS_TENANT ||
      !canManageActiveOrg() || !entry.analysisIsCurrent() || !entry.requestIsCurrent() ||
      taskState.workspace !== currentWs() || taskState.activeId !== entry.taskId) return false;
  const task = taskState.tasks.find(candidate => candidate.id === entry.taskId);
  return Boolean(task && !task.archived && task.messages.some(message => message.id === entry.messageId &&
    message.cards.some(card => card.actions?.some(action => action.invoiceDraftId === id))));
}
function businessName() {
  try { return wsName(currentWs()) || "PhantomForce"; } catch { return "PhantomForce"; }
}
function attachIcon(kind) {
  return { image: "🖼️", pdf: "📄", text: "📝", doc: "📄", sheet: "📊", video: "🎬", other: "📎" }[kind] || "📎";
}
/* Attachments are kept full (with image data URLs + extracted text) in memory
   for rendering, but stripped to lightweight metadata before localStorage. */
function attachmentsForStorage(attachments = []) {
  return attachments.slice(0, 8).map((a) => ({ name: a.name, kind: a.kind, size: a.size, summary: a.summary, findings: a.findings || [] }));
}
function composeMessage(userText, attachments) {
  if (!attachments.length) return userText || "";
  const blocks = attachments.map((a) => {
    const lines = [`- ${a.name} (${a.kind}, ${humanSize(a.size)}): ${a.summary || ""}`];
    if (a.findings?.length) lines.push(`  · ${a.findings.join("; ")}`);
    if (a.text) lines.push(`  · Extracted text:\n${a.text.slice(0, 4000)}`);
    return lines.join("\n");
  }).join("\n");
  const ask = userText || "Analyze the attached file(s) and tell me what they are and what I can do with them.";
  return `${ask}\n\n[Attached files for analysis]\n${blocks}`;
}

function visibleFocusables(container) {
  if (!container) return [];
  return [...container.querySelectorAll(PHANTOMBOT_FOCUSABLE)].filter((element) => {
    if (element.closest("[hidden], [inert]")) return false;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
  });
}

function focusWithoutScroll(element) {
  if (!element?.focus) return;
  try { element.focus({ preventScroll: true }); } catch { element.focus(); }
}

function setChildrenInert(container, except, inert) {
  if (!container) return;
  [...container.children].forEach((child) => {
    if (child === except) return;
    if (inert) child.setAttribute("inert", "");
    else child.removeAttribute("inert");
  });
}

function activeModalPanel() {
  const sessionMenu = rootEl?.querySelector("[data-phantombot-session-menu]:not([hidden])");
  if (sessionMenu) return sessionMenu;
  const drawer = rootEl?.querySelector("[data-phantombot-context-drawer]:not([hidden])");
  if (drawer) return drawer;
  const rail = rootEl?.querySelector(".phantombot-taskrail[role='dialog']");
  return rail || null;
}

function trapModalFocus(event, panel) {
  if (event.key !== "Tab" || !panel) return false;
  const focusables = visibleFocusables(panel);
  if (!focusables.length) {
    event.preventDefault();
    focusWithoutScroll(panel);
    return true;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (!panel.contains(active) || (!event.shiftKey && active === last) || (event.shiftKey && active === first)) {
    event.preventDefault();
    focusWithoutScroll(event.shiftKey ? last : first);
    return true;
  }
  return false;
}

function cleanText(value, max = 128000) {
  return String(value || "").replace(/\u0000/g, "").slice(0, max);
}

function normalizedMessage(message = {}) {
  const pending = !!message.pending && !message.say;
  return {
    id: cleanText(message.id || uid("pbmsg"), 80),
    q: cleanText(message.q, MAX_PROMPT_CHARS),
    say: cleanText(pending ? INTERRUPTED_REPLY : message.say, 128000),
    cards: Array.isArray(message.cards) ? message.cards.slice(0, 12) : [],
    media: Array.isArray(message.media) ? message.media.slice(0, 8) : [],
    attachments: Array.isArray(message.attachments) ? message.attachments.slice(0, 8) : [],
    background: !!message.background,
    aiRuntime: message.aiRuntime && typeof message.aiRuntime === "object" ? message.aiRuntime : null,
    operator: message.operator && typeof message.operator === "object" ? message.operator : null,
    pending: false,
    error: pending || !!message.error,
    createdAt: cleanText(message.createdAt || new Date().toISOString(), 60),
  };
}

function isEngineeringPrompt(prompt) {
  const engineeringText = String(prompt || "").replace(/\b(?:code[ -]?word|codename)\b/gi, "conversation label");
  return /\b(?:code|coding|codebase|repo|repository|pull request|commit|branch|typescript|javascript|backend|frontend|api|endpoint|database|migration|unit tests?|integration tests?|e2e|continuous integration)\b/i.test(engineeringText)
    || /\b(?:build|implement|fix|debug|refactor|patch|test|document)\b.{0,80}\b(?:server|function|class|module|package|bug|test suite|codebase|repo|repository)\b/i.test(engineeringText);
}

async function operatorApi(path, options = {}) {
  const token = session.token();
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(friendlyBackendError(response.status, payload?.error, {
      authMessage: "Sign in to use PhantomBot's Hermes runtime.",
      fallbackPrefix: "Hermes operator request failed",
    }));
  }
  return payload;
}

async function streamHermesChat(body, { signal, onEvent }) {
  const token = session.token();
  const response = await fetch("/phantom-ai/hermes/chat/stream", {
    method: "POST",
    signal,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(friendlyBackendError(response.status, payload?.error, {
      authMessage: "Sign in to use PhantomBot's Hermes runtime.",
      fallbackPrefix: "Hermes live response failed",
    }));
  }
  if (!response.body) throw new Error("Hermes live responses are unavailable in this browser.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    let boundary = buffer.search(/\r?\n\r?\n/u);
    while (boundary >= 0) {
      const frame = buffer.slice(0, boundary);
      const separator = /^\r\n/u.test(buffer.slice(boundary)) ? 4 : 2;
      buffer = buffer.slice(boundary + separator);
      let event = "message";
      const data = [];
      frame.split(/\r?\n/u).forEach((line) => {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
      });
      if (data.length) {
        const payload = JSON.parse(data.join("\n"));
        if (event === "error") {
          await reader.cancel().catch(() => {});
          throw new Error(cleanText(payload?.message || "Hermes could not complete this run.", 500));
        }
        await onEvent(event, payload || {});
      }
      boundary = buffer.search(/\r?\n\r?\n/u);
    }
    if (done) break;
  }
}

function readableToolName(value) {
  return cleanText(value || "Hermes tool", 100)
    .replace(/^mcp__/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function updateHermesActivity(message, event, payload = {}) {
  const runtime = message.aiRuntime || (message.aiRuntime = { source: "hermes_backend", activity: [] });
  const activity = Array.isArray(runtime.activity) ? runtime.activity : (runtime.activity = []);
  runtime.stage = cleanText(payload.stage || runtime.stage || "Hermes connected", 100);
  if (event === "reasoning") {
    runtime.stage = "Hermes reasoning";
    if (!activity.some((item) => item.kind === "reasoning")) {
      activity.push({ id: `reasoning-${payload.seq || Date.now()}`, kind: "reasoning", name: "Hermes reasoning", state: "running", detail: "Planning the strongest answer" });
    }
  }
  if (event === "tool.started") {
    const name = readableToolName(payload.tool_name);
    runtime.stage = `Using ${name}`;
    activity.push({ id: `tool-${payload.seq || Date.now()}`, kind: "tool", name, state: "running", detail: cleanText(payload.preview || "Running", 180) });
  }
  if (event === "tool.completed" || event === "tool.failed") {
    const name = readableToolName(payload.tool_name);
    const active = [...activity].reverse().find((item) => item.kind === "tool" && item.name === name && item.state === "running");
    const state = event === "tool.completed" ? "complete" : "failed";
    if (active) Object.assign(active, { state, detail: cleanText(payload.preview || (state === "complete" ? "Complete" : "Failed"), 180) });
    else activity.push({ id: `tool-${payload.seq || Date.now()}`, kind: "tool", name, state, detail: cleanText(payload.preview || state, 180) });
  }
  if (event === "assistant.delta") runtime.stage = activity.some((item) => item.kind === "tool") ? "Composing with live results" : "Streaming response";
  if (event === "run.completed") {
    runtime.stage = "Complete";
    activity.forEach((item) => { if (item.state === "running") item.state = "complete"; });
  }
  runtime.activity = activity.slice(-16);
}

function operatorStatusText(operator) {
  const state = String(operator?.state || "connecting").replaceAll("_", " ");
  const summary = cleanText(operator?.summary || "", 280);
  if (operator?.state === "awaiting_approval") {
    return summary || "PhantomBot prepared a bounded plan. Review the exact scope before execution.";
  }
  if (operator?.state === "completed") {
    return summary || "The governed task passed verification and has a durable receipt.";
  }
  if (operator?.state === "denied") return "The proposed operation was denied. No approved change was executed.";
  if (operator?.state === "blocked") return summary || "Hermes could not produce an operation within the allowed first-slice policy.";
  if (operator?.state === "failed") return summary || "The governed operator failed closed. Check Activity for its recorded error.";
  if (operator?.state === "cancelled") return "The governed operator session was cancelled.";
  return `${state.charAt(0).toUpperCase()}${state.slice(1)}…`;
}

function operatorEventLabel(event) {
  const labels = {
    connecting: "Starting the workspace",
    connected: "Workspace connected",
    analyzing: "Analyzing request",
    context_inspection: "Inspecting workspace context",
    plan_created: "Plan created",
    message_delta: "Response prepared",
    approval_required: "Approval required",
    operation_started: "Approved operation started",
    operation_progress: "Operation progress",
    tool_result: "Tool result recorded",
    usage: "Usage recorded",
    completed: "Verification complete",
    blocked: "Blocked by policy",
    cancelled: "Cancelled",
    disconnected: "ACP disconnected",
    failed: "Failed closed",
  };
  return labels[event?.type] || String(event?.type || "Update").replaceAll("_", " ");
}

function operatorEventSummary(event) {
  const summary = cleanText(event?.summary || "", 500);
  if (event?.type !== "message_delta") return summary;
  const publicText = summary.split(/<phantom_(?:tool_intent|engineering_plan)>/iu, 1)[0].trim();
  return publicText || "PhantomBot prepared a governed operation proposal.";
}

function operatorPlanHtml(plan) {
  const operations = Array.isArray(plan?.operations) ? plan.operations : [];
  if (!operations.length) return "";
  return `<div><dt>Exact plan</dt><dd><ol class="phantombot-operator-plan">${operations.map((operation) => {
    const payload = JSON.stringify(operation, null, 2);
    return `<li><b>${esc(operation.id || "operation")} · ${esc(String(operation.kind || "").replaceAll("_", " "))}</b>
      <span>${esc(operation.summary || "")}</span>
      <details><summary>Review exact immutable payload</summary><pre>${esc(payload)}</pre></details>
    </li>`;
  }).join("")}</ol></dd></div>`;
}

function operatorTimelineHtml(operator) {
  if (!operator) return "";
  const events = Array.isArray(operator.events) ? operator.events.slice(-8) : [];
  const run = operator.run || null;
  const intent = operator.intent || null;
  const plan = intent?.operations ? intent : run?.inputs?.plan;
  const scope = operator.state === "awaiting_approval" && run
    ? `<dl class="phantombot-operator-scope">
        <div><dt>Project</dt><dd>${esc(operator.workspace || "")}</dd></div>
        <div><dt>Change</dt><dd>${esc(intent?.summary || run.expected_effect || "Bound engineering task")}</dd></div>
        ${operatorPlanHtml(plan)}
        ${plan ? "" : `<div><dt>File</dt><dd>${esc(intent?.relativePath || run.inputs?.relativePath || "")}</dd></div>
        <div><dt>Command</dt><dd>${esc(intent?.testCommand || run.inputs?.testCommand || "")}</dd></div>`}
        <div><dt>Scope</dt><dd>${esc(run.scope || "")}</dd></div>
        <div><dt>Risk</dt><dd>${esc(run.risk || "approval required")}</dd></div>
      </dl>`
    : "";
  const approval = operator.state === "awaiting_approval" && run?.id
    ? `<div class="phantombot-operator-actions">
        <button type="button" data-operator-approve="${esc(run.id)}">Approve exact immutable plan</button>
        <button type="button" data-operator-reject="${esc(run.id)}">Deny</button>
      </div>`
    : "";
  const receipt = operator.receiptId
    ? `<p class="phantombot-operator-receipt">${operator.receiptVerified === false ? "Failure" : "Verified"} receipt <code>${esc(operator.receiptId)}</code>${operator.memoryId ? " · memory saved" : ""}</p>`
    : "";
  return `<section class="phantombot-operator" data-operator-session="${esc(operator.id || "")}">
    <header><b>Execution</b><span data-state="${esc(operator.state || "connecting")}">${esc(String(operator.state || "connecting").replaceAll("_", " "))}</span></header>
    <ol>${events.map((event) => {
      const summary = operatorEventSummary(event);
      return `<li><i></i><span><b>${esc(operatorEventLabel(event))}</b>${summary ? `<small>${esc(summary)}</small>` : ""}</span></li>`;
    }).join("")}</ol>
    ${scope}${approval}${receipt}
  </section>`;
}

function normalizedTask(task = {}) {
  const messages = Array.isArray(task.messages)
    ? task.messages.map(normalizedMessage).filter((message) => message.q).slice(-MAX_MESSAGES)
    : [];
  const savedTitle = cleanText(task.title || NEW_TASK_TITLE, 72);
  return {
    id: cleanText(task.id || uid("pbtask"), 80),
    title: savedTitle === "New task" ? NEW_TASK_TITLE : savedTitle,
    createdAt: cleanText(task.createdAt || new Date().toISOString(), 60),
    updatedAt: cleanText(task.updatedAt || task.createdAt || new Date().toISOString(), 60),
    pinned: !!task.pinned,
    archived: !!task.archived,
    effort: ["instant", "thinking", "deep"].includes(task.effort) ? task.effort : "instant",
    messages,
  };
}

function createTask() {
  const now = new Date().toISOString();
  return normalizedTask({
    id: uid("pbtask"),
    title: NEW_TASK_TITLE,
    createdAt: now,
    updatedAt: now,
    messages: [],
  });
}

function loadTaskState(force = false) {
  const workspace = currentWs();
  if (!force && taskState.workspace === workspace && taskState.tasks.length) return;
  let parsed = null;
  try {
    parsed = JSON.parse(workspaceStorageGetItem(TASKS_KEY, { migrateGlobal: false }) || "null");
  } catch {
    parsed = null;
  }
  const tasks = Array.isArray(parsed?.tasks)
    ? parsed.tasks.map(normalizedTask).filter((task) => task.id).slice(0, MAX_TASKS)
    : [];
  if (!tasks.length) tasks.push(createTask());
  const activeId = tasks.some((task) => task.id === parsed?.activeId) ? parsed.activeId : tasks[0].id;
  taskState = { workspace, activeId, tasks };
  persistTaskState();
}

function serializableMedia(media = []) {
  return media.filter((item) => {
    const url = String(item?.url || "");
    return url && !/^(?:blob:|data:)/i.test(url);
  }).slice(0, 8);
}

function persistTaskState() {
  const payload = {
    version: 1,
    activeId: taskState.activeId,
    tasks: taskState.tasks.slice(0, MAX_TASKS).map((task) => ({
      ...task,
      messages: task.messages.slice(-MAX_MESSAGES).map((message) => ({
        ...message,
        say: message.say,
        media: serializableMedia(message.media),
        attachments: attachmentsForStorage(message.attachments),
        pending: !!message.pending,
        error: !!message.error,
      })),
    })),
  };
  workspaceStorageSetItem(TASKS_KEY, JSON.stringify(payload));
}

function activeTask() {
  let task = taskState.tasks.find((item) => item.id === taskState.activeId);
  if (!task) {
    task = createTask();
    taskState.tasks.unshift(task);
    taskState.activeId = task.id;
    persistTaskState();
  }
  return task;
}

function titleFromPrompt(prompt) {
  const title = cleanText(prompt, 160).replace(/\s+/g, " ").trim();
  if (!title) return NEW_TASK_TITLE;
  return title.length > 52 ? `${title.slice(0, 49).trimEnd()}…` : title;
}

function relativeTaskTime(value) {
  const stamp = new Date(value).getTime();
  if (!Number.isFinite(stamp)) return "";
  const minutes = Math.max(0, Math.round((Date.now() - stamp) / 60000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

function pane(tab) {
  return rootEl?.querySelector(`[data-phantomai-pane="${tab}"]`) || null;
}

function taskRowHtml(task) {
  if (task.archived) {
    return `<div class="phantombot-task-row is-archived">
      <button type="button" class="phantombot-task" data-phantombot-unarchive="${esc(task.id)}" aria-label="Restore ${esc(task.title || NEW_TASK_TITLE)}">
        <span>${esc(task.title || NEW_TASK_TITLE)}</span>
        <small>Restore · ${esc(relativeTaskTime(task.updatedAt))}</small>
      </button>
    </div>`;
  }
  return `<div class="phantombot-task-row ${task.id === taskState.activeId ? "is-active" : ""}">
    <button type="button" class="phantombot-task" data-phantombot-task="${esc(task.id)}">
      <span>${esc(task.title || NEW_TASK_TITLE)}</span>
      <small>${esc(relativeTaskTime(task.updatedAt))}</small>
    </button>
    <button type="button" class="phantombot-task-pin" data-phantombot-pin="${esc(task.id)}" aria-pressed="${task.pinned ? "true" : "false"}" aria-label="${task.pinned ? "Unpin" : "Pin"} ${esc(task.title || NEW_TASK_TITLE)}" title="${task.pinned ? "Unpin" : "Pin"}">${task.pinned ? "◆" : "◇"}</button>
  </div>`;
}

function paintTaskRail() {
  if (!rootEl) return;
  const search = cleanText(rootEl.querySelector("[data-phantombot-session-search]")?.value || "", 120).toLowerCase().trim();
  const matchesSearch = (task) => {
    if (!search) return true;
    const searchable = [task.title, ...task.messages.flatMap((message) => [message.q, message.say])].join(" ").toLowerCase();
    return searchable.includes(search);
  };
  const visibleTasks = taskState.tasks.filter((task) => !task.archived && matchesSearch(task));
  const archivedTasks = taskState.tasks.filter((task) => task.archived && matchesSearch(task));
  const pinned = visibleTasks.filter((task) => task.pinned);
  const recent = visibleTasks.filter((task) => !task.pinned);
  const pinnedList = rootEl.querySelector("[data-phantombot-pinned-list]");
  if (pinnedList) pinnedList.innerHTML = pinned.map(taskRowHtml).join("");
  const list = rootEl.querySelector("[data-phantombot-task-list]");
  if (list) list.innerHTML = recent.slice(0, 30).map(taskRowHtml).join("");
  const pinHint = rootEl.querySelector("[data-phantombot-pin-hint]");
  if (pinHint) pinHint.hidden = pinned.length > 0 || !!search;
  const pinnedCount = rootEl.querySelector("[data-phantombot-pinned-count]");
  if (pinnedCount) pinnedCount.textContent = String(pinned.length);
  const sessionCount = rootEl.querySelector("[data-phantombot-session-count]");
  if (sessionCount) sessionCount.textContent = String(visibleTasks.length);
  const archiveSection = rootEl.querySelector("[data-phantombot-archive-section]");
  const archiveList = rootEl.querySelector("[data-phantombot-archive-list]");
  const archiveCount = rootEl.querySelector("[data-phantombot-archive-count]");
  const archiveToggle = rootEl.querySelector("[data-phantombot-toggle-archives]");
  const allArchivedCount = taskState.tasks.filter((task) => task.archived).length;
  if (archiveSection) archiveSection.hidden = allArchivedCount === 0;
  if (archiveCount) archiveCount.textContent = String(search ? archivedTasks.length : allArchivedCount);
  const showArchived = archivedExpanded || !!search;
  if (archiveList) {
    archiveList.hidden = !showArchived;
    archiveList.innerHTML = archivedTasks.map(taskRowHtml).join("");
  }
  if (archiveToggle) archiveToggle.setAttribute("aria-expanded", showArchived ? "true" : "false");
  const title = activeTask().title || NEW_TASK_TITLE;
  rootEl.querySelectorAll("[data-phantombot-current-title]").forEach((node) => {
    node.textContent = title;
  });
  const contextTitle = rootEl.querySelector("[data-phantombot-context-title]");
  if (contextTitle) contextTitle.textContent = title;
  const effort = rootEl.querySelector("[data-phantombot-effort]");
  if (effort) effort.value = activeTask().effort || "instant";
  paintSessionHud();
  paintDetailDrawer();
}

function taskArtifacts(task) {
  const artifacts = [];
  task.messages.forEach((message, messageIndex) => {
    (message.media || []).forEach((item) => artifacts.push({
      kind: item.type === "video" ? "Video" : "Image",
      title: item.title || "Generated media",
      detail: item.status || "saved",
      messageIndex,
    }));
    (message.cards || []).forEach((item) => artifacts.push({
      kind: item.kicker || "Artifact",
      title: item.title || "Workspace item",
      detail: item.meta || item.body || "",
      messageIndex,
    }));
    (message.attachments || []).forEach((item) => artifacts.push({
      kind: item.kind || "File",
      title: item.name || "Attachment",
      detail: item.summary || "",
      messageIndex,
    }));
  });
  return artifacts.slice(-24).reverse();
}

function latestOperator(task) {
  return [...task.messages].reverse().find((message) => message.operator)?.operator || null;
}

function taskContextCount(task) {
  return task.messages.reduce((total, message) => total
    + (message.attachments?.length || 0)
    + (message.cards?.length || 0)
    + (message.media?.length || 0), task.messages.length ? 1 : 0);
}

function sessionState(task, operator) {
  if (runningRequest?.taskId === task.id) return { id: "working", label: "Working" };
  if (operator?.state === "awaiting_approval") return { id: "approval", label: "Approval needed" };
  if (["failed", "blocked"].includes(operator?.state)) return { id: "attention", label: "Needs attention" };
  if (task.messages.some((message) => message.error)) return { id: "attention", label: "Recovered" };
  if (task.messages.length) return { id: "ready", label: "Ready to continue" };
  return { id: "ready", label: "Ready" };
}

function missionConstellation(task) {
  const messages = task.messages || [];
  const first = messages[0] || null;
  const latest = messages.at(-1) || null;
  const operator = latestOperator(task);
  const artifacts = taskArtifacts(task);
  const hasResponse = Boolean(latest?.say && !latest.pending && !latest.error);
  const hasContext = taskContextCount(task) > 1;
  const hasVerifiedReceipt = Boolean(operator?.receiptId && operator?.receiptVerified !== false);
  const hasProof = hasVerifiedReceipt || artifacts.length > 0;
  const awaitingApproval = operator?.state === "awaiting_approval";
  const failed = ["failed", "blocked"].includes(operator?.state) || Boolean(latest?.error);
  const working = runningRequest?.taskId === task.id || Boolean(latest?.pending);
  const nextMove = hasResponse ? inferredNextMoves(task, latest)[0] : null;
  const phases = [
    {
      id: "intent",
      name: "Intent",
      state: first ? "complete" : "ready",
      detail: first ? "Objective captured" : "Waiting for the objective",
    },
    {
      id: "context",
      name: "Context",
      state: hasContext ? "complete" : first ? "active" : "waiting",
      detail: hasContext ? `${taskContextCount(task)} grounded signals` : first ? "Workspace context attached" : "No context yet",
    },
    {
      id: "work",
      name: "Work",
      state: failed ? "attention" : awaitingApproval ? "blocked" : working ? "active" : hasResponse ? "complete" : "waiting",
      detail: failed
        ? "Needs attention"
        : awaitingApproval
          ? "Decision required"
          : working
            ? "In motion"
            : hasResponse
              ? operator?.state === "completed" ? "Execution complete" : "Response ready"
              : "Not started",
    },
    {
      id: "proof",
      name: "Proof",
      state: hasProof ? "verified" : hasResponse ? "ready" : "waiting",
      detail: hasVerifiedReceipt
        ? "Receipt verified"
        : artifacts.length
          ? `${artifacts.length} output${artifacts.length === 1 ? "" : "s"} attached`
          : hasResponse
            ? "Verification is the next gate"
            : "Awaiting work",
    },
    {
      id: "evolve",
      name: "Next orbit",
      state: nextMove ? "ready" : "waiting",
      detail: nextMove ? nextMove[0] : "Appears after a response",
    },
  ];
  return {
    objective: first?.q || "Describe the outcome you want PhantomBot to own.",
    phases,
    confirmedCount: phases.filter((phase) => ["complete", "verified"].includes(phase.state)).length,
    nextMove,
    state: sessionState(task, operator),
    operator,
    artifacts,
  };
}

function brainMeshHtml(mesh = getOperatorBrainMesh()) {
  return `<section class="phantombot-brain-mesh" data-phantombot-brain-mesh-panel>
    <header><div><span>LIVE BRAIN MESH</span><b>${esc(mesh.activeCount)} of ${esc(mesh.totalCount)} lanes active</b></div><button type="button" data-phantombot-manage-mesh>Manage mesh</button></header>
    <div>${mesh.nodes.map((node) => `<article data-state="${esc(node.state)}">
      <i aria-hidden="true"></i><span><b>${esc(node.name)}</b><small>${esc(node.status)} · ${esc(node.detail)}</small></span>
    </article>`).join("")}</div>
  </section>`;
}

function missionDetailHtml(mission) {
  return `<section class="phantombot-mission-dossier">
    <header><span>MISSION OBJECTIVE</span><h3>${esc(mission.objective)}</h3></header>
    <ol>${mission.phases.map((phase, index) => `<li data-state="${esc(phase.state)}">
      <span>${String(index + 1).padStart(2, "0")}</span><i aria-hidden="true"></i><div><b>${esc(phase.name)}</b><small>${esc(phase.detail)}</small></div>
    </li>`).join("")}</ol>
    <footer><b>${mission.confirmedCount} / ${mission.phases.length} signals confirmed</b><span>Only real replies, outputs, approvals, and receipts advance the map.</span></footer>
  </section>`;
}

function buildContinuityPacket(task) {
  const mission = missionConstellation(task);
  const recent = task.messages.slice(-6).map((message, index) => [
    `### Turn ${Math.max(1, task.messages.length - 5 + index)} · You`,
    cleanText(message.q, 1600),
    "",
    "#### PhantomBot",
    cleanText(message.say || "Response incomplete", 2400),
  ].join("\n")).join("\n\n");
  const proof = mission.operator?.receiptId
    ? `- Verified receipt: ${mission.operator.receiptId}`
    : mission.artifacts.length
      ? mission.artifacts.map((artifact) => `- ${artifact.kind}: ${artifact.title}`).join("\n")
      : "- No execution proof has been recorded yet.";
  return [
    "# PhantomBot Continuity Packet",
    "",
    `- Workspace: ${wsName(currentWs()) || "PhantomForce"}`,
    `- Session: ${task.title || NEW_TASK_TITLE}`,
    `- Mission state: ${mission.state.label}`,
    `- Confirmed signals: ${mission.confirmedCount}/${mission.phases.length}`,
    "",
    "## Objective",
    mission.objective,
    "",
    "## Mission map",
    ...mission.phases.map((phase) => `- ${phase.name}: ${phase.detail} [${phase.state}]`),
    "",
    "## Proof",
    proof,
    "",
    "## Recent working context",
    recent || "No turns yet.",
    "",
    "## Safest next move",
    mission.nextMove?.[1] || "Clarify the desired outcome before taking action.",
    "",
    "Continue from this evidence. Preserve approvals, do not invent completion, and verify consequential work before claiming it is done.",
  ].join("\n");
}

function paintSessionHud() {
  if (!rootEl) return;
  const task = activeTask();
  const operator = latestOperator(task);
  const artifacts = taskArtifacts(task);
  const approval = operator?.state === "awaiting_approval";
  const state = sessionState(task, operator);
  const setText = (selector, value) => rootEl.querySelectorAll(selector).forEach((node) => { node.textContent = String(value); });
  rootEl.dataset.sessionState = state.id;
  delete rootEl.dataset.workMode;
  setText("[data-phantombot-hud-title]", task.title || NEW_TASK_TITLE);
  setText("[data-phantombot-hud-subtitle]", `Adapts automatically · ${wsName(currentWs()) || "workspace"} context ready`);
  setText("[data-phantombot-hud-turns]", task.messages.length);
  setText("[data-phantombot-hud-context]", taskContextCount(task));
  setText("[data-phantombot-hud-artifacts]", artifacts.length);
  setText("[data-phantombot-hud-approval]", approval ? "Waiting" : "Clear");
  const stateNode = rootEl.querySelector("[data-phantombot-hud-state]");
  if (stateNode) {
    stateNode.dataset.state = state.id;
    const label = stateNode.childNodes[stateNode.childNodes.length - 1];
    if (label?.nodeType === Node.TEXT_NODE) label.textContent = state.label;
    else stateNode.append(document.createTextNode(state.label));
  }
  const nameInput = rootEl.querySelector("[data-phantombot-session-name]");
  if (nameInput && document.activeElement !== nameInput) nameInput.value = task.title || NEW_TASK_TITLE;
  const pin = rootEl.querySelector("[data-phantombot-pin-active]");
  if (pin) {
    pin.setAttribute("aria-pressed", task.pinned ? "true" : "false");
    pin.innerHTML = `<span>${task.pinned ? "◆" : "◇"}</span> ${task.pinned ? "Pinned" : "Pin"}`;
  }
  const mission = missionConstellation(task);
  const constellation = rootEl.querySelector("[data-phantombot-constellation]");
  if (constellation) {
    const progress = constellation.querySelector("[data-phantombot-constellation-progress]");
    const objective = constellation.querySelector("[data-phantombot-constellation-objective]");
    const nodes = constellation.querySelector("[data-phantombot-constellation-nodes]");
    const next = constellation.querySelector("[data-phantombot-mission-next]");
    if (progress) progress.textContent = `${mission.confirmedCount} / ${mission.phases.length} confirmed`;
    if (objective) objective.textContent = mission.objective;
    if (nodes) nodes.innerHTML = mission.phases.map((phase, index) => `<li data-state="${esc(phase.state)}" title="${esc(phase.detail)}">
      <span>${String(index + 1).padStart(2, "0")}</span><i aria-hidden="true"></i><b>${esc(phase.name)}</b><small>${esc(phase.detail)}</small>
    </li>`).join("");
    if (next) {
      next.hidden = !mission.nextMove;
      next.dataset.phantombotMissionNext = mission.nextMove?.[1] || "";
      const label = next.querySelector("b");
      if (label) label.textContent = mission.nextMove?.[0] || "Next move";
    }
  }
  const mesh = getOperatorBrainMesh();
  const meshButton = rootEl.querySelector("[data-phantombot-brain-mesh]");
  if (meshButton) {
    meshButton.dataset.state = mesh.loading ? "checking" : mesh.attentionCount ? "attention" : mesh.activeCount ? "connected" : "setup";
    meshButton.innerHTML = `<i aria-hidden="true"></i><span><b>${mesh.loading ? "Mapping mesh" : `${mesh.activeCount} brain lane${mesh.activeCount === 1 ? "" : "s"} live`}</b><small>${mesh.loading ? "Checking real connections" : `${mesh.totalCount} governed lanes visible`}</small></span>`;
  }
}

function detailEmpty(title, copy) {
  return `<div class="phantombot-detail-empty"><span>◇</span><b>${esc(title)}</b><p>${esc(copy)}</p></div>`;
}

function paintDetailDrawer() {
  if (!rootEl) return;
  const body = rootEl.querySelector("[data-phantombot-detail-body]");
  if (!body) return;
  const task = activeTask();
  const operator = latestOperator(task);
  const artifacts = taskArtifacts(task);
  rootEl.querySelectorAll("[data-phantombot-detail-tab]").forEach((button) => {
    const active = button.dataset.phantombotDetailTab === detailTab;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
  });

  if (detailTab === "mission") {
    body.innerHTML = `${missionDetailHtml(missionConstellation(task))}${brainMeshHtml()}`;
    return;
  }
  if (detailTab === "timeline") {
    const entries = task.messages.map((message, index) => ({ message, index })).reverse();
    body.innerHTML = entries.length ? `<ol class="phantombot-detail-timeline">${entries.map(({ message, index }) => `
      <li><button type="button" data-phantombot-timeline-index="${index}">
        <i></i><span><b>${esc(titleFromPrompt(message.q))}</b><small>${esc(relativeTaskTime(message.createdAt))}</small></span>
      </button></li>`).join("")}</ol>` : detailEmpty("No turns yet", "Conversation turns will appear here.");
    return;
  }
  if (detailTab === "steps") {
    const events = Array.isArray(operator?.events) ? operator.events : [];
    body.innerHTML = events.length ? `<ol class="phantombot-detail-steps">${events.map((event) => `
      <li data-state="${esc(event.type || "update")}"><i></i><span><b>${esc(operatorEventLabel(event))}</b><small>${esc(operatorEventSummary(event))}</small></span></li>`).join("")}</ol>` : detailEmpty("No active plan", "Real execution steps appear here when PhantomBot uses tools.");
    return;
  }
  if (detailTab === "artifacts") {
    body.innerHTML = artifacts.length ? `<div class="phantombot-detail-artifacts">${artifacts.map((artifact) => `
      <button type="button" data-phantombot-timeline-index="${artifact.messageIndex}">
        <span>${esc(String(artifact.kind).slice(0, 1).toUpperCase())}</span>
        <b>${esc(artifact.title)}</b><small>${esc(artifact.detail)}</small>
      </button>`).join("")}</div>` : detailEmpty("No outputs yet", "Files, images, reports, and workspace items stay attached to this session.");
    return;
  }

  const attachmentCount = task.messages.reduce((total, message) => total + (message.attachments?.length || 0), 0);
  const approval = operator?.state === "awaiting_approval";
  const brain = selectedBrainIdentity();
  body.innerHTML = `<dl class="phantombot-context-list">
    <div><dt>Workspace</dt><dd>${esc(wsName(currentWs()) || "PhantomForce")}</dd></div>
    <div><dt>Session</dt><dd>${esc(task.title || NEW_TASK_TITLE)}</dd></div>
    <div><dt>Provider</dt><dd>${esc(brain.provider)}</dd></div>
    <div><dt>Model</dt><dd>${esc(brain.model)}</dd></div>
    <div><dt>Runtime</dt><dd>${esc(brain.status.label)}</dd></div>
    <div><dt>Effort</dt><dd>${esc((task.effort || "instant").replace(/^./, (c) => c.toUpperCase()))}</dd></div>
    <div><dt>Attachments</dt><dd>${attachmentCount}</dd></div>
    <div><dt>Artifacts</dt><dd>${artifacts.length}</dd></div>
    <div><dt>Memory</dt><dd>Workspace scoped</dd></div>
    <div><dt>Approval</dt><dd class="${approval ? "is-waiting" : ""}">${approval ? "Waiting for you" : "No decision pending"}</dd></div>
  </dl>${brainMeshHtml()}`;
}

function openDetailDrawer(tab = "context") {
  if (!rootEl) return;
  closeSessionMenu({ restoreFocus: false });
  closeModelMenu({ restoreFocus: false });
  detailTab = ["mission", "context", "timeline", "steps", "artifacts"].includes(tab) ? tab : "context";
  const drawer = rootEl.querySelector("[data-phantombot-context-drawer]");
  if (!drawer) return;
  overlayReturnFocus.context = document.activeElement;
  drawer.hidden = false;
  setChildrenInert(drawer.parentElement, drawer, true);
  rootEl.classList.add("is-context-open");
  paintDetailDrawer();
  requestAnimationFrame(() => focusWithoutScroll(drawer.querySelector("[data-phantombot-close-context]") || drawer));
}

function closeDetailDrawer({ restoreFocus = false } = {}) {
  if (!rootEl) return;
  const returnTarget = overlayReturnFocus.context;
  const drawer = rootEl.querySelector("[data-phantombot-context-drawer]");
  if (drawer) {
    drawer.hidden = true;
    setChildrenInert(drawer.parentElement, drawer, false);
  }
  rootEl.classList.remove("is-context-open");
  if (restoreFocus) requestAnimationFrame(() => focusWithoutScroll(returnTarget));
  overlayReturnFocus.context = null;
}

function startNewTask() {
  closeSessionMenu({ restoreFocus: false });
  closeDetailDrawer({ restoreFocus: false });
  closeModelMenu({ restoreFocus: false });
  closeCompactRail({ restoreFocus: false });
  const task = createTask();
  taskState.tasks.unshift(task);
  taskState.tasks = taskState.tasks.slice(0, MAX_TASKS);
  taskState.activeId = task.id;
  sessionStartedAt = Date.now();
  persistTaskState();
  activatePhantomAiTab("chat");
  paintTaskRail();
  chatBindings?.paint(true);
  if (chatBindings?.input) {
    chatBindings.input.value = "";
    chatBindings.resize();
    chatBindings.input.focus();
  }
  chatBindings?.clearAttachments?.();
}

function activateTask(id) {
  if (!taskState.tasks.some((task) => task.id === id)) return;
  closeSessionMenu({ restoreFocus: false });
  closeDetailDrawer({ restoreFocus: false });
  closeModelMenu({ restoreFocus: false });
  taskState.activeId = id;
  persistTaskState();
  activatePhantomAiTab("chat");
  paintTaskRail();
  chatBindings?.paint(true);
  sessionStartedAt = Date.now();
  closeCompactRail({ restoreFocus: false });
}

function toggleTaskPin(id) {
  const task = taskState.tasks.find((item) => item.id === id);
  if (!task) return;
  task.pinned = !task.pinned;
  task.updatedAt = new Date().toISOString();
  persistTaskState();
  paintTaskRail();
}

function openSessionMenu() {
  const menu = rootEl?.querySelector("[data-phantombot-session-menu]");
  const name = rootEl?.querySelector("[data-phantombot-session-name]");
  if (!menu) return;
  closeDetailDrawer({ restoreFocus: false });
  closeModelMenu({ restoreFocus: false });
  overlayReturnFocus.session = document.activeElement;
  menu.hidden = false;
  setChildrenInert(menu.parentElement, menu, true);
  if (name) {
    name.value = activeTask().title || NEW_TASK_TITLE;
    focusWithoutScroll(name);
    name.select();
    requestAnimationFrame(() => {
      if (document.activeElement !== name) focusWithoutScroll(name);
      if (document.activeElement === name) name.select();
    });
  }
}

function closeSessionMenu({ restoreFocus = false } = {}) {
  const returnTarget = overlayReturnFocus.session;
  const menu = rootEl?.querySelector("[data-phantombot-session-menu]");
  if (menu) {
    menu.hidden = true;
    setChildrenInert(menu.parentElement, menu, false);
  }
  if (restoreFocus) {
    const fallbackTarget = [...(rootEl?.querySelectorAll("[data-phantombot-manage-session]") || [])]
      .find((element) => element.isConnected && element.getBoundingClientRect().width > 0);
    const focusTarget = returnTarget?.isConnected ? returnTarget : fallbackTarget;
    // Restore immediately after removing inert, then reinforce on the next
    // frame in case the browser's Escape keyup or layout work moves focus.
    focusWithoutScroll(focusTarget);
    requestAnimationFrame(() => {
      if (document.activeElement !== focusTarget) focusWithoutScroll(focusTarget);
    });
  }
  overlayReturnFocus.session = null;
}

function paintBrainIdentity() {
  if (!rootEl) return;
  const brain = selectedBrainIdentity();
  const label = `${brain.provider} · ${brain.model}`;
  rootEl.querySelectorAll("[data-phantombot-model-label]").forEach((node) => { node.textContent = label; });
  rootEl.querySelectorAll("[data-phantombot-brand-provider]").forEach((node) => { node.textContent = brain.provider; });
  rootEl.querySelectorAll("[data-phantombot-profile-provider]").forEach((node) => { node.textContent = `${brain.provider} workspace`; });
  rootEl.querySelectorAll("[data-phantombot-runtime-model]").forEach((node) => { node.textContent = brain.model; });
  const companion = rootEl.querySelector("[data-phantombot-companion] span");
  if (companion && !runningRequest) companion.textContent = brain.status.label;
}

function paintModelMenu() {
  const menu = rootEl?.querySelector("[data-phantombot-model-menu]");
  if (!menu) return;
  const choices = getOperatorBrainChoices();
  menu.innerHTML = `
    <header><span>HERMES BRAIN</span><b>Choose from the models Hermes can actually use</b></header>
    <button type="button" class="phantombot-brain-choice ${choices.automatic.selected ? "is-active" : ""}" role="menuitemradio" aria-checked="${choices.automatic.selected}" data-phantombot-brain-auto>
      <span><b>Phantom Hybrid · Automatic</b><small>${esc(choices.automatic.label)} · routes each request to the best available brain</small></span><i>${choices.automatic.selected ? "✓" : ""}</i>
    </button>
    <div class="phantombot-model-options">
      ${choices.providers.map((provider) => `<section class="is-${esc(provider.state)}">
        <p><span>${esc(provider.name)}</span><em>${esc(provider.status)}</em></p>
        ${provider.models.map((model) => `<button type="button" class="phantombot-brain-choice ${model.selected ? "is-active" : ""}" role="menuitemradio" aria-checked="${model.selected}" data-phantombot-brain-provider="${esc(provider.id)}" data-phantombot-brain-model="${esc(model.id)}">
          <span><b>${esc(model.label)}</b><small>${esc(model.meta || provider.detail)}</small></span><i>${model.selected ? "✓" : ""}</i>
        </button>`).join("")}
      </section>`).join("")}
    </div>
    <button type="button" class="phantombot-manage-models" role="menuitem" data-phantombot-manage-models>Manage connections and custom models <i>→</i></button>`;
  paintBrainIdentity();
}

function openModelMenu(trigger) {
  const menu = rootEl?.querySelector("[data-phantombot-model-menu]");
  if (!menu) return;
  closeSessionMenu({ restoreFocus: false });
  closeDetailDrawer({ restoreFocus: false });
  overlayReturnFocus.model = trigger || document.activeElement;
  paintModelMenu();
  menu.hidden = false;
  trigger?.setAttribute("aria-expanded", "true");
  requestAnimationFrame(() => focusWithoutScroll(menu.querySelector(".is-active") || visibleFocusables(menu)[0]));
}

function closeModelMenu({ restoreFocus = false } = {}) {
  const returnTarget = overlayReturnFocus.model;
  const menu = rootEl?.querySelector("[data-phantombot-model-menu]");
  if (menu) menu.hidden = true;
  rootEl?.querySelector("[data-phantombot-model]")?.setAttribute("aria-expanded", "false");
  if (restoreFocus) {
    const fallbackTarget = [...(rootEl?.querySelectorAll("[data-phantombot-model]") || [])]
      .find((element) => element.isConnected && element.getBoundingClientRect().width > 0);
    const focusTarget = returnTarget?.isConnected ? returnTarget : fallbackTarget;
    focusWithoutScroll(focusTarget);
    requestAnimationFrame(() => {
      if (document.activeElement !== focusTarget) focusWithoutScroll(focusTarget);
    });
  }
  overlayReturnFocus.model = null;
}

function openCompactRail(trigger) {
  if (!rootEl) return;
  const rail = rootEl.querySelector(".phantombot-taskrail");
  const stage = rootEl.querySelector(".phantombot-stage");
  if (!rail || !stage) return;
  closeSessionMenu({ restoreFocus: false });
  closeDetailDrawer({ restoreFocus: false });
  closeModelMenu({ restoreFocus: false });
  overlayReturnFocus.rail = trigger || document.activeElement;
  rootEl.classList.add("is-rail-open");
  rail.setAttribute("role", "dialog");
  rail.setAttribute("aria-modal", "true");
  rail.setAttribute("tabindex", "-1");
  stage.setAttribute("inert", "");
  rootEl.querySelectorAll("[data-phantombot-rail-toggle]").forEach((button) => button.setAttribute("aria-expanded", "true"));
  requestAnimationFrame(() => focusWithoutScroll(visibleFocusables(rail)[0] || rail));
}

function closeCompactRail({ restoreFocus = false } = {}) {
  if (!rootEl) return;
  const returnTarget = overlayReturnFocus.rail;
  const rail = rootEl.querySelector(".phantombot-taskrail");
  const stage = rootEl.querySelector(".phantombot-stage");
  rootEl.classList.remove("is-rail-open");
  rail?.removeAttribute("role");
  rail?.removeAttribute("aria-modal");
  rail?.removeAttribute("tabindex");
  stage?.removeAttribute("inert");
  rootEl.querySelectorAll("[data-phantombot-rail-toggle]").forEach((button) => button.setAttribute("aria-expanded", "false"));
  if (restoreFocus) requestAnimationFrame(() => focusWithoutScroll(returnTarget));
  overlayReturnFocus.rail = null;
}

function saveSessionName() {
  const input = rootEl?.querySelector("[data-phantombot-session-name]");
  const title = cleanText(input?.value || "", 72).replace(/\s+/g, " ").trim();
  if (!title) {
    setComposerStatus("Give this session a name first", "error");
    input?.focus();
    return;
  }
  const task = activeTask();
  task.title = title;
  task.updatedAt = new Date().toISOString();
  persistTaskState();
  closeSessionMenu();
  paintTaskRail();
  setComposerStatus("Session name saved", "live");
}

function archiveActiveTask() {
  const task = activeTask();
  if (runningRequest?.taskId === task.id) {
    setComposerStatus("Stop the active response before archiving this session", "error", 3600);
    return;
  }
  task.archived = true;
  task.updatedAt = new Date().toISOString();
  let next = taskState.tasks.find((item) => !item.archived && item.id !== task.id);
  if (!next) {
    next = createTask();
    taskState.tasks.unshift(next);
  }
  taskState.activeId = next.id;
  sessionStartedAt = Date.now();
  persistTaskState();
  closeSessionMenu();
  paintTaskRail();
  chatBindings?.paint(true);
  setComposerStatus("Session archived", "live");
}

function unarchiveTask(id) {
  const task = taskState.tasks.find((item) => item.id === id && item.archived);
  if (!task) return;
  task.archived = false;
  task.updatedAt = new Date().toISOString();
  taskState.activeId = task.id;
  taskState.tasks = [task, ...taskState.tasks.filter((item) => item.id !== task.id)];
  sessionStartedAt = Date.now();
  persistTaskState();
  closeCompactRail({ restoreFocus: false });
  activatePhantomAiTab("chat");
  paintTaskRail();
  chatBindings?.paint(true);
  setComposerStatus("Session restored", "live");
}

function exportActiveTask() {
  const task = activeTask();
  const artifacts = taskArtifacts(task);
  const turns = task.messages.map((message, index) => [
    `## ${index + 1}. You`,
    message.q,
    "",
    "### PhantomBot",
    message.say || "Response incomplete",
  ].join("\n")).join("\n\n");
  const artifactLines = artifacts.length
    ? artifacts.map((artifact) => `- ${artifact.kind}: ${artifact.title}${artifact.detail ? ` — ${artifact.detail}` : ""}`).join("\n")
    : "- No saved outputs";
  const brief = [
    `# ${task.title || NEW_TASK_TITLE}`,
    "",
    `- Workspace: ${wsName(currentWs()) || "PhantomForce"}`,
    `- Updated: ${task.updatedAt}`,
    `- Turns: ${task.messages.length}`,
    "",
    "## Outputs",
    artifactLines,
    "",
    turns || "No conversation turns yet.",
  ].join("\n");
  const blob = new Blob([brief], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${(task.title || "phantombot-session").replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "phantombot-session"}.md`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  closeSessionMenu();
  setComposerStatus("Session brief exported", "live");
}

async function copyContinuityPacket() {
  const task = activeTask();
  const packet = buildContinuityPacket(task);
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(packet);
    } else {
      const fallback = document.createElement("textarea");
      fallback.value = packet;
      fallback.setAttribute("readonly", "");
      fallback.style.position = "fixed";
      fallback.style.opacity = "0";
      document.body.appendChild(fallback);
      fallback.select();
      if (!document.execCommand("copy")) throw new Error("copy_failed");
      fallback.remove();
    }
    closeSessionMenu();
    setComposerStatus("Continuity packet copied — resume this mission anywhere", "live", 4200);
  } catch {
    setComposerStatus("Continuity packet could not be copied", "error", 4200);
  }
}

function branchActiveTask() {
  const task = activeTask();
  if (!task.messages.length) {
    setComposerStatus("Start the mission before creating a parallel path", "error");
    return;
  }
  branchTaskAt(task.messages.length - 1);
  setComposerStatus("Parallel mission path created", "live");
}

function branchTaskAt(messageIndex) {
  closeSessionMenu();
  const source = activeTask();
  const index = Math.max(0, Math.min(source.messages.length - 1, Number(messageIndex)));
  const now = new Date().toISOString();
  const branched = normalizedTask({
    ...source,
    id: uid("pbtask"),
    title: `${source.title} · branch`,
    pinned: false,
    createdAt: now,
    updatedAt: now,
    messages: source.messages.slice(0, index + 1),
  });
  taskState.tasks.unshift(branched);
  taskState.tasks = taskState.tasks.slice(0, MAX_TASKS);
  taskState.activeId = branched.id;
  sessionStartedAt = Date.now();
  persistTaskState();
  paintTaskRail();
  chatBindings?.paint(true);
}

function restoreTaskAt(messageIndex) {
  const task = activeTask();
  const index = Math.max(0, Math.min(task.messages.length - 1, Number(messageIndex)));
  const prompt = task.messages[index]?.q || "";
  task.messages = task.messages.slice(0, index);
  task.updatedAt = new Date().toISOString();
  persistTaskState();
  paintTaskRail();
  chatBindings?.paint(true);
  if (chatBindings?.input) {
    chatBindings.input.value = prompt;
    chatBindings.resize();
    chatBindings.input.focus();
  }
}

function cardActionHtml(action) {
  if (action.invoiceId) return `<button class="btn" data-invoice-open="${esc(action.invoiceId)}">${esc(action.label)}</button>`;
  if (action.invoiceDraftId) return `<button class="btn" data-invoice-create="${esc(action.invoiceDraftId)}">${esc(action.label)}</button>`;
  return `<button class="btn" data-open-ws="${esc(action.open)}">${esc(action.label)}</button>`;
}
function chatCardHtml(card, cardIndex, messageIndex) {
  if (card.invoice) invoiceStore.set(card.invoice.id, card.invoice);
  return `
    <article class="rcard${card.invoice ? " rcard-invoice" : ""}" data-card-index="${cardIndex}" data-message-index="${messageIndex}">
      <button class="rcard-x" data-card-remove data-card-index="${cardIndex}" data-message-index="${messageIndex}" aria-label="Remove card">×</button>
      <p class="rcard-kicker">${esc(card.kicker)}</p>
      <h4>${esc(card.title)}</h4>
      ${card.body ? `<p class="rcard-body">${esc(card.body)}</p>` : ""}
      ${card.meta ? `<p class="rcard-meta">${esc(card.meta)}</p>` : ""}
      ${card.actions?.length ? `<div class="rcard-actions">${card.actions.map(cardActionHtml).join("")}</div>` : ""}
    </article>`;
}

function attachmentHtml(att) {
  const thumb = att.kind === "image" && att.dataUrl
    ? `<img src="${esc(att.dataUrl)}" alt="${esc(att.name)}" class="phantomai-att-thumb" loading="lazy"/>`
    : `<span class="phantomai-att-icon">${attachIcon(att.kind)}</span>`;
  const findings = (att.findings || []).map((f) => `<li>${esc(f)}</li>`).join("");
  return `<figure class="phantomai-att">
    <div class="phantomai-att-head">${thumb}<div><b>${esc(att.name)}</b><span>${esc(att.summary || "")}</span></div></div>
    ${findings ? `<ul class="phantomai-att-findings">${findings}</ul>` : ""}
  </figure>`;
}
function pendingChipHtml(att) {
  const thumb = att.kind === "image" && att.dataUrl ? `<img src="${esc(att.dataUrl)}" alt=""/>` : `<span>${attachIcon(att.kind)}</span>`;
  return `<span class="phantomai-chip" data-att-id="${att.id}">${thumb}<b>${esc(att.name)}</b>${att.status === "reading" ? "<i>reading…</i>" : ""}<button data-att-remove="${att.id}" aria-label="Remove attachment">×</button></span>`;
}

function backgroundNoteFor(result) {
  const hermes = result?.hermes;
  if (!hermes || typeof hermes !== "object") return false;
  return !!(hermes.mission_id || hermes.missionId || hermes.background || hermes.running_in_background || hermes.route_tier === "mission");
}

function chatMediaHtml(media = {}) {
  const url = String(media.url || "");
  const safeUrl = /^(?:data:(?:image|video)\/(?:png|jpe?g|webp|gif|mp4|webm);base64,|https?:\/\/|\/|blob:)/i.test(url) ? url : "";
  if (!safeUrl) return "";
  const title = esc(String(media.title || "Generated media"));
  const status = esc(String(media.status || "saved"));
  const assetId = esc(String(media.assetId || media.id || ""));
  const type = media.type === "video" ? "video" : "image";
  const preview = type === "video"
    ? `<video src="${esc(safeUrl)}" controls playsinline preload="metadata" aria-label="${title}"></video>`
    : `<img src="${esc(safeUrl)}" alt="${title}" loading="lazy"/>`;
  return `<figure class="chat-media chat-media-${type}" data-chat-media-status="${status}">
    <div class="chat-media-frame">${preview}</div>
    <figcaption>
      <span>${title}</span>
      <b>${status === "saved" ? "Saved to Media Pool" : status === "queued" ? "Queued preview" : "Preview - not saved"}</b>
      <button type="button" data-phantombot-edit-media="${assetId}">Edit in PhantomCut</button>
    </figcaption>
  </figure>`;
}

function emptyStateHtml() {
  return `
    <section class="phantombot-empty">
      <div class="phantombot-presence" data-phantombot-presence>
        <span class="phantombot-presence-live"><i aria-hidden="true"></i>Live</span>
        <canvas class="phantombot-presence-canvas" data-phantombot-presence-canvas role="img"
          aria-label="PhantomBot animated character"></canvas>
        <span class="phantombot-presence-ring" aria-hidden="true"></span>
      </div>
      <h1>What are we working on?</h1>
      <span>Ask a question or describe the outcome. PhantomBot chooses the right path automatically.</span>
      <div class="phantombot-starters">
        ${UNIFIED_STARTERS.map((prompt) => `<button type="button" data-phantombot-prompt="${esc(prompt)}">${esc(prompt)}<i>↗</i></button>`).join("")}
      </div>
    </section>`;
}

function inlineRichText(value) {
  return esc(String(value || ""))
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
}

function richTextHtml(value) {
  const source = String(value || "").replace(/\r\n?/g, "\n");
  const blocks = [];
  const fenced = source.split(/```/);
  fenced.forEach((chunk, index) => {
    if (index % 2 === 1) {
      const firstBreak = chunk.indexOf("\n");
      const language = firstBreak >= 0 ? chunk.slice(0, firstBreak).trim() : "";
      const code = firstBreak >= 0 ? chunk.slice(firstBreak + 1) : chunk;
      blocks.push(`<div class="phantombot-code"><header><span>${esc(language || "code")}</span><button type="button" data-copy-code="${esc(code)}">Copy</button></header><pre><code>${esc(code)}</code></pre></div>`);
      return;
    }
    let listOpen = false;
    const lines = chunk.split("\n");
    lines.forEach((line) => {
      const trimmed = line.trim();
      const listMatch = /^[-*]\s+(.+)/.exec(trimmed);
      if (listMatch) {
        if (!listOpen) {
          blocks.push("<ul>");
          listOpen = true;
        }
        blocks.push(`<li>${inlineRichText(listMatch[1])}</li>`);
        return;
      }
      if (listOpen) {
        blocks.push("</ul>");
        listOpen = false;
      }
      const heading = /^(#{1,3})\s+(.+)/.exec(trimmed);
      if (heading) {
        const level = Math.min(4, heading[1].length + 1);
        blocks.push(`<h${level}>${inlineRichText(heading[2])}</h${level}>`);
      } else if (trimmed) {
        blocks.push(`<p>${inlineRichText(trimmed)}</p>`);
      }
    });
    if (listOpen) blocks.push("</ul>");
  });
  return blocks.join("");
}

function hermesActivityHtml(runtime, pending = false) {
  if (!runtime || runtime.source !== "hermes_backend") return "";
  const activity = Array.isArray(runtime.activity) ? runtime.activity.slice(-8) : [];
  const stage = cleanText(runtime.stage || (pending ? "Hermes connected" : "Complete"), 100);
  const elapsed = Number(runtime.elapsedMs) > 0 ? `${(Number(runtime.elapsedMs) / 1000).toFixed(1)}s` : "";
  return `<section class="phantombot-hermes-live ${pending ? "is-live" : "is-settled"}" aria-label="Hermes live execution">
    <header><span><i></i>Hermes live</span><b>${esc(stage)}</b>${elapsed ? `<time>${esc(elapsed)}</time>` : ""}</header>
    ${activity.length ? `<ol>${activity.map((item) => `<li class="is-${esc(["running", "complete", "failed", "stopped"].includes(item.state) ? item.state : "running")}"><i></i><span><b>${esc(item.name || "Hermes")}</b><small>${esc(item.detail || item.state || "Running")}</small></span></li>`).join("")}</ol>` : ""}
  </section>`;
}

function assistantTurnHtml(message, messageIndex) {
  if (message.pending) {
    const streamedReply = message.say
      ? `<div class="phantomai-chat-reply phantomai-rich-text is-streaming">${richTextHtml(message.say)}</div>`
      : `<div class="phantombot-thinking"><i></i><i></i><i></i></div>`;
    return `
      <article class="phantombot-turn is-assistant is-thinking" aria-label="PhantomBot is thinking">
        <div class="phantombot-avatar"><img src="/app/assets/brand-phantom-favicon.png" alt="" /></div>
        <div class="phantombot-turn-content">
          <header><b>PhantomBot</b><span>${message.operator ? "Working" : (message.aiRuntime?.stage || "Thinking")}</span></header>
          ${message.operator ? operatorTimelineHtml(message.operator) : `${hermesActivityHtml(message.aiRuntime, true)}${streamedReply}`}
        </div>
      </article>`;
  }
  const accountLimit = message.error && /usage limit|quota|rate limit|too many requests|429|subscription limit/i.test(String(message.say || ""));
  const runtime = message.aiRuntime;
  const runtimeProviderNames = { local_ollama: "Local / Ollama", codex_cli: "Codex", claude_cli: "Claude", openrouter_glm: "OpenRouter", chatgpt_bridge: "ChatGPT Bridge", deterministic_tool: "Built-in tool" };
  const runtimeProvider = runtime?.responding_provider_id || runtime?.provider || "";
  const runtimeModel = runtime?.responding_model_id || runtime?.model || "";
  const runtimeState = runtime?.state || (runtime?.source === "hermes_backend" ? "complete" : "degraded");
  const runtimeReceipt = runtime
    ? `<p class="phantomai-runtime-receipt is-${esc(runtimeState)}"><b>${esc(String(runtimeState).toUpperCase())}</b><span>${esc(runtimeProviderNames[runtimeProvider] || runtimeProvider || "Hermes")} · ${esc(runtimeModel || "automatic model")}${runtime.fallback_used ? " · fallback used" : ""}</span></p>`
    : "";
  return `
    <article class="phantombot-turn is-assistant ${message.error ? "is-error" : ""}">
      <div class="phantombot-avatar"><img src="/app/assets/brand-phantom-favicon.png" alt="" /></div>
      <div class="phantombot-turn-content">
        <header><b>PhantomBot</b>${message.background ? "<span>Working in background</span>" : ""}</header>
        ${runtimeReceipt}
        ${hermesActivityHtml(runtime)}
        <div class="phantomai-chat-reply phantomai-rich-text">${richTextHtml(message.say)}</div>
        ${operatorTimelineHtml(message.operator)}
        ${message.background ? `<p class="phantomai-chat-status">The task is still running. Results will stay attached to this workspace.</p>` : ""}
        ${accountLimit ? `<div class="record-actions"><button class="btn" type="button" data-phantombot-chatgpt-account data-open-ws="settings">Switch ChatGPT account</button></div>` : ""}
        ${(message.media || []).map(chatMediaHtml).join("")}
        ${(message.cards || []).map((card, cardIndex) => chatCardHtml(card, cardIndex, messageIndex)).join("")}
        <footer class="phantombot-turn-actions">
          <span>${esc(relativeTaskTime(message.createdAt))}</span>
          <button type="button" data-phantombot-branch="${messageIndex}" aria-label="Branch in new session" title="Branch in new session">⑂</button>
          <button type="button" data-phantombot-copy="${messageIndex}" aria-label="Copy response" title="Copy">□</button>
          <button type="button" data-phantombot-read="${messageIndex}" aria-label="Read response aloud" title="Read aloud">◒</button>
          <button type="button" data-phantombot-retry="${messageIndex}" aria-label="Retry response" title="Retry">↻</button>
        </footer>
      </div>
    </article>`;
}

async function pollOperatorMessage(task, message, paint) {
  const operatorId = message.operator?.id;
  if (!operatorId) throw new Error("Hermes operator session was not created.");
  while (true) {
    const payload = await operatorApi(`/phantom-ai/hermes-acp/sessions/${encodeURIComponent(operatorId)}`);
    message.operator = { ...payload.session, run: payload.run || null };
    message.say = operatorStatusText(message.operator);
    const settled = message.operator.state === "awaiting_approval" || ACP_TERMINAL_STATES.has(message.operator.state);
    message.pending = !settled;
    message.error = ["failed", "blocked"].includes(message.operator.state);
    task.updatedAt = new Date().toISOString();
    persistTaskState();
    if (taskState.activeId === task.id) paint(true);
    if (settled) return payload;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 700));
  }
}

function applyOperatorUpdate(task, message, payload, paint) {
  const priorEvents = Array.isArray(message.operator?.events) ? message.operator.events : [];
  const nextEvents = Array.isArray(payload.session?.events) ? payload.session.events : [];
  const bySequence = new Map();
  [...priorEvents, ...nextEvents].forEach((event) => {
    const sequence = Number(event?.sequence);
    if (Number.isSafeInteger(sequence) && sequence > 0) bySequence.set(sequence, event);
  });
  const events = [...bySequence.values()]
    .sort((left, right) => left.sequence - right.sequence)
    .slice(-500);
  message.operator = {
    ...(message.operator || {}),
    ...(payload.session || {}),
    events,
    run: payload.run || null,
    streamCursor: Number(payload.cursor) || message.operator?.streamCursor || 0,
  };
  message.say = operatorStatusText(message.operator);
  const settled = message.operator.state === "awaiting_approval" || ACP_TERMINAL_STATES.has(message.operator.state);
  message.pending = !settled;
  message.error = ["failed", "blocked"].includes(message.operator.state);
  task.updatedAt = new Date().toISOString();
  persistTaskState();
  if (taskState.activeId === task.id) paint(true);
  return settled;
}

async function streamOperatorMessage(task, message, paint, stream = null) {
  if (typeof WebSocket !== "function") throw new Error("websocket_unavailable");
  const operatorId = message.operator?.id;
  const token = session.token();
  const businessId = currentTenantId();
  if (!operatorId || !token) throw new Error("operator_stream_auth_unavailable");
  if (!businessId || message.operator.workspace !== businessId) throw new Error("operator_stream_business_mismatch");
  const configuredPath = cleanText(stream?.url || "", 500);
  const path = configuredPath || `/ws/phantom-ai/hermes-acp/sessions/${encodeURIComponent(operatorId)}`;
  const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
  const url = new URL(path, `${scheme}//${window.location.host}`).toString();
  let cursor = Math.max(
    Number(message.operator?.streamCursor) || 0,
    ...(message.operator?.events || []).map((event) => Number(event.sequence) || 0),
  );
  let lastError = new Error("operator_stream_disconnected");

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await new Promise((resolvePromise, rejectPromise) => {
        const socket = new WebSocket(url);
        let settled = false;
        let received = false;
        let livenessTimer = null;
        const armLiveness = () => {
          clearTimeout(livenessTimer);
          livenessTimer = setTimeout(() => {
            socket.close(4000, "heartbeat_timeout");
          }, 35_000);
        };
        const finish = (value) => {
          if (settled) return;
          settled = true;
          clearTimeout(livenessTimer);
          try { socket.close(1000, "client_settled"); } catch {}
          resolvePromise(value);
        };
        const fail = (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(livenessTimer);
          rejectPromise(error);
        };
        socket.addEventListener("open", () => {
          socket.send(JSON.stringify({
            type: "authenticate",
            token,
            business_id: businessId,
            cursor,
            workspace: message.operator.workspace,
          }));
          armLiveness();
        });
        socket.addEventListener("message", (event) => {
          if (currentTenantId() !== businessId) {
            socket.close(1008, "business_changed");
            fail(new Error("operator_stream_business_changed"));
            return;
          }
          received = true;
          armLiveness();
          let payload;
          try { payload = JSON.parse(String(event.data || "")); } catch { return; }
          if (payload.type === "heartbeat") return;
          if (payload.type === "cursor_rejected") {
            cursor = 0;
            return;
          }
          if (payload.type === "error") {
            fail(new Error(cleanText(payload.error || "operator_stream_error", 180)));
            return;
          }
          if (payload.type !== "operator_update") return;
          cursor = Math.max(cursor, Number(payload.cursor) || 0);
          if (applyOperatorUpdate(task, message, payload, paint)) finish(payload);
        });
        socket.addEventListener("error", () => {
          lastError = new Error("operator_stream_socket_error");
        });
        socket.addEventListener("close", (event) => {
          if (settled) return;
          fail(new Error(`operator_stream_closed:${event.code}:${received ? "after_data" : "before_data"}`));
        });
      });
    } catch (error) {
      lastError = error;
      if (attempt < 2) {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 300 * (attempt + 1)));
      }
    }
  }
  throw lastError;
}

async function watchOperatorMessage(task, message, paint, stream = null) {
  try {
    return await streamOperatorMessage(task, message, paint, stream);
  } catch {
    message.operator = { ...(message.operator || {}), streamFallback: "polling" };
    return pollOperatorMessage(task, message, paint);
  }
}

function nextMovesHtml(message, messageIndex) {
  const task = activeTask();
  if (messageIndex !== task.messages.length - 1 || message.pending || message.error || !message.say) return "";
  const nextMoves = inferredNextMoves(task, message);
  return `<nav class="phantombot-next-moves" aria-label="Recommended next moves">
    <span>Keep moving</span>
    ${nextMoves.map(([label, prompt]) => `<button type="button" data-phantombot-next="${esc(prompt)}"><b>${esc(label)}</b><i>↗</i></button>`).join("")}
  </nav>`;
}

function exchangeHtml(message, messageIndex) {
  return `
    <section class="phantombot-exchange" data-message-id="${esc(message.id)}">
      <article class="phantombot-turn is-user">
        <div class="phantombot-turn-content">
          <header><b>You</b><span>${esc(relativeTaskTime(message.createdAt))}</span></header>
          <div class="phantomai-chat-user">${richTextHtml(message.q)}</div>
          ${(message.attachments || []).map(attachmentHtml).join("")}
          <footer class="phantombot-turn-actions is-user-actions">
            <button type="button" data-phantombot-restore="${messageIndex}" aria-label="Restore checkpoint" title="Restore checkpoint">↶</button>
            <button type="button" data-phantombot-branch="${messageIndex}" aria-label="Branch in new session" title="Branch in new session">⑂</button>
          </footer>
        </div>
      </article>
      ${assistantTurnHtml(message, messageIndex)}
      ${nextMovesHtml(message, messageIndex)}
    </section>`;
}

function setBusy(busy) {
  if (!rootEl) return;
  setCompanionState(busy ? "thinking" : "idle");
  rootEl.toggleAttribute("data-busy", busy);
  const send = rootEl.querySelector(".phantombot-send");
  if (send) {
    send.type = busy ? "button" : "submit";
    send.toggleAttribute("data-phantombot-stop", busy);
    send.setAttribute("aria-label", busy ? "Stop response" : "Send message");
    send.querySelector("span").textContent = busy ? "■" : "↑";
  }
  const runtime = rootEl.querySelector("[data-phantombot-runtime]");
  if (runtime) runtime.querySelector("span").textContent = busy ? "Working" : "Ready";
  const companion = rootEl.querySelector("[data-phantombot-companion] span");
  if (companion) {
    const brain = selectedBrainIdentity();
    companion.textContent = busy ? `${brain.provider} working` : brain.status.label;
  }
  const status = rootEl.querySelector("[data-phantombot-composer-status]");
  if (status) {
    status.hidden = !busy;
    status.textContent = busy ? "PhantomBot is working…" : "";
  }
  paintSessionHud();
}

function setComposerStatus(message, tone = "info", timeoutMs = 2400) {
  const status = rootEl?.querySelector("[data-phantombot-composer-status]");
  if (!status) return;
  status.hidden = !message;
  status.dataset.tone = tone;
  status.textContent = cleanText(message, 180);
  clearTimeout(Number(status.dataset.timer || 0));
  if (message && timeoutMs > 0) {
    status.dataset.timer = String(setTimeout(() => {
      if (!runningRequest && status.isConnected) {
        status.hidden = true;
        status.textContent = "";
      }
    }, timeoutMs));
  }
}

function speakText(value) {
  const text = cleanText(value, 6000).replace(/[`*_#]/g, "").trim();
  if (!text || !("speechSynthesis" in window)) return false;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = 1;
  utterance.pitch = 1;
  window.speechSynthesis.speak(utterance);
  return true;
}

function toggleReadReplies(button) {
  readRepliesAloud = !readRepliesAloud;
  button?.setAttribute("aria-pressed", readRepliesAloud ? "true" : "false");
  button?.classList.toggle("is-active", readRepliesAloud);
  if (!readRepliesAloud && "speechSynthesis" in window) window.speechSynthesis.cancel();
  setComposerStatus(readRepliesAloud ? "Reply audio is on" : "Reply audio is off");
}

function startDictation(button) {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    setComposerStatus("Voice dictation is unavailable in this browser", "error", 3200);
    return;
  }
  if (dictationRecognition) {
    dictationRecognition.stop();
    return;
  }
  const recognition = new Recognition();
  dictationRecognition = recognition;
  recognition.continuous = false;
  recognition.interimResults = true;
  recognition.lang = navigator.language || "en-US";
  const original = chatBindings?.input?.value || "";
  button?.setAttribute("aria-pressed", "true");
  button?.classList.add("is-active");
  setComposerStatus("Listening…", "live", 0);
  recognition.addEventListener("result", (event) => {
    const transcript = Array.from(event.results).map((result) => result[0]?.transcript || "").join(" ").trim();
    if (!chatBindings?.input) return;
    chatBindings.input.value = `${original}${original && transcript ? " " : ""}${transcript}`;
    chatBindings.resize();
  });
  recognition.addEventListener("error", () => {
    setComposerStatus("Dictation stopped", "error");
  });
  recognition.addEventListener("end", () => {
    dictationRecognition = null;
    button?.setAttribute("aria-pressed", "false");
    button?.classList.remove("is-active");
    if (!runningRequest) setComposerStatus("", "info", 0);
    chatBindings?.input?.focus();
  });
  recognition.start();
}

function updateSessionClock() {
  const target = rootEl?.querySelector("[data-phantombot-session-clock]");
  if (!target) return;
  const elapsed = Math.max(0, Math.floor((Date.now() - sessionStartedAt) / 1000));
  const minutes = Math.floor(elapsed / 60);
  const seconds = String(elapsed % 60).padStart(2, "0");
  target.textContent = `Session ${minutes}:${seconds}`;
}

function stopRunningRequest() {
  if (!runningRequest) return;
  const request = runningRequest;
  request.controller?.abort();
  runningRequest = null;
  const task = taskState.tasks.find((item) => item.id === request.taskId);
  const message = task?.messages.find((item) => item.id === request.messageId);
  if (message?.pending) {
    if (message.operator?.id) {
      void operatorApi(`/phantom-ai/hermes-acp/sessions/${encodeURIComponent(message.operator.id)}/cancel`, {
        method: "POST",
      }).catch(() => {});
    }
    message.pending = false;
    message.error = false;
    message.say = message.say || "Stopped before the response finished.";
    if (message.aiRuntime?.source === "hermes_backend") {
      message.aiRuntime.state = "stopped";
      message.aiRuntime.stage = "Stopped by you";
      message.aiRuntime.elapsedMs = Math.max(0, Date.now() - Number(message.aiRuntime.startedAt || Date.now()));
      (message.aiRuntime.activity || []).forEach((item) => { if (item.state === "running") item.state = "stopped"; });
    }
    task.updatedAt = new Date().toISOString();
  }
  setBusy(false);
  persistTaskState();
  if (taskState.activeId === request.taskId) chatBindings?.paint(true);
}

function mountChatTab() {
  const mount = pane("chat")?.querySelector("[data-phantomai-chat-mount]");
  if (!mount || mount.dataset.mounted) {
    chatBindings?.paint();
    return;
  }
  mount.dataset.mounted = "1";
  const log = mount.querySelector("[data-phantomai-chat-log]");
  const form = mount.querySelector("[data-phantomai-chat-form]");
  const input = mount.querySelector("[data-phantomai-chat-input]");
  const jump = mount.querySelector("[data-phantombot-jump]");
  if (!log || !form || !input || !jump) return;

  let stickToBottom = true;
  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 92;
  const resize = () => {
    input.style.height = "auto";
    input.style.height = `${Math.min(Math.max(input.scrollHeight, 28), 168)}px`;
  };

  const paint = (forceBottom = false) => {
    const task = activeTask();
    const shouldScroll = forceBottom || stickToBottom || nearBottom();
    log.innerHTML = task.messages.length
      ? task.messages.map(exchangeHtml).join("")
      : emptyStateHtml();
    mountPhantomPresence(log.querySelector("[data-phantombot-presence-canvas]"), {
      small: false,
      state: runningRequest ? "thinking" : "idle",
    });
    paintTaskRail();
    if (shouldScroll) {
      requestAnimationFrame(() => {
        log.scrollTop = log.scrollHeight;
        stickToBottom = true;
        jump.hidden = true;
      });
    } else {
      jump.hidden = false;
    }
  };

  const submitPrompt = async (rawPrompt, attachments = []) => {
    const prompt = String(rawPrompt || "").replace(/\u0000/g, "").trim();
    if ((!prompt && !attachments.length) || runningRequest) return;
    const requestIsCurrent = capturePhantomRequestScope(), onOpenTask = phantomMountOptions.onOpenTask;
    const chicagoShots = currentTenantId() === CHICAGOSHOTS_TENANT;
    const engineeringPrompt = isEngineeringPrompt(prompt);
    const financialAttachmentReview = chicagoShots && attachments.length > 0 &&
      (isInvoiceRequest(prompt) || attachments.some(hasExplicitBillingAttachment));
    let taskHandoff = null;
    const sizeError = promptSizeError(prompt);
    if (sizeError) {
      setComposerStatus(sizeError, "error", 6000);
      return;
    }
    const displayQ = prompt || `Analyze ${attachments.length} file${attachments.length === 1 ? "" : "s"}`;
    const task = activeTask();
    const message = normalizedMessage({
      id: uid("pbmsg"),
      q: displayQ,
      say: "",
      attachments,
      pending: true,
      createdAt: new Date().toISOString(),
    });
    message.pending = true;
    message.say = "";
    task.messages.push(message);
    task.messages = task.messages.slice(-MAX_MESSAGES);
    if (task.title === NEW_TASK_TITLE) task.title = titleFromPrompt(displayQ);
    task.updatedAt = new Date().toISOString();
    taskState.tasks = [task, ...taskState.tasks.filter((item) => item.id !== task.id)].slice(0, MAX_TASKS);
    persistTaskState();
    input.value = "";
    resize();
    stickToBottom = true;
    paint(true);

    const requestId = uid("pbrequest");
    runningRequest = { id: requestId, taskId: task.id, messageId: message.id, controller: null };
    setBusy(true);
    try {
      const outbound = composeMessage(prompt, attachments);
      const promptIntegrity = financialAttachmentReview ? null : await buildPromptIntegrityEnvelope(outbound, {
        messageId: message.id,
        conversationId: task.id,
      });
      if (!requestIsCurrent() || runningRequest?.id !== requestId) return;
      if (!financialAttachmentReview && engineeringPrompt && session.token()) {
        const started = await operatorApi("/phantom-ai/hermes-acp/sessions", {
          method: "POST",
          body: JSON.stringify({
            prompt: outbound,
            workspace: currentTenantId() || currentWs(),
            prompt_integrity: promptIntegrity,
          }),
        });
        if (!requestIsCurrent() || runningRequest?.id !== requestId) return;
        message.operator = { ...started.session, run: null };
        message.say = operatorStatusText(message.operator);
        persistTaskState();
        paint(true);
        await watchOperatorMessage(task, message, paint, started.streaming);
        if (!requestIsCurrent() || runningRequest?.id !== requestId) return;
        rememberConversation({
          prompt: displayQ,
          reply: message.say,
          mode: "phantombot-hermes-acp",
          route: `/phantom-ai/hermes-acp/sessions/${message.operator.id}`,
        });
        if (readRepliesAloud && !message.error) speakText(message.say);
        return;
      }
      let result = financialAttachmentReview ? {
        say: !canManageActiveOrg() ? "Owner or admin access is required to review an invoice draft in this workspace."
          : attachments.some(attachment => attachment.documentInvoiceReview && attachmentAnalysisScopes.get(attachment)?.())
            ? "I found invoice details. Review the draft before deciding whether to save it."
            : "I didn’t find enough clear invoice details to prepare a review draft.",
      } : null;
      if (!result && session.token()) {
        const hermesSelection = getOperatorHermesRuntimeSelection();
        const hermesBody = {
          task_id: task.id,
          prompt: outbound,
          effort: task.effort === "thinking" ? "reasoning" : (task.effort || "instant"),
          prompt_integrity: promptIntegrity,
          ...(hermesSelection.providerId && hermesSelection.modelId ? {
            provider_id: hermesSelection.providerId,
            model_id: hermesSelection.modelId,
          } : {}),
        };
        const streamController = new AbortController();
        if (runningRequest?.id === requestId) runningRequest.controller = streamController;
        message.aiRuntime = {
          source: "hermes_backend",
          state: "streaming",
          provider: hermesSelection.providerId || "Hermes",
          model: hermesSelection.modelId || "Hermes automatic",
          sessionId: "",
          tools: true,
          stage: "Connecting to Hermes",
          activity: [],
          startedAt: Date.now(),
        };
        let receivedLiveOutput = false;
        let lastStreamPaint = 0;
        try {
          await streamHermesChat(hermesBody, {
            signal: streamController.signal,
            onEvent: async (event, payload) => {
              if (!requestIsCurrent() || runningRequest?.id !== requestId) return;
              receivedLiveOutput = true;
              updateHermesActivity(message, event, payload);
              if (payload.session_id) message.aiRuntime.sessionId = cleanText(payload.session_id, 180);
              if (event === "assistant.delta") message.say += cleanText(payload.delta, 64_000);
              if (event === "assistant.completed" && payload.content) message.say = cleanText(payload.content, 128_000);
              if (payload.runtime?.provider) message.aiRuntime.provider = cleanText(payload.runtime.provider, 80);
              if (payload.runtime?.model) message.aiRuntime.model = cleanText(payload.runtime.model, 160);
              if (event === "run.completed") {
                message.aiRuntime.state = "complete";
                message.aiRuntime.usage = payload.usage || {};
                message.aiRuntime.elapsedMs = Math.max(0, Date.now() - message.aiRuntime.startedAt);
              }
              const now = Date.now();
              if (event !== "assistant.delta" || now - lastStreamPaint >= 70) {
                lastStreamPaint = now;
                paint(true);
              }
            },
          });
          if (!requestIsCurrent() || runningRequest?.id !== requestId) return;
          if (!message.say) throw new Error("Hermes completed without a usable response.");
          result = {
            say: message.say,
            aiRuntime: message.aiRuntime,
          };
        } catch (error) {
          if (!requestIsCurrent() || error?.name === "AbortError" || runningRequest?.id !== requestId) return;
          if (receivedLiveOutput && message.say) {
            message.aiRuntime.state = "interrupted";
            message.aiRuntime.stage = "Interrupted after partial response";
            message.aiRuntime.elapsedMs = Math.max(0, Date.now() - message.aiRuntime.startedAt);
            result = { say: message.say, aiRuntime: message.aiRuntime, partial: true };
          } else {
            setComposerStatus(`Hermes live stream unavailable; retrying through its standard route. ${cleanText(error?.message || "", 140)}`, "error", 6000);
            try {
              const hermes = await operatorApi("/phantom-ai/hermes/chat", {
                method: "POST",
                body: JSON.stringify(hermesBody),
              });
              if (!requestIsCurrent() || runningRequest?.id !== requestId) return;
              result = {
                say: hermes?.result?.say || "",
                aiRuntime: {
                  source: "hermes_backend",
                  state: "complete",
                  provider: hermes?.result?.provider_id || "Hermes",
                  model: hermes?.result?.model_id || "Hermes automatic",
                  sessionId: hermes?.result?.session_id || "",
                  tools: true,
                  stage: "Complete through standard route",
                  activity: [],
                  startedAt: message.aiRuntime.startedAt,
                  elapsedMs: Math.max(0, Date.now() - message.aiRuntime.startedAt),
                },
              };
            } catch (fallbackError) {
              if (!requestIsCurrent() || runningRequest?.id !== requestId) return;
              setComposerStatus(`Hermes unavailable; using the Phantom fallback. ${cleanText(fallbackError?.message || "", 140)}`, "error", 6000);
            }
          }
        }
      }
      if (!result?.say) {
        const command = chicagoShots && attachments.length && isInvoiceRequest(outbound)
          ? (prompt && !isInvoiceRequest(prompt) ? prompt : "Review the attached files.") : outbound;
        result = await handleSmartCommand(command, { effort: task.effort || "instant" })
          .catch(failure => !requestIsCurrent() ? null : failure?.noLocalFallback ? { say: 'The saved result could not be confirmed. Check current work before trying again.', noLocalFallback: true } : handleCommand(command));
      }
      const targetTask = taskState.tasks.find((item) => item.id === task.id);
      const targetMessage = targetTask?.messages.find((item) => item.id === message.id);
      if (!requestIsCurrent() || !targetMessage || runningRequest?.id !== requestId) return;
      if (typeof result?.isTaskFocusCurrent === 'function' && !result.isTaskFocusCurrent()) {
        targetMessage.say = 'The saved result could not be confirmed for this request. Check current work before trying again.';
        targetMessage.pending = false; targetMessage.error = true; return;
      }
      targetMessage.say = cleanText(result?.say || "I could not return a usable answer. Try that again.", 128000);
      targetMessage.cards = Array.isArray(result?.cards) ? [...result.cards] : [];
      targetMessage.media = (Array.isArray(result?.media) ? result.media : []).map((item) => {
        const registered = registerContentAsset({ ...item, source: item.source || "PhantomBot" });
        return { ...item, assetId: registered?.asset?.id || item.assetId || item.id || "" };
      });
      for (const a of attachments) {
        if (chicagoShots) {
          addDocumentInvoiceReviewCard(targetTask, targetMessage, a, requestIsCurrent);
          continue;
        }
        if (a.invoiceDraft && (a.invoiceDraft.lineItems || []).length) {
          const draftId = `draft-${++attachSeq}`;
          draftStore.set(draftId, a.invoiceDraft);
          targetMessage.cards.push({
            kicker: "Ready to bill",
            title: `Turn “${a.name}” into an invoice`,
            body: `${a.invoiceDraft.lineItems.length} line item${a.invoiceDraft.lineItems.length === 1 ? "" : "s"}${a.invoiceDraft.clientName ? ` · ${a.invoiceDraft.clientName}` : ""}`,
            meta: "I'll create a draft invoice you can review, print, or send.",
            actions: [{ label: "Create invoice from this", invoiceDraftId: draftId }],
          });
        }
      }
      targetMessage.background = backgroundNoteFor(result);
      targetMessage.aiRuntime = result?.aiRuntime || null;
      targetMessage.pending = false;
      targetMessage.error = !result?.say || result?.partial === true;
      targetTask.updatedAt = new Date().toISOString();
      rememberConversation({ prompt: displayQ, reply: targetMessage.say, mode: "phantombot-task", route: result?.open || "" });
      if (readRepliesAloud && !targetMessage.error) speakText(targetMessage.say);
      if (result?.nextTask) taskHandoff = result;
    } catch (error) {
      if (!requestIsCurrent() || error?.name === "AbortError" || runningRequest?.id !== requestId) return;
      const targetTask = taskState.tasks.find((item) => item.id === task.id);
      const targetMessage = targetTask?.messages.find((item) => item.id === message.id);
      if (targetMessage) {
        targetMessage.say = "PhantomBot could not confirm the result. Check saved work before trying an action again.";
        targetMessage.pending = false;
        targetMessage.error = true;
      }
    } finally {
      const ownsRequest = runningRequest?.id === requestId;
      if (ownsRequest) runningRequest = null;
      if (!requestIsCurrent() || !ownsRequest) return;
      setBusy(false);
      const finished = taskState.tasks
        .find((item) => item.id === task.id)?.messages
        .find((item) => item.id === message.id);
      setCompanionState(finished?.error ? "error" : "success");
      persistTaskState();
      if (taskState.activeId === task.id) paint(true);
      if (taskHandoff) openPhantomSavedTask(taskHandoff, requestIsCurrent, onOpenTask);
    }
  };

  log.addEventListener("scroll", () => {
    stickToBottom = nearBottom();
    jump.hidden = stickToBottom;
  }, { passive: true });

  jump.addEventListener("click", () => {
    log.scrollTop = log.scrollHeight;
    stickToBottom = true;
    jump.hidden = true;
  });

  input.addEventListener("input", resize);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  /* ---- attachments: drop zone + attach button + pending previews ---- */
  const pendingRow = document.createElement("div");
  pendingRow.className = "phantomai-pending";
  pendingRow.hidden = true;
  pendingRow.setAttribute("aria-live", "polite");
  pendingRow.setAttribute("aria-label", "Files attached to the next message");
  form.parentNode.insertBefore(pendingRow, form);

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.multiple = true;
  fileInput.accept = "image/*,application/pdf,text/*,.csv,.txt,.md,.json,.log";
  fileInput.hidden = true;
  form.appendChild(fileInput);
  const attachBtn = document.createElement("button");
  attachBtn.type = "button";
  attachBtn.className = "phantomai-attach";
  attachBtn.title = "Attach photos or documents";
  attachBtn.setAttribute("aria-label", "Attach photos or documents");
  attachBtn.textContent = "📎";
  form.insertBefore(attachBtn, form.firstChild);

  const overlay = document.createElement("div");
  overlay.className = "phantomai-drop-overlay";
  overlay.hidden = true;
  overlay.innerHTML = `<div><b>Drop photos or documents</b><span>PhantomBot will read and analyze them</span></div>`;
  mount.appendChild(overlay);

  const paintPending = () => {
    pendingRow.hidden = pendingAttachments.length === 0;
    pendingRow.innerHTML = pendingAttachments.map(pendingChipHtml).join("");
    attachBtn.disabled = pendingAttachments.length >= 8;
    pendingRow.querySelectorAll("[data-att-remove]").forEach((b) => b.onclick = () => {
      pendingAttachments = pendingAttachments.filter((a) => a.id !== b.dataset.attRemove);
      paintPending();
    });
  };
  async function addFiles(fileList) {
    const analysisIsCurrent = capturePhantomRequestScope();
    const incoming = Array.from(fileList || []);
    const available = Math.max(0, 8 - pendingAttachments.length);
    const files = incoming.slice(0, available);
    if (incoming.length > available) {
      setComposerStatus(`PhantomBot accepts up to 8 files per message. ${incoming.length - available} file${incoming.length - available === 1 ? " was" : "s were"} not added.`, "error", 5200);
    }
    for (const file of files) {
      if (!analysisIsCurrent()) return;
      if (file.size > 25 * 1024 * 1024) {
        setComposerStatus(`${file.name} is larger than the 25 MB file limit and was not added.`, "error", 5200);
        continue;
      }
      const id = `att-${++attachSeq}`;
      const placeholder = { id, name: file.name, kind: "other", size: file.size, status: "reading" };
      pendingAttachments.push(placeholder);
      paintPending();
      try {
        const analyzed = await analyzeFile(file);
        if (!analysisIsCurrent()) return;
        Object.assign(placeholder, analyzed, { id, status: "ready" });
        attachmentAnalysisScopes.set(placeholder, analysisIsCurrent);
      } catch {
        if (!analysisIsCurrent()) return;
        Object.assign(placeholder, { status: "ready", summary: "Could not read this file.", findings: [] });
      }
      paintPending();
    }
  }
  attachBtn.onclick = () => fileInput.click();
  fileInput.onchange = () => { addFiles(fileInput.files); fileInput.value = ""; };

  let dragDepth = 0;
  mount.addEventListener("dragenter", (e) => { if (![...(e.dataTransfer?.types || [])].includes("Files")) return; e.preventDefault(); dragDepth++; overlay.hidden = false; });
  mount.addEventListener("dragover", (e) => { if ([...(e.dataTransfer?.types || [])].includes("Files")) e.preventDefault(); });
  mount.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) overlay.hidden = true; });
  mount.addEventListener("drop", (e) => {
    if (![...(e.dataTransfer?.types || [])].includes("Files")) return;
    e.preventDefault(); dragDepth = 0; overlay.hidden = true;
    addFiles(e.dataTransfer.files);
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (pendingAttachments.some((attachment) => attachment.status === "reading")) {
      setComposerStatus("PhantomBot is still reading the attached files. They will stay here until they are ready.", "live", 0);
      return;
    }
    const atts = [...pendingAttachments];
    pendingAttachments = [];
    paintPending();
    void submitPrompt(input.value, atts);
  });

  chatBindings = {
    input,
    paint,
    resize,
    submitPrompt,
    clearAttachments: () => {
      pendingAttachments = [];
      paintPending();
    },
  };
  resize();
  paint(true);
  const bridgePrompt = String(workspaceStorageGetItem(BRIDGE_PROMPT_KEY) || "").trim();
  if (bridgePrompt) {
    workspaceStorageSetItem(BRIDGE_PROMPT_KEY, "");
    input.value = bridgePrompt;
    resize();
    setComposerStatus("Bridge setup brief is ready. Review it, then send when you are ready.", "live", 5200);
  }
  applyQueuedOperatorPrompt();
  setTimeout(() => {
    try { input.focus({ preventScroll: true }); } catch { input.focus(); }
  }, 60);
}

function mountMemoryTab() {
  const mount = pane("memory")?.querySelector("[data-phantomai-memory-mount]");
  if (!mount || mount.dataset.mounted) return;
  mount.dataset.mounted = "1";
  import("./brain.js?v=phantom-live-20261219-415")
    .then((module) => { if (mount.isConnected) module.renderPhantomBrain(mount); })
    .catch(() => { mount.innerHTML = `<p class="ws-note">Memory could not load. Try again in a moment.</p>`; });
}

function mountActivityTab() {
  const mount = pane("activity")?.querySelector("[data-phantomai-activity-mount]");
  if (mount && !mount.dataset.mounted) {
    mount.dataset.mounted = "1";
    mountAgentConsole(mount);
  }
}

function mountAutomationsTab() {
  const mount = pane("automations")?.querySelector("[data-phantombot-automations-mount]");
  if (!mount) return;
  renderAutomation(mount);
}

function mountMediaTab() {
  const mount = pane("media")?.querySelector("[data-phantombot-media-mount]");
  if (!mount) return;
  const assets = loadContentAssets();
  mount.innerHTML = `<header class="phantombot-panel-head"><div><span>Library</span><h2>Media</h2></div><button type="button" data-phantombot-open-media>Open Media Lab</button></header><p class="ws-note">Generated images and videos stay on this PC and expire according to your retention setting.</p><label class="settings-field"><span>Keep generated media</span><select data-phantombot-retention>${MEDIA_RETENTION_OPTIONS.map((option) => `<option value="${option.days}" ${option.days === getMediaRetentionDays() ? "selected" : ""}>${option.label}</option>`).join("")}</select></label><div class="ml-pool-grid">${assets.map((asset) => { const url = contentAssetDisplayUrl(asset); const preview = asset.type === "video" ? `<video src="${esc(url)}" muted playsinline preload="metadata"></video>` : (url ? `<img src="${esc(url)}" alt="${esc(asset.title)}" loading="lazy">` : `<span>${esc(asset.type.toUpperCase())}</span>`); return `<article class="ml-pool-thumb">${preview}<b>${esc(asset.title)}</b><i>${esc(asset.provider || asset.source || "Media")}</i><div class="phantombot-media-actions"><button type="button" data-phantombot-edit-media="${esc(asset.id)}">Edit in PhantomCut</button><button type="button" data-phantombot-publish-media="${esc(asset.id)}">Publish</button></div></article>`; }).join("") || `<div class="ml-idle"><h3>No generated media yet.</h3><p>Ask PhantomBot to create an image or video and it will appear here.</p></div>`}</div>`;
  mount.querySelector("[data-phantombot-retention]")?.addEventListener("change", (event) => { setMediaRetentionDays(event.target.value); mountMediaTab(); });
}

function openPhantomCutAsset(assetId, mediaElement = null) {
  const assets = loadContentAssets();
  let asset = assets.find((item) => item.id === assetId);
  if (!asset && mediaElement) {
    const preview = mediaElement.querySelector("img,video");
    const url = preview?.getAttribute("src") || "";
    if (url) {
      asset = registerContentAsset({
        type: preview.tagName === "VIDEO" ? "video" : "image",
        title: mediaElement.querySelector("figcaption > span")?.textContent || "PhantomBot media",
        url,
        source: "PhantomBot",
        saved: true,
      })?.asset;
    }
  }
  const url = asset && contentAssetDisplayUrl(asset);
  if (!asset || !url) return;
  workspaceStorageSetItem("pf.medialab.editIntent.v1", JSON.stringify({
    id: asset.id,
    type: asset.type === "video" ? "video" : "image",
    title: asset.title || "PhantomBot media",
    url,
    source: "PhantomBot",
  }));
  window.location.hash = "#page/media";
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

function openContentHubAsset(assetId) {
  if (!assetId) return;
  workspaceStorageSetItem("pf.contenthub.openTab.v1", "publish");
  workspaceStorageSetItem("pf.contenthub.openAsset.v1", assetId);
  window.location.hash = "#page/content";
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

export function activatePhantomAiTab(tab) {
  if (!rootEl || !TABS.includes(tab)) return;
  if (tab === "memory" && !isOwnerOperator()) tab = "chat";
  activePhantomAiTab = tab;
  rootEl.dataset.phantombotView = tab;
  TABS.forEach((name) => {
    const target = pane(name);
    if (target) target.hidden = name !== tab;
  });
  rootEl.querySelectorAll("[data-phantomai-tab]").forEach((button) => {
    const active = button.dataset.phantomaiTab === tab;
    button.classList.toggle("is-active", active);
    if (button.getAttribute("role") === "tab") button.setAttribute("aria-selected", active ? "true" : "false");
  });
  if (tab === "chat") mountChatTab();
  if (tab === "automations") mountAutomationsTab();
  if (tab === "media") mountMediaTab();
  if (tab === "memory") mountMemoryTab();
  if (tab === "activity") mountActivityTab();
}

function bindRootActions(root) {
  root.addEventListener("click", async (event) => {
    const modelMenu = root.querySelector("[data-phantombot-model-menu]");
    if (modelMenu && !modelMenu.hidden && !event.target.closest("[data-phantombot-model-menu], [data-phantombot-model]")) {
      closeModelMenu({ restoreFocus: false });
    }
    const button = event.target.closest("button");
    if (!button || !root.contains(button)) return;

    if (button.matches("[data-phantombot-new-task]")) {
      startNewTask();
      return;
    }
    if (button.matches("[data-phantombot-toggle-archives]")) {
      archivedExpanded = !archivedExpanded;
      paintTaskRail();
      return;
    }
    if (button.dataset.phantombotUnarchive) {
      unarchiveTask(button.dataset.phantombotUnarchive);
      return;
    }
    if (button.dataset.phantombotNext) {
      activatePhantomAiTab("chat");
      if (chatBindings?.input) {
        chatBindings.input.value = button.dataset.phantombotNext;
        chatBindings.resize();
        chatBindings.input.focus();
      }
      return;
    }
    if (button.dataset.phantombotMissionNext) {
      activatePhantomAiTab("chat");
      if (chatBindings?.input) {
        chatBindings.input.value = button.dataset.phantombotMissionNext;
        chatBindings.resize();
        chatBindings.input.focus();
      }
      return;
    }
    if (button.matches("[data-phantombot-pin-active]")) {
      toggleTaskPin(activeTask().id);
      return;
    }
    if (button.matches("[data-phantombot-manage-session]")) {
      openSessionMenu();
      return;
    }
    if (button.matches("[data-phantombot-close-session-menu]")) {
      closeSessionMenu({ restoreFocus: true });
      return;
    }
    if (button.matches("[data-phantombot-save-session-name]")) {
      saveSessionName();
      return;
    }
    if (button.matches("[data-phantombot-export-session]")) {
      exportActiveTask();
      return;
    }
    if (button.matches("[data-phantombot-copy-continuity]")) {
      await copyContinuityPacket();
      return;
    }
    if (button.matches("[data-phantombot-branch-active]")) {
      branchActiveTask();
      return;
    }
    if (button.matches("[data-phantombot-archive-session]")) {
      archiveActiveTask();
      return;
    }
    if (button.dataset.phantombotPin) {
      toggleTaskPin(button.dataset.phantombotPin);
      return;
    }
    if (button.matches("[data-phantombot-stop]")) {
      stopRunningRequest();
      return;
    }
    if (button.matches("[data-phantombot-chatgpt-account]")) {
      try { localStorage.setItem("pf.settings.tab.v1", "bridge"); } catch {}
      window.location.hash = "#page/settings";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
      return;
    }
    if (button.matches("[data-phantombot-open-media]")) {
      window.location.hash = "#page/media";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
      return;
    }
    if (button.matches("[data-phantombot-edit-media]")) {
      openPhantomCutAsset(button.dataset.phantombotEditMedia, button.closest(".chat-media"));
      return;
    }
    if (button.matches("[data-phantombot-publish-media]")) {
      openContentHubAsset(button.dataset.phantombotPublishMedia);
      return;
    }
    if (button.dataset.phantombotTask) {
      activateTask(button.dataset.phantombotTask);
      return;
    }
    if (button.dataset.phantombotPrompt) {
      activatePhantomAiTab("chat");
      if (chatBindings?.input) {
        chatBindings.input.value = button.dataset.phantombotPrompt;
        chatBindings.resize();
        chatBindings.input.focus();
      }
      return;
    }
    if (button.dataset.phantombotCopy !== undefined) {
      const message = activeTask().messages[Number(button.dataset.phantombotCopy)];
      if (!message?.say) return;
      try {
        await navigator.clipboard.writeText(message.say);
        button.textContent = "Copied";
        setTimeout(() => { if (button.isConnected) button.textContent = "Copy"; }, 1200);
      } catch {
        button.textContent = "Copy failed";
      }
      return;
    }
    if (button.dataset.copyCode !== undefined) {
      try {
        await navigator.clipboard.writeText(button.dataset.copyCode);
        button.textContent = "Copied";
        setTimeout(() => { if (button.isConnected) button.textContent = "Copy"; }, 1200);
      } catch {
        setComposerStatus("Code could not be copied", "error");
      }
      return;
    }
    if (button.dataset.phantombotRead !== undefined) {
      const message = activeTask().messages[Number(button.dataset.phantombotRead)];
      if (message?.say && !speakText(message.say)) setComposerStatus("Reply audio is unavailable", "error");
      return;
    }
    if (button.dataset.phantombotBranch !== undefined) {
      branchTaskAt(button.dataset.phantombotBranch);
      return;
    }
    if (button.dataset.phantombotRestore !== undefined) {
      restoreTaskAt(button.dataset.phantombotRestore);
      return;
    }
    if (button.dataset.phantombotRetry !== undefined) {
      const message = activeTask().messages[Number(button.dataset.phantombotRetry)];
      if (message?.q) void chatBindings?.submitPrompt(message.q, message.attachments || []);
      return;
    }
    if (button.dataset.operatorApprove || button.dataset.operatorReject) {
      const runId = button.dataset.operatorApprove || button.dataset.operatorReject;
      const task = activeTask();
      const message = task.messages.find((item) => item.operator?.run?.id === runId);
      if (!message || runningRequest) return;
      const action = button.dataset.operatorApprove ? "approve" : "reject";
      button.disabled = true;
      setBusy(true);
      try {
        await operatorApi(`/phantom-ai/runs/${encodeURIComponent(runId)}/${action}`, {
          method: "POST",
          ...(action === "reject" ? { body: JSON.stringify({ reason: "Denied from PhantomBot task timeline." }) } : {}),
        });
        message.pending = action === "approve";
        message.say = action === "approve"
          ? "Approval recorded. Executing only the exact reviewed operation…"
          : "The operation was denied. No approved change was executed.";
        persistTaskState();
        chatBindings?.paint(true);
        await watchOperatorMessage(task, message, chatBindings.paint);
      } catch (error) {
        message.pending = false;
        message.error = true;
        message.say = "The approval decision could not be recorded. No operation was executed.";
      } finally {
        setBusy(false);
        persistTaskState();
        chatBindings?.paint(true);
      }
      return;
    }
    if (button.matches("[data-card-remove]")) {
      const message = activeTask().messages[Number(button.dataset.messageIndex)];
      const cardIndex = Number(button.dataset.cardIndex);
      if (message?.cards && Number.isInteger(cardIndex)) {
        message.cards.splice(cardIndex, 1);
        persistTaskState();
        chatBindings?.paint();
      }
      return;
    }
    if (button.dataset.invoiceOpen) {
      const invoice = invoiceStore.get(button.dataset.invoiceOpen);
      if (invoice) openInvoicePrintable(invoice, businessName());
      return;
    }
    if (button.dataset.invoiceCreate) {
      const id = button.dataset.invoiceCreate;
      if (id.startsWith(INVOICE_REVIEW_PREFIX)) {
        const entry = documentInvoiceReviews.get(id);
        const isCurrent = () => documentInvoiceReviewCurrent(id, entry);
        const callback = phantomMountOptions.onReviewDocumentInvoice;
        const context = button.closest("article[data-message-index]");
        const message = activeTask().messages[Number(context?.dataset.messageIndex)];
        if (!isCurrent() || message?.id !== entry?.messageId || typeof callback !== "function") {
          setComposerStatus("Attach the invoice again in this workspace to review its details.", "error", 6000);
          return;
        }
        button.disabled = true;
        try {
          if (await callback(entry.review, isCurrent) === false && isCurrent()) {
            setComposerStatus("Accounting could not open the review draft. Try again.", "error", 6000);
          }
        } catch {
          if (isCurrent()) setComposerStatus("Accounting could not open the review draft. Try again.", "error", 6000);
        } finally {
          if (button.isConnected && isCurrent()) button.disabled = false;
        }
        return;
      }
      if (currentTenantId() === CHICAGOSHOTS_TENANT) {
        setComposerStatus("Attach the invoice again to open a review draft.", "error", 6000);
        return;
      }
      const draft = draftStore.get(id);
      if (!draft) return;
      button.disabled = true; button.textContent = "Creating…";
      const result = await handleInvoiceRequest(null, { ...draft, hasEnough: true });
      const task = activeTask();
      const message = normalizedMessage({
        id: uid("pbmsg"),
        q: "Create an invoice from the analyzed document",
        say: result?.say || "Invoice created.",
        cards: Array.isArray(result?.cards) ? result.cards : [],
        createdAt: new Date().toISOString(),
      });
      task.messages.push(message);
      task.messages = task.messages.slice(-MAX_MESSAGES);
      task.updatedAt = new Date().toISOString();
      persistTaskState();
      chatBindings?.paint(true);
      return;
    }
    if (button.matches("[data-phantombot-rail-toggle]")) {
      const compact = window.matchMedia("(max-width: 1100px)").matches;
      if (compact) {
        if (root.classList.contains("is-rail-open")) closeCompactRail({ restoreFocus: true });
        else openCompactRail(button);
      } else {
        closeCompactRail({ restoreFocus: false });
        root.classList.toggle("is-rail-collapsed");
      }
      return;
    }
    if (button.matches("[data-phantombot-swap-rail]")) {
      root.classList.toggle("is-rail-right");
      return;
    }
    if (button.matches("[data-phantombot-open-context], [data-phantombot-runtime], [data-phantombot-companion]")) {
      openDetailDrawer("context");
      return;
    }
    if (button.matches("[data-phantombot-open-mission]")) {
      openDetailDrawer("mission");
      return;
    }
    if (button.matches("[data-phantombot-brain-mesh]")) {
      openDetailDrawer("context");
      return;
    }
    if (button.matches("[data-phantombot-open-timeline]")) {
      openDetailDrawer("timeline");
      return;
    }
    if (button.matches("[data-phantombot-close-context]")) {
      closeDetailDrawer({ restoreFocus: true });
      return;
    }
    if (button.dataset.phantombotDetailTab) {
      detailTab = button.dataset.phantombotDetailTab;
      paintDetailDrawer();
      return;
    }
    if (button.dataset.phantombotTimelineIndex !== undefined) {
      const exchange = root.querySelectorAll(".phantombot-exchange")[Number(button.dataset.phantombotTimelineIndex)];
      closeDetailDrawer();
      exchange?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (button.matches("[data-phantombot-model]")) {
      const menu = root.querySelector("[data-phantombot-model-menu]");
      if (!menu) return;
      if (menu.hidden) openModelMenu(button);
      else closeModelMenu({ restoreFocus: true });
      return;
    }
    if (button.matches("[data-phantombot-brain-auto], [data-phantombot-brain-provider]")) {
      const menu = root.querySelector("[data-phantombot-model-menu]");
      menu?.setAttribute("aria-busy", "true");
      menu?.querySelectorAll("button").forEach((item) => { item.disabled = true; });
      setComposerStatus("Saving the organization brain…", "live", 0);
      try {
        await setOperatorBrainChoice(button.matches("[data-phantombot-brain-auto]")
          ? { automatic: true }
          : { provider: button.dataset.phantombotBrainProvider, model: button.dataset.phantombotBrainModel });
        paintModelMenu();
        closeModelMenu({ restoreFocus: true });
        paintSessionHud();
        const brain = selectedBrainIdentity();
        setComposerStatus(brain.status.configured
          ? `${brain.provider} · ${brain.model} now powers this organization`
          : `${brain.provider} · ${brain.model} selected · ${brain.status.detail}`,
        brain.status.configured ? "live" : "info", 5200);
      } catch (error) {
        paintModelMenu();
        setComposerStatus(cleanText(error?.message || "The organization model could not be changed.", 180), "error", 5200);
      } finally {
        menu?.removeAttribute("aria-busy");
      }
      return;
    }
    if (button.matches("[data-phantombot-manage-models]")) {
      closeModelMenu({ restoreFocus: false });
      try { localStorage.setItem("pf.settings.tab.v1", "model"); } catch {}
      window.location.hash = "#page/settings";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
      return;
    }
    if (button.matches("[data-phantombot-manage-mesh]")) {
      closeDetailDrawer({ restoreFocus: false });
      try { localStorage.setItem("pf.settings.tab.v1", "bridge"); } catch {}
      window.location.hash = "#page/settings";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
      return;
    }
    if (button.matches("[data-phantombot-dictation]")) {
      startDictation(button);
      return;
    }
    if (button.matches("[data-phantombot-read-aloud]")) {
      toggleReadReplies(button);
      return;
    }
    if (button.matches("[data-phantombot-section='messaging']")) {
      activatePhantomAiTab("chat");
      if (chatBindings?.input) {
        chatBindings.input.value = "Show my messaging connections and anything that needs attention";
        chatBindings.resize();
        chatBindings.input.focus();
      }
      return;
    }
    if (button.dataset.phantomaiTab) activatePhantomAiTab(button.dataset.phantomaiTab);
  });

  root.addEventListener("input", (event) => {
    if (event.target.matches("[data-phantombot-session-search]")) paintTaskRail();
  });
  root.addEventListener("change", (event) => {
    if (!event.target.matches("[data-phantombot-effort]")) return;
    const effort = ["instant", "thinking", "deep"].includes(event.target.value) ? event.target.value : "instant";
    const task = activeTask();
    task.effort = effort;
    task.updatedAt = new Date().toISOString();
    persistTaskState();
    paintDetailDrawer();
    setComposerStatus(`${effort.replace(/^./, (value) => value.toUpperCase())} effort selected`);
  });
  root.addEventListener("keydown", (event) => {
    if (event.target.matches("[data-phantombot-session-name]") && event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      saveSessionName();
    }
  });
}

function bindKeyboardShortcuts() {
  if (keyboardBound) return;
  keyboardBound = true;
  window.addEventListener("keydown", (event) => {
    if (!rootEl?.isConnected) return;
    const modal = activeModalPanel();
    if (trapModalFocus(event, modal)) return;
    const modelMenu = rootEl.querySelector("[data-phantombot-model-menu]:not([hidden])");
    if (modelMenu && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      const items = visibleFocusables(modelMenu);
      if (items.length) {
        event.preventDefault();
        const current = Math.max(0, items.indexOf(document.activeElement));
        const next = event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : event.key === "ArrowDown"
              ? (current + 1) % items.length
              : (current - 1 + items.length) % items.length;
        focusWithoutScroll(items[next]);
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "n") {
      event.preventDefault();
      startNewTask();
      return;
    }
    if (event.key === "Escape") {
      const sessionMenu = rootEl.querySelector("[data-phantombot-session-menu]:not([hidden])");
      const detailDrawer = rootEl.querySelector("[data-phantombot-context-drawer]:not([hidden])");
      const compactRail = rootEl.querySelector(".phantombot-taskrail[role='dialog']");
      if (sessionMenu || detailDrawer || compactRail || modelMenu) event.preventDefault();
      if (sessionMenu) closeSessionMenu({ restoreFocus: true });
      else if (detailDrawer) closeDetailDrawer({ restoreFocus: true });
      else if (compactRail) closeCompactRail({ restoreFocus: true });
      else if (modelMenu) closeModelMenu({ restoreFocus: true });
    }
  });
  window.addEventListener("resize", () => {
    if (rootEl?.isConnected && !window.matchMedia("(max-width: 1100px)").matches) {
      closeCompactRail({ restoreFocus: false });
    }
  }, { passive: true });
}

export function mountPhantomAI(root, options = {}) {
  if (root) phantomMountOptions = {
    onOpenTask: typeof options.onOpenTask === "function" ? options.onOpenTask : null,
    onReviewDocumentInvoice: typeof options.onReviewDocumentInvoice === "function" ? options.onReviewDocumentInvoice : null,
  };
  if (!root || root.dataset.phantomaiMounted) return;
  root.dataset.phantomaiMounted = "1";
  rootEl = root;
  // Main-shell refreshes can remount this page while a response is still in
  // flight. Keep the live in-memory request instead of re-reading its
  // crash-recovery snapshot and incorrectly marking it interrupted.
  loadTaskState(false);

  const memoryTab = root.querySelector('[data-phantomai-tab="memory"]');
  if (memoryTab && !isOwnerOperator()) memoryTab.hidden = true;

  bindRootActions(root);
  bindKeyboardShortcuts();
  paintTaskRail();
  paintBrainIdentity();
  void hydrateOperatorBrainMesh()
    .then(() => {
      if (!rootEl?.isConnected) return;
      paintSessionHud();
      paintDetailDrawer();
    })
    .catch(() => {
      if (!rootEl?.isConnected) return;
      paintSessionHud();
      paintDetailDrawer();
    });
  const requestedWorkspace = String(window.location.hash.match(/^#page\/([a-z-]+)/i)?.[1] || "").toLowerCase();
  const initialTab = ["automation", "approvals", "riskwatch", "protect"].includes(requestedWorkspace)
    ? "automations"
    : activePhantomAiTab;
  activatePhantomAiTab(initialTab);
  updateSessionClock();
  clearInterval(sessionClockTimer);
  sessionClockTimer = window.setInterval(updateSessionClock, 1000);

  const ticker = document.querySelector("[data-phantomwire]");
  if (ticker && !ticker.dataset.phantomaiWired) {
    ticker.dataset.phantomaiWired = "1";
    ticker.style.cursor = "pointer";
    ticker.title = "Open PhantomBot activity";
    ticker.addEventListener("click", () => {
      activatePhantomAiTab("activity");
      rootEl?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }
}
