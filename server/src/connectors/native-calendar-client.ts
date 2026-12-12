/** Pinned Google Calendar transport. No Gmail/YouTube grant or feature is reused. */
import { z } from "zod";
import { verifyGoogleIdToken } from "./google-oidc.js";
import { GOOGLE_TASKS_ORIGIN, GOOGLE_TASKS_READ_SCOPE, googleTaskWindow, listGoogleDueTasks } from "./google-due-tasks.js";
import { bookingFail as fail, QuickBookingCalendarSchema, CalendarTokensSchema, type QuickBookingRecord } from "../business-workspaces/quick-booking-schema.js";
export const NATIVE_CALENDAR_REDIRECT = "https://app.phantomforce.online/app/google-mailbox-callback.html";
export const NATIVE_CALENDAR_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/calendar.events.owned", "https://www.googleapis.com/auth/calendar.calendarlist.readonly", "https://www.googleapis.com/auth/calendar.freebusy"] as const;
// Google can report the equivalent UserInfo URI after an OIDC email grant.
function normalizeGoogleScopes(scopes: readonly string[]): string[] {
  return scopes.map(scope => scope === "https://www.googleapis.com/auth/userinfo.email" ? "email" : scope);
}
const configuration = z.object({ clientId: z.string().max(300).regex(/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/u), clientSecret: z.string().min(8).max(4096).regex(/^[\x21-\x7e]+$/u), redirectUri: z.literal(NATIVE_CALENDAR_REDIRECT) }).strict();
export type NativeCalendarClientConfiguration = z.infer<typeof configuration>;
/** Server-only getter; callers expose only nativeCalendarSetupStatus. No implicit app selection. */
export function configuredNativeCalendarClient(env: Record<string, string | undefined> = process.env) {
  const raw = env.PHANTOMFORCE_CALENDAR_GOOGLE_CLIENT;
  if (!raw) return null;
  if (Buffer.byteLength(raw) > 8192) fail("BOOKING_SETUP_REQUIRED");
  try { return configuration.parse(JSON.parse(raw)); } catch { return fail("BOOKING_SETUP_REQUIRED"); }
}
export function nativeCalendarSetupStatus(getClient = configuredNativeCalendarClient) { try { return getClient() ? { configured: true, reason: null } : { configured: false, reason: "calendar_client_unconfigured" as const }; } catch { return { configured: false, reason: "calendar_client_invalid" as const }; } }
export type NativeCalendarClient = ReturnType<typeof createNativeCalendarClient>;
export function createNativeCalendarClient(options: { fetcher?: typeof fetch; now?: () => number; timeoutMs?: number; configuration?: () => NativeCalendarClientConfiguration | null } = {}) {
  const fetcher = options.fetcher || fetch, now = options.now || Date.now, timeout = options.timeoutMs ?? 8000, getConfig = options.configuration || configuredNativeCalendarClient;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 10000) fail("BOOKING_INPUT", 400);
  const client = () => { const c = getConfig(); if (!c) return fail("BOOKING_SETUP_REQUIRED"); return configuration.parse(c); };
  async function request(url: string, init: RequestInit, beforeRequest: () => Promise<void>, allow404 = false): Promise<{ status: number; body: Record<string, unknown> }> {
    const u = new URL(url); if (u.origin !== "https://www.googleapis.com" && u.origin !== GOOGLE_TASKS_ORIGIN && url !== "https://oauth2.googleapis.com/token") fail();
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
    const operation = (async () => { await beforeRequest();
      const response = await fetcher(url, { ...init, signal: controller.signal, credentials: "omit", redirect: "error", cache: "no-store" });
      if (response.redirected || response.url && response.url !== url) { void response.body?.cancel().catch(() => {}); fail(); }
      const reader = response.body?.getReader(); if (!reader) fail(); let size = 0; const chunks: Uint8Array[] = [];
      try { for (;;) { const r = await reader.read(); if (r.done) break; size += r.value.byteLength; if (controller.signal.aborted || size > 1024 * 1024) fail(); chunks.push(r.value); } }
      finally { void reader.cancel().catch(() => {}); }
      await beforeRequest(); if (controller.signal.aborted) fail();
      let body: Record<string, unknown>; try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); if (!body || typeof body !== "object" || Array.isArray(body)) fail(); } catch { return fail(); }
      if (!response.ok && !(allow404 && [404, 409].includes(response.status))) fail(response.status === 401 || response.status === 403 ? "BOOKING_PROVIDER_AUTHORITY" : "BOOKING_PROVIDER_UNAVAILABLE");
      return { status: response.status, body };
    })();
    try { return await Promise.race([operation, new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(Object.assign(new Error("Calendar unavailable"), { code: "BOOKING_PROVIDER_UNAVAILABLE" })); }, timeout); })]); }
    finally { clearTimeout(timer); }
  }
  const api = (path: string) => "https://www.googleapis.com/calendar/v3/" + path;
  const authenticated = (token: string, body?: unknown): RequestInit => ({ method: body === undefined ? "GET" : "POST", headers: { authorization: "Bearer " + token, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  function tokens(body: Record<string, unknown>, previousRefresh?: string, previousScopes?: readonly string[]) {
    const scopes = typeof body.scope === "string" ? body.scope.split(" ").filter(Boolean) : body.scope === undefined ? previousScopes ?? [] : [];
    const parsed = CalendarTokensSchema.parse({ accessToken: body.access_token, refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : previousRefresh,
      expiresAt: now() + z.number().int().min(60).max(86400).parse(body.expires_in) * 1000, scopes: normalizeGoogleScopes(scopes) });
    if (body.token_type !== "Bearer" || !NATIVE_CALENDAR_SCOPES.every(s => parsed.scopes.includes(s))) fail("BOOKING_PROVIDER_AUTHORITY"); return parsed;
  }
  function verifiedEvent(body: Record<string, unknown>, booking: QuickBookingRecord) {
    const start = body.start as { dateTime?: unknown } | undefined, end = body.end as { dateTime?: unknown } | undefined, ext = body.extendedProperties as { private?: Record<string, unknown> } | undefined;
    if (body.id !== booking.providerEventId || body.status !== "confirmed" || Date.parse(String(start?.dateTime)) !== Date.parse(booking.start) || Date.parse(String(end?.dateTime)) !== Date.parse(booking.end)
      || ext?.private?.phantomforceBooking !== booking.id || ext.private.phantomforceDigest !== booking.contentHash) fail("BOOKING_RECEIPT_MISMATCH");
    let htmlLink: string | null = null; try { const u = new URL(String(body.htmlLink)); if (u.href.length <= 2048 && u.protocol === "https:" && ["www.google.com", "calendar.google.com"].includes(u.hostname) && !u.username && !u.password && u.pathname.startsWith("/calendar/")) htmlLink = u.href; } catch { /* Optional, never an arbitrary provider link. */ }
    return { providerEventId: booking.providerEventId, htmlLink, verifiedAt: new Date(now()).toISOString() };
  }
  return {
    setup: () => nativeCalendarSetupStatus(getConfig),
    configuration: client,
    authorizationUrl(input: { state: string; nonce: string; challenge: string; includeTasks?: boolean }) {
      const c = client(), scopes = input.includeTasks ? [...NATIVE_CALENDAR_SCOPES, GOOGLE_TASKS_READ_SCOPE] : NATIVE_CALENDAR_SCOPES;
      return "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({ client_id: c.clientId, redirect_uri: c.redirectUri, response_type: "code", scope: scopes.join(" "), state: input.state, nonce: input.nonce, code_challenge: input.challenge, code_challenge_method: "S256", access_type: "offline", prompt: "consent" });
    },
    async exchange(input: { clientId: string; code: string; verifier: string; nonce: string }, beforeRequest: () => Promise<void>) {
      const c = client(); if (c.clientId !== input.clientId) fail("BOOKING_CONFLICT", 409);
      const result = await request("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams({ grant_type: "authorization_code", client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: c.redirectUri, code: input.code, code_verifier: input.verifier }) }, beforeRequest);
      const identity = await verifyGoogleIdToken(result.body.id_token, { clientId: c.clientId, nonce: input.nonce }, { now, timeoutMs: Math.min(timeout, 5000), fetcher: async (...args) => { await beforeRequest(); const r = await fetcher(...args); await beforeRequest(); return r; } });
      await beforeRequest(); if (!identity.emailVerified || !identity.email) fail("BOOKING_PROVIDER_AUTHORITY"); return { tokens: tokens(result.body), subject: identity.subject, email: identity.email };
    },
    async refresh(clientId: string, refreshToken: string, priorScopes: readonly string[], beforeRequest: () => Promise<void>) {
      const c = client();
      const scopes = normalizeGoogleScopes(priorScopes);
      if (c.clientId !== clientId || !NATIVE_CALENDAR_SCOPES.every(scope => scopes.includes(scope))) fail("BOOKING_CONFLICT", 409);
      const result = await request("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({ grant_type: "refresh_token", client_id: c.clientId, client_secret: c.clientSecret, refresh_token: refreshToken }),
      }, beforeRequest);
      return tokens(result.body, refreshToken, scopes);
    },
    async dueTasks(accessToken: string, window: ReturnType<typeof googleTaskWindow>, beforeRequest: () => Promise<void>) {
      return listGoogleDueTasks(window, async url => (await request(url.href, authenticated(accessToken), beforeRequest)).body);
    },
    async calendars(accessToken: string, beforeRequest: () => Promise<void>) { const { body } = await request(api("users/me/calendarList?minAccessRole=owner&maxResults=100&showDeleted=false"), authenticated(accessToken), beforeRequest);
      if (!Array.isArray(body.items) || body.items.length > 100 || body.nextPageToken) fail("BOOKING_CAPACITY", 409);
      const list = body.items.map(raw => { const i = raw as Record<string, unknown>; if (i.deleted || i.accessRole !== "owner") fail(); return QuickBookingCalendarSchema.parse({ id: i.id, name: i.summaryOverride || i.summary, timezone: i.timeZone, accessRole: i.accessRole }); });
      if (new Set(list.map(c => c.id)).size !== list.length) fail(); return list;
    },
    async busy(accessToken: string, calendarId: string, from: string, to: string, beforeRequest: () => Promise<void>) { const { body } = await request(api("freeBusy"), authenticated(accessToken, { timeMin: from, timeMax: to, items: [{ id: calendarId }], calendarExpansionMax: 1 }), beforeRequest);
      if (body.timeMin !== undefined && Date.parse(String(body.timeMin)) !== Date.parse(from) || body.timeMax !== undefined && Date.parse(String(body.timeMax)) !== Date.parse(to)) fail();
      const row = (body.calendars as Record<string, { busy?: unknown; errors?: unknown }> | undefined)?.[calendarId]; if (!row || row.errors !== undefined && (!Array.isArray(row.errors) || row.errors.length > 0) || !Array.isArray(row.busy) || row.busy.length > 5000) fail();
      return row.busy.map(v => { const b = z.object({ start: z.string().datetime({ offset: true }), end: z.string().datetime({ offset: true }) }).strict().parse(v); if (Date.parse(b.start) >= Date.parse(b.end)) fail(); return b; });
    },
    async lookup(accessToken: string, booking: QuickBookingRecord, beforeRequest: () => Promise<void>) { const r = await request(api(`calendars/${encodeURIComponent(booking.calendarId)}/events/${booking.providerEventId}`), authenticated(accessToken), beforeRequest, true); return r.status === 404 ? null : verifiedEvent(r.body, booking); },
    async create(accessToken: string, booking: QuickBookingRecord, beforeRequest: () => Promise<void>) { const body = { id: booking.providerEventId, summary: "ChicagoShots consultation", description: `Consultation request\nName: ${booking.name}\nEmail: ${booking.email}\nPhone: ${booking.phone}\nProject: ${booking.projectType}\n${booking.message}`, start: { dateTime: booking.start, timeZone: booking.timezone }, end: { dateTime: booking.end, timeZone: booking.timezone }, visibility: "private", transparency: "opaque", reminders: { useDefault: false }, extendedProperties: { private: { phantomforceBooking: booking.id, phantomforceDigest: booking.contentHash } } };
      const r = await request(api(`calendars/${encodeURIComponent(booking.calendarId)}/events?sendUpdates=none`), authenticated(accessToken, body), beforeRequest, true);
      return r.status === 409 ? this.lookup(accessToken, booking, beforeRequest) : verifiedEvent(r.body, booking);
    },
  };
}
