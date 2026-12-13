import assert from "node:assert/strict";
import { planAccountingExport } from "../app/js/accounting-export.js";

const tenantId = "client-chicagoshots";
const from = "2026-12-01";
const through = "2026-12-31";
const receiptId = "149acbc8-35ce-49e6-89b8-f9e40e2345e1";
const attachment = {
  fileName: "Café, final.pdf", mediaType: "application/pdf", byteLength: 1_234, sha256: "a".repeat(64),
};
const receipt = {
  id: receiptId, reference: "  ＋external()", url: "https://example.test/secret?token=PRIVATE",
  attachment: { ...attachment, content_base64: "PRIVATE_BINARY" },
};
const payment = (id, overrides = {}) => ({
  id, tenantId, date: from, description: "Studio payment", category: "Sales income", account: "Checking",
  currency: "USD", amountMinor: 10_051, testMode: false, voidedAt: null, reconciliationStatus: "reconciled", source: "manual", ...overrides,
});
const invoice = (id, overrides = {}) => ({
  id, tenantId, number: `INV-${id}`, clientName: "Chicago Café", status: "sent",
  issueDate: "2026-12-05", dueDate: "2027-01-09", currency: "USD", totalMinor: 25_005, ...overrides,
});
const link = invoiceId => ({
  id: "0bcf58c8-67c8-4d56-afe9-d3d314b714c6", invoiceId,
  matchedAt: "2026-12-31T15:59:00Z", matchedBy: "fixture-owner",
});
const invoiceRows = [
  invoice("native-issued", { issuedOn: through, currency: "EUR", clientCompany: "=BAD()" }),
  invoice("outside-linked", { issuedOn: "2026-09-02", issueDate: "2026-09-01", status: "paid" }),
  invoice("legacy-no-issuance", { status: "sent" }),
  invoice("old-not-linked", { issuedOn: "2026-09-02" }),
  invoice("historical-void", { issuedOn: from, status: "void", totalMinor: 0 }),
  invoice("reopened", { issuedOn: "2026-12-16", status: "draft" }),
  invoice("ordinary-draft", { status: "draft" }),
  invoice("other-workspace-invoice", { issuedOn: from, tenantId: "elsewhere" }),
];
const ledgerRows = [
  payment("end-payment", { date: through, invoiceMatch: link("outside-linked"), receipt }),
  payment("start-expense", {
    description: '\t=HYPERLINK("x","call")\nSecond line', date: from, amountMinor: -209, currency: "CAD",
    category: "Supplies", account: "@remote", receipt: { ...receipt, reference: '"Same" reference', url: null },
    projectId: "2c06cf29-c7a3-4240-a5d9-b3eafab30aed", projectTitle: "=Crew costs",
    clientContactId: "fb00463c-62a9-4727-b6a9-09af4b445a14",
  }),
  payment("reference-only", {
    date: "2026-12-05", amountMinor: 7, currency: "JPY", reconciliationStatus: "matched", source: "provider_sync",
    receipt: { id: "legacy-receipt-id", reference: "Journal 24", url: "https://private.example.test/with-key" },
  }),
  payment("excluded-test", { testMode: true, receipt }),
  payment("excluded-void", { voidedAt: "2026-12-11T16:00:00Z", receipt }),
  payment("excluded-other-tenant", { tenantId: "elsewhere", receipt }),
  payment("excluded-prior", { date: "2026-11-30", receipt }),
  payment("excluded-later", { date: "2027-01-01", receipt }),
];
const ledger = { tenantId, schemaVersion: 1, transactions: ledgerRows };
const input = { tenantId, from, through, ledger, invoices: invoiceRows };

function decodeRows(entry) {
  const source = new TextDecoder().decode(entry.bytes);
  const separator = source.indexOf("\r\n");
  const fields = source.slice(0, separator).split(",");
  const rows = [];
  let start = separator + 2;
  while (start < source.length) {
    const cells = [];
    for (const _ of fields) {
      const match = /^"((?:[^"]|"")*)"/u.exec(source.slice(start));
      assert.ok(match, "CSV body field must be enclosed, including multiline text and quotes.");
      cells.push(match[1].replace(/""/gu, '"'));
      start += match[0].length;
      if (cells.length < fields.length) assert.equal(source[start++], ",");
    }
    assert.equal(source.slice(start, start + 2), "\r\n");
    start += 2;
    rows.push(Object.fromEntries(fields.map((field, index) => [field, cells[index]])));
  }
  return rows;
}

