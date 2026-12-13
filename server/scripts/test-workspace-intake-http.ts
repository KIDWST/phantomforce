import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { registerWorkspaceIntakeRoutes } from "../src/business-workspaces/workspace-intake-routes.js";
import { createWorkspaceIntakeProjections } from "../src/business-workspaces/workspace-intake-projections.js";
import { workspaceIntakeDocumentPath } from "../src/business-workspaces/workspace-intake-store.js";
import { registerOperationsInboxRoutes } from "../src/business-workspaces/operations-inbox-routes.js";
import { listOperationsInboxCategories } from "../src/business-workspaces/operations-inbox.js";
import { registerAnalyticsSourceRoutes } from "../src/business-workspaces/analytics-source-routes.js";
const temporary = await mkdtemp(join(tmpdir(), "pf-workspace-intake-http-")), root = join(temporary, "intake"), inboxRoot = join(temporary, "inbox"), analyticsRoot = join(temporary, "analytics"),
  A = "hot-flash-docs", B = "gridiron-queens", C = "fixture-future-studio", studio = "fixture-project-studio", sessionId = "fixture-intake-session-123456789", userId = "fixture-owner", origin = "https://app.phantomforce.online", app = Fastify();
let clock = Date.parse("2026-11-29T20:00:00Z"), checks = 0, role = "owner", paid = true, membership = true, providerCalls = 0, sessionReads = 0, loseAfter = Infinity;
const now = () => clock, equal = (actual: unknown, expected: unknown, message = "") => { assert.deepEqual(actual, expected, message); checks++; }, check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
function session(): AccessSession { return { id: "db:" + sessionId, authSessionId: sessionId, userId, label: "Fixture", role: "client", canManageAccess: false, subscriptionActive: paid,
  orgId: A, memberships: membership ? [A, B, C, studio].map(orgId => ({ orgId, orgName: orgId, role })) : [] } as AccessSession; }
const loadCurrentSession = async (id: string) => { sessionReads++; if (sessionReads >= loseAfter) role = "member"; return id === sessionId ? session() : undefined; };
const authorize = (request: { headers: Record<string, unknown> }, reply: { code: (code: number) => { send: (value: unknown) => unknown } }) => {
  if (request.headers["x-test-auth"] === "db") return session(); if (request.headers["x-test-auth"] === "legacy") return { ...session(), id: "legacy-api-key" };
  reply.code(401).send({ ok: false }); return undefined;
};
registerWorkspaceIntakeRoutes(app, { root, now, authorize, loadCurrentSession, canWrite: () => paid });
const projections = createWorkspaceIntakeProjections({ root, now, loadCurrentSession, categories: tenant => listOperationsInboxCategories(tenant, { root: inboxRoot }) });
const source = { id: "website", label: "Existing website", available: true, connectionState: "connected", analyticsState: "not_applicable" as const, inboxState: "ready" as const, detail: "Fixture local source" };
registerOperationsInboxRoutes(app, { root: inboxRoot, now, authorize, canWrite: () => paid, loadCurrentSession, sources: [source], projectors: [{ source, load: async () => [{ sourceId: "website-existing", kind: "inquiry", title: "Existing source item", body: "Existing website body", author: "Local visitor", occurredAt: new Date(clock).toISOString() }] }], ephemeralFactory: projections.inboxFactory });
registerAnalyticsSourceRoutes(app, { root: analyticsRoot, now, authorize, canWrite: () => paid, loadCurrentSession, businessRecords: async () => [], additionalAdaptersFactory: projections.analyticsAdaptersFactory });
const settings = "/api/business-workspaces/intake", inbox = "/api/business-workspaces/inbox", analytics = "/api/business-workspaces/analytics/sources";
const request = (method: "GET" | "POST" | "PATCH", url: string, payload?: object, tenantId = A, auth = "db", requestOrigin = origin, extra: Record<string, string> = {}) => app.inject({ method, url,
  headers: { "x-phantomforce-business": tenantId, "x-test-auth": auth, ...(method === "GET" ? {} : { origin: requestOrigin }), ...extra }, ...(payload ? { payload } : {}) });
