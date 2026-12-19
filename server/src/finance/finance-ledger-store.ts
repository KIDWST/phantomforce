import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { listBusinessRecords } from "../business-workspaces/business-records.js";
import { businessError, CHICAGOSHOTS_TENANT_ID, validBusinessTenant } from "../business-workspaces/business-scope.js";
import {
  FinanceReceiptAttachmentInput, prepareReceiptAttachment, readReceiptAttachmentFile, readReceiptAttachmentMetadata, sameReceiptAttachment,
  writeReceiptAttachmentFile, type FinanceReceiptAttachment, type ReceiptAttachmentInput,
} from "./finance-receipt-files.js";
import { editInvoiceDraftRecord, getInvoiceDocument, InvoiceStoreError, recordInvoiceVoided, withInvoiceDocumentLock, withInvoiceStoreLock, type Invoice } from "./invoice-store.js";
import { chicagoDate, recordedDate } from "./recorded-business-date.js";

export type FinanceSource = "manual" | "file_import" | "provider_sync";
export type ReconciliationStatus = "unreconciled" | "matched" | "reconciled";
export type FinanceReceiptReference = {
  id: string;
  reference: string;
  url: string | null;
  savedAt: string;
  savedBy: string;
  attachment?: FinanceReceiptAttachment;
};

export type FinanceInvoiceMatch = {
  id: string;
  invoiceId: string;
  matchedAt: string;
  matchedBy: string;
};

export type FinanceTransaction = {
  id: string;
  tenantId: string;
  date: string;
  description: string;
  amountMinor: number;
  currency: string;
  category: string;
  account: string;
  source: FinanceSource;
  sourceReference: string | null;
  receipt?: FinanceReceiptReference;
  invoiceMatch?: FinanceInvoiceMatch;
  projectId?: string;
  projectTitle?: string;
  clientContactId?: string;
  projectLinkRevision?: string;
  fingerprint: string;
  testMode: boolean;
  reconciliationStatus: ReconciliationStatus;
  reconciledAt: string | null;
  reconciledBy: string | null;
  voidedAt: string | null;
  voidedBy: string | null;
  createdAt: string;
  createdBy: string;
};

export type FinanceImportBatch = {
  id: string;
  tenantId: string;
  idempotencyKey: string;
  sourceName: string;
  received: number;
  created: number;
  duplicates: number;
  transactionIds: string[];
  createdAt: string;
  createdBy: string;
};

export type FinanceAuditEntry = {
  id: string;
  tenantId: string;
  actor: string;
  transactionId: string | null;
  eventType: "transaction_created" | "transaction_voided" | "transactions_imported" | "transaction_reconciled" | "transaction_receipt_saved" | "transaction_invoice_matched" | "transaction_invoice_unmatched" | "transaction_project_link_changed";
  invoiceMatchId?: string;
  invoiceId?: string;
  previousProjectId?: string | null;
  projectId?: string | null;
  previousClientContactId?: string | null;
  clientContactId?: string | null;
  summary: string;
  createdAt: string;
};

type InvoiceMatchRequest = {
  keyHash: string;
  requestHash: string;
  match: FinanceInvoiceMatch | null;
};

const nativePaymentReceipt = z.object({
  transactionId: z.string().uuid(), invoiceId: z.string().min(1).max(90), matchId: z.string().uuid(),
}).strict();
const hashDigest = z.string().regex(/^[a-f0-9]{64}$/u);
const invoicePaymentRequestsSchema = z.array(z.object({
  keyHash: hashDigest, requestHash: hashDigest, recorded: nativePaymentReceipt,
}).strict()).optional();
type InvoicePaymentRequest = NonNullable<z.output<typeof invoicePaymentRequestsSchema>>[number];
const expenseRequestsSchema = z.array(z.object({
  keyHash: hashDigest, requestHash: hashDigest, transactionId: z.string().uuid(),
}).strict()).optional();
type ExpenseRequest = NonNullable<z.output<typeof expenseRequestsSchema>>[number];
const maxProjectLinkRequests = 20_000;
const projectLinkRequestsSchema = z.array(z.object({
  keyHash: hashDigest,
  requestHash: hashDigest,
  transactionId: z.string().min(1).max(90),
  projectId: z.string().uuid().nullable(),
  revision: z.string().uuid().nullable(),
}).strict()).max(maxProjectLinkRequests).optional();
type ProjectLinkRequest = NonNullable<z.output<typeof projectLinkRequestsSchema>>[number];

export type FinanceLedgerDocument = {
  schemaVersion: 1;
  tenantId: string;
  version: number;
  transactions: FinanceTransaction[];
  importBatches: FinanceImportBatch[];
  invoiceMatchRequests?: InvoiceMatchRequest[];
  invoicePaymentRequests?: InvoicePaymentRequest[];
  expenseRequests?: ExpenseRequest[];
  projectLinkRequests?: ProjectLinkRequest[];
  audit: FinanceAuditEntry[];
  updatedAt: string;
  updatedBy: string;
  checksum: string;
};

const moduleDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(moduleDir, "../../..");
const defaultRoot = resolve(repoRoot, "server/.local/finance-ledger");
const locks = new Map<string, Promise<unknown>>();
const maxInvoiceMatchRequests = 2_000;
const maxTransactions = 10_000;
const maxAmountMinor = 100_000_000_000;
const financeSources = ["manual", "file_import", "provider_sync"] as const;
const nonProjectExpenseCategories = new Set(["transfer", "owner draw", "refund", "sales income", "service income"]);
export function isProjectExpenseCategory(category: string) {
  return !nonProjectExpenseCategories.has(category.trim().toLowerCase());
}
const customerPaymentCategories = new Set(["Sales income", "Service income"]);
const invoicePaymentInputSchema = z.object({
  tenant_id: z.string().min(1).max(80).regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u),
  expected_updated_at: z.string().datetime(),
  request_id: z.string().regex(/^[A-Za-z0-9_:-]{8,180}$/u),
  amount_minor: z.number().int().min(1).max(maxAmountMinor),
  received_on: z.string().date(),
  account: z.string().max(120).refine(value => !/[\u0000-\u001f\u007f]/u.test(value)).optional(),
  receipt_reference: z.string().max(200).refine(value => !/[\u0000-\u001f\u007f]/u.test(value)).optional(),
  attachment: FinanceReceiptAttachmentInput.nullable().optional(),
}).strict();

const expenseText = (maximum: number) => z.string().trim().max(maximum)
  .refine(value => !/[\u0000-\u001f\u007f]/u.test(value));
const recordExpenseInputSchema = z.object({
  tenant_id: z.string().refine(validBusinessTenant),
  request_id: z.string().regex(/^[A-Za-z0-9_:-]{8,180}$/u),
  spent_on: z.string().date(),
  description: expenseText(180).refine(Boolean),
  amount_minor: z.number().int().min(1).max(maxAmountMinor),
  currency: z.string().regex(/^[A-Z]{3}$/u),
  category: expenseText(100).refine(Boolean),
  account: expenseText(120).optional(),
  project_id: z.string().uuid().nullable().optional(),
  receipt_reference: expenseText(200).optional(),
  attachment: FinanceReceiptAttachmentInput.nullable().optional(),
}).strict();

const expenseProjectLinkInputSchema = z.object({
  tenant_id: z.string().refine(validBusinessTenant),
  project_id: z.string().uuid().nullable(),
  expected_link_revision: z.string().uuid().nullable(),
  request_id: z.string().uuid(),
}).strict();
const projectLinkRevisionSchema = z.string().uuid();

export class FinanceExpenseError extends Error {
  constructor(readonly code: string, readonly statusCode: number, message: string) {
    super(message);
  }
}

const savedExpenseProject = z.object({
  projectId: z.string().uuid(),
  projectTitle: z.string().min(1).max(180),
  clientContactId: z.string().uuid().optional(),
}).strict();

