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
const invoiceDrafts = { count: 4, items: [
  { id: "invoice-draft-one", number: "INV-3", issueDate: "2026-12-18", currency: "USD", totalMinor: 37000, clientLabel: "League <A> & Team B" },
  { id: "invoice-draft-two", number: "INV-4", issueDate: "2027-01-01", currency: "GBP", totalMinor: -12850, clientLabel: null },
  { id: "invoice-draft-three", number: "INV-5", issueDate: "2027-01-12", currency: "EUR", totalMinor: 0, clientLabel: "Business Three" },
] };
const overdueInvoices = { count: 2, items: [
  { id: "invoice-one", number: "INV-1", dueDate: "2026-12-30", balanceMinor: 7845, currency: "USD" },
  { id: "invoice-two", number: "INV-2", dueDate: "2027-01-01", balanceMinor: 10000, currency: "EUR" },
] };
const data = {
  ok: true, tenant_id: "client-chicagoshots", today: "2027-01-02", through: "2027-01-09",
  canManageBilling: true, dueProjects, unbilledWork, invoiceDrafts, overdueInvoices,
};
const model = chicagoShotsPrioritiesView(data);
assert.deepEqual(model, { today: data.today, through: data.through, canManageBilling: true, dueProjects, unbilledWork, invoiceDrafts, overdueInvoices });
const render = input => renderChicagoShotsPriorities({ model: chicagoShotsPrioritiesView(input), state: "ready" });
const html = render(data);
assert.match(html, /data-cs-priorities aria-label="Studio priorities"/);
assert.match(html, /data-cs-priority-lane="due-projects"/);
assert.match(html, /data-cs-priority-lane="unbilled-work"/);
assert.match(html, /Completed work without a linked invoice/);
assert.match(html, /data-cs-open-unbilled-work>Review unbilled work/);
assert.match(html, /data-cs-priority-lane="invoice-drafts" aria-label="Invoice drafts to issue"/);
assert.match(html, /data-cs-priority-count>4<\/span>/);
assert.match(html, /href="#page\/money" data-cs-priority-invoice="invoice-draft-one"/);
assert.match(html, /Invoice date <time datetime="2026-12-18"/);
assert.match(html, /League &lt;A&gt; &amp; Team B/);
assert.match(html, /data-cs-open-invoice-drafts>View all drafts/);
assert.match(html, /data-cs-priority-lane="overdue-invoices"/);
assert.match(html, /data-cs-open-overdue-invoices>View overdue invoices/);
assert.match(html, /data-cs-open-invoice-balances>View open balances/);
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
for (const row of invoiceDrafts.items) {
  const amount = new Intl.NumberFormat(undefined, {
    style: "currency", currency: row.currency, currencyDisplay: "code", minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(row.totalMinor / 100);
  assert.ok(html.includes('<span class="cs-priority-amount">' + amount + '</span>'));
}
assert.doesNotMatch(html, /data-cs-priorities-retry/);
assert.match(html, /Saved delivery deadlines are unavailable/);
assert.doesNotMatch(html, /data-cs-open-due-deliveries/);

const linkedDelivery = {
  id: "00000000-0000-4000-8000-000000000951", projectId: "00000000-0000-4000-8000-000000000901",
  title: "Final <gallery>", projectTitle: "Team A & B", due: data.through,
};
const dueDeliveries = { count: 1, items: [linkedDelivery] };
assert.deepEqual(chicagoShotsPrioritiesView({ ...data, dueDeliveries }).dueDeliveries, dueDeliveries);
const deliveryHtml = render({ ...data, canManageBilling: false, dueDeliveries, unbilledWork: null, invoiceDrafts: null, overdueInvoices: null });
assert.match(deliveryHtml, /href="#page\/business-projects" data-cs-priority-delivery="00000000-0000-4000-8000-000000000951"/);
assert.match(deliveryHtml, /Final &lt;gallery&gt;/);
assert.match(deliveryHtml, /Team A &amp; B/);
assert.match(deliveryHtml, /data-cs-open-due-deliveries/);
assert.doesNotMatch(deliveryHtml, /data-cs-priority-invoice=/);
const unknownDeliveries = render({ ...data, dueDeliveries: null });
assert.match(unknownDeliveries, /Saved delivery deadlines are unavailable/);
assert.match(unknownDeliveries, /data-cs-priorities-retry/);
assert.match(unknownDeliveries, /data-cs-priority-invoice="invoice-one"/);

const empty = { count: 0, items: [] };
assert.match(render({ ...data, dueProjects: empty }), /No projects due in this window/);
const unbilledEmpty = render({ ...data, unbilledWork: empty });
assert.match(unbilledEmpty, /No completed projects without a linked invoice/);
assert.doesNotMatch(unbilledEmpty, /data-cs-open-unbilled-work/);
const unbilledUnknown = render({ ...data, unbilledWork: null });
assert.match(unbilledUnknown, /Saved project and invoice links are unavailable/);
assert.doesNotMatch(unbilledUnknown, /data-cs-open-unbilled-work/);
const overdueEmpty = render({ ...data, overdueInvoices: empty });
assert.match(overdueEmpty, /No overdue sent invoices with a balance/);
assert.doesNotMatch(overdueEmpty, /data-cs-open-overdue-invoices/);
assert.match(overdueEmpty, /data-cs-open-invoice-balances/);
assert.match(render({ ...data, invoiceDrafts: empty }), /No invoice drafts to issue/);
assert.doesNotMatch(render({ ...data, invoiceDrafts: { count: 3, items: invoiceDrafts.items } }), /data-cs-open-invoice-drafts/);
const restricted = render({ ...data, canManageBilling: false, unbilledWork: null, invoiceDrafts: null, overdueInvoices: null });
assert.equal([...restricted.matchAll(/Available to workspace owners and admins/gu)].length, 2);
assert.doesNotMatch(restricted, /data-cs-priority-invoice|data-cs-priorities-retry|invoice-drafts|data-cs-open-overdue-invoices|data-cs-open-invoice-balances|data-cs-open-unbilled-work/);
const draftsUnknown = render({ ...data, invoiceDrafts: null });
assert.match(draftsUnknown, /Saved invoice drafts are unavailable/);
assert.match(draftsUnknown, /data-cs-priorities-retry/);
assert.match(draftsUnknown, /data-cs-priority-invoice="invoice-one"/);
assert.match(draftsUnknown, /data-cs-open-overdue-invoices/);
assert.doesNotMatch(draftsUnknown, /No invoice drafts to issue|data-cs-open-invoice-drafts/);
const partial = render({ ...data, overdueInvoices: null });
assert.match(partial, /Saved invoice balances are unavailable/);
assert.match(partial, /data-cs-priorities-retry/);
assert.match(partial, /data-cs-priority-project="project-past"/);
assert.match(partial, /data-cs-priority-invoice="invoice-draft-one"/);
assert.doesNotMatch(partial, /No overdue sent invoices|data-cs-open-overdue-invoices/);
assert.match(partial, /data-cs-open-invoice-balances/);
const failed = renderChicagoShotsPriorities({ state: "error", error: "<Offline>" });
assert.match(failed, /role="alert">&lt;Offline&gt;/);
assert.match(failed, /data-cs-priorities-retry/);
assert.match(renderChicagoShotsPriorities({ state: "loading" }), /aria-busy="true"/);
assert.doesNotMatch(renderChicagoShotsPriorities({ model, state: "loading" }), /data-cs-open-overdue-invoices|data-cs-open-invoice-balances/);
assert.doesNotMatch(renderChicagoShotsPriorities({ model, state: "denied" }), /data-cs-priorities-retry|data-cs-open-overdue-invoices|data-cs-open-invoice-balances/);

for (const invalid of [
  { ...data, tenant_id: "other" },
  { ...data, today: "2026-02-30" },
  { ...data, through: "2027-01-10" },
  { ...data, canManageBilling: false },
  { ...data, dueProjects: { count: 2, items: dueProjects.items } },
  { ...data, dueDeliveries: { count: 2, items: [linkedDelivery, linkedDelivery] } },
  { ...data, dueDeliveries: { count: 1, items: [{ ...linkedDelivery, projectId: linkedDelivery.id }] } },
  { ...data, dueDeliveries: { count: 1, items: [{ ...linkedDelivery, due: "2027-01-10" }] } },
  { ...data, dueProjects: { count: 3, items: [dueProjects.items[0], dueProjects.items[1], dueProjects.items[1]] } },
  { ...data, dueProjects: { count: 1, items: [{ ...dueProjects.items[0], due: "2027-01-10" }] } },
  { ...data, unbilledWork: { count: 1, items: [{ ...unbilledWork.items[0], completedOn: "2027-01-10" }] } },
  { ...data, canManageBilling: false, unbilledWork: null, overdueInvoices: null },
  { ...data, invoiceDrafts: { count: 4, items: invoiceDrafts.items.slice(0, 2) } },
  { ...data, invoiceDrafts: { count: 1, items: [{ ...invoiceDrafts.items[0], id: overdueInvoices.items[0].id }] } },
  { ...data, invoiceDrafts: { count: 1, items: [{ ...invoiceDrafts.items[0], issueDate: "2026-02-30" }] } },
  { ...data, invoiceDrafts: { count: 1, items: [{ ...invoiceDrafts.items[0], totalMinor: 1.25 }] } },
  { ...data, invoiceDrafts: { count: 1, items: [{ ...invoiceDrafts.items[0], clientLabel: false }] } },
  { ...data, overdueInvoices: { count: 4, items: overdueInvoices.items } },
  { ...data, overdueInvoices: { count: 1, items: [{ ...overdueInvoices.items[0], balanceMinor: 0 }] } },
  { ...data, overdueInvoices: { count: 1, items: [{ ...overdueInvoices.items[0], dueDate: data.today }] } },
]) {
  assert.throws(() => chicagoShotsPrioritiesView(invalid), /could not be verified/);
}
const awaitingQuotes = { count: 5, items: [
  { id: "quote-one", versionId: "version-1", buyer: "Team <A> & B", title: "Tournament <recap>", sentOn: "2026-12-30" },
  { id: "quote-two", versionId: "version-2", buyer: "Team Two", title: null, sentOn: "2027-01-01" },
  { id: "quote-three", versionId: "version-3", buyer: "Team Three", title: "One-game shoot", sentOn: data.today },
] };
const unsafeQuoteRow = { ...awaitingQuotes.items[0], priceMinor: 7000, evidenceReference: "PRIVATE EVIDENCE" };
const rawQuotes = { ...awaitingQuotes, items: [unsafeQuoteRow, ...awaitingQuotes.items.slice(1)] };
const withQuotes = { ...data, awaitingQuotes: rawQuotes };
const quoteLane = markup => markup.match(/<section class="cs-priority-lane" data-cs-priority-lane="awaiting-quotes"[\s\S]*?<\/section>/u)?.[0] || "";
assert.deepEqual(chicagoShotsPrioritiesView(withQuotes).awaitingQuotes, awaitingQuotes);
const longQuote = { ...awaitingQuotes.items[0], id: "q".repeat(120), versionId: "v".repeat(120) };
assert.deepEqual(chicagoShotsPrioritiesView({ ...data, awaitingQuotes: { count: 1, items: [longQuote] } }).awaitingQuotes.items[0], longQuote);
const quoteHtml = quoteLane(render(withQuotes));
assert.match(quoteHtml, /aria-label="Quotes awaiting reply"/u);
assert.match(quoteHtml, /data-cs-priority-count>5<\/span>/u);
assert.match(quoteHtml, /href="#page\/money" data-cs-priority-quote="quote-one" data-cs-priority-quote-version="version-1"/u);
assert.equal([...quoteHtml.matchAll(/data-cs-priority-quote=/gu)].length, 3);
assert.match(quoteHtml, /Team &lt;A&gt; &amp; B/u);
assert.match(quoteHtml, /Tournament &lt;recap&gt; · Sent <time datetime="2026-12-30"/u);
assert.match(quoteHtml, /Sent <time datetime="2027-01-02"/u);
assert.match(quoteHtml, /data-cs-open-awaiting-quotes>Review quotes/u);
assert.doesNotMatch(quoteHtml, /PRIVATE EVIDENCE|7000|null|Overdue|Due today|days ago/u);
assert.equal(quoteLane(html), "", "Older priorities responses keep their previous layout.");
const emptyQuotes = quoteLane(render({ ...data, awaitingQuotes: empty }));
assert.match(emptyQuotes, /data-cs-priority-count>0<\/span>.*No quotes awaiting reply\./su);
assert.match(emptyQuotes, /data-cs-open-awaiting-quotes>Review quotes/u);
const unavailableQuotes = render({ ...data, awaitingQuotes: null });
assert.match(quoteLane(unavailableQuotes), /Saved quote follow-ups are unavailable\./u);
assert.match(quoteLane(unavailableQuotes), /data-cs-open-awaiting-quotes>Review quotes/u);
assert.doesNotMatch(quoteLane(unavailableQuotes), /data-cs-priority-count|No quotes awaiting reply/u);
assert.match(unavailableQuotes, /data-cs-priorities-retry/u);
assert.equal(quoteLane(render({ ...data, canManageBilling: false, unbilledWork: null, invoiceDrafts: null, overdueInvoices: null, awaitingQuotes })), "");
const downgraded = chicagoShotsPrioritiesView(withQuotes, { canViewAwaitingQuotes: false });
assert.equal(quoteLane(renderChicagoShotsPriorities({ model: downgraded, state: "ready" })), "");
assert.equal(quoteLane(renderChicagoShotsPriorities({ model: chicagoShotsPrioritiesView(withQuotes), state: "loading" })), "");
assert.equal(quoteLane(renderChicagoShotsPriorities({ model: chicagoShotsPrioritiesView(withQuotes), state: "denied" })), "");
for (const bad of [
  { count: 4, items: awaitingQuotes.items.slice(0, 2) },
  { count: 2, items: [awaitingQuotes.items[0], awaitingQuotes.items[0]] },
  ...[
    { id: "quote\" invalid" }, { id: "q".repeat(121) }, { versionId: "bad version" }, { versionId: "v".repeat(121) },
    { buyer: "" }, { title: false }, { sentOn: "2026-02-30" }, { sentOn: "2027-01-03" },
  ].map(patch => ({ count: 1, items: [{ ...awaitingQuotes.items[0], ...patch }] })),
]) {
  const safeView = chicagoShotsPrioritiesView({ ...data, awaitingQuotes: bad });
  assert.equal(safeView.awaitingQuotes, null, "Malformed quote metadata makes only that lane unavailable.");
  assert.deepEqual(safeView.dueProjects, dueProjects);
}
console.log("Studio priorities verify scope, preview counts, deadline dates, saved drafts, matched balances, quote follow-ups, and safe navigation.");
