import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";

import { OrganizationConfigurationSchema, type OrganizationConfiguration } from "./schemas.js";
import { definitionRoot, configurationDocumentPath, definitionFailure, readDefinitionJson, withWorkspaceDefinitionGate, writeDefinitionJson } from "./definition-gate.js";
import { assertCustomRecordConfigurationChange } from "../business-workspaces/custom-records-store.js";

export type ConfigurationVersion = {
  id: string;
  tenantId: string;
  version: number;
  summary: string;
  author: string;
  approvedBy: string;
  createdAt: string;
  checksum: string;
  configuration: OrganizationConfiguration;
};

export type ConfigurationAuditEntry = {
  id: string;
  tenantId: string;
  actor: string;
  eventType: "created" | "published" | "rolled_back" | "reset" | "previewed";
  version: number;
  summary: string;
  createdAt: string;
};

export type TenantCustomizationDocument = {
  current: OrganizationConfiguration;
  versions: ConfigurationVersion[];
  audit: ConfigurationAuditEntry[];
};

const CONFIGURATION_BYTES = 16 * 1024 * 1024;

function checksum(configuration: OrganizationConfiguration) {
  return createHash("sha256").update(JSON.stringify(configuration)).digest("hex");
}

export function customizationRoot(override?: string) {
  return definitionRoot(override);
}

function validateDocument(raw: unknown, tenantId: string): TenantCustomizationDocument {
  const checked = z.object({ current: OrganizationConfigurationSchema, versions: z.array(z.object({ id: z.string(), tenantId: z.string(), version: z.number().int().positive(), summary: z.string(), author: z.string(), approvedBy: z.string(), createdAt: z.string(), checksum: z.string(), configuration: OrganizationConfigurationSchema })).max(50),
    audit: z.array(z.object({ id: z.string(), tenantId: z.string(), actor: z.string(), eventType: z.enum(["created", "published", "rolled_back", "reset", "previewed"]), version: z.number().int().positive(), summary: z.string(), createdAt: z.string() })).max(300) }).strict().safeParse(raw);
  if (!checked.success || checked.data.current.tenantId !== tenantId || !Number.isSafeInteger(checked.data.current.version)
    || checked.data.versions.some(row => row.tenantId !== tenantId || row.configuration.tenantId !== tenantId || row.configuration.version !== row.version)
    || checked.data.audit.some(row => row.tenantId !== tenantId)) definitionFailure();
  return checked.data;
}

export async function readCustomizationDocument(tenantId: string, root?: string): Promise<TenantCustomizationDocument | null> {
  const raw = await readDefinitionJson(configurationDocumentPath(tenantId, root), CONFIGURATION_BYTES);
  return raw === null ? null : validateDocument(raw, tenantId);
}

/** Compatibility writer: authoritative current state, history and definition
 * impact are rechecked under the same parent gate as record writes. */
export async function writeCustomizationDocument(document: TenantCustomizationDocument, root?: string) {
  const captured = validateDocument(structuredClone(document), document.current.tenantId), capturedRoot = customizationRoot(root), tenantId = captured.current.tenantId;
  return withWorkspaceDefinitionGate({ tenantId, root: capturedRoot }, async gate => {
    const before = await readCustomizationDocument(tenantId, capturedRoot);
    if (captured.current.version !== (before?.current.version || 0) + 1) definitionFailure("CUSTOM_RECORDS_CONFLICT", 409);
    // This old low-level export cannot assign client-owned lineages.
    const current = withLineages(captured.current, before?.current, false);
    await assertCustomRecordConfigurationChange(tenantId, before?.current || null, current, { root: capturedRoot, gate });
    const next = { ...captured, current, versions: captured.versions.map(row => row.version === current.version ? { ...row, configuration: current, checksum: checksum(current) } : row) };
    const path = configurationDocumentPath(tenantId, capturedRoot);
    await writeDefinitionJson(gate, { tenantId, root: capturedRoot, path, value: next, limit: CONFIGURATION_BYTES, validatePending: raw => { const pending = validateDocument(raw, tenantId); if (![before?.current.version || 0, (before?.current.version || 0) + 1].includes(pending.current.version)
      || before && pending.current.version === before.current.version && JSON.stringify(pending) !== JSON.stringify(before)) definitionFailure(); } });
    return path;
  });
}

