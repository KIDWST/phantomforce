import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { createNativeCalendarClient, type NativeCalendarClient } from "../connectors/native-calendar-client.js";
import { QuickBookingSettingsSchema, QuickBookingRequestSchema, QuickBookingTimeRequestSchema, bookingFail as fail, QuickBookingError, type QuickBookingActor, type QuickBookingDocument, type QuickBookingRecord } from "./quick-booking-schema.js";
import { type QuickBookingStore, type QuickBookingViewFence } from "./quick-booking-storage.js";
import { quickBookingSlots, bookingDay, addBookingDays, bookingOverlaps } from "./quick-booking-slots.js";
const random = () => randomBytes(32).toString("base64url"), hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).refine(s => Number.isFinite(Date.parse(s + "T12:00:00Z")) && new Date(s + "T12:00:00Z").toISOString().slice(0, 10) === s);
export function createQuickBookingService(options: { store: QuickBookingStore; client?: NativeCalendarClient; now?: () => number; authorizeStanding: (userId: string) => Promise<boolean> }) {
  const store = options.store, client = options.client || createNativeCalendarClient(), clock = options.now || Date.now;
  const views = new WeakMap<object, { actor: QuickBookingActor | null; version: number; fence: QuickBookingViewFence; providerOwner?: string }>();
  type Tx = Parameters<Parameters<QuickBookingStore["transaction"]>[2]>[0];
  function issued<T extends object>(tx: Tx, doc: QuickBookingDocument, value: T) { views.set(value, { actor: tx.actor, version: doc.version, fence: tx.viewFence(), ...(tx.actor === null && doc.connection && ("slots" in value || "enabled" in value && value.enabled === true) ? { providerOwner: doc.connection.ownerUserId } : {}) }); return value; }
  const expect = (doc: QuickBookingDocument, version: number) => { if (!Number.isSafeInteger(version) || version !== doc.version) fail("BOOKING_CONFLICT", 409); };
  const safeBooking = (b: QuickBookingRecord) => ({ id: b.id, start: b.start, end: b.end, timezone: b.timezone, status: b.status });
  function metadata(doc: QuickBookingDocument, offset = 0) {
    const setup = client.setup(), source = [...doc.bookings].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)), bookings = source.slice(offset, offset + 200).map(b => ({ ...safeBooking(b), name: b.name, email: b.email, phone: b.phone, message: b.message, projectType: b.projectType, createdAt: b.createdAt, verifiedAt: b.verifiedAt, providerEventId: b.status === "confirmed" ? b.providerEventId : null, htmlLink: b.status === "confirmed" ? b.htmlLink : null, reconciliation: b.status === "pending" || b.status === "attention" ? doc.connection?.subject === b.googleSubject && doc.connection.calendars.some(c => c.id === b.calendarId) ? "available" : "requires_original_calendar_account" : null }));
    return { version: doc.version, state: doc.pending ? doc.pending.expiresAt <= clock() || doc.pending.phase === "exchanging" ? "attention" : "authorizing" : !setup.configured ? "configuration_required" : !doc.connection ? "disconnected" : doc.settings.enabled ? "enabled" : "connected", setup,
      requestEnabled: true, connection: doc.connection ? { email: doc.connection.email, calendarId: doc.settings.calendarId || null } : null,
      pending: doc.pending ? { attemptId: doc.pending.attemptId, phase: doc.pending.phase, expiresAt: doc.pending.expiresAt } : null,
      calendars: doc.connection?.calendars || [], settings: doc.settings, bookings, counts: { totalBookings: source.length, returnedBookings: bookings.length, offset, nextOffset: offset + bookings.length < source.length ? offset + bookings.length : null }, limits: { bookings: 2000, page: 200 },
    };
  }
  function config(doc: QuickBookingDocument) { const settings = doc.settings; return { enabled: !!doc.connection && settings.enabled && client.setup().configured, requestEnabled: true,
    title: "ChicagoShots consultation", timezone: settings.timezone, durationMinutes: settings.durationMinutes, minNoticeHours: settings.minNoticeHours, horizonDays: settings.horizonDays,
    firstDate: bookingDay(clock(), settings.timezone), lastDate: addBookingDays(bookingDay(clock(), settings.timezone), settings.horizonDays), requestDurationMinutes: 15, requestMinNoticeHours: 1, requestHorizonDays: 60,
    privacy: "Contact details are private to ChicagoShots. A preferred-time request is not a confirmed appointment." }; }
  async function standing(doc: QuickBookingDocument) { if (!doc.connection || await options.authorizeStanding(doc.connection.ownerUserId) !== true) fail("BOOKING_AUTHORITY", 403); }
  async function credentials(tx: Tx, value: QuickBookingDocument) {
    let doc = value;
    const guard = async () => { await tx.admit(); await standing(doc); tx.head(); if (!doc.connection || client.configuration().clientId !== doc.connection.clientId) fail("BOOKING_CONFLICT", 409); };
    await guard();
    if (doc.connection!.tokens.expiresAt <= clock() + 60000) {
      if (!doc.connection!.tokens.refreshToken) fail("BOOKING_PROVIDER_AUTHORITY");
      const tokens = await client.refresh(doc.connection!.clientId, doc.connection!.tokens.refreshToken!, doc.connection!.tokens.scopes, guard);
      doc = await tx.save({ ...doc, connection: { ...doc.connection!, tokens } });
    }
    return { doc, token: doc.connection!.tokens.accessToken, guard };
  }
  const reserved = (doc: QuickBookingDocument) => doc.bookings.filter(b => b.status !== "requested");
  function timeCheck(startedAt: number) { const elapsed = clock() - startedAt; if (elapsed < 1500 || elapsed > 86400000) fail("BOOKING_INPUT", 400); }
  const receiptMessage = (b: QuickBookingRecord) => b.status === "confirmed" ? "Your consultation is confirmed in the ChicagoShots calendar." : b.status === "requested" ? "Your preferred time was saved for ChicagoShots to review. It is not confirmed or reserved." : "Your request is saved, but calendar confirmation is not yet verified. Check this same request before choosing another time.";
  function bookingResult(tx: Tx, doc: QuickBookingDocument, b: QuickBookingRecord, replayed: boolean) { return issued(tx, doc, { booking: safeBooking(b), message: receiptMessage(b), replayed }); }
  async function reconcile(tx: Tx, initial: QuickBookingDocument, booking: QuickBookingRecord) {
    let doc = initial;
    if (booking.status === "requested" || booking.status === "confirmed") return { doc, booking };
    if (!doc.connection || booking.googleSubject !== doc.connection.subject || !doc.connection.calendars.some(c => c.id === booking.calendarId)) return { doc, booking };
    try { const access = await credentials(tx, doc); doc = access.doc; const receipt = await client.lookup(access.token, booking, access.guard);
      if (receipt) { const next = { ...booking, ...receipt, status: "confirmed" as const, updatedAt: new Date(clock()).toISOString(), lastError: null }; doc = await tx.save({ ...doc, bookings: doc.bookings.map(b => b.id === booking.id ? next : b) }); return { doc, booking: next }; }
    } catch (error) { if (error instanceof QuickBookingError && ["BOOKING_AUTHORITY", "BOOKING_CONFLICT"].includes(error.code)) throw error; }
    return { doc, booking };
  }
  return {
    status: (actor: QuickBookingActor, offset = 0) => store.transaction(actor, "read", tx => issued(tx, tx.doc, metadata(tx.doc, z.number().int().min(0).max(2000).parse(offset)))),
    publicConfig: () => store.transaction(null, "read", async tx => { const value = config(tx.doc); if (value.enabled) await standing(tx.doc); return issued(tx, tx.doc, value); }),
    async prepareViewFence(value: object) { const view = views.get(value); if (!view) fail("BOOKING_CONFLICT", 409); const fence = await store.prepareViewFence(view.actor, view.version); if (view.providerOwner && await options.authorizeStanding(view.providerOwner) !== true) fail("BOOKING_AUTHORITY", 403); view.fence.assertCurrent(); return fence; },
    async start(actor: QuickBookingActor, expectedVersion: number) { const c = client.configuration(); return store.transaction(actor, "start", async tx => { expect(tx.doc, expectedVersion); const state = random(), nonce = random(), verifier = randomBytes(48).toString("base64url"), attemptId = random(), expiresAt = clock() + 600000;
      const doc = await tx.save({ ...tx.doc, pending: { attemptId, actor, clientId: c.clientId, stateDigest: hash(state), nonce, verifier, phase: "pending", expiresAt } });
      return issued(tx, doc, { version: doc.version, attemptId, state, expiresAt, authorizationUrl: client.authorizationUrl({ state, nonce, challenge: createHash("sha256").update(verifier).digest("base64url") }) }); }); },
    complete: (actor: QuickBookingActor, input: { attemptId: string; state: string; code: string }) => store.transaction(actor, "complete", async tx => {
      const pending = tx.doc.pending;
      if (!pending || pending.attemptId !== input.attemptId || pending.stateDigest !== hash(input.state) || pending.phase !== "pending" || JSON.stringify(pending.actor) !== JSON.stringify(actor) || pending.expiresAt <= clock()) fail("BOOKING_CONFLICT", 409);
      let doc = await tx.save({ ...tx.doc, pending: { ...pending, phase: "exchanging" } });
      const guard = async () => { await tx.admit(); tx.head(); if (pending.clientId !== client.configuration().clientId || pending.expiresAt <= clock()) fail("BOOKING_CONFLICT", 409); };
      const exchanged = await client.exchange({ clientId: pending.clientId, nonce: pending.nonce, verifier: pending.verifier, code: input.code }, guard), calendars = await client.calendars(exchanged.tokens.accessToken, guard); await guard();
      doc = await tx.save({ ...doc, epoch: random(), pending: null, settings: { ...doc.settings, enabled: false, calendarId: "" }, settingsRevision: doc.settingsRevision + 1,
        connection: { ...exchanged, ownerUserId: actor.userId, clientId: pending.clientId, calendars, connectedAt: new Date(clock()).toISOString() } });
      return issued(tx, doc, metadata(doc));
    }),
    calendars: (actor: QuickBookingActor, expectedVersion: number) => store.transaction(actor, "provider", async tx => { expect(tx.doc, expectedVersion); const access = await credentials(tx, tx.doc), calendars = await client.calendars(access.token, access.guard), current = access.doc;
      const retained = calendars.some(c => c.id === current.settings.calendarId), doc = await tx.save({ ...current, connection: { ...current.connection!, calendars }, ...(!retained ? { settings: { ...current.settings, enabled: false, calendarId: "" }, settingsRevision: current.settingsRevision + 1 } : {}) }); return issued(tx, doc, metadata(doc)); }),
    settings: (actor: QuickBookingActor, expectedVersion: number, input: unknown) => { const settings = QuickBookingSettingsSchema.parse(structuredClone(input)); return store.transaction(actor, "settings", async tx => {
      expect(tx.doc, expectedVersion); let doc = tx.doc;
      if (settings.enabled || settings.calendarId) { const access = await credentials(tx, doc), calendars = await client.calendars(access.token, access.guard); doc = access.doc;
        if (!calendars.some(c => c.id === settings.calendarId)) fail("BOOKING_INPUT", 400); doc = { ...doc, connection: { ...doc.connection!, calendars } }; }
      doc = await tx.save({ ...doc, settings, settingsRevision: doc.settingsRevision + 1 }); return issued(tx, doc, metadata(doc)); }); },
    disconnect: (actor: QuickBookingActor, expectedVersion: number) => store.transaction(actor, "disconnect", async tx => { expect(tx.doc, expectedVersion); const doc = await tx.save({ ...tx.doc, epoch: random(), pending: null, connection: null, settings: { ...tx.doc.settings, enabled: false, calendarId: "" }, settingsRevision: tx.doc.settingsRevision + 1 }); return issued(tx, doc, metadata(doc)); }),
    async slots(from: string, to: string) { daySchema.parse(from); daySchema.parse(to); if (from > to || Date.parse(to) - Date.parse(from) > 13 * 86400000) fail("BOOKING_INPUT", 400);
      return store.transaction(null, "provider", async tx => { if (!config(tx.doc).enabled) fail("BOOKING_DISABLED"); const access = await credentials(tx, tx.doc), doc = access.doc;
        const all = quickBookingSlots(doc, clock(), from, to), busy = all.length ? await client.busy(access.token, doc.settings.calendarId, new Date(Date.parse(all[0]!.start) - doc.settings.bufferMinutes * 60000).toISOString(), new Date(Date.parse(all[all.length - 1]!.end) + doc.settings.bufferMinutes * 60000).toISOString(), access.guard) : [];
        const available = all.filter(s => ![...busy, ...reserved(doc)].some(b => bookingOverlaps(s, b, doc.settings.bufferMinutes)));
        return issued(tx, doc, { timezone: doc.settings.timezone, durationMinutes: doc.settings.durationMinutes, from, to, observedAt: new Date(clock()).toISOString(), slots: available.slice(0, 200), truncated: available.length > 200, limit: 200 }); }); },
    request: (raw: unknown) => { const fields = QuickBookingTimeRequestSchema.parse(structuredClone(raw)); if (fields.website) return Promise.resolve({ received: false });
      return store.transaction(null, "booking", async tx => { const keyHash = hash(["request", fields.idempotencyKey]), start = new Date(fields.start).toISOString(), end = new Date(Date.parse(start) + 15 * 60000).toISOString(), contentHash = hash(["request", start, end, fields.timezone, fields.name, fields.email, fields.phone, fields.message, fields.projectType]);
        const prior = tx.doc.bookings.find(b => b.keyHash === keyHash); if (prior) { if (prior.contentHash !== contentHash) fail("BOOKING_CONFLICT", 409); return bookingResult(tx, tx.doc, prior, true); }
        timeCheck(fields.startedAt);
        if (Date.parse(start) < clock() + 3600000 || Date.parse(start) > clock() + 60 * 86400000) fail("BOOKING_INPUT", 400); if (tx.doc.bookings.length >= 2000) fail("BOOKING_CAPACITY", 409);
        const stamp = new Date(clock()).toISOString(), booking: QuickBookingRecord = { id: random(), keyHash, contentHash, slotId: random(), start, end, timezone: fields.timezone, name: fields.name, email: fields.email, phone: fields.phone, message: fields.message, projectType: fields.projectType, calendarId: "unassigned", googleSubject: null, epoch: tx.doc.epoch, status: "requested", createdAt: stamp, updatedAt: stamp, providerEventId: null, verifiedAt: null, htmlLink: null, lastError: null }, doc = await tx.save({ ...tx.doc, bookings: [...tx.doc.bookings, booking] }); return bookingResult(tx, doc, booking, false);
      }); },
    book: (raw: unknown) => { const fields = QuickBookingRequestSchema.parse(structuredClone(raw)); if (fields.website) return Promise.resolve({ received: false });
      return store.transaction(null, "booking", async tx => { let doc = tx.doc; const keyHash = hash(["booking", fields.idempotencyKey]), contentHash = hash(["booking", fields.slotId, fields.name, fields.email, fields.phone, fields.message, fields.projectType]), prior = doc.bookings.find(b => b.keyHash === keyHash);
        if (prior) { if (prior.contentHash !== contentHash) fail("BOOKING_CONFLICT", 409); const current = await reconcile(tx, doc, prior); return bookingResult(tx, current.doc, current.booking, true); }
        timeCheck(fields.startedAt);
        if (!config(doc).enabled) fail("BOOKING_DISABLED"); if (doc.bookings.length >= 2000) fail("BOOKING_CAPACITY", 409);
        const slot = quickBookingSlots(doc, clock()).find(s => s.slotId === fields.slotId); if (!slot || reserved(doc).some(b => bookingOverlaps(slot, b, doc.settings.bufferMinutes))) fail("BOOKING_SLOT_TAKEN", 409);
        const access = await credentials(tx, doc); doc = access.doc;
        const busy = await client.busy(access.token, doc.settings.calendarId, new Date(Date.parse(slot.start) - doc.settings.bufferMinutes * 60000).toISOString(), new Date(Date.parse(slot.end) + doc.settings.bufferMinutes * 60000).toISOString(), access.guard);
        if (busy.some(b => bookingOverlaps(slot, b, doc.settings.bufferMinutes))) fail("BOOKING_SLOT_TAKEN", 409);
        const id = random(), stamp = new Date(clock()).toISOString(), booking: QuickBookingRecord = { id, keyHash, contentHash, ...slot, timezone: doc.settings.timezone, name: fields.name, email: fields.email, phone: fields.phone, message: fields.message, projectType: fields.projectType, calendarId: doc.settings.calendarId, googleSubject: doc.connection!.subject, epoch: doc.epoch, status: "pending", createdAt: stamp, updatedAt: stamp, providerEventId: "pf" + hash(["event", id]), verifiedAt: null, htmlLink: null, lastError: null };
        doc = await tx.save({ ...doc, bookings: [...doc.bookings, booking] });
        let next: QuickBookingRecord = booking;
        try { const receipt = await client.create(access.token, booking, access.guard); if (!receipt) fail("BOOKING_RECEIPT_MISMATCH"); next = { ...booking, ...receipt, status: "confirmed", lastError: null, updatedAt: new Date(clock()).toISOString() }; }
        catch (error) { if (error instanceof QuickBookingError && ["BOOKING_AUTHORITY", "BOOKING_CONFLICT"].includes(error.code)) throw error; next = { ...booking, status: "attention", updatedAt: new Date(clock()).toISOString(), lastError: "provider_unavailable" }; }
        doc = await tx.save({ ...doc, bookings: doc.bookings.map(b => b.id === id ? next : b) }); return bookingResult(tx, doc, next, false);
      }); },
    reconcile: (actor: QuickBookingActor, expectedVersion: number, bookingId: string) => store.transaction(actor, "provider", async tx => { expect(tx.doc, expectedVersion); const b = tx.doc.bookings.find(b => b.id === bookingId); if (!b) fail("BOOKING_INPUT", 404); const current = await reconcile(tx, tx.doc, b); return issued(tx, current.doc, metadata(current.doc)); }),
  };
}
export type QuickBookingService = ReturnType<typeof createQuickBookingService>;
