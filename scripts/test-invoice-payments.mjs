import assert from "node:assert/strict";
import {
  canMatchInvoicePayment,
  invoicePaymentMatchView,
  invoicePaymentViews,
  overdueInvoiceBalances,
  renderInvoicePaymentControl,
  renderInvoicePayments,
  validateInvoicePaymentDraft,
} from "../app/js/invoice-payments.js";

const tenantId = "client-chicagoshots";
const invoice = (id, overrides = {}) => ({
  id, tenantId, currency: "USD", number: `INV-${id}`, clientName: "Studio & Client", status: "sent",
  totalMinor: 12345, ...overrides,
});
const invoices = [
  invoice("partial"), invoice("covered"), invoice("draft", { status: "draft" }),
  invoice("old-paid", { status: "paid" }), invoice("void", { status: "void" }),
  invoice("foreign", { currency: "EUR" }), invoice("small", { totalMinor: 1499 }),
  invoice("other-tenant", { tenantId: "other-tenant" }), invoice("no-charge", { totalMinor: 0 }),
];
const target = invoiceId => ({ id: `match-${invoiceId}`, invoiceId, matchedAt: "2026-12-12T22:00:00Z", matchedBy: "actor-one" });
const tx = (id, amountMinor, overrides = {}) => ({
  id, tenantId, date: "2026-12-12", description: "Payment recorded for Studio", currency: "USD", category: "Sales income",
  testMode: false, voidedAt: null, amountMinor, ...overrides,
});
const partial = tx("partial-payment", 4500, {
  invoiceMatch: target("partial"), date: "2026-12-11", description: "<script>invalid markup</script>",
  receipt: { reference: 'Studio "December"', url: "https://example.invalid/receipt?site=a&document=b" },
});
const covered = tx("covered-payment", 12345, { invoiceMatch: target("covered"), category: "Service income" });
const payments = invoicePaymentViews(invoices, [
  partial, partial, covered,
  tx("void-transaction", 9900, { invoiceMatch: target("partial"), voidedAt: "2026-12-12" }),
  tx("test-transaction", 9900, { invoiceMatch: target("partial"), testMode: true }),
  tx("wrong-currency", 9900, { invoiceMatch: target("partial"), currency: "EUR" }),
  tx("wrong-tenant", 9900, { invoiceMatch: target("partial"), tenantId: "other-tenant" }),
  tx("wrong-category", 9900, { invoiceMatch: target("partial"), category: "Sales income transfer" }),
  tx("negative", -20, { invoiceMatch: target("partial") }),
  tx("fractional", 20.5, { invoiceMatch: target("partial") }),
  tx("bad-link", 30, { invoiceMatch: { ...target("partial"), matchedAt: "sometime" } }),
]);

assert.deepEqual(invoicePaymentMatchView(partial.invoiceMatch), partial.invoiceMatch);
assert.equal(invoicePaymentMatchView({ ...partial.invoiceMatch, invoiceId: "" }), null);
assert.equal(canMatchInvoicePayment(covered), true);
assert.equal(canMatchInvoicePayment(tx("unsupported", 100, { category: "Other income" })), false);
assert.equal(canMatchInvoicePayment(tx("zero", 0)), false);
assert.equal(invoicePaymentViews(invoices, null), null);
assert.equal(invoicePaymentViews(null, []), null);
assert.equal(invoicePaymentViews(invoices, []).get("partial").balanceMinor, 12345);
assert.equal(payments.get("partial").transactions.length, 1);
assert.equal(payments.get("partial").matchedMinor, 4500);
assert.equal(payments.get("partial").balanceMinor, 7845);
assert.equal(payments.get("partial").status, "partial");
assert.equal(payments.get("covered").balanceMinor, 0);
assert.equal(payments.get("covered").status, "covered");
assert.equal(payments.get("old-paid").matchedMinor, 0);
assert.equal(payments.get("old-paid").balanceMinor, 12345);
assert.equal(payments.get("void").balanceMinor, null);

