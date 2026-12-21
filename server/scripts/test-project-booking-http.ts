import assert from "node:assert/strict";
import Fastify from "fastify";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { requiresWrite } from "../src/access/paywall-guard.js";
import type { AccessSession } from "../src/access/session.js";
import { projectHash, type ProjectFormDefinition, type ProjectPublishedForm } from "../src/business-workspaces/project-booking-schema.js";
import { registerProjectBookingRoutes, PROJECT_BOOKING_PRIVATE_PATH as privatePath, PROJECT_BOOKING_PUBLIC_PATH as publicPath } from "../src/business-workspaces/project-booking-routes.js";
import { createProjectBookingStore } from "../src/business-workspaces/project-booking-storage.js";
import { createProjectBookingProjections } from "../src/business-workspaces/project-booking-projections.js";
import { projectBookingSettingsView, createProjectBookingClient } from "../../app/js/project-booking-settings.js";
const root = await mkdtemp(join(tmpdir(), "pf-project-http-")), secret = randomBytes(64).toString("base64url"), keyId = "synthetic", now = Date.parse("2026-12-07T12:00Z"), encryption = async () => ({ secret, keyId });
let role = "owner", entitlement = true, revokeAtSend = false, changeAtSend = false;
const session: AccessSession = { id: "db:synthetic-project-session", userId: "synthetic-user", authSessionId: "synthetic-project-session", orgId: "client-chicagoshots", businessTenantId: "client-chicagoshots", memberships: [{ orgId: "client-chicagoshots", orgName: "Synthetic ChicagoShots", role: "owner" }] };
const actor = { tenantId: "client-chicagoshots" as const, userId: session.userId!, authSessionId: session.authSessionId! }, store = createProjectBookingStore({ root, encryption, now: () => now, authorize: async () => true });
const load = async () => ({ ...structuredClone(session), memberships: [{ orgId: "client-chicagoshots", orgName: "Synthetic ChicagoShots", role: role as "owner" }] });
const app = Fastify({ logger: false });
app.addHook("onSend", async request => { if (revokeAtSend && request.url.startsWith(privatePath)) { revokeAtSend = false; role = "member"; }
  if (changeAtSend) { changeAtSend = false; await store.transaction(null, "pause", async tx => { await tx.save({ ...tx.doc, published: { ...tx.doc.published, enabled: !tx.doc.published.enabled } }); }); } });
