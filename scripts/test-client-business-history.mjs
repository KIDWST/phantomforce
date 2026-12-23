import assert from "node:assert/strict";
import { clientBusinessHistoryView, renderClientBusinessHistory } from "../app/js/client-business-history.js";

const scope = { tenantId: "client-chicagoshots", contactId: "contact-one" };
const project = (id, overrides = {}) => ({ id, title: "Media Day <spring>", status: "ready", due: "2027-01-04", completedOn: null, ...overrides });
const invoice = (id, overrides = {}) => ({
  id, number: "INV-014", issueDate: "2026-10-03", dueDate: "2026-10-31", status: "sent",
  totalMinor: 12345, currency: "USD", matchedMinor: 0, balanceMinor: 12345, payments: [], ...overrides,
});
const payment = {
  id: "payment-one", date: "2026-10-27", amountMinor: 4500,
  receipt: { reference: "Receipt <007>", url: "https://example.invalid/proof?receipt=007&test=1" },
};
const projects = [
  project("active-one"), project("active-two"), project("active-three"), project("active-four"),
  project("completed-one", { title: "Holiday showcase", status: "complete", due: null, completedOn: "2024-11-27" }),
];
const invoices = [
  invoice("invoice-one", { matchedMinor: 4500, balanceMinor: 7845, payments: [payment] }),
  invoice("invoice-two", { status: "paid", currency: "EUR", matchedMinor: 1000, balanceMinor: 11345,
    payments: [{ ...payment, id: "payment-two", amountMinor: 1000, receipt: null }] }),
  invoice("invoice-three", { status: "void", matchedMinor: 0, balanceMinor: null }),
  invoice("invoice-four", { status: "draft", matchedMinor: null, balanceMinor: null, payments: null }),
];
const envelope = { ok: true, tenant_id: scope.tenantId, contactId: scope.contactId, projects, invoices };
const model = clientBusinessHistoryView(envelope, scope);
assert.deepEqual(model.projects, projects);
assert.deepEqual(model.invoices, invoices);
const companyAccount = { name: "ChicagoShots", contactCount: 2 };
const companyModel = clientBusinessHistoryView({ ...envelope, account: companyAccount }, scope);
assert.deepEqual(companyModel.account, companyAccount);

