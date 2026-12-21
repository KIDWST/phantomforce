/** Versioned project briefs, not appointments. No executable fields or provider authority. */
import { createHash } from "node:crypto";
import { z } from "zod";
export const projectLine = (max: number, min = 0) => z.string().trim().min(min).max(max).regex(/^[^\u0000-\u001f\u007f]*$/u);
const prose = (max: number) => z.string().trim().max(max).refine(s => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(s)).transform(s => s.replace(/\r\n/gu, "\n"));
export const ProjectOpaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), ProjectDigest = z.string().regex(/^[a-f0-9]{64}$/u);
export const ProjectActorSchema = z.object({ tenantId: z.literal("client-chicagoshots"), userId: projectLine(180, 1), authSessionId: projectLine(180, 1) }).strict();
export type ProjectBookingActor = z.infer<typeof ProjectActorSchema>;
export const PROJECT_FIELD_TYPES = ["text", "textarea", "email", "phone", "url", "number", "date", "time", "select", "multiselect", "checkbox"] as const;
export const PROJECT_ROLE_TYPES = { name: ["text"], email: ["email"], phone: ["phone", "text"], projectType: ["text", "select"], dateStart: ["date"], dateEnd: ["date"], timeStart: ["time"], timeEnd: ["time"], location: ["text", "textarea"], budget: ["text", "number", "select"], brief: ["text", "textarea"], deliverables: ["text", "textarea", "select", "multiselect"], reference: ["url", "textarea"] } as const;
export const ProjectFieldSchema = z.object({ id: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/u), type: z.enum(PROJECT_FIELD_TYPES), label: projectLine(180, 1), help: prose(1000).default(""), placeholder: projectLine(300).default(""),
  required: z.boolean(), visible: z.boolean(), options: z.array(projectLine(180, 1)).max(60).default([]), role: z.enum(["name", "email", "phone", "projectType", "dateStart", "dateEnd", "timeStart", "timeEnd", "location", "budget", "brief", "deliverables", "reference"]).optional() }).strict();
