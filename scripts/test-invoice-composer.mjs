import assert from "node:assert/strict";
import { invoiceOriginalNumber, normalizeInvoiceOriginalNumber } from "../app/js/invoice-original-number.js";
import { buildInvoiceDraft, buildInvoiceEdit, checkedDocumentInvoiceReview } from "../app/js/invoice-composer.js";

const clientContactId = "5f11d4f0-02c4-4670-9f17-f7b1bb9fb028";
const projectId = "a3925ac1-4dae-4ca8-8eff-ad10f3fc6812";
const draft = {
  clientContactId, projectId,
  clientName: "  Studio   client ", clientEmail: "billing@example.invalid", clientCompany: "Example LLC",
  purchaseOrderNumber: "  PO   42\n ",
  clientAddress: "  123 Example Avenue\r\nChicago, IL 60601  ",
  issueDate: "2028-02-29", dueDate: "2028-03-14", currency: "usd",
  lineItems: [
    { description: "Production", quantity: "1.25", unitPrice: "299.99" },
    { description: "Retouching", quantity: ".5", unitPrice: "48.14" },
  ],
  taxRatePct: "8.75", discount: "15.12", notes: "Client PO 42",
};

const review = checkedDocumentInvoiceReview({
  clientName: 'Example Team', issueDate: '2026-11-10', dueDate: '2026-11-24', currency: 'CAD',
  lineItems: [{ description: 'Photo coverage', quantity: 1, unitPrice: 250 }],
  sourceTotalMinor: 26000, invoiceNumber: ' CS-143 ', notes: 'Original invoice number: CS-143\nSource document: example.txt', projectId,
  purchaseOrderNumber: 'DIST-2026-42',
});
assert.equal(review.sourceTotalMinor, 26000);
assert.equal(review.defaults.originalInvoiceNumber, "CS-143");
assert.equal(review.defaults.purchaseOrderNumber, "DIST-2026-42");
assert.equal(invoiceOriginalNumber({ source: "document_analysis", notes: review.defaults.notes }), "CS-143");
assert.equal(invoiceOriginalNumber({ source: "document_analysis", notes: review.defaults.notes, originalInvoiceNumber: "OLD/045" }), "OLD/045");
assert.equal(invoiceOriginalNumber({ source: "manual", notes: review.defaults.notes }), "");
assert.equal(invoiceOriginalNumber({ source: "document_analysis", notes: "Separate note\nOriginal invoice number: CS-143" }), "");
assert.equal(normalizeInvoiceOriginalNumber("INV-\u2028SHIFT"), "");
assert.equal(normalizeInvoiceOriginalNumber("N".repeat(91)), "");
assert.equal(buildInvoiceDraft(review.defaults).totals.totalMinor, 25000);
assert.equal(buildInvoiceDraft(review.defaults).invoice.currency, 'CAD');
assert.equal(buildInvoiceDraft(review.defaults).invoice.issueDate, '2026-11-10');
assert.equal(buildInvoiceDraft(review.defaults).invoice.projectId, undefined);
const incompleteReview = checkedDocumentInvoiceReview({
  issueDate: '11/10/26', dueDate: '2026-02-30', currency: '$', sourceTotalMinor: 25000,
  lineItems: [{ description: 'Photo coverage', quantity: 1, unitPrice: 250 }],
});
assert.deepEqual([incompleteReview.defaults.issueDate, incompleteReview.defaults.dueDate,
  incompleteReview.defaults.currency, incompleteReview.sourceTotalMinor], ['', '', '', null]);
assert.throws(() => buildInvoiceDraft({ ...incompleteReview.defaults, clientName: 'Example Team' }), /valid issue date and due date/i);

assert.deepEqual(buildInvoiceDraft(draft), {
  invoice: {
    status: "draft", source: "manual", clientName: "Studio client", clientEmail: "billing@example.invalid",
    clientCompany: "Example LLC", clientAddress: "123 Example Avenue\nChicago, IL 60601", purchaseOrderNumber: "PO 42",
    issueDate: "2028-02-29", dueDate: "2028-03-14", currency: "USD",
    lineItems: [
      { description: "Production", quantity: 1.25, unitPriceMinor: 29999 },
      { description: "Retouching", quantity: 0.5, unitPriceMinor: 4814 },
    ],
    taxRatePct: 8.75, discountMinor: 1512, notes: "Client PO 42", clientContactId, projectId,
  },
  totals: { subtotalMinor: 39906, taxMinor: 3492, discountMinor: 1512, totalMinor: 41886 },
});

