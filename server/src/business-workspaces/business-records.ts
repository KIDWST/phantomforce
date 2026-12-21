import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { lstatSync, readFileSync, renameSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { chicagoDate, recordedDate } from "../finance/recorded-business-date.js";
import { CHICAGOSHOTS_TENANT_ID, businessError, businessProfile, validBusinessTenant } from "./business-scope.js";

export const CHICAGOSHOTS_PROJECT_STAGES = ["draft", "briefing", "production", "editing", "review", "complete"] as const;
export const CHICAGOSHOTS_DELIVERY_STAGES = ["draft", "preparing", "review", "ready", "complete"] as const;

const GoogleCalendarEventReference = z.object({
  calendarId: z.string().min(1).max(1024).regex(/^[^\u0000-\u001f\u007f]+$/u),
  eventId: z.string().regex(/^[A-Za-z0-9_-]{1,1024}$/u),
  title: z.string().trim().min(1).max(300),
  htmlLink: z.string().url().max(2048).refine(value => {
    try {
      const link = new URL(value);
      return link.protocol === "https:" && !link.username && !link.password &&
        ["calendar.google.com", "www.google.com"].includes(link.hostname) &&
        /^\/calendar(?:\/u\/\d+)?\/event/u.test(link.pathname);
    } catch { return false; }
  }).optional(),
}).strict();

const BusinessRecordMetadata = z.object({
  quantity: z.number().int().min(0).max(1_000_000).optional(),
  channel: z.string().max(120).optional(),
  rightsStatus: z.enum(["original", "pending", "authorized", "not-required", "unconfirmed"]).optional(),
  rightsReference: z.string().max(500).optional(),
  templateId: z.string().max(120).optional(),
  checklist: z.array(z.string().max(400)).max(40).optional(),
  approvalReference: z.string().max(180).optional(),
  isFreebie: z.boolean().optional(),
  assetTag: z.string().max(120).optional(),
  location: z.string().max(180).optional(),
  checkoutTo: z.string().max(180).optional(),
  gearCategory: z.enum(["pc", "film", "lighting", "audio", "rigging", "power-media", "props", "other", "uncategorized"]).optional(),
  gearQuantity: z.number().int().min(0).max(1_000_000).nullable().optional(),
  googleCalendarEvents: z.array(GoogleCalendarEventReference).max(50).optional(),
  ownerLabor: z.object({
    totalMinutes: z.number().int().min(1).max(525_600),
    rateMinorPerHour: z.number().int().min(1).max(10_000_000),
    currency: z.string().regex(/^[A-Z]{3}$/u),
  }).strict().nullable().optional(),
}).strict();

const BusinessRecordDetails = z.object({
  kind: z.enum(["project", "automation", "shoot", "edit", "delivery", "social", "gear", "order", "product", "campaign", "licensing", "template"]),
  title: z.string().trim().min(1).max(180),
  status: z.string().trim().max(60).default("draft"),
  customer: z.string().trim().max(180).optional().default(""),
  due: z.string().trim().max(40).optional().default(""),
  notes: z.string().trim().max(6000).optional().default(""),
  metadata: BusinessRecordMetadata.optional().default({}),
}).strict();
export const BusinessRecordInput = BusinessRecordDetails.extend({
  clientContactId: z.string().uuid().nullable().optional(),
  completedOn: z.string().date().nullable().optional(),
  projectId: z.string().uuid().optional(),
  deliveredOn: z.string().date().optional(),
});
const BusinessRecordCreate = BusinessRecordInput.extend({
  requestId: z.string().uuid().transform(value => value.toLowerCase()).optional(),
});
export const BusinessRecordPatch = z.object({
  title: z.string().trim().min(1).max(180).optional(),
  status: z.string().trim().max(60).optional(),
  customer: z.string().trim().max(180).optional(),
  due: z.string().trim().max(40).optional(),
  notes: z.string().trim().max(6000).optional(),
  metadata: BusinessRecordMetadata.optional(),
  clientContactId: z.string().uuid().nullable().optional(),
  completedOn: z.string().date().nullable().optional(),
  projectId: z.string().uuid().optional(),
  deliveredOn: z.string().date().optional(),
  expectedVersion: z.number().int().positive().optional(),
}).strict();
export type BusinessRecord = z.infer<typeof BusinessRecordInput> & {
  id: string; tenantId: string; businessId: string; ws: string;
  version: number; createdAt: string; updatedAt: string; updatedBy: string;
  projectRequestSource?: z.infer<typeof ProjectPlanSource>;
};
const ProjectPlanSource = z.object({ submissionId: z.string().regex(/^[A-Za-z0-9_-]{43}$/), formId: z.string().regex(/^[A-Za-z0-9_-]{43}$/), formVersion: z.number().int().positive().safe(), formDigest: z.string().regex(/^[a-f0-9]{64}$/), contentHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const ProjectPlanReceipt = z.object({ requestId: z.string().regex(/^[A-Za-z0-9_-]{43}$/), actorId: z.string().min(1).max(180), commandHash: z.string().regex(/^[a-f0-9]{64}$/), source: ProjectPlanSource, planId: z.string().uuid(), createdAt: z.string().datetime() }).strict();
const CompletedWorkInput = z.object({
  tenant_id: z.string().min(1).max(80),
  client_contact_id: z.string().uuid(),
  title: BusinessRecordDetails.shape.title,
  completed_on: z.string().date().nullable(),
  notes: BusinessRecordDetails.shape.notes,
  request_id: z.string().regex(/^[A-Za-z0-9_:-]{8,180}$/u),
}).strict();
const StartClientProjectInput = CompletedWorkInput.omit({ completed_on: true }).extend({
  due_on: z.string().date().nullable().optional(),
});
const ClientWorkReceipt = z.object({
  requestHash: z.string().regex(/^[a-f0-9]{64}$/u),
  commandHash: z.string().regex(/^[a-f0-9]{64}$/u),
  projectId: z.string().uuid(),
  customer: BusinessRecordDetails.shape.customer,
  actorId: z.string().min(1).max(180),
  createdAt: z.string().datetime(),
}).strict();
const ClientWorkReceipts = z.array(ClientWorkReceipt).optional();
const DeliveryCreateReceipts = z.array(z.object({
  requestHash: z.string().regex(/^[a-f0-9]{64}$/u),
  commandHash: z.string().regex(/^[a-f0-9]{64}$/u),
  deliveryId: z.string().uuid(),
  actorId: z.string().min(1).max(180),
  createdAt: z.string().datetime(),
}).strict()).max(10_000);
type Document = {
  schemaVersion: 1;
  tenantId: string;
  records: BusinessRecord[];
  projectHandoffs?: z.infer<typeof ProjectPlanReceipt>[];
  completedWorkRequests?: z.infer<typeof ClientWorkReceipt>[];
  startedClientProjectRequests?: z.infer<typeof ClientWorkReceipt>[];
  projectCreateRequests?: z.infer<typeof ClientWorkReceipt>[];
  deliveryCreateRequests?: z.infer<typeof DeliveryCreateReceipts>;
};
const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../.local/business-workspaces");
const locks = new Map<string, Promise<unknown>>();
type ClientContactLookup = (tenantId: string, contactId: string) => Promise<boolean>;
type ProjectCorrectionOptions = { asOf?: Date; ledgerRoot?: string; invoicesRoot?: string };
type SavedProjectClient = { id: string; orgId: string; name: string; organization: string | null; status: string; type: string; crmStage: string | null };
export type SavedProjectClientLookup = (tenantId: string, contactId: string) => Promise<SavedProjectClient | null>;

const savedClientContact: ClientContactLookup = async (tenantId, contactId) => {
  const { prisma } = await import("../access/prisma-runtime.js");
  if (!prisma) throw businessError("BUSINESS_CLIENT_SOURCE_UNAVAILABLE", "Saved CRM contacts are unavailable.", 503);
  try {
    return Boolean(await prisma.contact.findFirst({ where: { orgId: tenantId, id: contactId }, select: { id: true } }));
  } catch {
    throw businessError("BUSINESS_CLIENT_SOURCE_UNAVAILABLE", "Saved CRM contacts are unavailable.", 503);
  }
};

const savedProjectClient: SavedProjectClientLookup = async (tenantId, contactId) => {
  const { prisma } = await import("../access/prisma-runtime.js");
  if (!prisma) throw businessError("BUSINESS_CLIENT_SOURCE_UNAVAILABLE", "Saved CRM contacts are unavailable.", 503);
  try {
    return await prisma.contact.findFirst({ where: { orgId: tenantId, id: contactId },
      select: { id: true, orgId: true, name: true, organization: true, status: true, type: true, crmStage: true } });
  } catch {
    throw businessError("BUSINESS_CLIENT_SOURCE_UNAVAILABLE", "Saved CRM contacts are unavailable.", 503);
  }
};

export function isActiveProjectClient(contact: SavedProjectClient) {
  const status = contact.status.trim().toLowerCase();
  const type = contact.type.trim().toLowerCase();
  const stage = contact.crmStage?.trim().toLowerCase() ?? "";
  const inactive = ["lost", "archived", "inactive"];
  if (inactive.includes(status) || inactive.includes(type) || inactive.includes(stage)) return false;
  return ["won", "client", "active-client"].includes(status) || ["client", "active-client"].includes(type)
    || /^(active )?(client|customer)$/u.test(stage);
}

async function activeProjectCustomer(tenantId: string, contactId: string, lookup: SavedProjectClientLookup) {
  const contact = await lookup(tenantId, contactId);
  if (!contact || contact.id !== contactId || contact.orgId !== tenantId || !isActiveProjectClient(contact)) return null;
  return (contact.organization?.trim() || contact.name.trim()).slice(0, 180);
}

async function assertProjectFields(
  tenantId: string, kind: BusinessRecord["kind"], fields: Pick<BusinessRecord, "clientContactId" | "completedOn">, lookup: ClientContactLookup,
) {
  const { clientContactId, completedOn } = fields;
  if (kind !== "project" && (clientContactId !== undefined || completedOn !== undefined)) {
    throw businessError("BUSINESS_RECORD_INVALID", "Client links and completion dates require a project record.", 400);
  }
  if (clientContactId && !await lookup(tenantId, clientContactId)) {
    throw businessError("BUSINESS_CLIENT_NOT_FOUND", "Choose a saved CRM contact in this business.", 404);
  }
}

function assertProjectCompletionDate(
  tenantId: string, record: z.infer<typeof BusinessRecordInput>, supplied: string | null | undefined,
  asOf: Date = new Date(), previous?: BusinessRecord,
) {
  if (tenantId !== CHICAGOSHOTS_TENANT_ID || record.kind !== "project") return;
  const complete = record.status.toLowerCase() === "complete";
  const previousDate = recordedDate(previous?.completedOn);
  const newlyComplete = complete && previous && previous.status.toLowerCase() !== "complete";
  if ((newlyComplete || (complete && previousDate && supplied === null)) && !supplied) {
    throw businessError("PROJECT_COMPLETION_DATE_INVALID", "Enter the actual completion date for this project.", 400);
  }
  if (!supplied || (!newlyComplete && supplied === previous?.completedOn)) return;
  if (!complete && !previousDate) {
    throw businessError("PROJECT_COMPLETION_DATE_INVALID", "Mark this project Complete to record its first completion date.", 400);
  }
  if (supplied > chicagoDate(asOf)) {
    throw businessError("PROJECT_COMPLETION_DATE_INVALID", "Choose today or an earlier completion date in Chicago.", 400);
  }
}

function invalidBusinessRecord(error: z.ZodError) {
  if (error.issues.some(issue => issue.path[0] === "projectId")) {
    return businessError("DELIVERY_LINK_INVALID", "Choose a saved project for this delivery.", 400);
  }
  if (error.issues.some(issue => issue.path[0] === "deliveredOn")) {
    return businessError("DELIVERY_DATE_INVALID", "Enter an actual delivery date in YYYY-MM-DD format.", 400);
  }
  if (error.issues.some(issue => issue.path[0] === "requestId")) {
    return businessError("DELIVERY_REQUEST_INVALID", "Reopen the delivery form before saving.", 400);
  }
  return businessError("BUSINESS_RECORD_INVALID", "Check the record fields and try again.", 400);
}

function assertDeliveryScope(tenantId: string, record: z.infer<typeof BusinessRecordInput>) {
  if (record.projectId === undefined && record.deliveredOn === undefined) return;
  if (tenantId !== CHICAGOSHOTS_TENANT_ID || record.kind !== "delivery" || record.projectId === undefined) {
    throw businessError("DELIVERY_LINK_INVALID", "Delivery links and dates require a ChicagoShots delivery with a saved project.", 400);
  }
}

function assertDeliveryProject(document: Document, projectId: string) {
  const projects = document.records.filter(record => record.id === projectId);
  if (projects.length !== 1 || projects[0].kind !== "project") {
    throw businessError("DELIVERY_PROJECT_UNAVAILABLE", "The saved project could not be verified in ChicagoShots.", 409);
  }
}

function assertDeliveryDate(
  record: z.infer<typeof BusinessRecordInput>, supplied: string | undefined, asOf: Date = new Date(), previous?: BusinessRecord,
) {
  const complete = record.status.toLowerCase() === "complete";
  const needsDate = complete && (!previous?.projectId || previous.status.toLowerCase() !== "complete");
  if (complete && (!recordedDate(record.deliveredOn) || (needsDate && supplied === undefined))) {
    throw businessError("DELIVERY_DATE_REQUIRED", "Enter the actual delivery date to mark this work complete.", 400);
  }
  if (supplied === undefined) return;
  if (!complete && !recordedDate(previous?.deliveredOn)) {
    throw businessError("DELIVERY_DATE_INVALID", "Mark this delivery Complete to record its first delivery date.", 400);
  }
  if (supplied > chicagoDate(asOf)) {
    throw businessError("DELIVERY_DATE_INVALID", "Choose today or an earlier delivery date in Chicago.", 400);
  }
}

function documentPath(tenantId: string, root?: string) {
  if (!validBusinessTenant(tenantId)) throw businessError("INVALID_BUSINESS_SCOPE", "Invalid business scope.", 400);
  // A hash-free, validated stable namespace with no directory traversal or alias collisions.
  return resolve(root || process.env.PHANTOMFORCE_BUSINESS_RECORDS_DIR || defaultRoot, createHash("sha256").update(tenantId).digest("hex") + ".json");
}
async function readDocument(tenantId: string, root?: string): Promise<Document> {
  try {
    const document = JSON.parse(await readFile(documentPath(tenantId, root), "utf8")) as Document;
    if (document.schemaVersion !== 1 || document.tenantId !== tenantId || !Array.isArray(document.records)
      || document.records.some((record) => record.tenantId !== tenantId || record.businessId !== tenantId || record.ws !== tenantId)) {
      throw businessError("BUSINESS_RECORD_SCOPE_INVALID", "Business records require administrator review.", 409);
    }
    return document;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, tenantId, records: [] };
    throw error; // Corrupt or ambiguous data is never silently reset.
  }
}
async function mutate<T>(tenantId: string, root: string | undefined, operation: (document: Document) => T | Promise<T>, guard?: { admit(): Promise<void>; assertCurrent(): void }, unchanged?: (result: T) => boolean) {
  const path = documentPath(tenantId, root);
  const previous = locks.get(path) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(async () => {
    await guard?.admit(); guard?.assertCurrent();
    const document = await readDocument(tenantId, root);
    await guard?.admit(); guard?.assertCurrent();
    const result = await operation(document);
    if (unchanged?.(result)) return result;
    await mkdir(dirname(path), { recursive: true });
    const temporary = path + "." + randomUUID() + ".tmp";
    await writeFile(temporary, JSON.stringify(document, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    await guard?.admit(); guard?.assertCurrent();
    for (let attempt = 0; ; attempt++) {
      try { if (guard) renameSync(temporary, path); else await rename(temporary, path); break; }
      catch (error) {
        if (!guard || attempt >= 3 || !["EPERM", "EBUSY"].includes(String((error as NodeJS.ErrnoException).code))) throw error;
        await delay(20); await guard.admit(); guard.assertCurrent();
      }
    }
    return result;
  });
  locks.set(path, current);
  try { return await current; } finally { if (locks.get(path) === current) locks.delete(path); }
}

function initialBusinessRecord(fields: z.infer<typeof BusinessRecordInput>, id: string, tenantId: string, actor: string, createdAt: string): BusinessRecord {
  return { ...fields, id, tenantId, businessId: tenantId, ws: tenantId,
    version: 1, createdAt, updatedAt: createdAt, updatedBy: actor };
}
function assertWorkflowPolicy(record: z.infer<typeof BusinessRecordInput>, tenantId: string) {
  const status = record.status.toLowerCase().replace(/[ _]+/g, "-");
  const profileId = businessProfile(tenantId)?.id;
  const workflows: Record<string, Record<string, string[]>> = {
    phantomforce: { project: ["draft", "scoping", "building", "review", "complete"], automation: ["draft", "scoping", "review", "ready"], template: ["draft", "review", "ready"] },
    chicagoshots: { project: [...CHICAGOSHOTS_PROJECT_STAGES], gear: ["draft", "available", "reserved", "checked-out", "maintenance", "retired"], shoot: ["draft", "briefing", "scheduled", "captured", "complete"], edit: ["draft", "editing", "review", "ready", "complete"], delivery: [...CHICAGOSHOTS_DELIVERY_STAGES], social: ["draft", "editing", "review", "ready"], template: ["draft", "review", "ready"] },
    "hot-flash-docs": { project: ["draft", "planning", "recording", "editing", "review", "complete"], edit: ["draft", "editing", "review", "ready", "complete"], social: ["draft", "editing", "review", "ready"], campaign: ["draft", "planning", "review", "ready", "complete"], template: ["draft", "review", "ready"] },
    "gridiron-queens": { project: ["draft", "planning", "production", "editing", "review", "complete"], shoot: ["draft", "briefing", "scheduled", "captured", "complete"], edit: ["draft", "editing", "review", "ready", "complete"], social: ["draft", "editing", "review", "ready"], campaign: ["draft", "planning", "review", "ready", "complete"], template: ["draft", "review", "ready"] },
    occasionallyodd: { order: ["draft", "quoted", "confirmed", "production", "quality-check", "ready", "complete"], product: ["draft", "design", "review", "production", "quality-check", "ready"], campaign: ["draft", "planning", "review", "ready", "complete"], licensing: ["draft", "research", "review", "awaiting-response", "complete"], template: ["draft", "review", "ready"] },
  };
  // The tracker cannot invent a provider receipt, customer delivery, or owner approval.
  if (["published", "sent", "approved"].includes(status)) {
    throw businessError("VERIFIED_RECEIPT_REQUIRED", "Complete approval or publication in the connected workflow; a tracker status cannot confirm it.", 409);
  }
  if (profileId && workflows[profileId] && !workflows[profileId][record.kind]?.includes(status)) {
    throw businessError("BUSINESS_WORKFLOW_INVALID", "Choose a workflow and stage configured for this business.", 400);
  }
  if (profileId !== "occasionallyodd") return;
  if (["production", "quality-check", "ready", "complete", "in-production", "listed", "ready-to-list", "ready-to-ship", "shipped"].includes(status)
    && ["product", "order"].includes(record.kind)
    && record.metadata.rightsStatus !== "original"
    && !(record.metadata.rightsStatus === "authorized" && record.metadata.rightsReference?.trim())) {
    throw businessError("RIGHTS_AUTHORIZATION_REQUIRED", "Confirm original artwork or record a license reference before production or listing.", 409);
  }
  if (record.kind === "campaign" && record.metadata.isFreebie && ["active", "launched", "running"].includes(status)) {
    throw businessError("CAMPAIGN_APPROVAL_REQUIRED", "Freebie campaigns remain drafts until the approval workflow authorizes launch.", 409);
  }
}
export async function listBusinessRecords(tenantId: string, root?: string) {
  return (await readDocument(tenantId, root)).records;
}

const GearImportInput = z.array(BusinessRecordDetails).min(1).max(50);
const normalizeGearIdentity = (value: string) => value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();

export async function importBusinessGear(tenantId: string, input: unknown, actor: string, root?: string) {
  if (tenantId !== "client-chicagoshots") {
    throw businessError("BUSINESS_GEAR_SCOPE", "Open the ChicagoShots gear inventory to import equipment.", 403);
  }
  const parsed = GearImportInput.safeParse(input);
  if (!parsed.success || parsed.data.some(row => row.kind !== "gear" || !row.metadata.gearCategory)) {
    throw businessError("BUSINESS_GEAR_IMPORT_INVALID", "Review the equipment names, categories and fields.", 400);
  }
  const records = parsed.data;
  for (const record of records) assertWorkflowPolicy(record, tenantId);

  return mutate(tenantId, root, document => {
    const ids = new Set(document.records.map(row => row.id));
    const tags = new Set<string>();
    const names = new Set<string>();
    const namesWithoutTag = new Set<string>();
    const index = (row: BusinessRecord) => {
      const tag = normalizeGearIdentity(row.metadata?.assetTag || "");
      const name = normalizeGearIdentity(row.title);
      ids.add(row.id);
      names.add(name);
      if (tag) tags.add(tag);
      else namesWithoutTag.add(name);
    };
    for (const row of document.records) if (row.kind === "gear") index(row);

    let imported = 0;
    const now = new Date().toISOString();
    for (const row of records) {
      const tag = normalizeGearIdentity(row.metadata.assetTag || "");
      const name = normalizeGearIdentity(row.title);
      const key = tag ? "tag:" + tag : "name:" + name;
      const hash = createHash("sha256").update(tenantId + ":gear-import:" + key).digest("hex");
      const id = [hash.slice(0, 8), hash.slice(8, 12), "4" + hash.slice(13, 16), "a" + hash.slice(17, 20), hash.slice(20, 32)].join("-");
      if (ids.has(id) || (tag ? tags.has(tag) || namesWithoutTag.has(name) : names.has(name))) continue;
      if (document.records.length >= 10_000) {
        throw businessError("BUSINESS_GEAR_IMPORT_CAPACITY", "The workspace has reached its record limit.", 409);
      }
      const added = { ...row, id, tenantId, businessId: tenantId, ws: tenantId, version: 1, createdAt: now, updatedAt: now, updatedBy: actor };
      index(added);
      document.records.push(added);
      imported++;
    }
    return { imported, skipped: records.length - imported };
  });
}

export async function createBusinessRecord(
  tenantId: string, input: unknown, actor: string, root?: string, lookup: ClientContactLookup = savedClientContact,
  options: Pick<ProjectCorrectionOptions, "asOf"> = {},
) {
  return (await createBusinessRecordOnce(tenantId, input, actor, undefined, root, lookup, options)).record;
}
// Public intake retries reuse a deterministic, tenant-scoped identifier under
// the existing record lock. This creates a draft, never a paid commerce order.
export async function createBusinessRecordOnce(
  tenantId: string, input: unknown, actor: string, intakeKey?: string, root?: string,
  lookup: ClientContactLookup = savedClientContact, options: Pick<ProjectCorrectionOptions, "asOf"> = {},
) {
  const validation = BusinessRecordCreate.safeParse(input);
  if (!validation.success) {
    if (tenantId === CHICAGOSHOTS_TENANT_ID && typeof input === "object" && input !== null &&
        "kind" in input && input.kind === "project" && validation.error.issues.some(issue => issue.path[0] === "requestId")) {
      throw businessError("PROJECT_REQUEST_INVALID", "Reopen the project form before saving.", 400);
    }
    throw invalidBusinessRecord(validation.error);
  }
  const { requestId, ...parsed } = validation.data;
  assertDeliveryScope(tenantId, parsed);
  const projectRequest = !intakeKey && tenantId === CHICAGOSHOTS_TENANT_ID && parsed.kind === "project" ? requestId : undefined;
  if ((parsed.projectId !== undefined && (!requestId || intakeKey)) || (requestId && !parsed.projectId && !projectRequest)) {
    throw businessError("DELIVERY_REQUEST_INVALID", "Use a delivery request ID when creating a linked delivery.", 400);
  }
  assertWorkflowPolicy(parsed, tenantId);
  if (projectRequest) {
    return createChicagoShotsProjectOnce(tenantId, parsed, actor, projectRequest, root, lookup, options.asOf);
  }
  const deliveryRequestHash = requestId
    ? createHash("sha256").update(JSON.stringify(["job-delivery-request-v1", tenantId, requestId])).digest("hex") : undefined;
  const deliveryCommandHash = deliveryRequestHash
    ? createHash("sha256").update(JSON.stringify(["job-delivery-command-v1", parsed])).digest("hex") : undefined;
  return mutate(tenantId, root, async (document) => {
    if (parsed.projectId && deliveryRequestHash && deliveryCommandHash) {
      assertDeliveryProject(document, parsed.projectId);
      const validated = DeliveryCreateReceipts.safeParse(document.deliveryCreateRequests === undefined ? [] : document.deliveryCreateRequests);
      const invalid = () => businessError("DELIVERY_WRITE_UNCONFIRMED", "The saved delivery could not be verified. Refresh the project before saving again.", 503);
      if (!validated.success) throw invalid();
      const receipts = validated.data;
      if (new Set(receipts.map(receipt => receipt.requestHash)).size !== receipts.length
        || new Set(receipts.map(receipt => receipt.deliveryId)).size !== receipts.length) throw invalid();
      const original = receipts.find(receipt => receipt.requestHash === deliveryRequestHash);
      if (original) {
        const conflict = () => businessError("DELIVERY_RETRY_CONFLICT", "This request no longer matches the saved delivery. Refresh the project to review it.", 409);
        if (original.actorId !== actor || original.commandHash !== deliveryCommandHash) throw conflict();
        const saved = document.records.filter(record => record.id === original.deliveryId);
        if (saved.length !== 1 || saved[0].kind !== "delivery") throw invalid();
        if (saved[0].projectId !== parsed.projectId) throw conflict();
        return { record: initialBusinessRecord(parsed, original.deliveryId, tenantId, original.actorId, original.createdAt), created: false };
      }
      if (receipts.length >= 10_000 || document.records.length >= 10_000) {
        throw businessError("DELIVERY_CAPACITY", "This workspace has reached its delivery record limit.", 409);
      }
      assertDeliveryDate(parsed, parsed.deliveredOn, options.asOf);
      await assertProjectFields(tenantId, parsed.kind, parsed, lookup);
      const record = initialBusinessRecord(parsed, randomUUID(), tenantId, actor, new Date().toISOString());
      document.records.push(record);
      document.deliveryCreateRequests = [...receipts, {
        requestHash: deliveryRequestHash, commandHash: deliveryCommandHash, deliveryId: record.id, actorId: actor, createdAt: record.createdAt,
      }];
      return { record, created: true };
    }
    const digest = intakeKey ? createHash("sha256").update(`${tenantId}:website-intake:${intakeKey}`).digest("hex") : null;
    const id = digest ? `${digest.slice(0,8)}-${digest.slice(8,12)}-4${digest.slice(13,16)}-a${digest.slice(17,20)}-${digest.slice(20,32)}` : randomUUID();
    const existing = intakeKey ? document.records.find((record) => record.id === id) : undefined;
    if (existing) return { record: existing, created: false };
    if (intakeKey && document.records.length >= 10_000) throw businessError("INQUIRY_QUEUE_FULL", "Please contact the shop directly.", 503);
    assertProjectCompletionDate(tenantId, parsed, parsed.completedOn, options.asOf);
    await assertProjectFields(tenantId, parsed.kind, parsed, lookup);
    const record = initialBusinessRecord(parsed, id, tenantId, actor, new Date().toISOString());
    document.records.push(record);
    return { record, created: true };
  }, undefined, result => deliveryRequestHash !== undefined && !result.created);
}

function readClientWorkReceipts(value: unknown, invalid: () => Error) {
  const journal = ClientWorkReceipts.safeParse(value);
  if (!journal.success) throw invalid();
  const receipts = journal.data ?? [];
  if (new Set(receipts.map(row => row.requestHash)).size !== receipts.length
    || new Set(receipts.map(row => row.projectId)).size !== receipts.length) throw invalid();
  return receipts;
}

/** Retain the original project creation acknowledgement through interrupted saves. */
async function createChicagoShotsProjectOnce(
  tenantId: string, fields: z.infer<typeof BusinessRecordInput>, actor: string, requestId: string,
  root: string | undefined, lookup: ClientContactLookup, asOf: Date | undefined,
) {
  const requestHash = createHash("sha256").update(JSON.stringify(["native-project-create-request-v1", tenantId, requestId])).digest("hex");
  const commandHash = createHash("sha256").update(JSON.stringify(["native-project-create-command-v1", fields])).digest("hex");
  return mutate(tenantId, root, async document => {
    const invalid = () => businessError("PROJECT_WRITE_UNCONFIRMED", "The saved project could not be verified. Retry the same request to check.", 503);
    const receipts = readClientWorkReceipts(document.projectCreateRequests, invalid);
    const original = receipts.find(receipt => receipt.requestHash === requestHash);
    if (original) {
      if (original.actorId !== actor || original.commandHash !== commandHash) {
        throw businessError("PROJECT_CREATE_RETRY_CONFLICT", "This request no longer matches the saved project. Refresh Projects to check it.", 409);
      }
      const saved = document.records.filter(record => record.id === original.projectId);
      if (saved.length !== 1 || saved[0].kind !== "project") throw invalid();
      return { record: initialBusinessRecord(fields, original.projectId, tenantId, original.actorId, original.createdAt), created: false };
    }
    if (document.records.length >= 10_000 || receipts.length >= 10_000) {
      throw businessError("PROJECT_CREATE_CAPACITY", "This workspace has reached its project record limit.", 409);
    }
    assertProjectCompletionDate(tenantId, fields, fields.completedOn, asOf);
    await assertProjectFields(tenantId, fields.kind, fields, lookup);
    const record = initialBusinessRecord(fields, randomUUID(), tenantId, actor, new Date().toISOString());
    document.records.push(record);
    document.projectCreateRequests = [...receipts, {
      requestHash, commandHash, projectId: record.id, customer: record.customer, actorId: actor, createdAt: record.createdAt,
    }];
    return { record, created: true };
  }, undefined, result => !result.created);
}

/** Save one completed project and its private request acknowledgement together. */
export async function saveCompletedClientWork(options: {
  tenantId: string;
  input: unknown;
  actor: string;
  root?: string;
  asOf?: Date;
  lookup?: SavedProjectClientLookup;
}) {
  const { tenantId, actor, root, lookup = savedProjectClient } = options;
  const validation = CompletedWorkInput.safeParse(options.input);
  if (!validation.success) throw businessError("COMPLETED_WORK_INVALID", "Check the title, completion date selection, and saved client.", 400);
  const input = validation.data;
  if (tenantId !== CHICAGOSHOTS_TENANT_ID || input.tenant_id !== tenantId) {
    throw businessError("COMPLETED_WORK_SCOPE", "Select ChicagoShots to record completed client work.", 403);
  }
  const requestHash = createHash("sha256").update(JSON.stringify(["completed-work-request-v1", tenantId, input.request_id])).digest("hex");
  const commandHash = createHash("sha256").update(JSON.stringify([input.client_contact_id, input.title, input.completed_on, input.notes])).digest("hex");
  const fields = (customer: string) => BusinessRecordInput.parse({
    kind: "project", status: "complete", clientContactId: input.client_contact_id, title: input.title,
    completedOn: input.completed_on, notes: input.notes, customer,
  });
  return mutate(tenantId, root, async document => {
    const receipts = readClientWorkReceipts(document.completedWorkRequests, () =>
      businessError("COMPLETED_WORK_RECEIPTS_INVALID", "Saved completed work could not be verified.", 503));
    const receipt = receipts.find(row => row.requestHash === requestHash);
    if (receipt) {
      if (receipt.commandHash !== commandHash) {
        throw businessError("COMPLETED_WORK_RETRY_CONFLICT", "This request already records different completed work.", 409);
      }
      const linked = document.records.filter(row => row.id === receipt.projectId);
      if (linked.length !== 1 || linked[0].kind !== "project") {
        throw businessError("COMPLETED_WORK_RECEIPTS_INVALID", "The original completed work could not be verified.", 503);
      }
      return { record: initialBusinessRecord(fields(receipt.customer), receipt.projectId, tenantId, receipt.actorId, receipt.createdAt), created: false };
    }
    if (input.completed_on && input.completed_on > chicagoDate(options.asOf ?? new Date())) {
      throw businessError("COMPLETED_WORK_DATE_INVALID", "Choose today or an earlier completion date in Chicago.", 400);
    }
    const customer = await activeProjectCustomer(tenantId, input.client_contact_id, lookup);
    if (customer === null) {
      throw businessError("COMPLETED_WORK_CLIENT_NOT_FOUND", "Choose an active saved ChicagoShots client.", 404);
    }
    const parsed = fields(customer);
    assertWorkflowPolicy(parsed, tenantId);
    const record = initialBusinessRecord(parsed, randomUUID(), tenantId, actor, new Date().toISOString());
    document.records.push(record);
    document.completedWorkRequests = [...receipts, ClientWorkReceipt.parse({
      requestHash, commandHash, projectId: record.id, customer: parsed.customer, actorId: actor, createdAt: record.createdAt,
    })];
    return { record, created: true };
  }, undefined, result => !result.created);
}

/** Start one private project from an active CRM client with a durable original acknowledgement. */
export async function startClientProject(options: {
  tenantId: string;
  actor: string;
  input: unknown;
  root?: string;
  lookup?: SavedProjectClientLookup;
}) {
  const { tenantId, actor, root, lookup = savedProjectClient } = options;
  const parsed = StartClientProjectInput.safeParse(options.input);
  if (!parsed.success) throw businessError("START_PROJECT_INVALID", "Check the title, target date, and saved client.", 400);
  const input = parsed.data;
  if (tenantId !== CHICAGOSHOTS_TENANT_ID || input.tenant_id !== tenantId) {
    throw businessError("START_PROJECT_SCOPE", "Select ChicagoShots to start a client project.", 403);
  }
  const due = input.due_on ?? "";
  const requestHash = createHash("sha256").update(JSON.stringify(["start-client-project-request-v1", tenantId, input.request_id])).digest("hex");
  const commandHash = createHash("sha256").update(JSON.stringify([input.client_contact_id, input.title, due, input.notes])).digest("hex");
  const fields = (customer: string) => BusinessRecordInput.parse({
    kind: "project", status: "briefing", clientContactId: input.client_contact_id, title: input.title,
    due, notes: input.notes, customer,
  });

  return mutate(tenantId, root, async document => {
    const invalidReceipt = () => businessError("START_PROJECT_RECEIPTS_INVALID", "The saved project could not be verified.", 503);
    const receipts = readClientWorkReceipts(document.startedClientProjectRequests, invalidReceipt);
    const original = receipts.find(receipt => receipt.requestHash === requestHash);
    if (original) {
      if (original.commandHash !== commandHash) {
        throw businessError("START_PROJECT_RETRY_CONFLICT", "This request already started a different project.", 409);
      }
      const linked = document.records.filter(record => record.id === original.projectId);
      if (linked.length !== 1 || linked[0].kind !== "project") throw invalidReceipt();
      return { record: initialBusinessRecord(fields(original.customer), original.projectId, tenantId, original.actorId, original.createdAt), created: false };
    }
    if (document.records.length >= 10_000 || receipts.length >= 10_000) {
      throw businessError("START_PROJECT_CAPACITY", "This workspace has reached its project record limit.", 409);
    }
    const customer = await activeProjectCustomer(tenantId, input.client_contact_id, lookup);
    if (customer === null) {
      throw businessError("START_PROJECT_CLIENT_NOT_FOUND", "Choose an active saved ChicagoShots client.", 404);
    }
    const project = fields(customer);
    assertWorkflowPolicy(project, tenantId);
    const record = initialBusinessRecord(project, randomUUID(), tenantId, actor, new Date().toISOString());
    document.records.push(record);
    document.startedClientProjectRequests = [...receipts, ClientWorkReceipt.parse({
      requestHash, commandHash, projectId: record.id, customer: record.customer, actorId: actor, createdAt: record.createdAt,
    })];
    return { record, created: true };
  }, undefined, result => !result.created);
}

export async function updateBusinessRecord(
  tenantId: string, id: string, input: unknown, actor: string, root?: string,
  lookup: ClientContactLookup = savedClientContact, options: ProjectCorrectionOptions = {},
) {
  const validation = BusinessRecordPatch.safeParse(input);
  if (!validation.success) throw invalidBusinessRecord(validation.error);
  const patch = validation.data;
  const save = (verifyClientLink?: (projectId: string, clientContactId: string | null) => Promise<void>) => mutate(tenantId, root, async (document) => {
    const index = document.records.findIndex((record) => record.id === id);
    if (index < 0) throw businessError("BUSINESS_RECORD_NOT_FOUND", "Record not found in this business.", 404);
    const previous = document.records[index];
    if (patch.expectedVersion !== undefined && patch.expectedVersion !== previous.version) {
      throw businessError("BUSINESS_RECORD_CONFLICT", "This record changed. Refresh before saving.", 409);
    }
    const { expectedVersion: _version, ...changes } = patch;
    const metadata = { ...previous.metadata, ...changes.metadata };
    if (changes.metadata?.ownerLabor === null) delete metadata.ownerLabor;
    const record = { ...previous, ...changes, metadata,
      version: previous.version + 1, updatedAt: new Date().toISOString(), updatedBy: actor };
    assertDeliveryScope(tenantId, record);
    if (record.projectId) {
      if (patch.expectedVersion === undefined) {
        throw businessError("DELIVERY_VERSION_REQUIRED", "Refresh the saved delivery before making changes.", 409);
      }
      assertDeliveryProject(document, record.projectId);
      assertDeliveryDate(record, changes.deliveredOn, options.asOf, previous);
    }
    assertWorkflowPolicy(record, tenantId);
    assertProjectCompletionDate(tenantId, record, changes.completedOn, options.asOf, previous);
    const clientLinkChanged = changes.clientContactId !== undefined && changes.clientContactId !== (previous.clientContactId ?? null);
    const projectFields = tenantId === CHICAGOSHOTS_TENANT_ID && previous.kind === "project" && !clientLinkChanged
      ? { ...changes, clientContactId: undefined } : changes;
    await assertProjectFields(tenantId, previous.kind, projectFields, lookup);
    if (verifyClientLink && changes.clientContactId !== undefined && clientLinkChanged) {
      await verifyClientLink(previous.id, changes.clientContactId);
    }
    document.records[index] = record;
    return record;
  });
  if (tenantId !== CHICAGOSHOTS_TENANT_ID || patch.clientContactId === undefined) return save();
  // Load the finance fence lazily because finance writes already use these project records.
  const { withProjectClientFinanceLock } = await import("../finance/finance-ledger-store.js");
  return withProjectClientFinanceLock({ tenantId, actor, ledgerRoot: options.ledgerRoot, invoicesRoot: options.invoicesRoot }, save);
}

/** Server-only immutable request link. Generic record input/patch schemas deliberately cannot set it. */
function linkedProjectPlan(tenantId: string, source: z.infer<typeof ProjectPlanSource>, rows: readonly BusinessRecord[]) {
  if (rows.length > 1) throw businessError("PROJECT_HANDOFF_CONFLICT", "The original project link needs review.", 409);
  const plan = rows[0];
  const digest = createHash("sha256").update(`${tenantId}:project-request-plan:${source.submissionId}`).digest("hex"), expectedId = `${digest.slice(0,8)}-${digest.slice(8,12)}-4${digest.slice(13,16)}-a${digest.slice(17,20)}-${digest.slice(20,32)}`;
  if (plan && (plan.id !== expectedId || plan.tenantId !== tenantId || plan.businessId !== tenantId || plan.ws !== tenantId || !Number.isSafeInteger(plan.version) || plan.version < 1 || plan.kind !== "project" || JSON.stringify(ProjectPlanSource.parse(plan.projectRequestSource)) !== JSON.stringify(source))) throw businessError("PROJECT_HANDOFF_CONFLICT", "The original project changed. Refresh before continuing.", 409);
  return plan || null;
}

function projectLink(document: Document, source: z.infer<typeof ProjectPlanSource>) {
  const rows = document.records.filter(row => row.projectRequestSource?.submissionId === source.submissionId);
  return linkedProjectPlan(document.tenantId, source, rows);
}
export async function readProjectProductionPlan(tenantId: string, rawSource: unknown, root?: string) {
  const source = ProjectPlanSource.parse(rawSource), document = await readDocument(tenantId, root);
  return projectLink(document, source);
}
export async function createProjectProductionPlan(input: {
  tenantId: string; source: unknown; actorId: string; requestId: string; commandHash: string; plan: unknown;
  clientContactId?: string; lookup?: SavedProjectClientLookup; root?: string; admit(): Promise<void>; assertCurrent(): void;
}) {
  const { tenantId, actorId, requestId, commandHash, lookup = savedProjectClient, root } = input;
  const source = ProjectPlanSource.parse(structuredClone(input.source));
  const parsed = BusinessRecordDetails.parse(structuredClone(input.plan));
  const clientContactId = z.string().uuid().optional().parse(input.clientContactId);
  const guard = { admit: input.admit, assertCurrent: input.assertCurrent };
  if (tenantId !== "client-chicagoshots" || parsed.kind !== "project" || parsed.status !== "draft") throw businessError("PROJECT_HANDOFF_CONFLICT", "Project handoffs create only a draft in ChicagoShots.", 409);
  const proposed = ProjectPlanReceipt.parse({ requestId, actorId, commandHash, source, planId: "00000000-0000-4000-8000-000000000000", createdAt: new Date().toISOString() });
  return mutate(tenantId, root, async document => {
    const receipts = z.array(ProjectPlanReceipt).max(10000).parse(document.projectHandoffs || []);
    if (new Set(receipts.map(row => row.requestId)).size !== receipts.length) throw businessError("PROJECT_HANDOFF_CONFLICT", "Project handoff receipts need review.", 409);
    const old = receipts.find(row => row.requestId === requestId), linked = projectLink(document, source);
    if (old) {
      if (old.actorId !== actorId || old.commandHash !== commandHash || JSON.stringify(old.source) !== JSON.stringify(source) || !linked || linked.id !== old.planId) throw businessError("PROJECT_HANDOFF_CONFLICT", "This request belongs to a different project handoff.", 409);
      return { record: linked, created: false, receipt: old };
    }
    if (linked && clientContactId && linked.clientContactId !== clientContactId) {
      throw businessError("PROJECT_HANDOFF_CONFLICT", "The original request already has a saved plan.", 409);
    }
    if (receipts.length >= 10000 || !linked && document.records.length >= 10000) throw businessError("PROJECT_HANDOFF_CAPACITY", "Saved plan capacity has been reached.", 409);
    let record = linked;
    if (!record) {
      const digest = createHash("sha256").update(`${tenantId}:project-request-plan:${source.submissionId}`).digest("hex"), id = `${digest.slice(0,8)}-${digest.slice(8,12)}-4${digest.slice(13,16)}-a${digest.slice(17,20)}-${digest.slice(20,32)}`;
      if (document.records.some(row => row.id === id)) throw businessError("PROJECT_HANDOFF_CONFLICT", "The original plan identity needs review.", 409);
      let fields: z.infer<typeof BusinessRecordInput> = parsed;
      if (clientContactId) {
        const customer = await activeProjectCustomer(tenantId, clientContactId, lookup);
        if (customer === null) {
          throw businessError("PROJECT_HANDOFF_CLIENT_UNAVAILABLE", "Choose an active saved ChicagoShots client.", 409);
        }
        fields = { ...parsed, customer, clientContactId };
      }
      assertWorkflowPolicy(fields, tenantId);
      record = { ...initialBusinessRecord(fields, id, tenantId, actorId, new Date().toISOString()), projectRequestSource: source };
      document.records.push(record);
    }
    const receipt = { ...proposed, planId: record.id }; document.projectHandoffs = [...receipts, receipt];
    return { record, created: !linked, receipt };
  }, guard);
}
function readProjectPlanFenceDocument(tenantId: string, path: string): Document {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024 * 1024) throw Error();
  const document: Document = JSON.parse(readFileSync(path, "utf8"));
  if (document.schemaVersion !== 1 || document.tenantId !== tenantId || !Array.isArray(document.records)) throw Error();
  return document;
}

/** Read the same native plan document once for a bounded group of already-qualified jobs. */
export function projectOutcomePlansViewFence(tenantId: string, projects: readonly BusinessRecord[], root?: string) {
  const path = documentPath(tenantId, root);
  const expected = new Map(projects.map(project => [project.id, {
    record: JSON.stringify(project),
    binding: project.projectRequestSource === undefined ? null : ProjectPlanSource.parse(project.projectRequestSource),
  }]));
  return { assertCurrent() {
    const document = readProjectPlanFenceDocument(tenantId, path);
    const requiredSources = new Set([...expected.values()].flatMap(({ binding }) => binding ? [binding.submissionId] : []));
    const current = new Map<string, BusinessRecord>();
    const links = new Map<string, BusinessRecord[]>();
    for (const row of document.records) {
      if (expected.has(row.id)) {
        if (current.has(row.id)) throw businessError("PROJECT_HANDOFF_VIEW_CHANGED", "The saved plan view changed.", 409);
        current.set(row.id, row);
      }
      const sourceId = row.projectRequestSource?.submissionId;
      if (sourceId && requiredSources.has(sourceId)) {
        const views = links.get(sourceId) ?? [];
        views.push(row);
        links.set(sourceId, views);
      }
    }
    for (const [id, { record, binding }] of expected) {
      const row = current.get(id);
      if (!row || JSON.stringify(row) !== record ||
          (binding && linkedProjectPlan(tenantId, binding, links.get(binding.submissionId) ?? [])?.id !== id)) {
        throw businessError("PROJECT_HANDOFF_VIEW_CHANGED", "The saved plan view changed.", 409);
      }
    }
  } };
}

/** Native single-owner-process final view guard; unrelated concurrent processes are unsupported by this legacy store. */
export function projectProductionPlanViewFence(tenantId: string, sourceId: string, expected: BusinessRecord | null, root?: string) {
  const path = documentPath(tenantId, root), identity = expected ? JSON.stringify(expected) : null;
  return { assertCurrent() { let document: Document; try { document = readProjectPlanFenceDocument(tenantId, path); } catch (error) { if (!expected && (error as NodeJS.ErrnoException).code === "ENOENT") return; throw businessError("PROJECT_HANDOFF_VIEW_CHANGED", "The saved plan view changed.", 409); }
    const matches = document.records.filter(row => row.projectRequestSource?.submissionId === sourceId);
    if (matches.length > 1) throw businessError("PROJECT_HANDOFF_VIEW_CHANGED", "The saved plan view changed.", 409);
    const current = matches[0] || null;
    if (identity !== (current ? JSON.stringify(current) : null)) throw businessError("PROJECT_HANDOFF_VIEW_CHANGED", "The saved plan view changed.", 409);
  } };
}
