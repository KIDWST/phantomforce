import assert from "node:assert/strict";
import {
  canRecordHistoricalInvoiceIssuance,
  canRecordInvoiceIssuance,
  invoiceIssuanceToday,
  invoiceStatusLabel,
  renderInvoiceIssuance,
  validInvoiceIssuedOn,
} from "../app/js/invoice-issuance.js";

assert.equal(invoiceIssuanceToday(new Date("2026-12-13T05:59:59Z")), "2026-12-12");
assert.equal(invoiceIssuanceToday(new Date("2026-12-13T06:00:00Z")), "2026-12-13");
assert.equal(invoiceIssuanceToday(new Date("2026-06-13T04:59:59Z")), "2026-06-12");
assert.equal(invoiceIssuanceToday(new Date("2026-06-13T05:00:00Z")), "2026-06-13");
const today = "2026-12-12";
for (const day of ["2024-02-29", "2026-12-10", today]) assert.equal(validInvoiceIssuedOn(day, today), true);
for (const day of ["", "0000-12-10", "2026-02-29", "2026-12-13", "2026-12-12T00:00:00Z", null]) {
  assert.equal(validInvoiceIssuedOn(day, today), false);
}

const draft = { id: "invoice-one", status: "draft", issueDate: "2026-12-01" };
const sent = { ...draft, status: "sent", issuedOn: "2026-12-09" };
assert.equal(canRecordInvoiceIssuance(draft), true);
assert.equal(canRecordInvoiceIssuance({ ...draft, issuedOn: sent.issuedOn }), false);
assert.equal(canRecordInvoiceIssuance({ ...draft, id: "" }), false);
assert.equal(canRecordInvoiceIssuance(sent), false);
assert.equal(invoiceStatusLabel(draft), "Draft");
assert.equal(invoiceStatusLabel(sent), "Issued · recorded");
assert.equal(invoiceStatusLabel({ ...draft, status: "sent" }), "Sent · recorded");
assert.equal(invoiceStatusLabel({ ...draft, status: "sent", issuedOn: "2026-02-30" }), "Sent · recorded");
assert.equal(invoiceStatusLabel({ ...sent, status: "paid" }), "Paid · recorded");
assert.equal(invoiceStatusLabel({ ...sent, status: "void" }), "Void");
assert.equal(invoiceStatusLabel({ ...sent, status: "unknown" }), "Status unavailable");

const options = { invoice: draft, today, canManage: true };
assert.match(renderInvoiceIssuance(options), /data-act="invoice-issue-open" data-id="invoice-one"\s*>Record issued/);
assert.equal(renderInvoiceIssuance({ ...options, canManage: false }), "");
const editor = renderInvoiceIssuance({ ...options, editing: true });
assert.match(editor, /data-finance-invoice-issue-form data-id="invoice-one" data-preserve-workspace/);
assert.match(editor, /name="issuedOn" type="date" required value="2026-12-12" max="2026-12-12"/);
assert.doesNotMatch(editor, /2026-12-01|min="/);
assert.match(editor, /Use after sending or handing off the invoice/);
assert.match(editor, /data-act="invoice-issue-cancel" data-id="invoice-one"\s*>Cancel/);
assert.match(renderInvoiceIssuance({ ...options, editing: true, issuedOn: "" }), /required value=""/);
assert.match(renderInvoiceIssuance({ ...options, editing: true, issuedOn: "2026-12-05" }), /required value="2026-12-05"/);
const pending = renderInvoiceIssuance({ ...options, pending: true, issuedOn: "2026-12-05", error: "<Retry needed>" });
assert.match(pending, /required value="2026-12-05" max="2026-12-12"\s*aria-describedby="finance-invoice-issue-help" disabled/);
assert.match(pending, /data-act="invoice-issue-cancel" data-id="invoice-one" disabled/);
assert.match(pending, /type="submit" class="btn btn-primary"\s*>Retry original issuance/);
assert.match(pending, /role="alert">&lt;Retry needed&gt;/);
assert.match(renderInvoiceIssuance({ ...options, editing: true, busy: true }), /type="submit" class="btn btn-primary" disabled>Saving/);

const issued = renderInvoiceIssuance({ ...options, invoice: sent, canManage: false });
assert.match(issued, /Actual issue date <time data-invoice-issued-on datetime="2026-12-09"/);
assert.doesNotMatch(issued, /data-act=/);
const previouslyIssued = renderInvoiceIssuance({ ...options, invoice: { ...sent, status: "draft" } });
assert.match(previouslyIssued, /data-invoice-issued-on/);
assert.doesNotMatch(previouslyIssued, /invoice-issue-open/);
const refreshDuringPending = renderInvoiceIssuance({ ...options, invoice: sent, pending: true });
assert.match(refreshDuringPending, /data-act="invoice-issue-retry" data-id="invoice-one"\s*>Retry original issuance/);
assert.doesNotMatch(refreshDuringPending, /data-finance-invoice-issue-form/);
assert.match(renderInvoiceIssuance({ ...options, invoice: sent, error: "Changed" }), /role="alert">Changed/);

for (const status of ["sent", "paid"]) {
  const legacy = { ...draft, status };
  const historical = { ...options, invoice: legacy, mode: "historical" };
  assert.equal(canRecordHistoricalInvoiceIssuance(legacy), true);
  assert.equal(canRecordInvoiceIssuance(legacy), false);
  assert.equal(renderInvoiceIssuance({ ...historical, canManage: false }), "");
  assert.equal(renderInvoiceIssuance({ ...options, invoice: legacy }), "");
  assert.match(renderInvoiceIssuance(historical), /data-act="invoice-issue-open" data-id="invoice-one"\s*>Record issue date/);
  const historicalEditor = renderInvoiceIssuance({ ...historical, editing: true });
  assert.match(historicalEditor, /data-issuance-mode="historical"/);
  assert.match(historicalEditor, /name="issuedOn" type="date" required value="" max="2026-12-12"/);
  assert.match(historicalEditor, /Enter the date you actually sent or handed off this invoice/);
  assert.match(historicalEditor, /Save issue date/);
  assert.doesNotMatch(historicalEditor, /2026-12-01|min="/);
  assert.match(renderInvoiceIssuance({ ...historical, pending: true, issuedOn: "2026-12-05" }), /type="submit" class="btn btn-primary"\s*>Retry original issue date/);
  const confirmed = { ...historical, invoice: { ...legacy, issuedOn: sent.issuedOn } };
  assert.match(renderInvoiceIssuance(confirmed), /data-invoice-issued-on datetime="2026-12-09"/);
  assert.doesNotMatch(renderInvoiceIssuance(confirmed), /invoice-issue-open/);
  assert.match(renderInvoiceIssuance({ ...confirmed, pending: true }), /data-act="invoice-issue-retry" data-id="invoice-one"\s*>Retry original issue date/);
}
for (const invoice of [draft, sent, { ...draft, status: "void" }, { ...draft, status: "paid", id: "" }]) {
  assert.equal(canRecordHistoricalInvoiceIssuance(invoice), false);
}
console.log("Invoice issuance distinguishes actual and document dates, Chicago day boundaries, legacy statuses, and exact retry state.");
