import assert from "node:assert/strict";
import Fastify from "fastify";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { AccessSession } from "../src/access/session.js";
import { registerQuickBookingRoutes, QUICK_BOOKING_PRIVATE_PATH as privatePath, QUICK_BOOKING_PUBLIC_PATH as publicPath } from "../src/business-workspaces/quick-booking-routes.js";
import { createQuickBookingStore } from "../src/business-workspaces/quick-booking-storage.js";
import { defaultQuickBookingSettings } from "../src/business-workspaces/quick-booking-schema.js";
import { NATIVE_CALENDAR_SCOPES, NATIVE_CALENDAR_REDIRECT, type NativeCalendarClient } from "../src/connectors/native-calendar-client.js";
import { quickBookingEnvelope } from "../../app/js/quick-booking.js";
const root = await mkdtemp(join(tmpdir(), "pf-quick-booking-http-")), secret = randomBytes(64).toString("base64url"), now = Date.parse("2026-12-07T12:00:00Z"), keyId = "http-test";
let role = "owner", entitlement = true, revokeAtSend = false, changeAtSend = false, providerCalls = 0, createDispatches = 0, invalidReceipt = false, revokePublicAtSend = false;
const session: AccessSession = { id: "db:synthetic-auth-session-1234", userId: "synthetic-user", authSessionId: "synthetic-auth-session-1234", orgId: "client-chicagoshots", businessTenantId: "client-chicagoshots", memberships: [{ orgId: "client-chicagoshots", orgName: "Synthetic ChicagoShots", role: "owner" }] };
const actor = { tenantId: "client-chicagoshots" as const, userId: session.userId!, authSessionId: session.authSessionId! }, encryption = async () => ({ secret, keyId });
const store = createQuickBookingStore({ root, encryption, now: () => now, authorize: async () => true });
const client: NativeCalendarClient = { setup: () => ({ configured: true, reason: null }), configuration: () => ({ clientId: "http-test.apps.googleusercontent.com", clientSecret: "synthetic-secret", redirectUri: NATIVE_CALENDAR_REDIRECT }),
  authorizationUrl: p => "https://accounts.google.com/o/oauth2/v2/auth?state=" + p.state,
  exchange: async () => { throw new Error("Unneeded synthetic exchange"); }, refresh: async () => { throw new Error("Unneeded synthetic refresh"); },
  calendars: async (_token, guard) => { await guard(); providerCalls++; return [{ id: "owner@example.test", name: "Synthetic owner calendar", timezone: "America/Chicago", accessRole: "owner" }]; },
  busy: async (_token, _id, _from, _to, guard) => { await guard(); providerCalls++; return []; },
  lookup: async (_token, _b, guard) => { await guard(); providerCalls++; return null; },
  create: async (_token, b, guard) => { await guard(); providerCalls++; createDispatches++; return { providerEventId: invalidReceipt ? "invalid receipt id!" : b.providerEventId!, htmlLink: null, verifiedAt: new Date(now).toISOString() }; },
};
const app = Fastify({ logger: false });
app.addHook("onSend", async request => { if(revokePublicAtSend && request.url.startsWith(publicPath+"/slots")){revokePublicAtSend=false;role="member";} if (!request.url.startsWith(privatePath)) return;
  if (revokeAtSend) { revokeAtSend = false; role = "member"; }
  if (changeAtSend) { changeAtSend = false; await store.transaction(null, "booking", async tx => { await tx.save({ ...tx.doc, settingsRevision: tx.doc.settingsRevision + 1 }); }); }
});
registerQuickBookingRoutes(app, { root, encryption, now: () => now, client, authorize: (request, reply) => { if (request.headers.authorization === "Bearer synthetic-auth") return structuredClone(session); reply.code(401).send({ ok: false, code: "AUTH_REQUIRED" }); return undefined; },
  loadCurrentSession: async () => ({ ...structuredClone(session), memberships: [{ orgId: "client-chicagoshots", orgName: "Synthetic ChicagoShots", role: role as "owner" }] }), canWrite: async () => entitlement, authorizeStanding: async () => role === "owner" && entitlement });
