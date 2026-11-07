import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const content = readFileSync(new URL("../app/js/contenthub.js", import.meta.url), "utf8");
const analytics = readFileSync(new URL("../app/js/analytics-hub.js", import.meta.url), "utf8");
const productSource = content.slice(content.indexOf("function recordedProductCounter("), content.indexOf("function ideaCard("));
assert.ok(productSource.includes("export function productAnalyticsRows"));
const state = { products: [] };
const productRows = runInNewContext(productSource.replace(/^export /gm, "") + "\nproductAnalyticsRows;", {
  store: { state }, wsName: () => "Fixture business",
});
assert.equal(productRows().length, 0, "An empty business cannot receive fabricated product traffic.");
state.products = [
  { id: "price-only", priceLabel: "$500", revenueLabel: "$1,000" },
  { id: "measured-zero", views: 0, clicks: 0, analytics: { views: 800, clicks: 12 } },
  { id: "nested", analytics: { views: "20", clicks: 2 } },
  { id: "invalid", views: false, clicks: " ", analytics: { views: [], clicks: -1 } },
];
let rows = productRows();
assert.equal(rows[0].views, null);
assert.equal(rows[0].clicks, null);
assert.equal("revenue" in rows[0], false, "Price and freeform revenue labels are not payment evidence.");
assert.equal(rows[1].views, 0, "Measured zero must take precedence over a nested historical count.");
assert.equal(rows[1].clicks, 0);
assert.equal(rows[2].views, 20);
assert.equal(rows[2].clicks, 2);
assert.equal(rows[3].views, null);
assert.equal(rows[3].clicks, null);
state.products = Array.from({ length: 12 }, (_, index) => ({ id: String(index), views: 1, clicks: 0 }));
assert.equal(productRows().length, 12, "Reports must not silently drop products after the eighth record.");

const summarySource = analytics.slice(analytics.indexOf("function recordedProductSummary("), analytics.indexOf("async function renderGamesDomain("));
const chartRows = [];
const helpers = runInNewContext(summarySource + "\n({ recordedProductSummary, renderStoreDomain, renderPulseDomain });", {
  K: String, esc: String, DOMAIN_COLORS: {}, productAnalyticsRows: () => rows,
  loadCustomSources: () => [],
  kpi: (label, value, detail) => `${label}: ${value} (${detail})`,
  domainCardHtml: (value) => JSON.stringify(value),
  domainBarChart: (value) => { chartRows.push(value); return JSON.stringify(value); },
  domainFunnel: (value) => JSON.stringify(value), domainLineChart: () => "no dated history",
  wireAnalyticsInteractions: () => {},
});
let summary = helpers.recordedProductSummary([]);
assert.equal(summary.views, null);
assert.equal(summary.clicks, null);
assert.equal(summary.clickRate, null);
summary = helpers.recordedProductSummary([
  { views: 100, clicks: null }, { views: null, clicks: 100 }, { views: 20, clicks: 2 },
]);
assert.equal(summary.views, 120);
assert.equal(summary.clicks, 102);
assert.equal(summary.clickRate, 10, "Click rate must use products reporting both counters, never unmatched totals.");
assert.equal(summary.pairedCount, 1);
summary = helpers.recordedProductSummary([{ views: 0, clicks: 0 }]);
assert.equal(summary.views, 0);
assert.equal(summary.clicks, 0);
assert.equal(summary.clickRate, null, "Zero views do not establish a zero conversion rate.");
const root = {};
rows = [{ id: "unmeasured", name: "Unmeasured", lane: "Fixture", views: null, clicks: null }];
helpers.renderStoreDomain(root);
let rendered = JSON.parse(root.innerHTML);
assert.match(rendered.kpisHtml, /Recorded views: Unavailable/);
assert.match(rendered.kpisHtml, /0\/1 products reporting/);
assert.match(rendered.detailsHtml, /Unavailable<\/b>verified customer revenue/);
assert.equal(chartRows.at(-1).length, 0, "Missing counters cannot create a zero-valued chart row.");

const moneySource = analytics.slice(analytics.indexOf("function renderMoneyDomain("), analytics.indexOf("function mountDomain("));
const renderMoney = runInNewContext(moneySource + "\nrenderMoneyDomain;", {
  moneyView: () => ({ cashIn: 100, cashOut: 150, netCash: -50, pipeline: 2000, wonValue: 500, transactions: [{ amount: 100 }, { amount: -150 }] }),
  fmtMoney: (value) => `$${value}`, DOMAIN_COLORS: {}, rangeDays: () => 30,
  datedBuckets: () => [], domainLineChart: () => "recorded history",
  domainBarChart: (value) => JSON.stringify(value), domainCardHtml: (value) => JSON.stringify(value),
  kpi: (label, value, detail) => `${label}: ${value} (${detail})`, wireAnalyticsInteractions: () => {},
});
renderMoney(root, "compare");
rendered = JSON.parse(root.innerHTML);
assert.equal(rendered.title, "Recorded cashflow");
assert.match(rendered.coverage, /not verified customer payments/);
assert.match(rendered.kpisHtml, /Recorded net: \$-50/);
assert.match(rendered.kpisHtml, /Marked won: \$500 \(proposal stage value\)/);
assert.equal(JSON.parse(rendered.chartHtml).some((row) => row.label === "Recorded net"), false, "Signed net stays in the KPI, outside the positive flow comparison.");
const funnelSource = analytics.slice(analytics.indexOf("function domainFunnel("), analytics.indexOf("function rangeDays("));
const funnel = runInNewContext(funnelSource + "\ndomainFunnel;", { esc: String, K: String, DOMAIN_COLORS: {} });
const zeros = funnel([{ label: "Views", value: 0 }, { label: "Clicks", value: 0 }], { emptyTitle: "No paired counters" });
assert.doesNotMatch(zeros, /No paired counters/);
assert.match(zeros, /width:0%/);
assert.match(zeros, /Rate unavailable/);
const noDenominator = funnel([{ label: "Views", value: 0 }, { label: "Clicks", value: 5 }]);
assert.match(noDenominator, /Rate unavailable/);
assert.doesNotMatch(noDenominator, /0\.0% from prior/);
assert.ok([...noDenominator.matchAll(/width:([\d.]+)%/g)].every((match) => Number(match[1]) <= 100));
const barSource = analytics.slice(analytics.indexOf("function domainBarChart("), analytics.indexOf("function domainFunnel("));
const bar = runInNewContext(barSource + "\ndomainBarChart;", { esc: String });
assert.match(bar([{ label: "Zero views", value: 0, color: "green" }]), /width:0%/, "Measured zero must not draw a positive traffic bar.");
console.log("Revenue reporting integrity checks passed.");