function withLineages(configuration: OrganizationConfiguration, before: OrganizationConfiguration | undefined, assign: boolean) {
  return OrganizationConfigurationSchema.parse({ ...configuration, customObjects: configuration.customObjects.map(({ lineageId: _untrusted, ...object }) => {
    const lineageId = before?.customObjects.find(row => row.id === object.id)?.lineageId || (assign ? randomBytes(32).toString("base64url") : undefined);
    return { ...object, ...(lineageId ? { lineageId } : {}) };
  }) });
}

export function makeVersion(configuration: OrganizationConfiguration, summary: string, author: string): ConfigurationVersion {
  return {
    id: randomUUID(),
    tenantId: configuration.tenantId,
    version: configuration.version,
    summary: summary.slice(0, 240),
    author,
    approvedBy: author,
    createdAt: configuration.updatedAt,
    checksum: checksum(configuration),
    configuration: structuredClone(configuration),
  };
}

export function makeAudit(
  configuration: OrganizationConfiguration,
  actor: string,
  eventType: ConfigurationAuditEntry["eventType"],
  summary: string,
): ConfigurationAuditEntry {
  return {
    id: randomUUID(),
    tenantId: configuration.tenantId,
    actor,
    eventType,
    version: configuration.version,
    summary: summary.slice(0, 240),
    createdAt: new Date().toISOString(),
  };
}

export async function persistConfiguration(options: {
  configuration: OrganizationConfiguration;
  summary: string;
  actor: string;
  eventType: ConfigurationAuditEntry["eventType"];
  root?: string;
  /** Trusted fresh authority callback; never supplied by an HTTP body. */
  authorize?: () => Promise<boolean> | boolean;
  /** Only an explicit, freshly authorized definition publication can activate legacy definitions. */
  assignLineages?: boolean;
}) {
  const captured = { ...options, configuration: OrganizationConfigurationSchema.parse(structuredClone(options.configuration)), root: customizationRoot(options.root) }, tenantId = captured.configuration.tenantId, authorize = captured.authorize;
  const permission = async () => { if (authorize && await authorize() !== true) definitionFailure("CUSTOM_RECORDS_AUTHORITY", 403); };
  await permission();
  const result = await withWorkspaceDefinitionGate({ tenantId, root: captured.root }, async gate => {
    await permission(); const existing = await readCustomizationDocument(tenantId, captured.root);
    if (captured.eventType === "created" && existing) return { path: configurationDocumentPath(tenantId, captured.root), document: existing, version: existing.versions.at(-1)! };
    if (captured.configuration.version !== (existing?.current.version || 0) + 1) definitionFailure("CUSTOM_RECORDS_CONFLICT", 409);
    const configuration = withLineages(captured.configuration, existing?.current, captured.assignLineages === true);
    await assertCustomRecordConfigurationChange(tenantId, existing?.current || null, configuration, { root: captured.root, gate });
    const version = makeVersion(configuration, captured.summary, captured.actor), document: TenantCustomizationDocument = { current: configuration,
      versions: [...(existing?.versions ?? []), version].slice(-50), audit: [...(existing?.audit ?? []), makeAudit(configuration, captured.actor, captured.eventType, captured.summary)].slice(-300) };
    const path = configurationDocumentPath(tenantId, captured.root);
    await writeDefinitionJson(gate, { tenantId, root: captured.root, path, value: document, limit: CONFIGURATION_BYTES, beforeCommit: permission,
      validatePending: raw => { const pending = validateDocument(raw, tenantId); if (![existing?.current.version || 0, (existing?.current.version || 0) + 1].includes(pending.current.version)
        || existing && pending.current.version === existing.current.version && JSON.stringify(pending) !== JSON.stringify(existing)) definitionFailure(); } });
    return { path, document, version };
  });
  await permission(); return result;
}
