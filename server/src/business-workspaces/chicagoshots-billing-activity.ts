import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAccessSession } from "../access/session.js";
import { readFinanceBillingEvidence } from "../finance/finance-ledger-store.js";
import { invoicePayments } from "../finance/invoice-payment-evidence.js";
import type { Invoice } from "../finance/invoice-store.js";
import { chicagoDate, recordedDate } from "../finance/recorded-business-date.js";
import { businessCanManage, CHICAGOSHOTS_TENANT_ID } from "./business-scope.js";

const PAGE_SIZE = 20;
const activityKind = z.enum(["issued", "received", "spent"]);
const billingActivityQuery = z.object({
  tenant_id: z.literal(CHICAGOSHOTS_TENANT_ID).optional(),
  from: z.string().date(),
  to: z.string().date(),
  kind: activityKind,
  page: z.string().regex(/^[1-9][0-9]{0,5}$/u).transform(Number).optional(),
}).strict();
const invalidDates = "Choose a valid date range ending today or earlier in Chicago.";

type BillingActivityOptions = {
  from: string;
  to: string;
  kind: z.infer<typeof activityKind>;
  page?: number;
  asOf?: Date;
  invoicesRoot?: string;
  ledgerRoot?: string;
};

type BillingActivityRow = {
  id: string;
  invoiceId: string;
  invoiceNumber: string;
  clientLabel: string | null;
  date: string;
  currency: string;
  amountMinor: number;
};

type CurrencyActivity = {
  currency: string;
  issuedMinor: number | null;
  issuedCount: number | null;
  receivedMinor: number | null;
  receivedCount: number | null;
  spentMinor: number | null;
  spentCount: number | null;
  netMinor: number | null;
};

class BillingActivityRangeError extends Error {}

function activityRow(invoice: Invoice, id: string, date: string, amountMinor: number): BillingActivityRow {
  return {
    id, invoiceId: invoice.id, invoiceNumber: invoice.number,
    clientLabel: invoice.clientCompany || invoice.clientName || null,
    date, currency: invoice.currency, amountMinor,
  };
}

