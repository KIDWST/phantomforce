import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, writeFile, mkdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDecipheriv, createHash, randomBytes } from "node:crypto";
import { createQuickBookingStore } from "../src/business-workspaces/quick-booking-storage.js";
import { createQuickBookingService } from "../src/business-workspaces/quick-booking-service.js";
import { defaultQuickBookingSettings, type QuickBookingActor, type QuickBookingRecord } from "../src/business-workspaces/quick-booking-schema.js";
import { bookingWallInstant, bookingDay, quickBookingSlots } from "../src/business-workspaces/quick-booking-slots.js";
import { NATIVE_CALENDAR_SCOPES, NATIVE_CALENDAR_REDIRECT, type NativeCalendarClient } from "../src/connectors/native-calendar-client.js";
const root = await mkdtemp(join(tmpdir(), "pf-quick-booking-core-")), secret = randomBytes(64).toString("base64url"), keyId = "synthetic-test", now = Date.parse("2026-12-07T12:00:00Z");
const actor: QuickBookingActor = { tenantId: "client-chicagoshots", userId: "synthetic-owner", authSessionId: "synthetic-session-123456" };
let allowed = true, standing = true, encryptedReads = 0, calls = 0, creates = 0, lookups = 0, loseResponse = false;
let exchangeSubject = "synthetic-subject";
let busy: { start: string; end: string }[] = [], event: { providerEventId: string; htmlLink: null; verifiedAt: string } | null = null;
const store = createQuickBookingStore({ root, now: () => now, encryption: async () => { encryptedReads++; return { secret, keyId }; }, authorize: async a => a === null || allowed && a.userId === actor.userId && a.authSessionId === actor.authSessionId });
const client: NativeCalendarClient = {
  setup: () => ({ configured: true, reason: null }), configuration: () => ({ clientId: "synthetic.apps.googleusercontent.com", clientSecret: "synthetic-client-secret", redirectUri: NATIVE_CALENDAR_REDIRECT }),
  authorizationUrl: v => "https://accounts.google.com/o/oauth2/v2/auth?state=" + v.state,
  exchange: async (_v, guard) => { await guard(); calls++; return { email: "synthetic@example.test", subject: exchangeSubject, tokens: { accessToken: "synthetic-access", refreshToken: "synthetic-refresh", expiresAt: now + 3600000, scopes: [...NATIVE_CALENDAR_SCOPES] } }; },
  refresh: async (_c, _r, scopes, guard) => { await guard(); calls++; return { accessToken: "synthetic-refreshed", refreshToken: "synthetic-refresh", expiresAt: now + 3600000, scopes: [...scopes] }; },
  calendars: async (_t, guard) => { await guard(); calls++; return [{ id: "synthetic@example.test", name: "Synthetic calendar", timezone: "America/Chicago", accessRole: "owner" }]; },
  busy: async (_t, _id, _from, _to, guard) => { await guard(); calls++; return busy; },
  lookup: async (_t, _b, guard) => { await guard(); lookups++; return event; },
  create: async (_t, b, guard) => { await guard(); creates++;
    // Independent read/decrypt proves the pending claim reached the actual named file BEFORE the send.
    const saved = await plaintext(); assert(saved.bookings.some((v: QuickBookingRecord) => v.id === b.id && v.status === "pending"));
    event = { providerEventId: b.providerEventId!, htmlLink: null, verifiedAt: new Date(now).toISOString() };
    if (loseResponse) throw new Error("Synthetic lost provider response"); return event;
  },
};
const service = createQuickBookingService({ store, client, now: () => now, authorizeStanding: async () => standing });
const dataPath = async () => join(root, (await readdir(root)).find(n => /^quick-booking_.*\.json$/u.test(n))!);
async function plaintext() { const e = JSON.parse(await readFile(await dataPath(), "utf8")), key = createHash("sha256").update("phantomforce.quick-booking.custody.key.v1\0").update(secret).digest(), d = createDecipheriv("aes-256-gcm", key, Buffer.from(e.iv, "hex")); d.setAAD(Buffer.from(JSON.stringify([e.purpose, e.owner, e.revision, e.keyId]))); d.setAuthTag(Buffer.from(e.tag, "hex")); return JSON.parse(Buffer.concat([d.update(Buffer.from(e.ciphertext, "base64")), d.final()]).toString()); }
let checks = 0;
const check = (v: unknown, label: string) => { assert(v, label); checks++; };
async function reject(work: () => unknown, code?: string) { await assert.rejects(async () => work(), code ? (e: any) => e.code === code : undefined); checks++; }
const request = { idempotencyKey: "synthetic-request-1", start: "2026-12-08T10:00:00-06:00", timezone: "America/Chicago", name: "Synthetic visitor", email: "visitor@example.test", phone: "", message: "A synthetic consultation request", projectType: "sports", website: "", startedAt: now - 10000 };
const config = await service.publicConfig(); check(!config.enabled && config.requestEnabled, "disabled calendar still supports verified durable time requests"); check(calls === 0, "config has no provider calls");
const requested = await service.request(request); check("booking" in requested && requested.booking.status === "requested", "time request is never confirmed");
check("booking" in requested && Date.parse(requested.booking.end) - Date.parse(requested.booking.start) === 900000, "request end is server-fixed15minutes");
const firstBytes = await readFile(await dataPath());
await service.request({ ...request, startedAt: now - 172800000 }); check((await readFile(await dataPath())).equals(firstBytes), "exact request replay leaves ciphertext and version unchanged");
check(calls === 0 && creates === 0, "durable requests never call Google");
check(!firstBytes.toString().includes(request.email) && !firstBytes.toString().includes(request.name), "contact fields encrypted on disk");
await reject(() => service.request({ ...request, message: "changed payload" }), "BOOKING_CONFLICT"); check((await readFile(await dataPath())).equals(firstBytes), "changed retry preserves old file");
await reject(() => service.request({ ...request, idempotencyKey: "synthetic-past", start: "2026-12-07T11:00:00Z" }), "BOOKING_INPUT");
await reject(() => service.request({ ...request, idempotencyKey: "synthetic-future", start: "2027-12-07T11:00:00Z" }), "BOOKING_INPUT");
await reject(() => service.request({ ...request, timezone: "Invalid/Zone" }));
await reject(() => service.request({ ...request, start: "2026-12-08T10:00:00" }));
await reject(() => service.request({ ...request, tenantId: "other" }));
const status = await service.status(actor); check(status.bookings[0]!.email === request.email && status.counts.totalBookings === 1, "exact private calendar shows timed request");
const originalView = await service.prepareViewFence(status); await service.request({ ...request, idempotencyKey: "synthetic-request-2" }); assert.throws(() => originalView.assertCurrent()); checks++;
allowed = false; const readsBefore = encryptedReads; await reject(() => service.status(actor), "BOOKING_AUTHORITY"); check(encryptedReads === readsBefore, "revoked actor rejected before decrypt"); allowed = true;
await reject(() => service.status({ ...actor, tenantId: "other" } as QuickBookingActor));
let v = (await service.status(actor)).version;
const started = await service.start(actor, v); check(started.authorizationUrl.startsWith("https://accounts.google.com/"), "explicit start produces fixed Google host");
await reject(() => service.complete({ ...actor, authSessionId: "other-session" }, { attemptId: started.attemptId, state: started.state, code: "synthetic-code" }), "BOOKING_AUTHORITY");
await reject(() => service.complete(actor, { attemptId: started.attemptId, state: "wrong", code: "synthetic-code" }), "BOOKING_CONFLICT");
const connected = await service.complete(actor, { attemptId: started.attemptId, state: started.state, code: "synthetic-code" }); check(connected.state === "connected" && !connected.settings.enabled, "successful consent still leaves schedule paused");
await reject(() => service.complete(actor, { attemptId: started.attemptId, state: started.state, code: "synthetic-code" }), "BOOKING_CONFLICT");
const settings = { ...defaultQuickBookingSettings(), enabled: true, calendarId: "synthetic@example.test", minNoticeHours: 1, bufferMinutes: 0, weekly: [{ weekday: 1, start: "09:00", end: "10:00" }] };
const enabled = await service.settings(actor, connected.version, settings); check(enabled.state === "enabled", "owner explicitly enables verified selected calendar");
await reject(() => service.settings(actor, connected.version, settings), "BOOKING_CONFLICT");
await reject(() => service.settings(actor, enabled.version, { ...settings, weekly: [{ weekday: 1, start: "09:00", end: "10:00" }, { weekday: 1, start: "09:30", end: "11:00" }] }));
busy = [{ start: "2026-12-07T09:00:00-06:00", end: "2026-12-07T09:15:00-06:00" }];
const slots = await service.slots("2026-12-07", "2026-12-07"); check(slots.slots.length === 3 && slots.slots[0]!.start === "2026-12-07T15:15:00.000Z", "provider busy interval removes exact slot");
check(!JSON.stringify(slots).includes("Synthetic calendar") && !JSON.stringify(slots).includes(request.email), "public slots expose no event/contact details");
const body = { idempotencyKey: "synthetic-booking-1", slotId: slots.slots[0]!.slotId, name: "Booking visitor", email: "booking@example.test", website: "", startedAt: now - 10000 };
const booked = await service.book(body); check("booking" in booked && booked.booking.status === "confirmed" && creates === 1, "confirmed only after durable claim and provider receipt");
const replay = await service.book(body); check("booking" in replay && replay.booking.status === "confirmed" && creates === 1, "exact confirmed replay never dispatches twice");
await reject(() => service.book({ ...body, name: "Changed visitor" }), "BOOKING_CONFLICT");
await reject(() => service.book({ ...body, idempotencyKey: "other-same-slot" }), "BOOKING_SLOT_TAKEN");
const concurrent = await Promise.allSettled([service.book({ ...body, slotId: slots.slots[1]!.slotId, idempotencyKey: "synthetic-race-a" }), service.book({ ...body, slotId: slots.slots[1]!.slotId, idempotencyKey: "synthetic-race-b" })]);
check(concurrent.filter(r => r.status === "fulfilled").length === 1 && creates === 2, "serialized actual journal prevents competing public claims");
loseResponse = true;
const unknownBody = { ...body, slotId: slots.slots[2]!.slotId, idempotencyKey: "lost-provider-response" }, unknown = await service.book(unknownBody);
check("booking" in unknown && unknown.booking.status === "attention" && creates === 3, "unknown write retained as attention");
const lostEvent = event; event = null;
const oldUnknown = await service.book({ ...unknownBody, startedAt: now - 172800000 });
check("booking" in oldUnknown && oldUnknown.booking.status === "attention" && creates === 3 && lookups === 1, "old unknown write remains reconcilable after24h without reinsertion");
exchangeSubject = "different-principal";
let reconnectStart = await service.start(actor, (await service.status(actor)).version);
await service.complete(actor, {attemptId:reconnectStart.attemptId,state:reconnectStart.state,code:"synthetic-reconnect"});
const wrongPrincipal = await service.book({...unknownBody,startedAt:now-172800000});
check("booking" in wrongPrincipal && wrongPrincipal.booking.status === "attention" && lookups === 1, "new unrelated Google principal cannot reconcile old grant's pending event");
check((await service.status(actor)).bookings.find(b=>"booking" in unknown && b.id===unknown.booking.id)?.reconciliation === "requires_original_calendar_account", "private view explicitly identifies original-account recovery requirement");
exchangeSubject = "synthetic-subject";
reconnectStart = await service.start(actor, (await service.status(actor)).version);
await service.complete(actor, {attemptId:reconnectStart.attemptId,state:reconnectStart.state,code:"synthetic-reconnect"});
event = lostEvent;
const freshStore = createQuickBookingStore({ root, now: () => now, encryption: async () => ({ secret, keyId }), authorize: async () => true });
const restarted = createQuickBookingService({ store: freshStore, client, now: () => now, authorizeStanding: async () => standing });
const recovered = await restarted.book({...unknownBody,startedAt:now-172800000}); check("booking" in recovered && recovered.booking.status === "confirmed" && creates === 3 && lookups === 2, "fresh process reconciles deterministic event without reinsertion");
check((await service.status(actor)).bookings.filter(b => b.status === "requested").length === 2, "requested rows never retagged as provider bookings");
await service.settings(actor,(await service.status(actor)).version,settings);
standing = false; await reject(() => service.slots("2026-12-07", "2026-12-07"), "BOOKING_AUTHORITY"); standing = true;
const beforeDisconnect = await service.status(actor), fence = await service.prepareViewFence(beforeDisconnect);
const disconnected = await service.disconnect(actor, beforeDisconnect.version); check(!disconnected.settings.enabled && disconnected.bookings.length === 5, "disconnect preserves exact requested and confirmed history");
assert.throws(() => fence.assertCurrent()); checks++;
check(bookingWallInstant("2027-03-14", 150, "America/Chicago") === null, "nonexistent spring wall clock not offered");
check(bookingWallInstant("2026-11-01", 90, "America/Chicago") === null, "ambiguous fall wall clock not offered");
check(bookingDay(Date.parse("2026-12-07T01:00Z"), "America/Chicago") === "2026-12-06", "service dates use configured calendar zone");
const plain = await plaintext(); check(quickBookingSlots(plain, now).every(b => b.start < b.end), "generated intervals have actual valid order");
const originalCipher = await readFile(await dataPath()); await writeFile((await dataPath()) + ".pending", "unknown residue"); await reject(() => service.status(actor), "BOOKING_RECOVERY_REQUIRED"); check((await readFile(await dataPath())).equals(originalCipher), "unknown pending and original ciphertext preserved");
const linkParent = await mkdtemp(join(tmpdir(), "pf-quick-booking-link-")), target = join(linkParent, "target"), linked = join(linkParent, "linked"); await mkdir(target); await symlink(target, linked, process.platform === "win32" ? "junction" : "dir");
assert.throws(() => createQuickBookingStore({ root: linked, authorize: async () => true })); checks++;
console.log(`PASS ${checks} quick-booking core checks; synthetic encrypted roots retained; no actual providers or private data.`);
