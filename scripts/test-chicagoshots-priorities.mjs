import assert from "node:assert/strict";
import { chicagoShotsPrioritiesView, renderChicagoShotsPriorities } from "../app/js/chicagoshots-priorities.js";

const dueProjects = { count: 5, items: [
  { id: "project-past", title: "Past media session <urgent>", due: "2026-12-30" },
  { id: "project-now", title: "Shoot today", due: "2027-01-02" },
  { id: "project-window-end", title: "Next weekend", due: "2027-01-09" },
] };
const unbilledWork = { count: 2, items: [
  { id: "unbilled-one", title: "Recorded shoot", completedOn: "2026-12-28", clientLabel: "League A & Team B" },
  { id: "unbilled-two", title: "Archived production", completedOn: null, clientLabel: null },
] };
const overdueInvoices = { count: 2, items: [
  { id: "invoice-one", number: "INV-1", dueDate: "2026-12-30", balanceMinor: 7845, currency: "USD" },
  { id: "invoice-two", number: "INV-2", dueDate: "2027-01-01", balanceMinor: 10000, currency: "EUR" },
] };
const data = {
  ok: true, tenant_id: "client-chicagoshots", today: "2027-01-02", through: "2027-01-09",
  canManageBilling: true, dueProjects, unbilledWork, overdueInvoices,
};
const model = chicagoShotsPrioritiesView(data);
assert.deepEqual(model, { today: data.today, through: data.through, canManageBilling: true, dueProjects, unbilledWork, overdueInvoices });
const render = input => renderChicagoShotsPriorities({ model: chicagoShotsPrioritiesView(input), state: "ready" });
const html = render(data);
assert.match(html, /data-cs-priorities aria-label="Studio priorities"/);
assert.match(html, /data-cs-priority-lane="due-projects"/);
assert.match(html, /data-cs-priority-lane="unbilled-work"/);
assert.match(html, /Completed work without a linked invoice/);
assert.match(html, /data-cs-priority-lane="overdue-invoices"/);
assert.match(html, /Through <time datetime="2027-01-09"/);
assert.match(html, /data-cs-priority-count>5<\/span>/);
assert.equal([...html.matchAll(/data-cs-priority-project=/gu)].length, 5);
assert.match(html, /href="#page\/business-projects" data-cs-priority-project="project-now"/);
assert.match(html, /href="#page\/money" data-cs-priority-invoice="invoice-one"/);
assert.match(html, /Overdue · <time datetime="2026-12-30"/);
assert.match(html, /<time datetime="2027-01-02">Due today<\/time>/);
assert.match(html, /Past media session &lt;urgent&gt;/);
assert.match(html, /League A &amp; Team B/);
assert.match(html, /Completion date unavailable/);
assert.match(html, /Sent invoices · after matched payments/);
for (const [value, currency] of [[78.45, "USD"], [100, "EUR"]]) {
  const amount = new Intl.NumberFormat(undefined, {
    style: "currency", currency, currencyDisplay: "code", minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(value);
  assert.ok(html.includes(`${amount} remaining`));
}
assert.doesNotMatch(html, /data-cs-priorities-retry/);

const empty = { count: 0, items: [] };
assert.match(render({ ...data, dueProjects: empty }), /No projects due in this window/);
assert.match(render({ ...data, unbilledWork: empty }), /No completed projects without a linked invoice/);
assert.match(render({ ...data, overdueInvoices: empty }), /No overdue sent invoices with a balance/);
const restricted = render({ ...data, canManageBilling: false, unbilledWork: null, overdueInvoices: null });
assert.equal([...restricted.matchAll(/Available to workspace owners and admins/gu)].length, 2);
assert.doesNotMatch(restricted, /data-cs-priority-invoice|data-cs-priorities-retry/);
const partial = render({ ...data, overdueInvoices: null });
assert.match(partial, /Saved invoice balances are unavailable/);
assert.match(partial, /data-cs-priorities-retry/);
assert.match(partial, /data-cs-priority-project="project-past"/);
assert.doesNotMatch(partial, /No overdue sent invoices/);
const failed = renderChicagoShotsPriorities({ state: "error", error: "<Offline>" });
assert.match(failed, /role="alert">&lt;Offline&gt;/);
assert.match(failed, /data-cs-priorities-retry/);
assert.match(renderChicagoShotsPriorities({ state: "loading" }), /aria-busy="true"/);
assert.doesNotMatch(renderChicagoShotsPriorities({ state: "denied" }), /data-cs-priorities-retry/);

for (const invalid of [
  { ...data, tenant_id: "other" },
  { ...data, today: "2026-02-30" },
  { ...data, through: "2027-01-10" },
  { ...data, canManageBilling: false },
  { ...data, dueProjects: { count: 2, items: dueProjects.items } },
  { ...data, dueProjects: { count: 3, items: [dueProjects.items[0], dueProjects.items[1], dueProjects.items[1]] } },
  { ...data, dueProjects: { count: 1, items: [{ ...dueProjects.items[0], due: "2027-01-10" }] } },
  { ...data, unbilledWork: { count: 1, items: [{ ...unbilledWork.items[0], completedOn: "2027-01-10" }] } },
  { ...data, overdueInvoices: { count: 1, items: [{ ...overdueInvoices.items[0], balanceMinor: 0 }] } },
  { ...data, overdueInvoices: { count: 1, items: [{ ...overdueInvoices.items[0], dueDate: data.today }] } },
]) {
  assert.throws(() => chicagoShotsPrioritiesView(invalid), /could not be verified/);
}
console.log("Studio priorities verify scope, preview counts, deadline dates, matched balances, and safe navigation.");
