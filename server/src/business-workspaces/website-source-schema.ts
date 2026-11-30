import { z } from "zod";

export const WEBSITE_SOURCE_LIMITS = Object.freeze({ installations: 20, lifetimeInstallations: 100, bytes: 8 * 1024 * 1024, dedupReceipts: 20000, dedupWindowMs: 86400000, days: 30, idempotencyReceipts: 100 });
export const WebsiteSourceEvent = z.enum(["page_view", "contact_open"]);
const integer = z.number().int().nonnegative().safe(), positive = integer.positive(), stamp = z.string().datetime(), opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), hash = z.string().regex(/^[a-f0-9]{64}$/u),
  line = z.string().trim().min(1).max(120).refine(value => !/[\u0000-\u001f\u007f]/u.test(value));
export const WebsiteSourceCreateInput = z.object({ expectedVersion: z.literal(0), idempotencyKey: z.string().min(8).max(180).regex(/^[\x21-\x7e]+$/u), label: line, origin: z.string().min(1).max(2048), contactEnabled: z.boolean().optional().default(false) }).strict();
export const WebsiteSourcePatchInput = z.object({ expectedVersion: positive, label: line.optional(), enabled: z.boolean().optional(), contactEnabled: z.boolean().optional() }).strict().refine(value => Object.keys(value).length > 1);
export const WebsiteSourceVersionInput = z.object({ expectedVersion: positive }).strict();
export const WebsiteSourceEventInput = z.object({ eventId: opaque, event: WebsiteSourceEvent }).strict();
export const WebsiteSourceDaySchema = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u), page_view: integer, contact_open: integer, lastReceivedAt: stamp }).strict();
export const WebsiteSourceRowSchema = z.object({ id: z.string().uuid(), installationId: opaque, publicId: opaque, version: positive, label: line, origin: z.string().url().max(2048), enabled: z.boolean(),
  createdAt: stamp, updatedAt: stamp, removedAt: stamp.nullable(), lastReceivedAt: stamp.nullable(), currentPublicLastReceivedAt: stamp.nullable(), contact: z.object({ enabled: z.boolean(), formId: opaque.nullable() }).strict(), days: z.array(WebsiteSourceDaySchema).max(WEBSITE_SOURCE_LIMITS.days) }).strict();
export const WebsiteSourceDocumentSchema = z.object({ schemaVersion: z.literal(1), tenantId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u), revision: integer, configurationRevision: integer, updatedAt: stamp.nullable(), installations: z.array(WebsiteSourceRowSchema).max(WEBSITE_SOURCE_LIMITS.lifetimeInstallations),
  receipts: z.array(z.object({ keyHash: hash, installationId: opaque, event: WebsiteSourceEvent, receivedAt: stamp, expiresAt: stamp }).strict()).max(WEBSITE_SOURCE_LIMITS.dedupReceipts),
  createReceipts: z.array(z.object({ keyHash: hash, contentHash: hash, id: z.string().uuid() }).strict()).max(WEBSITE_SOURCE_LIMITS.idempotencyReceipts),
}).strict();
export type WebsiteSourceDocument = z.infer<typeof WebsiteSourceDocumentSchema>;
export type WebsiteSourceDay = z.infer<typeof WebsiteSourceDaySchema>;
export type WebsiteSourceRow = z.infer<typeof WebsiteSourceRowSchema>;
export type WebsiteSourceCoverage = { partial: true; verification: "browser_reported"; missingDays: "unavailable"; dedupWindowMs: number; atCapacity: boolean; lastReceivedAt: string | null };
export type WebsiteSourceContact = { enabled: boolean; formId: string | null; url: string | null; available: boolean; state: "not_configured" | "paused" | "available" };
export type WebsiteSourceInstallation = Omit<WebsiteSourceRow, "days" | "removedAt" | "contact"> & { state: "paused" | "waiting" | "receiving"; contact: WebsiteSourceContact; coverage: WebsiteSourceCoverage };
export type WebsiteSourceList = { revision: number; configurationRevision: number; installations: WebsiteSourceInstallation[]; limits: typeof WEBSITE_SOURCE_LIMITS; capacity: { nonremoved: number; lifetime: number; remainingCreations: number } };
export type WebsiteSourceAggregate = { revision: number; configurationRevision: number; observedAt: string; window: { startDate: string; endDate: string; timeZone: "UTC" }; installations: Array<Pick<WebsiteSourceInstallation, "id" | "installationId" | "version" | "label" | "origin" | "enabled" | "lastReceivedAt" | "currentPublicLastReceivedAt" | "state" | "coverage"> & { days: WebsiteSourceDay[] }> };
export type PublicWebsiteInstallation = { origin: string; publicId: string; enabled: true; contact: Pick<WebsiteSourceContact, "available" | "url" | "state">; coverage: { partial: true; verification: "browser_reported" } };
export type WebsiteSourceEventReceipt = { received: true; duplicate: boolean };