const manualDraft = { ...draft, clientContactId: "", projectId: "", clientEmail: "", clientCompany: "",
  lineItems: [{ description: "Included service", quantity: "1", unitPrice: "0" }], taxRatePct: "", discount: "" };
const manual = buildInvoiceDraft(manualDraft);
assert.equal(manual.totals.totalMinor, 0);
assert.equal(manual.invoice.clientEmail, "");
assert.equal("clientContactId" in manual.invoice, false);
assert.equal("projectId" in manual.invoice, false);
assert.equal("idempotencyKey" in manual.invoice, false);
assert.equal(buildInvoiceDraft({ ...manualDraft, dueDate: manualDraft.issueDate }).invoice.dueDate, manualDraft.issueDate);

const anotherProjectId = "13579bdf-2468-4ace-8abc-123456789abc";
assert.equal(buildInvoiceDraft({ ...manualDraft, projectId: anotherProjectId }, { fixedProjectId: projectId }).invoice.projectId, projectId);
assert.equal(buildInvoiceDraft(manualDraft, { fixedProjectId: projectId }).invoice.projectId, projectId);
assert.equal(buildInvoiceDraft({ ...manualDraft, projectId: anotherProjectId }).invoice.projectId, anotherProjectId);
assert.throws(() => buildInvoiceDraft(draft, { fixedProjectId: "unverified" }), /valid saved project/i);

const oneLine = (partial, override = {}) => ({ ...manualDraft, ...override, lineItems: [{ ...manualDraft.lineItems[0], ...partial }] });
const rounding = oneLine({ quantity: "0.29", unitPrice: "0.50" }, { taxRatePct: "12.50" });
const roundLikeStore = Math.round(0.29 * 50);
assert.equal(buildInvoiceDraft(rounding).totals.subtotalMinor, roundLikeStore);
assert.equal(buildInvoiceDraft(rounding).totals.taxMinor, Math.round(roundLikeStore * (12.5 / 100)));

for (const [invalid, message] of [
  [{ ...draft, clientName: "" }, /client name/i],
  [{ ...draft, clientEmail: "billing@" }, /client email/i],
  [{ ...draft, clientCompany: "a".repeat(181) }, /company/i],
  [{ ...draft, purchaseOrderNumber: "P".repeat(121) }, /purchase order number/i],
  [{ ...draft, purchaseOrderNumber: "PO\u0000-42" }, /purchase order number must be on one line/i],
  [{ ...draft, clientAddress: "a".repeat(401) }, /billing address/i],
  [{ ...draft, dueDate: "" }, /valid issue date and due date/i],
  [{ ...draft, issueDate: "2027-02-29" }, /valid issue date/i],
  [{ ...draft, dueDate: "2028-02-28" }, /on or after/i],
  [{ ...draft, currency: "AAA" }, /currency code/i],
  [{ ...draft, currency: "JPY" }, /two decimal places/i],
  [{ ...draft, lineItems: [] }, /between 1 and 100 line items/i],
  [{ ...draft, lineItems: Array(101).fill(draft.lineItems[0]) }, /between 1 and 100 line items/i],
  [oneLine({ description: " " }), /describe line item/i],
  [oneLine({ quantity: "0" }), /greater than zero/i],
  [oneLine({ quantity: "100001" }), /valid quantity/i],
  [oneLine({ quantity: "1e3" }), /valid quantity/i],
  [oneLine({ unitPrice: "0.001" }), /valid unit price/i],
  [oneLine({ unitPrice: "-1" }), /valid unit price/i],
  [oneLine({ quantity: "10000", unitPrice: "1000000" }), /exceeds the supported limit/i],
  [{ ...draft, taxRatePct: "100.01" }, /tax rate/i],
  [{ ...draft, discount: "500" }, /discount cannot exceed/i],
  [{ ...draft, projectId: "unverified" }, /valid saved project/i],
  [{ ...draft, clientContactId: "unverified" }, /valid saved client/i],
  [{ ...draft, notes: "a".repeat(801) }, /notes/i],
]) {
  assert.throws(() => buildInvoiceDraft(invalid), message);
}

