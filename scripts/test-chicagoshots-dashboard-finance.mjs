import assert from 'node:assert/strict';
import { dashboardMetricoolGrowth } from '../app/js/chicagoshots-dashboard.js';
import { cashFlowMarkup, financePrompt, projectFinanceOverview } from '../app/js/finance-overview.js';

const report = {
  network: 'instagram', from: '2026-11-25', to: '2026-12-08',
  columns: [{ id: 'date', label: 'Date' }, { id: 'IGEV05', label: 'Views' }, { id: 'IGEV01', label: 'Followers' }],
  rows: Array.from({ length: 14 }, (_, index) => [
    new Date(Date.UTC(2026, 10, index + 25)).toISOString().slice(0, 10),
    index < 7 ? 10 : 12, index < 7 ? 100 : 120,
  ]),
};
const growth = dashboardMetricoolGrowth(report);
assert.deepEqual(growth.traffic, { current: 84, previous: 70, change: 14, ratio: .2 });
assert.deepEqual(growth.audience, { current: 120, previous: 100, change: 20, ratio: .2 });
assert.deepEqual(growth.dates, ['2026-11-25', '2026-12-01', '2026-12-02', '2026-12-08']);
report.rows[2][1] = null;
assert.equal(dashboardMetricoolGrowth(report).traffic.ratio, null);
assert.equal(dashboardMetricoolGrowth(report).coverage, 13);
for (const row of report.rows.slice(0, 7)) row[1] = 0;
assert.deepEqual(dashboardMetricoolGrowth(report).traffic, { current: 84, previous: 0, change: 84, ratio: null });
report.rows[13][2] = null;
assert.equal(dashboardMetricoolGrowth(report).audience.current, null);

const tx = (date, amount, currency = 'USD', reconciliationStatus = 'reconciled') => ({ date, amount, currency, reconciliationStatus });
const t = new Date('2026-12-10T02:00:00Z');
const transactions = [
  tx('2026-06-20', 500), tx('2026-11-08', 300), tx('2026-12-09', -80, 'USD', 'unreconciled'),
  tx('2026-12-10', 900), tx('2026-12-08', 250, 'EUR'),
];
const invoices = [
  { status: 'sent', currency: 'USD', totalMinor: 23000, dueDate: '2026-12-08' },
  { status: 'sent', currency: 'USD', totalMinor: 2000, dueDate: '2026-12-09' },
  { status: 'paid', currency: 'USD', totalMinor: 99000, dueDate: '2026-12-03' },
  { status: 'sent', currency: 'EUR', totalMinor: 45000, dueDate: '2026-12-08' },
];
const overview = projectFinanceOverview(transactions, invoices, 'USD', t);
assert.equal(overview.today, '2026-12-09');
assert.equal(overview.net, 72000);
assert.equal(overview.unreconciled, 1);
assert.equal(overview.receivable, 25000);
assert.equal(overview.overdueCount, 1);
assert.equal(overview.months[0].key, '2026-07');
assert.equal(overview.months[5].outgoing, 8000);
assert.match(cashFlowMarkup(overview, 'USD'), /\$80\.00 out/);
assert.match(financePrompt('Review cash flow', overview, 'USD', true, true), /\$720\.00 net flow/);
assert.equal(projectFinanceOverview(transactions, null, 'EUR', t).receivable, null);
assert.equal(projectFinanceOverview(transactions, invoices, 'EUR', t).net, 25000);
assert.match(financePrompt('Review cash flow', overview, 'USD', false, false), /ledger is currently unavailable/);
console.log('ChicagoShots growth windows, source gaps, currency totals, and finance prompt verified.');