const expectedAmount = (value, currency) => new Intl.NumberFormat(undefined, {
  style: "currency", currency, currencyDisplay: "code", minimumFractionDigits: 2, maximumFractionDigits: 2,
}).format(value);
const render = (view = model, options = {}) => renderClientBusinessHistory({
  model: view, state: "ready", projectHref: () => "#page/business-projects", invoiceHref: () => "#page/money", ...options,
});
const markup = render();
assert.match(markup, /data-client-business-history aria-label="Work &amp; invoices"/);
assert.match(markup, /href="#page\/business-projects" data-client-history-open-project="active-one"/);
assert.match(markup, /href="#page\/money" data-client-history-open-invoice="invoice-one"/);
assert.doesNotMatch(markup, /<spring>/);
assert.match(markup, /Media Day &lt;spring&gt;/);
assert.match(markup, /data-client-history-completed>\s*<summary>Completed projects \(1\)<\/summary>/);
assert.match(markup, /Holiday showcase/);
assert.match(markup, /Completed · <time datetime="2024-11-27"/);
assert.match(markup, /data-client-history-more-projects>\s*<summary>Show 1 more project/);
assert.match(markup, /data-client-history-more-invoices>\s*<summary>Show 1 more invoice/);
assert.match(markup, /Sent · recorded/);
assert.match(markup, /Paid · recorded/);
assert.match(markup, /Remaining balance/);
assert.match(render(companyModel), /data-client-history-company="ChicagoShots"><strong>Company<\/strong> · ChicagoShots · 2 linked contacts/);
assert.match(markup, /Unmatched amount/);
assert.ok(markup.includes(`data-client-history-matched>${expectedAmount(45, "USD")}`));
assert.ok(markup.includes(`data-client-history-balance>${expectedAmount(78.45, "USD")}`));
assert.ok(markup.includes(`data-client-history-balance>${expectedAmount(113.45, "EUR")}`));
assert.match(markup, /data-client-history-payment="payment-one"/);
assert.match(markup, /data-client-history-receipt href="https:\/\/example\.invalid\/proof\?receipt=007&amp;test=1" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer"/);
assert.match(markup, /Receipt Receipt &lt;007&gt;/);
assert.match(markup, /No receipt attached/);
const receiptId = "0fd186cc-9f7a-4a16-8bc7-9434cf0e89cd";
const attachment = { fileName: "Receipt & notes.pdf", mediaType: "application/pdf", byteLength: 16, sha256: "a".repeat(64) };
const attachedInvoice = invoice("invoice-one", {
  matchedMinor: 4500, balanceMinor: 7845,
  payments: [{ ...payment, receipt: { ...payment.receipt, id: receiptId, attachment } }],
});
const attached = clientBusinessHistoryView({ ...envelope, invoices: [attachedInvoice] }, scope);
assert.match(render(attached, { canDownload: true }),
  /data-client-history-receipt-download="payment-one"\s*data-receipt-id="0fd186cc-9f7a-4a16-8bc7-9434cf0e89cd" aria-label="Download receipt file Receipt &amp; notes.pdf"/);
assert.match(render(attached, { canDownload: true }), /role="status" data-client-history-download-status/);
assert.doesNotMatch(render(attached), /receipt-download/);
assert.doesNotMatch(render(model, { canDownload: true }), /receipt-download/);
assert.match(markup, /Matched payments are unavailable/);
assert.match(markup, /data-client-history-retry/);
assert.doesNotMatch(render(model, { invoiceHref: () => "https://outside.invalid/" }), /outside.invalid/);
const undatedWorkDraft = render(model, { canSaveWork: true, workDraft: {
  mode: "completed", title: "Gridiron Queens 10U media gig", completedOn: "2026-12-21", completionDateUnknown: true,
} });
assert.match(undatedWorkDraft, /name="completionDateUnknown" type="checkbox" value="yes" checked/);
assert.match(undatedWorkDraft, /Completed on<input name="completedOn" type="date" value="2026-12-21"[^>]*disabled/);
assert.match(undatedWorkDraft, /I don’t know the exact completion date/);

const issuedModel = clientBusinessHistoryView({ ...envelope, invoices: [{ ...invoices[0], issuedOn: "2026-12-03" }] }, scope);
assert.equal(issuedModel.invoices[0].issuedOn, "2026-12-03");
assert.match(render(issuedModel), /Issued .* recorded[\s\S]*Recorded issue date[\s\S]*datetime="2026-12-03"/);
const fullyMatched = { ...invoices[0], totalMinor: payment.amountMinor, balanceMinor: 0, issuedOn: "2026-10-22" };
const paidByMatches = clientBusinessHistoryView({ ...envelope, invoices: [fullyMatched] }, scope);
assert.match(render(paidByMatches), /Paid · matched[\s\S]*Recorded issue date/);
assert.equal(paidByMatches.invoices[0].status, "sent");
for (const status of ["draft", "paid"]) {
  const history = clientBusinessHistoryView({ ...envelope, invoices: [{ ...fullyMatched, status }] }, scope);
  assert.doesNotMatch(render(history), /Paid · matched/);
}
assert.throws(() => clientBusinessHistoryView({ ...envelope, invoices: [{ ...invoices[0], issuedOn: "2026-02-31" }] }, scope), /could not be verified/);
assert.throws(() => clientBusinessHistoryView({ ...envelope, account: { ...companyAccount, contactCount: 5001 } }, scope), /could not be verified/);
const emptyModel = clientBusinessHistoryView({ ...envelope, projects: [], invoices: [] }, scope);
const empty = render(emptyModel);
assert.match(empty, /No saved projects linked/);
assert.match(empty, /No saved invoices linked/);
assert.match(empty, /data-client-history-retry>Refresh history/);
const unavailable = render(clientBusinessHistoryView({ ...envelope, projects: null, invoices: null }, scope));
assert.match(unavailable, /Saved projects are unavailable/);
assert.match(unavailable, /Saved invoices are unavailable/);
assert.doesNotMatch(unavailable, /No saved/);
assert.match(unavailable, /data-client-history-retry/);
const error = renderClientBusinessHistory({ state: "error", error: "<Offline>" });
assert.match(error, /role="alert" class="client-history-meta">&lt;Offline&gt;/);
assert.match(error, /data-client-history-retry/);
assert.doesNotMatch(renderClientBusinessHistory({ state: "denied" }), /data-client-history-retry/);

for (const invalid of [
  { ...envelope, tenant_id: "other-tenant" },
  { ...envelope, contactId: "same-name-different-id" },
  { ...envelope, projects: [projects[0], projects[0]] },
  { ...envelope, projects: [project("bad-date", { completedOn: "2026-02-30" })] },
  { ...envelope, invoices: [invoice("bad-balance", { matchedMinor: 0, balanceMinor: 0 })] },
  { ...envelope, invoices: [invoice("non-null-unavailable", { payments: null })] },
  { ...envelope, invoices: [invoices[0], invoice("duplicate-payment", { ...invoices[0], id: "duplicate-payment" })] },
  { ...envelope, invoices: [invoice("unsafe-receipt", {
    matchedMinor: 4500, balanceMinor: 7845, payments: [{ ...payment, receipt: { reference: "Bad URL", url: "javascript:alert(2)" } }],
  })] },
]) {
  assert.throws(() => clientBusinessHistoryView(invalid, scope), /could not be verified/);
}

const finance = {
  through: "2026-12-12",
  coverage: { invoices: true, payments: true, costs: true },
  totals: [
    { currency: "EUR", billedMinor: 10000, collectedMinor: 10000, outstandingMinor: 0, costMinor: 12000, netCashMinor: -2000 },
    { currency: "USD", billedMinor: 50000, collectedMinor: 24000, outstandingMinor: 26000, costMinor: 12000, netCashMinor: 12000 },
  ],
};
const financeEnvelope = {
  ...envelope, finance,
  invoices: [{ ...invoices[0], linkedViaProject: true, linkedProjectId: "active-one" }, ...invoices.slice(1)],
};
const financeModel = clientBusinessHistoryView(financeEnvelope, scope);
assert.deepEqual(financeModel.finance, finance);
const clientTotals = render(financeModel);
assert.match(clientTotals, /Client finances/);
assert.match(clientTotals, /Through <time datetime="2026-12-12"/);
assert.match(clientTotals, /data-client-history-finance-currency="EUR"/);
assert.match(clientTotals, /data-client-history-finance-currency="USD"/);
assert.ok(clientTotals.includes(`data-client-history-finance-metric="netCashMinor">${expectedAmount(-20, "EUR")}`));
assert.match(clientTotals, /Via linked project/);
assert.equal(financeModel.invoices[0].linkedProjectId, "active-one");
assert.doesNotMatch(markup, /Client finances/);

const partial = {
  ...finance, coverage: { invoices: true, payments: false, costs: true },
  totals: [{ ...finance.totals[1], collectedMinor: null, outstandingMinor: null, netCashMinor: null }],
};
const unverified = render(clientBusinessHistoryView({ ...envelope, finance: partial }, scope));
assert.match(unverified, /Could not verify matched payments/);
assert.match(unverified, /data-client-history-finance-metric="outstandingMinor">Unavailable/);
assert.ok(unverified.includes(`data-client-history-finance-metric="billedMinor">${expectedAmount(500, "USD")}`));
assert.ok(unverified.includes(`data-client-history-finance-metric="costMinor">${expectedAmount(120, "USD")}`));

const noFinance = render(clientBusinessHistoryView({ ...envelope, finance: { ...finance, totals: [] } }, scope));
assert.match(noFinance, /No billed invoices, matched payments or linked project costs/);
const missingFinance = render(clientBusinessHistoryView({ ...envelope, finance: {
  ...finance, coverage: { invoices: false, payments: false, costs: false }, totals: [],
} }, scope));
assert.match(missingFinance, /Client finances are unavailable/);
assert.doesNotMatch(missingFinance, /No billed invoices/);
for (const incorrectFinance of [
  { ...finance, through: "2026-02-31" },
  { ...finance, totals: [finance.totals[0], finance.totals[0]] },
  { ...finance, totals: [{ ...finance.totals[0], outstandingMinor: 10001 }] },
  { ...finance, totals: [{ ...finance.totals[0], netCashMinor: 1 }] },
  { ...partial, totals: [{ ...partial.totals[0], outstandingMinor: 0 }] },
]) {
  const tested = clientBusinessHistoryView({ ...envelope, finance: incorrectFinance }, scope);
  assert.equal(tested.finance, null);
  assert.deepEqual(tested.invoices, invoices);
  assert.match(render(tested), /Client finances are unavailable/);
}
assert.throws(() => clientBusinessHistoryView({
  ...financeEnvelope, invoices: [{ ...financeEnvelope.invoices[0], linkedProjectId: "unverified" }],
}, scope), /could not be verified/);
const otherScope = { ...scope, tenantId: "another-business" };
assert.equal(clientBusinessHistoryView({ ...envelope, tenant_id: otherScope.tenantId, finance }, otherScope).finance, undefined);

const deliveryProject = project("00000000-0000-4000-8000-000000000700", { title: "Fall <season> & playoffs" });
const deliveryRows = Array.from({ length: 50 }, (_, index) => ({
  id: "00000000-0000-4000-8000-" + String(800 + index).padStart(12, "0"),
  projectId: deliveryProject.id,
  title: `Delivery <${index + 1}>`,
  deliveredOn: index === 49 ? "2026-11-10" : "2026-11-05",
}));
const deliveryEnvelope = { ...financeEnvelope, projects: [...projects, deliveryProject] };
const withDelivery = (deliveries, extra = {}) => clientBusinessHistoryView({ ...deliveryEnvelope, deliveries, ...extra }, scope);
const renderDeliveries = (view, options = {}) => render(view, { deliveryHref: () => "#page/business-projects", ...options });
const deliveries = withDelivery({ count: 51, items: [...deliveryRows].reverse() });
assert.deepEqual(deliveries.deliveries.items, [deliveryRows[49], ...deliveryRows.slice(0, 49)]);
const deliveryMarkup = renderDeliveries(deliveries);
assert.match(deliveryMarkup, /data-client-history-deliveries><h4>Recorded deliveries<\/h4>/);
assert.match(deliveryMarkup, /role="status" data-client-history-delivery-open-status/);
assert.match(deliveryMarkup, /data-client-history-delivery-count>Newest 50 of 51 recorded deliveries/);
assert.match(deliveryMarkup, /data-client-history-more-deliveries>\s*<summary>Show 45 more deliveries/);
assert.match(deliveryMarkup, /href="#page\/business-projects" data-client-history-open-delivery="00000000-0000-4000-8000-000000000849">Delivery &lt;50&gt;/);
assert.match(deliveryMarkup, /Delivered <time datetime="2026-11-10".*Fall &lt;season&gt; &amp; playoffs/);
assert.equal([...deliveryMarkup.matchAll(/data-client-history-open-delivery=/gu)].length, 50);
assert.doesNotMatch(renderDeliveries(deliveries, { deliveryHref: () => "#page/money" }), /data-client-history-open-delivery=/);
assert.match(renderDeliveries(withDelivery({ count: 0, items: [] })), /No recorded deliveries linked to this client/);
assert.doesNotMatch(renderDeliveries(withDelivery({ count: 5, items: deliveryRows.slice(0, 5) })), /data-client-history-more-deliveries/);
assert.match(renderDeliveries(withDelivery({ count: 6, items: deliveryRows.slice(0, 6) })), /Show 1 more delivery<\/summary>/);
assert.doesNotMatch(markup, /data-client-history-deliveries/);
const otherBusiness = clientBusinessHistoryView({ ...envelope, tenant_id: otherScope.tenantId,
  deliveries: { count: 1, items: [deliveryRows[0]] },
}, otherScope);
assert.equal(otherBusiness.deliveries, undefined);

const [firstDelivery] = deliveryRows;
for (const unavailableDeliveryLane of [
  null,
  { count: 51, items: deliveryRows.slice(0, 49) },
  { count: 1, items: [{ ...firstDelivery, id: "not-a-saved-delivery" }] },
  { count: 1, items: [{ ...firstDelivery, id: deliveryProject.id }] },
  { count: 1, items: [{ ...firstDelivery, projectId: "active-one" }] },
  { count: 1, items: [{ ...firstDelivery, projectId: "00000000-0000-4000-8000-000000000600" }] },
  { count: 1, items: [{ ...firstDelivery, deliveredOn: "2026-11-31" }] },
  { count: 1, items: [{ ...firstDelivery, deliveredOn: "2999-12-31" }] },
  { count: 2, items: [firstDelivery, firstDelivery] },
]) {
  const untrustedDelivery = withDelivery(unavailableDeliveryLane);
  assert.equal(untrustedDelivery.deliveries, null);
  assert.deepEqual(untrustedDelivery.finance, finance);
  assert.deepEqual(untrustedDelivery.projects, deliveryEnvelope.projects);
  assert.deepEqual(untrustedDelivery.invoices, deliveryEnvelope.invoices);
  const html = renderDeliveries(untrustedDelivery);
  assert.match(html, /Recorded deliveries are unavailable/);
  assert.doesNotMatch(html, /No recorded deliveries|data-client-history-open-delivery=/);
}
assert.equal(clientBusinessHistoryView({ ...envelope, projects: null, deliveries: { count: 0, items: [] } }, scope).deliveries, null);

console.log("Client history verifies exact links, scoped recorded deliveries, per-currency finances, partial source coverage, and safe record destinations.");
