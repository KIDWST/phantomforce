import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import cors from "@fastify/cors";
import type { AccessSession } from "../src/access/session.js";
import { makePaywallPreHandler, requiresWrite } from "../src/access/paywall-guard.js";
import { registerChicagoShotsFeedbackRoutes, CHICAGOSHOTS_FEEDBACK_PATH } from "../src/business-workspaces/chicagoshots-feedback-routes.js";
import { createChicagoShotsFeedback, listChicagoShotsFeedback, CHICAGOSHOTS_QUOTE_POLICY_TEXT, CHICAGOSHOTS_QUOTE_POLICY_VERSION } from "../src/business-workspaces/chicagoshots-feedback-store.js";
import { projectChicagoShotsFeedbackForInbox } from "../src/business-workspaces/chicagoshots-feedback-inbox.js";
import { registerOperationsInboxRoutes } from "../src/business-workspaces/operations-inbox-routes.js";

const root = await mkdtemp(join(tmpdir(), "cs-private-feedback-")), file = join(root, "feedback.json");
let currentTime = Date.parse("2026-11-29T18:00:00.000Z");
const now = () => currentTime, tenant = "client-chicagoshots";
const input = (overrides: Record<string, unknown> = {}) => ({ idempotencyKey: randomUUID(), name: "Fixture visitor", projectType: "Wedding or milestone",
  message: "The delivery was late and I need help resolving it.", quoteConsent: false, startedAt: now() - 2000, website: "", ...overrides });
const owner: AccessSession = { id: "fixture-feedback-owner", role: "client", canManageAccess: false, subscriptionActive: true,
  orgId: tenant, orgRole: "owner", memberships: [{ orgId: tenant, orgName: "ChicagoShots", role: "owner" }, { orgId: "hot-flash-docs", orgName: "Hot Flash Docs", role: "owner" }] };
const resolveSession = (request: { headers: Record<string, unknown> }) => request.headers.authorization === "Bearer fixture-owner" ? owner : undefined;
const source = { id: "website-feedback", label: "Website feedback", available: true, connectionState: "connected", analyticsState: "not_applicable" as const,
  inboxState: "ready" as const, detail: "Private visitor-submitted feedback. No quote is published automatically." };
const app = Fastify();
await app.register(cors, { origin: ["https://chicagoshots.com", "https://www.chicagoshots.com"], allowedHeaders: ["Content-Type"] });
app.addHook("preHandler", makePaywallPreHandler(resolveSession));
registerChicagoShotsFeedbackRoutes(app, { file, now });
registerOperationsInboxRoutes(app, { root: join(root, "inbox"), projectors: [{ source, load: selectedTenant => projectChicagoShotsFeedbackForInbox(selectedTenant, file) }],
  authorize(request, reply) { const session = resolveSession(request); if (!session) reply.code(401).send({ ok: false }); return session; } });
