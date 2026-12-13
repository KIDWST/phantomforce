import { z } from "zod";

const dateOnly = z.string().date();
const chicagoDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit",
});

export function recordedDate(value: unknown) {
  const date = dateOnly.safeParse(value);
  return date.success ? date.data : null;
}

export function chicagoDate(asOf: Date) {
  return chicagoDay.format(asOf);
}