const evidence = renderInvoicePayments(payments.get("partial"), "USD");
const usd = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });
assert.ok(evidence.includes(`data-invoice-matched-amount>${usd.format(45)}`));
assert.ok(evidence.includes(`data-invoice-balance>${usd.format(78.45)}`));
assert.match(evidence, /datetime="2026-12-11"/);
assert.match(evidence, /receipt\?site=a&amp;document=b/);
assert.match(evidence, /Receipt Studio &quot;December&quot;/);
assert.match(evidence, /&lt;script&gt;/);
assert.doesNotMatch(evidence, /<script>/);
assert.match(renderInvoicePayments(payments.get("covered"), "USD"), /Invoice total covered/);
assert.match(renderInvoicePayments(payments.get("old-paid"), "USD", "paid"), /Unmatched amount/);
assert.doesNotMatch(renderInvoicePayments(payments.get("old-paid"), "USD", "paid"), /Remaining balance/);
assert.match(renderInvoicePayments(null, "USD"), /evidence is unavailable/i);
const blockedLink = invoicePaymentViews(invoices, [{ ...partial, receipt: { reference: "Unsafe URL", url: "javascript:alert()" } }]);
assert.match(renderInvoicePayments(blockedLink.get("partial"), "USD"), /Receipt Unsafe URL/);
assert.doesNotMatch(renderInvoicePayments(blockedLink.get("partial"), "USD"), /javascript:/);
const receiptId = "0fd186cc-9f7a-4a16-8bc7-9434cf0e89cd";
const attachment = { fileName: "Receipt & notes.pdf", mediaType: "application/pdf", byteLength: 16, sha256: "a".repeat(64) };
const attached = invoicePaymentViews(invoices, [{ ...partial, receipt: { ...partial.receipt, id: receiptId, attachment } }]);
assert.match(renderInvoicePayments(attached.get("partial"), "USD", "sent", { canDownload: true }),
  /data-invoice-payment-receipt-download="partial-payment"\s*data-receipt-id="0fd186cc-9f7a-4a16-8bc7-9434cf0e89cd" aria-label="Download receipt file Receipt &amp; notes.pdf"/);
assert.doesNotMatch(renderInvoicePayments(attached.get("partial"), "USD", "sent"), /receipt-download/);
const badAttachment = { ...partial.receipt, id: receiptId, attachment: { ...attachment, mediaType: "image/jpeg" } };
assert.doesNotMatch(renderInvoicePayments(invoicePaymentViews(invoices, [{ ...partial, receipt: badAttachment }]).get("partial"),
  "USD", "sent", { canDownload: true }), /receipt-download/);

const props = { transaction: tx("unmatched", 1500), invoices, payments, canManage: true };
const choices = renderInvoicePaymentControl({ ...props, editing: true, selection: "partial" });
assert.match(choices, /data-finance-invoice-match-form data-id="unmatched" data-preserve-workspace/);
assert.match(choices, /<label>Invoice<select name="invoiceId" required/);
assert.match(choices, /option value="partial" selected/);
assert.match(choices, /option value="draft"/);
assert.match(choices, /option value="old-paid"/);
assert.match(choices, /unmatched · Paid \(recorded\)/);
assert.match(choices, /Studio &amp; Client/);
assert.doesNotMatch(choices, /option value="(?:covered|void|foreign|small|other-tenant|no-charge)"/);
assert.match(renderInvoicePaymentControl(props), /data-act="invoice-match-edit" data-id="unmatched"/);
assert.equal(renderInvoicePaymentControl({ ...props, canManage: false }), "");
assert.match(renderInvoicePaymentControl({ ...props, transaction: tx("larger", 99999), editing: true }), /No invoices in this currency/);

