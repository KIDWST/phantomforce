import { z } from "zod";
import { listBusinessRecords } from "../business-workspaces/business-records.js";
import { CHICAGOSHOTS_TENANT_ID } from "../business-workspaces/business-scope.js";
import { ProposalPolicyError, readProposalDocument } from "./proposal-store.js";
import type { ProjectQuoteSource } from "./project-quote-source.js";

type QuoteEmailSelection = {
  proposalId: string;
  versionId: string;
  payloadHash: string;
};

const quoteRecipient = z.string().regex(/^[\x20-\x7e]+$/u).trim().max(254)
  .regex(/^[a-z0-9_'%+-]+(?:\.[a-z0-9_'%+-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/iu)
  .refine(address => address.indexOf("@") <= 64);

async function readQuoteEmailSource({ proposalId, versionId, payloadHash }: QuoteEmailSelection): Promise<ProjectQuoteSource> {
  const document = await readProposalDocument(CHICAGOSHOTS_TENANT_ID);
  const quote = document?.proposals.find(row => row.id === proposalId);
  if (!quote || quote.pkg !== "custom") {
    throw new ProposalPolicyError("proposal_email_not_found", 404, "Choose a saved ChicagoShots quote.");
  }
  const version = quote.versions.find(row => row.id === quote.activeVersionId);
  if (!version || version.id !== versionId || version.payloadHash !== payloadHash) {
    throw new ProposalPolicyError("proposal_version_changed", 409,
      "The quote changed. Refresh and review the current version before preparing its email.");
  }
  if (version.priceMinor <= 0 || !version.scope.length || quote.acceptanceReceipt ||
      !["draft", "sent-ready", "sent"].includes(quote.status) ||
      quote.sentReceipts?.some(receipt => receipt.versionId === version.id && receipt.payloadHash === version.payloadHash)) {
    throw new ProposalPolicyError("proposal_email_status_conflict", 409,
      "Choose an open quote version without a recorded send before preparing its email.");
  }
  if (!version.projectSource) {
    throw new ProposalPolicyError("proposal_email_project_required", 409, "Start the quote from a saved job linked to its CRM client.");
  }
  return version.projectSource;
}

function projectChanged() {
  return new ProposalPolicyError("proposal_email_project_changed", 409,
    "The job or its linked CRM client changed. Review the saved job before preparing its quote email.");
}

async function verifyProjectClient(source: ProjectQuoteSource) {
  const records = await listBusinessRecords(CHICAGOSHOTS_TENANT_ID);
  const project = records.find(row => row.kind === "project" && row.id === source.projectId);
  if (project?.clientContactId !== source.clientContactId) throw projectChanged();
}

export async function prepareQuoteEmailDraft(selection: QuoteEmailSelection) {
  const source = await readQuoteEmailSource(selection);
  await verifyProjectClient(source);
  const { prisma } = await import("../access/prisma-runtime.js");
  if (!prisma) {
    throw new ProposalPolicyError("proposal_email_unavailable", 503, "Saved CRM contacts are unavailable. Try again.");
  }
  const contact = await prisma.contact.findFirst({
    where: { id: source.clientContactId, orgId: CHICAGOSHOTS_TENANT_ID },
    select: { email: true },
  });
  if (!contact) throw projectChanged();
  const email = quoteRecipient.safeParse(contact.email);
  if (!email.success) {
    throw new ProposalPolicyError("proposal_email_recipient_unavailable", 409,
      "Add a valid email for the linked CRM client before preparing this quote email.");
  }

  // The scoped CRM lookup can outlive an edit to the quote or its job.
  await Promise.all([readQuoteEmailSource(selection), verifyProjectClient(source)]);
  return { ...selection, recipient: email.data };
}
