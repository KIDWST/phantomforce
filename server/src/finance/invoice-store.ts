/*
 * Invoice store — per-tenant JSON documents with the same durability contract
 * as the finance ledger store next to it (tenant lock + atomic temp-file
 * rename + checksum + audit trail). PhantomBot creates invoices here from chat
 * ("invoice Acme $1,200 for the June retainer") and from analyzed documents
 * (drop a receipt, turn it into a billable invoice). The host never emails or
 * charges anything — it only persists structured invoice data; sending stays a
 * separate, approval-gated action.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { isActiveProjectClient, listBusinessRecords } from "../business-workspaces/business-records.js";
import { CHICAGOSHOTS_TENANT_ID } from "../business-workspaces/business-scope.js";
import { chicagoDate, recordedDate } from "./recorded-business-date.js";
import {
  FinanceReceiptAttachmentInput,
  prepareReceiptAttachment,
  readReceiptAttachmentFile,
  readReceiptAttachmentMetadata,
  sameReceiptAttachment,
  writeReceiptAttachmentFile,
  type FinanceReceiptAttachment,
} from "./finance-receipt-files.js";

export type InvoiceStatus = "draft" | "sent" | "paid" | "void";
export type InvoiceSource = "manual" | "phantom_ai" | "document_analysis";

export type InvoiceLineItem = {
  description: string;
  quantity: number;
  unitPriceMinor: number;
  amountMinor: number;
};

export type Invoice = {
  id: string;
  number: string;
  originalInvoiceNumber?: string;
  tenantId: string;
  status: InvoiceStatus;
  clientName: string;
  clientCompany?: string;
  purchaseOrderNumber?: string;
  clientEmail: string;
  clientAddress: string;
  clientContactId?: string;
  projectId?: string;
  issueDate: string;
  issuedOn?: string;
  voidedOn?: string;
  voidReason?: string;
  dueDate: string;
  currency: string;
  lineItems: InvoiceLineItem[];
  subtotalMinor: number;
  taxRatePct: number;
  taxMinor: number;
  discountMinor: number;
  totalMinor: number;
  notes: string;
  source: InvoiceSource;
  originalAttachment?: FinanceReceiptAttachment;
  quoteSource?: InvoiceQuoteSource;
  originalAttachmentUpdatedAt?: string;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
};

export type InvoiceAuditEntry = {
  id: string;
  tenantId: string;
  actor: string;
  invoiceId: string | null;
  eventType: "invoice_created" | "invoice_status_changed" | "invoice_updated" | "invoice_issued" | "invoice_issue_date_recorded" | "invoice_project_link_changed" | "invoice_client_link_repaired" | "invoice_voided" | "invoice_original_changed";
  issuedOn?: string;
  voidedOn?: string;
  voidReason?: string;
  previousStatus?: InvoiceStatus;
  previousProjectId?: string | null;
  projectId?: string | null;
  previousClientContactId?: string | null;
  clientContactId?: string | null;
  summary: string;
  createdAt: string;
};

export type InvoiceDocument = {
  schemaVersion: 1;
  tenantId: string;
  version: number;
  counter: number;
  invoices: Invoice[];
  creationRequests?: InvoiceCreationRequest[];
  issuanceRequests?: InvoiceIssuanceRequest[];
  voidRequests?: InvoiceVoidRequest[];
  draftEditRequests?: InvoiceDraftEditRequest[];
  projectLinkRequests?: InvoiceProjectLinkRequest[];
  audit: InvoiceAuditEntry[];
  updatedAt: string;
  updatedBy: string;
  checksum: string;
};

const MAX_INVOICES = 5_000;
const MAX_MINOR = 100_000_000_000;
const MAX_PROJECT_LINK_REQUESTS = 10_000;
const InvoiceLinkId = z.string().uuid().nullish().transform(value => value ?? undefined);
const InvoiceLinks = z.object({ clientContactId: InvoiceLinkId, projectId: InvoiceLinkId });
const InvoiceRequestKey = z.string().trim().regex(/^[A-Za-z0-9_:-]{8,180}$/u);
const InvoiceCreationKey = InvoiceRequestKey.optional();
const Digest = z.string().regex(/^[a-f0-9]{64}$/u);
const InvoiceQuoteSource = z.object({
  proposalId: z.string().min(1).max(120),
  versionId: z.string().min(1).max(120),
  payloadHash: Digest,
  receiptId: z.string().uuid(),
  projectId: z.string().uuid(),
  clientContactId: z.string().uuid(),
}).strict();
type InvoiceQuoteSource = z.infer<typeof InvoiceQuoteSource>;
type AcceptedQuoteInvoice = {
  source: InvoiceQuoteSource;
  projectUpdatedAt: string;
  buyer: string;
  scope: string[];
  currency: string;
  totalMinor: number;
};
const InvoiceCreationRequests = z.array(z.object({
  keyHash: Digest, intentHash: Digest, invoiceId: z.string().min(1).max(90), originalHash: Digest.optional(),
}).strict()).max(MAX_INVOICES).optional();
type InvoiceCreationRequest = NonNullable<z.output<typeof InvoiceCreationRequests>>[number];
const InvoiceIssuanceRequests = z.array(z.object({
  keyHash: Digest, intentHash: Digest, invoiceId: z.string().min(1).max(90), issuedOn: z.string().date(),
}).strict()).max(MAX_INVOICES).optional();
type InvoiceIssuanceRequest = NonNullable<z.output<typeof InvoiceIssuanceRequests>>[number];
const InvoiceTimestamp = z.string().datetime();
const InvoiceOriginalInput = z.object({
  tenant_id: z.string().min(1).max(80),
  expected_updated_at: InvoiceTimestamp,
  attachment: FinanceReceiptAttachmentInput.nullable(),
}).strict();
const InvoiceVoidReason = z.string().trim().min(1).max(500)
  .refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value));
const InvoiceVoidInput = z.object({
  tenant_id: z.string().min(1).max(80),
  request_id: InvoiceRequestKey,
  expected_updated_at: InvoiceTimestamp,
  voided_on: z.string().date(),
  reason: InvoiceVoidReason,
}).strict();
const InvoiceVoidRequests = z.array(z.object({
  keyHash: Digest, intentHash: Digest, invoiceId: z.string().min(1).max(90),
  previousUpdatedAt: InvoiceTimestamp, appliedUpdatedAt: InvoiceTimestamp,
}).strict()).max(MAX_INVOICES).optional();
type InvoiceVoidRequest = NonNullable<z.output<typeof InvoiceVoidRequests>>[number];
const InvoiceDraftEditRequests = z.array(z.object({
  keyHash: Digest, intentHash: Digest, invoiceId: z.string().min(1).max(90),
  appliedUpdatedAt: InvoiceTimestamp, changed: z.boolean(),
}).strict()).optional();
type InvoiceDraftEditRequest = NonNullable<z.output<typeof InvoiceDraftEditRequests>>[number];
const InvoiceProjectLinkRequests = z.array(z.object({
  keyHash: Digest, intentHash: Digest, invoiceId: z.string().min(1).max(90),
  appliedProjectId: z.string().uuid().nullable(), appliedClientContactId: z.string().uuid().nullable().optional(),
  operation: z.enum(["project-link", "client-link-repair"]).optional(), appliedUpdatedAt: InvoiceTimestamp, changed: z.boolean(),
}).strict()).max(MAX_PROJECT_LINK_REQUESTS).optional();
type InvoiceProjectLinkRequest = NonNullable<z.output<typeof InvoiceProjectLinkRequests>>[number];

const InvoiceProjectLinkInput = z.object({
  tenant_id: z.string().min(1).max(80),
  project_id: z.string().uuid().nullable(),
  expected_updated_at: InvoiceTimestamp,
  request_id: InvoiceRequestKey,
}).strict();
const InvoiceProjectClientLinkRepairInput = z.object({
  tenant_id: z.string().min(1).max(80),
  project_id: z.string().uuid(),
  client_contact_id: z.string().uuid(),
  expected_updated_at: InvoiceTimestamp,
  request_id: InvoiceRequestKey,
}).strict();

const draftSingleLine = (limit: number) => z.string().transform(value => value.replace(/\s+/gu, " ").trim()).pipe(z.string().max(limit));
const InvoicePurchaseOrderNumber = draftSingleLine(120)
  .refine(value => !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value));
const draftStoredMinor = z.number().int().min(-MAX_MINOR).max(MAX_MINOR);
const hasAtMostTwoDecimals = (value: number) => Math.round(value * 100) / 100 === value;
const InvoiceDraftEditInput = z.object({
  expected_updated_at: InvoiceTimestamp,
  request_id: InvoiceRequestKey,
  invoice: z.object({
    clientName: draftSingleLine(160).refine(Boolean),
    clientCompany: draftSingleLine(180),
    purchaseOrderNumber: InvoicePurchaseOrderNumber.optional(),
    clientEmail: draftSingleLine(160),
    clientAddress: z.string().trim().max(400).transform(value => cleanMultiline(value, 400)),
    issueDate: z.string().date(),
    dueDate: z.string().date(),
    currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/u),
    lineItems: z.array(z.object({
      description: draftSingleLine(180).refine(Boolean),
      quantity: z.number().min(0.01).max(100_000).refine(hasAtMostTwoDecimals),
      unitPriceMinor: draftStoredMinor,
    }).strict()).min(1).max(100),
    taxRatePct: z.number().min(0).max(100).refine(hasAtMostTwoDecimals),
    discountMinor: draftStoredMinor,
    notes: z.string().trim().max(800).transform(value => cleanMultiline(value, 800)),
  }).strict(),
}).strict();

export const OriginalInvoiceNumber = z.string().trim().min(1).max(90)
  .refine(value => !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value));

const InvoiceImportInput = z.object({
  tenant_id: z.string().min(1).max(80),
  idempotencyKey: InvoiceRequestKey,
  issuedOn: z.string().date().refine(value => !value.startsWith("0000")).optional(),
  originalInvoiceNumber: OriginalInvoiceNumber.optional(),
  invoice: InvoiceDraftEditInput.shape.invoice.extend({
    ...InvoiceLinks.shape,
    status: z.literal("draft").optional(),
    source: z.enum(["manual", "document_analysis"]).optional(),
  }),
  originalAttachment: FinanceReceiptAttachmentInput,
}).strict();
const supportedInvoiceCurrencies = new Set(Intl.supportedValuesOf("currency"));

export class InvoiceStoreError extends Error {
  constructor(public readonly code: string, public readonly statusCode: number, message: string) {
    super(message);
  }
}

const moduleDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(moduleDir, "../../..");
const defaultRoot = resolve(repoRoot, "server/.local/invoices");
const locks = new Map<string, Promise<unknown>>();

function cleanText(value: unknown, max = 240) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}
function cleanMultiline(value: unknown, max = 600) {
  return typeof value === "string" ? value.replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").trim().slice(0, max) : "";
}
function safeTenantId(value: string) {
  return value.trim().replace(/[^a-zA-Z0-9_.:-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "unknown";
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function cleanCurrency(value: unknown) {
  const currency = cleanText(value, 3).toUpperCase();
  return /^[A-Z]{3}$/u.test(currency) ? currency : "USD";
}
function cleanDate(value: unknown, fallbackDaysFromNow = 0) {
  const text = cleanText(value, 40);
  const parsed = text ? new Date(text) : new Date(Date.now() + fallbackDaysFromNow * 86_400_000);
  return Number.isFinite(parsed.getTime())
    ? parsed.toISOString().slice(0, 10)
    : new Date(Date.now() + fallbackDaysFromNow * 86_400_000).toISOString().slice(0, 10);
}

function recordedTimestamp(value: unknown) {
  const instant = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(instant) ? new Date(instant).toISOString() : undefined;
}

function refreshedInvoiceTimestamp(previous: string, now = Date.now()) {
  return new Date(Math.max(now, (Date.parse(previous) || 0) + 1)).toISOString();
}
function toMinor(value: unknown): number {
  const direct = Number(value);
  if (!Number.isFinite(direct)) return 0;
  // heuristic: integers that are clearly already minor units are preserved by
  // callers passing *Minor fields; this helper always treats input as major.
  return Math.round(direct * 100);
}
function clampMinor(v: number) {
  return Math.max(-MAX_MINOR, Math.min(MAX_MINOR, Math.round(v)));
}
function canonicalHash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function documentWithChecksum(document: Omit<InvoiceDocument, "checksum">): InvoiceDocument {
  return { ...document, checksum: canonicalHash(document) };
}

export function invoiceStoreRoot(override?: string) {
  return resolve(override || process.env.PHANTOMFORCE_INVOICE_DIR || defaultRoot);
}
function documentPath(tenantId: string, root?: string) {
  return resolve(invoiceStoreRoot(root), `${safeTenantId(tenantId)}.json`);
}

function normalizeLineItem(value: unknown): InvoiceLineItem {
  const source = isRecord(value) ? value : {};
  const description = cleanText(source.description ?? source.item ?? source.name, 180) || "Service";
  const quantity = Math.max(0.01, Math.min(100_000, Number(source.quantity ?? source.qty ?? 1) || 1));
  const unitPriceMinor = Number.isInteger(Number(source.unitPriceMinor))
    ? clampMinor(Number(source.unitPriceMinor))
    : clampMinor(toMinor(source.unitPrice ?? source.rate ?? source.price ?? 0));
  const amountMinor = Number.isInteger(Number(source.amountMinor)) && Number(source.amountMinor) !== 0
    ? clampMinor(Number(source.amountMinor))
    : clampMinor(unitPriceMinor * quantity);
  return { description, quantity: Math.round(quantity * 100) / 100, unitPriceMinor, amountMinor };
}

function normalizeInvoice(value: unknown, tenantId: string, actor: string, number: string, existing?: Invoice, fallbackUpdatedAt = new Date().toISOString()): Invoice {
  const source = isRecord(value) ? value : {};
  const clientCompany = cleanText(source.clientCompany ?? existing?.clientCompany, 180);
  const purchaseOrderNumber = cleanText(source.purchaseOrderNumber ?? existing?.purchaseOrderNumber, 120);
  const links = InvoiceLinks.safeParse(source);
  const { clientContactId, projectId } = links.success ? links.data : {};
  const rawItems = Array.isArray(source.lineItems) ? source.lineItems
    : Array.isArray(source.items) ? source.items
    : [];
  let lineItems = rawItems.slice(0, 100).map(normalizeLineItem).filter((li) => li.amountMinor !== 0 || li.description);
  if (lineItems.length === 0) {
    // Allow a shorthand single-line invoice: {amount, description}
    const amountMinor = Number.isInteger(Number(source.amountMinor))
      ? clampMinor(Number(source.amountMinor))
      : clampMinor(toMinor(source.amount ?? source.total ?? 0));
    lineItems = [{ description: cleanText(source.description ?? "Services rendered", 180) || "Services rendered", quantity: 1, unitPriceMinor: amountMinor, amountMinor }];
  }
  const subtotalMinor = clampMinor(lineItems.reduce((sum, li) => sum + li.amountMinor, 0));
  const taxRatePct = Math.max(0, Math.min(100, Number(source.taxRatePct ?? source.taxRate ?? 0) || 0));
  const taxMinor = clampMinor(subtotalMinor * (taxRatePct / 100));
  const discountMinor = clampMinor(Number.isInteger(Number(source.discountMinor)) ? Number(source.discountMinor) : toMinor(source.discount ?? 0));
  const totalMinor = clampMinor(subtotalMinor + taxMinor - discountMinor);
  const status: InvoiceStatus = ["draft", "sent", "paid", "void"].includes(String(source.status ?? existing?.status))
    ? (String(source.status ?? existing?.status) as InvoiceStatus)
    : "draft";
  const src: InvoiceSource = ["manual", "phantom_ai", "document_analysis"].includes(String(source.source ?? existing?.source))
    ? (String(source.source ?? existing?.source) as InvoiceSource)
    : "manual";
  const issuedOn = recordedDate(existing?.issuedOn);
  return {
    id: cleanText(existing?.id ?? source.id, 90) || randomUUID(),
    number: existing?.number || number,
    ...(existing?.originalInvoiceNumber ? { originalInvoiceNumber: existing.originalInvoiceNumber } : {}),
    tenantId: safeTenantId(tenantId),
    status,
    clientName: cleanText(source.clientName ?? source.client ?? existing?.clientName, 160) || "Client",
    ...(clientCompany ? { clientCompany } : {}),
    ...(purchaseOrderNumber ? { purchaseOrderNumber } : {}),
    clientEmail: cleanText(source.clientEmail ?? source.email ?? existing?.clientEmail, 160),
    clientAddress: cleanMultiline(source.clientAddress ?? source.address ?? existing?.clientAddress, 400),
    ...(clientContactId ? { clientContactId } : {}),
    ...(projectId ? { projectId } : {}),
    issueDate: cleanDate(source.issueDate ?? existing?.issueDate),
    ...(issuedOn ? { issuedOn } : {}),
    ...(existing?.voidedOn && existing.voidReason ? { voidedOn: existing.voidedOn, voidReason: existing.voidReason } : {}),
    dueDate: cleanDate(source.dueDate ?? existing?.dueDate, 14),
    currency: cleanCurrency(source.currency ?? existing?.currency),
    lineItems,
    subtotalMinor,
    taxRatePct: Math.round(taxRatePct * 100) / 100,
    taxMinor,
    discountMinor,
    totalMinor,
    notes: cleanMultiline(source.notes ?? existing?.notes, 800),
    source: src,
    ...savedInvoiceOriginal(existing),
    ...(existing?.quoteSource ? { quoteSource: existing.quoteSource } : {}),
    createdAt: cleanText(existing?.createdAt ?? source.createdAt, 80) || new Date().toISOString(),
    createdBy: cleanText(existing?.createdBy ?? actor, 120) || "system",
    updatedAt: recordedTimestamp(existing?.updatedAt) ?? recordedTimestamp(existing?.createdAt) ?? fallbackUpdatedAt,
  };
}

function savedInvoiceOriginal(invoice?: Invoice): Pick<Invoice, "originalAttachment" | "originalAttachmentUpdatedAt"> {
  if (invoice?.originalAttachment === undefined && invoice?.originalAttachmentUpdatedAt === undefined) return {};
  const unavailable = () => new InvoiceStoreError("INVOICE_ORIGINAL_UNAVAILABLE", 503, "The saved invoice original could not be verified.");
  let attachment;
  try { attachment = readReceiptAttachmentMetadata(invoice.originalAttachment); }
  catch { throw unavailable(); }
  const updatedAt = invoice.originalAttachmentUpdatedAt;
  const invoiceUpdatedAt = recordedTimestamp(invoice.updatedAt);
  if (!updatedAt || recordedTimestamp(updatedAt) !== updatedAt || !invoiceUpdatedAt
    || Date.parse(updatedAt) > Date.parse(invoiceUpdatedAt)) throw unavailable();
  return { ...(attachment ? { originalAttachment: attachment } : {}), originalAttachmentUpdatedAt: updatedAt };
}

function invoiceIntentHash(input: Record<string, unknown>, invoice: Invoice) {
  const { id: _id, number: _number, tenantId: _tenantId, createdAt: _createdAt, createdBy: _createdBy,
    updatedAt: _updatedAt, issueDate: _issueDate, dueDate: _dueDate, ...intent } = invoice;
  return canonicalHash(["invoice-create-v1", intent, cleanText(input.id, 90), cleanText(input.createdAt, 80),
    cleanText(input.issueDate, 40), cleanText(input.dueDate, 40)]);
}

async function linkedInvoiceFields(tenantId: string, input: Record<string, unknown>, links: z.output<typeof InvoiceLinks>,
  expectedProjectUpdatedAt?: string) {
  const project = links.projectId ? (await listBusinessRecords(tenantId)).find(row => row.id === links.projectId && row.kind === "project") : undefined;
  if (links.projectId && !project) throw new InvoiceStoreError("INVOICE_PROJECT_NOT_FOUND", 404, "Choose a saved project in this workspace.");
  if (expectedProjectUpdatedAt !== undefined &&
      (!project || project.updatedAt !== expectedProjectUpdatedAt || project.clientContactId !== links.clientContactId)) {
    throw new InvoiceStoreError("QUOTE_INVOICE_PROJECT_CHANGED", 409, "The selected job or its client changed. Reload to review it.");
  }
  if (project?.clientContactId && links.clientContactId && project.clientContactId !== links.clientContactId) {
    throw new InvoiceStoreError("INVOICE_CLIENT_PROJECT_MISMATCH", 409, "Choose the CRM contact linked to this project.");
  }
  const clientContactId = links.clientContactId ?? project?.clientContactId;
  let contact;
  if (clientContactId) {
    const { prisma } = await import("../access/prisma-runtime.js");
    if (!prisma) throw new InvoiceStoreError("INVOICE_CRM_UNAVAILABLE", 503, "Saved CRM contacts are unavailable.");
    try {
      contact = await prisma.contact.findFirst({ where: { id: clientContactId, orgId: tenantId },
        select: { name: true, organization: true, email: true } });
    } catch {
      throw new InvoiceStoreError("INVOICE_CRM_UNAVAILABLE", 503, "Saved CRM contacts are unavailable.");
    }
    if (!contact) throw new InvoiceStoreError("INVOICE_CLIENT_NOT_FOUND", 404, "Choose a saved CRM contact in this workspace.");
  }
  const clientCompany = cleanText(input.clientCompany, 180) || cleanText(contact?.organization, 180);
  return {
    ...(clientContactId ? { clientContactId } : {}),
    ...(clientCompany ? { clientCompany } : {}),
    clientName: cleanText(input.clientName ?? input.client, 160) || cleanText(contact?.name || project?.customer, 160) || "Client",
    clientEmail: cleanText(input.clientEmail ?? input.email, 160) || cleanText(contact?.email, 160),
  };
}

function defaultDocument(tenantId: string, actor: string): InvoiceDocument {
  const now = new Date().toISOString();
  return documentWithChecksum({ schemaVersion: 1, tenantId: safeTenantId(tenantId), version: 1, counter: 0, invoices: [], audit: [], updatedAt: now, updatedBy: actor });
}

type InvoiceReadOptions = {
  strictScope: boolean;
  strictProjectEvidence?: boolean;
  strictClientEvidence?: boolean;
  strictBillingEvidence?: boolean;
  preserveExistingInvoices?: boolean;
  metadataInvoice?: { id: string; kind: "project-link" | "client-project-link" | "void" | "issue-date" | "original" };
};

function metadataInvoiceUnverified(kind: NonNullable<InvoiceReadOptions["metadataInvoice"]>["kind"]) {
  if (kind === "issue-date") {
    return new InvoiceStoreError("INVOICE_ISSUANCE_INVALID", 503, "The saved invoice could not be verified for recording its issue date.");
  }
  if (kind === "original") {
    return new InvoiceStoreError("INVOICE_ORIGINAL_UNAVAILABLE", 503, "The saved invoice original could not be verified.");
  }
  return kind === "void"
    ? new InvoiceStoreError("INVOICE_VOID_AUTHORITY_UNAVAILABLE", 503, "The saved invoice could not be verified for voiding.")
    : new InvoiceStoreError("INVOICE_PROJECT_LINK_UNAVAILABLE", 503, "The saved invoice could not be verified for project linking.");
}

function hasVerifiedInvoiceEvidence(row: Record<string, unknown>, tenantId: string) {
  return row.tenantId === tenantId && typeof row.id === "string" && Boolean(row.id.trim())
    && typeof row.number === "string" && Boolean(row.number.trim())
    && InvoiceLinks.safeParse(row).success
    && typeof row.status === "string" && ["draft", "sent", "paid", "void"].includes(row.status)
    && typeof row.currency === "string" && /^[A-Z]{3}$/u.test(row.currency)
    && Boolean(recordedDate(row.issueDate)) && Boolean(recordedDate(row.dueDate))
    && Number.isSafeInteger(row.totalMinor) && Math.abs(Number(row.totalMinor)) <= MAX_MINOR;
}

function hasVerifiedProjectInvoice(row: unknown, tenantId: string) {
  return isRecord(row) && (row.projectId == null || hasVerifiedInvoiceEvidence(row, tenantId));
}

function hasUnchangedInvoicePricing(raw: Invoice, normalized: Invoice) {
  return (["subtotalMinor", "taxRatePct", "taxMinor", "discountMinor", "totalMinor"] as const)
    .every(key => raw[key] === normalized[key]) &&
    Array.isArray(raw.lineItems) && raw.lineItems.length === normalized.lineItems.length &&
    raw.lineItems.every((line, index) => isRecord(line) &&
      (["description", "quantity", "unitPriceMinor", "amountMinor"] as const)
        .every(key => line[key] === normalized.lineItems[index][key]));
}

async function readDocument(tenantId: string, root?: string, options?: InvoiceReadOptions, retainInvoices?: (invoices: Invoice[]) => void): Promise<InvoiceDocument | null> {
  try {
    const raw = JSON.parse(await readFile(documentPath(tenantId, root), "utf8")) as InvoiceDocument;
    const authoritativeTenant = safeTenantId(tenantId);
    if (raw.tenantId && raw.tenantId !== authoritativeTenant) {
      throw new InvoiceStoreError("INVOICE_SCOPE_INVALID", 409, "Saved invoices belong to a different workspace.");
    }
    if (options?.strictScope && (raw.schemaVersion !== 1 || raw.tenantId !== tenantId || !Array.isArray(raw.invoices)
      || raw.invoices.some(row => !isRecord(row) || (row.tenantId !== undefined && row.tenantId !== tenantId)
        || (row.clientContactId !== undefined && (row.tenantId !== tenantId || typeof row.id !== "string" || !row.id
          || typeof row.currency !== "string" || !/^[A-Z]{3}$/u.test(row.currency)))))) {
      throw new InvoiceStoreError("INVOICE_HISTORY_SOURCE_INVALID", 503, "Saved invoice history could not be verified.");
    }
    if (options?.strictProjectEvidence && (!Array.isArray(raw.invoices) || raw.invoices.length > MAX_INVOICES
      || raw.invoices.some(row => !hasVerifiedProjectInvoice(row, tenantId)))) {
      throw new InvoiceStoreError("INVOICE_PROJECT_EVIDENCE_INVALID", 503, "Saved project invoices could not be verified.");
    }
    if (options?.strictClientEvidence && (!Array.isArray(raw.invoices) || raw.invoices.length > MAX_INVOICES
      || raw.invoices.some(row => !isRecord(row) || ((row.clientContactId != null || row.projectId != null)
        && (!hasVerifiedInvoiceEvidence(row, tenantId) || cleanText(row.id, 90) !== row.id))))) {
      throw new InvoiceStoreError("INVOICE_HISTORY_SOURCE_INVALID", 503, "Saved client invoice evidence could not be verified.");
    }
    if (options?.strictBillingEvidence && (!Array.isArray(raw.invoices) || raw.invoices.length > MAX_INVOICES
      || raw.invoices.some(row => !isRecord(row) || !hasVerifiedInvoiceEvidence(row, tenantId)
        || !/^[A-Za-z0-9_-]{1,90}$/u.test(String(row.id)) || cleanText(row.number, 90) !== row.number))) {
      throw new InvoiceStoreError("INVOICE_BILLING_EVIDENCE_INVALID", 503, "Saved billing invoices could not be verified.");
    }
    const metadata = options?.metadataInvoice;
    if (metadata) {
      const target = raw.invoices.filter(row => isRecord(row) && cleanText(row.id, 90) === metadata.id);
      if (raw.invoices.length > MAX_INVOICES || target.length > 1
        || target.some(row => row.id !== metadata.id || !hasVerifiedInvoiceEvidence(row, tenantId))) {
        throw metadataInvoiceUnverified(metadata.kind);
      }
    }
    const invoices = Array.isArray(raw.invoices) ? raw.invoices.slice(0, MAX_INVOICES).map(inv => {
      if (inv?.issuedOn !== undefined && !recordedDate(inv.issuedOn)) {
        throw new InvoiceStoreError("INVOICE_ISSUANCE_INVALID", 503, "Saved invoice issuance could not be verified.");
      }
      if (inv?.voidedOn !== undefined || inv?.voidReason !== undefined) {
        const voidedOn = recordedDate(inv.voidedOn);
        const reason = InvoiceVoidReason.safeParse(inv.voidReason);
        if (inv.status !== "void" || !voidedOn || (inv.issuedOn && voidedOn < inv.issuedOn)
          || !reason.success || reason.data !== inv.voidReason || !recordedTimestamp(inv.updatedAt)) {
          throw new InvoiceStoreError("INVOICE_VOID_AUTHORITY_UNAVAILABLE", 503, "Saved invoice void details could not be verified.");
        }
      }
      if (inv?.originalInvoiceNumber !== undefined) {
        const number = OriginalInvoiceNumber.safeParse(inv.originalInvoiceNumber);
        if (!number.success || number.data !== inv.originalInvoiceNumber) {
          throw new InvoiceStoreError("INVOICE_ORIGINAL_NUMBER_INVALID", 503, "A saved original invoice number could not be verified.");
        }
      }
      if (inv?.quoteSource !== undefined &&
          (authoritativeTenant !== CHICAGOSHOTS_TENANT_ID || !InvoiceQuoteSource.safeParse(inv.quoteSource).success)) {
        throw new InvoiceStoreError("QUOTE_INVOICE_SOURCE_INVALID", 503, "A saved invoice quote link could not be verified.");
      }
      const invoice = normalizeInvoice(inv, authoritativeTenant, inv?.createdBy || "system", inv?.number || "", inv,
        recordedTimestamp(raw.updatedAt) ?? "1970-01-01T00:00:00.000Z");
      if (metadata && metadata.kind !== "original" && invoice.id === metadata.id && !hasUnchangedInvoicePricing(inv, invoice)) {
        throw metadataInvoiceUnverified(metadata.kind);
      }
      if (options?.strictClientEvidence && (inv.clientContactId != null || inv.projectId != null) && invoice.totalMinor !== inv.totalMinor) {
        throw new InvoiceStoreError("INVOICE_HISTORY_SOURCE_INVALID", 503, "Saved client invoice totals could not be verified.");
      }
      if (options?.strictProjectEvidence && invoice.projectId && invoice.totalMinor !== inv.totalMinor) {
        throw new InvoiceStoreError("INVOICE_PROJECT_EVIDENCE_INVALID", 503, "Saved project invoice totals could not be verified.");
      }
      if (options?.strictBillingEvidence && invoice.status !== "void" && invoice.totalMinor !== inv.totalMinor) {
        throw new InvoiceStoreError("INVOICE_BILLING_EVIDENCE_INVALID", 503, "Saved billing totals could not be verified.");
      }
      return invoice;
    }) : [];
    const receipts = InvoiceCreationRequests.safeParse(raw.creationRequests);
    const invoiceIds = new Set(invoices.map(row => row.id));
    if (!receipts.success || (receipts.data && (
      new Set(receipts.data.map(row => row.keyHash)).size !== receipts.data.length
      || new Set(receipts.data.map(row => row.invoiceId)).size !== receipts.data.length
      || receipts.data.some(row => !invoiceIds.has(row.invoiceId))
    ))) throw new InvoiceStoreError("INVOICE_RECEIPTS_INVALID", 503, "Saved invoice creation history could not be verified.");
    const issuance = InvoiceIssuanceRequests.safeParse(raw.issuanceRequests);
    const issuedDates = new Map(invoices.map(row => [row.id, row.issuedOn]));
    if (!issuance.success || (issuance.data && (
      new Set(issuance.data.map(row => row.keyHash)).size !== issuance.data.length
      || new Set(issuance.data.map(row => row.invoiceId)).size !== issuance.data.length
      || issuance.data.some(row => issuedDates.get(row.invoiceId) !== row.issuedOn)
    ))) throw new InvoiceStoreError("INVOICE_ISSUANCE_INVALID", 503, "Saved invoice issuance receipts could not be verified.");
    const voidReceipts = InvoiceVoidRequests.safeParse(raw.voidRequests);
    const recordedVoids = new Map(invoices.filter(row => row.voidedOn).map(row => [row.id, row]));
    if (!voidReceipts.success || (voidReceipts.data?.length ?? 0) !== recordedVoids.size || (voidReceipts.data && (
      new Set(voidReceipts.data.map(row => row.keyHash)).size !== voidReceipts.data.length
      || new Set(voidReceipts.data.map(row => row.invoiceId)).size !== voidReceipts.data.length
      || voidReceipts.data.some(row => {
        const invoice = recordedVoids.get(row.invoiceId);
        if (!invoice?.voidedOn || !invoice.voidReason) return true;
        const newerOriginal = invoice.updatedAt === invoice.originalAttachmentUpdatedAt
          && Date.parse(invoice.updatedAt) > Date.parse(row.appliedUpdatedAt);
        return (invoice.updatedAt !== row.appliedUpdatedAt && !newerOriginal)
          || Date.parse(row.previousUpdatedAt) >= Date.parse(row.appliedUpdatedAt)
          || row.intentHash !== voidInvoiceIntent(row.invoiceId, row.previousUpdatedAt, invoice.voidedOn, invoice.voidReason);
      })
    ))) throw new InvoiceStoreError("INVOICE_VOID_AUTHORITY_UNAVAILABLE", 503, "Saved invoice void receipts could not be verified.");
    const draftEdits = InvoiceDraftEditRequests.safeParse(raw.draftEditRequests);
    const currentTimestamps = new Map(invoices.map(row => [row.id, Date.parse(row.updatedAt)]));
    if (!draftEdits.success || (draftEdits.data && (
      new Set(draftEdits.data.map(row => row.keyHash)).size !== draftEdits.data.length
      || draftEdits.data.some(row => !(Date.parse(row.appliedUpdatedAt) <= (currentTimestamps.get(row.invoiceId) ?? NaN)))
    ))) throw new InvoiceStoreError("INVOICE_DRAFT_RECEIPTS_INVALID", 503, "Saved draft edit history could not be verified.");
    const projectLinks = InvoiceProjectLinkRequests.safeParse(raw.projectLinkRequests);
    const currentLinks = new Map(invoices.map(invoice => [invoice.id, invoice.projectId ?? null]));
    const currentClientLinks = new Map(invoices.map(invoice => [invoice.id, invoice.clientContactId ?? null]));
    if (!projectLinks.success || (projectLinks.data && (
      new Set(projectLinks.data.map(row => row.keyHash)).size !== projectLinks.data.length
      || projectLinks.data.some(row => {
        const currentTime = currentTimestamps.get(row.invoiceId) ?? NaN;
        const appliedTime = Date.parse(row.appliedUpdatedAt);
        return !(appliedTime <= currentTime) || (appliedTime === currentTime && (row.appliedProjectId !== currentLinks.get(row.invoiceId)
          || (row.appliedClientContactId !== undefined && row.appliedClientContactId !== currentClientLinks.get(row.invoiceId))));
      })
    ))) throw new InvoiceStoreError("INVOICE_PROJECT_LINK_UNAVAILABLE", 503, "Saved invoice project link history could not be verified.");
    retainInvoices?.(raw.invoices);
    return documentWithChecksum({
      schemaVersion: 1,
      tenantId: authoritativeTenant,
      version: Number.isInteger(raw.version) && raw.version > 0 ? raw.version : 1,
      counter: Number.isInteger(raw.counter) && raw.counter >= 0 ? raw.counter : invoices.length,
      invoices,
      ...(receipts.data ? { creationRequests: receipts.data } : {}),
      ...(issuance.data ? { issuanceRequests: issuance.data } : {}),
      ...(voidReceipts.data ? { voidRequests: voidReceipts.data } : {}),
      ...(draftEdits.data ? { draftEditRequests: draftEdits.data } : {}),
      ...(projectLinks.data ? { projectLinkRequests: projectLinks.data } : {}),
      audit: Array.isArray(raw.audit) ? raw.audit.slice(-500) : [],
      updatedAt: cleanText(raw.updatedAt, 80) || new Date().toISOString(),
      updatedBy: cleanText(raw.updatedBy, 120) || "system",
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function getInvoiceDocument(tenantId: string, actor = "system", root?: string, options?: InvoiceReadOptions) {
  return (await readDocument(tenantId, root, options)) ?? defaultDocument(tenantId, actor);
}

export async function withInvoiceStoreLock<T>(tenantId: string, operation: () => Promise<T>) {
  const key = safeTenantId(tenantId);
  const previous = locks.get(key) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(operation);
  locks.set(key, current);
  try { return await current; } finally { if (locks.get(key) === current) locks.delete(key); }
}

/** Ledger callers acquire their lock first and hold the invoice snapshot until their write commits. */
export async function withInvoiceDocumentLock<T>(tenantId: string, actor: string, root: string | undefined, use: (document: InvoiceDocument) => Promise<T>) {
  return withInvoiceStoreLock(tenantId, async () => use(await getInvoiceDocument(tenantId, actor, root, { strictScope: true })));
}