const matchedProps = { ...props, transaction: partial };
const matchedControl = renderInvoicePaymentControl(matchedProps);
assert.match(matchedControl, /data-finance-invoice-match-reference>Matched to INV-partial · Studio &amp; Client/);
assert.match(matchedControl, /data-act="invoice-match-remove" data-id="partial-payment"/);
assert.doesNotMatch(renderInvoicePaymentControl({ ...matchedProps, canManage: false }), /invoice-match-remove/);
assert.match(renderInvoicePaymentControl({ ...matchedProps, pending: true }), /Retry remove match/);
for (const [control, retryInvoiceId] of [[matchedProps, "partial"], [props, null]]) {
  const refreshed = renderInvoicePaymentControl({ ...control, retryInvoiceId, pending: true, error: "Check the original result." });
  assert.match(refreshed, /data-preserve-workspace/);
  assert.match(refreshed, /data-act="invoice-match-retry"/);
  assert.match(refreshed, /role="alert">Check the original result/);
  assert.doesNotMatch(refreshed, /data-act="invoice-match-(remove|edit)"/);
}
const retry = renderInvoicePaymentControl({
  ...props, invoices: [], editing: true, selection: "partial", pending: true, error: "<script>network</script>",
});
assert.match(retry, /name="invoiceId" required disabled/);
assert.match(retry, /<option value="partial" selected>Original invoice selection/);
assert.match(retry, /type="submit"\s*>Retry match/);
assert.match(retry, /invoice-match-cancel" data-id="unmatched" disabled/);
assert.match(retry, /role="alert">&lt;script&gt;network&lt;\/script&gt;/);

const paymentDay = "2026-12-12";
const available = { today: paymentDay, balanceMinor: 7845 };
const paymentDraft = { amount: "78.45", receivedOn: paymentDay, account: "  Studio   checking ", receiptReference: " Receipt  8 " };
assert.deepEqual(validateInvoicePaymentDraft(paymentDraft, available), {
  amountMinor: 7845, receivedOn: paymentDay, account: "Studio checking", receiptReference: "Receipt 8",
});
assert.equal(validateInvoicePaymentDraft({ ...paymentDraft, amount: ".01" }, available).amountMinor, 1);
assert.equal(validateInvoicePaymentDraft({ ...paymentDraft, amount: "1.10" }, available).amountMinor, 110);
for (const [invalid, message] of [
  [{ amount: "0" }, /greater than zero/],
  [{ amount: "-.01" }, /decimal places/],
  [{ amount: "1.005" }, /decimal places/],
  [{ amount: "1e2" }, /decimal places/],
  [{ amount: "1000000000.01" }, /supported/],
  [{ amount: "78.46" }, /remaining invoice balance/],
  [{ receivedOn: "2026-12-13" }, /valid received date/],
  [{ receivedOn: "2026-02-29" }, /valid received date/],
  [{ account: "a".repeat(121) }, /120 characters/],
  [{ receiptReference: "r".repeat(201) }, /200 characters/],
]) assert.throws(() => validateInvoicePaymentDraft({ ...paymentDraft, ...invalid }, available), message);
assert.throws(() => validateInvoicePaymentDraft(paymentDraft, { ...available, balanceMinor: null }), /Refresh the ledger/);

const recordOptions = { canRecord: true, invoiceId: "partial", today: paymentDay };
const partialView = payments.get("partial");
assert.match(renderInvoicePayments(partialView, "USD", "sent", recordOptions), /data-act="invoice-record-payment" data-id="partial">Record payment/);
assert.doesNotMatch(renderInvoicePayments(partialView, "USD", "sent"), /invoice-record-payment/);
assert.doesNotMatch(renderInvoicePayments(null, "USD", "sent", recordOptions), /invoice-record-payment/);
assert.doesNotMatch(renderInvoicePayments(payments.get("covered"), "USD", "sent", recordOptions), /invoice-record-payment/);
const form = renderInvoicePayments(partialView, "USD", "sent", { ...recordOptions, recording: { invoiceId: "partial" } });
assert.match(form, /data-invoice-record-payment-form data-id="partial"/);
assert.match(form, /name="amount"[^>]+value=""/);
assert.match(form, /name="receivedOn" type="date" required value="2026-12-12" max="2026-12-12"/);
assert.match(form, /Amount received \(USD\)/);
assert.match(form, /name="receipt_attachment" data-invoice-record-payment-file/);
const pendingRecord = {
  ...recordOptions, recording: {
    ...paymentDraft, invoiceId: "partial", attempt: { requestId: "payment-1" },
    attachmentFile: { name: "Receipt & notes.pdf" }, error: "<Try again>",
  },
};
const pendingForm = renderInvoicePayments(payments.get("covered"), "USD", "sent", pendingRecord);
assert.match(pendingForm, /data-invoice-record-payment-file-name>Selected file · Receipt &amp; notes.pdf/);
assert.match(pendingForm, /data-act="invoice-record-payment-clear-file" data-id="partial" disabled/);
assert.match(pendingForm, /data-act="invoice-record-payment-cancel" data-id="partial" disabled/);
assert.match(pendingForm, /data-invoice-record-payment-save\s*>\s*Retry original payment/);
assert.match(pendingForm, /data-invoice-record-payment-error>&lt;Try again&gt;/);
const resolvedForm = renderInvoicePayments(payments.get("covered"), "USD", "sent", {
  ...recordOptions, recording: { invoiceId: "partial", error: "The balance changed." },
});
assert.match(resolvedForm, /data-invoice-record-payment-save disabled/);
assert.doesNotMatch(resolvedForm, /data-act="invoice-record-payment-cancel" data-id="partial" disabled/);

const overdueAt = new Date("2026-12-13T05:50:00Z"); // Dec 12, 11:50 p.m. in Chicago.
const overdueToday = "2026-12-12";
const collectionsInvoice = (id, dueDate, overrides = {}) => invoice(id, { dueDate, ...overrides });
const collectionsInvoices = [
  collectionsInvoice("legacy-partial", "2026-12-02"), collectionsInvoice("later", "2026-12-10"),
  collectionsInvoice("earlier", "2026-12-01", { currency: "EUR" }), collectionsInvoice("covered", "2026-12-03"),
  collectionsInvoice("draft", "2026-12-04", { status: "draft" }), collectionsInvoice("paid", "2026-12-03", { status: "paid" }),
  collectionsInvoice("void", "2026-12-08", { status: "void" }), collectionsInvoice("credit", "2026-12-05", { totalMinor: -100 }),
  collectionsInvoice("no-charge", "2026-12-10", { totalMinor: 0 }), collectionsInvoice("today", overdueToday),
  collectionsInvoice("future", "2026-12-14"), collectionsInvoice("same-day", "2026-12-02"),
];
const collectPayment = (id, amount, invoiceId, overrides = {}) => tx(id, amount, {
  invoiceMatch: target(invoiceId), ...overrides,
});
const part = collectPayment("payment-partial", 4000, "legacy-partial");
const collectionsLedger = [
  part, part, collectPayment("payment-today", 345, "legacy-partial"),
  collectPayment("payment-covered", 12345, "covered"), collectPayment("payment-void", 9900, "legacy-partial", { voidedAt: "2026-12-12" }),
  collectPayment("payment-test", 9900, "legacy-partial", { testMode: true }),
  collectPayment("payment-negative", -900, "legacy-partial"),
  collectPayment("wrong-currency", 600, "legacy-partial", { currency: "EUR" }),
  collectPayment("wrong-tenant", 600, "legacy-partial", { tenantId: "other-tenant" }),
  collectPayment("wrong-category", 600, "legacy-partial", { category: "Transfer" }),
  collectPayment("future-receipt-day", 3000, "legacy-partial", { date: "2026-12-13" }),
  collectPayment("future-match-time", 5000, "legacy-partial", {
    date: "2026-12-11", invoiceMatch: { ...target("legacy-partial"), matchedAt: "2026-12-13T05:50:01Z" },
  }),
  collectPayment("ignored-payment-unrelated", 456, "draft", { date: "unknown" }),
];
const collectionsOptions = { today: overdueToday, asOf: overdueAt };
assert.deepEqual([...overdueInvoiceBalances(collectionsInvoices, collectionsLedger, collectionsOptions)], [
  ["earlier", 12345], ["legacy-partial", 8000], ["same-day", 12345], ["later", 12345],
]);
assert.deepEqual([...overdueInvoiceBalances(collectionsInvoices, collectionsLedger, { asOf: overdueAt })], [
  ["earlier", 12345], ["legacy-partial", 8000], ["same-day", 12345], ["later", 12345],
]);
assert.ok(overdueInvoiceBalances(collectionsInvoices, collectionsLedger, {
  asOf: new Date("2026-12-13T06:00:00Z"),
}).has("today"), "Chicago midnight makes the previous day's invoice overdue");
assert.equal(overdueInvoiceBalances(collectionsInvoices, [], collectionsOptions).get("covered"), 12345);
assert.equal(overdueInvoiceBalances(collectionsInvoices, null, collectionsOptions), null);
assert.equal(overdueInvoiceBalances(null, collectionsLedger, collectionsOptions), null);
assert.equal(overdueInvoiceBalances(collectionsInvoices, [], { ...collectionsOptions, today: "2026-11-31" }), null);
assert.equal(overdueInvoiceBalances([collectionsInvoice("unverified", "2026-02-30")], [], collectionsOptions), null);
assert.equal(overdueInvoiceBalances([collectionsInvoice("unverified", "2026-12-02", { currency: "usd" })], [], collectionsOptions), null);
assert.equal(overdueInvoiceBalances([...collectionsInvoices, collectionsInvoices[0]], [], collectionsOptions), null);
assert.equal(overdueInvoiceBalances(collectionsInvoices, [...collectionsLedger, { ...part, amountMinor: 5000 }], collectionsOptions), null);
assert.equal(overdueInvoiceBalances(collectionsInvoices, [...collectionsLedger, collectPayment("malformed", 20, "legacy-partial", {
  invoiceMatch: { ...target("legacy-partial"), matchedAt: "invalid" },
})], collectionsOptions), null);
assert.equal(overdueInvoiceBalances([], [], collectionsOptions).size, 0);

console.log("Invoice payment evidence, safe record forms, exact cents, eligibility, and retry controls verified.");