function readExpenseProject(source: Record<string, unknown>) {
  if (source.projectId === undefined && source.projectTitle === undefined && source.clientContactId === undefined) return;
  const link = savedExpenseProject.safeParse({
    projectId: source.projectId, projectTitle: source.projectTitle,
    ...(source.clientContactId === undefined ? {} : { clientContactId: source.clientContactId }),
  });
  if (!link.success) throw new Error("expense_project_link_invalid");
  return link.data;
}

function cleanText(value: unknown, max = 240) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function safeTenantId(value: string) {
  return value.trim().replace(/[^a-zA-Z0-9_.:-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "unknown";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function receiptUrl(value: string | null) {
  if (value === null) return null;
  if (typeof value !== "string" || !/^https:\/\//iu.test(value) || /[\s\u0000-\u001f\u007f]/u.test(value) || value.length > 2048) throw new Error("invalid_receipt_url");
  const url = URL.parse(value);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.href.length > 2048) throw new Error("invalid_receipt_url");
  return url.href;
}

function readReceipt(value: unknown): FinanceReceiptReference | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.reference !== "string" || typeof value.savedAt !== "string" || typeof value.savedBy !== "string") return;
  if (typeof value.url !== "string" && value.url !== null) return;
  const reference = cleanText(value.reference, 200);
  if (!reference || !Number.isFinite(Date.parse(value.savedAt))) return;
  let url;
  try { url = receiptUrl(value.url); }
  catch { return; }
  const attachment = readReceiptAttachmentMetadata(value.attachment);
  return { id: value.id, reference, url, savedAt: value.savedAt, savedBy: value.savedBy, ...(attachment ? { attachment } : {}) };
}

function readInvoiceMatch(value: unknown): FinanceInvoiceMatch {
  if (!isRecord(value)
    || typeof value.id !== "string" || !/^[a-f0-9-]{36}$/iu.test(value.id)
    || typeof value.invoiceId !== "string" || !value.invoiceId || value.invoiceId.length > 90
    || typeof value.matchedAt !== "string" || !Number.isFinite(Date.parse(value.matchedAt))
    || typeof value.matchedBy !== "string" || !value.matchedBy) {
    throw new Error("invoice_match_history_invalid");
  }
  return { id: value.id, invoiceId: value.invoiceId, matchedAt: value.matchedAt, matchedBy: value.matchedBy };
}

function readInvoiceMatchRequests(value: unknown): InvoiceMatchRequest[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > maxInvoiceMatchRequests) throw new Error("invoice_match_history_invalid");
  const keyHashes = new Set<string>();
  return value.map(entry => {
    if (!isRecord(entry)
      || typeof entry.keyHash !== "string" || !/^[a-f0-9]{64}$/u.test(entry.keyHash)
      || typeof entry.requestHash !== "string" || !/^[a-f0-9]{64}$/u.test(entry.requestHash)
      || keyHashes.has(entry.keyHash)) throw new Error("invoice_match_history_invalid");
    keyHashes.add(entry.keyHash);
    return { keyHash: entry.keyHash, requestHash: entry.requestHash, match: entry.match === null ? null : readInvoiceMatch(entry.match) };
  });
}

function cleanCurrency(value: unknown) {
  const currency = cleanText(value, 3).toUpperCase();
  return /^[A-Z]{3}$/u.test(currency) ? currency : "USD";
}

function cleanDate(value: unknown) {
  const text = cleanText(value, 40);
  const parsed = text ? new Date(text) : new Date();
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
}

function cleanAmountMinor(value: unknown, fallback: unknown) {
  const direct = Number(value);
  if (Number.isInteger(direct) && direct !== 0) return Math.max(-100_000_000_000, Math.min(100_000_000_000, direct));
  const amount = Number(fallback);
  if (!Number.isFinite(amount) || amount === 0) return null;
  return Math.max(-100_000_000_000, Math.min(100_000_000_000, Math.round(amount * 100)));
}

function canonicalHash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function transactionFingerprint(input: Pick<FinanceTransaction, "date" | "description" | "amountMinor" | "currency" | "account" | "source" | "sourceReference" | "testMode">) {
  return canonicalHash({
    source: input.source,
    sourceReference: input.sourceReference || null,
    date: input.date,
    description: input.description.toLowerCase(),
    amountMinor: input.amountMinor,
    currency: input.currency,
    account: input.account.toLowerCase(),
    testMode: input.testMode,
  });
}

function normalizeTransaction(value: unknown, tenantId: string, actor: string, existing?: FinanceTransaction): FinanceTransaction | null {
  const source = isRecord(value) ? value : {};
  const receipt = readReceipt(source.receipt);
  const invoiceMatch = source.invoiceMatch === undefined ? undefined : readInvoiceMatch(source.invoiceMatch);
  const project = readExpenseProject(source);
  const projectLinkRevision = source.projectLinkRevision === undefined
    ? undefined : projectLinkRevisionSchema.parse(source.projectLinkRevision);
  const amountMinor = cleanAmountMinor(source.amountMinor ?? existing?.amountMinor, source.amount ?? (existing ? existing.amountMinor / 100 : undefined));
  if (!amountMinor) return null;
  const transaction: FinanceTransaction = {
    id: cleanText(existing?.id ?? source.id, 90) || randomUUID(),
    tenantId: safeTenantId(tenantId),
    date: cleanDate(source.date ?? existing?.date),
    description: cleanText(source.description ?? existing?.description, 180) || "Transaction",
    amountMinor,
    currency: cleanCurrency(source.currency ?? existing?.currency),
    category: cleanText(source.category ?? existing?.category, 100) || "Uncategorized",
    account: cleanText(source.account ?? existing?.account, 120) || "Manual ledger",
    source: financeSources.find(value => value === (source.source ?? existing?.source)) ?? "manual",
    sourceReference: cleanText(source.sourceReference ?? source.externalId ?? existing?.sourceReference, 200) || null,
    ...(receipt ? { receipt } : {}),
    ...(invoiceMatch ? { invoiceMatch } : {}),
    ...project,
    ...(projectLinkRevision ? { projectLinkRevision } : {}),
    fingerprint: "",
    testMode: Boolean(source.testMode ?? existing?.testMode),
    reconciliationStatus: ["unreconciled", "matched", "reconciled"].includes(String(source.reconciliationStatus ?? existing?.reconciliationStatus))
      ? String(source.reconciliationStatus ?? existing?.reconciliationStatus) as ReconciliationStatus
      : "unreconciled",
    reconciledAt: cleanText(existing?.reconciledAt ?? source.reconciledAt, 80) || null,
    reconciledBy: cleanText(existing?.reconciledBy ?? source.reconciledBy, 120) || null,
    voidedAt: cleanText(existing?.voidedAt ?? source.voidedAt, 80) || null,
    voidedBy: cleanText(existing?.voidedBy ?? source.voidedBy, 120) || null,
    createdAt: cleanText(existing?.createdAt ?? source.createdAt, 80) || new Date().toISOString(),
    createdBy: cleanText(existing?.createdBy ?? source.createdBy ?? actor, 120) || "system",
  };
  transaction.fingerprint = transactionFingerprint(transaction);
  return transaction;
}

// Manual entry and file imports describe bookkeeping records. They cannot
// supply provider provenance, reconciliation, identity, or audit metadata.
// Keep normalizeTransaction's legacy read behavior separate from this boundary.
function newRecordedTransaction(value: unknown, source: "manual" | "file_import", tenantId: string, actor: string) {
  const entry = isRecord(value) ? value : {};
  return normalizeTransaction({
    date: entry.date,
    description: entry.description,
    amountMinor: entry.amountMinor,
    amount: entry.amount,
    currency: entry.currency,
    category: entry.category,
    account: entry.account,
    sourceReference: entry.sourceReference,
    externalId: entry.externalId,
    testMode: entry.testMode,
    source,
  }, tenantId, actor);
}

function documentWithChecksum(document: Omit<FinanceLedgerDocument, "checksum">): FinanceLedgerDocument {
  return { ...document, checksum: canonicalHash(document) };
}

export function financeLedgerRoot(override?: string) {
  return resolve(override || process.env.PHANTOMFORCE_FINANCE_LEDGER_DIR || defaultRoot);
}

