/** Dedicated, opt-in consultation scheduling. Existing studio shoots are separate. */
import { z } from "zod";
export const bookingOpaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
export const bookingText = (max: number) => z.string().trim().max(max).regex(/^[^\u0000-\u001f\u007f]*$/u);
export const bookingTimezone = z.string().min(1).max(100).refine(s => { try { new Intl.DateTimeFormat("en", { timeZone: s }); return !/^[+-]/u.test(s); } catch { return false; } });
const minute = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u);
export const QuickBookingSettingsSchema = z.object({ enabled: z.boolean(), calendarId: bookingText(1024), timezone: bookingTimezone,
  durationMinutes: z.union([z.literal(15), z.literal(30), z.literal(45), z.literal(60)]), bufferMinutes: z.number().int().min(0).max(60),
  minNoticeHours: z.number().int().min(1).max(168), horizonDays: z.number().int().min(1).max(60),
  weekly: z.array(z.object({ weekday: z.number().int().min(0).max(6), start: minute, end: minute }).strict()).max(14),
}).strict().superRefine((s, ctx) => {
  for (let i = 0; i < s.weekly.length; i++) { const a = s.weekly[i]!;
    if (a.start >= a.end || (+a.end.slice(0, 2) * 60 + +a.end.slice(3)) - (+a.start.slice(0, 2) * 60 + +a.start.slice(3)) < s.durationMinutes) ctx.addIssue({ code: "custom", message: "Choose a valid same-day consultation window." });
    for (const b of s.weekly.slice(i + 1)) if (a.weekday === b.weekday && a.start < b.end && b.start < a.end) ctx.addIssue({ code: "custom", message: "Availability windows overlap." });
  }
  if (s.enabled && (!s.calendarId || !s.weekly.length)) ctx.addIssue({ code: "custom", message: "Choose a calendar and availability before enabling." });
});
export const defaultQuickBookingSettings = () => QuickBookingSettingsSchema.parse({ enabled: false, calendarId: "", timezone: "America/Chicago", durationMinutes: 15, bufferMinutes: 15, minNoticeHours: 24, horizonDays: 30, weekly: [1, 2, 3, 4, 5].map(weekday => ({ weekday, start: "09:00", end: "17:00" })) });
export const QuickBookingActorSchema = z.object({ tenantId: z.literal("client-chicagoshots"), userId: bookingText(180).min(1), authSessionId: bookingText(180).min(1) }).strict();
export type QuickBookingActor = z.infer<typeof QuickBookingActorSchema>;
export const QuickBookingRequestSchema = z.object({ idempotencyKey: bookingText(180).min(8), slotId: bookingOpaque, name: bookingText(120).min(2), email: z.string().trim().email().max(240).transform(s => s.toLowerCase()), phone: bookingText(60).default(""),
  message: z.string().trim().max(2000).refine(s => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(s)).default(""), projectType: bookingText(100).default(""), website: bookingText(300).default(""), startedAt: z.number().int().positive().safe() }).strict();
export const QuickBookingTimeRequestSchema = QuickBookingRequestSchema.omit({ slotId: true }).extend({ start: z.string().datetime({ offset: true }), timezone: bookingTimezone }).strict();
const stamp = z.string().datetime(), hash = z.string().regex(/^[a-f0-9]{64}$/u);
export const CalendarTokensSchema = z.object({ accessToken: bookingText(32768).min(1), refreshToken: bookingText(32768).min(1).optional(), expiresAt: z.number().int().positive().safe(), scopes: z.array(bookingText(300).min(1)).min(1).max(20) }).strict();
export const QuickBookingCalendarSchema = z.object({ id: bookingText(1024).min(1), name: bookingText(300).min(1), timezone: bookingTimezone, accessRole: z.literal("owner") }).strict();
export const QuickBookingDocumentSchema = z.object({ schemaVersion: z.literal(1), tenantId: z.literal("client-chicagoshots"), version: z.number().int().nonnegative().safe(), epoch: bookingOpaque, slotSecret: bookingOpaque,
  settings: QuickBookingSettingsSchema, settingsRevision: z.number().int().nonnegative().safe(),
  pending: z.object({ attemptId: bookingOpaque, actor: QuickBookingActorSchema, clientId: bookingText(1024).min(1), stateDigest: hash, nonce: bookingOpaque, verifier: z.string().regex(/^[A-Za-z0-9_-]{64}$/u), phase: z.enum(["pending", "exchanging"]), expiresAt: z.number().int().positive().safe() }).strict().nullable(),
  connection: z.object({ ownerUserId: bookingText(180).min(1), clientId: bookingText(1024).min(1), subject: bookingText(300).min(1), email: z.string().email().max(240), tokens: CalendarTokensSchema, calendars: z.array(QuickBookingCalendarSchema).max(100), connectedAt: stamp }).strict().nullable(),
  bookings: z.array(z.object({ id: bookingOpaque, keyHash: hash, contentHash: hash, slotId: bookingOpaque, start: stamp, end: stamp, timezone: bookingTimezone, name: bookingText(120).min(2), email: z.string().email(), phone: bookingText(60), message: z.string().max(2000), projectType: bookingText(100),
    calendarId: bookingText(1024).min(1), googleSubject: bookingText(300).nullable(), epoch: bookingOpaque, status: z.enum(["requested", "pending", "confirmed", "attention"]), createdAt: stamp, updatedAt: stamp,
    providerEventId: z.string().regex(/^[0-9a-v]{5,1024}$/u).nullable(), verifiedAt: stamp.nullable(), htmlLink: z.string().max(2048).nullable(), lastError: z.enum(["provider_unavailable", "provider_denied", "receipt_mismatch"]).nullable(),
  }).strict()).max(2000),
}).strict();
export type QuickBookingDocument = z.infer<typeof QuickBookingDocumentSchema>;
export type QuickBookingSettings = z.infer<typeof QuickBookingSettingsSchema>;
export type QuickBookingRecord = QuickBookingDocument["bookings"][number];
export class QuickBookingError extends Error { constructor(public readonly code: string, public readonly statusCode = 503) { super(({ BOOKING_INPUT: "Check the booking fields.", BOOKING_CONFLICT: "This schedule changed. Refresh and try again.", BOOKING_SLOT_TAKEN: "That time is no longer available. Choose another time.", BOOKING_DISABLED: "Online consultations are not available right now.", BOOKING_AUTHORITY: "Current ChicagoShots manager access is required.", BOOKING_SETUP_REQUIRED: "Google Calendar needs platform setup before it can connect.", BOOKING_CAPACITY: "The booking service has reached its saved capacity. Contact ChicagoShots directly.", BOOKING_RATE_LIMIT: "Too many requests. Please try again later." } as Record<string, string>)[code] || "Calendar booking could not be verified. Saved requests were preserved."); this.name = "QuickBookingError"; } }
export function bookingFail(code = "BOOKING_UNAVAILABLE", status = 503): never { throw new QuickBookingError(code, status); }