const body = (key: string = randomUUID()) => ({ idempotencyKey: key, kind: "question", name: "Fixture visitor", email: "private-intake@example.test", message: "PRIVATE_INTAKE_HTTP_BODY", startedAt: clock - 2000, website: "" });
async function genericFilesStayPrivate() { for (const directory of [inboxRoot, analyticsRoot]) for (const name of await readdir(directory).catch(() => [])) { const value = await readFile(join(directory, name), "utf8"); check(!value.includes("PRIVATE_INTAKE") && !value.includes("private-intake@example.test"), "Generic Inbox/Analytics files contain no hosted body/contact/triage copies"); } }
const originalFetch = globalThis.fetch; globalThis.fetch = (async () => { providerCalls++; throw new Error("Forbidden provider read"); }) as typeof fetch;
try {
  await app.ready(); equal((await request("GET", settings, undefined, A, "none")).statusCode, 401); equal((await request("GET", settings, undefined, A, "legacy")).statusCode, 403);
  const initial = await request("GET", settings); equal(initial.statusCode, 200, initial.body); equal(initial.json().form, null); equal((await request("POST", settings, { expectedVersion: 0, idempotencyKey: "http-create-key" }, A, "db", "https://attacker.test")).statusCode, 403);
  let response = await request("POST", settings, { expectedVersion: 0, idempotencyKey: "http-create-key" }); equal(response.statusCode, 201); let form = response.json().form;
  equal((await request("POST", settings, { expectedVersion: 0, idempotencyKey: "http-create-key" })).statusCode, 200);
  equal((await request("POST", settings, { expectedVersion: 0, idempotencyKey: "http-create-key", preset: "studio-brief" })).statusCode, 409,
    "Ordinary create receipts cannot be replayed as a preset");
  const publicPath = `/api/public/workspace-intake/${A}/${form.formId}`;
  equal((await request("GET", publicPath, undefined, A, "none")).statusCode, 404);
  response = await request("PATCH", settings, { expectedVersion: form.version, enabled: true, title: "Listener questions", intro: "Private questions and feedback" }); equal(response.statusCode, 200); form = response.json().form;
  equal((await request("PATCH", settings, { expectedVersion: 1, enabled: false })).statusCode, 409);
  equal((await request("PATCH", settings, { expectedVersion: form.version, formId: "A".repeat(43), enabled: true })).statusCode, 400);
  response = await request("GET", publicPath, undefined, A, "none"); equal(response.statusCode, 200); check(!JSON.stringify(response.json()).includes("tenant_id") && !JSON.stringify(response.json()).includes("submissionCount"), "Public rendering exposes only public form metadata");
  response = await request("POST", settings, { expectedVersion: 0, idempotencyKey: "generic-brand-create-key" }, C); equal(response.statusCode, 201, "A real current DB manager may configure a brand outside the initial static profiles");
  const genericForm = response.json().form; equal(genericForm.title, C); equal((await request("PATCH", settings, { expectedVersion: 1, title: "Future studio", enabled: true }, C)).statusCode, 200);
  const genericPath = `/api/public/workspace-intake/${C}/${genericForm.formId}`;
  equal((await request("GET", genericPath, undefined, C, "none")).statusCode, 200); equal((await request("POST", genericPath + "/submissions", { ...body(), kind: "concern" }, C, "none")).statusCode, 201);
  equal((await request("GET", genericPath.replace(C, "fixture-unowned-studio"), undefined, C, "none")).statusCode, 404);
  equal((await request("GET", genericPath.replace(C, A), undefined, A, "none")).statusCode, 404, "The random form ID cannot be routed into another workspace");
  equal((await request("POST", settings, { expectedVersion: 0, idempotencyKey: "unowned-brand-key" }, "fixture-unowned-studio")).statusCode, 403);

  const studioCreate = { expectedVersion: 0, idempotencyKey: "studio-brief-create-key", preset: "studio-brief" };
  equal((await request("POST", settings, { ...studioCreate, preset: "other" }, studio)).statusCode, 400);
  response = await request("POST", settings, studioCreate, studio);
  equal(response.statusCode, 201);
  const studioForm = response.json().form;
  equal([studioForm.title, studioForm.preset, studioForm.enabled, studioForm.allowedKinds], ["Project brief", "studio-brief", false, ["question"]]);
  check(["project", "deliverables", "timing", "next decision"].every(field => studioForm.intro.includes(field)), "Studio form asks for the essentials of a project brief");
  const studioPath = `/api/public/workspace-intake/${studio}/${studioForm.formId}`;
  equal((await request("GET", studioPath, undefined, studio, "none")).statusCode, 404);
  equal((await request("POST", studioPath + "/submissions", body(), studio, "none")).statusCode, 404);
  response = await request("POST", settings, studioCreate, studio);
  equal([response.statusCode, response.json().form.formId], [200, studioForm.formId]);
  equal((await request("POST", settings, { expectedVersion: 0, idempotencyKey: studioCreate.idempotencyKey }, studio)).statusCode, 409,
    "Preset create receipts cannot be replayed as an ordinary form");
  equal((await request("PATCH", settings, { expectedVersion: 1, preset: "studio-brief", enabled: true }, studio)).statusCode, 400);
  equal((await request("PATCH", settings, { expectedVersion: 1, enabled: true }, studio)).statusCode, 200);
  response = await request("GET", studioPath, undefined, studio, "none");
  equal(response.statusCode, 200);
  equal(response.json().form, { title: studioForm.title, intro: studioForm.intro, preset: "studio-brief", allowedKinds: ["question"],
    messageMaxLength: studioForm.messageMaxLength, privacy: studioForm.privacy });
  const studioDocument = workspaceIntakeDocumentPath(studio, root), beforeWrongKinds = await readFile(studioDocument);
  for (const kind of ["review", "concern"]) {
    equal((await request("POST", studioPath + "/submissions", { ...body(), kind }, studio, "none")).statusCode, 400);
  }
  equal(await readFile(studioDocument), beforeWrongKinds, "Invalid kinds cannot create a private item or durable receipt");
  const brief = { ...body(), message: "PRIVATE_INTAKE Studio portrait session, eight portraits, next Friday, select location." };
  response = await request("POST", studioPath + "/submissions", brief, studio, "none");
  equal(response.statusCode, 201);
  const briefReceipt = response.json().receiptId;
  const studioItems = (await request("GET", inbox, undefined, studio)).json().items.filter((row: { source: string }) => row.source === "hosted-intake");
  equal(studioItems.map((row: { kind: string; categoryId: string }) => [row.kind, row.categoryId]), [["question", "questions"]],
    "Studio briefs keep the canonical private inquiry subtype");
  equal((await request("POST", studioPath + "/submissions", { ...brief, kind: "review" }, studio, "none")).statusCode, 409);
  equal((await request("PATCH", settings, { expectedVersion: 2, enabled: false }, studio)).statusCode, 200);
  response = await request("POST", studioPath + "/submissions", brief, studio, "none");
  equal([response.statusCode, response.json().receiptId], [200, briefReceipt], "A paused preset form still recovers its committed receipt");

  const beforeHoneypot = await readFile(workspaceIntakeDocumentPath(A, root)); response = await request("POST", publicPath + "/submissions", { ...body(), website: "filled trap" }, A, "none");
  equal([response.statusCode, response.json().received, response.json().receiptId], [202, false, undefined]); check((await readFile(workspaceIntakeDocumentPath(A, root))).equals(beforeHoneypot), "Honeypot returns no fabricated durable receipt or stored item");
  equal((await request("POST", publicPath + "/submissions", body(), A, "none", "https://attacker.test")).statusCode, 403);
  equal((await request("POST", publicPath + "/submissions", body(), A, "none", origin, { "sec-fetch-site": "cross-site" })).statusCode, 403);
  for (const extra of [{ tenant_id: B }, { tenantId: B }, { source: "manual" }, { status: "resolved" }, { quoteConsent: true }]) equal((await request("POST", publicPath + "/submissions", { ...body(), ...extra }, A, "none")).statusCode, 400);
  const first = body("http-submission-retry-key"); response = await request("POST", publicPath + "/submissions", first, A, "none"); equal(response.statusCode, 201); const receipt = response.json();
  check(receipt.received && !receipt.quotePublished && /^[a-f0-9-]{36}$/u.test(receipt.receiptId), "Anonymous submit creates only a private unverified durable receipt");
  equal((await request("POST", publicPath + "/submissions", first, A, "none")).json().receiptId, receipt.receiptId);
  equal((await request("POST", publicPath + "/submissions", { ...first, message: "changed" }, A, "none")).statusCode, 409);
  equal((await request("POST", publicPath.replace(A, B) + "/submissions", body(), B, "none")).statusCode, 404);
  let view = (await request("GET", inbox)).json(); const hosted = view.items.find((row: { source: string }) => row.source === "hosted-intake"); check(hosted && hosted.kind === "question" && hosted.categoryId === "questions", "Canonical submission projects into its existing Inbox category");
  check(view.items.some((row: { source: string }) => row.source === "website"), "Other source projections stay available");
  equal((await request("GET", inbox, undefined, B)).json().items.filter((row: { source: string }) => row.source === "hosted-intake").length, 0);
  equal((await request("GET", inbox, undefined, A, "legacy")).json().items.filter((row: { source: string }) => row.source === "hosted-intake").length, 0);
  equal((await request("POST", inbox + "/sync", {})).statusCode, 200); await genericFilesStayPrivate();
  response = await request("POST", inbox + "/items", { title: "Manual note", body: "User-authored local note", idempotencyKey: "manual-intake-fixture" }); equal(response.statusCode, 201); const manual = response.json().item;
  const category = (await request("POST", inbox + "/categories", { name: "Listener follow-up" })).json().category;
  response = await request("PATCH", inbox + "/items/" + hosted.id, { expectedVersion: hosted.version, status: "open", categoryId: category.id, notes: "PRIVATE_INTAKE_TRIAGE_NOTE" }); equal(response.statusCode, 200); equal(response.json().item.version, hosted.version + 1); await genericFilesStayPrivate();
  equal((await request("PATCH", inbox + "/items/" + hosted.id, { expectedVersion: hosted.version, status: "resolved" })).statusCode, 409);
  equal((await request("PATCH", inbox + "/items/" + hosted.id, { expectedVersion: 2, message: "tampered original" })).statusCode, 400);
  response = await request("GET", analytics); const candidate = response.json().candidates.find((row: { label: string }) => row.label === "Hosted intake · Questions"); check(Boolean(candidate), "Fixed typed source catalog exposes saved-submission counts");
  response = await request("POST", analytics, { kind: "linked", candidateId: candidate.id, label: candidate.label, idempotencyKey: "intake-chart-fixture" }); equal(response.statusCode, 201); const chart = response.json().source;
  equal(chart.points, []); const linked = (await request("GET", analytics)).json().sources.find((row: { id: string }) => row.id === chart.id); equal(linked.points.map((row: { value: number }) => row.value), [1]); await genericFilesStayPrivate();
  role = "member"; equal((await request("GET", settings)).statusCode, 403); equal((await request("GET", inbox)).json().items.filter((row: { source: string }) => row.source === "hosted-intake").length, 0); role = "owner";
  loseAfter = sessionReads + 3; response = await request("GET", settings); equal(response.statusCode, 403, "Fresh role loss during private return suppresses configuration"); loseAfter = Infinity; role = "owner";
  membership = false; equal((await request("GET", settings)).statusCode, 403); membership = true;
  paid = false; equal((await request("PATCH", settings, { expectedVersion: form.version, enabled: false })).statusCode, 403); equal((await request("GET", settings)).json().canManage, false); paid = true;
  response = await request("PATCH", settings, { expectedVersion: form.version, enabled: false }); form = response.json().form;
  equal((await request("POST", publicPath + "/submissions", body(), A, "none")).statusCode, 404);
  equal((await request("POST", publicPath + "/submissions", first, A, "none")).json().receiptId, receipt.receiptId, "A paused form still recovers an exact previously committed receipt");
  response = await request("PATCH", settings, { expectedVersion: form.version, enabled: true }); form = response.json().form;
  clock += 3600_001;
  for (let count = 0; count < 30; count++) equal((await request("POST", publicPath + "/submissions", body("rate-fixture-key-" + count), A, "none", origin, { "x-forwarded-for": "198.51.100." + count })).statusCode, 201);
  response = await request("POST", publicPath + "/submissions", body("rate-fixture-over-limit"), A, "none", origin, { "x-forwarded-for": "203.0.113.9" }); equal(response.statusCode, 429); check(Number(response.headers["retry-after"]) > 0, "Spoofed forwarding headers do not evade the observed-peer budget");
  const saved = await readFile(workspaceIntakeDocumentPath(A, root)); await writeFile(workspaceIntakeDocumentPath(A, root), "unreadable-private-fixture");
  view = (await request("GET", inbox)).json(); check(view.items.some((row: { id: string }) => row.id === manual.id) && view.items.some((row: { source: string }) => row.source === "website"), "Corrupt intake never erases manual or existing website rows");
  equal(view.sources.find((row: { id: string }) => row.id === "hosted-intake").inboxState, "error");
  response = await request("GET", publicPath, undefined, A, "none"); equal(response.statusCode, 503); check(!response.body.includes(root) && !response.body.includes("unreadable-private-fixture"), "Storage failures expose no private paths or contents");
  equal(await readFile(workspaceIntakeDocumentPath(A, root), "utf8"), "unreadable-private-fixture"); await writeFile(workspaceIntakeDocumentPath(A, root), saved); await genericFilesStayPrivate();
  clock += 3600_001; const randomPostStatuses: number[] = [];
  for (let index = 0; index < 120; index++) randomPostStatuses.push((await request("POST", `/api/public/workspace-intake/${A}/${String(index).padStart(43, "P")}/submissions`, body(), A, "none", origin, { "x-forwarded-for": "198.51.100." + index })).statusCode);
  check(randomPostStatuses.every(status => status === 404), "Random unknown form tuples never initialize data or enter new-submission buckets");
  equal((await request("POST", publicPath + "/submissions", body(), A, "none")).statusCode, 429, "Random form IDs cannot evade the global observed-peer attempt budget");
  clock += 600_001; const randomGetStatuses: number[] = [];
  for (let index = 0; index < 300; index++) randomGetStatuses.push((await request("GET", `/api/public/workspace-intake/${A}/${String(index).padStart(43, "V")}`, undefined, A, "none")).statusCode);
  check(randomGetStatuses.every(status => status === 404), "Unknown public metadata reads stay bounded and disclose no submissions");
  equal((await request("GET", publicPath, undefined, A, "none")).statusCode, 429, "Public metadata reads have their own observed-peer budget");
  equal(providerCalls, 0, "Public capture, Inbox sync/triage and Analytics never contact a provider");
  console.log(`Workspace intake HTTP/integration: ${checks} checks passed; anonymous capture isolated, no generic body copies/provider calls.`);
} finally { globalThis.fetch = originalFetch; await app.close(); await rm(temporary, { recursive: true, force: true }); }
