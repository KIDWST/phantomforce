import assert from "node:assert/strict";
import {
  RECEIVABLE_AGE_BANDS,
  canMatchInvoicePayment,
  invoicePaidByMatches,
  invoicePaymentMatchView,
  invoicePaymentViews,
  openInvoiceReceivables,
  overdueInvoiceBalances,
  readInvoicePaymentReceiptPreview,
  renderInvoicePaymentControl,
  renderInvoicePayments,
  validateInvoicePaymentDraft,
  verifiedPaidInvoiceIds,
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
  [{ receivedOn: "" }, /valid received date/],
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
assert.match(form, /name="receivedOn" type="date" required value="" max="2026-12-12"/);
assert.match(form, /Amount received \(USD\)/);
assert.match(form, /name="receipt_attachment" data-invoice-record-payment-file/);
assert.doesNotMatch(form, /data-act="invoice-record-payment-preview-file"/);
const withReceipt = renderInvoicePayments(partialView, "USD", "sent", {
  ...recordOptions, recording: { ...paymentDraft, invoiceId: "partial", attachmentFile: { name: "Receipt & notes.pdf" } },
});
assert.match(withReceipt, /name="receivedOn" type="date" required value="2026-12-12" max="2026-12-12"/);
assert.match(withReceipt, /<button type="button"[^>]*data-act="invoice-record-payment-preview-file" data-id="partial"[^>]*>Preview receipt/);
const pdfBytes = new TextEncoder().encode("%PDF-1.7\nSynthetic receipt preview fixture\n%%EOF");
const previewPdf = await readInvoicePaymentReceiptPreview(new File([pdfBytes], "receipt.pdf", { type: "text/html" }));
assert.equal(previewPdf.type, "application/pdf");
assert.deepEqual(new Uint8Array(await previewPdf.arrayBuffer()), pdfBytes);
await assert.rejects(readInvoicePaymentReceiptPreview(
  new File(["<html>Not a receipt</html>"], "forged.pdf", { type: "application/pdf" }),
), /contents do not match the selected file type/);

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

const receivables = openInvoiceReceivables(collectionsInvoices, collectionsLedger, { asOf: overdueAt });
assert.equal(receivables.today, overdueToday);
assert.deepEqual([...receivables.items.keys()], ["earlier", "legacy-partial", "same-day", "later", "today", "future"]);
assert.deepEqual(receivables.items.get("legacy-partial"), { balanceMinor: 8000, ageBand: "late-1-30", daysPastDue: 10 });
assert.equal(receivables.payments.get("legacy-partial").balanceMinor, 8000, "Expanded payment evidence uses the same date and match cutoff as aging");
assert.deepEqual(receivables.items.get("today"), { balanceMinor: 12345, ageBand: "current", daysPastDue: 0 });
assert.deepEqual(receivables.items.get("future"), { balanceMinor: 12345, ageBand: "current", daysPastDue: -2 });
assert.deepEqual(receivables.totals, new Map([["EUR", 12345], ["USD", 57380]]));
assert.deepEqual(receivables.bands[0].totals, new Map([["USD", 24690]]));
assert.deepEqual(receivables.bands[1].totals, new Map([["EUR", 12345], ["USD", 32690]]));
assert.deepEqual(receivables.bands.map(band => band.count), [2, 4, 0, 0, 0]);
assert.deepEqual(openInvoiceReceivables(collectionsInvoices, collectionsLedger, {
  asOf: new Date("2026-12-13T06:00:00Z"),
}).items.get("today"), { balanceMinor: 12345, ageBand: "late-1-30", daysPastDue: 1 }, "Chicago midnight moves a due-today balance into the first late band");

assert.equal(invoicePaidByMatches(invoice("effective-paid"), 12345), true);
for (const [row, matchedMinor] of [
  [invoice("partial-payment"), 12344], [invoice("overpaid"), 12346], [invoice("number-as-text"), "12345"],
  [invoice("draft-deposit", { status: "draft" }), 12345], [invoice("recorded-paid", { status: "paid" }), 12345],
  [invoice("void-payment", { status: "void" }), 12345], [invoice("no-charge", { totalMinor: 0 }), 0],
  [invoice("negative-total", { totalMinor: -20 }), -20],
]) assert.equal(invoicePaidByMatches(row, matchedMinor), false);

const paidCandidates = [
  ...collectionsInvoices,
  collectionsInvoice("issued-and-paid", "2026-12-20", { issuedOn: "2026-12-05" }),
  collectionsInvoice("future-issuance", "2026-12-20", { issuedOn: "2026-12-13" }),
  collectionsInvoice("overpaid", "2026-12-20"),
];
const fullyMatchedLedger = [
  ...collectionsLedger,
  collectPayment("split-one", 7000, "issued-and-paid"), collectPayment("split-two", 5345, "issued-and-paid"),
  collectPayment("same-future-issuance", 12345, "future-issuance"),
  collectPayment("same-overpaid", 12346, "overpaid"),
  collectPayment("draft-deposit", 12345, "draft"),
  collectPayment("recorded-paid-match", 12345, "paid"),
  collectPayment("void-invoice-match", 12345, "void"),
  collectPayment("zero-invoice-match", 12345, "no-charge"),
  collectPayment("not-yet-past-cutoff", 8000, "legacy-partial", {
    invoiceMatch: { ...target("legacy-partial"), matchedAt: "2026-12-13T05:50:01Z" },
  }),
  collectPayment("not-yet-received", 8000, "legacy-partial", { date: "2026-12-13" }),
  collectPayment("remainder-wrong-currency", 8000, "legacy-partial", { currency: "EUR" }),
  collectPayment("remainder-wrong-workspace", 8000, "legacy-partial", { tenantId: "other-tenant" }),
];
const paidSnapshot = structuredClone({ paidCandidates, fullyMatchedLedger });
assert.deepEqual(verifiedPaidInvoiceIds(paidCandidates, fullyMatchedLedger, collectionsOptions),
  new Set(["covered", "issued-and-paid"]));
assert.deepEqual({ paidCandidates, fullyMatchedLedger }, paidSnapshot, "Checking paid status keeps stored invoices and payments intact");
const unwoundMatches = fullyMatchedLedger.filter(row => row.id !== "payment-covered").map(row =>
  row.id === "split-two" ? { ...row, voidedAt: "2026-12-12T22:30:00Z" } : row);
assert.deepEqual(verifiedPaidInvoiceIds(paidCandidates, unwoundMatches, collectionsOptions), new Set());
assert.equal(verifiedPaidInvoiceIds(paidCandidates, null, collectionsOptions), null);
assert.equal(verifiedPaidInvoiceIds(paidCandidates, [...fullyMatchedLedger, { ...part, amountMinor: 5000 }],
  collectionsOptions), null, "Conflicting copies of a matched transaction invalidate derived paid status");
assert.deepEqual(verifiedPaidInvoiceIds([], [], collectionsOptions), new Set());

assert.ok(Object.isFrozen(RECEIVABLE_AGE_BANDS) && RECEIVABLE_AGE_BANDS.every(Object.isFrozen));
assert.deepEqual(RECEIVABLE_AGE_BANDS.map(band => band.label), [
  "Due today or later", "1–30 days late", "31–60 days late", "61–90 days late", "91+ days late",
]);
const ageBoundaries = [
  [-30, "current"], [0, "current"], [1, "late-1-30"], [30, "late-1-30"],
  [31, "late-31-60"], [60, "late-31-60"], [61, "late-61-90"], [90, "late-61-90"], [91, "late-91"],
];
const businessDay = Date.parse(`${overdueToday}T00:00:00Z`);
const aged = ageBoundaries.map(([age]) => collectionsInvoice(
  `age-${age}`, new Date(businessDay - age * 86_400_000).toISOString().slice(0, 10),
  { totalMinor: 123, currency: "JPY" },
));
const aging = openInvoiceReceivables(aged, [], collectionsOptions);
assert.deepEqual([...aging.items], [...ageBoundaries].reverse().map(([age, ageBand]) => [
  `age-${age}`, { balanceMinor: 123, ageBand, daysPastDue: age },
]));
assert.deepEqual(aging.bands.map(({ id, count, totals }) => [id, count, totals.get("JPY")]), [
  ["current", 2, 246], ["late-1-30", 2, 246], ["late-31-60", 2, 246], ["late-61-90", 2, 246], ["late-91", 1, 123],
]);
assert.deepEqual(aging.totals, new Map([["JPY", 1107]]), "Legacy minor units stay exact for each currency");

const issuedInvoices = [
  collectionsInvoice("legacy-sent", "2026-12-16"),
  collectionsInvoice("issued-today", "2026-12-16", { issuedOn: overdueToday }),
  collectionsInvoice("future-issued", "2026-12-16", { issuedOn: "2026-12-13" }),
];
assert.deepEqual([...openInvoiceReceivables(issuedInvoices, [], collectionsOptions).items.keys()], ["issued-today", "legacy-sent"]);
assert.equal(openInvoiceReceivables([collectionsInvoice("bad-issued", "2026-12-12", { issuedOn: "2026-02-30" })], [], collectionsOptions), null);
assert.equal(openInvoiceReceivables([collectionsInvoice("bad-currency", "2026-12-13", { currency: "usd" })], [], collectionsOptions), null);
assert.equal(openInvoiceReceivables(collectionsInvoices, null, collectionsOptions), null);
assert.equal(openInvoiceReceivables(null, collectionsLedger, collectionsOptions), null);
assert.equal(openInvoiceReceivables(collectionsInvoices, [], { ...collectionsOptions, today: "2026-11-31" }), null);
assert.equal(openInvoiceReceivables(collectionsInvoices, [...collectionsLedger, collectPayment("bad-current-payment", 20, "today", {
  invoiceMatch: { ...target("today"), matchedAt: "invalid" },
})], collectionsOptions), null);
assert.equal(openInvoiceReceivables(collectionsInvoices, [...collectionsLedger, { ...part, amountMinor: 5000 }], collectionsOptions), null);
const emptyReceivables = openInvoiceReceivables([], [], collectionsOptions);
assert.equal(emptyReceivables.items.size, 0);
assert.equal(emptyReceivables.totals.size, 0);
assert.ok(emptyReceivables.bands.every(band => band.count === 0 && band.totals.size === 0));

console.log("Invoice payment evidence, safe record forms, exact cents, retry controls, and receivables aging verified.");