export const ProjectFormDefinitionSchema = z.object({ title: projectLine(160, 1), intro: prose(4000), submitLabel: projectLine(80, 1), successMessage: prose(1000).refine(s => !!s), fields: z.array(ProjectFieldSchema).max(40) }).strict().superRefine((form, ctx) => {
  if (Buffer.byteLength(JSON.stringify(form)) > 262144) ctx.addIssue({ code: "custom", message: "The form exceeds its explicit size limit." });
  const ids = new Set<string>(), roles = new Set<string>();
  for (const f of form.fields) {
    if (["__proto__", "constructor", "prototype"].includes(f.id) || ids.has(f.id) || f.required && !f.visible || new Set(f.options).size !== f.options.length
      || ["select", "multiselect"].includes(f.type) && !f.options.length || !["select", "multiselect"].includes(f.type) && f.options.length
      || f.role && (roles.has(f.role) || !(PROJECT_ROLE_TYPES[f.role] as readonly string[]).includes(f.type))) ctx.addIssue({ code: "custom", message: "Check field IDs, roles, visibility and choices." });
    ids.add(f.id); if (f.role) roles.add(f.role);
  }
});
export type ProjectFormDefinition = z.infer<typeof ProjectFormDefinitionSchema>;
export const projectHash = (value: unknown) => { const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, canonical(x)])) : v; return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex"); };
export const PROJECT_FORM_ID = createHash("sha256").update("phantomforce/project-form/client-chicagoshots/v1").digest("base64url");
export function projectPublished(definition: ProjectFormDefinition, version: number, enabled: boolean) { return { ...definition, formId: PROJECT_FORM_ID, version, enabled, digest: projectHash(["project-form-v1", PROJECT_FORM_ID, version, definition]) }; }
export const ProjectPublishedSchema = z.object({ title: projectLine(160, 1), intro: prose(4000), submitLabel: projectLine(80, 1), successMessage: prose(1000), fields: z.array(ProjectFieldSchema).max(40), formId: z.literal(PROJECT_FORM_ID), version: z.number().int().positive().safe(), enabled: z.boolean(), digest: ProjectDigest }).strict();
export type ProjectPublishedForm = z.infer<typeof ProjectPublishedSchema>;
export function defaultProjectDefinition(): ProjectFormDefinition {
  const field = (id: string, type: typeof PROJECT_FIELD_TYPES[number], label: string, role?: keyof typeof PROJECT_ROLE_TYPES, required = false, help = "", options: string[] = []) => ({ id, type, label, help, placeholder: "", required, visible: true, options, ...(role ? { role } : {}) });
  return ProjectFormDefinitionSchema.parse({ title: "Tell us about your project", intro: "Describe what you are making, what needs to be captured, and what you want the finished work to do. Share as much detail as you can. Dates are requests until ChicagoShots confirms the project.", submitLabel: "Send project request", successMessage: "Your project request is saved with ChicagoShots. We will review your brief and follow up about the project, dates and next steps. Your project is not yet confirmed.", fields: [
    field("project_type", "select", "What are we creating?", "projectType", true, "", ["Wedding or milestone", "Conference or event", "Podcast or expert series", "Sports or athlete", "Brand or business content", "Other production"]),
    field("project_brief", "textarea", "Describe exactly what you are doing", "brief", true, "What is happening, who is involved, what must we capture, and what matters most?"),
    field("goals", "textarea", "What should the finished work achieve?", undefined, false, "Audience, story, mood, style, where it will be used, and what success looks like."),
    field("deliverables", "multiselect", "What would you like delivered?", "deliverables", false, "Choose any that fit, then explain anything else in your brief.", ["Highlight film", "Full-length film", "Edited photos", "Social clips", "Podcast episode", "Raw footage", "Other / need guidance"]),
    field("timing", "select", "How firm are your dates?", undefined, false, "", ["Flexible / not decided", "One preferred date", "Several dates or a date range"]),
    field("date_start", "date", "Preferred project date / first date", "dateStart"), field("date_end", "date", "Last date, if more than one day", "dateEnd"),
    field("time_start", "time", "Approximate start time, if known", "timeStart"), field("time_end", "time", "Approximate end time, if known", "timeEnd"),
    field("location", "text", "Where is the project happening?", "location", false, "Venue, city, travel or remote-production details."),
    field("budget", "text", "Budget or working range", "budget", false, "Optional; tell us the scope and priorities if the budget is not decided."),
    field("references", "textarea", "References, examples or useful links", "reference", false, "Inspiration, shared folders, shot lists or examples."),
    field("name", "text", "Your name / organization", "name", true), field("email", "email", "Email for the project", "email", true), field("phone", "phone", "Phone, if you prefer", "phone"),
  ] });
}
const answer = z.union([z.string().max(6000), z.number().finite(), z.boolean(), z.array(projectLine(180)).max(60)]);
export const ProjectAnswersSchema = z.record(z.string(), answer).refine(v => Object.keys(v).length <= 40 && Buffer.byteLength(JSON.stringify(v)) <= 65536);
export type ProjectAnswers = z.infer<typeof ProjectAnswersSchema>;
export const ProjectSportsCoverageSchema = z.enum(["single-game", "multi-date"]);
type ProjectSportsCoverage = z.infer<typeof ProjectSportsCoverageSchema>;
export function isSportsProject(form: ProjectFormDefinition, answers: ProjectAnswers) {
  const projectType = form.fields.find(field => field.visible && field.role === "projectType");
  return projectType !== undefined && answers[projectType.id] === "Sports or athlete";
}
export function validateProjectAnswers(form: ProjectFormDefinition, raw: unknown, sportsCoverage?: ProjectSportsCoverage): ProjectAnswers {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || ![Object.prototype, null].includes(Object.getPrototypeOf(raw))) projectFail("PROJECT_BOOKING_INPUT", 400);
  const values = ProjectAnswersSchema.parse(structuredClone(raw)), result: ProjectAnswers = Object.create(null), fields = new Map(form.fields.map(f => [f.id, f]));
  for (const [id, input] of Object.entries(values)) {
    const f = fields.get(id); if (!f || !f.visible || ["__proto__", "constructor", "prototype"].includes(id)) projectFail("PROJECT_BOOKING_INPUT", 400);
    const value = typeof input === "string" ? input.trim().replace(/\r\n/gu, "\n") : input;
    const empty = value === "" || Array.isArray(value) && !value.length;
    if (empty && !f.required && (Array.isArray(value) ? f.type === "multiselect" : !["multiselect", "checkbox", "number"].includes(f.type))) { result[id] = value; continue; }
    if (typeof value === "string" && /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) projectFail("PROJECT_BOOKING_INPUT", 400);
    const string = typeof value === "string";
    let valid = false;
    switch (f.type) {
      case "text": valid = string && value.length <= 1000 && !/[\r\n]/u.test(value); break;
      case "textarea": valid = string && value.length <= 6000; break;
      case "email": valid = string && value.length <= 254 && z.string().email().safeParse(value).success; break;
      case "phone": valid = string && value.length <= 80 && !/[\r\n]/u.test(value); break;
      case "url": try { const u = new URL(String(value)); valid = string && value.length <= 2048 && ["https:", "http:"].includes(u.protocol) && !u.username && !u.password; } catch {} break;
      case "number": valid = typeof value === "number" && Number.isFinite(value); break;
      case "date": valid = string && /^\d{4}-\d{2}-\d{2}$/u.test(value) && Number.isFinite(Date.parse(value + "T12:00Z")) && new Date(value + "T12:00Z").toISOString().slice(0, 10) === value; break;
      case "time": valid = string && /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value); break;
      case "select": valid = string && f.options.includes(value); break;
      case "multiselect": valid = Array.isArray(value) && value.every(v => f.options.includes(v)) && new Set(value).size === value.length; break;
      case "checkbox": valid = typeof value === "boolean" && (!f.required || value); break;
    }
    if (!valid || f.required && empty) projectFail("PROJECT_BOOKING_INPUT", 400); result[id] = value;
  }
  for (const f of form.fields) if (f.visible && f.required && !Object.hasOwn(result, f.id)) projectFail("PROJECT_BOOKING_INPUT", 400);
  const byRole = (role: string) => { const f = form.fields.find(f => f.role === role); return f ? result[f.id] : undefined; };
  if (byRole("dateStart") && byRole("dateEnd") && String(byRole("dateEnd")) < String(byRole("dateStart"))) projectFail("PROJECT_BOOKING_INPUT", 400);
  if (sportsCoverage !== undefined && !isSportsProject(form, result)) projectFail("PROJECT_BOOKING_INPUT", 400);
  return result;
}
export const ProjectAttributionSchema = z.object({ campaignTag: projectLine(180).default(""), utmSource: projectLine(120).default(""), utmMedium: projectLine(120).default(""), utmCampaign: projectLine(180).default(""), utmContent: projectLine(80).optional(), landingUrl: projectLine(800).default(""), referrerUrl: projectLine(800).default("") }).strict();
export const ProjectSubmitSchema = z.object({ idempotencyKey: projectLine(180, 8), formId: z.literal(PROJECT_FORM_ID), formVersion: z.number().int().positive().safe(), formDigest: ProjectDigest, answers: z.unknown(), website: projectLine(300).default(""), startedAt: z.number().int().positive().safe(), attribution: ProjectAttributionSchema.optional(), sportsCoverage: ProjectSportsCoverageSchema.optional() }).strict();
export const ProjectStageSchema = z.enum(["new", "reviewing", "qualified", "booked", "closed"]);
export const ProjectDecisionSchema = z.object({ id: ProjectOpaque, requestId: ProjectOpaque, actorId: projectLine(180, 1), expectedVersion: z.number().int().positive().safe(), revision: z.number().int().positive().safe(), from: ProjectStageSchema, to: ProjectStageSchema, createdAt: z.string().datetime(), contentHash: ProjectDigest }).strict();
export const ProjectSubmissionSchema = z.object({ id: ProjectOpaque, keyHash: ProjectDigest, contentHash: ProjectDigest, status: z.literal("requested"), createdAt: z.string().datetime(), formVersion: z.number().int().positive().safe(), formDigest: ProjectDigest,
  formSnapshot: ProjectPublishedSchema, answers: ProjectAnswersSchema, attribution: ProjectAttributionSchema, sportsCoverage: ProjectSportsCoverageSchema.optional(), stage: ProjectStageSchema, revision: z.number().int().positive().safe(), decisions: z.array(ProjectDecisionSchema).max(100) }).strict();
