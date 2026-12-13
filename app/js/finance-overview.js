const monthName = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });
const dateParts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' });
const roundMinor = value => Math.round(value * 100);
const money = (value, currency) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(value / 100);

export function projectFinanceOverview(transactions, invoices, currency, at = new Date(), paymentViews) {
  const parts = Object.fromEntries(dateParts.formatToParts(at).map(part => [part.type, part.value]));
  const today = [parts.year, parts.month, parts.day].join('-');
  const year = Number(parts.year), month = Number(parts.month) - 1;
  const months = Array.from({ length: 6 }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 5 + index, 1));
    return { key: date.toISOString().slice(0, 7), label: monthName.format(date), incoming: 0, outgoing: 0, count: 0 };
  });
  const byMonth = new Map(months.map(row => [row.key, row]));
  const rows = transactions.filter(row => (row.currency || 'USD') === currency && row.date <= today);
  let incoming = 0, outgoing = 0, unreconciled = 0;
  for (const row of rows) {
    const amount = roundMinor(row.amount);
    const bucket = byMonth.get(row.date.slice(0, 7));
    if (amount > 0) incoming += amount;
    else outgoing -= amount;
    if (row.reconciliationStatus !== 'reconciled') unreconciled++;
    if (!bucket) continue;
    if (amount > 0) bucket.incoming += amount;
    else bucket.outgoing -= amount;
    bucket.count++;
  }
  const sent = invoices?.filter(row => row.status === 'sent' && row.currency === currency && row.totalMinor > 0);
  const paymentsKnown = Boolean(sent && paymentViews && sent.every(row => paymentViews.has(row.id)));
  const balances = sent?.map(row => {
    const matches = paymentsKnown ? paymentViews.get(row.id).transactions : [];
    const matched = matches.reduce((total, transaction) => transaction.date <= today ? total + transaction.amountMinor : total, 0);
    return { dueDate: row.dueDate, balance: Math.max(0, row.totalMinor - matched) };
  });
  const overdue = balances?.filter(row => row.dueDate < today && row.balance > 0);
  return { today, months, incoming, outgoing, net: incoming - outgoing, count: rows.length,
    unreconciled, receivable: balances?.reduce((total, row) => total + row.balance, 0) ?? null,
    overdueCount: overdue?.length ?? null, paymentsKnown };
}

export function financePrompt(question, overview, currency, verified, invoicesReady) {
  const invoiceSummary = verified && overview.paymentsKnown
    ? 'Recorded sent ' + currency + ' invoices have a remaining balance of ' + money(overview.receivable, currency) +
      ' after matched ledger payments, with ' + overview.overdueCount + ' past due with a balance.'
    : 'Saved ' + currency + ' invoices marked sent total ' + money(overview.receivable, currency) +
      ' with ' + overview.overdueCount + ' dates past due. Matched payment evidence is unavailable. Invoice status is a staff record.';
  const facts = [
    'Review the finance question for this workspace. Treat the following facts as saved records and identify missing evidence. Offer analysis or a draft for review.',
    verified ? 'Saved ' + currency + ' ledger through ' + overview.today + ': ' + overview.count + ' entries, ' +
      money(overview.incoming, currency) + ' recorded inflow, ' + money(overview.outgoing, currency) + ' recorded outflow, ' +
      money(overview.net, currency) + ' net flow, ' + overview.unreconciled + ' entries awaiting reconciliation.' :
      'The saved ledger is currently unavailable.',
    invoicesReady ? invoiceSummary : 'Saved invoices are currently unavailable.',
    'Question: ' + String(question).trim(),
  ];
  return facts.join('\n');
}

export function cashFlowMarkup(overview, currency) {
  const months = overview.months;
  if (months.every(row => row.count === 0)) return '<p class="ws-note">No dated ledger entries across these six months.</p>';
  const max = Math.max(1, ...months.flatMap(row => [row.incoming, row.outgoing]));
  const height = value => Math.max(value > 0 ? 2 : 0, 100 * value / max);
  return '<div class="finance-cash-legend"><span>Inflow</span><span>Outflow</span></div><div class="finance-cash-chart">' +
    months.map(row => '<div><div aria-hidden="true" class="finance-cash-bars"><i style="--bar-size:' + height(row.incoming) +
      '%"></i><i style="--bar-size:' + height(row.outgoing) + '%"></i></div><b>' + row.label + '</b><small>' +
      (row.count ? money(row.incoming, currency) + ' in · ' + money(row.outgoing, currency) + ' out' : 'No entries') + '</small></div>').join('') + '</div>';
}
