import assert from "node:assert/strict";
import { mountInvoiceProjectLink } from "../app/js/invoice-project-link.js?v=phantom-live-20261219-416";

const projectId = "00000000-0000-4000-8000-000000000101";
const originalClientId = "00000000-0000-4000-8000-000000000102";
const incorrectClientId = "00000000-0000-4000-8000-000000000103";
const calls = [];
const listeners = new Map();
let closed = false;
const repairButton = { disabled: false, dataset: { act: "invoice-client-link-repair" }, focus() {} };
const body = { isConnected: true };
const root = {
  isConnected: true,
  ownerDocument: { body, activeElement: body },
  innerHTML: "",
  addEventListener: (name, callback) => listeners.set(name, callback),
  removeEventListener: name => listeners.delete(name),
  replaceChildren() {},
  querySelector(selector) {
    if (selector.includes("invoice-client-link-repair")) return repairButton;
    if (selector === "button:not(:disabled)") return repairButton;
    return null;
  },
};
const invoice = {
  id: "invoice-101",
  tenantId: "client-chicagoshots",
  status: "sent",
  number: "INV-2026-0101",
  clientName: "Correct client",
  clientContactId: incorrectClientId,
  projectId,
  updatedAt: "2026-12-19T15:00:00.000Z",
};
const controller = mountInvoiceProjectLink(root, {
  invoice,
  isCurrent: () => true,
  loadProjects: async () => [{ id: projectId, title: "Saved project", clientContactId: originalClientId }],
  reloadInvoice: async () => invoice,
  async save(attempt) {
    const { signal, ...request } = attempt;
    calls.push(request);
    if (calls.length === 1) throw Object.assign(new Error("Connection interrupted"), { status: 503 });
  },
  onClose: () => { closed = true; },
});

const settle = async predicate => {
  for (let index = 0; index < 100; index += 1) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  assert.fail("The invoice client repair did not settle.");
};
const clickRepair = () => listeners.get("click")({
  target: { closest: selector => selector === "button[data-act]" ? repairButton : null },
  stopPropagation() {},
});

try {
  await settle(() => root.innerHTML.includes("data-act=\"invoice-client-link-repair\""));
  assert.match(root.innerHTML, /Current project · Saved project/u);
  assert.match(root.innerHTML, /billed name, amount, dates, and payment history unchanged/u);
  assert.equal(calls.length, 0, "Opening the repair never writes automatically.");

  clickRepair();
  await settle(() => root.innerHTML.includes("Retry original repair"));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].projectId, projectId);
  assert.equal(calls[0].clientContactId, originalClientId);
  assert.equal(calls[0].repairClientLink, true);
  assert.equal(calls[0].expectedUpdatedAt, invoice.updatedAt);
  assert.ok(calls[0].requestId);

  clickRepair();
  await settle(() => closed);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], calls[0], "The retry keeps the exact request and idempotency key.");
  console.log("PASS explicit invoice client-link repair, no write on open, and exact retry after lost acknowledgement.");
} finally {
  controller.destroy();
}