const before = structuredClone(input);
const plan = planAccountingExport(input);
assert.deepEqual(input, before);
assert.deepEqual(plan.entries.map(entry => entry.name), ["transactions.csv", "invoices.csv"]);
for (const entry of plan.entries) {
  assert.ok(entry.bytes instanceof Uint8Array);
  assert.deepEqual([...entry.bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.doesNotMatch(new TextDecoder().decode(entry.bytes), /PRIVATE|https?:\/\//u);
}

const transactions = decodeRows(plan.entries[0]);
assert.deepEqual(transactions.map(row => row.transaction_id), ["start-expense", "reference-only", "end-payment"]);
assert.deepEqual(transactions.map(row => [row.currency, row.amount_minor, row.amount, row.reconciliation_status]), [
  ["CAD", "-209", "-2.09", "reconciled"], ["JPY", "7", "0.07", "matched"], ["USD", "10051", "100.51", "reconciled"],
]);
assert.equal(transactions[0].description, "'\t=HYPERLINK(\"x\",\"call\")\nSecond line");
assert.equal(transactions[0].account, "'@remote");
assert.equal(transactions[0].receipt_reference, '"Same" reference');
assert.equal(transactions[0].project_id, ledgerRows[1].projectId);
assert.equal(transactions[0].project_title, "'=Crew costs");
assert.equal(transactions[0].client_contact_id, ledgerRows[1].clientContactId);
assert.equal(transactions[1].project_id, "");
assert.equal(transactions[1].client_contact_id, "");
assert.equal(transactions[1].receipt_id, "legacy-receipt-id");
assert.equal(transactions[1].receipt_file, "");
assert.equal(transactions[1].receipt_original_filename, "");
assert.equal(transactions[1].source, "provider_sync");
assert.equal(transactions[2].receipt_reference, "'  ＋external()");
assert.equal(transactions[2].receipt_original_filename, attachment.fileName);
assert.equal(transactions[2].invoice_id, "outside-linked");
assert.ok(transactions.every(row => row.workspace_id === tenantId));
assert.deepEqual(plan.receipts.map(file => file.transactionId), ["start-expense", "end-payment"]);
const names = plan.receipts.map(file => file.name);
assert.deepEqual(names, [`receipts/0001-${receiptId}.pdf`, `receipts/0002-${receiptId}.pdf`]);
assert.deepEqual(transactions.filter(row => row.receipt_file).map(row => row.receipt_file), names);
assert.deepEqual(plan.receipts[1].receipt, { id: receiptId, reference: receipt.reference, attachment });

const invoices = decodeRows(plan.entries[1]);
assert.deepEqual(invoices.map(row => [row.invoice_id, row.status, row.issued_on]), [
  ["outside-linked", "paid", "2026-09-02"], ["historical-void", "void", from],
  ["reopened", "draft", "2026-12-16"], ["native-issued", "sent", through],
]);
assert.equal(invoices[1].total, "0.00");
assert.equal(invoices[3].currency, "EUR");
assert.equal(invoices[3].client_name, "Chicago Café");
assert.equal(invoices[3].client_company, "'=BAD()");
assert.ok(invoices.every(row => row.workspace_id === tenantId));
assert.deepEqual(planAccountingExport({ ...input, ledger: { ...ledger, transactions: [...ledgerRows].reverse() },
  invoices: [...invoiceRows].reverse() }), plan);

const empty = planAccountingExport({ ...input, ledger: { ...ledger, transactions: [] }, invoices: [] });
assert.ok(empty.entries.every(entry => decodeRows(entry).length === 0));
assert.deepEqual(empty.receipts, []);
for (const dates of [{ from: "2026-02-29" }, { through: "2026-11-30" }, { from: "2026-12-1" }]) {
  assert.throws(() => planAccountingExport({ ...input, ...dates }), /valid start and end date/u);
}
assert.throws(() => planAccountingExport({ ...input, ledger: { ...ledger, tenantId: "elsewhere" } }), /this workspace/u);
assert.throws(() => planAccountingExport({ ...input, ledger: { ...ledger, schemaVersion: 2 } }), /this workspace/u);
assert.throws(() => planAccountingExport({ ...input, invoices: null }), /this workspace/u);
for (const invalid of [
  payment("bad-date", { date: "2026-12-32" }), payment("bad-amount", { amountMinor: 123.456 }),
  payment("invalid-currency", { currency: "US" }), payment("not-scoped", { tenantId: null }),
  payment("no-authority", { testMode: undefined }), payment("missing-invoice", { invoiceMatch: link("legacy-missing") }),
  payment("foreign-invoice", { invoiceMatch: link("other-workspace-invoice") }),
  payment("wrong-currency", { invoiceMatch: link("native-issued") }),
  payment("unbound-expense-client", { amountMinor: -7500, clientContactId: ledgerRows[1].clientContactId }),
  payment("unsafe-attachment", { receipt: { ...receipt, attachment: { ...attachment, fileName: "../receipt.pdf" } } }),
]) {
  assert.throws(() => planAccountingExport({ ...input, ledger: { ...ledger, transactions: [invalid] } }), /could not be verified/u);
}
assert.throws(() => planAccountingExport({ ...input, ledger: { ...ledger, transactions: [ledgerRows[0], ledgerRows[0]] } }), /could not be verified/u);
assert.throws(() => planAccountingExport({ ...input, invoices: [...invoiceRows, invoiceRows[0]] }), /could not be verified/u);

console.log("PASS Accounting export date scope, exact amounts and links, attachment paths, and formula-neutral CSVs.");