export async function readChicagoShotsBillingActivity(options: BillingActivityOptions) {
  const { from, to, kind, page: requestedPage = 1, asOf = new Date(), invoicesRoot, ledgerRoot } = options;
  const today = chicagoDate(asOf);
  if (!recordedDate(from) || !recordedDate(to) || from > to || to > today) {
    throw new BillingActivityRangeError(invalidDates);
  }
  const [invoiceSource, ledgerSource, spendingSource] = await readFinanceBillingEvidence({
    tenantId: CHICAGOSHOTS_TENANT_ID, invoicesRoot, ledgerRoot,
  });
  const invoices = invoiceSource.status === "fulfilled" ? invoiceSource.value.invoices : null;
  const ledger = ledgerSource.status === "fulfilled" ? ledgerSource.value.transactions : null;
  const hasUniqueIds = (rows: ReadonlyArray<{ id: string }>) => new Set(rows.map(row => row.id)).size === rows.length;
  const verifiedInvoices = invoices && hasUniqueIds(invoices) ? invoices : null;
  const verifiedLedger = ledger && hasUniqueIds(ledger)
    && hasUniqueIds(ledger.flatMap(row => row.invoiceMatch ? [row.invoiceMatch] : [])) ? ledger : null;
  const nonvoid = verifiedInvoices?.filter(invoice => invoice.status !== "void") ?? null;
  const issuedInvoices = nonvoid?.filter(invoice => invoice.status === "sent" || invoice.status === "paid") ?? null;
  const paymentGroups = nonvoid && verifiedLedger ? invoicePayments(nonvoid, verifiedLedger, asOf, today) : null;
  const inRange = (date: string) => date >= from && date <= to;
  const spent = spendingSource.status === "fulfilled" ? spendingSource.value.filter(row => inRange(row.date)) : null;
  const sources = { invoices: issuedInvoices !== null, payments: paymentGroups !== null, expenses: spent !== null };
  const issued = issuedInvoices?.flatMap(invoice => invoice.issuedOn && inRange(invoice.issuedOn)
    ? [activityRow(invoice, invoice.id, invoice.issuedOn, invoice.totalMinor)] : []) ?? null;
  const received = nonvoid && paymentGroups ? nonvoid.flatMap(invoice => (paymentGroups.get(invoice.id) ?? [])
    .filter(payment => inRange(payment.date))
    .map(payment => activityRow(invoice, payment.id, payment.date, payment.amountMinor))) : null;

  const totals = new Map<string, CurrencyActivity>();
  function totalsFor(currency: string) {
    const current = totals.get(currency);
    if (current) return current;
    const row = {
      currency,
      issuedMinor: sources.invoices ? 0 : null, issuedCount: sources.invoices ? 0 : null,
      receivedMinor: sources.payments ? 0 : null, receivedCount: sources.payments ? 0 : null,
      spentMinor: sources.expenses ? 0 : null, spentCount: sources.expenses ? 0 : null,
      netMinor: null,
    };
    totals.set(currency, row);
    return row;
  }

  for (const row of issued ?? []) {
    const current = totalsFor(row.currency);
    current.issuedMinor = (current.issuedMinor ?? 0) + row.amountMinor;
    current.issuedCount = (current.issuedCount ?? 0) + 1;
  }
  for (const row of received ?? []) {
    const current = totalsFor(row.currency);
    current.receivedMinor = (current.receivedMinor ?? 0) + row.amountMinor;
    current.receivedCount = (current.receivedCount ?? 0) + 1;
  }
  for (const row of spent ?? []) {
    const current = totalsFor(row.currency);
    current.spentMinor = (current.spentMinor ?? 0) + row.amountMinor;
    current.spentCount = (current.spentCount ?? 0) + 1;
  }
  const currencies = [...totals.values()].sort((left, right) => left.currency.localeCompare(right.currency));
  for (const row of currencies) {
    if (row.receivedMinor !== null && row.spentMinor !== null) row.netMinor = row.receivedMinor - row.spentMinor;
  }
  const rows = { issued, received, spent }[kind];
  rows?.sort((left, right) => right.date.localeCompare(left.date) || left.id.localeCompare(right.id));
  const page = Math.min(Math.max(1, requestedPage), Math.max(1, Math.ceil((rows?.length ?? 0) / PAGE_SIZE)));
  return {
    today, from, to, kind, sources, currencies,
    unrecordedIssuanceCount: issuedInvoices?.filter(invoice => !invoice.issuedOn).length ?? null,
    page, pageSize: PAGE_SIZE, total: rows?.length ?? null,
    items: rows?.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) ?? [],
  };
}

export function registerChicagoShotsBillingActivityRoutes(app: FastifyInstance, options: {
  now?: () => Date;
  invoicesRoot?: string;
  ledgerRoot?: string;
} = {}) {
  app.get("/api/business-workspaces/chicagoshots/billing-activity", {
    onRequest: async (_request, reply) => { reply.header("Cache-Control", "private, no-store"); },
  }, async (request, reply) => {
    const session = requireAccessSession(request, reply);
    if (!session) return reply;
    const tenantId = session.businessTenantId;
    if (tenantId !== CHICAGOSHOTS_TENANT_ID || !businessCanManage(session, tenantId)) {
      return reply.code(403).send({ ok: false, error: "ChicagoShots owner or admin access is required to view billing activity." });
    }
    const parsed = billingActivityQuery.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: "Choose valid dates, an activity type, and a page." });
    const { from, to, kind, page } = parsed.data;
    try {
      const activity = await readChicagoShotsBillingActivity({
        from, to, kind, page, asOf: options.now?.(), invoicesRoot: options.invoicesRoot, ledgerRoot: options.ledgerRoot,
      });
      return { ok: true, tenant_id: tenantId, ...activity };
    } catch (error) {
      if (error instanceof BillingActivityRangeError) return reply.code(400).send({ ok: false, error: error.message });
      return reply.code(503).send({ ok: false, error: "Saved billing activity could not be verified." });
    }
  });
}
