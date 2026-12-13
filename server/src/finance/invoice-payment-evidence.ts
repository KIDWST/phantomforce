import { z } from "zod";
import { isSavedCustomerPayment, type FinanceTransaction } from "./finance-ledger-store.js";
import type { Invoice } from "./invoice-store.js";

const dateOnly = z.string().date();
const chicagoDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit",
});

type Payment = {
  id: string;
  date: string;
  amountMinor: number;
  receipt: { reference: string; url: string | null } | null;
};

export function recordedDate(value: unknown) {
  const date = dateOnly.safeParse(value);
  return date.success ? date.data : null;
}

export function chicagoDate(asOf: Date) {
  return chicagoDay.format(asOf);
}

export function invoicePayments(invoices: Invoice[], transactions: FinanceTransaction[], asOf: Date, today: string) {
  const currencies = new Map(invoices.map(invoice => [invoice.id, invoice.currency]));
  const grouped = new Map<string, Payment[]>();
  const seen = new Set<string>();
  for (const row of transactions) {
    const match = row.invoiceMatch;
    if (!match || currencies.get(match.invoiceId) !== row.currency || !isSavedCustomerPayment(row) || seen.has(row.id)) continue;
    const date = recordedDate(row.date);
    if (!date || date > today || Date.parse(match.matchedAt) > asOf.getTime()) continue;
    const receipt = row.receipt;
    seen.add(row.id);
    const entries = grouped.get(match.invoiceId) ?? [];
    entries.push({
      id: row.id, date, amountMinor: row.amountMinor,
      receipt: receipt && Date.parse(receipt.savedAt) <= asOf.getTime() ? { reference: receipt.reference, url: receipt.url } : null,
    });
    grouped.set(match.invoiceId, entries);
  }
  return grouped;
}

export function matchedPaymentTotal(payments: readonly Payment[]) {
  return payments.reduce((total, row) => total + row.amountMinor, 0);
}