function documentPath(tenantId: string, root?: string) {
  return resolve(financeLedgerRoot(root), `${safeTenantId(tenantId)}.json`);
}

function defaultDocument(tenantId: string, actor: string): FinanceLedgerDocument {
  const now = new Date().toISOString();
  return documentWithChecksum({
    schemaVersion: 1,
    tenantId: safeTenantId(tenantId),
    version: 1,
    transactions: [],
    importBatches: [],
    audit: [],
    updatedAt: now,
    updatedBy: actor,
  });
}

function hasVerifiedHistoryScope(row: unknown, tenantId: string, strictMatchedPayment: boolean) {
  if (!isRecord(row) || (row.tenantId !== undefined && row.tenantId !== tenantId)) return false;
  if (row.invoiceMatch === undefined) return true;
  const hasVerifiedScope = row.tenantId === tenantId && typeof row.id === "string" && Boolean(row.id)
    && Number.isSafeInteger(row.amountMinor) && typeof row.currency === "string" && /^[A-Z]{3}$/u.test(row.currency)
    && typeof row.date === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(row.date) && cleanDate(row.date) === row.date;
  return hasVerifiedScope && (!strictMatchedPayment || (
    Number(row.amountMinor) > 0 && Number(row.amountMinor) <= maxAmountMinor
    && typeof row.testMode === "boolean" && (row.voidedAt === null || (typeof row.voidedAt === "string" && Number.isFinite(Date.parse(row.voidedAt))))
  ));
}

function hasVerifiedExpenseFacts(row: Record<string, unknown>, tenantId: string) {
  return row.tenantId === tenantId && typeof row.id === "string" && Boolean(row.id.trim())
    && financeSources.some(source => source === row.source)
    && Number.isSafeInteger(row.amountMinor) && Number(row.amountMinor) !== 0
    && Math.abs(Number(row.amountMinor)) <= maxAmountMinor && typeof row.testMode === "boolean"
    && (row.voidedAt === null || (typeof row.voidedAt === "string" && Number.isFinite(Date.parse(row.voidedAt))))
    && typeof row.currency === "string" && /^[A-Z]{3}$/u.test(row.currency) && Boolean(recordedDate(row.date))
    && typeof row.description === "string" && Boolean(row.description.trim())
    && typeof row.category === "string" && Boolean(row.category.trim());
}

function hasVerifiedProjectExpense(row: unknown, tenantId: string) {
  if (!isRecord(row)) return false;
  if (row.projectId === undefined && row.projectTitle === undefined && row.clientContactId === undefined) return true;
  return hasVerifiedExpenseFacts(row, tenantId) && Number(row.amountMinor) < 0;
}

type LedgerReadOptions = {
  strictScope: boolean;
  strictMatchedPayment?: boolean;
  strictBillingMatches?: boolean;
  strictBillingSpending?: boolean;
  strictProjectEvidence?: boolean;
  projectLinkTransactionId?: string;
  strictExportReceipts?: boolean;
};

async function readDocument(tenantId: string, root?: string, options?: LedgerReadOptions): Promise<FinanceLedgerDocument | null> {
  try {
    const raw = JSON.parse(await readFile(documentPath(tenantId, root), "utf8")) as FinanceLedgerDocument;
    if (options?.strictScope && (raw.schemaVersion !== 1 || raw.tenantId !== tenantId || !Array.isArray(raw.transactions)
      || (options.strictMatchedPayment && raw.transactions.length > maxTransactions)
      || raw.transactions.some(row => !hasVerifiedHistoryScope(row, tenantId, options.strictMatchedPayment === true)))) {
      throw new Error("ledger_history_source_invalid");
    }
    if (options?.strictBillingMatches && raw.transactions.some(row => row.invoiceMatch !== undefined &&
      (cleanText(row.id, 90) !== row.id || /[\u0000-\u001f\u007f]/u.test(row.id) ||
        typeof row.category !== "string" || cleanText(row.category, 100) !== row.category))) {
      throw new Error("billing_match_evidence_invalid");
    }
    if (options?.strictBillingSpending) billingSpending(raw, tenantId);
    if (options?.strictProjectEvidence && (!Array.isArray(raw.transactions) || raw.transactions.length > maxTransactions
      || raw.transactions.some(row => !hasVerifiedProjectExpense(row, tenantId)))) {
      throw new Error("expense_project_evidence_invalid");
    }
    if (options?.strictExportReceipts && raw.transactions.some(row => {
      if (!isRecord(row) || row.testMode || row.voidedAt || row.receipt == null
        || (row.projectId === undefined && row.invoiceMatch === undefined)) return false;
      const receipt = readReceipt(row.receipt);
      return !receipt || (isRecord(row.receipt) && row.receipt.attachment != null && !receipt.attachment)
        || (receipt.attachment !== undefined && !z.string().uuid().safeParse(receipt.id).success);
    })) {
      throw new Error("receipt_attachment_unavailable");
    }
    if (options?.projectLinkTransactionId) {
      const selected = raw.transactions.filter(row => isRecord(row) && cleanText(row.id, 90) === options.projectLinkTransactionId);
      if (selected.length > 1 || selected.some(row => row.id !== options.projectLinkTransactionId
        || !hasVerifiedExpenseFacts(row, tenantId))) {
        throw new Error("expense_project_transaction_evidence_invalid");
      }
    }
    const authoritativeTenant = safeTenantId(raw.tenantId || tenantId);
    const invoiceMatchRequests = readInvoiceMatchRequests(raw.invoiceMatchRequests);
    const invoicePaymentRequests = invoicePaymentRequestsSchema.safeParse(raw.invoicePaymentRequests);
    if (!invoicePaymentRequests.success || (invoicePaymentRequests.data && (
      new Set(invoicePaymentRequests.data.map(row => row.keyHash)).size !== invoicePaymentRequests.data.length
      || new Set(invoicePaymentRequests.data.map(row => row.recorded.transactionId)).size !== invoicePaymentRequests.data.length
    ))) throw new Error("invoice_payment_history_invalid");
    const expenseRequests = expenseRequestsSchema.safeParse(raw.expenseRequests);
    if (!expenseRequests.success || (expenseRequests.data && (
      expenseRequests.data.length > maxTransactions
      || new Set(expenseRequests.data.map(row => row.keyHash)).size !== expenseRequests.data.length
      || new Set(expenseRequests.data.map(row => row.transactionId)).size !== expenseRequests.data.length
    ))) throw new Error("expense_request_history_invalid");
    const projectLinkRequests = projectLinkRequestsSchema.safeParse(raw.projectLinkRequests);
    if (!projectLinkRequests.success || (projectLinkRequests.data
      && new Set(projectLinkRequests.data.map(row => row.keyHash)).size !== projectLinkRequests.data.length)) {
      throw new Error("expense_project_link_history_invalid");
    }
    return documentWithChecksum({
      schemaVersion: 1,
      tenantId: authoritativeTenant,
      version: Number.isInteger(raw.version) && raw.version > 0 ? raw.version : 1,
      transactions: Array.isArray(raw.transactions)
        ? raw.transactions.map((transaction) => normalizeTransaction(transaction, authoritativeTenant, transaction.createdBy || "system", transaction)).filter((transaction): transaction is FinanceTransaction => Boolean(transaction))
        : [],
      importBatches: Array.isArray(raw.importBatches) ? raw.importBatches.slice(-250) : [],
      ...(invoiceMatchRequests ? { invoiceMatchRequests } : {}),
      ...(invoicePaymentRequests.data ? { invoicePaymentRequests: invoicePaymentRequests.data } : {}),
      ...(expenseRequests.data ? { expenseRequests: expenseRequests.data } : {}),
      ...(projectLinkRequests.data ? { projectLinkRequests: projectLinkRequests.data } : {}),
      audit: Array.isArray(raw.audit) ? raw.audit.slice(-500) : [],
      updatedAt: cleanText(raw.updatedAt, 80) || new Date().toISOString(),
      updatedBy: cleanText(raw.updatedBy, 120) || "system",
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function getFinanceLedger(tenantId: string, actor = "system", root?: string, options?: LedgerReadOptions) {
  return await readDocument(tenantId, root, options) ?? defaultDocument(tenantId, actor);
}

async function withTenantLock<T>(tenantId: string, operation: () => Promise<T>) {
  const key = safeTenantId(tenantId);
  const previous = locks.get(key) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(operation);
  locks.set(key, current);
  try {
    return await current;
  } finally {
    if (locks.get(key) === current) locks.delete(key);
  }
}

const billingSpendingRow = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,90}$/u),
  tenantId: z.string(),
  date: z.string().date(),
  currency: z.string().regex(/^[A-Z]{3}$/u),
  amountMinor: z.number().int().min(-maxAmountMinor).max(-1),
  description: expenseText(180).refine(Boolean),
  category: expenseText(100).refine(Boolean),
  source: z.enum(financeSources),
  testMode: z.literal(false),
  voidedAt: z.null(),
});
const nonSpendingCategory = /^(?:(?:(?:bank|internal|account) )?transfers?|owner draws?|loans?(?: (?:payments?|repayments?|principal|proceeds?))?)$/iu;