const editRules = { existingCurrency: "USD", matchedMinor: 41886 };
const edit = buildInvoiceEdit(draft, editRules);
assert.deepEqual(edit.invoice, {
  clientName: "Studio client", clientEmail: "billing@example.invalid", clientCompany: "Example LLC", purchaseOrderNumber: "PO 42",
  clientAddress: "123 Example Avenue\nChicago, IL 60601", issueDate: "2028-02-29", dueDate: "2028-03-14", currency: "USD",
  lineItems: [
    { description: "Production", quantity: 1.25, unitPriceMinor: 29999 },
    { description: "Retouching", quantity: 0.5, unitPriceMinor: 4814 },
  ],
  taxRatePct: 8.75, discountMinor: 1512, notes: "Client PO 42",
});
assert.equal(edit.totals.totalMinor, editRules.matchedMinor);
assert.throws(() => buildInvoiceEdit(draft, { ...editRules, matchedMinor: 41887 }), /total must cover the matched payments/);
assert.throws(() => buildInvoiceEdit({ ...draft, currency: "EUR" }, editRules), /Keep the invoice currency/);
assert.equal(buildInvoiceEdit({ ...draft, currency: "EUR" }, { existingCurrency: "USD" }).invoice.currency, "EUR");
assert.equal(buildInvoiceEdit({ ...draft, currency: "JPY" }, { existingCurrency: "JPY" }).invoice.currency, "JPY");
assert.throws(() => buildInvoiceEdit({ ...draft, currency: "JPY" }, { existingCurrency: "USD" }), /currency code/);

const legacy = {
  clientEmail: "old-contact", issueDate: "2026-05-20", dueDate: "2026-05-19", currency: "USD",
  taxRatePct: 10, discountMinor: -100, subtotalMinor: 1475, taxMinor: 148, totalMinor: 1723,
  lineItems: [
    { description: "Imported package", quantity: 2, unitPriceMinor: 1000, amountMinor: 1700 },
    { description: "Credit", quantity: 1, unitPriceMinor: -200, amountMinor: -225 },
  ],
};
const legacyEdit = {
  ...manualDraft, ...legacy, clientAddress: "New billing address", notes: "Review notes",
  taxRatePct: "10.00", discount: "-1.00",
  lineItems: [
    { description: "Edited description", quantity: "2.00", unitPrice: "10.00" },
    { description: "Updated credit description", quantity: "1", unitPrice: "-2" },
  ],
};
const legacyRules = { existingCurrency: legacy.currency, existingInvoice: legacy };
const preserved = buildInvoiceEdit(legacyEdit, legacyRules);
assert.deepEqual(preserved.totals, { subtotalMinor: 1475, taxMinor: 148, discountMinor: -100, totalMinor: 1723 });
assert.deepEqual(preserved.invoice.lineItems, [
  { description: "Edited description", quantity: 2, unitPriceMinor: 1000 },
  { description: "Updated credit description", quantity: 1, unitPriceMinor: -200 },
]);
assert.equal(preserved.invoice.clientEmail, "old-contact");
assert.equal(preserved.invoice.dueDate, "2026-05-19");
assert.equal(preserved.invoice.clientAddress, "New billing address");
assert.equal(preserved.invoice.notes, "Review notes");
assert.throws(() => buildInvoiceEdit({ ...legacyEdit, clientEmail: "different-invalid" }, legacyRules), /client email/);
assert.throws(() => buildInvoiceEdit({ ...legacyEdit, dueDate: "2026-05-18" }, legacyRules), /on or after/);
assert.throws(() => buildInvoiceEdit({ ...legacyEdit, taxRatePct: "8" }, legacyRules), /valid unit price/);
const repriced = buildInvoiceEdit({
  ...legacyEdit, discount: "1.00", taxRatePct: "0",
  lineItems: [
    { ...legacyEdit.lineItems[0], quantity: "3" },
    { ...legacyEdit.lineItems[1], unitPrice: "2.00" },
  ],
}, legacyRules);
assert.deepEqual(repriced.totals, { subtotalMinor: 3200, taxMinor: 0, discountMinor: 100, totalMinor: 3100 });

console.log("Invoice draft and edit payload, rounding, legacy pricing, and matched payment limits passed.");