function audit(document: Pick<InvoiceDocument, "tenantId" | "audit">, actor: string, invoiceId: string | null, eventType: InvoiceAuditEntry["eventType"], summary: string,
  details?: Pick<InvoiceAuditEntry, "previousProjectId" | "projectId" | "previousClientContactId" | "clientContactId" | "issuedOn" | "voidedOn" | "voidReason" | "previousStatus">) {
  document.audit.push({ id: randomUUID(), tenantId: document.tenantId, actor, invoiceId, eventType,
    summary: summary.slice(0, 240), createdAt: new Date().toISOString(), ...details });
}

type InvoiceMutation<T> = { changed: boolean; result: T };

async function mutate<T>(tenantId: string, actor: string, operation: (document: Omit<InvoiceDocument, "checksum">) => InvoiceMutation<T> | Promise<InvoiceMutation<T>>, root?: string, readOptions?: InvoiceReadOptions) {
  return withInvoiceStoreLock(tenantId, async () => {
    const original: { invoices?: Invoice[] } = {};
    const metadata = readOptions?.metadataInvoice;
    const current = metadata || readOptions?.preserveExistingInvoices
      ? (await readDocument(tenantId, root, readOptions, invoices => { original.invoices = invoices; })) ?? defaultDocument(tenantId, actor)
      : await getInvoiceDocument(tenantId, actor, root, readOptions);
    const working: Omit<InvoiceDocument, "checksum"> = {
      schemaVersion: 1, tenantId: current.tenantId, version: current.version + 1, counter: current.counter,
      invoices: current.invoices.slice(0, MAX_INVOICES), audit: current.audit.slice(-500),
      ...(current.creationRequests ? { creationRequests: current.creationRequests.slice() } : {}),
      ...(current.issuanceRequests ? { issuanceRequests: current.issuanceRequests.slice() } : {}),
      ...(current.voidRequests ? { voidRequests: current.voidRequests.slice() } : {}),
      ...(current.draftEditRequests ? { draftEditRequests: current.draftEditRequests.slice() } : {}),
      ...(current.projectLinkRequests ? { projectLinkRequests: current.projectLinkRequests.slice() } : {}),
      updatedAt: new Date().toISOString(), updatedBy: actor,
    };
    const { changed, result } = await operation(working);
    const path = documentPath(current.tenantId, root);
    if (!changed) return { path, document: current, result };
    const document = documentWithChecksum(working);
    const editedInvoice = metadata && document.invoices.find(invoice => invoice.id === metadata.id);
    const existingIds = readOptions?.preserveExistingInvoices ? new Set(current.invoices.map(row => row.id)) : null;
    // Metadata-only writes retain the original billing snapshots of all invoices.
    const stored = original.invoices && metadata && editedInvoice
      ? documentWithChecksum({ ...working, invoices: original.invoices.map(row => {
        if (row.id !== editedInvoice.id) return row;
        if (metadata.kind === "void") return { ...row, status: editedInvoice.status, updatedAt: editedInvoice.updatedAt,
          voidedOn: editedInvoice.voidedOn, voidReason: editedInvoice.voidReason };
        if (metadata.kind === "issue-date") return { ...row, issuedOn: editedInvoice.issuedOn, updatedAt: editedInvoice.updatedAt };
        if (metadata.kind === "original") {
          const updated = { ...row, updatedAt: editedInvoice.updatedAt,
            originalAttachmentUpdatedAt: editedInvoice.originalAttachmentUpdatedAt };
          if (editedInvoice.originalAttachment) updated.originalAttachment = editedInvoice.originalAttachment;
          else delete updated.originalAttachment;
          return updated;
        }
        if (metadata.kind === "client-project-link") {
          const updated = { ...row, updatedAt: editedInvoice.updatedAt };
          if (editedInvoice.projectId) updated.projectId = editedInvoice.projectId;
          else delete updated.projectId;
          if (editedInvoice.clientContactId) updated.clientContactId = editedInvoice.clientContactId;
          else delete updated.clientContactId;
          return updated;
        }
        if ((row.projectId ?? null) === (editedInvoice.projectId ?? null)) return row;
        const updated = { ...row, updatedAt: editedInvoice.updatedAt };
        if (editedInvoice.projectId) updated.projectId = editedInvoice.projectId;
        else delete updated.projectId;
        return updated;
      }) })
      : existingIds && original.invoices
        ? documentWithChecksum({
          ...working,
          invoices: [...working.invoices.filter(invoice => !existingIds.has(invoice.id)),
            ...original.invoices],
        })
        : document;
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(stored, null, 2)}\n`, "utf8");
    await rename(temporary, path);
    return { path, document, result };
  });
}

function nextNumber(document: Pick<InvoiceDocument, "counter" | "invoices">) {
  const year = new Date().getFullYear();
  const occupied = new Set(document.invoices.flatMap(row => [row.id, row.number]));
  let number;
  do {
    document.counter += 1;
    number = `INV-${year}-${String(document.counter).padStart(4, "0")}`;
  } while (occupied.has(number));
  return number;
}

type CreateInvoiceOptions = { tenantId: string; actor: string; invoice: unknown; idempotencyKey?: unknown; root?: string };

export function findAcceptedQuoteInvoice(invoices: readonly Invoice[], source: Pick<InvoiceQuoteSource, "proposalId" | "receiptId" | "versionId" | "payloadHash">) {
  const matches = invoices.filter(({ quoteSource }) =>
    quoteSource && (quoteSource.proposalId === source.proposalId || quoteSource.receiptId === source.receiptId));
  const invoice = matches[0];
  if (invoice && (matches.length !== 1 || invoice.quoteSource?.proposalId !== source.proposalId ||
      invoice.quoteSource?.receiptId !== source.receiptId || invoice.quoteSource?.versionId !== source.versionId ||
      invoice.quoteSource?.payloadHash !== source.payloadHash)) {
    throw new InvoiceStoreError("QUOTE_INVOICE_SOURCE_INVALID", 503, "The saved invoice could not be matched to this quote.");
  }
  return invoice;
}

export async function createAcceptedQuoteInvoice(tenantId: string, actor: string, quote: AcceptedQuoteInvoice) {
  if (tenantId !== CHICAGOSHOTS_TENANT_ID) {
    throw new InvoiceStoreError("QUOTE_INVOICE_SCOPE", 403, "Select ChicagoShots to draft an invoice from a quote.");
  }
  const { currency, totalMinor, scope, source } = quote;
  if (!supportedInvoiceCurrencies.has(currency) ||
      new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits !== 2) {
    throw new InvoiceStoreError("QUOTE_INVOICE_CURRENCY", 409, "This quote's currency does not use two decimal places for invoices.");
  }
  const singleLine = scope.length === 1 && scope[0].length <= 180;
  const scopeNote = scope.join("\n");
  const issueDate = chicagoDate(new Date());
  const dueDate = new Date(Date.parse(issueDate) + 14 * 86_400_000).toISOString().slice(0, 10);
  return persistNewInvoice({ tenantId, actor, invoice: {
    status: "draft", projectId: source.projectId, clientContactId: source.clientContactId,
    clientName: quote.buyer, currency, issueDate, dueDate, amountMinor: totalMinor,
    description: singleLine ? scope[0] : "Services per accepted quote",
    notes: !singleLine && scopeNote.length <= 800 ? scopeNote : "",
  } }, undefined, quote);
}
type PreparedInvoiceOriginal = ReturnType<typeof prepareReceiptAttachment>;
type CreateInvoiceResult = { invoice: Invoice; created: boolean; duplicateOriginal?: true };

export async function createInvoice(options: CreateInvoiceOptions) {
  return persistNewInvoice(options);
}

async function persistNewInvoice(options: CreateInvoiceOptions, imported?: {
  original: PreparedInvoiceOriginal;
  issuedOn?: string;
  originalInvoiceNumber?: string;
}, acceptedQuote?: AcceptedQuoteInvoice) {
  const { original, issuedOn, originalInvoiceNumber } = imported ?? {};
  const source = isRecord(options.invoice) ? structuredClone(options.invoice) : {};
  if (source.purchaseOrderNumber !== undefined && source.purchaseOrderNumber !== null) {
    const purchaseOrderNumber = InvoicePurchaseOrderNumber.safeParse(source.purchaseOrderNumber);
    if (!purchaseOrderNumber.success) {
      throw new InvoiceStoreError("INVOICE_INPUT_INVALID", 400, "Enter a purchase order number on one line, up to 120 characters.");
    }
    source.purchaseOrderNumber = purchaseOrderNumber.data;
  }
  const links = InvoiceLinks.safeParse(source);
  if (!links.success) throw new InvoiceStoreError("INVOICE_LINK_INVALID", 400, "Choose a valid project and CRM contact.");
  const key = InvoiceCreationKey.safeParse(options.idempotencyKey);
  if (!key.success) throw new InvoiceStoreError("INVOICE_RETRY_KEY_INVALID", 400, "Use a valid invoice creation key.");
  const candidate = normalizeInvoice(source, options.tenantId, options.actor, "");
  const hasLinks = Boolean(links.data.clientContactId || links.data.projectId);
  const keyHash = key.data ? canonicalHash(["invoice-create-key-v1", key.data]) : undefined;
  const fieldsIntent = keyHash ? invoiceIntentHash(source, candidate) : undefined;
  const intentHash = original
    ? canonicalHash(["invoice-import-v1", fieldsIntent, original.metadata, ...(issuedOn ? [issuedOn] : []),
      ...(originalInvoiceNumber ? [{ originalInvoiceNumber }] : [])])
    : fieldsIntent;
  const storage = invoiceStoreRoot(options.root);

  return mutate<CreateInvoiceResult>(options.tenantId, options.actor, async (document) => {
    const quoteInvoice = acceptedQuote && findAcceptedQuoteInvoice(document.invoices, acceptedQuote.source);
    if (quoteInvoice) return { changed: false, result: { invoice: quoteInvoice, created: false } };
    const match = keyHash && document.creationRequests?.find(row => row.keyHash === keyHash);
    if (match) {
      if (match.intentHash !== intentHash) throw new InvoiceStoreError("INVOICE_RETRY_CONFLICT", 409, "This key already belongs to a different invoice.");
      const invoice = document.invoices.find(row => row.id === match.invoiceId);
      if (!invoice) throw new InvoiceStoreError("INVOICE_RECEIPTS_INVALID", 503, "The original invoice could not be verified.");
      if (original && invoice.originalAttachment) await readReceiptAttachmentFile(storage, document.tenantId, invoice.originalAttachment);
      return { changed: false, result: { invoice, created: false } };
    }
    if (original) {
      const digest = original.metadata.sha256;
      const priorImports = new Set(document.creationRequests?.filter(receipt => receipt.originalHash === digest).map(row => row.invoiceId));
      const matches = document.invoices.filter(row => priorImports.has(row.id) || row.originalAttachment?.sha256 === digest);
      if (matches.length > 1) {
        throw new InvoiceStoreError("INVOICE_IMPORT_DUPLICATE_CONFLICT", 409, "This file already appears on more than one invoice. Review those records in Accounting.");
      }
      const [duplicate] = matches;
      if (duplicate) {
        if (duplicate.originalAttachment) await readReceiptAttachmentFile(storage, document.tenantId, duplicate.originalAttachment);
        return { changed: false, result: { invoice: duplicate, created: false, duplicateOriginal: true } };
      }
    }
    if (document.invoices.some(row => row.id === candidate.id || row.number === candidate.id)) {
      throw new InvoiceStoreError("INVOICE_ID_CONFLICT", 409, "An invoice already uses this identifier.");
    }
    if (document.invoices.length >= MAX_INVOICES) throw new InvoiceStoreError("INVOICE_CAPACITY", 409, "Saved invoice capacity has been reached.");
    if (options.tenantId === CHICAGOSHOTS_TENANT_ID && candidate.status === "void") {
      throw new InvoiceStoreError("INVOICE_VOID_ACTION_REQUIRED", 409, "Create the invoice before recording a void.");
    }
    if (hasLinks && candidate.status !== "draft") throw new InvoiceStoreError("INVOICE_DRAFT_REQUIRED", 400, "Create linked invoices as drafts.");
    const verified = hasLinks
      ? await linkedInvoiceFields(document.tenantId, source, links.data, acceptedQuote?.projectUpdatedAt)
      : undefined;
    const invoice: Invoice = { ...candidate, ...verified, number: nextNumber(document) };
    if (acceptedQuote) invoice.quoteSource = acceptedQuote.source;
    if (originalInvoiceNumber) invoice.originalInvoiceNumber = originalInvoiceNumber;
    if (issuedOn) {
      invoice.status = "sent";
      invoice.issuedOn = issuedOn;
    }
    if (original) {
      await writeReceiptAttachmentFile(storage, document.tenantId, original);
      invoice.originalAttachment = original.metadata;
      invoice.originalAttachmentUpdatedAt = invoice.updatedAt;
    }
    document.invoices.unshift(invoice);
    if (keyHash && intentHash) (document.creationRequests ??= []).push({
      keyHash, intentHash, invoiceId: invoice.id, ...(original ? { originalHash: original.metadata.sha256 } : {}),
    });
    audit(document, options.actor, invoice.id, "invoice_created", `Created ${invoice.number} for ${invoice.clientName} — ${(invoice.totalMinor / 100).toFixed(2)} ${invoice.currency}`);
    if (original) audit(document, options.actor, invoice.id, "invoice_original_changed", "Saved the imported invoice original.");
    if (issuedOn) {
      audit(document, options.actor, invoice.id, "invoice_issued", `Recorded ${invoice.number} as issued on ${issuedOn}.`, { issuedOn });
    }
    return { changed: true, result: { invoice, created: true } };
  }, options.root, original || acceptedQuote ? { strictScope: true, preserveExistingInvoices: true } : undefined);
}

export async function importInvoice(options: { tenantId: string; actor: string; input: unknown; root?: string }) {
  if (options.tenantId !== CHICAGOSHOTS_TENANT_ID) {
    throw new InvoiceStoreError("INVOICE_IMPORT_SCOPE", 403, "Select ChicagoShots to import an invoice.");
  }
  const parsed = InvoiceImportInput.safeParse(options.input);
  if (!parsed.success) {
    throw new InvoiceStoreError("INVOICE_IMPORT_INVALID", 400, "Check the invoice details and choose the original file before saving.");
  }
  const { tenant_id, invoice, idempotencyKey, originalAttachment, issuedOn, originalInvoiceNumber } = parsed.data;
  if (tenant_id !== options.tenantId) {
    throw new InvoiceStoreError("INVOICE_IMPORT_SCOPE", 403, "Select ChicagoShots to import an invoice.");
  }
  if (issuedOn && issuedOn > chicagoDate(new Date())) {
    throw new InvoiceStoreError("INVOICE_ISSUANCE_DATE_FUTURE", 400, "Choose today or an earlier date in Chicago.");
  }
  if (invoice.dueDate < invoice.issueDate) {
    throw new InvoiceStoreError("INVOICE_IMPORT_INVALID", 400, "The due date must be on or after the issue date.");
  }
  if (invoice.clientEmail && !/^[^\s@]+@[^.\s@][^\s@]*\.[^\s@]+$/u.test(invoice.clientEmail)) {
    throw new InvoiceStoreError("INVOICE_IMPORT_INVALID", 400, "Enter a valid client email address.");
  }
  if (!supportedInvoiceCurrencies.has(invoice.currency) ||
      new Intl.NumberFormat("en-US", { style: "currency", currency: invoice.currency }).resolvedOptions().maximumFractionDigits !== 2) {
    throw new InvoiceStoreError("INVOICE_IMPORT_INVALID", 400, "Choose an invoice currency with two decimal places.");
  }
  const subtotal = invoice.lineItems.reduce((sum, item) => sum + Math.round(item.quantity * item.unitPriceMinor), 0);
  const taxMinor = Math.round(subtotal * (invoice.taxRatePct / 100));
  const total = subtotal + taxMinor - invoice.discountMinor;
  if (invoice.lineItems.some(item => item.unitPriceMinor < 0) || invoice.discountMinor < 0 ||
      subtotal > MAX_MINOR || taxMinor > MAX_MINOR || total > MAX_MINOR || total < 0) {
    throw new InvoiceStoreError("INVOICE_IMPORT_INVALID", 400, "Check the invoice amounts and discount.");
  }
  const original = prepareInvoiceOriginal(originalAttachment);
  const result = await persistNewInvoice({
    ...options, invoice: { ...invoice, status: "draft", source: "document_analysis" }, idempotencyKey,
  }, { original, issuedOn, originalInvoiceNumber });
  return { ...result, originalSha256: original.metadata.sha256 };
}

export async function setInvoiceStatus(options: {
  tenantId: string; actor: string; invoiceId: string; status: InvoiceStatus; root?: string;
  enforceNativeVoid?: boolean;
}) {
  return mutate(options.tenantId, options.actor, (document) => {
    const invoice = document.invoices.find((inv) => inv.id === options.invoiceId || inv.number === options.invoiceId);
    if (!invoice) throw new Error("invoice_not_found");
    if (!["draft", "sent", "paid", "void"].includes(options.status)) throw new Error("invalid_invoice_status");
    if (invoice.voidedOn || (options.enforceNativeVoid && options.tenantId === CHICAGOSHOTS_TENANT_ID
      && (invoice.status === "void" || (invoice.status === "paid" && options.status !== "paid")))) {
      throw new InvoiceStoreError("INVOICE_VOID_STATUS_CONFLICT", 409, "A paid or void invoice cannot be reopened.");
    }
    if (options.enforceNativeVoid && options.tenantId === CHICAGOSHOTS_TENANT_ID && options.status === "void") {
      throw new InvoiceStoreError("INVOICE_VOID_ACTION_REQUIRED", 409, "Use Void invoice to record the date and reason.");
    }
    invoice.status = options.status;
    invoice.updatedAt = refreshedInvoiceTimestamp(invoice.updatedAt);
    audit(document, options.actor, invoice.id, "invoice_status_changed", `${invoice.number} → ${options.status}`);
    return { changed: true, result: { invoice } };
  }, options.root);
}

export async function recordInvoiceIssued(options: {
  tenantId: string;
  actor: string;
  invoiceId: string;
  issuedOn: string;
  expectedUpdatedAt: string;
  requestId: string;
  mode?: "historical";
  root?: string;
  asOf?: Date;
}) {
  const { tenantId, actor, invoiceId, expectedUpdatedAt } = options;
  const historical = options.mode === "historical";
  const issuedOn = recordedDate(options.issuedOn);
  const requestId = InvoiceRequestKey.safeParse(options.requestId);
  if (!issuedOn || !requestId.success || !InvoiceTimestamp.safeParse(expectedUpdatedAt).success) {
    throw new InvoiceStoreError("INVOICE_ISSUANCE_INPUT_INVALID", 400, "Choose a real issuance date and use the current saved invoice.");
  }
  if (historical && tenantId !== CHICAGOSHOTS_TENANT_ID) {
    throw new InvoiceStoreError("INVOICE_ISSUANCE_SCOPE", 403, "Select ChicagoShots to record a historical invoice issue date.");
  }
  const keyHash = canonicalHash(["invoice-issue-key-v1", requestId.data]);
  const intentHash = canonicalHash([historical ? "invoice-historical-issue-date-v1" : "invoice-issue-v1", invoiceId, issuedOn, expectedUpdatedAt]);
  return mutate(tenantId, actor, document => {
    if (document.tenantId !== tenantId) {
      throw new InvoiceStoreError("INVOICE_SCOPE_INVALID", 409, "Saved invoices belong to a different workspace.");
    }
    const receipt = document.issuanceRequests?.find(row => row.keyHash === keyHash);
    if (receipt && receipt.intentHash !== intentHash) {
      throw new InvoiceStoreError("INVOICE_ISSUANCE_RETRY_CONFLICT", 409, "This request already records a different issuance.");
    }
    const invoice = document.invoices.find(row => row.id === invoiceId);
    if (!invoice) throw new InvoiceStoreError("INVOICE_NOT_FOUND", 404, "Saved invoice not found.");
    if (receipt) return { changed: false, result: { invoice, replayed: true } };
    if (invoice.updatedAt !== expectedUpdatedAt) {
      throw new InvoiceStoreError("INVOICE_ISSUANCE_STALE", 409, "The invoice changed. Refresh it before recording issuance.");
    }
    const eligibleStatus = historical ? invoice.status === "sent" || invoice.status === "paid" : invoice.status === "draft";
    if (!eligibleStatus || invoice.issuedOn) {
      throw new InvoiceStoreError("INVOICE_ISSUANCE_STATUS_CONFLICT", 409, historical
        ? "An issue date can only be added to a saved sent or paid invoice that is missing its issue date."
        : "Issuance can only be recorded once for a saved draft.");
    }
    const asOf = options.asOf ?? new Date();
    if (issuedOn > chicagoDate(asOf)) {
      throw new InvoiceStoreError("INVOICE_ISSUANCE_DATE_FUTURE", 400, "Choose today or an earlier date in Chicago.");
    }
    invoice.issuedOn = issuedOn;
    invoice.updatedAt = refreshedInvoiceTimestamp(invoice.updatedAt, asOf.getTime());
    (document.issuanceRequests ??= []).push({ keyHash, intentHash, invoiceId, issuedOn });
    if (historical) {
      audit(document, actor, invoice.id, "invoice_issue_date_recorded", `Recorded the historical issue date for ${invoice.number}.`, { issuedOn });
    } else {
      invoice.status = "sent";
      audit(document, actor, invoice.id, "invoice_issued", `Recorded ${invoice.number} as issued on ${issuedOn}.`);
    }
    return { changed: true, result: { invoice, replayed: false } };
  }, options.root, historical ? { strictScope: true, metadataInvoice: { id: invoiceId, kind: "issue-date" } } : undefined);
}

function voidInvoiceIntent(invoiceId: string, previousUpdatedAt: string, voidedOn: string, reason: string) {
  return canonicalHash(["invoice-void-v1", invoiceId, previousUpdatedAt, voidedOn, reason]);
}

/** Called with the finance lock held so payment and invoice authority agree at commit. */
export async function recordInvoiceVoided(options: {
  tenantId: string;
  actor: string;
  invoiceId: string;
  input: unknown;
  root?: string;
  asOf?: Date;
}, verifyPaymentAuthority: (invoice: Invoice) => Promise<void>) {
  const { tenantId, actor, invoiceId, root, asOf = new Date() } = options;
  const parsed = InvoiceVoidInput.safeParse(options.input);
  if (!parsed.success || !invoiceId || cleanText(invoiceId, 90) !== invoiceId || /[\u0000-\u001f\u007f]/u.test(invoiceId)) {
    throw new InvoiceStoreError("INVOICE_VOID_INPUT_INVALID", 400, "Check the saved invoice, void date, and reason.");
  }
  const { tenant_id, request_id, expected_updated_at, voided_on, reason } = parsed.data;
  if (tenantId !== CHICAGOSHOTS_TENANT_ID || tenant_id !== tenantId) {
    throw new InvoiceStoreError("INVOICE_VOID_SCOPE", 403, "Select ChicagoShots to void this invoice.");
  }
  const keyHash = canonicalHash(["invoice-void-key-v1", request_id]);
  const intentHash = voidInvoiceIntent(invoiceId, expected_updated_at, voided_on, reason);
  return mutate(tenantId, actor, async document => {
    const receipt = document.voidRequests?.find(row => row.keyHash === keyHash);
    if (receipt && receipt.intentHash !== intentHash) {
      throw new InvoiceStoreError("INVOICE_VOID_RETRY_CONFLICT", 409, "This request already records a different invoice void.");
    }
    const invoice = document.invoices.find(row => row.id === invoiceId);
    if (!invoice) throw new InvoiceStoreError("INVOICE_NOT_FOUND", 404, "Saved invoice not found.");
    if (receipt) return { changed: false, result: { invoice, replayed: true, appliedUpdatedAt: receipt.appliedUpdatedAt } };
    if (invoice.updatedAt !== expected_updated_at) {
      throw new InvoiceStoreError("INVOICE_VOID_STALE", 409, "The invoice changed. Refresh it before voiding.");
    }
    if (invoice.status !== "draft" && invoice.status !== "sent") {
      throw new InvoiceStoreError("INVOICE_VOID_STATUS_CONFLICT", 409, "Only a saved draft or sent invoice can be voided.");
    }
    if (voided_on > chicagoDate(asOf)) {
      throw new InvoiceStoreError("INVOICE_VOID_DATE_FUTURE", 400, "Choose today or an earlier void date in Chicago.");
    }
    if (invoice.issuedOn && voided_on < invoice.issuedOn) {
      throw new InvoiceStoreError("INVOICE_VOID_BEFORE_ISSUANCE", 400, "Choose a void date on or after the recorded issue date.");
    }
    await verifyPaymentAuthority(invoice);
    const previousStatus = invoice.status;
    invoice.status = "void";
    invoice.voidedOn = voided_on;
    invoice.voidReason = reason;
    invoice.updatedAt = refreshedInvoiceTimestamp(invoice.updatedAt, asOf.getTime());
    const appliedUpdatedAt = invoice.updatedAt;
    (document.voidRequests ??= []).push({ keyHash, intentHash, invoiceId, previousUpdatedAt: expected_updated_at, appliedUpdatedAt });
    audit(document, actor, invoice.id, "invoice_voided", "Recorded a void for " + invoice.number + ".", {
      voidedOn: voided_on, voidReason: reason, previousStatus,
    });
    return { changed: true, result: { invoice, replayed: false, appliedUpdatedAt } };
  }, root, { strictScope: true, metadataInvoice: { id: invoiceId, kind: "void" } });
}

function revisedInvoiceDraft(invoice: Invoice, fields: z.output<typeof InvoiceDraftEditInput>["invoice"]) {
  if (fields.clientEmail !== invoice.clientEmail && fields.clientEmail && !/^[^\s@]+@[^.\s@][^\s@]*\.[^\s@]+$/u.test(fields.clientEmail)) {
    throw new InvoiceStoreError("INVOICE_DRAFT_INPUT_INVALID", 400, "Enter a valid client email address.");
  }
  const changedDates = fields.issueDate !== invoice.issueDate || fields.dueDate !== invoice.dueDate;
  if (changedDates && fields.dueDate < fields.issueDate) {
    throw new InvoiceStoreError("INVOICE_DRAFT_INPUT_INVALID", 400, "The due date must be on or after the issue date.");
  }
  const preserveAmounts = fields.taxRatePct === invoice.taxRatePct && fields.discountMinor === invoice.discountMinor
    && fields.lineItems.length === invoice.lineItems.length
    && fields.lineItems.every((item, index) =>
      item.quantity === invoice.lineItems[index].quantity && item.unitPriceMinor === invoice.lineItems[index].unitPriceMinor);
  if (!preserveAmounts) {
    if (fields.lineItems.some(item => item.unitPriceMinor < 0) || fields.discountMinor < 0) {
      throw new InvoiceStoreError("INVOICE_DRAFT_INPUT_INVALID", 400, "Edited unit prices and discounts cannot be negative.");
    }
    const subtotal = fields.lineItems.reduce((sum, item) => sum + Math.round(item.quantity * item.unitPriceMinor), 0);
    const taxed = subtotal + Math.round(subtotal * (fields.taxRatePct / 100));
    if (subtotal > MAX_MINOR || taxed - fields.discountMinor > MAX_MINOR || fields.discountMinor > taxed) {
      throw new InvoiceStoreError("INVOICE_DRAFT_INPUT_INVALID", 400, "Check the total and discount against the supported invoice amount.");
    }
  }
  const lineItems = preserveAmounts
    ? fields.lineItems.map((item, index) => ({ ...item, amountMinor: invoice.lineItems[index].amountMinor }))
    : fields.lineItems;
  const revised = normalizeInvoice({ ...invoice, ...fields, lineItems }, invoice.tenantId, invoice.createdBy, invoice.number, invoice);
  return preserveAmounts ? { ...revised, subtotalMinor: invoice.subtotalMinor, taxMinor: invoice.taxMinor, totalMinor: invoice.totalMinor } : revised;
}

/** Draft writes are called with the authoritative ledger lock already held. */
export async function editInvoiceDraftRecord(options: {
  tenantId: string;
  actor: string;
  invoiceId: string;
  input: unknown;
  root?: string;
}, verifyPaymentAuthority: (current: Invoice, candidate: Invoice) => Promise<void>) {
  const { tenantId, actor, invoiceId, root } = options;
  const parsed = InvoiceDraftEditInput.safeParse(options.input);
  if (!parsed.success) throw new InvoiceStoreError("INVOICE_DRAFT_INPUT_INVALID", 400, "Check the invoice fields and amounts.");
  const { invoice: fields, request_id: requestId, expected_updated_at: expectedUpdatedAt } = parsed.data;
  const keyHash = canonicalHash(["invoice-draft-edit-key-v1", requestId]);
  const intentHash = canonicalHash(["invoice-draft-edit-v1", invoiceId, expectedUpdatedAt, fields]);
  return mutate(tenantId, actor, async document => {
    if (document.tenantId !== tenantId) throw new InvoiceStoreError("INVOICE_SCOPE_INVALID", 409, "Saved invoices belong to a different workspace.");
    const previous = document.draftEditRequests?.find(row => row.keyHash === keyHash);
    if (previous && previous.intentHash !== intentHash) {
      throw new InvoiceStoreError("INVOICE_DRAFT_RETRY_CONFLICT", 409, "This request already records a different draft edit.");
    }
    const index = document.invoices.findIndex(row => row.id === invoiceId);
    const invoice = document.invoices[index];
    if (!invoice) throw new InvoiceStoreError("INVOICE_NOT_FOUND", 404, "Saved invoice not found.");
    if (previous) return { changed: false, result: { invoice, replayed: true, changed: previous.changed, appliedUpdatedAt: previous.appliedUpdatedAt } };
    if (invoice.updatedAt !== expectedUpdatedAt) throw new InvoiceStoreError("INVOICE_DRAFT_STALE", 409, "The invoice changed. Refresh it before editing.");
    if (invoice.status !== "draft" || invoice.issuedOn) {
      throw new InvoiceStoreError("INVOICE_DRAFT_STATUS_CONFLICT", 409, "Only an unissued saved draft can be edited.");
    }
    const candidate = revisedInvoiceDraft(invoice, fields);
    const changed = canonicalHash(candidate) !== canonicalHash(invoice);
    if (changed) {
      await verifyPaymentAuthority(invoice, candidate);
      candidate.updatedAt = refreshedInvoiceTimestamp(invoice.updatedAt);
      document.invoices[index] = candidate;
      audit(document, actor, invoice.id, "invoice_updated", `Updated draft invoice ${invoice.number}.`);
    }
    const appliedUpdatedAt = candidate.updatedAt;
    (document.draftEditRequests ??= []).push({ keyHash, intentHash, invoiceId, appliedUpdatedAt, changed });
    return { changed: true, result: { invoice: changed ? candidate : invoice, replayed: false, changed, appliedUpdatedAt } };
  }, root, { strictScope: true });
}

/** Move only the project relationship while holding the invoice lock shared by client corrections. */
export async function setInvoiceProjectLink(options: {
  tenantId: string;
  actor: string;
  invoiceId: string;
  input: unknown;
  root?: string;
  projectsRoot?: string;
}) {
  const { tenantId, actor, invoiceId, root, projectsRoot } = options;
  const parsed = InvoiceProjectLinkInput.safeParse(options.input);
  if (!parsed.success || !invoiceId || cleanText(invoiceId, 90) !== invoiceId || /[\u0000-\u001f\u007f]/u.test(invoiceId)) {
    throw new InvoiceStoreError("INVOICE_PROJECT_LINK_INVALID", 400, "Check the saved invoice and project details.");
  }
  const { tenant_id: requestedTenant, project_id: appliedProjectId, expected_updated_at: expectedUpdatedAt, request_id: requestId } = parsed.data;
  if (tenantId !== CHICAGOSHOTS_TENANT_ID || requestedTenant !== tenantId) {
    throw new InvoiceStoreError("INVOICE_PROJECT_LINK_SCOPE", 403, "Select ChicagoShots to edit invoice project links.");
  }
  const keyHash = canonicalHash(["invoice-project-link-key-v1", requestId]);
  const intentHash = canonicalHash(["invoice-project-link-v1", invoiceId, appliedProjectId, expectedUpdatedAt]);

  return mutate(tenantId, actor, async document => {
    const prior = document.projectLinkRequests?.find(row => row.keyHash === keyHash);
    if (prior && (prior.invoiceId !== invoiceId || prior.intentHash !== intentHash)) {
      throw new InvoiceStoreError("INVOICE_PROJECT_LINK_RETRY_CONFLICT", 409, "This request already saved a different invoice project link.");
    }
    const invoice = document.invoices.find(row => row.id === invoiceId);
    if (!invoice) throw new InvoiceStoreError("INVOICE_PROJECT_LINK_NOT_FOUND", 404, "Saved invoice not found.");
    if (prior) return { changed: false, result: {
      invoice, replayed: true, changed: prior.changed, appliedProjectId: prior.appliedProjectId, appliedUpdatedAt: prior.appliedUpdatedAt,
    } };
    if (invoice.updatedAt !== expectedUpdatedAt) {
      throw new InvoiceStoreError("INVOICE_PROJECT_LINK_STALE", 409, "The invoice changed. Refresh it before editing its project.");
    }
    if (invoice.status === "void") {
      throw new InvoiceStoreError("INVOICE_PROJECT_LINK_STATUS_CONFLICT", 409, "A void invoice cannot change projects.");
    }
    if ((document.projectLinkRequests?.length ?? 0) >= MAX_PROJECT_LINK_REQUESTS) {
      throw new InvoiceStoreError("INVOICE_PROJECT_LINK_CAPACITY", 409, "The invoice project link history has reached its capacity.");
    }
    if (appliedProjectId !== null) {
      const matches = (await listBusinessRecords(tenantId, projectsRoot)).filter(row => row.id === appliedProjectId);
      if (!matches.length || (matches.length === 1 && matches[0].kind !== "project")) {
        throw new InvoiceStoreError("INVOICE_PROJECT_LINK_NOT_FOUND", 404, "Choose a saved ChicagoShots project.");
      }
      const [project] = matches;
      if (matches.length !== 1 || !Number.isSafeInteger(project.version) || project.version < 1 ||
          (project.clientContactId != null && !InvoiceLinkId.safeParse(project.clientContactId).success)) {
        throw new InvoiceStoreError("INVOICE_PROJECT_LINK_UNAVAILABLE", 503, "The saved project could not be verified.");
      }
      if (invoice.clientContactId && invoice.clientContactId !== project.clientContactId) {
        throw new InvoiceStoreError("INVOICE_PROJECT_LINK_CLIENT_CONFLICT", 409, "Choose a project linked to the invoice's saved client.");
      }
    }
    const previousProjectId = invoice.projectId ?? null;
    const changed = previousProjectId !== appliedProjectId;
    if (changed) {
      if (appliedProjectId === null) delete invoice.projectId;
      else invoice.projectId = appliedProjectId;
      invoice.updatedAt = refreshedInvoiceTimestamp(invoice.updatedAt);
      audit(document, actor, invoice.id, "invoice_project_link_changed", "Changed the invoice project link.", { previousProjectId, projectId: appliedProjectId });
    }
    const appliedUpdatedAt = invoice.updatedAt;
    (document.projectLinkRequests ??= []).push({ keyHash, intentHash, invoiceId, appliedProjectId, appliedUpdatedAt, changed });
    return { changed: true, result: { invoice, replayed: false, changed, appliedProjectId, appliedUpdatedAt } };
  }, root, { strictScope: true, strictProjectEvidence: true, metadataInvoice: { id: invoiceId, kind: "project-link" } });
}

async function invoiceProjectClientIsActive(tenantId: string, clientContactId: string) {
  const { prisma } = await import("../access/prisma-runtime.js");
  if (!prisma) throw new InvoiceStoreError("INVOICE_PROJECT_LINK_UNAVAILABLE", 503, "Saved CRM contacts are unavailable.");
  let contact;
  try {
    contact = await prisma.contact.findFirst({ where: { orgId: tenantId, id: clientContactId },
      select: { id: true, orgId: true, name: true, organization: true, status: true, type: true, crmStage: true } });
  } catch {
    throw new InvoiceStoreError("INVOICE_PROJECT_LINK_UNAVAILABLE", 503, "Saved CRM contacts are unavailable.");
  }
  if (!contact || contact.id !== clientContactId || contact.orgId !== tenantId) {
    throw new InvoiceStoreError("INVOICE_PROJECT_LINK_CLIENT_NOT_FOUND", 404, "The project's saved CRM client could not be verified.");
  }
  if (!isActiveProjectClient(contact)) {
    throw new InvoiceStoreError("INVOICE_PROJECT_LINK_CLIENT_INACTIVE", 409, "The project's saved CRM record is no longer an active client.");
  }
}

/** Repair only the invoice's CRM association to agree with its already-linked, current project. */
export async function repairInvoiceProjectClientLink(options: {
  tenantId: string;
  actor: string;
  invoiceId: string;
  input: unknown;
  root?: string;
  projectsRoot?: string;
  verifyClient?: (tenantId: string, clientContactId: string) => Promise<void>;
}) {
  const { tenantId, actor, invoiceId, root, projectsRoot } = options;
  const parsed = InvoiceProjectClientLinkRepairInput.safeParse(options.input);
  if (!parsed.success || !invoiceId || cleanText(invoiceId, 90) !== invoiceId || /[\u0000-\u001f\u007f]/u.test(invoiceId)) {
    throw new InvoiceStoreError("INVOICE_PROJECT_LINK_INVALID", 400, "Refresh the invoice and project before repairing their client link.");
  }
  const { tenant_id: requestedTenant, project_id: projectId, client_contact_id: clientContactId,
    expected_updated_at: expectedUpdatedAt, request_id: requestId } = parsed.data;
  if (tenantId !== CHICAGOSHOTS_TENANT_ID || requestedTenant !== tenantId) {
    throw new InvoiceStoreError("INVOICE_PROJECT_LINK_SCOPE", 403, "Select ChicagoShots to repair invoice client links.");
  }
  const keyHash = canonicalHash(["invoice-project-client-link-repair-key-v1", requestId]);
  const intentHash = canonicalHash(["invoice-project-client-link-repair-v1", invoiceId, projectId, clientContactId, expectedUpdatedAt]);
  return mutate(tenantId, actor, async document => {
    const prior = document.projectLinkRequests?.find(row => row.keyHash === keyHash);
    if (prior && (prior.invoiceId !== invoiceId || prior.intentHash !== intentHash || prior.operation !== "client-link-repair")) {
      throw new InvoiceStoreError("INVOICE_PROJECT_LINK_RETRY_CONFLICT", 409, "This request already saved a different invoice link change.");
    }
    const invoice = document.invoices.find(row => row.id === invoiceId);
    if (!invoice) throw new InvoiceStoreError("INVOICE_PROJECT_LINK_NOT_FOUND", 404, "Saved invoice not found.");
    if (prior) return { changed: false, result: {
      invoice, replayed: true, changed: prior.changed, appliedProjectId: prior.appliedProjectId,
      appliedClientContactId: prior.appliedClientContactId ?? null, appliedUpdatedAt: prior.appliedUpdatedAt,
    } };
    if (invoice.updatedAt !== expectedUpdatedAt) {
      throw new InvoiceStoreError("INVOICE_PROJECT_LINK_STALE", 409, "The invoice changed. Refresh it before repairing its client link.");
    }
    if (invoice.status === "void") {
      throw new InvoiceStoreError("INVOICE_PROJECT_LINK_STATUS_CONFLICT", 409, "A void invoice cannot change its client link.");
    }
    if ((document.projectLinkRequests?.length ?? 0) >= MAX_PROJECT_LINK_REQUESTS) {
      throw new InvoiceStoreError("INVOICE_PROJECT_LINK_CAPACITY", 409, "The invoice project link history has reached its capacity.");
    }
    if (invoice.projectId !== projectId) {
      throw new InvoiceStoreError("INVOICE_PROJECT_LINK_REPAIR_NOT_APPLICABLE", 409, "Refresh the invoice; its linked project has changed.");
    }
    const matches = (await listBusinessRecords(tenantId, projectsRoot)).filter(row => row.id === projectId);
    if (!matches.length || (matches.length === 1 && matches[0].kind !== "project")) {
      throw new InvoiceStoreError("INVOICE_PROJECT_LINK_NOT_FOUND", 404, "Choose the invoice's saved ChicagoShots project.");
    }
    const [project] = matches;
    if (matches.length !== 1 || !Number.isSafeInteger(project.version) || project.version < 1 ||
        project.clientContactId !== clientContactId || !InvoiceLinkId.safeParse(project.clientContactId).success) {
      throw new InvoiceStoreError("INVOICE_PROJECT_LINK_CLIENT_CONFLICT", 409, "The project's current CRM client changed. Refresh saved projects before retrying.");
    }
    await (options.verifyClient ?? invoiceProjectClientIsActive)(tenantId, clientContactId);
    const previousClientContactId = invoice.clientContactId ?? null;
    const changed = previousClientContactId !== clientContactId;
    if (changed) {
      invoice.clientContactId = clientContactId;
      invoice.updatedAt = refreshedInvoiceTimestamp(invoice.updatedAt);
      audit(document, actor, invoice.id, "invoice_client_link_repaired", "Repaired the invoice CRM client link to match its saved project.", {
        previousProjectId: projectId, projectId, previousClientContactId, clientContactId,
      });
    }
    const appliedUpdatedAt = invoice.updatedAt;
    (document.projectLinkRequests ??= []).push({ keyHash, intentHash, invoiceId, operation: "client-link-repair",
      appliedProjectId: projectId, appliedClientContactId: clientContactId, appliedUpdatedAt, changed });
    return { changed: true, result: { invoice, replayed: false, changed, appliedProjectId: projectId,
      appliedClientContactId: clientContactId, appliedUpdatedAt } };
  }, root, { strictScope: true, strictProjectEvidence: true, metadataInvoice: { id: invoiceId, kind: "client-project-link" } });
}

function verifyOriginalScope(tenantId: string, invoiceId: string) {
  if (tenantId !== CHICAGOSHOTS_TENANT_ID) {
    throw new InvoiceStoreError("INVOICE_ORIGINAL_SCOPE", 403, "Select ChicagoShots to access invoice originals.");
  }
  if (!invoiceId || cleanText(invoiceId, 90) !== invoiceId || /[\u0000-\u001f\u007f]/u.test(invoiceId)) {
    throw new InvoiceStoreError("INVOICE_ORIGINAL_INVALID", 400, "Choose a saved invoice.");
  }
}

function prepareInvoiceOriginal(attachment: z.output<typeof FinanceReceiptAttachmentInput>) {
  try { return prepareReceiptAttachment(attachment); }
  catch (error) {
    if (error instanceof Error && error.message === "receipt_attachment_too_large") {
      throw new InvoiceStoreError("INVOICE_ORIGINAL_TOO_LARGE", 413, "Original invoice files must be 5 MiB or smaller.");
    }
    throw new InvoiceStoreError("INVOICE_ORIGINAL_INVALID", 400, "Attach a valid PDF, JPEG, PNG, or WebP with its matching file extension.");
  }
}

export async function setInvoiceOriginal(options: {
  tenantId: string;
  actor: string;
  invoiceId: string;
  input: unknown;
  root?: string;
}) {
  const { tenantId, actor, invoiceId, root } = options;
  verifyOriginalScope(tenantId, invoiceId);
  const parsed = InvoiceOriginalInput.safeParse(options.input);
  if (!parsed.success) {
    throw new InvoiceStoreError("INVOICE_ORIGINAL_INVALID", 400, "Check the saved invoice and original file details.");
  }
  const { tenant_id, expected_updated_at, attachment } = parsed.data;
  if (tenant_id !== tenantId) {
    throw new InvoiceStoreError("INVOICE_ORIGINAL_SCOPE", 403, "Select ChicagoShots to access invoice originals.");
  }
  const prepared = attachment ? prepareInvoiceOriginal(attachment) : undefined;
  const storage = invoiceStoreRoot(root);
  return mutate(tenantId, actor, async document => {
    const invoice = document.invoices.find(row => row.id === invoiceId);
    if (!invoice) throw new InvoiceStoreError("INVOICE_NOT_FOUND", 404, "Saved invoice not found.");
    if (sameReceiptAttachment(invoice.originalAttachment, prepared?.metadata)) {
      if (invoice.originalAttachment) {
        await readReceiptAttachmentFile(storage, tenantId, invoice.originalAttachment);
      }
      return { changed: false, result: { invoice, changed: false } };
    }
    if (invoice.updatedAt !== expected_updated_at) {
      throw new InvoiceStoreError("INVOICE_ORIGINAL_STALE", 409, "The invoice changed. Refresh it before saving the original file.");
    }
    if (prepared) {
      await writeReceiptAttachmentFile(storage, tenantId, prepared);
      invoice.originalAttachment = prepared.metadata;
    } else delete invoice.originalAttachment;
    invoice.updatedAt = refreshedInvoiceTimestamp(invoice.updatedAt);
    invoice.originalAttachmentUpdatedAt = invoice.updatedAt;
    audit(document, actor, invoice.id, "invoice_original_changed", prepared ? "Saved the invoice original." : "Removed the invoice original.");
    return { changed: true, result: { invoice, changed: true } };
  }, root, { strictScope: true, metadataInvoice: { id: invoiceId, kind: "original" } });
}

export async function getCurrentInvoiceOriginalFile(options: { tenantId: string; invoiceId: string; root?: string }) {
  const { tenantId, invoiceId, root } = options;
  verifyOriginalScope(tenantId, invoiceId);
  return withInvoiceStoreLock(tenantId, async () => {
    const document = await getInvoiceDocument(tenantId, "system", root, {
      strictScope: true, metadataInvoice: { id: invoiceId, kind: "original" },
    });
    const attachment = document.invoices.find(row => row.id === invoiceId)?.originalAttachment;
    if (!attachment) throw new InvoiceStoreError("INVOICE_ORIGINAL_NOT_FOUND", 404, "Current invoice original not found.");
    const bytes = await readReceiptAttachmentFile(invoiceStoreRoot(root), tenantId, attachment);
    return { attachment, bytes };
  });
}

export function publicInvoice(invoice: Invoice, includeOriginal = false) {
  const { originalAttachment, originalAttachmentUpdatedAt: _internalRevision, quoteSource: _quoteSource, ...record } = invoice;
  return includeOriginal && originalAttachment ? { ...record, originalAttachment } : record;
}

export function publicInvoices(document: InvoiceDocument, includeOriginals = false) {
  return {
    tenantId: document.tenantId,
    version: document.version,
    updatedAt: document.updatedAt,
    invoices: document.invoices.map(invoice => publicInvoice(invoice, includeOriginals)),
    summary: invoiceSummary(document),
  };
}

export function invoiceSummary(document: InvoiceDocument) {
  const counts: Record<InvoiceStatus, number> = { draft: 0, sent: 0, paid: 0, void: 0 };
  let outstandingMinor = 0, paidMinor = 0;
  const currency = document.invoices[0]?.currency || "USD";
  for (const inv of document.invoices) {
    counts[inv.status] = (counts[inv.status] || 0) + 1;
    if (inv.status === "sent" || inv.status === "draft") outstandingMinor += inv.totalMinor;
    if (inv.status === "paid") paidMinor += inv.totalMinor;
  }
  return { total: document.invoices.length, counts, outstandingMinor, paidMinor, currency };
}