function billingSpending(raw: unknown, tenantId: string) {
  if (!isRecord(raw) || raw.schemaVersion !== 1 || raw.tenantId !== tenantId ||
      !Array.isArray(raw.transactions) || raw.transactions.length > maxTransactions) {
    throw new Error("billing_spending_evidence_invalid");
  }

  // Expense evidence does not depend on matching a payment to an invoice.
  // Verify the raw cash-out records before a legacy reader can fill defaults.
  const ids = new Set<string>();
  const spending: Pick<FinanceTransaction, "id" | "date" | "currency" | "amountMinor" | "description" | "category">[] = [];
  for (const row of raw.transactions) {
    if (!isRecord(row) || (row.tenantId !== undefined && row.tenantId !== tenantId) ||
        (typeof row.id === "string" && ids.has(row.id))) {
      throw new Error("billing_spending_evidence_invalid");
    }
    if (typeof row.id === "string") ids.add(row.id);
    if ((typeof row.amountMinor === "number" && Number.isSafeInteger(row.amountMinor) && row.amountMinor > 0) ||
        row.testMode === true || (typeof row.voidedAt === "string" && Number.isFinite(Date.parse(row.voidedAt)))) continue;
    if (typeof row.category === "string" && nonSpendingCategory.test(row.category.trim().replace(/[\s_-]+/gu, " "))) continue;

    const entry = billingSpendingRow.safeParse(row);
    if (!entry.success || entry.data.tenantId !== tenantId || row.invoiceMatch !== undefined ||
        cleanText(row.description, 180) !== row.description || cleanText(row.category, 100) !== row.category) {
      throw new Error("billing_spending_evidence_invalid");
    }
    const { id, date, currency, amountMinor, description, category } = entry.data;
    spending.push({ id, date, currency, amountMinor: -amountMinor, description, category });
  }
  return spending;
}

