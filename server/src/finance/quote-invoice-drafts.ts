import { z } from "zod";
import { prisma } from "../access/prisma-runtime.js";
import { listBusinessRecords } from "../business-workspaces/business-records.js";
import { CHICAGOSHOTS_TENANT_ID } from "../business-workspaces/business-scope.js";
import { getProposalDocument } from "../proposals/proposal-store.js";
import {
  createAcceptedQuoteInvoice, findAcceptedQuoteInvoice, getInvoiceDocument, InvoiceStoreError, type Invoice,
} from "./invoice-store.js";
import { chicagoDate, recordedDate } from "./recorded-business-date.js";

const tenantId = CHICAGOSHOTS_TENANT_ID;
export const QuoteInvoiceDraftQuery = z.object({ tenant_id: z.literal(tenantId) }).strict();
export const QuoteInvoiceDraftInput = QuoteInvoiceDraftQuery.extend({
  version_id: z.string().min(1).max(120),
  payload_hash: z.string().regex(/^[a-f0-9]{64}$/u),
  acceptance_receipt_id: z.string().uuid(),
  project_id: z.string().uuid(),
  project_updated_at: z.string().datetime(),
  client_contact_id: z.string().uuid(),
}).strict();

async function verifiedQuote(proposalId: string, actor: string) {
  const document = await getProposalDocument(tenantId, actor);
  const quote = document.proposals.find(row => row.id === proposalId);
  if (!quote) throw new InvoiceStoreError("QUOTE_INVOICE_NOT_FOUND", 404, "Choose a saved ChicagoShots quote.");
  const receipt = quote.acceptanceReceipt;
  const version = quote.versions.find(row => row.id === quote.activeVersionId);
  const acceptedOn = recordedDate(receipt?.acceptedOn);
  if (!version || version.pkg !== "custom" || !receipt || receipt.versionId !== version.id ||
      receipt.payloadHash !== version.payloadHash || receipt.totalMinor !== version.priceMinor ||
      receipt.currency !== version.currency || receipt.proposalId !== proposalId || receipt.tenantId !== tenantId ||
      !acceptedOn || acceptedOn > chicagoDate(new Date()) || !receipt.evidenceReference?.trim() ||
      !Number.isSafeInteger(receipt.totalMinor) || receipt.totalMinor <= 0 || receipt.totalMinor > 100_000_000) {
    throw new InvoiceStoreError("QUOTE_INVOICE_ACCEPTANCE_REQUIRED", 409, "Record the buyer's acceptance before drafting an invoice.");
  }
  return {
    version, source: { proposalId, versionId: version.id, payloadHash: receipt.payloadHash, receiptId: receipt.id },
  };
}

function invoiceSummary(invoice: Invoice) {
  return { id: invoice.id, number: invoice.number, projectId: invoice.projectId ?? null, status: invoice.status };
}

export async function getQuoteInvoiceDraft(proposalId: string, actor: string) {
  const { version, source } = await verifiedQuote(proposalId, actor);
  const document = await getInvoiceDocument(tenantId, actor, undefined, { strictScope: true, strictProjectEvidence: true });
  const invoice = findAcceptedQuoteInvoice(document.invoices, source);
  if (invoice) return { invoice: invoiceSummary(invoice), projects: [] };

  const bound = version.projectSource;
  const projects = (await listBusinessRecords(tenantId)).filter(row => row.kind === "project" && row.clientContactId &&
    (!bound || bound.projectId === row.id && bound.clientContactId === row.clientContactId));
  const changed = () => new InvoiceStoreError("QUOTE_INVOICE_PROJECT_CHANGED", 409,
    "The quote's saved job or its linked client changed. Review that job before drafting the invoice.");
  if (!projects.length) {
    if (bound) throw changed();
    return { invoice: null, projects: [] };
  }
  if (!prisma) throw new InvoiceStoreError("QUOTE_INVOICE_CLIENTS_UNAVAILABLE", 503, "Saved project clients are unavailable.");
  const contactIds = [...new Set(projects.flatMap(row => row.clientContactId ? [row.clientContactId] : []))];
  const contacts = await prisma.contact.findMany({
    where: { orgId: tenantId, id: { in: contactIds } },
    select: { id: true, name: true, organization: true },
  });
  const clients = new Map(contacts.map(row => [row.id, row]));
  if (bound && !clients.has(bound.clientContactId)) throw changed();
  const label = (value: string) => value.replace(/[\u0000-\u001f\u007f]+/gu, " ").trim().slice(0, 180);
  const invoicedProjects = new Set(document.invoices.filter(row => row.status !== "void").map(row => row.projectId));
  return {
    invoice: null,
    projects: projects.flatMap(row => {
      const client = row.clientContactId && clients.get(row.clientContactId);
      return client ? [{
        id: row.id, title: label(row.title) || "Untitled job", customer: label(client.organization ?? "") || label(client.name),
        clientContactId: client.id, updatedAt: row.updatedAt, hasInvoices: invoicedProjects.has(row.id),
      }] : [];
    }),
  };
}

export async function saveQuoteInvoiceDraft(proposalId: string, actor: string, input: z.output<typeof QuoteInvoiceDraftInput>) {
  const { version, source } = await verifiedQuote(proposalId, actor);
  if (source.versionId !== input.version_id || source.payloadHash !== input.payload_hash ||
      source.receiptId !== input.acceptance_receipt_id) {
    throw new InvoiceStoreError("QUOTE_INVOICE_ACCEPTANCE_CHANGED", 409, "Reload the quote to verify the accepted version.");
  }
  const bound = version.projectSource;
  if (bound && (bound.projectId !== input.project_id || bound.clientContactId !== input.client_contact_id)) {
    throw new InvoiceStoreError("QUOTE_INVOICE_PROJECT_MISMATCH", 409, "Draft this invoice for the job and client on the accepted quote.");
  }
  const { result } = await createAcceptedQuoteInvoice(tenantId, actor, {
    source: { ...source, projectId: input.project_id, clientContactId: input.client_contact_id },
    projectUpdatedAt: input.project_updated_at, buyer: version.client, scope: version.scope,
    currency: version.currency, totalMinor: version.priceMinor,
  });
  return { invoice: invoiceSummary(result.invoice), created: result.created };
}