await app.ready();
const headers = { origin: "https://chicagoshots.com", "content-type": "application/json" };
function submit(payload: unknown, extraHeaders: Record<string, string> = {}) { return app.inject({ method: "POST", url: CHICAGOSHOTS_FEEDBACK_PATH, headers: { ...headers, ...extraHeaders }, payload }); }
try {
  assert.equal(requiresWrite("POST", CHICAGOSHOTS_FEEDBACK_PATH), false);
  assert.equal(requiresWrite("POST", CHICAGOSHOTS_FEEDBACK_PATH + "/private"), true);
  assert.equal(requiresWrite("PATCH", CHICAGOSHOTS_FEEDBACK_PATH), true);
  const preflight = await app.inject({ method: "OPTIONS", url: CHICAGOSHOTS_FEEDBACK_PATH, headers: { ...headers, "access-control-request-method": "POST", "access-control-request-headers": "content-type" } });
  assert.equal(preflight.statusCode, 204); assert.equal(preflight.headers["access-control-allow-origin"], headers.origin);
  assert.equal((await app.inject({ method: "POST", url: CHICAGOSHOTS_FEEDBACK_PATH, payload: input() })).statusCode, 403);
  assert.equal((await submit(input(), { origin: "https://unrelated.example" })).statusCode, 403);
  assert.equal((await submit(input({ startedAt: now() - 1499 }))).statusCode, 400);
  assert.equal((await submit(input({ startedAt: now() + 1000 }))).statusCode, 400);
  assert.equal((await submit(input({ startedAt: now() - 86400001 }))).statusCode, 400);
  assert.equal((await submit(input({ name: " " }))).statusCode, 400);
  assert.equal((await submit(input({ message: " " }))).statusCode, 400);
  assert.equal((await submit(input({ quoteConsent: "true" }))).statusCode, 400);
  const missingConsent = input(); delete (missingConsent as Partial<typeof missingConsent>).quoteConsent;
  assert.equal((await submit(missingConsent)).statusCode, 400);
  for (const extra of [{ tenantId: "hot-flash-docs" }, { source: "google-reviews" }, { approved: true }, { publicationStatus: "published" }, { quotePolicyVersion: "client-policy" }]) {
    assert.equal((await submit(input(extra))).statusCode, 400);
  }
  assert.equal((await submit(input({ message: "x".repeat(1201) }))).statusCode, 400);
  assert.equal((await submit(JSON.stringify({ ...input(), message: "x".repeat(20000) }))).statusCode, 413);
  const honey = await submit(input({ website: "spam.example" })); assert.equal(honey.statusCode, 202);
  assert.equal(honey.json().feedbackId, undefined); assert.equal(honey.json().quotePublished, false);
  await assert.rejects(() => stat(file), (error: NodeJS.ErrnoException) => error.code === "ENOENT");

  const firstInput = input(); const accepted = await submit(firstInput); assert.equal(accepted.statusCode, 201);
  const receipt = accepted.json(); assert.equal(receipt.ok, true); assert.equal(receipt.received, true); assert.equal(receipt.quotePublished, false); assert.ok(typeof receipt.feedbackId === "string");
  assert.equal(accepted.headers["cache-control"], "no-store"); assert.equal(accepted.headers["access-control-allow-origin"], headers.origin);
  assert.deepEqual(Object.keys(receipt).sort(), ["ok", "received", "feedbackId", "quotePublished"].sort());
  const duplicate = await submit(firstInput); assert.equal(duplicate.statusCode, 200); assert.equal(duplicate.json().feedbackId, receipt.feedbackId);
  const concurrent = await Promise.all(Array.from({ length: 20 }, () => submit(firstInput)));
  assert.ok(concurrent.every(response => response.statusCode === 200 && response.json().feedbackId === receipt.feedbackId));
  assert.equal((await submit({ ...firstInput, message: "Changed text reusing an acknowledged key" })).statusCode, 409);
  assert.equal((await submit({ ...firstInput, quoteConsent: true })).statusCode, 409);
  const rows = await listChicagoShotsFeedback(2000, file); assert.equal(rows.length, 1);
  assert.equal(rows[0].message, firstInput.message); assert.equal(rows[0].tenantId, tenant); assert.equal(rows[0].publicationStatus, "private");
  assert.equal(rows[0].verification, "visitor_submitted"); assert.equal(rows[0].quoteConsent.allowed, false);
  assert.equal(rows[0].quoteConsent.policyText, CHICAGOSHOTS_QUOTE_POLICY_TEXT); assert.equal(rows[0].quoteConsent.policyVersion, CHICAGOSHOTS_QUOTE_POLICY_VERSION);
  assert.equal(rows[0].quoteConsent.recordedAt, new Date(now()).toISOString());
  assert.ok(!(await readFile(file, "utf8")).includes(firstInput.idempotencyKey));
  const permissionGranted = await submit(input({ quoteConsent: true, message: "The footage looked excellent." })); assert.equal(permissionGranted.statusCode, 201);
  assert.equal(permissionGranted.json().quotePublished, false);
  assert.equal((await listChicagoShotsFeedback(2000, file)).find(row => row.id === permissionGranted.json().feedbackId)?.publicationStatus, "private");

  assert.equal((await app.inject({ method: "GET", url: CHICAGOSHOTS_FEEDBACK_PATH })).statusCode, 404);
  const privateUrl = "/api/business-workspaces/inbox";
  assert.equal((await app.inject({ method: "GET", url: privateUrl })).statusCode, 401);
  const inboxHeaders = { authorization: "Bearer fixture-owner", "x-phantomforce-business": tenant };
  const inbox = (await app.inject({ method: "GET", url: privateUrl, headers: inboxHeaders })).json();
  assert.equal(inbox.items.length, 2); assert.ok(inbox.items.every((row: { categoryId: string; kind: string }) => row.kind === "review" && row.categoryId === "reviews"));
  const negative = inbox.items.find((row: { sourceId: string }) => row.sourceId === receipt.feedbackId);
  assert.ok(negative.body.includes(firstInput.message)); assert.ok(negative.body.includes("not granted")); assert.ok(negative.body.includes("not published"));
  assert.equal(negative.readOnlySource, true);
  const otherInbox = await app.inject({ method: "GET", url: privateUrl, headers: { ...inboxHeaders, "x-phantomforce-business": "hot-flash-docs" } });
  assert.equal(otherInbox.statusCode, 200); assert.equal(otherInbox.json().items.length, 0);
  const triage = await app.inject({ method: "PATCH", url: privateUrl + "/items/" + negative.id, headers: inboxHeaders,
    payload: { expectedVersion: negative.version, status: "open", notes: "Contact the client after verifying identity" } });
  assert.equal(triage.statusCode, 200); assert.equal((await listChicagoShotsFeedback(2000, file)).find(row => row.id === receipt.feedbackId)?.message, firstInput.message);
  const beforeCorrupt = await readFile(file, "utf8"); await writeFile(file, "{preserve corrupted feedback evidence");
  const failedRefresh = (await app.inject({ method: "GET", url: privateUrl, headers: inboxHeaders })).json();
  assert.ok(failedRefresh.items.some((row: { id: string }) => row.id === negative.id)); assert.equal(failedRefresh.sources[0].inboxState, "error");
  const storageFailure = await submit(input()); assert.equal(storageFailure.statusCode, 503); assert.equal(storageFailure.json().received, undefined);
  assert.equal(await readFile(file, "utf8"), "{preserve corrupted feedback evidence");
  const altered = JSON.parse(beforeCorrupt); altered.feedback[0].tenantId = "hot-flash-docs"; await writeFile(file, JSON.stringify(altered));
  await assert.rejects(() => listChicagoShotsFeedback(2000, file), /storage/);
  altered.feedback[0].tenantId = tenant; altered.feedback[0].quoteConsent.allowed = true; await writeFile(file, JSON.stringify(altered));
  await assert.rejects(() => listChicagoShotsFeedback(2000, file), /storage/);
  await writeFile(file, beforeCorrupt);

  const rateFile = join(root, "rate-budget.json"), rateApp = Fastify();
  registerChicagoShotsFeedbackRoutes(rateApp, { file: rateFile, now, maxNewPerHour: 2, maxAttemptsPerTenMinutes: 20 });
  const rateSend = (payload: unknown, forwarded = "203.0.113.1") => rateApp.inject({ method: "POST", url: CHICAGOSHOTS_FEEDBACK_PATH, headers: { ...headers, "x-forwarded-for": forwarded }, payload });
  const rateFirst = input(); assert.equal((await rateSend(rateFirst)).statusCode, 201); assert.equal((await rateSend(input())).statusCode, 201);
  const rateBlocked = await rateSend(input(), "203.0.113.200"); assert.equal(rateBlocked.statusCode, 429); assert.equal(rateBlocked.headers["retry-after"], "3600");
  assert.equal((await rateSend(rateFirst)).statusCode, 200); // Exact retries do not spend the new-submission budget.
  currentTime += 3600001; assert.equal((await rateSend(input())).statusCode, 201); await rateApp.close();
  const attemptsApp = Fastify(); registerChicagoShotsFeedbackRoutes(attemptsApp, { file: join(root, "attempts.json"), now, maxAttemptsPerTenMinutes: 2 });
  const attempt = () => attemptsApp.inject({ method: "POST", url: CHICAGOSHOTS_FEEDBACK_PATH, headers, payload: input({ website: "filled" }) });
  assert.equal((await attempt()).statusCode, 202); assert.equal((await attempt()).statusCode, 202);
  assert.equal((await attempt()).statusCode, 429); await attemptsApp.close();
  const peersApp = Fastify(); registerChicagoShotsFeedbackRoutes(peersApp, { file: join(root, "peers.json"), now, maxPeers: 1 });
  const peer = (remoteAddress: string) => peersApp.inject({ method: "POST", url: CHICAGOSHOTS_FEEDBACK_PATH, headers, remoteAddress, payload: input() });
  assert.equal((await peer("203.0.113.1")).statusCode, 201); assert.equal((await peer("203.0.113.2")).statusCode, 429);
  currentTime += 3600001; assert.equal((await peer("203.0.113.2")).statusCode, 201); await peersApp.close();

  const capacityFile = join(root, "capacity.json"); await createChicagoShotsFeedback(input(), { file: capacityFile, now, capacity: 1 });
  await assert.rejects(() => createChicagoShotsFeedback(input(), { file: capacityFile, now, capacity: 1 }), /saved/);
  assert.equal((await listChicagoShotsFeedback(2000, capacityFile)).length, 1);
  console.log("PASS ChicagoShots private feedback intake: exact gateway/paywall boundary, origin/body/timing/honeypot/rate protections, content-bound retry/concurrency, consent evidence, no publication, private tenant Inbox projection, capacity and corruption preservation.");
} finally { await app.close(); }
