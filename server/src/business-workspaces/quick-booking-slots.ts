import { createHmac } from "node:crypto";
import type { QuickBookingDocument } from "./quick-booking-schema.js";
export const bookingDay = (at: number, timezone: string) => new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
export const addBookingDays = (day: string, count: number) => new Date(Date.parse(day + "T12:00:00Z") + count * 86400000).toISOString().slice(0, 10);
const formatters = new Map<string, Intl.DateTimeFormat>();
const localParts = (at: number, zone: string) => { let f = formatters.get(zone); if (!f) { if (formatters.size >= 8) formatters.clear(); f = new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); formatters.set(zone, f); } return Object.fromEntries(f.formatToParts(new Date(at)).map(p => [p.type,p.value])); };
/** Ambiguous and nonexistent wall-clock times are deliberately not bookable. */
export function bookingWallInstant(day: string, minute: number, zone: string): number | null {
  const target = Date.parse(day + "T00:00:00Z") + minute * 60000, candidates = new Set<number>();
  for (const shift of [-86400000, 0, 86400000]) { const at = target + shift, p = localParts(at, zone), asUtc = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`), guess = target - (asUtc - at), check = localParts(guess, zone);
    if (`${check.year}-${check.month}-${check.day}` === day && +check.hour! * 60 + +check.minute! === minute) candidates.add(guess);
  }
  return candidates.size === 1 ? [...candidates][0]! : null;
}
export function quickBookingSlots(doc: QuickBookingDocument, now: number, from?: string, to?: string) {
  const s = doc.settings, firstDate = bookingDay(now, s.timezone), lastDate = addBookingDays(firstDate, s.horizonDays), result: { slotId: string; start: string; end: string }[] = [];
  for (let day = from || firstDate; day <= (to || lastDate); day = addBookingDays(day, 1)) {
    if (day < firstDate || day > lastDate) continue;
    const weekday = new Date(day + "T12:00:00Z").getUTCDay();
    for (const w of s.weekly.filter(w => w.weekday === weekday)) { const begin = +w.start.slice(0, 2) * 60 + +w.start.slice(3), end = +w.end.slice(0, 2) * 60 + +w.end.slice(3);
      for (let m = begin; m + s.durationMinutes <= end; m += s.durationMinutes + s.bufferMinutes) { const start = bookingWallInstant(day, m, s.timezone), finish = bookingWallInstant(day, m + s.durationMinutes, s.timezone);
        if (start === null || finish === null || finish - start !== s.durationMinutes * 60000 || start < now + s.minNoticeHours * 3600000) continue;
        const row = { start: new Date(start).toISOString(), end: new Date(finish).toISOString() };
        result.push({ ...row, slotId: createHmac("sha256", doc.slotSecret).update(JSON.stringify([doc.epoch, doc.settingsRevision, row.start, row.end])).digest("base64url") });
      }
    }
  }
  return result.sort((a, b) => a.start.localeCompare(b.start));
}
export const bookingOverlaps = (a: { start: string; end: string }, b: { start: string; end: string }, buffer = 0) => Date.parse(a.start) < Date.parse(b.end) + buffer * 60000 && Date.parse(b.start) < Date.parse(a.end) + buffer * 60000;
