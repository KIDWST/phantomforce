import { operationStatusMeta } from "./product-grammar.js?v=phantom-live-20261209-293";

/* PhantomForce Phantom — data core.
   Everything runs locally in the browser (localStorage). No sends, no posts,
   no payments, no provider calls happen from here — records move through
   draft → approval → *-ready states and stop there until a connector exists. */

const DB_KEY = "pf.phantom.v4";
const SESSION_KEY = "pf.session.v3";
const LIVE_TOKEN_KEY = "pf.live.sessionToken.v1";
const BUSINESS_ALIASES = Object.freeze({ chicagoshots: "client-chicagoshots", occasionallyodd: "occasionally-odd" });
export const canonicalBusinessId = (id) => BUSINESS_ALIASES[String(id || "")] || String(id || "");
const DAY = 86400000;

export const uid = (p = "id") => `${p}-${Math.random().toString(36).slice(2, 8)}${(Date.now() % 100000).toString(36)}`;
const days = (n) => new Date(Date.now() + n * DAY).toISOString();
export const fmtDate = (iso, opts = {}) =>
  new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", ...opts });
export const fmtDateTime = (iso) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
export const fmtMoney = (n) => "$" + Number(n || 0).toLocaleString();
export const ago = (iso) => {
  const m = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
};
export const daysUntil = (iso) => Math.ceil((new Date(iso).getTime() - Date.now()) / DAY);

/* ---------------- offer ladder ---------------- */
export const PACKAGES = [
  { id: "starter", name: "Starter", price: 750, blurb: "Landing page or content sprint. One clear outcome, fast." },
  { id: "core", name: "Core", price: 1500, blurb: "Site + lead capture + follow-up system. The working baseline." },
  { id: "pro", name: "Pro", price: 2500, blurb: "Full build: site, store, media plan, review engine, phantom setup." },
];
export const RETAINERS = [
  { id: "keeper", name: "Keeper", price: 150, blurb: "Monthly upkeep, security scan, review requests." },
  { id: "operator", name: "Operator", price: 300, blurb: "Upkeep + lead follow-up desk + monthly content drop." },
  { id: "partner", name: "Partner", price: 625, range: "$500–$750", blurb: "Full workforce running weekly: media, pipeline, protection." },
];
export const VACATION_POLICY = {
  allowDrafting: true,
  allowTaskCreation: true,
  allowMediaBriefs: true,
  allowRendering: false,
  allowPublishing: false,
  allowSending: false,
  allowDeploying: false,
  allowDeleting: false,
  requireApprovalForCredits: true,
  requireApprovalForExternalActions: true,
  maxRunMinutes: 480,
};
export const FINANCE_CATEGORIES = [
  "Sales income",
  "Service income",
  "Refund",
  "Software",
  "Advertising",
  "Contractors",
  "Payroll",
  "Equipment",
  "Travel",
  "Meals",
  "Fees",
  "Taxes",
  "Owner draw",
  "Transfer",
  "Uncategorized",
];
export const FINANCE_CONNECTORS = [
  { id: "bank", type: "bank", name: "Bank account", provider: "Secure bank connection", status: "disconnected" },
  { id: "card", type: "credit-card", name: "Credit card", provider: "Secure card connection", status: "disconnected" },
  { id: "manual", type: "manual", name: "Manual ledger", provider: "Local entry / CSV", status: "ready" },
];

