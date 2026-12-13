import { isSavedCustomerPayment, type FinanceReceiptReference, type FinanceTransaction } from "./finance-ledger-store.js";
import type { Invoice } from "./invoice-store.js";
import { recordedDate } from "./recorded-business-date.js";

export { chicagoDate, recordedDate } from "./recorded-business-date.js";

type Payment = {
  id: string;
  date: string;
  amountMinor: number;
  receipt: Pick<FinanceReceiptReference, "id" | "reference" | "url" | "attachment"> | null;
};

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
      receipt: receipt && Date.parse(receipt.savedAt) <= asOf.getTime() ? {
        id: receipt.id, reference: receipt.reference, url: receipt.url, ...(receipt.attachment ? { attachment: receipt.attachment } : {}),
      } : null,
    });
    grouped.set(match.invoiceId, entries);
  }
  return grouped;
}

export function matchedPaymentTotal(payments: readonly Payment[]) {
  return payments.reduce((total, row) => total + row.amountMinor, 0);
}
