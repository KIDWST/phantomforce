import assert from "node:assert/strict";
import { analyzeFile, parseInvoiceReview } from "../app/js/docanalyzer.js";

const invoice = [
  "Invoice No: INV-DOC-7820",
  "Bill to: Synthetic media client",
  "Invoice Date: 2026-10-21",
  "Due Date: 2026-11-18",
  "Currency: EUR",
  "Photography coverage EUR 125.50",
  "Image retouching EUR 24.50",
  "Total EUR 150.00",
].join("\n");
const extracted = {
  clientName: "Synthetic media client", issueDate: "2026-10-21", dueDate: "2026-11-18", currency: "EUR",
  lineItems: [
    { description: "Photography coverage", quantity: 1, unitPrice: 125.5 },
    { description: "Image retouching", quantity: 1, unitPrice: 24.5 },
  ],
  taxRatePct: "", notes: "Original invoice number: INV-DOC-7820\nSource file: source.pdf",
  fileName: "source.pdf", invoiceNumber: "INV-DOC-7820", sourceTotalMinor: 15_000,
};
assert.deepEqual(parseInvoiceReview(invoice, "C:\\private\\source.pdf"), extracted);

const table = parseInvoiceReview([
  "TAX INVOICE",
  "Invoice #C-211",
  "Bill to",
  "League West",
  "Issued on March 7, 2026",
  "Due date: 18/04/2026",
  "Description | Qty | Unit Price | Amount",
  "Game photos | 2 | CAD 25.50 | 51.00 CAD",
  "Sales footage x2 @ CAD 15.00",
  "Tax rate: 8%",
  "Grand Total CAD 87.48",
].join("\n"), "table.pdf");
assert.equal(table.clientName, "League West");
assert.equal(table.issueDate, "2026-03-07");
assert.equal(table.dueDate, "2026-04-18");
assert.equal(table.currency, "CAD");
assert.equal(table.taxRatePct, 8);
assert.equal(table.sourceTotalMinor, 8_748);
assert.deepEqual(table.lineItems, [
  { description: "Game photos", quantity: 2, unitPrice: 25.5 },
  { description: "Sales footage", quantity: 2, unitPrice: 15 },
]);

const uncertain = parseInvoiceReview([
  "Camera Vendor",
  "Invoice",
  "Invoice date: 01/02/2026",
  "Due date: 2026-02-30",
  "Media production $420.00",
  "Subtotal $420.00",
  "Total $450.00",
  "Amount due $350.00",
  "2026-02-12",
].join("\n"), "source.txt");
assert.equal(uncertain.clientName, "");
assert.equal(uncertain.issueDate, "");
assert.equal(uncertain.dueDate, "");
assert.equal(uncertain.currency, "");
assert.equal(uncertain.taxRatePct, "");
assert.equal(uncertain.sourceTotalMinor, 45_000);
assert.deepEqual(uncertain.lineItems, [{ description: "Media production", quantity: 1, unitPrice: 420 }]);

const mixed = parseInvoiceReview(invoice.replace("Currency: EUR", "Currency: CAD")
  .replace("Bill to: Synthetic media client", "Bill to: One client\nBill to: Another client")
  .replace("Invoice Date: 2026-10-21", "Invoice Date: 2026-10-21\nIssue date: 2026-10-22"), "\u202einvoice.txt");
assert.equal(mixed.currency, "");
assert.equal(mixed.clientName, "");
assert.equal(mixed.issueDate, "");
assert.equal(mixed.fileName, undefined);
assert.deepEqual(parseInvoiceReview("INVOICE\nTotal: USD 60.00", "total-only.txt").lineItems, []);
assert.equal(parseInvoiceReview("INVOICE\nAmount due USD 60.00", "due-only.txt"), null);
assert.equal(parseInvoiceReview("Receipt\nVendor camera rentals\nRental CAD 150.00\nTotal CAD 150.00"), null);
assert.equal(parseInvoiceReview("Payment Receipt\n" + invoice), null);
assert.equal(parseInvoiceReview("Estimate\n" + invoice), null);
assert.equal(parseInvoiceReview(invoice + "\nInvoice #DIFFERENT"), null);
assert.equal(parseInvoiceReview("Game recap\nEvent 2026-12-11\nTeam total CAD 500.00"), null);
const manyItems = parseInvoiceReview(["INVOICE", ...Array.from({ length: 101 }, (_, index) =>
  `Image editing batch ${index + 1} | 1 | USD 1.00 | USD 1.00`), "Total USD 101.00"].join("\n"));
assert.equal(manyItems.lineItems.length, 100);
assert.equal(manyItems.itemLimitReached, true);
assert.equal(manyItems.sourceTotalMinor, 10100);

globalThis.FileReader = class {
  readAsText(file) {
    file.text().then(result => { this.result = result; this.onload(); }, () => this.onerror());
  }
  readAsArrayBuffer(file) {
    file.arrayBuffer().then(result => { this.result = result; this.onload(); }, () => this.onerror());
  }
};

const pdf = (body, metadata = "") => new File([
  "%PDF-1.4\n" + metadata + "\nBT\n" + body.split("\n").map(line => "(" + line + ") Tj").join("\n") + "\nET\n%%EOF",
], "source.pdf", { type: "application/pdf" });
assert.deepEqual((await analyzeFile(pdf(invoice))).documentInvoiceReview, extracted);
const metadataOnly = await analyzeFile(pdf("Photography coverage EUR 150.00\nTotal EUR 150.00", "(Invoice No: NOT-AN-INVOICE DOCUMENT)"));
assert.equal(metadataOnly.documentInvoiceReview, null);

const receipt = await analyzeFile(new File(["Receipt\nCamera rental\nRental $150.00\nTotal $150.00"], "receipt.txt", { type: "text/plain" }));
assert.equal(receipt.documentInvoiceReview, null);
assert.ok(receipt.invoiceDraft, "The legacy invoice draft parser remains available to other workspaces");
console.log("PASS Document invoice review preserves explicit evidence, leaves unknowns blank, and rejects receipt or PDF metadata lookalikes.");
