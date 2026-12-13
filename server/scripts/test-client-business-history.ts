import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createBusinessRecord, updateBusinessRecord } from "../src/business-workspaces/business-records.js";
import { readClientBusinessHistory } from "../src/business-workspaces/client-business-history.js";
import { addFinanceTransaction, saveFinanceReceiptReference, setFinanceInvoiceMatch, voidFinanceTransaction } from "../src/finance/finance-ledger-store.js";
import { createInvoice, setInvoiceStatus } from "../src/finance/invoice-store.js";

const base = resolve(tmpdir());
const root = await mkdtemp(join(base, "pf-client-history-"));
const tenantId = "client-chicagoshots";
const actor = "history-fixture";
const contactId = randomUUID();
const projectsRoot = join(root, "projects");
const invoicesRoot = join(root, "invoices");
const ledgerRoot = join(root, "ledger");
const invoiceScope = { tenantId, actor, root: invoicesRoot };
const ledgerScope = { tenantId, actor, root: ledgerRoot };
const asOf = new Date("2030-04-05T04:50:00Z");
const read = () => readClientBusinessHistory({ tenantId, contactId, projectsRoot, invoicesRoot, ledgerRoot, asOf });

try {
  assert.deepEqual(await read(), { projects: [], invoices: [] });
  const project = await createBusinessRecord(tenantId, {
    kind: "project", title: "Spring production", status: "complete", customer: "Same client", clientContactId: contactId,
    due: "2030-04-03", completedOn: "2030-04-04", notes: "PRIVATE_NOTES",
  }, actor, projectsRoot, async () => true, { asOf });
  // Reopen after the completed date, then read this fixture at an earlier report cutoff.
  const laterAsOf = new Date("2030-04-05T05:10:00Z");
  const future = await createBusinessRecord(tenantId, {
    kind: "project", title: "Future completion", status: "complete", clientContactId: contactId,
    due: "2030-04-09", completedOn: "2030-04-05",
  }, actor, projectsRoot, async () => true, { asOf: laterAsOf });
  await updateBusinessRecord(tenantId, future.id, { expectedVersion: future.version, status: "production" },
    actor, projectsRoot, undefined, { asOf: laterAsOf });
  await createBusinessRecord(tenantId, {
    kind: "project", title: "Next production", status: "production", clientContactId: contactId, due: "2030-04-06",
  }, actor, projectsRoot, async () => true);
  await createBusinessRecord(tenantId, {
    kind: "project", title: "Undated production", status: "briefing", clientContactId: contactId,
  }, actor, projectsRoot, async () => true);
  await createBusinessRecord(tenantId, {
    kind: "project", title: "Previous production", status: "complete", clientContactId: contactId, completedOn: "2030-03-27",
  }, actor, projectsRoot, async () => true, { asOf });
  await createBusinessRecord(tenantId, {
    kind: "project", title: "LEGACY_NAME_ONLY", status: "complete", customer: "Same client",
  }, actor, projectsRoot);

  const invoice = { clientName: "Same client", issueDate: "2030-04-02", dueDate: "2030-04-30",
    lineItems: [{ description: "PRIVATE_LINE_ITEM", quantity: 1, unitPriceMinor: 25_000 }], currency: "USD" };
  const [first, second, legacy] = await Promise.all([
    createInvoice({ ...invoiceScope, invoice }),
    createInvoice({ ...invoiceScope, invoice: { ...invoice, status: "paid" } }),
    createInvoice({ ...invoiceScope, invoice: { ...invoice, clientEmail: "private-legacy@example.test" } }),
  ]);
  const invoiceId = first.result.invoice.id;
  const paidId = second.result.invoice.id;
  const invoiceFile = first.path;
  const stored = JSON.parse(await readFile(invoiceFile, "utf8"));
  // Link existing synthetic rows in this isolated store without a client database dependency.
  for (const row of stored.invoices) {
    if (row.id !== legacy.result.invoice.id) row.clientContactId = contactId;
  }
  await writeFile(invoiceFile, JSON.stringify(stored), "utf8");

  async function match(description: string, amountMinor: number, date: string) {
    const result = await addFinanceTransaction({ ...ledgerScope,
      transaction: { description, amountMinor, date, currency: "USD", category: "Sales income" },
    });
    const transactionId = result.result.transaction.id;
    await setFinanceInvoiceMatch({ ...ledgerScope, transactionId, invoiceId, invoiceRoot: invoicesRoot, expectedMatchId: null });
    return transactionId;
  }
  const paymentId = await match("PRIVATE_DESCRIPTION", 10_000, "2030-04-04");
  const savedReceipt = await saveFinanceReceiptReference({
    ...ledgerScope, transactionId: paymentId, expectedReceiptId: null, reference: "Studio receipt", url: "https://example.test/receipt",
    attachment: { file_name: "Studio receipt.pdf", media_type: "application/pdf",
      content_base64: Buffer.from("%PDF-1.7\n%%EOF\n").toString("base64") },
  });
  await match("Future payment", 2_000, "2030-04-05");
  const voidedPayment = await match("Voided payment", 1_000, "2030-04-04");
  const ledger = await voidFinanceTransaction({ ...ledgerScope, transactionId: voidedPayment });

  const projectsFile = join(projectsRoot, createHash("sha256").update(tenantId).digest("hex") + ".json");
  const before = await Promise.all([projectsFile, invoiceFile, ledger.path].map(file => readFile(file, "utf8")));
  const history = await read();
  assert.deepEqual(history.projects?.find(row => row.id === project.id), {
    id: project.id, title: "Spring production", status: "complete", due: "2030-04-03", completedOn: "2030-04-04",
  });
  assert.equal(history.projects?.find(row => row.title === "Future completion")?.completedOn, null);
  assert.deepEqual(history.projects?.map(row => row.title),
    ["Next production", "Future completion", "Undated production", "Spring production", "Previous production"]);
  assert.equal(history.invoices?.length, 2);
  assert.deepEqual(history.invoices?.find(row => row.id === invoiceId), {
    id: invoiceId, number: first.result.invoice.number, issueDate: "2030-04-02", dueDate: "2030-04-30",
    status: "draft", totalMinor: 25_000, currency: "USD", matchedMinor: 10_000, balanceMinor: 15_000,
    payments: [{ id: paymentId, date: "2030-04-04", amountMinor: 10_000, receipt: {
      id: savedReceipt.result.receipt.id, reference: "Studio receipt", url: "https://example.test/receipt",
      attachment: savedReceipt.result.receipt.attachment,
    } }],
  });
  const paid = history.invoices?.find(row => row.id === paidId);
  assert.deepEqual([paid?.matchedMinor, paid?.balanceMinor, paid?.payments], [0, 25_000, []]);
  assert.doesNotMatch(JSON.stringify(history), /PRIVATE_|LEGACY_NAME_ONLY|private-legacy@example/);
  assert.deepEqual(await Promise.all([projectsFile, invoiceFile, ledger.path].map(file => readFile(file, "utf8"))), before);

  await setInvoiceStatus({ ...invoiceScope, invoiceId, status: "void" });
  const voidInvoice = (await read()).invoices?.find(row => row.id === invoiceId);
  assert.equal(voidInvoice?.balanceMinor, null);
  assert.equal(voidInvoice?.matchedMinor, 10_000, "Historic evidence remains available for a void invoice.");

  const mixedLedger = JSON.parse(before[2]);
  mixedLedger.transactions.find((row: { id: string }) => row.id === paymentId).tenantId = "unrelated-fixture";
  await writeFile(ledger.path, JSON.stringify(mixedLedger), "utf8");
  const partial = await read();
  assert.equal(partial.projects?.length, 5);
  assert.equal(partial.invoices?.length, 2);
  assert.ok(partial.invoices?.every(row => row.matchedMinor === null && row.balanceMinor === null && row.payments === null));
  await writeFile(invoiceFile, "corrupt invoice fixture", "utf8");
  const missingInvoiceSource = await read();
  assert.equal(missingInvoiceSource.projects?.length, 5);
  assert.equal(missingInvoiceSource.invoices, null);
  await writeFile(projectsFile, "corrupt project fixture", "utf8");
  assert.deepEqual(await read(), { projects: null, invoices: null });

  console.log("PASS client history exact links, current receipt evidence, unknown lanes, and read-only synthetic sources.");
} finally {
  if (dirname(resolve(root)) === base) await rm(root, { recursive: true, force: true });
}