registerProjectBookingRoutes(app, { root, encryption, calendar: { root: join(root, "calendar"), encryption, environmentConfiguration: () => null, authorizeStanding: async () => entitlement }, now: () => now, authorize: (request, reply) => { if (request.headers.authorization === "Bearer synthetic-auth") return structuredClone(session); reply.code(401).send({ ok: false, code: "AUTH_REQUIRED" }); return undefined; }, loadCurrentSession: load, canWrite: async () => entitlement });
const summaryPath = privatePath + "/summary";
const receiptPath = publicPath + "/receipt";
const publicHeaders = { origin: "https://chicagoshots.com", "content-type": "application/json", "sec-fetch-site": "cross-site" }, privateHeaders = { origin: "https://app.phantomforce.online", authorization: "Bearer synthetic-auth", "content-type": "application/json", "x-phantomforce-business": actor.tenantId, "x-phantomforce-session": actor.authSessionId };
function lookupReceipt(payload: object | string, headers: Record<string, string> = publicHeaders,
  remoteAddress = "192.0.2.15", url = receiptPath) {
  return app.inject({ method: "POST", url, headers, remoteAddress, payload });
}
let checks = 0; const check = (v: unknown, label: string) => { assert(v, label); checks++; };
try {
  let r = await app.inject({ url: publicPath }); const config = r.json(); check(r.statusCode === 200 && config.form.enabled && config.form.fields.length > 10, "actual default project form is usable immediately");
  check(!r.body.includes("call") && !r.body.includes("durationMinutes") && !r.body.includes("accessToken") && !r.body.includes("sportsCoverage"),
    "public project form never exposes call/provider or private submission metadata");
  check(r.headers["cache-control"] === "no-store" && r.headers["referrer-policy"] === "no-referrer", "public form privacy headers");
  check(!(await readdir(root)).some(n => n.endsWith(".json")), "public GET doesn't initialize document");
  check(!requiresWrite("POST", receiptPath) && requiresWrite("POST", receiptPath + "/private") &&
    requiresWrite("PATCH", receiptPath), "only the exact POST receipt action bypasses the paywall");
  r = await lookupReceipt({ idempotencyKey: randomUUID() });
  assert.deepEqual(r.json(), { ok: true, received: false }); checks++;
  check(r.statusCode === 200 && r.headers["cache-control"] === "no-store" && r.headers["referrer-policy"] === "no-referrer" &&
    r.headers["access-control-allow-origin"] === publicHeaders.origin &&
    !(await readdir(root)).some(n => n.endsWith(".json")), "anonymous receipt lookup reports an empty journal and does not initialize it");
  r = await app.inject({ url: summaryPath, headers: privateHeaders });
  assert.deepEqual(r.json(), { ok: true, tenant_id: actor.tenantId, canManage: true, counts: { newSubmissions: 0, totalSubmissions: 0, sportsLandingSubmissions: 0, sportsDateRangeSubmissions: 0, sportsMultiDateSubmissions: 0, footballCoverageLandingSubmissions: 0, basketballCoverageLandingSubmissions: 0 } }); checks++;
  check(r.statusCode === 200 && r.headers["cache-control"] === "private, no-store" && r.headers["x-content-type-options"] === "nosniff",
    "verified empty request count stays private and uncacheable");
  check(!(await readdir(root)).some(n => n.endsWith(".json")), "empty summary read doesn't initialize the journal");
  r = await app.inject({ method: "OPTIONS", url: publicPath + "/submissions", headers: { origin: "https://chicagoshots.com" } }); check(r.statusCode === 204, "exact site preflight permitted");
  const body = { idempotencyKey: "synthetic-http-project", formId: config.form.formId, formVersion: config.form.version, formDigest: config.form.digest, answers: { project_type: "Sports or athlete", project_brief: "A synthetic game-day brief with interviews and a highlight film.", name: "Private synthetic client", email: "private@example.test", date_start: "2027-01-02", date_end: "2027-01-03" }, website: "", startedAt: now - 10000, attribution: { campaignTag: "winter_sports", utmCampaign: "fallback_campaign", utmSource: "instagram", utmMedium: "social", landingUrl: "https://www.chicagoshots.com/sports/index.html?private=hidden#editor", referrerUrl: "https://instagram.com/private/path" } };
  r = await app.inject({ method: "POST", url: publicPath + "/submissions", headers: { ...publicHeaders, origin: "https://evil.example" }, payload: body }); check(r.statusCode === 403, "unknown public origin denied");
  r = await app.inject({ method: "POST", url: publicPath + "/submissions", headers: publicHeaders, payload: { ...body, tenantId: "other" } }); check(r.statusCode === 400, "public caller cannot choose tenant");
  r = await app.inject({ method: "POST", url: publicPath + "/submissions", headers: publicHeaders, payload: body }); const receipt = r.json(); check(r.statusCode === 201 && receipt.submission.status === "requested", "actual public POST saves structured project request");
  check(!r.body.includes(body.answers.name) && !r.body.includes(body.answers.email) && !r.body.includes(body.answers.project_brief), "public acknowledgement contains no private answers");
  check(!r.body.includes("sourceEvidence") && !r.body.includes("winter_sports") && !r.body.includes("instagram")
    && !r.body.includes("sportsLandingSubmissions") && !r.body.includes("sportsDateRangeSubmissions") && !r.body.includes("sportsMultiDateSubmissions")
    && !r.body.includes("footballCoverageLandingSubmissions") && !r.body.includes("basketballCoverageLandingSubmissions"),
    "public receipt does not disclose attribution or aggregate counts");
  const filename = join(root, (await readdir(root)).find(n => /^project-booking_.*\.json$/u.test(n))!), bytes = await readFile(filename);
  check(!bytes.toString().includes(body.answers.email), "actual HTTP write encrypted");
  r = await app.inject({ url: summaryPath });
  check(r.statusCode === 401 && !Object.hasOwn(r.json(), "counts"), "summary requires an authenticated manager");
  r = await app.inject({ url: summaryPath, headers: { ...privateHeaders, "x-phantomforce-business": "other" } });
  check(r.statusCode === 403 && !Object.hasOwn(r.json(), "counts"), "summary rejects mismatched workspace");
  r = await app.inject({ url: summaryPath + "?offset=1", headers: privateHeaders });
  check(r.statusCode === 400 && !Object.hasOwn(r.json(), "counts"), "summary rejects a paginated read");
  r = await app.inject({ url: summaryPath, headers: privateHeaders });
  assert.deepEqual(r.json(), { ok: true, tenant_id: actor.tenantId, canManage: true, counts: { newSubmissions: 1, totalSubmissions: 1, sportsLandingSubmissions: 1, sportsDateRangeSubmissions: 1, sportsMultiDateSubmissions: 0, footballCoverageLandingSubmissions: 0, basketballCoverageLandingSubmissions: 0 } }); checks++;
  check(r.statusCode === 200 && (await readFile(filename)).equals(bytes), "new request count returns only counts and leaves the journal unchanged");
  r = await app.inject({ method: "POST", url: publicPath + "/submissions", headers: publicHeaders, payload: { ...body, startedAt: now - 172800000 } }); check(r.statusCode === 200 && r.json().submission.id === receipt.submission.id && (await readFile(filename)).equals(bytes), "exact old HTTP retry preserves original receipt and bytes");
  r = await app.inject({ method: "POST", url: publicPath + "/submissions", headers: publicHeaders, payload: { ...body, answers: { ...body.answers, project_brief: "Changed brief" } } }); check(r.statusCode === 409 && r.json().code === "PROJECT_BOOKING_CONFLICT", "meaningful edited retry conflicts");
  r = await app.inject({ url: privatePath }); check(r.statusCode === 401 && !r.body.includes(body.answers.name), "anonymous manager read denied");
  r = await app.inject({ url: privatePath, headers: { ...privateHeaders, "x-phantomforce-business": "other" } }); check(r.statusCode === 403 && !r.body.includes(body.answers.name), "forged workspace denied");
  r = await app.inject({ url: privatePath, headers: privateHeaders }); let owner = r.json(); check(r.statusCode === 200 && projectBookingSettingsView(owner, actor.tenantId).submissions[0].summary.dateStart === "2027-01-02", "actual owner parser accepts canonical project date summary");
  const evidence = { campaign: "winter_sports", source: "instagram", medium: "social", landingPath: "/sports" };
  assert.deepEqual(owner.submissions[0].sourceEvidence, evidence); checks++;
  check(!r.body.includes("fallback_campaign") && !r.body.includes("landingUrl") && !r.body.includes("referrerUrl") && !r.body.includes("private=hidden"), "private list includes only compact source evidence");
  const id = receipt.submission.id; r = await app.inject({ url: privatePath + "/submissions/" + id, headers: privateHeaders }); check(r.statusCode === 200 && r.json().submission.answers.project_brief === body.answers.project_brief && r.json().submission.formSnapshot.digest === config.form.digest, "explicit private detail returns original full questions and brief");
  assert.deepEqual(r.json().submission.sourceEvidence, evidence); checks++;
  check(r.json().submission.attribution.landingUrl === "https://www.chicagoshots.com/sports/index.html" && r.json().submission.attribution.referrerUrl === "https://instagram.com", "existing private detail attribution stays compatible");
  check(!Object.hasOwn(owner.submissions[0], "sportsCoverage") && !Object.hasOwn(r.json().submission, "sportsCoverage"),
    "older requests without a selection omit coverage from both owner projections");
  check((await readFile(filename)).equals(bytes), "source evidence reads do not modify the stored request");
  await store.transaction(actor, "read", ({ doc }) => {
    const old = doc.submissions.find(row => row.id === id);
    assert(old);
    check(old.contentHash === projectHash(["project-submission-v1", old.formSnapshot.formId, old.formVersion,
      old.formDigest, old.answers, old.attribution]), "older request custody keeps its exact legacy content hash");
  });
  const ui = createProjectBookingClient({ getTenant: () => actor.tenantId, getToken: () => "synthetic-auth", getSessionId: () => actor.authSessionId, eventTarget: new EventTarget(), fetcher: async (url: string, init: RequestInit) => { const response = await app.inject({ method: init.method as any, url, headers: { ...(init.headers as object), origin: "https://app.phantomforce.online" }, ...(init.body ? { payload: JSON.parse(String(init.body)) } : {}) }); return new Response(response.body, { status: response.statusCode, headers: { "content-type": "application/json" } }); } });
  const loaded = await ui.load(), detail = await ui.detail(id); check(loaded.submissions.length === 1 && detail.submission.answers.project_brief === body.answers.project_brief, "actual owner client bridges real GET/detail DTOs");
  const draft = { ...loaded.published, title: "Custom project request" }; for (const key of ["formId", "version", "digest", "enabled"]) delete (draft as any)[key];
  const saved = await ui.saveDraft(draft, loaded.version); check(saved.draft.title === draft.title && (await app.inject({ url: publicPath })).json().form.title === config.form.title, "actual owner Save draft never publishes");
  const published = await ui.publish(saved.draft.digest, saved.version); check(published.published.title === draft.title && published.published.version === 2, "actual owner Publish changes only after CAS acknowledgement");
  r = await app.inject({ method: "POST", url: publicPath + "/submissions", headers: publicHeaders, payload: { ...body, idempotencyKey: "new-stale-http-schema" } }); check(r.statusCode === 409 && r.json().code === "PROJECT_BOOKING_CONFLICT", "stale new submission cannot bypass current required questions");
  const paused = await ui.pause(false, published.version); r = await app.inject({ method: "POST", url: publicPath + "/submissions", headers: publicHeaders, payload: { ...body, idempotencyKey: "new-paused-http-schema" } }); check(r.statusCode === 409 && r.json().code === "PROJECT_BOOKING_PAUSED", "explicit pause rejects new work");
  r = await app.inject({ method: "POST", url: publicPath + "/submissions", headers: publicHeaders, payload: body }); check(r.statusCode === 200 && r.json().submission.id === id, "saved original receipt survives edited paused form");
  r = await app.inject({ method: "POST", url: privatePath + "/submissions/" + id + "/status", headers: privateHeaders, payload: { expectedVersion: 1, requestId: randomBytes(32).toString("base64url"), stage: "booked" } }); check(r.statusCode === 409 && r.json().code === "PROJECT_BOOKING_CALENDAR_REQUIRED", "calendar-unverified bookings fail closed");
  const reviewed = await ui.stage(id, { expectedVersion: 1, requestId: randomBytes(32).toString("base64url"), stage: "reviewing" });
  check(reviewed.submissions.find((s: any) => s.id === id).stage === "reviewing", "original request moved into review");
  r = await app.inject({ url: summaryPath, headers: privateHeaders });
  assert.deepEqual(r.json().counts, { newSubmissions: 0, totalSubmissions: 1, sportsLandingSubmissions: 1, sportsDateRangeSubmissions: 1, sportsMultiDateSubmissions: 0, footballCoverageLandingSubmissions: 0, basketballCoverageLandingSubmissions: 0 }); checks++;
  const staged = await ui.stage(id, { expectedVersion: 2, requestId: randomBytes(32).toString("base64url"), stage: "qualified" }); check(staged.submissions.find((s: any) => s.id === id).stage === "qualified", "actual owner records review stage without reserving dates");
  r = await app.inject({ method: "POST", url: publicPath + "/submissions", headers: publicHeaders, payload: body }); check(r.json().submission.status === "requested" && !r.body.includes("booked"), "manual owner stage never turns original public receipt into provider confirmation");
  role = "member"; r = await app.inject({ url: privatePath, headers: privateHeaders }); check(r.statusCode === 403 && !r.body.includes(body.answers.email), "current role revocation purges private list"); role = "owner";
  revokeAtSend = true; r = await app.inject({ url: privatePath + "/submissions/" + id, headers: privateHeaders }); check(r.statusCode === 403 && !r.body.includes(body.answers.project_brief) && !r.body.includes("winter_sports"), "late role revocation blocks already-read full brief and source evidence"); role = "owner";
  changeAtSend = true; r = await app.inject({ url: privatePath, headers: privateHeaders }); check(r.statusCode === 409 && r.json().code === "PROJECT_BOOKING_VIEW_CHANGED" && !r.body.includes(body.answers.email), "later private head uses distinct unknown-view error without stale PII");
  await ui.load(); entitlement = false; r = await app.inject({ url: privatePath, headers: privateHeaders }); check(r.statusCode === 200 && !r.json().canManage, "current manager read remains available without write entitlement");
  r = await app.inject({ method: "POST", url: privatePath + "/pause", headers: privateHeaders, payload: { expectedVersion: paused.version, enabled: true } }); check(r.statusCode === 403, "removed write entitlement cannot mutate"); entitlement = true;
  r = await app.inject({ method: "POST", url: privatePath + "/pause", headers: { ...privateHeaders, origin: "https://evil.example" }, payload: { expectedVersion: paused.version, enabled: true } }); check(r.statusCode === 403, "private origin guard retained");
  role = "member";
  r = await app.inject({ url: summaryPath, headers: privateHeaders });
  check(r.statusCode === 403 && !Object.hasOwn(r.json(), "counts"), "read-only membership cannot see request counts");
  role = "owner";
  revokeAtSend = true;
  r = await app.inject({ url: summaryPath, headers: privateHeaders });
  check(r.statusCode === 403 && !Object.hasOwn(r.json(), "counts"), "late role change withholds counts already read");
  role = "owner";
  const projection = createProjectBookingProjections({ root, encryption, now: () => now, loadCurrentSession: load }).inboxFactory(actor), inbox = await projection.read(); check(inbox.items.length === 1 && inbox.items[0].source === "native-project-booking" && inbox.items[0].categoryId === "inquiries" && inbox.items[0].status === "waiting", "actual request-actor Inbox previews canonical manual stage");
  check(inbox.items[0].readOnlySource && await projection.triage(inbox.items[0].id, {}) === null, "generic Inbox never writes duplicate project body or stage");
  const sourceFence = await projection.prepareView!(inbox); role = "member"; await assert.rejects(() => projection.prepareView!(inbox)); checks++; role = "owner";
  changeAtSend = true; r = await app.inject({ method: "POST", url: publicPath + "/submissions", headers: publicHeaders, payload: { ...body, idempotencyKey: "unknown-after-save", formVersion: published.published.version, formDigest: published.published.digest } });
  // The first submission commits before the hook pauses the form. Reopen it before the next response race.
  const enabledNow = (await app.inject({ url: publicPath })).json().form;
  if (!enabledNow.enabled) { const state = (await app.inject({ url: privatePath, headers: privateHeaders })).json(); await app.inject({ method: "POST", url: privatePath + "/pause", headers: privateHeaders, payload: { expectedVersion: state.version, enabled: true } }); }
  const fresh = (await app.inject({ url: publicPath })).json().form, uncertain = { ...body, idempotencyKey: "committed-before-response-race", formVersion: fresh.version, formDigest: fresh.digest };
  changeAtSend = true; r = await app.inject({ method: "POST", url: publicPath + "/submissions", headers: publicHeaders, payload: uncertain }); check(r.statusCode === 409 && r.json().code === "PROJECT_BOOKING_VIEW_CHANGED", "post-save late head race preserves unknown-outcome code");
  r = await app.inject({ method: "POST", url: publicPath + "/submissions", headers: publicHeaders, payload: uncertain }); check(r.statusCode === 200 && r.json().replayed && r.json().submission.status === "requested", "same frozen request recovers actual post-save receipt even after pause");
  assert.throws(() => sourceFence.assertCurrent()); checks++;

  const current = (await app.inject({ url: privatePath, headers: privateHeaders })).json();
  if (!current.published.enabled) await ui.pause(true, current.version);
  const form = (await app.inject({ url: publicPath })).json().form;
  const footballPath = "/sports/football-coverage";
  const basketballPath = "/sports/basketball-coverage";
  const cases = [
    { key: "legacy-no-source", attribution: undefined, evidence: undefined },
    { key: "bing-organic", attribution: { referrerUrl: "https://www.bing.com/search?q=private-synthetic-search" },
      evidence: { campaign: "", source: "bing", medium: "", landingPath: "" } },
    { key: "bing-apex", attribution: { referrerUrl: "https://bing.com" },
      evidence: { campaign: "", source: "bing", medium: "", landingPath: "" } },
    { key: "bing-lookalike", attribution: { referrerUrl: "https://bing.com.evil.example/search" }, evidence: undefined },
    { key: "bing-explicit-source", attribution: { utmSource: "facebook", referrerUrl: "https://www.bing.com/search" },
      evidence: { campaign: "", source: "facebook", medium: "", landingPath: "" } },
    { key: "bing-explicit-unreportable-source", attribution: { utmSource: "private label", referrerUrl: "https://www.bing.com" },
      evidence: undefined },
    { key: "unknown-first-party-path", attribution: { campaignTag: "lead name", utmSource: "answer@example.test",
      utmMedium: "https://outside.example/media", utmCampaign: "z".repeat(81), landingUrl: "https://chicagoshots.com/private-synthetic-path" }, evidence: undefined },
    { key: "lookalike-host", attribution: { campaignTag: "unsafe label", utmCampaign: "fallback-valid",
      utmSource: "site_partner", landingUrl: "https://chicagoshots.com.evil.example/sports#private" },
      evidence: { campaign: "fallback-valid", source: "site_partner", medium: "", landingPath: "" } },
    { key: "nonstandard-origin-port", attribution: { landingUrl: "https://chicagoshots.com:4141/sports/" }, evidence: undefined },
    { key: "home-source", attribution: { landingUrl: "https://chicagoshots.com/index.html?preview=private" },
      evidence: { campaign: "", source: "", medium: "", landingPath: "/" } },
    { key: "sports-trailing-slash", attribution: { landingUrl: "https://chicagoshots.com/sports/" },
      evidence: { campaign: "", source: "", medium: "", landingPath: "/sports" } },
    { key: "elgin-watch-page", attribution: { landingUrl: "https://chicagoshots.com/sports/elgin-steelers-playoffs/?private=film-inquiry#film" },
      evidence: { campaign: "", source: "", medium: "", landingPath: "/sports/elgin-steelers-playoffs" } },
    { key: "elgin-unapproved-child", attribution: { landingUrl: "https://chicagoshots.com/sports/elgin-steelers-playoffs/private-film-child" },
      evidence: undefined },
    { key: "football-trailing-slash", attribution: { landingUrl: "https://chicagoshots.com" + footballPath + "/" },
      evidence: { campaign: "", source: "", medium: "", landingPath: footballPath } },
    { key: "football-index-alias", attribution: { campaignTag: "fall_football", landingUrl: "https://www.chicagoshots.com" + footballPath + "/index.html?private=hidden-football#section" },
      evidence: { campaign: "fall_football", source: "", medium: "", landingPath: footballPath } },
    ...[
      "https://chicagoshots.com" + footballPath + "-private-variant",
      "https://chicagoshots.com" + footballPath + "/private-football-child",
      "https://chicagoshots.com.evil.example" + footballPath + "/",
      "https://chicagoshots.com:4141" + footballPath + "/",
    ].map((landingUrl, index) => ({ key: "unapproved-football-source-" + index, attribution: { landingUrl }, evidence: undefined })),
    { key: "basketball-trailing-slash", attribution: { landingUrl: "https://chicagoshots.com" + basketballPath + "/" },
      evidence: { campaign: "", source: "", medium: "", landingPath: basketballPath } },
    { key: "basketball-index-alias", attribution: { landingUrl: "https://www.chicagoshots.com" + basketballPath + "/index.html?private=basketball-tracking#sample" },
      evidence: { campaign: "", source: "", medium: "", landingPath: basketballPath } },
    ...[
      "https://chicagoshots.com" + basketballPath + "-private-variant",
      "https://chicagoshots.com" + basketballPath + "/private-basketball-child",
      "https://chicagoshots.com.evil.example" + basketballPath + "/",
      "https://chicagoshots.com:4141" + basketballPath + "/",
    ].map((landingUrl, index) => ({ key: "unapproved-basketball-source-" + index, attribution: { landingUrl }, evidence: undefined })),
    { key: "brands-campaign", attribution: { utmCampaign: "brand_intro", utmSource: "email", utmMedium: "outreach",
      landingUrl: "https://chicagoshots.com/brands/?private=brand-source-query#contact" },
      evidence: { campaign: "brand_intro", source: "email", medium: "outreach", landingPath: "/brands" } },
    { key: "unapproved-brands-source", attribution: { landingUrl: "https://chicagoshots.com/brands/private-brand-path" },
      evidence: undefined },
    { key: "quote-direct", attribution: { utmCampaign: "direct_quote", utmSource: "instagram", utmMedium: "social",
      landingUrl: "https://chicagoshots.com/request/?utm_campaign=direct_quote&private=quote-raw-data#form-entry" },
      evidence: { campaign: "direct_quote", source: "instagram", medium: "social", landingPath: "/request" } },
    { key: "social-post-content", attribution: { utmCampaign: "gridiron-queens", utmSource: "instagram", utmMedium: "organic-social", utmContent: "gq-media-reel-1",
      landingUrl: "https://chicagoshots.com/request/?utm_content=private-query#contact" },
      evidence: { campaign: "gridiron-queens", source: "instagram", medium: "organic-social", content: "gq-media-reel-1", landingPath: "/request" } },
    { key: "quote-index-alias", attribution: { landingUrl: "https://www.chicagoshots.com/request/index.html" },
      evidence: { campaign: "", source: "", medium: "", landingPath: "/request" } },
    ...[
      "https://chicagoshots.com/request-private-variant",
      "https://chicagoshots.com/request/private-quote-child",
      "https://chicagoshots.com.evil.example/request/",
      "https://chicagoshots.com:4141/request/",
    ].map((landingUrl, index) => ({ key: "unapproved-quote-source-" + index, attribution: { landingUrl }, evidence: undefined })),
  ];
  const fixtureIds = new Map<string, string>();
  for (const fixture of cases) {
    const bingFixture = fixture.key.startsWith("bing-");
    const response = await app.inject({ method: "POST", url: publicPath + "/submissions", headers: publicHeaders,
      remoteAddress: bingFixture ? "198.51.100.20" : "198.51.100.21",
      payload: { ...body, attribution: fixture.attribution, idempotencyKey: fixture.key, formVersion: form.version, formDigest: form.digest } });
    check(response.statusCode === 201 && !response.body.includes("sourceEvidence") && !response.body.includes("footballCoverageLandingSubmissions")
      && !response.body.includes("basketballCoverageLandingSubmissions"),
      "public receipt shape remains unchanged for " + fixture.key);
    if (fixture.key === "quote-direct") {
      check(!response.body.includes("direct_quote") && !response.body.includes("quote-raw-data")
        && !response.body.includes(body.answers.email), "the public quote receipt contains no attribution or submitted email");
    }
    if (bingFixture) {
      check(!response.body.includes('"source":"bing"') && !response.body.includes("https://www.bing.com")
        && !response.body.includes("private-synthetic-search"),
        "the public receipt contains no Bing sources or referrer data");
    }
    fixtureIds.set(fixture.key, response.json().submission.id);
  }
  const fixtureBytes = await readFile(filename);
  const listResponse = await app.inject({ url: privatePath + "/submissions", headers: privateHeaders });
  const sourceRows = listResponse.json().submissions;
  check(listResponse.statusCode === 200 && !listResponse.body.includes("private-synthetic-path") && !listResponse.body.includes("answer@example.test")
    && !listResponse.body.includes("outside.example") && !listResponse.body.includes("evil.example")
    && !listResponse.body.includes("private-film-child") && !listResponse.body.includes("film-inquiry")
    && !listResponse.body.includes("private-football-child") && !listResponse.body.includes("private-variant") && !listResponse.body.includes("hidden-football")
    && !listResponse.body.includes("private-basketball-child") && !listResponse.body.includes("basketball-tracking")
    && !listResponse.body.includes("brand-source-query") && !listResponse.body.includes("private-brand-path")
    && !listResponse.body.includes("private-quote-child") && !listResponse.body.includes("quote-raw-data")
    && !listResponse.body.includes("https://www.bing.com") && !listResponse.body.includes("private-synthetic-search"),
    "unsafe labels, URLs and unknown path text are absent from private list");
  for (const fixture of cases) {
    const fixtureId = fixtureIds.get(fixture.key);
    const listItem = sourceRows.find((row: any) => row.id === fixtureId);
    const detailResponse = await app.inject({ url: privatePath + "/submissions/" + fixtureId, headers: privateHeaders });
    const detailItem = detailResponse.json().submission;
    check(detailResponse.statusCode === 200 && !!listItem && !!detailItem, "private source fixture reads succeed for " + fixture.key);
    if (fixture.evidence) {
      assert.deepEqual(listItem.sourceEvidence, fixture.evidence); checks++;
      assert.deepEqual(detailItem.sourceEvidence, fixture.evidence); checks++;
    } else {
      check(!Object.hasOwn(listItem, "sourceEvidence") && !Object.hasOwn(detailItem, "sourceEvidence"), "missing or unsupported source stays absent for " + fixture.key);
    }
    if (fixture.key === "unknown-first-party-path") {
      check(detailItem.attribution.campaignTag === "lead name" && detailItem.attribution.landingUrl === "https://chicagoshots.com/private-synthetic-path", "projection does not rewrite private original attribution");
    }
    if (fixture.key === "bing-organic") {
      check(detailItem.attribution.utmSource === "" && detailItem.attribution.referrerUrl === "https://www.bing.com",
        "owner detail retains the sanitized original attribution alongside the derived source label");
    }
  }
  const parsedQuote = projectBookingSettingsView(listResponse.json(), actor.tenantId).submissions
    .find((row: any) => row.id === fixtureIds.get("quote-direct"));
  assert.deepEqual(parsedQuote?.sourceEvidence,
    { campaign: "direct_quote", source: "instagram", medium: "social", landingPath: "/request" }); checks++;
  check((await readFile(filename)).equals(fixtureBytes), "all source evidence fixture reads leave booking custody unchanged");

  const rangePost = (key: string, answers: Record<string, unknown>, landingUrl: string, published: ProjectPublishedForm = form) => app.inject({
    method: "POST", url: publicPath + "/submissions", headers: publicHeaders,
    payload: { ...body, idempotencyKey: "synthetic-date-range-" + key, formVersion: published.version,
      formDigest: published.digest, answers, attribution: { landingUrl } },
  });
  const readCounts = async () => {
    const response = await app.inject({ url: summaryPath, headers: privateHeaders });
    check(response.statusCode === 200, "owner can read the saved request aggregates");
    return response.json().counts;
  };
  const beforeRange = await readCounts();
  // Every source fixture supplied two dates; non-Sports landing paths and missing attribution still count.
  check(beforeRange.sportsDateRangeSubmissions === cases.length + 3 && beforeRange.sportsLandingSubmissions === 4 &&
    beforeRange.footballCoverageLandingSubmissions === 2 && beforeRange.basketballCoverageLandingSubmissions === 2,
    "Approved football and basketball landings count independently of other Sports requests");
  const homeRange = await rangePost("home", body.answers, "https://chicagoshots.com/");
  check(homeRange.statusCode === 201, "a Sports date range submitted from Home is saved");
  const afterHomeRange = await readCounts();
  check(afterHomeRange.sportsDateRangeSubmissions === beforeRange.sportsDateRangeSubmissions + 1 &&
    afterHomeRange.sportsLandingSubmissions === beforeRange.sportsLandingSubmissions,
    "a Sports date range from Home increases only the date-range count");

  const excluded = [
    { key: "same-day", answers: { ...body.answers, date_end: body.answers.date_start } },
    { key: "start-only", answers: { ...body.answers, date_end: "" } },
    { key: "end-only", answers: { ...body.answers, date_start: "" } },
    { key: "non-sports", answers: { ...body.answers, project_type: "Conference or event" } },
  ];
  for (const fixture of excluded) {
    const response = await rangePost(fixture.key, fixture.answers, "https://chicagoshots.com/sports/");
    check(response.statusCode === 201, "a valid request remains saved for " + fixture.key);
    check((await readCounts()).sportsDateRangeSubmissions === afterHomeRange.sportsDateRangeSubmissions,
      "the Sports date-range count excludes " + fixture.key);
  }
  for (const invalidEnd of ["2027-02-29", "2027-01-01"]) {
    const response = await rangePost("invalid-" + invalidEnd, { ...body.answers, date_end: invalidEnd }, "https://chicagoshots.com/");
    check(response.statusCode === 400, "an invalid or reversed range never enters the booking journal");
  }
  check((await readCounts()).totalSubmissions === afterHomeRange.totalSubmissions + excluded.length,
    "invalid dates neither save a request nor affect the aggregate");

  await store.transaction(actor, "submit", async tx => {
    const original = tx.doc.submissions.find(row => row.id === fixtureIds.get("legacy-no-source"));
    assert(original);
    const additional = Array.from({ length: 101 }, (_, index) => ({
      ...original,
      id: randomBytes(32).toString("base64url"),
      keyHash: randomBytes(32).toString("hex"),
      createdAt: new Date(now + 1000 * (index + 1)).toISOString(),
    }));
    const sports = tx.doc.submissions.find(row => row.id === fixtureIds.get("sports-trailing-slash"));
    assert(sports);
    const cutoff = now - 30 * 86_400_000;
    const football = tx.doc.submissions.find(row => row.id === fixtureIds.get("football-index-alias"));
    const basketball = tx.doc.submissions.find(row => row.id === fixtureIds.get("basketball-index-alias"));
    assert(football && basketball);
    const windowRecords = [sports, football, basketball].flatMap(source => [cutoff, cutoff - 1, now + 1].map(createdAt => ({
      ...source,
      id: randomBytes(32).toString("base64url"),
      keyHash: randomBytes(32).toString("hex"),
      createdAt: new Date(createdAt).toISOString(),
    })));
    await tx.save({ ...tx.doc, submissions: [...tx.doc.submissions, ...additional, ...windowRecords] });
  });
  const expandedRows = await app.inject({ url: privatePath + "/submissions", headers: privateHeaders });
  check(expandedRows.json().counts.returnedSubmissions === 100 && expandedRows.json().counts.nextOffset === 100,
    "native request list remains paginated");
  // Source cases, seeded requests, and two submissions that committed before response races.
  const requestedCount = cases.length + 1 + excluded.length + 101 + 9 + 2;
  const expectedSportsLanding = beforeRange.sportsLandingSubmissions + excluded.length + 1;
  const expectedDateRanges = afterHomeRange.sportsDateRangeSubmissions + 3;
  const expectedFootballLanding = beforeRange.footballCoverageLandingSubmissions + 1;
  const expectedBasketballLanding = beforeRange.basketballCoverageLandingSubmissions + 1;
  role = "admin";
  entitlement = false;
  r = await app.inject({ url: summaryPath, headers: privateHeaders });
  assert.deepEqual(r.json(), { ok: true, tenant_id: actor.tenantId, canManage: false,
    counts: { newSubmissions: requestedCount, totalSubmissions: requestedCount + 1,
      sportsLandingSubmissions: expectedSportsLanding, sportsDateRangeSubmissions: expectedDateRanges, sportsMultiDateSubmissions: 0,
      footballCoverageLandingSubmissions: expectedFootballLanding, basketballCoverageLandingSubmissions: expectedBasketballLanding } }); checks++;
  check(r.statusCode === 200, "Sports coverage measures include the exact cutoff and exclude older and future requests beyond the first page");
  changeAtSend = true;
  r = await app.inject({ url: summaryPath, headers: privateHeaders });
  check(r.statusCode === 409 && r.json().code === "PROJECT_BOOKING_VIEW_CHANGED" && !Object.hasOwn(r.json(), "counts"),
    "late source revision withholds stale counts");
  role = "owner";
  entitlement = true;

  const oldState = await ui.load();
  const fieldNames: Record<string, string> = { project_type: "request_kind", date_start: "first_day", date_end: "last_day" };
  const renamedDraft = await ui.saveDraft({ ...draft, fields: draft.fields.map((field: ProjectFormDefinition["fields"][number]) => {
    const fieldId = fieldNames[field.id];
    if (!fieldId) return field;
    return field.role === "projectType"
      ? { ...field, id: fieldId, type: "text", options: [] }
      : { ...field, id: fieldId };
  }) }, oldState.version);
  let renamed = await ui.publish(renamedDraft.draft.digest, renamedDraft.version);
  if (!renamed.published.enabled) renamed = await ui.pause(true, renamed.version);
  const { project_type: requestType, date_start: firstDay, date_end: lastDay, ...otherAnswers } = body.answers;
  const renamedAnswers = { ...otherAnswers, request_kind: requestType, first_day: firstDay, last_day: lastDay };
  const renamedRange = await rangePost("renamed-roles", renamedAnswers, "", renamed.published);
  const nearMatch = await rangePost("near-match-type", { ...renamedAnswers, request_kind: "sports or athlete" }, "", renamed.published);
  check(renamedRange.statusCode === 201 && nearMatch.statusCode === 201, "published renamed fields accept both text answers");
  const renamedCounts = await readCounts();
  check(renamedCounts.sportsDateRangeSubmissions === expectedDateRanges + 1 &&
    renamedCounts.sportsLandingSubmissions === expectedSportsLanding,
    "frozen published roles count old and renamed Sports date ranges while ignoring a different type value");

  const sendCoverage = (payload: Record<string, unknown>) => app.inject({
    method: "POST", url: publicPath + "/submissions", headers: publicHeaders, remoteAddress: "198.51.100.22", payload,
  });
  const coverageRequest = {
    ...body, idempotencyKey: "synthetic-coverage-multi", formVersion: renamed.published.version, formDigest: renamed.published.digest,
    answers: { ...renamedAnswers, first_day: "", last_day: "" }, attribution: {}, sportsCoverage: "multi-date",
  };
  const multi = await sendCoverage(coverageRequest);
  const multiId = multi.json().submission?.id;
  check(multi.statusCode === 201 && !multi.body.includes("sportsCoverage") && !multi.body.includes("multi-date"),
    "a Sports multi-date selection without dates or attribution is accepted without public disclosure");
  const partial = await sendCoverage({ ...coverageRequest, idempotencyKey: "synthetic-coverage-single", answers: renamedAnswers, sportsCoverage: "single-game" });
  const singleId = partial.json().submission?.id;
  check(partial.statusCode === 201 && !partial.body.includes("sportsCoverage") && !partial.body.includes("single-game"),
    "a valid single-game selection is saved even when the brief supplies a distinct date range");

  const coveredRows = await app.inject({ url: privatePath + "/submissions?offset=100", headers: privateHeaders });
  check(coveredRows.statusCode === 200 &&
    coveredRows.json().submissions.find((row: { id: string }) => row.id === multiId)?.sportsCoverage === "multi-date" &&
    coveredRows.json().submissions.find((row: { id: string }) => row.id === singleId)?.sportsCoverage === "single-game",
    "private request list projects both exact saved coverage selections");
  const coverageDetail = privatePath + "/submissions/" + multiId;
  r = await app.inject({ url: coverageDetail, headers: privateHeaders });
  check(r.statusCode === 200 && r.json().submission.sportsCoverage === "multi-date",
    "private detail projects the exact saved coverage choice");
  r = await app.inject({ url: coverageDetail });
  check(r.statusCode === 401 && !r.body.includes("sportsCoverage"), "anonymous detail cannot read coverage");
  r = await app.inject({ url: coverageDetail, headers: { ...privateHeaders, "x-phantomforce-business": "other" } });
  check(r.statusCode === 403 && !r.body.includes("sportsCoverage"), "wrong workspace cannot read coverage");

  const coveredCounts = await readCounts();
  check(coveredCounts.sportsMultiDateSubmissions === 1 && coveredCounts.sportsDateRangeSubmissions === renamedCounts.sportsDateRangeSubmissions + 1 &&
    coveredCounts.sportsLandingSubmissions === renamedCounts.sportsLandingSubmissions,
    "multi-date, date ranges and landing counts use separate saved evidence");
  const coveredBytes = await readFile(filename);
  r = await sendCoverage(coverageRequest);
  check(r.statusCode === 200 && r.json().replayed === true && r.json().submission.id === multiId &&
    !r.body.includes("sportsCoverage") && (await readFile(filename)).equals(coveredBytes),
    "an exact coverage retry returns the original generic receipt without another write");
  const { sportsCoverage: _coverage, ...omittedCoverage } = coverageRequest;
  for (const changed of [omittedCoverage, { ...coverageRequest, sportsCoverage: "single-game" }, { ...body, sportsCoverage: "multi-date" }]) {
    r = await sendCoverage(changed);
    check(r.statusCode === 409 && r.json().code === "PROJECT_BOOKING_CONFLICT",
      "changing, omitting or adding saved coverage on an existing request conflicts");
  }
  for (const invalid of [
    { ...coverageRequest, sportsCoverage: "tournament" },
    { ...coverageRequest, sportsCoverage: null },
    { ...coverageRequest, answers: { ...coverageRequest.answers, request_kind: "Conference or event" } },
    { ...coverageRequest, answers: { ...coverageRequest.answers, request_kind: "sports or athlete" } },
  ]) {
    r = await sendCoverage({ ...invalid, idempotencyKey: "synthetic-invalid-coverage" });
    check(r.statusCode === 400 && !Object.hasOwn(r.json(), "submission"), "invalid coverage never accepts a new submission");
  }
  check((await readFile(filename)).equals(coveredBytes), "rejected coverage metadata cannot change the encrypted journal");

  await store.transaction(actor, "submit", async tx => {
    const source = tx.doc.submissions.find(row => row.id === multiId);
    assert(source);
    const cutoff = now - 30 * 86_400_000;
    const windows = [cutoff, cutoff - 1, now + 1].map(createdAt => ({
      ...source,
      id: randomBytes(32).toString("base64url"),
      keyHash: randomBytes(32).toString("hex"),
      createdAt: new Date(createdAt).toISOString(),
    }));
    await tx.save({ ...tx.doc, submissions: [...tx.doc.submissions, ...windows] });
  });
  r = await app.inject({ method: "POST", url: coverageDetail + "/status", headers: privateHeaders,
    payload: { expectedVersion: 1, requestId: randomBytes(32).toString("base64url"), stage: "reviewing" } });
  check(r.statusCode === 200, "a coverage request retains its normal private review workflow");
  r = await app.inject({ url: coverageDetail, headers: privateHeaders });
  check(r.json().submission.stage === "reviewing" && r.json().submission.sportsCoverage === "multi-date",
    "reviewing a request preserves its coverage choice");
  const windowCounts = await readCounts();
  check(windowCounts.sportsMultiDateSubmissions === 2 && windowCounts.sportsDateRangeSubmissions === coveredCounts.sportsDateRangeSubmissions,
    "multi-date includes the exact cutoff, excludes older and future rows, and stays counted after review");

  const oneDayMs = 24 * 60 * 60 * 1000;
  const expiredRequest = { ...coverageRequest, idempotencyKey: "synthetic-expired-unseen", startedAt: now - oneDayMs - 1 };
  const beforeExpiry = await readFile(filename);
  r = await sendCoverage(expiredRequest);
  check(r.statusCode === 409 && r.json().code === "PROJECT_BOOKING_EXPIRED" && !Object.hasOwn(r.json(), "submission") &&
    r.headers["access-control-allow-origin"] === publicHeaders.origin && r.headers["cache-control"] === "no-store" &&
    !r.body.includes(coverageRequest.answers.email) && !r.body.includes("sportsCoverage"),
    "a valid unseen request just beyond 24 hours returns only the public expiry verdict");
  r = await sendCoverage({ ...expiredRequest, answers: { ...expiredRequest.answers, request_kind: "Conference or event" } });
  check(r.statusCode === 400 && r.json().code === "PROJECT_BOOKING_INPUT", "invalid answers still receive an input verdict even when old");
  r = await sendCoverage({ ...body, idempotencyKey: "synthetic-expired-stale-form", startedAt: expiredRequest.startedAt });
  check(r.statusCode === 409 && r.json().code === "PROJECT_BOOKING_CONFLICT", "an old request with a stale form still receives the form conflict");
  for (const elapsed of [-1, 1499]) {
    r = await sendCoverage({ ...expiredRequest, startedAt: now - elapsed });
    check(r.statusCode === 400 && r.json().code === "PROJECT_BOOKING_INPUT", "future or too-fast requests still receive the minimum age rejection");
  }
  r = await sendCoverage({ ...coverageRequest, startedAt: expiredRequest.startedAt });
  check(r.statusCode === 200 && r.json().replayed === true && r.json().submission.id === multiId,
    "a committed coverage request still returns its exact receipt beyond 24 hours");
  r = await sendCoverage({ ...coverageRequest, startedAt: expiredRequest.startedAt, sportsCoverage: "single-game" });
  check(r.statusCode === 409 && r.json().code === "PROJECT_BOOKING_CONFLICT",
    "changed coverage on an old committed key remains an idempotency conflict");
  check((await readFile(filename)).equals(beforeExpiry), "expiry and other rejected attempts leave the encrypted journal unchanged");

  r = await sendCoverage({ ...expiredRequest, idempotencyKey: "synthetic-expiry-day-boundary", startedAt: now - oneDayMs });
  check(r.statusCode === 201 && r.json().submission.id !== multiId, "an unseen valid request exactly 24 hours old is accepted");
  const reviewedReceipt = await sendCoverage({ ...expiredRequest, idempotencyKey: "synthetic-expiry-reviewed-fresh", startedAt: now - 1500,
    answers: { ...expiredRequest.answers, project_brief: "A newly reviewed synthetic multi-game brief." } });
  const reviewedSubmissionId = reviewedReceipt.json().submission?.id;
  check(reviewedReceipt.statusCode === 201 && reviewedSubmissionId !== multiId && !reviewedReceipt.body.includes("sportsCoverage"),
    "a newly reviewed request with a new key is accepted at the exact minimum elapsed time");
  r = await app.inject({ url: privatePath + "/submissions/" + reviewedSubmissionId, headers: privateHeaders });
  check(r.statusCode === 200 && r.json().submission.sportsCoverage === "multi-date" &&
    r.json().submission.answers.project_brief === "A newly reviewed synthetic multi-game brief.",
    "the fresh reviewed request preserves its saved coverage and reviewed answers");
  check((await readCounts()).totalSubmissions === windowCounts.totalSubmissions + 2,
    "only the confirmed boundary and fresh requests added a record");

  const receiptRequest = { ...coverageRequest, idempotencyKey: randomUUID() };
  changeAtSend = true; // Simulate a saved request whose original acknowledgement could not be returned.
  r = await sendCoverage(receiptRequest);
  check(r.statusCode === 409 && r.json().code === "PROJECT_BOOKING_VIEW_CHANGED", "the receipt request fixture commits, then loses its confirmation");
  const pausedForLookup = (await app.inject({ url: publicPath })).json().form;
  check(pausedForLookup.enabled === false, "receipt fixture left the public form paused");
  const lookupInput = { idempotencyKey: receiptRequest.idempotencyKey };
  const lookupBytes = await readFile(filename);
  r = await lookupReceipt(lookupInput);
  assert.deepEqual(r.json(), { ok: true, received: true }); checks++;
  check(r.statusCode === 200 && (await readFile(filename)).equals(lookupBytes), "key alone confirms the committed request while paused without changing the journal");

  const ownerForm = await ui.load();
  const nextDefinition = { ...ownerForm.published, title: "Receipt lookup after a new form version" };
  for (const key of ["formId", "version", "digest", "enabled"]) delete (nextDefinition as any)[key];
  const receiptDraft = await ui.saveDraft(nextDefinition, ownerForm.version);
  const republishedForLookup = await ui.publish(receiptDraft.draft.digest, receiptDraft.version);
  check(republishedForLookup.published.version > pausedForLookup.version, "the receipt fixture genuinely published a replacement form");
  r = await lookupReceipt(lookupInput);
  assert.deepEqual(r.json(), { ok: true, received: true }); checks++;

  const boundaryKeys = [randomUUID(), randomUUID(), randomUUID()];
  await store.transaction(actor, "submit", async tx => {
    const original = tx.doc.submissions.find(row => row.keyHash === projectHash(["project-submission-key-v1", receiptRequest.idempotencyKey]));
    assert(original);
    const seeded = [now - oneDayMs, now - oneDayMs - 1, now + 1].map((at, index) => ({
      ...original, id: randomBytes(32).toString("base64url"), keyHash: projectHash(["project-submission-key-v1", boundaryKeys[index]]),
      createdAt: new Date(at).toISOString(),
    }));
    await tx.save({ ...tx.doc, submissions: [...tx.doc.submissions, ...seeded] });
  });
  const beforeReceiptReads = await readFile(filename);
  for (const [key, received] of [[boundaryKeys[0], true], [boundaryKeys[1], false], [boundaryKeys[2], false], [randomUUID(), false]] as const) {
    r = await lookupReceipt({ idempotencyKey: key });
    check(r.statusCode === 200, "recent, old, future and unknown receipt keys share the same HTTP status");
    assert.deepEqual(r.json(), { ok: true, received }); checks++;
  }
  for (const origin of [undefined, "https://chicagoshots.com.example.test"]) {
    const headers = { ...publicHeaders };
    if (origin) headers.origin = origin;
    else Reflect.deleteProperty(headers, "origin");
    r = await app.inject({ method: "POST", url: receiptPath, headers, payload: lookupInput });
    check(r.statusCode === 403 && !r.headers["access-control-allow-origin"] && !Object.hasOwn(r.json(), "received"),
      "receipt POST denies missing or lookalike origins without disclosing existence");
  }
  r = await app.inject({ method: "OPTIONS", url: receiptPath, headers: { origin: "https://www.chicagoshots.com" } });
  check(r.statusCode === 204 && r.headers["access-control-allow-origin"] === "https://www.chicagoshots.com" &&
    r.headers["access-control-allow-headers"] === "content-type", "receipt preflight preserves the existing site CORS contract");

  for (const payload of [
    { idempotencyKey: "" }, { idempotencyKey: "ABCDEFGHIJKLMNOPQRSTUVWXYZ-not-a-canonical-v4-key" },
    { idempotencyKey: "55555555-5555-1555-8555-555555555555" }, { idempotencyKey: "ABCDEF12-5555-4555-8555-555555555555" },
    { ...lookupInput, answers: coverageRequest.answers }, { ...lookupInput, tenant_id: actor.tenantId },
  ]) {
    r = await lookupReceipt(payload);
    check(r.statusCode === 400 && !Object.hasOwn(r.json(), "received") &&
      !r.body.includes(lookupInput.idempotencyKey) && !r.body.includes(coverageRequest.answers.email),
      "receipt accepts only a canonical v4 key and rejects extra fields without echoing values");
  }
  r = await lookupReceipt(JSON.stringify(lookupInput) + " malformed");
  check(r.statusCode === 400 && r.headers["cache-control"] === "no-store" && !r.body.includes(lookupInput.idempotencyKey),
    "malformed JSON cannot echo its contents");
  r = await lookupReceipt({ idempotencyKey: "x".repeat(513) });
  check(r.statusCode === 413 && r.headers["cache-control"] === "no-store" && !Object.hasOwn(r.json(), "received"),
    "receipt enforces a narrow body bound before lookup");
  r = await lookupReceipt(lookupInput, publicHeaders, "192.0.2.15", receiptPath + "?key=ignored");
  check(r.statusCode === 400 && !Object.hasOwn(r.json(), "received"), "receipt does not accept query keys");
  check((await readFile(filename)).equals(beforeReceiptReads), "receipt reads and rejected requests leave the encrypted journal byte-identical");

  changeAtSend = true;
  r = await lookupReceipt(lookupInput);
  check(r.statusCode === 409 && r.json().code === "PROJECT_BOOKING_VIEW_CHANGED" && !Object.hasOwn(r.json(), "received"),
    "an intervening journal change stops a stale receipt response from being presented as authoritative");
  r = await lookupReceipt(lookupInput);
  assert.deepEqual(r.json(), { ok: true, received: true }); checks++;
  const rateFixture = "192.0.2.16";
  for (let index = 0; index < 30; index++) {
    r = await lookupReceipt(lookupInput, publicHeaders, rateFixture);
    assert.equal(r.statusCode, 200, r.body);
  }
  r = await lookupReceipt(lookupInput, publicHeaders, rateFixture);
  check(r.statusCode === 429 && !Object.hasOwn(r.json(), "received"), "receipt has its own narrow per-IP rate limit");
  r = await app.inject({ method: "POST", url: publicPath + "/submissions", headers: publicHeaders, remoteAddress: rateFixture, payload: receiptRequest });
  check(r.statusCode === 200 && r.json().replayed === true, "receipt limits do not consume ordinary submit capacity");

  const siteSource = process.env.PHANTOMFORCE_CHICAGOSHOTS_PROJECT_SOURCE;
  if (siteSource) { const site = await import("data:text/javascript;base64," + Buffer.from(await readFile(siteSource, "utf8")).toString("base64")); check(site.parseProjectBookingForm(config).digest === config.form.digest, "actual website parser accepts real published schema"); check(site.parseProjectBookingReceipt(receipt, config.form.version).status === "requested", "actual website parser accepts real private acknowledgement DTO"); }
  ui.destroy(); console.log(`PASS ${checks} project-form HTTP/actual-client/Inbox checks${siteSource ? " including ChicagoShots public parser bridge" : ""}; synthetic inject only.`);
} finally { await app.close(); }
