/** Advisory model output only. This schema grants no send, calendar or pricing authority. */
import { z } from "zod";
import { ProjectActorSchema, ProjectOpaque, ProjectDigest, projectLine, projectHash } from "./project-booking-schema.js";
export { ProjectActorSchema as IntelligenceActorSchema, projectHash as intelligenceHash };
export type ProjectIntelligenceActor = z.infer<typeof ProjectActorSchema>;
const text = (max: number) => z.string().trim().min(1).max(max).refine(s => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(s));
export const ProjectIntelligenceResultSchema = z.object({ summary: text(2000), scope: text(4000), deliverables: z.array(text(400)).max(20), missingDetails: z.array(text(600)).max(12), risks: z.array(text(600)).max(12), followUpQuestions: z.array(text(600)).max(12), pricingFactors: z.array(text(600)).max(12) }).strict().refine(v => Buffer.byteLength(JSON.stringify(v)) <= 32768);
export const IntelligenceSourceSchema = z.object({ submissionId: ProjectOpaque, revision: z.number().int().positive().safe(), formVersion: z.number().int().positive().safe(), formDigest: ProjectDigest, contentHash: ProjectDigest }).strict();
export type IntelligenceSource = z.infer<typeof IntelligenceSourceSchema>;
export type IntelligenceSourceView = Readonly<{ source: IntelligenceSource; brief: Readonly<{ title: string; fields: readonly Readonly<{ id: string; label: string; type: string; value: string | number | boolean | string[] }>[] }> }>;
export type ProjectIntelligenceSourceReader = { read(actor: ProjectIntelligenceActor, id: string): Promise<IntelligenceSourceView>; assertCurrent(view: IntelligenceSourceView): Promise<void>; prepareViewFence(view: IntelligenceSourceView): Promise<{ assertCurrent(): void }> };
export const IntelligenceProviderSchema = z.enum(["deepseek_api", "openrouter_glm", "local_ollama"]);
export const IntelligenceSelectionSchema = z.object({ provider: IntelligenceProviderSchema, model: projectLine(180, 1), routeVersion: z.number().int().positive().safe(), fingerprint: ProjectDigest }).strict();
export type IntelligenceSelection = z.infer<typeof IntelligenceSelectionSchema>;
export const IntelligenceUsageSchema = z.object({ inputTokens: z.number().int().nonnegative().safe().nullable(), outputTokens: z.number().int().nonnegative().safe().nullable(), totalTokens: z.number().int().nonnegative().safe().nullable() }).strict();
export const IntelligenceProvenanceSchema = z.object({ provider: IntelligenceProviderSchema, model: projectLine(180, 1), routeVersion: z.number().int().positive().safe(), generatedAt: z.string().datetime(), providerCalled: z.literal(true), usage: IntelligenceUsageSchema }).strict();
export const IntelligenceErrorCodeSchema = z.enum(["route_not_saved", "unsupported_provider", "model_not_configured", "credential_missing", "credential_unavailable", "local_unavailable", "provider_failed", "invalid_response", "input_too_large", "unknown_outcome"]);
export const ProjectIntelligenceAnalysisSchema = z.object({ id: ProjectOpaque, requestId: ProjectOpaque, actorId: projectLine(180, 1), commandHash: ProjectDigest, source: IntelligenceSourceSchema,
  selection: IntelligenceSelectionSchema.nullable(), state: z.enum(["ready", "unavailable", "attention", "in_progress"]), result: ProjectIntelligenceResultSchema.nullable(), provenance: IntelligenceProvenanceSchema.nullable(),
  createdAt: z.string().datetime(), updatedAt: z.string().datetime(), errorCode: IntelligenceErrorCodeSchema.nullable() }).strict();
export const ProjectIntelligenceDocumentSchema = z.object({ schemaVersion: z.literal(1), tenantId: z.literal("client-chicagoshots"), version: z.number().int().nonnegative().safe(), analyses: z.array(ProjectIntelligenceAnalysisSchema).max(1000) }).strict();
export type ProjectIntelligenceDocument = z.infer<typeof ProjectIntelligenceDocumentSchema>;
export type ProjectIntelligenceAnalysis = z.infer<typeof ProjectIntelligenceAnalysisSchema>;
export const ProjectIntelligenceAnalyzeSchema = z.object({ expectedRevision: z.number().int().positive().safe(), formDigest: ProjectDigest, contentHash: ProjectDigest, requestId: ProjectOpaque }).strict();
export class ProjectIntelligenceError extends Error { constructor(public readonly code: string, public readonly statusCode = 503) { super(code === "PROJECT_INTELLIGENCE_AUTHORITY" ? "Current ChicagoShots manager access is required." : code === "PROJECT_INTELLIGENCE_INPUT" ? "Check the analysis request." : code === "PROJECT_INTELLIGENCE_CONFLICT" ? "This project or analysis changed. Refresh before continuing." : code === "PROJECT_INTELLIGENCE_CAPACITY" ? "Saved analysis capacity has been reached. Existing reviews were preserved." : "Project analysis could not be verified. Your project brief was preserved."); this.name = "ProjectIntelligenceError"; } }
export function intelligenceFail(code = "PROJECT_INTELLIGENCE_UNAVAILABLE", status = 503): never { throw new ProjectIntelligenceError(code, status); }
export function validateIntelligenceDocument(doc: ProjectIntelligenceDocument) {
  if (new Set(doc.analyses.map(a => a.id)).size !== doc.analyses.length || new Set(doc.analyses.map(a => a.requestId)).size !== doc.analyses.length) intelligenceFail();
  for (const a of doc.analyses) {
    if (Date.parse(a.updatedAt) < Date.parse(a.createdAt) || a.state === "in_progress" && (!a.selection || a.errorCode) || a.state === "ready" && (!a.result || !a.provenance || !a.selection || a.provenance.provider !== a.selection.provider || a.provenance.model !== a.selection.model || a.provenance.routeVersion !== a.selection.routeVersion || a.errorCode)
      || a.state !== "ready" && (a.result || a.provenance) || a.commandHash !== projectHash(["project-intelligence-command-v1", a.actorId, a.source.submissionId, a.source.revision, a.source.formDigest, a.source.contentHash, a.requestId])) intelligenceFail();
  }
}