const publicHeaders = { origin: "https://chicagoshots.com", "content-type": "application/json", "sec-fetch-site": "cross-site" }, privateHeaders = { authorization: "Bearer synthetic-auth", origin: "https://app.phantomforce.online", "content-type": "application/json", "x-phantomforce-business": "client-chicagoshots", "x-phantomforce-session": session.authSessionId! };
let checks = 0; const check = (v: unknown, label: string) => { assert(v, label); checks++; };
const request = { idempotencyKey: "synthetic-http-time-request", start: "2026-12-08T10:00:00-06:00", timezone: "America/Chicago", name: "Private synthetic visitor", email: "private-visitor@example.test", phone: "", message: "Synthetic private request context", projectType: "sports", website: "", startedAt: now - 10000 };
try {
  let r = await app.inject({ url: publicPath }); check(r.statusCode === 200 && r.json().requestEnabled && !r.json().enabled, "actual public config supports requested fallback before consent");
  check(r.headers["cache-control"] === "no-store" && r.headers["referrer-policy"] === "no-referrer", "public config privacy headers");
  check(!r.body.includes("@example.test") && !r.body.includes("accessToken") && !r.body.includes("clientSecret"), "public config no credential/calendar/contact inventory");
  const configBody = r.json();
  r = await app.inject({ method: "OPTIONS", url: publicPath + "/requests", headers: { origin: "https://chicagoshots.com" } }); check(r.statusCode === 204 && r.headers["access-control-allow-origin"] === "https://chicagoshots.com", "exact website preflight allowed");
  r = await app.inject({ method: "POST", url: publicPath + "/requests", headers: { ...publicHeaders, origin: "https://evil.example" }, payload: request }); check(r.statusCode === 403, "unapproved public origin denied");
  r = await app.inject({ method: "POST", url: publicPath + "/requests", headers: publicHeaders, payload: request });
  check(r.statusCode === 201 && r.json().booking.status === "requested", "actual public time request creates durable requested row"); const receipt = r.json();
  check(!r.body.includes(request.name) && !r.body.includes(request.email) && !r.body.includes("providerEventId"), "public receipt never echoes contact or invented provider receipt");
  check(Date.parse(receipt.booking.end) - Date.parse(receipt.booking.start) === 900000 && providerCalls === 0, "fixed15minute request has zero provider actions");
  const named = join(root, (await readdir(root)).find(n => /^quick-booking_.*\.json$/u.test(n))!), saved = await readFile(named);
  r = await app.inject({ method: "POST", url: publicPath + "/requests", headers: publicHeaders, payload: { ...request, startedAt: now - 172800000 } }); check(r.statusCode === 200 && r.json().booking.id === receipt.booking.id && (await readFile(named)).equals(saved), "old exact retry uses committed receipt without mutation");
  r = await app.inject({ method: "POST", url: publicPath + "/requests", headers: publicHeaders, payload: { ...request, message: "different context" } }); check(r.statusCode === 409 && r.json().code === "BOOKING_CONFLICT", "edited retry explicit conflict");
  r = await app.inject({ method: "POST", url: publicPath + "/requests", headers: publicHeaders, payload: { ...request, idempotencyKey: "expired-new-request", startedAt: now - 172800000 } }); check(r.statusCode === 400, "new expired form rejected");
  r = await app.inject({ method: "POST", url: publicPath + "/requests", headers: publicHeaders, payload: { ...request, idempotencyKey: "honey-phantom-request", website: "bot" } }); check(r.statusCode === 202 && r.json().received === false && (await readFile(named)).equals(saved), "honeypot gets no fake booking and no persisted row");
  r = await app.inject({ url: privatePath }); check(r.statusCode === 401 && !r.body.includes(request.name), "anonymous manager view denied");
  r = await app.inject({ url: privatePath, headers: { ...privateHeaders, "x-phantomforce-business": "other" } }); check([400, 403, 503].includes(r.statusCode) && !r.body.includes(request.name), "forged workspace never gets private booking");
  r = await app.inject({ url: privatePath, headers: privateHeaders }); check(r.statusCode === 200 && r.json().bookings[0].name === request.name && r.json().counts.totalBookings === 1 && r.json().canManage, "actual manager list shows requested time/context");
  check(r.json().tenant_id === "client-chicagoshots" && r.headers["cache-control"] === "private, no-store", "manager current scope and private headers");
  role = "member"; r = await app.inject({ url: privatePath, headers: privateHeaders }); check(r.statusCode === 403 && !r.body.includes(request.email), "current member cannot read private client details"); role = "owner";
  revokeAtSend = true; r = await app.inject({ url: privatePath, headers: privateHeaders }); check(r.statusCode === 403 && !r.body.includes(request.name), "late role revocation purges original private payload"); role = "owner";
  changeAtSend = true; r = await app.inject({ url: privatePath, headers: privateHeaders }); check(r.statusCode === 409 && !r.body.includes(request.name), "later graph head cannot release stale private payload");
  entitlement = false; r = await app.inject({ url: privatePath, headers: privateHeaders }); check(r.statusCode === 200 && !r.json().canManage, "manager read remains truthful when write entitlement off");
  r = await app.inject({ method: "POST", url: privatePath + "/disconnect", headers: privateHeaders, payload: { expectedVersion: 1 } }); check(r.statusCode === 403, "no mutation when entitlement removed"); entitlement = true;
  r = await app.inject({ method: "POST", url: privatePath + "/start", headers: { ...privateHeaders, origin: "https://evil.example" }, payload: { expectedVersion: 1 } }); check(r.statusCode === 403, "manager CSRF origin enforced");
  await store.transaction(null, "settings", async tx => { await tx.save({ ...tx.doc, connection: { ownerUserId: actor.userId, clientId: client.configuration().clientId, subject: "synthetic-subject", email: "owner@example.test", tokens: { accessToken: "synthetic-access", refreshToken: "synthetic-refresh", expiresAt: now + 3600000, scopes: [...NATIVE_CALENDAR_SCOPES] }, calendars: [{ id: "owner@example.test", name: "Synthetic owner calendar", timezone: "America/Chicago", accessRole: "owner" }], connectedAt: new Date(now).toISOString() }, settings: { ...defaultQuickBookingSettings(), enabled: true, minNoticeHours: 1, bufferMinutes: 0, calendarId: "owner@example.test", weekly: [{ weekday: 1, start: "09:00", end: "10:00" }] }, settingsRevision: tx.doc.settingsRevision + 1 }); });
  r = await app.inject({ url: publicPath }); const liveConfig = r.json(); check(r.statusCode === 200 && liveConfig.enabled, "actual config reflects only enabled verified source");
  r = await app.inject({ url: publicPath + "/slots?from=2026-12-07&to=2026-12-07" }); const slotReply = r.json(); check(r.statusCode === 200 && slotReply.slots.length === 4 && !r.body.includes("owner@example.test"), "actual public availability is busy-only");
  revokePublicAtSend = true; r = await app.inject({url:publicPath+"/slots?from=2026-12-07&to=2026-12-07"}); check(r.statusCode===403&&!r.body.includes("slotId"),"public provider view is fenced after late standing-role revocation"); role="owner";
  const slot = slotReply.slots[0], bookingBody = { ...request, slotId: slot.slotId, idempotencyKey: "http-verified-booking" }; delete (bookingBody as any).start; delete (bookingBody as any).timezone;
  r = await app.inject({ method: "POST", url: publicPath + "/bookings", headers: publicHeaders, payload: bookingBody }); const confirmation = r.json(); check(r.statusCode === 201 && confirmation.booking.status === "confirmed", "actual POST confirms only injected verified provider receipt");
  r = await app.inject({ method: "POST", url: publicPath + "/bookings", headers: publicHeaders, payload: { ...bookingBody, idempotencyKey: "http-slot-now-taken" } }); check(r.statusCode === 409 && r.json().code === "BOOKING_SLOT_TAKEN", "actual error DTO exposes exact definitive slot conflict code");
  invalidReceipt = true; const invalidBody={...bookingBody,slotId:slotReply.slots[1].slotId,idempotencyKey:"posteffect-invalid-receipt"};
  r = await app.inject({method:"POST",url:publicPath+"/bookings",headers:publicHeaders,payload:invalidBody});
  check(r.statusCode===503&&r.json().code!=="BOOKING_INPUT","post-effect receipt schema failure never becomes preclaim input400");
  r=await app.inject({url:privatePath,headers:privateHeaders}); check(r.json().bookings.some((b:any)=>b.status==="pending"),"post-effect schema failure preserves actual durable pending claim");
  const dispatched=createDispatches; invalidReceipt=false;
  r=await app.inject({method:"POST",url:publicPath+"/bookings",headers:publicHeaders,payload:{...invalidBody,startedAt:now-172800000}});
  check(r.statusCode===202&&r.json().booking.status==="pending"&&createDispatches===dispatched,"old post-effect retry performs lookup only and cannot dispatch again");
  r=await app.inject({url:privatePath,headers:privateHeaders});
  const actualOwnerView=quickBookingEnvelope(r.json(),"client-chicagoshots");
  check(actualOwnerView.bookings.some((b:any)=>b.status==="requested")&&actualOwnerView.bookings.some((b:any)=>b.status==="confirmed")&&actualOwnerView.bookings.some((b:any)=>b.status==="pending"),"actual owner UI parses real requested/confirmed/pending journal views");
  const siteSource = process.env.PHANTOMFORCE_CHICAGOSHOTS_SOURCE;
  if (siteSource) { const site = await import("data:text/javascript;base64," + Buffer.from(await readFile(siteSource, "utf8")).toString("base64"));
    check(site.parseBookingConfig(configBody).requestEnabled, "actual website accepts real requested config");
    check(site.parseBookingReceipt(receipt, { start: receipt.booking.start, end: receipt.booking.end }, request.timezone, "request").status === "requested", "actual website accepts real durable request receipt");
    const c = site.parseBookingConfig(liveConfig); check(site.parseBookingSlots(slotReply, c, "2026-12-07", "2026-12-07").slots.length === 4, "actual website accepts real availability DTO");
    check(site.parseBookingReceipt(confirmation, slot, c.timezone).status === "confirmed", "actual website accepts real verified confirmation DTO");
  }
  console.log(`PASS ${checks} quick-booking actual HTTP checks${siteSource ? " including actual ChicagoShots parser bridge" : ""}; no listener/native API/provider started.`);
} finally { await app.close(); }