/* ---------------- local memory ---------------- */
export const MEMORY_RETENTION_DAYS = 30;
export const CHAT_HISTORY_RETENTION_DAYS = 10;
export const MEMORY_CATEGORY_LABELS = {
  conversation: "Saved chats",
  preference: "Preferences",
  business: "Business",
  client: "Clients",
  proposal: "Quotes",
  media: "Media",
  website: "Websites",
  security: "Security",
  money: "Accounting",
  operations: "Operations",
};
const MEMORY_LIMIT = 300;
// Temporary history is context, not an archive. Ten days is the outer limit,
// while this cap keeps roughly the most recent 60 user/assistant turns.
const CHAT_HISTORY_LIMIT = 120;
const SECRET_REDACTIONS = [
  [/\b(sk-[a-z0-9_-]{12,}|hf_[a-z0-9]{12,}|ghp_[a-z0-9_]{20,})\b/gi, "[redacted-key]"],
  [/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, "[redacted-aws-key]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi, "Bearer [redacted]"],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/gi, "[redacted-slack-token]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[redacted-jwt]"],
  [/\b(?:\d[ -]?){13,19}\b/g, "[redacted-card]"],
  [/\b(api[_ -]?key|token|secret|password|passcode|owner key|cookie|session)\s*[:=]\s*[^\s,;]+/gi, "$1: [redacted]"],
  [/\b(password|passcode|token|secret|api[_ -]?key|owner key)\s+(is|was|are)\s+[^\s,;]+/gi, "$1 $2 [redacted]"],
  [/[A-Za-z]:\\Users\\[^\\\s]+\\AppData\\Local\\Temp\\[^\s,;]+/gi, "[redacted-temp-path]"],
];

const EXPLICIT_MEMORY_SAVE_PATTERN = /^(?:please\s+)?(?:remember for later(?:\s+that)?|remember(?: this| that)?(?:\s*:|\s+that\b)|remember\s+(?:my|our)\b|save (?:this|that)(?: as (?:a )?memory)?\b|keep (?:this|that) in memory\b|add (?:this|that) to (?:your )?memory\b)|^(?:can|could|would)\s+you\s+remember\b|^i want you to remember\b|^make sure you remember\b/i;
const TEMPORARY_MEMORY_PATTERN = /\b(?:for|just for)\s+(?:this|the)\s+(?:chat|conversation|session)\s+only\b|\b(?:do not|don'?t)\s+(?:save|remember|store)\s+(?:this|that|it)\b|\btemporary(?:ly)?\s+(?:only|context)\b/i;
const FUTURE_RULE_PATTERN = /\b(?:from now on|going forward|in the future|every time|next time|do it this way next time|never do this again|always (?:use|do|keep|show|write|respond|route|ask|make)|never (?:use|do|show|write|respond|route|ask|make))\b/i;
const STABLE_PREFERENCE_PATTERN = /\b(?:(?:my|our) (?:default|preference|preferred (?:style|format|workflow|model|tool|tone)) (?:is|should be)|(?:i|we) prefer\b|(?:my|our) (?:business|company|brand|workflow|process) (?:is|uses?|requires?)\b|we use\b)/i;
const ONE_OFF_REQUEST_PATTERN = /\b(?:fix|change|update|remove|add|build|create|generate|move|open|close|check|look at|why (?:is|does|did|was)|what happened|isn't working|not working|still broken|still offline)\b/i;
const FAILED_INTERACTION_PATTERN = new RegExp("(?:did not complete (?:this )?(?:phantom )?chat request|private brain error|command failed|run-" + "co" + "dex\\.ps1|powershell\\.exe|appdata\\\\local\\\\temp|request failed before a usable answer|provider (?:is )?(?:unavailable|offline)|transport error|timed? out|stack trace|exit code\\s*\\d+)", "i");
const FAILED_HISTORY_REPLY = "Request failed before a usable answer was produced.";

export function sanitizeMemoryText(value = "") {
  let text = String(value || "").replace(/\s+/g, " ").trim();
  for (const [pattern, replacement] of SECRET_REDACTIONS) text = text.replace(pattern, replacement);
  return text.slice(0, 1400);
}

export function classifyMemory(value = "") {
  const text = String(value || "").toLowerCase();
  if (/\b(remember|make sure|from now on|always|never|prefer|preference|i like|i don't like|i hate|don't use|use this)\b/.test(text)) return "preference";
  if (/(breach|leak|malware|phish|password|security|protect|scan|risk|vulnerability|tracker|spybot|scam)/.test(text)) return "security";
  if (/(video|reel|photo|image|media|content|caption|ad|creative|social|tiktok|instagram|facebook|youtube)/.test(text)) return "media";
  if (/(website|site|page|store|dashboard|ui|mobile|phantom deck|admin\.phantomforce|app\.phantomforce)/.test(text)) return "website";
  if (/(proposal|quote|pricing|estimate|package|scope|cover letter|resume|cv)/.test(text)) return "proposal";
  if (/(lead|client|customer|prospect|crm|contact|account|company|business|buyer|follow[- ]?up)/.test(text)) return "client";
  if (/(money|accounting|ledger|cashflow|cash flow|bank|credit card|transaction|revenue|invoice|payment|retainer|sale|deal|pipeline|cost|credits|subscription)/.test(text)) return "money";
  if (/(automation|workflow|agent|worker|deploy|build|scan|daily check|gateway|vault|process note|private route|connector)/.test(text)) return "operations";
  if (/(phantomforce|business|company|brand|owner|employee|job|linkedin)/.test(text)) return "business";
  return "conversation";
}

function memoryTitle(value = "", category = "conversation") {
  const clean = sanitizeMemoryText(value);
  const first = clean.split(/[.!?]/)[0].trim();
  return (first || MEMORY_CATEGORY_LABELS[category] || "Memory").slice(0, 82);
}

function memoryTags(value = "", category = "conversation") {
  const text = String(value || "").toLowerCase();
  const tags = [category];
  [
    ["phantom", /phantomforce|phantom/],
    ["admin", /admin|owner|jordan/],
    ["mobile", /mobile|phone|iphone|safari/],
    ["client", /client|customer|lead/],
    ["local", /local|private|pc|desktop/],
    ["approval", /approval|approve|review/],
  ].forEach(([tag, pattern]) => { if (pattern.test(text)) tags.push(tag); });
  return [...new Set(tags)].slice(0, 6);
}

export function shouldAiRemember(value = "") {
  const text = sanitizeMemoryText(value);
  if (!text || isFailedMemoryInteraction(text, "")) return false;
  if (TEMPORARY_MEMORY_PATTERN.test(text)) return false;
  const explicitSave = EXPLICIT_MEMORY_SAVE_PATTERN.test(text);
  if (explicitSave) return true;
  if (/[?]\s*$/.test(text) || /^(?:why|what|when|where|who|how|can|could|would|should|is|are|do|does|did)\b/i.test(text)) return false;
  const wordCount = text.split(/\s+/).filter(Boolean).length;
  if (wordCount < 4) return false;
  if (FUTURE_RULE_PATTERN.test(text)) return true;
  if (STABLE_PREFERENCE_PATTERN.test(text) && !ONE_OFF_REQUEST_PATTERN.test(text)) return true;
  return false;
}

function hasDurableMemorySignal(value = "") {
  return shouldAiRemember(value);
}

export function isFailedMemoryInteraction(prompt = "", reply = "") {
  return FAILED_INTERACTION_PATTERN.test(`${String(prompt || "")} ${String(reply || "")}`);
}

function isInvalidAutoMemory(entry = {}) {
  if (entry.pinnedByUser || entry.source === "manual") return false;
  if (isFailedMemoryInteraction(entry.title, `${entry.summary || ""} ${entry.text || ""}`)) return true;
  if (entry.source === "saved-conversation" || entry.source === "feedback_integrator") {
    return !shouldAiRemember(entry.title || entry.text || entry.summary || "");
  }
  return false;
}

/* Greetings, thanks, acks — chatter that isn't actually about anything.
   Gates saved memory and temporary history so the app never spends storage
   on "hi", "ok", and other non-context. */
const TRIVIAL_MESSAGE_PATTERN = /^(hi|hello|hey|yo|sup|thanks|thank you|thx|ok|okay|sure|yes|no|yep|nope|nah|cool|nice|lol|test|testing|hmm|k|kk)[\s!.?]*$/i;

function isMemoryWorthy(prompt, reply) {
  const cleanPrompt = sanitizeMemoryText(prompt);
  if (!cleanPrompt) return false;
  if (TRIVIAL_MESSAGE_PATTERN.test(cleanPrompt.trim())) return false;
  if (isFailedMemoryInteraction(cleanPrompt, reply)) return false;
  const wordCount = cleanPrompt.trim().split(/\s+/).filter(Boolean).length;
  if (wordCount < 3 && !hasDurableMemorySignal(cleanPrompt)) return false;
  return hasDurableMemorySignal(cleanPrompt);
}

function isTrivialChat(prompt = "", reply = "") {
  const cleanPrompt = sanitizeMemoryText(prompt);
  if (!cleanPrompt) return true;
  if (TRIVIAL_MESSAGE_PATTERN.test(cleanPrompt.trim())) return true;
  const wordCount = cleanPrompt.trim().split(/\s+/).filter(Boolean).length;
  return wordCount < 3 && !hasDurableMemorySignal(cleanPrompt);
}

function limitRecordsPerBusiness(entries, limit) {
  const counts = new Map();
  return entries.filter((entry) => {
    const business = entry.ws || "__unassigned__";
    const count = counts.get(business) || 0;
    counts.set(business, count + 1);
    return count < limit;
  });
}

export function pruneMemory(entries = []) {
  const cutoff = Date.now() - MEMORY_RETENTION_DAYS * DAY;
  return limitRecordsPerBusiness(entries
    .filter(Boolean)
    .map((entry) => {
      const createdAt = entry.createdAt || entry.at || new Date().toISOString();
      const text = sanitizeMemoryText(entry.text || entry.summary || entry.title || "");
      const category = entry.category || classifyMemory(text);
      return {
        id: entry.id || uid("mem"),
        ws: entry.ws || "__unassigned__",
        source: entry.source || "manual",
        category,
        title: sanitizeMemoryText(entry.title || memoryTitle(text, category)).slice(0, 90),
        summary: sanitizeMemoryText(entry.summary || text).slice(0, 220),
        text,
        tags: Array.isArray(entry.tags) ? entry.tags.slice(0, 8).map((tag) => sanitizeMemoryText(tag).slice(0, 28)).filter(Boolean) : memoryTags(text, category),
        createdAt,
        updatedAt: entry.updatedAt || createdAt,
        lastAccessedAt: entry.lastAccessedAt || createdAt,
        pinnedByUser: !!entry.pinnedByUser,
        pinnedByAi: !!entry.pinnedByAi,
      };
    })
    .filter((entry) => entry.text && !isInvalidAutoMemory(entry) && (entry.pinnedByUser || entry.pinnedByAi || new Date(entry.createdAt).getTime() >= cutoff))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()), MEMORY_LIMIT);
}

export function pruneChatHistory(entries = []) {
  const cutoff = Date.now() - CHAT_HISTORY_RETENTION_DAYS * DAY;
  return limitRecordsPerBusiness(entries
    .filter(Boolean)
    .map((entry) => {
      const createdAt = entry.createdAt || entry.at || new Date().toISOString();
      const prompt = sanitizeMemoryText(entry.prompt || entry.text || entry.title || "");
      const sanitizedReply = sanitizeMemoryText(entry.reply || "");
      const reply = isFailedMemoryInteraction(prompt, sanitizedReply) ? FAILED_HISTORY_REPLY : sanitizedReply;
      const category = entry.category || classifyMemory(prompt);
      return {
        id: entry.id || uid("hist"),
        ws: entry.ws || "__unassigned__",
        source: "temporary-chat",
        category,
        title: sanitizeMemoryText(entry.title || memoryTitle(prompt, category)).slice(0, 90),
        summary: sanitizeMemoryText(entry.summary || reply || prompt).slice(0, 220),
        prompt,
        reply,
        mode: sanitizeMemoryText(entry.mode || "ask").slice(0, 40),
        route: sanitizeMemoryText(entry.route || "").slice(0, 50),
        createdAt,
        expiresAt: entry.expiresAt || new Date(new Date(createdAt).getTime() + CHAT_HISTORY_RETENTION_DAYS * DAY).toISOString(),
      };
    })
    .filter((entry) => entry.prompt && !isTrivialChat(entry.prompt, entry.reply) && new Date(entry.createdAt).getTime() >= cutoff)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()), CHAT_HISTORY_LIMIT);
}

export function memoryRetention(entry) {
  if (entry?.pinnedByUser) return "remembered by you";
  if (entry?.pinnedByAi) return "remembered by Phantom";
  const ageDays = Math.floor((Date.now() - new Date(entry?.createdAt || Date.now()).getTime()) / DAY);
  return `${Math.max(0, MEMORY_RETENTION_DAYS - ageDays)}d left`;
}

export function chatHistoryRetention(entry) {
  const createdAt = new Date(entry?.createdAt || Date.now()).getTime();
  const ageDays = Math.floor((Date.now() - createdAt) / DAY);
  return `${Math.max(0, CHAT_HISTORY_RETENTION_DAYS - ageDays)}d until shred`;
}

/* ---------------- internal tool spine ---------------- */
export const TOOL_SPINE = [
  {
    id: "private-gateway",
    name: "Private Gateway",
    internal: "Access Layer",
    worker: "Access Sentinel",
    mode: "active",
    status: "watching",
    role: "Keeps Business Manager Phantom reachable through the private route while hiding raw local ports.",
    ownerControl: "Owner access is live through the private route. Raw local ports stay hidden from everybody else.",
    activity: "watching Business Manager and keeping the workspace protected.",
    path: "Protected system",
    visibleToClients: false,
  },
  {
    id: "memory-core",
    name: "Memory Core",
    internal: "Memory Layer",
    worker: "Memory Keeper",
    mode: "active",
    status: "online",
    role: "Compiles context, receipts, redaction notes, and useful memory for Phantom AI.",
    ownerControl: "Business Manager memory is on. Organization workspaces keep their own separate memory unless you connect them.",
    activity: "compiled owner context, redacted receipts, and memory hints for Phantom AI.",
    path: "Protected system",
    visibleToClients: false,
  },
  {
    id: "process-vault",
    name: "Process Vault",
    internal: "Process Memory",
    worker: "Vault Scribe",
    mode: "active",
    status: "indexed",
    role: "Stores sanitized decisions, process notes, verification logs, and operating memory.",
    ownerControl: "Owner process memory is indexed. Secrets stay out of the vault.",
    activity: "indexed the PhantomForce Command Center vault for process memory.",
    path: "Protected system",
    visibleToClients: false,
  },
  {
    id: "automation-desk",
    name: "Automation Desk",
    internal: "Workflow Layer",
    worker: "Workflow Runner",
    mode: "setup-ready",
    status: "ready",
    role: "Builds repeat workflows for follow-ups, content, reviews, and handoffs.",
    ownerControl: "Ready for owner setup. Turn on each workflow when the connector and rules are correct.",
    activity: "automation desk is ready for owner-configured workflows.",
    path: "Protected system",
    visibleToClients: false,
  },
  {
    id: "flow-relay",
    name: "Flow Relay",
    internal: "Workflow Runner",
    worker: "Relay Runner",
    mode: "setup-ready",
    status: "scaffolded",
    role: "Hosts local workflow drafts and repeatable automations after owner approval.",
    ownerControl: "Scaffolded as an internal worker lane. Workflow execution stays disabled until the owner connects and approves each run.",
    activity: "workflow drafts are scaffolded; no live workflow execution is active here.",
    path: "Local workflow bay",
    visibleToClients: false,
  },
  {
    id: "loop-planner",
    name: "Loop Planner",
    internal: "Agent Loop Layer",
    worker: "Loop Planner",
    mode: "planning",
    status: "planned",
    role: "Plans repeatable agent loops, handoffs, and review gates across Phantom workers.",
    ownerControl: "Planning lane only until a real loop runner is connected. It can propose loops, not execute them.",
    activity: "mapped as the loop-planning worker for future coordinated agent runs.",
    path: "Agent loop planner",
    visibleToClients: false,
  },
  {
    id: "build-planner",
    name: "Build Planner",
    internal: "Planning Layer",
    worker: "Spec Architect",
    mode: "active",
    status: "ready",
    role: "Turns big requests into scoped proposals, tasks, and implementation guardrails.",
    ownerControl: "Available for planning real builds, client packages, and sprint scopes.",
    activity: "standing by to turn the next feature request into a scoped build plan.",
    path: "Protected system",
    visibleToClients: false,
  },
  {
    id: "operating-standards",
    name: "Operator Standards",
    internal: "Standards Layer",
    worker: "PhantomOps",
    mode: "active",
    status: "enforcing",
    role: "Keeps agent work structured around standards, handoffs, and owner-safe execution.",
    ownerControl: "Keeps the team organized without exposing tool names to clients.",
    activity: "enforcing PhantomOps standards across command routing and worker handoffs.",
    path: "Protected system",
    visibleToClients: false,
  },
  {
    id: "code-intelligence",
    name: "Code Intelligence",
    internal: "Code Layer",
    worker: "Code Navigator",
    mode: "available",
    status: "indexed",
    role: "Helps Phantom understand codebases, routes, files, and repo structure.",
    ownerControl: "Available for owner diagnostics and build planning. Write actions stay routed through owner mode.",
    activity: "code intelligence is indexed and ready for owner diagnostics.",
    path: "Protected system",
    visibleToClients: false,
  },
  {
    id: "squad-planner",
    name: "Squad Planner",
    internal: "Planning Sandbox",
    worker: "Swarm Planner",
    mode: "planning",
    status: "ready",
    role: "Plans multi-step agent work, handoffs, and team-style workflows.",
    ownerControl: "Ready for owner planning. It becomes real work only when you send the command.",
    activity: "squad planning is ready for owner-directed work.",
    path: "Protected system",
    visibleToClients: false,
  },
  {
    id: "media-engine",
    name: "Media Engine",
    internal: "Media Layer",
    worker: "Media Factory",
    mode: "owner-controlled",
    status: "ready",
    role: "Creates images, videos, edits, and approval-gated generated outputs.",
    ownerControl: "Ready in Media Lab. Paid credits and external runs stay owner-controlled.",
    activity: "Media Lab is ready for owner-controlled creative work.",
    path: "Protected system",
    visibleToClients: false,
  },
  {
    id: "brain-router",
    name: "Model Switchboard",
    internal: "Routing Layer",
    worker: "Model Router",
    mode: "active",
    status: "routed",
    role: "Routes admin-only thinking, review, coding, and worker model lanes behind Phantom AI.",
    ownerControl: "Owner routing is active. Clients only see Phantom.",
    activity: "routing requests through the correct model lane while keeping tool names hidden.",
    path: "Protected system",
    visibleToClients: false,
  },
];

function toolActivitySeed() {
  return [];
}

function financeSeed() {
  return {
    accounts: [],
    transactions: [],
    connectors: FINANCE_CONNECTORS,
  };
}

function normalizeFinance(finance) {
  const input = finance && typeof finance === "object" ? finance : financeSeed();
  // Unattributed legacy finance stays quarantined until ownership is reviewed.
  const connectors = Array.isArray(input.connectors) ? input.connectors
    .filter((item) => FINANCE_CONNECTORS.some((definition) => definition.id === item?.id))
    .map((item) => ({
      ...FINANCE_CONNECTORS.find((definition) => definition.id === item.id),
      ...item,
      status: item.status === "not-connected" || item.status === "setup-ready" ? "disconnected" : item.status,
      ws: item.ws || "__unassigned__",
    })) : [];
  const accounts = Array.isArray(input.accounts) ? input.accounts.map((account) => ({
    id: account.id || uid("acct"),
    ws: account.ws || "__unassigned__",
    name: String(account.name || "Business account").slice(0, 80),
    type: account.type || "manual",
    institution: String(account.institution || "").slice(0, 80),
    status: account.status || "manual",
    lastSync: account.lastSync || null,
  })) : [];
  const transactions = Array.isArray(input.transactions) ? input.transactions.map((tx) => {
    const amount = Number(tx.amount || 0);
    return {
      id: tx.id || uid("txn"),
      ws: tx.ws || "__unassigned__",
      date: tx.date || new Date().toISOString().slice(0, 10),
      description: String(tx.description || "Transaction").slice(0, 160),
      amount: Number.isFinite(amount) ? amount : 0,
      currency: /^[A-Z]{3}$/u.test(tx.currency) ? tx.currency : "USD",
      category: FINANCE_CATEGORIES.includes(tx.category) ? tx.category : "Uncategorized",
      account: String(tx.account || "Manual ledger").slice(0, 80),
      source: tx.source || "manual",
      externalId: tx.externalId || null,
      notes: String(tx.notes || "").slice(0, 300),
      createdAt: tx.createdAt || new Date().toISOString(),
      reconciliationStatus: ["unreconciled", "matched", "reconciled"].includes(tx.reconciliationStatus)
        ? tx.reconciliationStatus
        : "unreconciled",
      serverAuthoritative: Boolean(tx.serverAuthoritative),
    };
  }).filter((tx) => tx.amount !== 0) : [];
  return { accounts, transactions, connectors };
}

// Normalizes in place and always returns the same object identity for a given
// store.state. Render code captures store.state.finance in event-handler
// closures; handing back a fresh object on every call orphaned those closures
// and silently dropped writes (added transactions disappeared on save).
function ensureFinance() {
  const normalized = normalizeFinance(store.state.finance);
  const current = store.state.finance;
  if (!current || typeof current !== "object") {
    store.state.finance = normalized;
    return normalized;
  }
  current.accounts = normalized.accounts;
  current.transactions = normalized.transactions;
  current.connectors = normalized.connectors;
  return current;
}

/* ---------------- seed ---------------- */
const REQUIRED_WORKSPACES = [
  {
    id: "phantomforce",
    name: "PhantomForce",
    kind: "HQ",
    brainKey: "phantomforce-owner-brain",
    memoryNamespace: "phantomforce",
    assetNamespace: "phantomforce",
    tagline: "Brand-new workspace. Real records appear only after you create or connect them.",
  },
  { id: "client-chicagoshots", name: "ChicagoShots", kind: "Studio", brainKey: "chicagoshots-brain", memoryNamespace: "client-chicagoshots", assetNamespace: "client-chicagoshots", tagline: "Sports stories, from media day to the final cut." },
  { id: "occasionally-odd", name: "Occasionally Odd", kind: "Workshop", brainKey: "occasionally-odd-brain", memoryNamespace: "occasionally-odd", assetNamespace: "occasionally-odd", tagline: "Seasonal curiosities, made to order.", contactEmail: "occasionallyoddsupport@gmail.com" },
];

function seed() {
  return {
    version: 4,
    workspaces: REQUIRED_WORKSPACES.map((workspace) => ({ ...workspace })),
    leads: [],
    crmSettings: {},
    proposals: [],
    tasks: [],
    reviews: [],
    bookings: [],
    communications: [],
    media: [],
    looperPlans: [],
    sites: [],
    products: [],
    finance: financeSeed(),
    security: [],
    approvals: [],
    notificationReads: [],
    riskAcknowledgements: [],
    agents: [],
    vacationRuns: [],
    memory: [],
    chatHistory: [],
    toolSpine: TOOL_SPINE,
    activity: [],
    businessWorkItems: [],
  };
}

/* ---------------- store ---------------- */
function normalizeData(data) {
  const seeded = seed();
  const d = data && typeof data === "object" ? data : seeded;
  const savedWorkspaces = Array.isArray(d.workspaces) ? d.workspaces : [];
  d.workspaces = REQUIRED_WORKSPACES.map((required) => ({
    ...required,
    ...(savedWorkspaces.find((workspace) => canonicalBusinessId(workspace?.id) === required.id) || {}),
    id: required.id,
    name: required.name,
    brainKey: required.brainKey,
    memoryNamespace: required.memoryNamespace,
    assetNamespace: required.assetNamespace,
  }));
  // Preserve explicitly configured future businesses. Never discard their records.
  for (const workspace of savedWorkspaces) {
    if (workspace?.id && !d.workspaces.some((item) => item.id === canonicalBusinessId(workspace.id))) d.workspaces.push({ ...workspace, id: canonicalBusinessId(workspace.id) });
  }
  d.businessWorkItems = Array.isArray(d.businessWorkItems) ? d.businessWorkItems : [];
  // A real organization may legitimately have the same ID as an old local
  // workspace alias. Only migrate records with local provenance; server IDs
  // and ambiguous ownership must remain exact, including nested finance data.
  let savedSession = null;
  try { savedSession = JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch {}
  const legacyLocalSession = savedSession?.role === "admin"
    && !savedSession.database && !savedSession.localCustomer && !savedSession.orgId
    && ["owner-admin", "local-admin"].includes(savedSession.sessionId);
  const migrateLocalAlias = (record) => {
    if (!record || typeof record !== "object" || !record.ws) return;
    const serverRecord = record.serverBacked || record.serverAuthoritative || record.tenantId
      || record.tenant_id || record.organizationId || record.organization_id || record.orgId;
    const explicitLocal = record.localOnly === true || record.source === "local"
      || (legacyLocalSession && savedWorkspaces.some((workspace) => workspace.id === record.ws && !workspace.businessProfileId));
    if (!serverRecord && explicitLocal) record.ws = canonicalBusinessId(record.ws);
  };
  for (const records of [...Object.values(d), ...Object.values(d.finance || {})]) {
    if (Array.isArray(records)) records.forEach(migrateLocalAlias);
  }
  d.leads = Array.isArray(d.leads) ? d.leads : [];
  d.crmSettings = d.crmSettings && typeof d.crmSettings === "object" ? d.crmSettings : {};
  d.proposals = Array.isArray(d.proposals) ? d.proposals : [];
  d.tasks = Array.isArray(d.tasks) ? d.tasks : [];
  d.reviews = Array.isArray(d.reviews) ? d.reviews : [];
  d.bookings = Array.isArray(d.bookings) ? d.bookings : [];
  d.communications = Array.isArray(d.communications) ? d.communications : [];
  d.media = Array.isArray(d.media) ? d.media : [];
  d.looperPlans = Array.isArray(d.looperPlans) ? d.looperPlans : [];
  d.sites = Array.isArray(d.sites) ? d.sites : [];
  d.products = Array.isArray(d.products) ? d.products : [];
  d.finance = normalizeFinance(d.finance);
  d.security = Array.isArray(d.security) ? d.security : [];
  d.approvals = Array.isArray(d.approvals) ? d.approvals : [];
  d.notificationReads = Array.isArray(d.notificationReads) ? d.notificationReads : [];
  d.riskAcknowledgements = Array.isArray(d.riskAcknowledgements) ? d.riskAcknowledgements : [];
  d.agents = Array.isArray(d.agents) ? d.agents : [];
  d.vacationRuns = Array.isArray(d.vacationRuns) ? d.vacationRuns : [];
  d.memory = pruneMemory(Array.isArray(d.memory) ? d.memory : []);
  d.chatHistory = pruneChatHistory(Array.isArray(d.chatHistory) ? d.chatHistory : []);
  d.toolSpine = TOOL_SPINE.map((tool) => ({ ...((d.toolSpine || []).find((x) => x.id === tool.id) || {}), ...tool }));
  d.activity = Array.isArray(d.activity) ? d.activity : [];
  d.activity = limitRecordsPerBusiness(d.activity, 80);
  d.version = 4;
  return d;
}

function load() {
  try {
    const raw = localStorage.getItem(DB_KEY);
    if (raw) {
      const d = JSON.parse(raw);
      if (d && d.version === 4) return normalizeData(d);
    }
  } catch {}
  return normalizeData(seed());
}

const listeners = new Set();
export const store = {
  state: load(),
  save(options = {}) {
    try {
      this.state.memory = pruneMemory(Array.isArray(this.state.memory) ? this.state.memory : []);
      this.state.chatHistory = pruneChatHistory(Array.isArray(this.state.chatHistory) ? this.state.chatHistory : []);
      localStorage.setItem(DB_KEY, JSON.stringify(this.state));
    } catch (error) {
      // A swallowed failure here means the user's work is gone with no warning.
      console.error("[phantomforce] save failed — changes were not persisted", error);
      try {
        window.dispatchEvent(new CustomEvent("pf:save-failed", { detail: { error: String(error?.message || error) } }));
      } catch {}
    }
    if (options.notify !== false) listeners.forEach((fn) => fn());
  },
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  reset() { try { localStorage.removeItem(DB_KEY); } catch {} this.state = normalizeData(seed()); this.save(); },
};

/* ---------------- session ---------------- */
export const session = {
  get() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch { return null; }
  },
  set(s) {
    const previous = session.get(), previousToken = session.token();
    try {
      const { token, ...safeSession } = s || {};
      localStorage.setItem(SESSION_KEY, JSON.stringify(safeSession));
      if (token) sessionStorage.setItem(LIVE_TOKEN_KEY, token);
      if (previous?.sessionId !== safeSession.sessionId || previous?.userId !== safeSession.userId || (token && token !== previousToken)) window.dispatchEvent(new Event("pf:session-change"));
    } catch {}
  },
  token() {
    try { return sessionStorage.getItem(LIVE_TOKEN_KEY) || ""; } catch { return ""; }
  },
  clear() {
    try {
      localStorage.removeItem(SESSION_KEY);
      sessionStorage.removeItem(LIVE_TOKEN_KEY);
      window.dispatchEvent(new Event("pf:session-change"));
    } catch {}
  },
};

export function friendlyBackendError(status, error, options = {}) {
  const code = String(error || "").replace(/_/g, " ").trim();
  const authMessage = options.authMessage || "Sign in to continue.";
  const fallbackPrefix = options.fallbackPrefix || "Request failed";
  if (status === 401) return authMessage;
  if (status === 403) {
    if (/upgrade required|seat limit reached|paywall|plan/i.test(code)) return "This business plan does not allow that action yet.";
    return "This account is not allowed to access that business data.";
  }
  if (status === 404) return `${fallbackPrefix}: that record was not found.`;
  if (status === 409) return `${fallbackPrefix}: this changed somewhere else. Refresh and try again.`;
  if (status === 429) return `${fallbackPrefix}: too many requests. Wait a moment and try again.`;
  if (status >= 500 || status === 0) return `${fallbackPrefix}: the service is unavailable right now.`;
  return `${fallbackPrefix}${status ? ` (${status})` : ""}${code ? `: ${code}` : "."}`;
}

export const ADMIN_PUBLIC_HOST = "admin.phantomforce.online";
export const CLIENT_PUBLIC_HOST = "app.phantomforce.online";
export const PUBLIC_PAGES_HOSTS = new Set(["phantomforce.online", "www.phantomforce.online"]);
const LOCAL_DEV_HOSTS = new Set(["127.0.0.1", "localhost"]);
export const OWNER_SESSION_ID = "owner-admin";

export const isLiveAdminHost = () => location.hostname === ADMIN_PUBLIC_HOST;
export const isClientPublicHost = () => location.hostname === CLIENT_PUBLIC_HOST;
export const isStaticPublicHost = () => PUBLIC_PAGES_HOSTS.has(location.hostname);
export const isLocalDevHost = () => LOCAL_DEV_HOSTS.has(location.hostname);

export function liveAdminUrl() {
  // Retain the legacy helper name for existing landing-page callers, but
  // owner and customer sign-in now share the canonical application origin.
  const url = new URL(`https://${CLIENT_PUBLIC_HOST}/app/index.html`);
  url.searchParams.set("from", "phantomforce-online");
  return url.toString();
}

export function redirectToLiveAdmin() {
  location.replace(liveAdminUrl());
}

export function resolveSession() {
  if (isLiveAdminHost()) {
    const saved = session.get();
    const token = session.token();
    if (saved?.role === "admin" && token) return { ...saved, token };
    return null;
  }

  const q = new URLSearchParams(location.search);
  const key = (q.get("session") || "").toLowerCase();
  const allowLocalSessionShortcut = isLocalDevHost();
  if (key === OWNER_SESSION_ID) {
    if (isStaticPublicHost()) {
      redirectToLiveAdmin();
      return null;
    }
    if (!allowLocalSessionShortcut) {
      session.clear();
      return null;
    }
    const s = {
      role: "admin",
      name: "Jordan",
      label: "PhantomForce Owner",
      ws: "phantomforce",
      sessionId: OWNER_SESSION_ID,
      canManageAccess: true,
    };
    session.set(s); return s;
  }
  if (key === "admin" || key === "jordan") {
    if (isStaticPublicHost()) {
      redirectToLiveAdmin();
      return null;
    }
    if (!allowLocalSessionShortcut) {
      session.clear();
      return null;
    }
    const s = {
      role: "admin",
      name: "Jordan",
      label: "PhantomForce Owner",
      ws: "phantomforce",
      sessionId: "local-admin",
      canManageAccess: true,
    };
    session.set(s); return s;
  }
  if (key === "employee" || key === "team" || key === "client") {
    if (!allowLocalSessionShortcut) {
      session.clear();
      return null;
    }
    const s = { role: "employee", name: "Team Member", ws: "phantomforce" };
    session.set(s); return s;
  }
  const saved = session.get();
  const token = session.token();
  if (saved?.database && !token) {
    session.clear();
    return null;
  }
  const signedOwnerMirror = saved?.role === "admin" && (saved.canManageAccess === true || saved.isSuperAdmin === true) && Boolean(token);
  if (saved && isClientPublicHost() && (!token || (!saved.database && !saved.localCustomer && !signedOwnerMirror))) {
    session.clear();
    return null;
  }
  if (saved) {
    if (saved.role === "client") {
      saved.role = "employee";
      saved.name = "Team Member";
    }
    if (!saved.database && !saved.localCustomer) {
      saved.ws = canonicalBusinessId(saved.ws);
      if (!store.state.workspaces.some((w) => w.id === saved.ws)) saved.ws = "phantomforce";
    }
    session.set(saved);
  }
  if (saved?.role === "admin" && isStaticPublicHost()) {
    redirectToLiveAdmin();
    return null;
  }
  return saved;
}

async function authConfigForLogin() {
  try {
    const response = await fetch("/sessions", { cache: "no-store" });
    const payload = await response.json().catch(() => ({}));
    return response.ok && payload?.auth ? payload.auth : null;
  } catch {
    return null;
  }
}

export function databaseSessionFromLogin(payload) {
  const incoming = payload?.session || {};
  const localCustomer = payload?.authMode === "local-customer" || String(incoming.id || "").startsWith("local:");
  const managesOrg = incoming.isSuperAdmin || ["owner", "admin"].includes(incoming.orgRole || "");
  return {
    role: managesOrg ? "admin" : "employee",
    name: incoming.label || incoming.name || incoming.email || "Operator",
    label: incoming.label || "",
    ws: "phantomforce",
    sessionId: incoming.id || OWNER_SESSION_ID,
    canManageAccess: !!incoming.canManageAccess,
    database: !localCustomer,
    localCustomer,
    email: incoming.email || "",
    username: incoming.username || "",
    orgId: incoming.orgId || null,
    orgRole: incoming.orgRole || null,
    workspaceProfile: incoming.workspaceProfile || null,
    businessProfile: incoming.businessProfile || null,
    memberships: incoming.memberships || [],
    isSuperAdmin: !!incoming.isSuperAdmin,
    token: payload?.token,
  };
}

async function databaseOwnerLogin(email, password) {
  let response;
  try {
    response = await fetch("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
  } catch {
    throw new Error("Your password is probably fine. PhantomForce is recovering automatically; wait about a minute, then sign in again.");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const raw = String(payload?.error || "");
    if (response.status === 401) throw new Error("Invalid email or password.");
    if (response.status === 403) throw new Error(raw || "This account is not allowed to access admin.phantomforce.online.");
    throw new Error(raw || `Database login failed (${response.status}).`);
  }
  if (payload?.requires2fa) {
    return {
      requires2fa: true,
      challengeToken: payload.challengeToken,
      expiresAt: payload.expiresAt,
      user: payload.user,
    };
  }
  if (!payload?.token || !payload?.session) throw new Error("Database login did not return a usable session.");
  const s = databaseSessionFromLogin(payload);
  if (!s.canManageAccess) {
    session.clear();
    throw new Error("That account is real, but it is not allowed on admin.phantomforce.online. Customer and team accounts belong on app.phantomforce.online.");
  }
  session.set(s);
  return s;
}

export async function ownerLogin(ownerKeyOrEmail, password) {
  if (password !== undefined) {
    const auth = await authConfigForLogin();
    const liveAdminDatabaseLane = isLiveAdminHost() && auth?.ownerProductionAuthEnabled !== true;
    if ((auth?.databaseAuthEnabled || liveAdminDatabaseLane) && !auth?.ownerProductionAuthEnabled) {
      return databaseOwnerLogin(ownerKeyOrEmail, password);
    }
  }
  const body = password === undefined
    ? { sessionId: "owner-admin", ownerKey: ownerKeyOrEmail }
    : { sessionId: "owner-admin", email: ownerKeyOrEmail, password };
  let response;
  try {
    response = await fetch("/auth/owner-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("Your password is probably fine. PhantomForce is recovering automatically; wait about a minute, then sign in again.");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload?.token || !payload?.session) {
    const raw = String(payload?.error || "");
    // a down backend must never read as "wrong password"
    if (response.status === 502 || /unavailable|ECONNREFUSED|fetch failed/i.test(raw)) {
      throw new Error("Your password is probably fine. PhantomForce is recovering automatically; wait about a minute, then sign in again.");
    }
    if (response.status === 401 || response.status === 403) {
      // auto-diagnose: is the backend even holding an owner key right now?
      let auth = payload?.auth && typeof payload.auth === "object" ? payload.auth : null;
      let keyLoaded = typeof auth?.ownerLoginKeyConfigured === "boolean" ? auth.ownerLoginKeyConfigured : null;
      try {
        if (!auth) {
          const probe = await fetch("/sessions").then((r) => r.json());
          auth = probe?.auth && typeof probe.auth === "object" ? probe.auth : null;
        }
        if (typeof auth?.ownerLoginKeyConfigured === "boolean") keyLoaded = auth.ownerLoginKeyConfigured;
      } catch {}
      if (keyLoaded === false) {
        throw new Error("Owner sign-in is still starting. Restart PhantomForce, then sign in again.");
      }
      if (auth?.ownerProductionAuthEnabled && auth?.productionReady) {
        throw new Error("That email or password was rejected.");
      }
      throw new Error("Owner sign-in is not ready. Restart PhantomForce before trying again.");
    }
    throw new Error(raw || "Owner login failed.");
  }
  const sessionId = payload.session.id || OWNER_SESSION_ID;
  const isOwnerSession = sessionId === OWNER_SESSION_ID;
  const s = {
    role: "admin",
    name: payload.session.name || (isOwnerSession ? "Jordan" : payload.session.label || "Operator"),
    label: payload.session.label || (isOwnerSession ? "PhantomForce Owner" : ""),
    ws: "phantomforce",
    sessionId,
    canManageAccess: !!payload.session.canManageAccess,
    token: payload.token,
  };
  session.set(s);
  return s;
}

export async function verifyLiveSession() {
  if (!isLiveAdminHost() && !isClientPublicHost()) return resolveSession();
  const token = session.token();
  if (!token) { session.clear(); return null; }
  let response;
  try {
    response = await fetch("/session", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(10_000) });
  } catch {
    // A public shell may retry a temporarily unavailable verifier, but it
    // must not open privileged cached UI without a server-confirmed session.
    return null;
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) session.clear();
    return null;
  }
  let payload;
  try { payload = await response.json(); } catch { return null; }
  if (!payload?.session || (isLiveAdminHost() && !payload.session.canManageAccess)) {
    session.clear();
    return null;
  }
  const sessionId = payload.session.id || OWNER_SESSION_ID;
  const isOwnerSession = sessionId === OWNER_SESSION_ID;
  const previous = session.get();
  if (Array.isArray(payload.session.memberships)) {
    const validated = databaseSessionFromLogin({ ...payload, token });
    session.set(validated);
    return validated;
  }
  // Only a server-confirmed platform owner can use the legacy owner mirror.
  // Modern customer and database accounts must carry their organization scope.
  if (!payload.session.canManageAccess) { session.clear(); return null; }
  const s = {
    role: "admin",
    name: payload.session.name || (isOwnerSession ? "Jordan" : payload.session.label || "Operator"),
    label: payload.session.label || (isOwnerSession ? "PhantomForce Owner" : ""),
    ws: previous?.sessionId === sessionId && workspaceExists(canonicalBusinessId(previous?.ws)) ? canonicalBusinessId(previous.ws) : "phantomforce",
    sessionId,
    canManageAccess: !!payload.session.canManageAccess,
    token,
  };
  session.set(s);
  return s;
}

/* ---------------- selectors ---------------- */
export const ctx = { session: null };
export const isAdmin = () => ctx.session?.role === "admin";
export const isOwnerOperator = () => {
  const s = ctx.session || {};
  if (s.role !== "admin") return false;
  return s.canManageAccess === true || s.isSuperAdmin === true
    || (isLocalDevHost() && s.sessionId === OWNER_SESSION_ID);
};
export const currentWs = () => {
  const activeSession = ctx.session || {};
  if (activeSession.database || activeSession.localCustomer) {
    return activeSession.orgId ? String(activeSession.orgId) : "__unselected__";
  }
  return canonicalBusinessId(activeSession.ws || "phantomforce");
};
export const workspaceExists = (id) => store.state.workspaces.some((workspace) => workspace.id === id);
export const workspaceMeta = (id = currentWs()) => store.state.workspaces.find((workspace) => workspace.id === canonicalBusinessId(id));
const cleanTenantSegment = (value) => String(value || "phantomforce")
  .trim()
  .replace(/\s+/g, "-")
  .replace(/[^a-zA-Z0-9_.:-]+/g, "-")
  .replace(/^-+|-+$/g, "")
  .slice(0, 80) || "phantomforce";
export const currentTenantId = () => currentWs();
export const setWorkspace = (id) => {
  if (!isAdmin()) return false;
  const target = canonicalBusinessId(id);
  if (!workspaceExists(target) || ctx.session?.database || ctx.session?.localCustomer) return false;
  if (!ctx.session) return false;
  ctx.session.ws = target;
  session.set(ctx.session);
  store.save({ notify: false });
  return true;
};

const scopedStorageMigrationKey = "pf.workspaceStorage.migrations.v1";
function migratedWorkspaceKeys() {
  try {
    const parsed = JSON.parse(localStorage.getItem(scopedStorageMigrationKey) || "[]");
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}
function markWorkspaceKeyMigrated(baseKey) {
  const keys = migratedWorkspaceKeys();
  keys.add(baseKey);
  try { localStorage.setItem(scopedStorageMigrationKey, JSON.stringify([...keys].slice(0, 500))); } catch {}
}
export function workspaceStorageKey(baseKey, ws = null) {
  const scope = ws || currentTenantId();
  return `${baseKey}::workspace::${encodeURIComponent(scope)}`;
}
export function workspaceStorageGetItem(baseKey, { migrateGlobal = true } = {}) {
  try {
    const key = workspaceStorageKey(baseKey);
    const scoped = localStorage.getItem(key);
    if (scoped !== null) return scoped;
    if (!migrateGlobal || currentTenantId() !== "phantomforce" || ctx.session?.database || ctx.session?.localCustomer) return null;
    const migrated = migratedWorkspaceKeys();
    if (migrated.has(baseKey)) return null;
    const legacy = localStorage.getItem(baseKey);
    markWorkspaceKeyMigrated(baseKey);
    if (legacy !== null) localStorage.setItem(key, legacy);
    return legacy;
  } catch {
    return null;
  }
}
export function workspaceStorageSetItem(baseKey, value) {
  try {
    localStorage.setItem(workspaceStorageKey(baseKey), value);
    markWorkspaceKeyMigrated(baseKey);
  } catch {}
}
export function workspaceStorageRemoveItem(baseKey) {
  try { localStorage.removeItem(workspaceStorageKey(baseKey)); } catch {}
}

/* A business is a security boundary, including for the platform owner. */
export function visible(list) {
  const ws = currentWs();
  return (Array.isArray(list) ? list : []).filter((r) => r?.ws === ws);
}
export const wsName = (id) => {
  const databaseMembership = (ctx.session?.memberships || []).find((membership) => membership?.orgId === id);
  return databaseMembership?.orgName || store.state.workspaces.find((w) => w.id === id)?.name || id;
};

export function pushActivity(who, text, ws = currentWs()) {
  store.state.activity.unshift({ id: uid("act"), ws, who, text, at: new Date().toISOString() });
  store.state.activity = limitRecordsPerBusiness(store.state.activity, 80);
}

export function pushToolPulse(toolId) {
  const tools = toolId
    ? store.state.toolSpine.filter((tool) => tool.id === toolId)
    : store.state.toolSpine;
  for (const tool of tools.slice().reverse()) {
    store.state.activity.unshift({
      id: uid("act"),
      ws: currentWs(),
      who: tool.worker,
      text: tool.activity,
      at: new Date().toISOString(),
      toolId: tool.id,
    });
  }
  store.state.activity = limitRecordsPerBusiness(store.state.activity, 80);
}

export function addMemory(entry = {}) {
  // A caller cannot save a memory into a different business through an input
  // object. Imports and migrations must retain explicit ownership separately.
  if (entry.ws && entry.ws !== currentWs()) return null;
  const rawText = sanitizeMemoryText(entry.text || entry.summary || entry.title || "");
  if (!rawText) return null;
  const sourceText = `${entry.title || ""} ${entry.summary || ""} ${rawText}`;
  const category = entry.category || classifyMemory(sourceText);
  const now = new Date().toISOString();
  const memory = {
    id: entry.id || uid("mem"),
    ws: currentWs(),
    source: entry.source || "manual",
    category,
    title: sanitizeMemoryText(entry.title || memoryTitle(rawText, category)).slice(0, 90),
    summary: sanitizeMemoryText(entry.summary || rawText).slice(0, 220),
    text: rawText,
    tags: Array.isArray(entry.tags) && entry.tags.length
      ? entry.tags.slice(0, 8).map((tag) => sanitizeMemoryText(tag).slice(0, 28)).filter(Boolean)
      : memoryTags(sourceText, category),
    createdAt: entry.createdAt || now,
    updatedAt: now,
    lastAccessedAt: now,
    pinnedByUser: !!entry.pinnedByUser,
    // Automatic promotion is decided before addMemory is called. Never let
    // an assistant reply containing "remember" pin an otherwise throwaway
    // conversation.
    pinnedByAi: entry.pinnedByAi === true,
  };
  const recentDuplicate = (store.state.memory || []).find((item) =>
    item.ws === memory.ws && item.text === memory.text && Date.now() - new Date(item.createdAt).getTime() < 60000);
  if (recentDuplicate) return recentDuplicate;
  store.state.memory = pruneMemory([memory, ...(store.state.memory || [])]);
  store.save();
  return memory;
}

export function rememberConversation({ prompt = "", reply = "", mode = "ask", route = "" } = {}) {
  const cleanPrompt = sanitizeMemoryText(prompt);
  const sanitizedReply = sanitizeMemoryText(reply);
  const failed = isFailedMemoryInteraction(cleanPrompt, sanitizedReply);
  const cleanReply = failed ? FAILED_HISTORY_REPLY : sanitizedReply;
  if (isTrivialChat(cleanPrompt, cleanReply)) return null;
  const now = new Date().toISOString();
  const category = classifyMemory(cleanPrompt);
  const history = {
    id: uid("hist"),
    ws: currentWs(),
    source: "temporary-chat",
    category,
    title: cleanPrompt,
    summary: cleanReply || cleanPrompt,
    prompt: cleanPrompt,
    reply: cleanReply,
    mode,
    route,
    createdAt: now,
    expiresAt: days(CHAT_HISTORY_RETENTION_DAYS),
  };
  store.state.chatHistory = pruneChatHistory([history, ...(store.state.chatHistory || [])]);
  let memory = null;
  if (failed || !isMemoryWorthy(cleanPrompt, cleanReply)) {
    store.save();
    return history;
  }
  memory = addMemory({
    source: "saved-conversation",
    category,
    title: cleanPrompt,
    summary: cleanPrompt,
    text: cleanPrompt,
    tags: [mode, route, category].filter(Boolean),
    pinnedByAi: true,
    createdAt: now,
  });
  store.save();
  return memory || history;
}

export function toggleMemoryRemember(id) {
  const memory = visible(store.state.memory).find((item) => item.id === id);
  if (!memory) return null;
  memory.pinnedByUser = !memory.pinnedByUser;
  memory.updatedAt = new Date().toISOString();
  store.state.memory = pruneMemory(store.state.memory);
  store.save();
  return memory;
}

export function forgetMemory(id) {
  store.state.memory = (store.state.memory || []).filter((item) => item.id !== id || item.ws !== currentWs());
  store.save();
}

export function forgetChatHistory(id) {
  store.state.chatHistory = (store.state.chatHistory || []).filter((item) => item.id !== id || item.ws !== currentWs());
  store.save();
}

export function memoryStats(list = visible(store.state.memory || [])) {
  const memories = Array.isArray(list) ? list : [];
  const remembered = memories.filter((item) => item.pinnedByUser || item.pinnedByAi).length;
  const categories = new Set(memories.map((item) => item.category)).size;
  const expiresSoon = memories.filter((item) => {
    if (item.pinnedByUser || item.pinnedByAi) return false;
    return Date.now() - new Date(item.createdAt).getTime() > (MEMORY_RETENTION_DAYS - 5) * DAY;
  }).length;
  return { total: memories.length, remembered, categories, expiresSoon };
}

export function chatHistoryStats(list = visible(store.state.chatHistory || [])) {
  const items = pruneChatHistory(Array.isArray(list) ? list : []);
  const expiresSoon = items.filter((item) => {
    return Date.now() - new Date(item.createdAt).getTime() > (CHAT_HISTORY_RETENTION_DAYS - 2) * DAY;
  }).length;
  const categories = new Set(items.map((item) => item.category)).size;
  return { total: items.length, categories, expiresSoon };
}

const CHAT_CONTEXT_STOP_WORDS = new Set([
  "about", "actually", "after", "again", "answer", "back", "before", "could", "explain", "from", "have", "into", "just", "like", "more",
  "only", "please", "question", "that", "their", "there", "these", "thing", "this", "those", "what", "when",
  "where", "which", "with", "would", "your",
]);

const IMMEDIATE_CHAT_FOLLOW_UP = /^(?:actually[, ]+)?(?:explain|say|phrase|rewrite|make)\s+(?:it|that|this)\b|^why\s+(?:that|it|this|one)\b|^(?:shorter|longer|again|continue|go on)\b/i;

function chatContextTerms(value = "") {
  return new Set((sanitizeMemoryText(value).toLowerCase().match(/[a-z0-9]{4,}/g) || [])
    .filter((term) => !CHAT_CONTEXT_STOP_WORDS.has(term))
    .map((term) => /^confirm(?:ed|ing|ation|ations)?$/.test(term) ? "confirm" : term));
}

/* Recent chat is temporary working context, never durable memory. Keep the
   packet small, workspace-scoped, redacted, and oldest-first. A named return
   may replace four generic recent turns with the matching older thread and
   its nearby corrections, but no request can receive more than ten turns. */
export function recentChatTurns(limit = 8, userRequest = "") {
  const boundedLimit = Math.min(Math.max(Number(limit) || 8, 1), 10);
  const history = pruneChatHistory(visible(store.state.chatHistory || []));
  const immediateFollowUp = IMMEDIATE_CHAT_FOLLOW_UP.test(String(userRequest || "").trim());
  const recentCount = userRequest
    ? Math.min(immediateFollowUp ? 1 : 6, boundedLimit)
    : boundedLimit;
  const selected = new Set(Array.from(
    { length: Math.min(history.length, recentCount) },
    (_, index) => index,
  ));
  const requestTerms = chatContextTerms(userRequest);

  if (requestTerms.size && selected.size < boundedLimit) {
    for (let index = selected.size; index < history.length && selected.size < boundedLimit; index += 1) {
      const entryTerms = chatContextTerms(`${history[index].prompt} ${history[index].reply}`);
      if (![...requestTerms].some((term) => entryTerms.has(term))) continue;
      // History is newest-first. Include the named turn, the turn immediately
      // before it, and up to two newer corrections or transformations.
      for (const nearby of [index + 1, index, index - 1, index - 2]) {
        if (nearby >= 0 && nearby < history.length && selected.size < boundedLimit) selected.add(nearby);
      }
    }
  }

  return [...selected]
    .sort((a, b) => b - a)
    .map((index) => history[index])
    .map((entry) => ({
      user: sanitizeMemoryText(entry.prompt).slice(0, 420),
      assistant: entry.reply === FAILED_HISTORY_REPLY
        ? "No usable assistant answer was produced for this turn."
        : sanitizeMemoryText(entry.reply).slice(0, 520),
    }))
    .filter((entry) => entry.user && entry.assistant);
}

/* ---------------- derived: money ---------------- */
export function moneyView() {
  const props = visible(store.state.proposals);
  const open = props.filter((p) => ["draft", "sent-ready", "sent"].includes(p.status));
  const won = props.filter((p) => p.status === "won");
  const lost = props.filter((p) => p.status === "lost");
  const pipeline = open.reduce((s, p) => s + p.price, 0);
  const wonValue = won.reduce((s, p) => s + p.price, 0);
  const retainerMonthly = props.filter((p) => p.retainer && p.status !== "lost")
    .reduce((s, p) => s + (RETAINERS.find((r) => r.id === p.retainer)?.price || 0), 0);
  const finance = ensureFinance();
  const transactions = visible(finance.transactions)
    .slice()
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime() || String(b.createdAt).localeCompare(String(a.createdAt)));
  const accounts = visible(finance.accounts);
  const cashIn = transactions.filter((tx) => tx.amount > 0).reduce((sum, tx) => sum + tx.amount, 0);
  const cashOut = transactions.filter((tx) => tx.amount < 0).reduce((sum, tx) => sum + Math.abs(tx.amount), 0);
  const netCash = cashIn - cashOut;
  const ledgerBalance = transactions.reduce((sum, tx) => sum + tx.amount, 0);
  const uncategorizedCount = transactions.filter((tx) => !tx.category || tx.category === "Uncategorized").length;
  const connectedAccounts = accounts.filter((account) => account.status === "connected");
  const ws = currentWs();
  const connectors = FINANCE_CONNECTORS.map((definition) => ({
    ...definition,
    ...(finance.connectors.find((connector) => connector.ws === ws && connector.id === definition.id) || {}),
    ws,
  }));
  const readySources = connectors.filter((connector) => connector.status === "ready" || connector.status === "connected").length;
  return {
    open,
    won,
    lost,
    pipeline,
    wonValue,
    retainerMonthly,
    transactions,
    accounts,
    connectors,
    cashIn,
    cashOut,
    netCash,
    ledgerBalance,
    uncategorizedCount,
    connectedAccounts,
    readySources,
    latestTransaction: transactions[0] || null,
    opportunity: { open, won, lost, pipeline, wonValue, retainerMonthly },
  };
}

/* ---------------- derived: today's plan ---------------- */
export function todaysPlan() {
  const items = [];
  visible(store.state.approvals).filter((a) => a.status === "pending")
    .forEach((a) => items.push({ id: `approval:${a.id}`, recordId: a.id, icon: "◈", text: a.title, detail: a.detail || "Owner decision required before external work continues.", kind: "approval", open: "approvals", aiAction: "prepare", manualAction: "review", approvalRequired: true }));
  visible(store.state.leads).filter((l) => ["new", "follow-up"].includes(l.status) && daysUntil(l.due) <= 0)
    .forEach((l) => items.push({ id: `lead:${l.id}`, recordId: l.id, icon: "▸", text: `${l.next} — ${l.name}`, detail: "Phantom can prepare the next touch; sending remains approval-gated.", kind: "lead", open: "leads", aiAction: "handle", manualAction: "follow-up-done", approvalRequired: true }));
  visible(store.state.proposals).filter((p) => p.status === "sent-ready")
    .forEach((p) => items.push({ id: `proposal:${p.id}`, recordId: p.id, icon: "▸", text: `Proposal send-ready: ${p.client}`, detail: "Phantom can run a final review; the owner still controls sending.", kind: "proposal", open: "proposals", aiAction: "prepare", manualAction: "review", approvalRequired: true }));
  visible(store.state.tasks || []).filter((t) => ["new", "working"].includes(t.status || "new"))
    .forEach((t) => items.push({ id: `task:${t.id}`, recordId: t.id, icon: "▸", text: `Task ready: ${t.title}`, detail: t.notes || "Internal work ready for completion.", kind: "task", open: "workforce", aiAction: "handle", manualAction: "done", approvalRequired: false }));
  visible(store.state.security).forEach((s) => {
    if (daysUntil(s.rotationDue) <= 30) items.push({ id: `security:${s.id}`, recordId: s.id, icon: "⚠", text: `Password rotation window closes in ${daysUntil(s.rotationDue)} days`, detail: "Phantom can inspect and prepare the safest remediation; credentials still require the authorized owner.", kind: "security", open: "riskwatch", aiAction: "prepare", manualAction: "review", approvalRequired: true });
  });
  return items.slice(0, 7);
}

/* ---------------- approvals ---------------- */
/* opts.changesRequested keeps the underlying record untouched (it's not a
   final decision — the worker/automation that prepared it should redo the
   work) and routes the item to a distinct "changes requested" status
   instead of approved/declined, carrying the owner's notes with it. */
export function resolveApproval(id, approved, opts = {}) {
  const a = visible(store.state.approvals).find((x) => x.id === id);
  if (!a || a.status !== "pending") return;
  const { changesRequested = false, notes = "" } = opts;
  a.status = changesRequested ? "changes-requested" : (approved ? "approved" : "declined");
  a.resolvedAt = new Date().toISOString();
  a.ownerNotes = notes || "";
  a.decision = changesRequested ? (approved ? "approve-with-changes" : "disapprove-with-changes") : (approved ? "approve" : "disapprove");
  if (approved && !changesRequested) {
    if (a.type === "publish-review") { const r = store.state.reviews.find((x) => x.ws === a.ws && x.id === a.ref); if (r) r.status = "published-ready"; }
    if (a.type === "send-message") {
      const message = store.state.communications.find((x) => x.ws === a.ws && (x.id === a.communicationId || x.id === a.ref));
      const leadId = message?.leadId || a.ref;
      const l = store.state.leads.find((x) => x.ws === a.ws && x.id === leadId);
      if (message) { message.status = "send-ready"; message.updatedAt = new Date().toISOString(); }
      if (l) { l.status = "follow-up"; l.next = "Message approved - send-ready in Comms"; }
    }
    if (a.type === "publish-page") { const s = store.state.sites.find((x) => x.ws === a.ws && x.id === a.ref); if (s) s.status = "approved-to-publish"; }
    if (a.type === "media-generation") { const m = store.state.media.find((x) => x.ws === a.ws && x.id === a.ref); if (m) m.status = "generation-approved"; }
    if (a.type === "booking") { const b = store.state.bookings.find((x) => x.ws === a.ws && x.id === a.ref); if (b) b.status = "approved"; }
    if (a.type === "automation") {
      const agent = store.state.agents.find((x) => x.ws === a.ws && x.id === a.ref);
      if (agent) { agent.status = "active"; agent.updatedAt = new Date().toISOString(); }
    }
  } else if (!approved && !changesRequested && a.type === "automation") {
    const agent = store.state.agents.find((x) => x.ws === a.ws && x.id === a.ref);
    if (agent) { agent.status = "blocked"; agent.updatedAt = new Date().toISOString(); }
  }
  const verb = changesRequested ? `requested changes on (${approved ? "approve" : "disapprove"} path)` : (approved ? "approved" : "declined");
  pushActivity("Command Router", `${verb}: ${a.title}${notes ? ` — "${notes.slice(0, 80)}"` : ""}`, a.ws);
  store.save();
}

export const STATUS_LABEL = {
  "new": "New", "follow-up": "Follow-up", "proposal": "Proposal out", "won": "Won", "lost": "Lost",
  "draft": "Draft", "sent-ready": "Send-ready", "sent": "Sent", "approved": "Approved",
  "brief-ready": "Pending", "generation-approved": "Pending", "generated": "Generated", "delivered": "Generated",
  "publish-ready": "Publish-ready", "approved-to-publish": "Approved to publish", "published-ready": "Published-ready",
  "received": "Received", "pending": "Pending", "declined": "Declined", "changes-requested": "Changes requested", "not-wired": "Not wired", "invoice-ready": "Invoice-ready",
  "watching": "Watching", "online": "Online", "indexed": "Indexed", "scaffolded": "Scaffolded", "ready": "Ready", "enforcing": "Enforcing", "contained": "Contained", "routed": "Routed",
  "active": "Active", "standby": "Standby", "sandbox": "Sandbox", "gated": "Gated",
  "setup-ready": "Setup ready", "available": "Available", "planning": "Planning", "owner-controlled": "Owner-controlled",
  "cataloged": "Cataloged", "server-only": "Server-only", "approval-gated": "Approval-gated",
  "not-scheduled": "Not scheduled",
};
export const statusLabel = (s) => STATUS_LABEL[s] || operationStatusMeta(s).label;

/* ============================ Phantom Loop ============================
   Phantom Loop is a CHAT-ROUTING preference, not a task/plan/build system:
   "route this reply through another model, then bring the answer back."
   It lives entirely as configuration/state — enabling it never creates a
   task, packet, approval item, or Site Studio action on its own. */
const PHANTOM_LOOP_KEY = "pf.phantomloop.v1";
/* Real backend routing keys (id, models) stay stable — they're sent to the
   phantom-ai/chat route as-is. Display names are generic on purpose: the
   real vendor/model identity only ever surfaces on the owner-only Developer
   page, never in Settings, chat, or any other admin/employee-visible text. */
export const LOOP_PROVIDERS = [
  { id: "openai", name: "OpenAI", models: ["gpt-4o", "gpt-4o-mini", "o3"] },
  { id: "chatgpt", name: "ChatGPT Plus Bridge", models: ["chatgpt-instant", "chatgpt-standard", "chatgpt-deep"] },
  { id: "claude", name: "Claude", models: ["claude-sonnet-5", "claude-opus-4-8", "claude-haiku-4-5"] },
  { id: "glm", name: "OpenRouter", models: ["glm-5", "openrouter-auto"] },
  { id: "local", name: "Local", models: ["llama3", "mistral", "custom-local"] },
  { id: "custom", name: "Custom endpoint", models: ["custom"] },
];
export function loopProviderName(id) {
  return LOOP_PROVIDERS.find((p) => p.id === id)?.name || id;
}
const MODEL_DISPLAY_LABELS = {
  "gpt-4o": "Fast", "gpt-4o-mini": "Lightweight", "o3": "Deep reasoning",
  "chatgpt-instant": "Instant", "chatgpt-standard": "Standard", "chatgpt-deep": "Deep",
  "claude-sonnet-5": "Balanced", "claude-opus-4-8": "Deep", "claude-haiku-4-5": "Fast",
  "glm-5": "Standard", "openrouter-auto": "Auto-routed",
  "claude-cli": "Claude default", "claude-sonnet": "Sonnet", "claude-opus": "Opus",
  "default": "Account default", "sonnet": "Sonnet", "opus": "Opus",
  "private-default": "Codex default", "private-high": "Codex high reasoning", "private-fast": "Codex fast",
  "gpt-5.5": "GPT-5.5", "gpt-5.6-sol": "GPT-5.6 Codex", "gpt-5.5-instant": "GPT-5.5 Instant",
  "openrouter/auto": "Auto Router", "openrouter/free": "Free Router",
  "z-ai/glm-5.3": "GLM 5.3", "z-ai/glm-5.2": "GLM 5.2 (legacy)", "kimi-k3-hf": "Kimi K3 — Hugging Face Direct", "kimi-k3-hf:latest": "Kimi K3 — Hugging Face Direct", "local-auto": "Auto-detect Ollama", "local-ollama": "Ollama auto", "local-glm": "Local GLM",
  "llama3": "Fast", "mistral": "Balanced", "custom-local": "Custom",
  "custom": "Custom",
};
export const modelDisplayLabel = (id) => MODEL_DISPLAY_LABELS[id] || id;

/* ============================ Phantom Lane Targets ============================
   Legacy owner diagnostic aliases. The server-backed organization AI runtime
   is authoritative for live prompt routing. */
const PHANTOM_LANE_KEY = "pf.phantomlanes.v1";
export const PHANTOM_LANES = [
  { id: "claude", name: "Phantom Reasoning", role: "Strategy, copy, review", defaultTarget: "claude_cli" },
  { id: "private", name: "Phantom Code", role: "Code, repo work, implementation", defaultTarget: "private" },
  { id: "chatgpt", name: "Phantom ChatGPT", role: "Fast thinking, answers, Hermes handoff", defaultTarget: "chatgpt_bridge" },
  { id: "openrouter", name: "Phantom Router", role: "Flexible cloud routing", defaultTarget: "glm_5_2" },
  { id: "local", name: "Phantom Local", role: "Private/local-first work", defaultTarget: "local_ollama" },
];
export const PHANTOM_LANE_TARGETS = [
  { id: "claude_cli", name: "Claude CLI", provider: "phantom", models: ["claude-cli", "claude-sonnet", "claude-opus"] },
  { id: "private", name: "Codex CLI (legacy alias)", provider: "phantom", models: ["private-default", "private-high", "private-fast"] },
  { id: "chatgpt_bridge", name: "ChatGPT Assist Bridge", provider: "chatgpt_plus", models: ["chatgpt-instant", "chatgpt-standard", "chatgpt-deep"] },
  { id: "glm_5_2", name: "GLM / OpenRouter Route", provider: "openrouter_glm", models: ["z-ai/glm-5.3", "z-ai/glm-5.2", "openrouter-auto", "local-glm"] },
  { id: "local_ollama", name: "Ollama / Local PC", provider: "local_ollama", models: ["local-auto"], allowCustomModel: true },
];
export function phantomLaneTargetName(id) {
  return PHANTOM_LANE_TARGETS.find((target) => target.id === id)?.name || id;
}
function normalizePhantomLaneConfig(input = {}) {
  const saved = input && typeof input === "object" ? input : {};
  const lanes = {};
  for (const lane of PHANTOM_LANES) {
    const existing = saved.lanes?.[lane.id] || {};
    const target = PHANTOM_LANE_TARGETS.some((item) => item.id === existing.target) ? existing.target : lane.defaultTarget;
    const targetDef = PHANTOM_LANE_TARGETS.find((item) => item.id === target) || PHANTOM_LANE_TARGETS[0];
    const model = targetDef.models.includes(existing.model) || (targetDef.allowCustomModel && typeof existing.model === "string" && existing.model.trim())
      ? existing.model
      : targetDef.models[0];
    lanes[lane.id] = { target, model };
  }
  return { lanes, updatedAt: saved.updatedAt || null };
}
export function loadPhantomLaneConfig() {
  try {
    return normalizePhantomLaneConfig(JSON.parse(workspaceStorageGetItem(PHANTOM_LANE_KEY) || "{}"));
  } catch {
    return normalizePhantomLaneConfig({});
  }
}
export function savePhantomLaneConfig(next) {
  const normalized = normalizePhantomLaneConfig({ ...(next || {}), updatedAt: new Date().toISOString() });
  workspaceStorageSetItem(PHANTOM_LANE_KEY, JSON.stringify(normalized));
  return normalized;
}
export function getPhantomLaneTarget(laneId) {
  const cfg = loadPhantomLaneConfig();
  const lane = PHANTOM_LANES.find((item) => item.id === laneId) || PHANTOM_LANES[0];
  const selected = cfg.lanes[lane.id] || { target: lane.defaultTarget };
  return PHANTOM_LANE_TARGETS.find((target) => target.id === selected.target) || PHANTOM_LANE_TARGETS[0];
}
export const PHANTOM_LOOP_DEFAULTS = Object.freeze({
  enabled: false,
  targetProvider: "openai",
  targetModel: "gpt-4o",
  depth: "one_pass",           // one_pass | two_pass | auto
  approvalMode: "safe_auto",   // safe_auto | ask_external | manual
  maxCostPerResponse: null,
  advanced: {
    allowedProviders: ["openai", "claude", "glm", "local", "custom"],
    routingMode: "phantom_to_external_to_phantom",
    maxPasses: 2,
    timeoutMs: 20000,
    sharePrivateContext: false,
    allowToolCalls: false,
    proofLogging: true,
  },
});
export function loadPhantomLoop() {
  try {
    const saved = JSON.parse(workspaceStorageGetItem(PHANTOM_LOOP_KEY) || "{}");
    return {
      ...PHANTOM_LOOP_DEFAULTS,
      ...saved,
      advanced: { ...PHANTOM_LOOP_DEFAULTS.advanced, ...(saved.advanced || {}) },
    };
  } catch {
    return { ...PHANTOM_LOOP_DEFAULTS };
  }
}
export function savePhantomLoop(next) {
  workspaceStorageSetItem(PHANTOM_LOOP_KEY, JSON.stringify(next));
  return next;
}