async function readBillingSpending(tenantId: string, root?: string) {
  try {
    return billingSpending(JSON.parse(await readFile(documentPath(tenantId, root), "utf8")), tenantId);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** Capture all billing evidence under the same lock order as invoice payment writes. */
export function readFinanceBillingEvidence(options: { tenantId: string; invoicesRoot?: string; ledgerRoot?: string }) {
  const { tenantId, invoicesRoot, ledgerRoot } = options;
  return withTenantLock(tenantId, () => withInvoiceStoreLock(tenantId, () => Promise.allSettled([
    getInvoiceDocument(tenantId, "system", invoicesRoot, { strictScope: true, strictBillingEvidence: true }),
    getFinanceLedger(tenantId, "system", ledgerRoot, { strictScope: true, strictMatchedPayment: true, strictBillingMatches: true }),
    readBillingSpending(tenantId, ledgerRoot),
  ])));
}

/** Hold the same finance locks as new evidence while saving a changed project client. */
export async function withProjectClientFinanceLock<T>(options: {
  tenantId: string;
  actor: string;
  ledgerRoot?: string;
  invoicesRoot?: string;
}, save: (verify: (projectId: string, clientContactId: string | null) => Promise<void>) => Promise<T>) {
  const { tenantId, actor, ledgerRoot, invoicesRoot } = options;
  return withTenantLock(tenantId, () => withInvoiceStoreLock(tenantId, () => save(async (projectId, clientContactId) => {
    const strictRead = { strictScope: true, strictProjectEvidence: true };
    const clientIds = await Promise.all([
      getInvoiceDocument(tenantId, actor, invoicesRoot, strictRead).then(document => document.invoices
        .filter(row => row.projectId === projectId && row.status !== "void")
        .map(row => row.clientContactId)),
      getFinanceLedger(tenantId, actor, ledgerRoot, strictRead).then(document => document.transactions
        .filter(row => row.projectId === projectId && row.amountMinor < 0 && !row.testMode && !row.voidedAt)
        .map(row => row.clientContactId)),
    ]).catch(() => {
      throw businessError("PROJECT_CLIENT_FINANCE_UNAVAILABLE", "Saved project financial records could not be verified. Try again before changing the client.", 503);
    });
    if (clientIds.flat().some(clientId => clientId && clientId !== clientContactId)) {
      throw businessError("PROJECT_CLIENT_FINANCE_CONFLICT", "The selected client differs from the client on linked invoices or expenses. Review the project finances before changing the client.", 409);
    }
  })));
}

function audit(document: FinanceLedgerDocument, actor: string, transactionId: string | null,
  eventType: FinanceAuditEntry["eventType"], summary: string, invoiceMatch?: FinanceInvoiceMatch,
  projectChange?: Pick<FinanceAuditEntry, "previousProjectId" | "projectId" | "previousClientContactId" | "clientContactId">) {
  document.audit.push({
    id: randomUUID(),
    tenantId: document.tenantId,
    actor,
    transactionId,
    eventType,
    ...(invoiceMatch ? { invoiceMatchId: invoiceMatch.id, invoiceId: invoiceMatch.invoiceId } : {}),
    ...projectChange,
    summary: summary.slice(0, 240),
    createdAt: new Date().toISOString(),
  });
}

async function persistFinanceLedger(current: FinanceLedgerDocument, actor: string, root?: string) {
  // Truncating a ledger with recorded expenses can sever a receipt or replay acknowledgement.
  if (current.transactions.length > maxTransactions && (current.expenseRequests?.length || current.projectLinkRequests?.length)) {
    throw new FinanceExpenseError("EXPENSE_LEDGER_CAPACITY", 409, "The saved ledger has reached its transaction capacity.");
  }
  const document = documentWithChecksum({
    schemaVersion: 1,
    tenantId: current.tenantId,
    version: current.version + 1,
    transactions: current.transactions.slice(0, maxTransactions),
    importBatches: current.importBatches.slice(-250),
    ...(current.invoiceMatchRequests ? { invoiceMatchRequests: current.invoiceMatchRequests.slice(-maxInvoiceMatchRequests) } : {}),
    ...(current.invoicePaymentRequests ? { invoicePaymentRequests: current.invoicePaymentRequests } : {}),
    ...(current.expenseRequests ? { expenseRequests: current.expenseRequests } : {}),
    ...(current.projectLinkRequests ? { projectLinkRequests: current.projectLinkRequests } : {}),
    audit: current.audit.slice(-500),
    updatedAt: new Date().toISOString(),
    updatedBy: actor,
  });
  const path = documentPath(document.tenantId, root);
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  await rename(temporary, path);
  return { path, document };
}

async function mutate<T>(tenantId: string, actor: string, operation: (document: FinanceLedgerDocument) => T | Promise<T>, root?: string, unchanged?: (result: T) => boolean) {
  return withTenantLock(tenantId, async () => {
    const current = await getFinanceLedger(tenantId, actor, root);
    const result = await operation(current);
    if (unchanged?.(result)) return { path: documentPath(current.tenantId, root), document: current, result };
    return { ...await persistFinanceLedger(current, actor, root), result };
  });
}

export async function addFinanceTransaction(options: { tenantId: string; actor: string; transaction: unknown; root?: string }) {
  return mutate(options.tenantId, options.actor, (document) => {
    const transaction = newRecordedTransaction(options.transaction, "manual", document.tenantId, options.actor);
    if (!transaction) throw new Error("transaction_amount_required");
    const existing = document.transactions.find((candidate) => candidate.fingerprint === transaction.fingerprint);
    if (existing) return { transaction: existing, created: false, duplicate: true };
    document.transactions.unshift(transaction);
    audit(document, options.actor, transaction.id, "transaction_created", `Recorded ${transaction.description}`);
    return { transaction, created: true, duplicate: false };
  }, options.root);
}

async function resolveExpenseProject(tenantId: string, projectId: string, root?: string) {
  const projects = (await listBusinessRecords(tenantId, root))
    .filter(row => row.id === projectId && row.kind === "project" && row.tenantId === tenantId);
  if (projects.length !== 1) {
    throw new FinanceExpenseError("EXPENSE_PROJECT_NOT_FOUND", 404, "Choose a saved project in this workspace.");
  }
  const [project] = projects;
  return savedExpenseProject.parse({
    projectId: project.id, projectTitle: project.title,
    ...(project.clientContactId ? { clientContactId: project.clientContactId } : {}),
  });
}

/** Change the project evidence attached to an already recorded expense. */
export async function setFinanceExpenseProject(options: {
  tenantId: string;
  actor: string;
  transactionId: string;
  input: unknown;
  root?: string;
  projectRoot?: string;
  asOf?: Date;
}) {
  const { tenantId, actor, transactionId, root, projectRoot } = options;
  const parsed = expenseProjectLinkInputSchema.safeParse(options.input);
  if (!parsed.success || !transactionId || cleanText(transactionId, 90) !== transactionId) {
    throw new FinanceExpenseError("EXPENSE_PROJECT_LINK_INVALID", 400, "Check the saved expense and project details.");
  }
  const input = parsed.data;
  if (tenantId !== CHICAGOSHOTS_TENANT_ID || input.tenant_id !== tenantId) {
    throw new FinanceExpenseError("EXPENSE_PROJECT_LINK_SCOPE", 403, "Manage expense links in the selected ChicagoShots workspace.");
  }
  const keyHash = canonicalHash(["expense-project-link-key-v1", input.request_id]);
  const requestHash = canonicalHash(["expense-project-link-v1", transactionId, input.project_id, input.expected_link_revision]);

  return withTenantLock(tenantId, async () => {
    const current = await getFinanceLedger(tenantId, actor, root, {
      strictScope: true, strictProjectEvidence: true, projectLinkTransactionId: transactionId,
    });
    const transaction = current.transactions.find(row => row.id === transactionId);
    if (!transaction || transaction.tenantId !== tenantId) {
      throw new FinanceExpenseError("EXPENSE_TRANSACTION_NOT_FOUND", 404, "Saved expense not found.");
    }
    const prior = current.projectLinkRequests?.find(row => row.keyHash === keyHash);
    if (prior) {
      if (prior.requestHash !== requestHash || prior.transactionId !== transactionId) {
        throw new FinanceExpenseError("EXPENSE_PROJECT_LINK_RETRY_CONFLICT", 409, "This request already records a different project link.");
      }
      return { transactionId, projectId: prior.projectId, revision: prior.revision, replayed: true, document: current };
    }
    const previousProjectId = transaction.projectId ?? null;
    const previousRevision = transaction.projectLinkRevision ?? null;
    if (input.expected_link_revision !== previousRevision) {
      throw new FinanceExpenseError("EXPENSE_PROJECT_LINK_CONFLICT", 409, "The project link changed. Refresh Accounting before editing again.");
    }
    if (transaction.amountMinor >= 0 || transaction.testMode || transaction.voidedAt || transaction.invoiceMatch
      || (input.project_id !== null && !isProjectExpenseCategory(transaction.category))) {
      throw new FinanceExpenseError("EXPENSE_PROJECT_LINK_INELIGIBLE", 409, "Choose a saved expense that belongs to a project.");
    }
    if (input.project_id !== null && transaction.date > chicagoDate(options.asOf ?? new Date())) {
      throw new FinanceExpenseError("EXPENSE_PROJECT_LINK_INELIGIBLE", 409, "Choose an expense dated today or earlier in Chicago.");
    }
    if ((current.projectLinkRequests?.length ?? 0) >= maxProjectLinkRequests) {
      throw new FinanceExpenseError("EXPENSE_PROJECT_LINK_CAPACITY", 409, "The saved ledger has reached its project link capacity.");
    }
    const project = input.project_id ? await resolveExpenseProject(tenantId, input.project_id, projectRoot) : null;
    const projectChanged = previousProjectId !== input.project_id;
    const repairNeeded = Boolean(project && (
      transaction.projectTitle !== project.projectTitle ||
      (project.clientContactId && transaction.clientContactId !== project.clientContactId)
    ));
    const changed = projectChanged || repairNeeded;
    const revision = changed ? randomUUID() : previousRevision;
    const previousClientContactId = transaction.clientContactId ?? null;
    if (changed && revision) {
      if (projectChanged) {
        delete transaction.projectId;
        delete transaction.projectTitle;
        delete transaction.clientContactId;
        if (project) Object.assign(transaction, project);
      } else if (project) {
        transaction.projectTitle = project.projectTitle;
        if (project.clientContactId) transaction.clientContactId = project.clientContactId;
      }
      transaction.projectLinkRevision = revision;
      const summary = input.project_id === null ? "Removed project from recorded expense."
        : projectChanged ? "Linked recorded expense to project."
          : "Reconciled recorded expense to its saved project and client.";
      audit(current, actor, transactionId, "transaction_project_link_changed", summary, undefined,
        { previousProjectId, projectId: input.project_id,
          previousClientContactId,
          clientContactId: project?.clientContactId ?? transaction.clientContactId ?? null });
    }
    (current.projectLinkRequests ??= []).push({ keyHash, requestHash, transactionId, projectId: input.project_id, revision });
    const { document } = await persistFinanceLedger(current, actor, root);
    return { transactionId, projectId: input.project_id, revision, replayed: false, document };
  });
}

/** Record an already incurred expense and its supporting receipt in one ledger write. */
export async function recordFinanceExpense(options: {
  tenantId: string;
  actor: string;
  input: unknown;
  root?: string;
  projectRoot?: string;
  asOf?: Date;
}) {
  const { tenantId, actor, root, projectRoot } = options;
  const parsed = recordExpenseInputSchema.safeParse(options.input);
  if (!parsed.success) throw new FinanceExpenseError("EXPENSE_INPUT_INVALID", 400, "Check the expense amount, date, and details.");
  const input = parsed.data;
  if (input.tenant_id !== tenantId || safeTenantId(tenantId) !== tenantId) {
    throw new FinanceExpenseError("EXPENSE_SCOPE", 403, "Record the expense in its own workspace.");
  }
  let attachment: ReturnType<typeof prepareReceiptAttachment> | undefined;
  if (input.attachment) {
    try {
      attachment = prepareReceiptAttachment(input.attachment);
    } catch (error) {
      if (error instanceof Error && error.message === "receipt_attachment_too_large") {
        throw new FinanceExpenseError("EXPENSE_ATTACHMENT_TOO_LARGE", 413, "Receipt files must be 5 MiB or smaller.");
      }
      throw new FinanceExpenseError("EXPENSE_ATTACHMENT_INVALID", 400, "Attach a valid PDF, JPEG, PNG, or WebP file with its matching filename extension.");
    }
  }
  const description = cleanText(input.description, 180);
  const category = cleanText(input.category, 100);
  const account = cleanText(input.account, 120) || "Manual ledger";
  const reference = cleanText(input.receipt_reference, 200) || cleanText(attachment?.metadata.fileName, 200);
  const keyHash = canonicalHash(["record-expense-key-v1", input.request_id]);
  const requestHash = canonicalHash(["record-expense-v1", input.spent_on, input.amount_minor, input.currency,
    description, category, account, input.project_id ?? null, reference, attachment?.metadata ?? null]);

  return withTenantLock(tenantId, async () => {
    const current = await getFinanceLedger(tenantId, actor, root, { strictScope: true });
    const previous = current.expenseRequests?.find(row => row.keyHash === keyHash);
    if (previous) {
      if (previous.requestHash !== requestHash) {
        throw new FinanceExpenseError("EXPENSE_RETRY_CONFLICT", 409, "This request already records a different expense.");
      }
      const recorded = current.transactions.filter(row => row.id === previous.transactionId);
      if (recorded.length !== 1 || recorded[0].tenantId !== tenantId || recorded[0].amountMinor >= 0 || recorded[0].testMode) {
        throw new FinanceExpenseError("EXPENSE_RECORD_UNAVAILABLE", 503, "The original expense could not be verified.");
      }
      return { document: current, transactionId: previous.transactionId, replayed: true };
    }
    if (input.spent_on > chicagoDate(options.asOf ?? new Date())) {
      throw new FinanceExpenseError("EXPENSE_DATE_FUTURE", 400, "Choose today or an earlier expense date in Chicago.");
    }
    if (current.transactions.length >= maxTransactions || (current.expenseRequests?.length ?? 0) >= maxTransactions) {
      throw new FinanceExpenseError("EXPENSE_LEDGER_CAPACITY", 409, "The saved ledger has reached its transaction capacity.");
    }
    if (input.project_id && !isProjectExpenseCategory(category)) {
      throw new FinanceExpenseError("EXPENSE_PROJECT_LINK_INELIGIBLE", 409, "Choose an expense category to link this record to a project.");
    }
    const projectLink = input.project_id ? await resolveExpenseProject(tenantId, input.project_id, projectRoot) : undefined;
    const transaction = newRecordedTransaction({
      date: input.spent_on, description, amountMinor: -input.amount_minor, currency: input.currency, category, account,
      sourceReference: `expense:${randomUUID()}`,
    }, "manual", tenantId, actor);
    if (!transaction) throw new FinanceExpenseError("EXPENSE_INPUT_INVALID", 400, "Check the expense amount.");
    Object.assign(transaction, projectLink);
    if (attachment) await writeReceiptAttachmentFile(financeLedgerRoot(root), tenantId, attachment);
    if (reference) transaction.receipt = { id: randomUUID(), reference, url: null, savedAt: new Date().toISOString(), savedBy: actor,
      ...(attachment ? { attachment: attachment.metadata } : {}) };
    current.transactions.unshift(transaction);
    (current.expenseRequests ??= []).push({ keyHash, requestHash, transactionId: transaction.id });
    audit(current, actor, transaction.id, "transaction_created", "Recorded an expense.");
    if (transaction.receipt) audit(current, actor, transaction.id, "transaction_receipt_saved", "Saved supporting expense receipt.");
    const { document } = await persistFinanceLedger(current, actor, root);
    return { document, transactionId: transaction.id, replayed: false };
  });
}

export async function importFinanceTransactions(options: {
  tenantId: string;
  actor: string;
  idempotencyKey: string;
  sourceName: string;
  transactions: unknown[];
  root?: string;
}) {
  return mutate(options.tenantId, options.actor, (document) => {
    const key = cleanText(options.idempotencyKey, 180);
    if (!key) throw new Error("import_idempotency_key_required");
    const previous = document.importBatches.find((batch) => batch.idempotencyKey === key);
    if (previous) return previous;
    const known = new Set(document.transactions.map((transaction) => transaction.fingerprint));
    const transactionIds: string[] = [];
    let duplicates = 0;
    options.transactions.slice(0, 5_000).forEach((raw) => {
      const normalized = newRecordedTransaction(raw, "file_import", document.tenantId, options.actor);
      if (!normalized) return;
      if (known.has(normalized.fingerprint)) {
        duplicates += 1;
        return;
      }
      known.add(normalized.fingerprint);
      document.transactions.push(normalized);
      transactionIds.push(normalized.id);
    });
    const batch: FinanceImportBatch = {
      id: randomUUID(),
      tenantId: document.tenantId,
      idempotencyKey: key,
      sourceName: cleanText(options.sourceName, 160) || "Imported file",
      received: options.transactions.length,
      created: transactionIds.length,
      duplicates,
      transactionIds,
      createdAt: new Date().toISOString(),
      createdBy: options.actor,
    };
    document.importBatches.push(batch);
    audit(document, options.actor, null, "transactions_imported", `Imported ${batch.created} transactions from ${batch.sourceName}; ${batch.duplicates} duplicates skipped`);
    return batch;
  }, options.root);
}

export async function reconcileFinanceTransaction(options: { tenantId: string; actor: string; transactionId: string; status: ReconciliationStatus; root?: string }) {
  return mutate(options.tenantId, options.actor, (document) => {
    const transaction = document.transactions.find((candidate) => candidate.id === options.transactionId && !candidate.voidedAt);
    if (!transaction) throw new Error("transaction_not_found");
    transaction.reconciliationStatus = options.status;
    transaction.reconciledAt = options.status === "reconciled" ? new Date().toISOString() : null;
    transaction.reconciledBy = options.status === "reconciled" ? options.actor : null;
    audit(document, options.actor, transaction.id, "transaction_reconciled", `Set reconciliation to ${options.status} for ${transaction.description}`);
    return transaction;
  }, options.root);
}

/** Replace receipt details after verifying the prepared file and current ledger receipt. */
export async function saveFinanceReceiptReference(options: {
  tenantId: string;
  actor: string;
  transactionId: string;
  expectedReceiptId: string | null;
  reference: string;
  url: string | null;
  attachment?: ReceiptAttachmentInput | null;
  root?: string;
}) {
  const reference = cleanText(options.reference, 200);
  if (!reference || options.reference.length > 200 || /[\u0000-\u001f\u007f]/u.test(options.reference)) throw new Error("invalid_receipt_reference");
  const url = receiptUrl(options.url);
  const replacement = options.attachment ? prepareReceiptAttachment(options.attachment) : undefined;
  return mutate(options.tenantId, options.actor, async (document) => {
    if (document.tenantId !== options.tenantId) throw new Error("ledger_tenant_mismatch");
    const transaction = document.transactions.find(row => row.id === options.transactionId && !row.voidedAt && !row.testMode);
    if (!transaction) throw new Error("transaction_not_found");
    const receipt = transaction.receipt;
    const attachment = options.attachment === undefined ? receipt?.attachment : replacement?.metadata;
    const unchanged = receipt?.reference === reference && receipt.url === url && sameReceiptAttachment(receipt.attachment, attachment);
    if (!unchanged && (receipt?.id ?? null) !== options.expectedReceiptId) throw new Error("receipt_conflict");
    if (replacement) await writeReceiptAttachmentFile(financeLedgerRoot(options.root), document.tenantId, replacement);
    if (unchanged) return { receipt, changed: false };
    const saved = { id: randomUUID(), reference, url, savedAt: new Date().toISOString(), savedBy: options.actor,
      ...(attachment ? { attachment } : {}) };
    transaction.receipt = saved;
    const summary = replacement ? "Saved supporting receipt file." : receipt?.attachment && !attachment
      ? "Removed supporting receipt file." : "Saved supporting receipt reference.";
    audit(document, options.actor, transaction.id, "transaction_receipt_saved", summary);
    return { receipt: saved, changed: true };
  }, options.root, result => !result.changed);
}

export async function getCurrentFinanceReceiptFile(options: {
  tenantId: string;
  transactionId: string;
  receiptId: string;
  root?: string;
}) {
  return withTenantLock(options.tenantId, async () => {
    const ledger = await getFinanceLedger(options.tenantId, "system", options.root, { strictScope: true });
    if (ledger.tenantId !== options.tenantId) throw new Error("ledger_tenant_mismatch");
    const transaction = ledger.transactions.find(row => row.id === options.transactionId && !row.voidedAt && !row.testMode);
    const receipt = transaction?.receipt;
    if (!receipt?.attachment || receipt.id !== options.receiptId) throw new Error("receipt_attachment_not_found");
    const bytes = await readReceiptAttachmentFile(financeLedgerRoot(options.root), ledger.tenantId, receipt.attachment);
    return { attachment: receipt.attachment, bytes };
  });
}

export function isSavedCustomerPayment(transaction: FinanceTransaction) {
  return !transaction.voidedAt && !transaction.testMode && Number.isSafeInteger(transaction.amountMinor) && transaction.amountMinor > 0
    && customerPaymentCategories.has(transaction.category);
}

function verifiedInvoiceAllocation(ledger: FinanceLedgerDocument, invoice: Invoice) {
  const matched = ledger.transactions.filter(row => row.invoiceMatch?.invoiceId === invoice.id && !row.voidedAt && !row.testMode);
  if (ledger.tenantId !== invoice.tenantId || new Set(matched.map(row => row.id)).size !== matched.length
    || matched.some(row => row.tenantId !== invoice.tenantId || !isSavedCustomerPayment(row) || row.currency !== invoice.currency)) return null;
  return { count: matched.length, totalMinor: matched.reduce((total, row) => total + row.amountMinor, 0) };
}

/** Keep match and invoice edit checks on the same ledger-to-invoice lock order. */
export async function editFinanceInvoiceDraft(options: Parameters<typeof editInvoiceDraftRecord>[0] & { ledgerRoot?: string }) {
  return withTenantLock(options.tenantId, () => editInvoiceDraftRecord(options, async (invoice, candidate) => {
    let ledger;
    try {
      ledger = await getFinanceLedger(options.tenantId, options.actor, options.ledgerRoot, { strictScope: true, strictMatchedPayment: true });
    } catch {
      throw new InvoiceStoreError("INVOICE_DRAFT_PAYMENTS_UNAVAILABLE", 503, "Saved matched payments could not be verified.");
    }
    const matched = verifiedInvoiceAllocation(ledger, invoice);
    if (!matched) {
      throw new InvoiceStoreError("INVOICE_DRAFT_PAYMENTS_UNAVAILABLE", 503, "Saved matched payments could not be verified.");
    }
    if (matched.count && candidate.currency !== invoice.currency) {
      throw new InvoiceStoreError("INVOICE_DRAFT_CURRENCY_CONFLICT", 409, "Keep the currency of the matched payments.");
    }
    if (matched.count && candidate.totalMinor < matched.totalMinor) {
      throw new InvoiceStoreError("INVOICE_DRAFT_MATCHED_TOTAL_CONFLICT", 409, "The total cannot be lower than the matched payments.");
    }
  }));
}

/** Keep both locks held until the void is stored. An exact replay needs only the saved void receipt. */
export async function voidFinanceInvoice(options: Parameters<typeof recordInvoiceVoided>[0] & { ledgerRoot?: string }) {
  return withTenantLock(options.tenantId, () => recordInvoiceVoided(options, async invoice => {
    let ledger;
    try {
      ledger = await getFinanceLedger(options.tenantId, options.actor, options.ledgerRoot, {
        strictScope: true, strictMatchedPayment: true,
      });
    } catch {
      throw new InvoiceStoreError("INVOICE_VOID_AUTHORITY_UNAVAILABLE", 503, "Saved matched payments could not be verified.");
    }
    const allocation = verifiedInvoiceAllocation(ledger, invoice);
    if (!allocation) {
      throw new InvoiceStoreError("INVOICE_VOID_AUTHORITY_UNAVAILABLE", 503, "Saved matched payments could not be verified.");
    }
    if (allocation.count > 0) {
      throw new InvoiceStoreError("INVOICE_VOID_MATCHED_PAYMENTS", 409, "This invoice has matched payments. Review them before voiding.");
    }
  }));
}

/** Record money already received, its invoice match and receipt as one ledger write. */
export async function recordReceivedInvoicePayment(options: {
  tenantId: string;
  invoiceId: string;
  actor: string;
  input: unknown;
  root?: string;
  invoiceRoot?: string;
  asOf?: Date;
}) {
  const { tenantId, invoiceId, actor, root, invoiceRoot } = options;
  const parsed = invoicePaymentInputSchema.safeParse(options.input);
  if (!parsed.success) throw new InvoiceStoreError("INVOICE_PAYMENT_INPUT_INVALID", 400, "Check the payment date, amount, and receipt details.");
  const input = parsed.data;
  if (input.tenant_id !== tenantId) throw new InvoiceStoreError("INVOICE_PAYMENT_SCOPE", 403, "Record the payment in its own workspace.");
  let attachment: ReturnType<typeof prepareReceiptAttachment> | undefined;
  if (input.attachment) {
    try {
      attachment = prepareReceiptAttachment(input.attachment);
    } catch (error) {
      if (error instanceof Error && error.message === "receipt_attachment_too_large") {
        throw new InvoiceStoreError("INVOICE_PAYMENT_ATTACHMENT_TOO_LARGE", 413, "Receipt files must be 5 MiB or smaller.");
      }
      throw new InvoiceStoreError("INVOICE_PAYMENT_ATTACHMENT_INVALID", 400, "Attach a valid PDF, JPEG, PNG, or WebP file with its matching filename extension.");
    }
  }
  const account = cleanText(input.account, 120) || "Manual ledger";
  const reference = cleanText(input.receipt_reference, 200) || cleanText(attachment?.metadata.fileName, 200);
  const keyHash = canonicalHash(["received-invoice-payment-key-v1", input.request_id]);
  const requestHash = canonicalHash(["received-invoice-payment-v1", invoiceId, input.expected_updated_at,
    input.amount_minor, input.received_on, account, reference, attachment?.metadata ?? null]);

  return withTenantLock(tenantId, async () => {
    let current;
    try {
      current = await getFinanceLedger(tenantId, actor, root, { strictScope: true, strictMatchedPayment: true });
    } catch {
      throw new InvoiceStoreError("INVOICE_PAYMENT_AUTHORITY_UNAVAILABLE", 503, "Saved payments could not be verified.");
    }
    if (current.tenantId !== tenantId) throw new InvoiceStoreError("INVOICE_PAYMENT_AUTHORITY_UNAVAILABLE", 503, "Saved payments could not be verified.");
    const previous = current.invoicePaymentRequests?.find(row => row.keyHash === keyHash);
    if (previous) {
      if (previous.requestHash !== requestHash) {
        throw new InvoiceStoreError("INVOICE_PAYMENT_RETRY_CONFLICT", 409, "This request already records a different payment.");
      }
      const rows = current.transactions.filter(row => row.id === previous.recorded.transactionId);
      if (rows.length !== 1) throw new InvoiceStoreError("INVOICE_PAYMENT_RECORD_UNAVAILABLE", 503, "The original payment could not be verified.");
      return { path: documentPath(tenantId, root), document: current,
        result: { transaction: rows[0], recorded: previous.recorded, replayed: true } };
    }
    const asOf = options.asOf ?? new Date();
    if (input.received_on > chicagoDate(asOf)) {
      throw new InvoiceStoreError("INVOICE_PAYMENT_DATE_FUTURE", 400, "Choose today or an earlier received date in Chicago.");
    }
    return withInvoiceDocumentLock(tenantId, actor, invoiceRoot, async invoices => {
      const invoice = invoices.invoices.find(row => row.id === invoiceId && row.tenantId === tenantId);
      if (!invoice) throw new InvoiceStoreError("INVOICE_NOT_FOUND", 404, "Saved invoice not found.");
      if (invoice.updatedAt !== input.expected_updated_at) {
        throw new InvoiceStoreError("INVOICE_PAYMENT_STALE", 409, "The invoice changed. Refresh it before recording payment.");
      }
      if (invoice.status === "void" || invoice.totalMinor <= 0) {
        throw new InvoiceStoreError("INVOICE_PAYMENT_INELIGIBLE", 409, "Choose a non-void saved invoice with a positive total.");
      }
      const matched = verifiedInvoiceAllocation(current, invoice);
      if (!matched) throw new InvoiceStoreError("INVOICE_PAYMENT_AUTHORITY_UNAVAILABLE", 503, "Saved matched payments could not be verified.");
      if (input.amount_minor > invoice.totalMinor - matched.totalMinor) {
        throw new InvoiceStoreError("INVOICE_PAYMENT_EXCEEDS_BALANCE", 409, "This payment exceeds the remaining invoice balance.");
      }
      if (current.transactions.length >= maxTransactions) {
        throw new InvoiceStoreError("INVOICE_PAYMENT_LEDGER_CAPACITY", 409, "The saved ledger has reached its transaction capacity.");
      }
      const transaction = newRecordedTransaction({
        date: input.received_on, description: `Payment for ${invoice.number}`, amountMinor: input.amount_minor,
        currency: invoice.currency, category: "Service income", account,
      }, "manual", tenantId, actor);
      if (!transaction) throw new InvoiceStoreError("INVOICE_PAYMENT_INPUT_INVALID", 400, "Check the payment amount.");
      if (attachment) await writeReceiptAttachmentFile(financeLedgerRoot(root), tenantId, attachment);
      const now = new Date().toISOString();
      const match = { id: randomUUID(), invoiceId, matchedAt: now, matchedBy: actor };
      transaction.invoiceMatch = match;
      if (reference) transaction.receipt = { id: randomUUID(), reference, url: null, savedAt: now, savedBy: actor,
        ...(attachment ? { attachment: attachment.metadata } : {}) };
      current.transactions.unshift(transaction);
      const recorded = { transactionId: transaction.id, invoiceId, matchId: match.id };
      (current.invoicePaymentRequests ??= []).push({ keyHash, requestHash, recorded });
      audit(current, actor, transaction.id, "transaction_created", "Recorded an already received invoice payment.");
      audit(current, actor, transaction.id, "transaction_invoice_matched", "Matched recorded payment to invoice.", match);
      if (transaction.receipt) audit(current, actor, transaction.id, "transaction_receipt_saved", "Saved supporting payment receipt.");
      const saved = await persistFinanceLedger(current, actor, root);
      return { ...saved, result: { transaction, recorded, replayed: false } };
    });
  });
}

/** Match a whole recorded payment using the authoritative invoice balance. */
export async function setFinanceInvoiceMatch(options: {
  tenantId: string;
  actor: string;
  transactionId: string;
  invoiceId: string | null;
  expectedMatchId: string | null;
  requestId?: string;
  root?: string;
  invoiceRoot?: string;
}) {
  const { tenantId, actor, transactionId, invoiceId, expectedMatchId, requestId } = options;
  if (requestId !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/u.test(requestId)) throw new Error("invoice_match_request_invalid");
  const keyHash = requestId === undefined ? undefined : canonicalHash(requestId);
  const requestHash = canonicalHash({ transactionId, invoiceId, expectedMatchId });
  return mutate(tenantId, actor, async (document) => {
    if (document.tenantId !== tenantId) throw new Error("ledger_tenant_mismatch");
    const transaction = document.transactions.find(row => row.id === transactionId);
    if (!transaction) throw new Error("transaction_not_found");
    const previousRequest = document.invoiceMatchRequests?.find(entry => entry.keyHash === keyHash);
    if (previousRequest) {
      if (previousRequest.requestHash !== requestHash) throw new Error("invoice_match_request_conflict");
      return { match: previousRequest.match, changed: false, replayed: true };
    }
    const current = transaction.invoiceMatch;
    let match: FinanceInvoiceMatch | null;
    if (invoiceId === null) {
      if (!keyHash && !current && expectedMatchId && document.audit.some(entry =>
        entry.eventType === "transaction_invoice_unmatched" && entry.transactionId === transactionId && entry.invoiceMatchId === expectedMatchId
      )) return { match: null, changed: false, replayed: true };
      if (!current || current.id !== expectedMatchId) throw new Error("invoice_match_conflict");
      delete transaction.invoiceMatch;
      audit(document, actor, transactionId, "transaction_invoice_unmatched", "Removed invoice match from recorded payment.", current);
      match = null;
    } else {
      if (!keyHash && current?.invoiceId === invoiceId && (expectedMatchId === null || current.id === expectedMatchId)) {
        return { match: current, changed: false, replayed: true };
      }
      if (current || expectedMatchId !== null) throw new Error("invoice_match_conflict");
      if (!isSavedCustomerPayment(transaction)) throw new Error("invoice_payment_ineligible");
      const invoices = await getInvoiceDocument(tenantId, actor, options.invoiceRoot);
      const invoice = invoices.invoices.find(row => row.id === invoiceId && row.tenantId === tenantId);
      if (!invoice) throw new Error("invoice_not_found");
      if (invoice.status === "void" || invoice.totalMinor <= 0) throw new Error("invoice_ineligible");
      if (transaction.currency !== invoice.currency) throw new Error("invoice_currency_mismatch");
      const allocated = document.transactions
        .filter(row => row.invoiceMatch?.invoiceId === invoice.id && isSavedCustomerPayment(row) && row.currency === invoice.currency)
        .reduce((sum, row) => sum + row.amountMinor, 0);
      if (transaction.amountMinor > invoice.totalMinor - allocated) throw new Error("invoice_payment_exceeds_balance");

      match = { id: randomUUID(), invoiceId: invoice.id, matchedAt: new Date().toISOString(), matchedBy: actor };
      transaction.invoiceMatch = match;
      audit(document, actor, transactionId, "transaction_invoice_matched", "Matched recorded payment to invoice.", match);
    }
    if (keyHash) (document.invoiceMatchRequests ??= []).push({ keyHash, requestHash, match });
    return { match, changed: true, replayed: false };
  }, options.root, result => !result.changed);
}

export async function voidFinanceTransaction(options: { tenantId: string; actor: string; transactionId: string; root?: string }) {
  return mutate(options.tenantId, options.actor, (document) => {
    const transaction = document.transactions.find((candidate) => candidate.id === options.transactionId);
    if (!transaction) throw new Error("transaction_not_found");
    if (!transaction.voidedAt) {
      transaction.voidedAt = new Date().toISOString();
      transaction.voidedBy = options.actor;
      audit(document, options.actor, transaction.id, "transaction_voided", `Voided ${transaction.description}`);
    }
    return transaction;
  }, options.root);
}

export function financeLedgerSummary(document: FinanceLedgerDocument) {
  const actual = document.transactions.filter((transaction) => !transaction.voidedAt && !transaction.testMode);
  if (actual.length === 0) {
    return {
      hasData: false,
      currency: null,
      cashInMinor: null,
      cashOutMinor: null,
      netMinor: null,
      transactionCount: 0,
      testTransactionCount: document.transactions.filter((transaction) => !transaction.voidedAt && transaction.testMode).length,
      unreconciledCount: 0,
    };
  }
  const currencies = [...new Set(actual.map((transaction) => transaction.currency))];
  const currency = currencies.length === 1 ? currencies[0] : null;
  const cashInMinor = actual.filter((transaction) => transaction.amountMinor > 0).reduce((sum, transaction) => sum + transaction.amountMinor, 0);
  const cashOutMinor = actual.filter((transaction) => transaction.amountMinor < 0).reduce((sum, transaction) => sum + Math.abs(transaction.amountMinor), 0);
  return {
    hasData: true,
    currency,
    cashInMinor: currency ? cashInMinor : null,
    cashOutMinor: currency ? cashOutMinor : null,
    netMinor: currency ? cashInMinor - cashOutMinor : null,
    transactionCount: actual.length,
    testTransactionCount: document.transactions.filter((transaction) => !transaction.voidedAt && transaction.testMode).length,
    unreconciledCount: actual.filter((transaction) => transaction.reconciliationStatus !== "reconciled").length,
  };
}

export function publicFinanceLedger(document: FinanceLedgerDocument) {
  return structuredClone({
    schemaVersion: document.schemaVersion,
    tenantId: document.tenantId,
    version: document.version,
    transactions: document.transactions,
    importBatches: document.importBatches.slice(-25),
    audit: document.audit.slice(-50),
    summary: financeLedgerSummary(document),
    updatedAt: document.updatedAt,
    updatedBy: document.updatedBy,
    checksum: document.checksum,
  });
}