export const ProjectBookingDocumentSchema = z.object({ schemaVersion: z.literal(1), tenantId: z.literal("client-chicagoshots"), version: z.number().int().nonnegative().safe(),
  published: ProjectPublishedSchema, draft: z.object({ digest: ProjectDigest, definition: z.unknown() }).strict().nullable(), submissions: z.array(ProjectSubmissionSchema).max(1000) }).strict();
export type ProjectBookingDocument = z.infer<typeof ProjectBookingDocumentSchema>;
export type ProjectSubmission = z.infer<typeof ProjectSubmissionSchema>;
export function emptyProjectDocument(): ProjectBookingDocument { return { schemaVersion: 1, tenantId: "client-chicagoshots", version: 0, published: projectPublished(defaultProjectDefinition(), 1, true), draft: null, submissions: [] }; }
export function projectDefinition(p: ProjectPublishedForm) { return ProjectFormDefinitionSchema.parse({ title: p.title, intro: p.intro, submitLabel: p.submitLabel, successMessage: p.successMessage, fields: p.fields }); }
export function projectContentHash(form: ProjectPublishedForm, answers: ProjectAnswers, attribution: z.infer<typeof ProjectAttributionSchema>, sportsCoverage?: ProjectSportsCoverage) {
  // Empty or absent post labels have the historical identity so old receipts
  // still validate. A populated UTM content label is part of new receipt identity.
  const { utmContent, ...legacyAttribution } = attribution;
  const source = utmContent ? { ...legacyAttribution, utmContent } : legacyAttribution;
  const identity = [form.formId, form.version, form.digest, answers, source];
  return sportsCoverage === undefined
    ? projectHash(["project-submission-v1", ...identity])
    : projectHash(["project-submission-v2", ...identity, sportsCoverage]);
}
export function validateProjectDocument(doc: ProjectBookingDocument) {
  try {
    const validate = (p: ProjectPublishedForm) => { if (p.digest !== projectPublished(projectDefinition(p), p.version, p.enabled).digest) projectFail(); };
    validate(doc.published);
    if (doc.draft && projectHash(ProjectFormDefinitionSchema.parse(doc.draft.definition)) !== doc.draft.digest) projectFail();
    if (new Set(doc.submissions.map(s => s.id)).size !== doc.submissions.length || new Set(doc.submissions.map(s => s.keyHash)).size !== doc.submissions.length) projectFail();
    for (const row of doc.submissions) { validate(row.formSnapshot); const answers = validateProjectAnswers(projectDefinition(row.formSnapshot), row.answers, row.sportsCoverage);
      if (row.formVersion !== row.formSnapshot.version || row.formDigest !== row.formSnapshot.digest || !row.formSnapshot.enabled || row.contentHash !== projectContentHash(row.formSnapshot, answers, row.attribution, row.sportsCoverage) || row.revision !== row.decisions.length + 1 || new Set(row.decisions.map(d => d.requestId)).size !== row.decisions.length) projectFail();
      let stage = "new"; for (const [i, d] of row.decisions.entries()) { if (d.expectedVersion !== i + 1 || d.revision !== i + 2 || d.from !== stage || d.contentHash !== projectHash(["project-stage-v1", row.id, d.actorId, d.expectedVersion, d.to, d.requestId])) projectFail(); stage = d.to; } if (row.stage !== stage) projectFail(); }
  } catch { projectFail(); }
}
const clientLinkErrors: Record<string, string> = {
  PROJECT_BOOKING_CLIENT_IDENTITY_REQUIRED: "This request needs a saved name and email that can be used in Clients.",
  PROJECT_BOOKING_CLIENT_MATCH_AMBIGUOUS: "More than one saved contact uses this email. Review the contacts in CRM.",
  PROJECT_BOOKING_CLIENT_MATCH_NOT_ACTIVE: "This request matches a saved contact that is not an active client. Review the contact in CRM.",
  PROJECT_BOOKING_CLIENT_LINK_CHANGED: "The client previously linked to this request could not be verified. Review the contact in CRM.",
  PROJECT_BOOKING_CLIENT_SOURCE_CHANGED: "The saved request changed. Refresh and review the request before saving its client.",
};
export class ProjectBookingError extends Error { constructor(public readonly code: string, public readonly statusCode = 503) { super(clientLinkErrors[code] || ({ PROJECT_BOOKING_INPUT: "Check the project form fields.", PROJECT_BOOKING_EXPIRED: "This form has expired. Review your answers before sending again.", PROJECT_BOOKING_CONFLICT: "This form changed. Refresh it before sending a new project request.", PROJECT_BOOKING_PAUSED: "This project form is not accepting new requests right now.", PROJECT_BOOKING_CALENDAR_REQUIRED: "Connect and verify the project calendar before confirming this booking.", PROJECT_BOOKING_AUTHORITY: "Current ChicagoShots manager access is required.", PROJECT_BOOKING_CAPACITY: "The project form has reached its saved capacity. Contact ChicagoShots directly." } as Record<string, string>)[code] || "Project requests could not be verified. Saved briefs were preserved."); this.name = "ProjectBookingError"; } }
export function projectFail(code = "PROJECT_BOOKING_UNAVAILABLE", status = 503): never { throw new ProjectBookingError(code, status); }
