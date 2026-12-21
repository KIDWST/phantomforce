import { randomBytes } from "node:crypto";
import { z } from "zod";
import { ProjectFormDefinitionSchema, ProjectSubmitSchema, ProjectAttributionSchema, ProjectOpaque, ProjectStageSchema, ProjectDigest, projectLine, projectDefinition, projectPublished, projectHash, projectContentHash, isSportsProject, validateProjectAnswers, projectFail as fail,
  type ProjectBookingActor, type ProjectBookingDocument, type ProjectSubmission } from "./project-booking-schema.js";
import type { ProjectBookingStore, ProjectBookingViewFence } from "./project-booking-storage.js";
import type { ProjectBookingClientLinkWriter } from "./project-booking-client-link.js";

// Owner-visible labels use the established conservative token format. The bounded
// original UTM strings remain stored for exact campaign matching, but arbitrary
// caller text must not be echoed in the request list.
const sourceEvidenceToken = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u;
const sourceAttributionPattern = /^[A-Za-z0-9][A-Za-z0-9_.~ -]{0,179}$/u;
const campaignAttributionPattern = /^[A-Za-z0-9][A-Za-z0-9._/#~ -]{0,179}$/u;
function campaignAttributionToken(value: string) {
  return campaignAttributionPattern.test(value);
}
function reportableCampaignToken(value: string) {
  return campaignAttributionToken(value) && (sourceEvidenceToken.test(value) || /[._/#~-]/u.test(value)) ? value : "";
}
const sourceLandingOrigins = new Set(["https://chicagoshots.com", "https://www.chicagoshots.com"]);
const footballCoverageLanding = "/sports/football-coverage";
const basketballCoverageLanding = "/sports/basketball-coverage";
const sourceLandingPaths = new Set([
  "/", "/sports", "/sports/elgin-steelers-playoffs", footballCoverageLanding, basketballCoverageLanding,
  "/events", "/podcasts", "/weddings", "/brands", "/portfolio", "/reviews", "/request",
]);

export function sourceLandingPath(value: string) {
  if (!value) return "";
  try {
    const landing = new URL(value);
    const path = landing.pathname.replace(/\/index\.html$/u, "/").replace(/\/+$/u, "") || "/";
    if (!landing.username && !landing.password && sourceLandingOrigins.has(landing.origin) && sourceLandingPaths.has(path)) {
      return path;
    }
  } catch {
    // Older or malformed landing values cannot supply a label.
  }
  return "";
}

function sourceReferrerLabel(value: string) {
  if (!value) return "";
  try {
    const referrer = new URL(value);
    if (!["https:", "http:"].includes(referrer.protocol) || referrer.username || referrer.password) return "";
    if (referrer.hostname === "bing.com" || referrer.hostname.endsWith(".bing.com")) return "bing";
  } catch {
    // A malformed legacy referrer supplies no source label.
  }
  return "";
}

function sourceEvidenceFields(attribution: ProjectSubmission["attribution"]) {
  const token = (value: string) => sourceEvidenceToken.test(value) ? value : "";
  const evidence = {
    campaign: reportableCampaignToken(attribution.campaignTag) || reportableCampaignToken(attribution.utmCampaign),
    source: attribution.utmSource ? token(attribution.utmSource) : sourceReferrerLabel(attribution.referrerUrl),
    medium: token(attribution.utmMedium),
    ...(token(attribution.utmContent || "") ? { content: token(attribution.utmContent || "") } : {}),
    landingPath: sourceLandingPath(attribution.landingUrl),
  };
  return Object.values(evidence).some(Boolean) ? { sourceEvidence: evidence } : {};
}

const projectDateAnswer = z.string().date();
const requestLifetimeMs = 86_400_000;
const receiptLookupInput = z.object({
  idempotencyKey: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u),
}).strict();

function projectSubmissionKeyHash(idempotencyKey: string) {
  return projectHash(["project-submission-key-v1", idempotencyKey]);
}

function hasSportsDateRange(submission: ProjectSubmission) {
  if (!isSportsProject(submission.formSnapshot, submission.answers)) return false;
  const answerFor = (role: "dateStart" | "dateEnd") => {
    const field = submission.formSnapshot.fields.find(field => field.visible && field.role === role);
    return field ? submission.answers[field.id] : undefined;
  };
  const start = projectDateAnswer.safeParse(answerFor("dateStart"));
  const end = projectDateAnswer.safeParse(answerFor("dateEnd"));
  return start.success && end.success && end.data > start.data;
}

const clientLinkCommand = z.object({
  expectedRevision: z.number().int().positive().safe(),
  formDigest: ProjectDigest,
  contentHash: ProjectDigest,
  company: projectLine(160).optional(),
}).strict();
export function projectSubmissionSummary(row: ProjectSubmission, maximum = 1000) {
  const result = Object.create(null) as Record<string, string>;
  for (const role of ["name", "email", "phone", "projectType", "dateStart", "dateEnd", "timeStart", "timeEnd", "location", "budget", "brief", "deliverables", "reference"]) {
    const field = row.formSnapshot.fields.find(f => f.role === role), value = field ? row.answers[field.id] : undefined;
    result[role] = value === undefined ? "" : (Array.isArray(value) ? value.join(", ") : String(value)).slice(0, maximum);
  }
  return result;
}
export function createProjectBookingService(options: { store: ProjectBookingStore; now?: () => number; confirmBooking?: (actor: ProjectBookingActor, source: Readonly<ProjectSubmission>) => Promise<ProjectBookingViewFence> }) {
  const store = options.store, now = options.now || Date.now, views = new WeakMap<object, { actor: ProjectBookingActor | null; version: number; fence: ProjectBookingViewFence; calendarFence?: ProjectBookingViewFence }>();
  type Tx = Parameters<Parameters<ProjectBookingStore["transaction"]>[2]>[0];
  const issue = <T extends object>(tx: Tx, doc: ProjectBookingDocument, value: T, calendarFence?: ProjectBookingViewFence) => { views.set(value, { actor: tx.actor, version: doc.version, fence: tx.viewFence(), calendarFence }); return value; };
  const expect = (d: ProjectBookingDocument, expected: number) => { if (!Number.isSafeInteger(expected) || expected !== d.version) fail("PROJECT_BOOKING_CONFLICT", 409); };
  function status(doc: ProjectBookingDocument, offset = 0) {
    const rows = [...doc.submissions].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
    if (offset > rows.length) fail("PROJECT_BOOKING_INPUT", 400);
    const base = { version: doc.version, published: doc.published, draft: doc.draft ? { digest: doc.draft.digest, ...ProjectFormDefinitionSchema.parse(doc.draft.definition) } : null };
    const view = (s: ProjectSubmission) => ({ id: s.id, status: s.status, stage: s.stage, revision: s.revision, createdAt: s.createdAt, updatedAt: s.decisions.at(-1)?.createdAt || s.createdAt, formVersion: s.formVersion, formDigest: s.formDigest, summary: projectSubmissionSummary(s), answerCount: Object.keys(s.answers).length, sportsCoverage: s.sportsCoverage, ...sourceEvidenceFields(s.attribution) });
    const submissions: ReturnType<typeof view>[] = []; let bytes = Buffer.byteLength(JSON.stringify(base)) + 2048;
    for (const row of rows.slice(offset, offset + 100)) { const item = view(row), size = Buffer.byteLength(JSON.stringify(item)) + 1; if (bytes + size > 1572864) break; submissions.push(item); bytes += size; }
    return { ...base, submissions,
      counts: { totalSubmissions: rows.length, returnedSubmissions: submissions.length, offset, nextOffset: offset + submissions.length < rows.length ? offset + submissions.length : null }, limits: { submissions: 1000, storageBytes: 8388608, fields: 40, page: 100, responseBytes: 1572864 } };
  }
  function attribution(raw: unknown) { const result = ProjectAttributionSchema.parse(raw || {});
    if (!campaignAttributionToken(result.campaignTag)) result.campaignTag = "";
    if (!sourceAttributionPattern.test(result.utmSource)) result.utmSource = "";
    if (!sourceAttributionPattern.test(result.utmMedium)) result.utmMedium = "";
    if (!campaignAttributionToken(result.utmCampaign)) result.utmCampaign = "";
    if (result.utmContent !== undefined && !sourceEvidenceToken.test(result.utmContent)) delete result.utmContent;
    const url = (value: string, landing: boolean) => { if (!value) return ""; try { const u = new URL(value); if (!["https:", "http:"].includes(u.protocol) || u.username || u.password || landing && !["chicagoshots.com", "www.chicagoshots.com"].includes(u.hostname)) return ""; return landing ? u.origin + u.pathname : u.origin; } catch { return ""; } };
    result.landingUrl = url(result.landingUrl, true); result.referrerUrl = url(result.referrerUrl, false); return result;
  }
  const receipt = (tx: Tx, doc: ProjectBookingDocument, row: ProjectSubmission, replayed: boolean) => issue(tx, doc, { received: true, submission: { id: row.id, status: row.status, createdAt: row.createdAt, formVersion: row.formVersion }, message: row.formSnapshot.successMessage, replayed });
  return {
    summary: (actor: ProjectBookingActor) => store.transaction(actor, "read", tx => {
      const submissions = tx.doc.submissions;
      const checkedAt = now();
      const cutoff = checkedAt - 30 * 86_400_000;
      const recentSubmissions = submissions.filter(submission => {
        const receivedAt = Date.parse(submission.createdAt);
        return receivedAt >= cutoff && receivedAt <= checkedAt;
      });
      return issue(tx, tx.doc, {
        counts: {
          newSubmissions: submissions.filter(submission => submission.stage === "new").length,
          totalSubmissions: submissions.length,
          sportsLandingSubmissions: recentSubmissions.filter(submission => sourceLandingPath(submission.attribution.landingUrl) === "/sports").length,
          footballCoverageLandingSubmissions: recentSubmissions.filter(submission => sourceLandingPath(submission.attribution.landingUrl) === footballCoverageLanding).length,
          basketballCoverageLandingSubmissions: recentSubmissions.filter(submission => sourceLandingPath(submission.attribution.landingUrl) === basketballCoverageLanding).length,
          sportsDateRangeSubmissions: recentSubmissions.filter(hasSportsDateRange).length,
          sportsMultiDateSubmissions: recentSubmissions.filter(submission => submission.sportsCoverage === "multi-date").length,
        },
      });
    }),
    status: (actor: ProjectBookingActor, offset = 0) => store.transaction(actor, "read", tx => issue(tx, tx.doc, status(tx.doc, z.number().int().min(0).max(1000).parse(offset)))),
    publicForm: () => store.transaction(null, "read", tx => issue(tx, tx.doc, { form: tx.doc.published })),
    lookupReceipt: (raw: unknown) => {
      const { idempotencyKey } = receiptLookupInput.parse(raw);
      const keyHash = projectSubmissionKeyHash(idempotencyKey);
      return store.transaction(null, "read", tx => {
        const prior = tx.doc.submissions.find(submission => submission.keyHash === keyHash);
        const age = prior ? now() - Date.parse(prior.createdAt) : NaN;
        return issue(tx, tx.doc, { received: age >= 0 && age <= requestLifetimeMs });
      });
    },
    detail: (actor: ProjectBookingActor, rawId: string) => { const id = ProjectOpaque.parse(rawId); return store.transaction(actor, "read", tx => { const row = tx.doc.submissions.find(s => s.id === id); if (!row) fail("PROJECT_BOOKING_NOT_FOUND", 404);
      const { keyHash: _key, contentHash: _content, ...submission } = row; return issue(tx, tx.doc, { version: tx.doc.version, submission: { ...submission, summary: projectSubmissionSummary(row, 6000), ...sourceEvidenceFields(row.attribution) } }); }); },
    linkClient(actor: ProjectBookingActor, rawId: string, raw: unknown, write: ProjectBookingClientLinkWriter) {
      const id = ProjectOpaque.parse(rawId);
      const input = clientLinkCommand.parse(raw);
      return store.transaction(actor, "client-link", async tx => {
        const row = tx.doc.submissions.find(submission => submission.id === id);
        if (!row) fail("PROJECT_BOOKING_NOT_FOUND", 404);
        if (row.revision !== input.expectedRevision || row.formDigest !== input.formDigest || row.contentHash !== input.contentHash) {
          fail("PROJECT_BOOKING_CLIENT_SOURCE_CHANGED", 409);
        }
        const admit = async () => {
          await tx.admit();
          tx.head();
        };
        const result = await write(actor, Object.freeze(structuredClone(row)), input.company, admit);
        await admit();
        const { formVersion, formDigest, contentHash, revision } = row;
        return issue(tx, tx.doc, { ...result, source: { submissionId: id, formVersion, formDigest, contentHash, revision } });
      });
    },
    draft: (actor: ProjectBookingActor, expectedVersion: number, raw: unknown) => { const definition = ProjectFormDefinitionSchema.parse(structuredClone(raw)), digest = projectHash(definition); return store.transaction(actor, "draft", async tx => { expect(tx.doc, expectedVersion); const doc = await tx.save({ ...tx.doc, draft: { digest, definition } }); return issue(tx, doc, status(doc)); }); },
    publish: (actor: ProjectBookingActor, expectedVersion: number, draftDigest: string) => store.transaction(actor, "publish", async tx => { expect(tx.doc, expectedVersion); if (!tx.doc.draft || tx.doc.draft.digest !== draftDigest) fail("PROJECT_BOOKING_CONFLICT", 409);
      const published = projectPublished(ProjectFormDefinitionSchema.parse(tx.doc.draft.definition), tx.doc.published.version + 1, tx.doc.published.enabled), doc = await tx.save({ ...tx.doc, draft: null, published }); return issue(tx, doc, status(doc)); }),
    pause: (actor: ProjectBookingActor, expectedVersion: number, enabled: boolean) => { z.boolean().parse(enabled); return store.transaction(actor, "pause", async tx => { expect(tx.doc, expectedVersion); if (tx.doc.published.enabled === enabled) return issue(tx, tx.doc, status(tx.doc)); const doc = await tx.save({ ...tx.doc, published: { ...tx.doc.published, enabled } }); return issue(tx, doc, status(doc)); }); },
    stage: (actor: ProjectBookingActor, rawId: string, raw: unknown) => { const id = ProjectOpaque.parse(rawId), fields = z.object({ expectedVersion: z.number().int().positive().safe(), requestId: ProjectOpaque, stage: ProjectStageSchema }).strict().parse(structuredClone(raw));
      return store.transaction(actor, "stage", async tx => { const row = tx.doc.submissions.find(s => s.id === id); if (!row) fail("PROJECT_BOOKING_NOT_FOUND", 404);
        const contentHash = projectHash(["project-stage-v1", id, actor.userId, fields.expectedVersion, fields.stage, fields.requestId]), prior = row.decisions.find(d => d.requestId === fields.requestId);
        if (prior) { if (prior.contentHash !== contentHash || prior.actorId !== actor.userId) fail("PROJECT_BOOKING_CONFLICT", 409); return issue(tx, tx.doc, { ...status(tx.doc), decision: prior, replayed: true }); }
        if (row.revision !== fields.expectedVersion) fail("PROJECT_BOOKING_CONFLICT", 409); if (row.decisions.length >= 100) fail("PROJECT_BOOKING_CAPACITY", 409);
        let calendarFence: ProjectBookingViewFence | undefined;
        if (fields.stage === "booked") {
          if (!options.confirmBooking) fail("PROJECT_BOOKING_CALENDAR_REQUIRED", 409);
          calendarFence = await options.confirmBooking(actor, Object.freeze(structuredClone(row)));
          if (!calendarFence || typeof calendarFence.assertCurrent !== "function") fail("PROJECT_BOOKING_CALENDAR_REQUIRED", 409);
          await tx.admit(); tx.head(); calendarFence.assertCurrent();
        }
        const decision = { id: randomBytes(32).toString("base64url"), requestId: fields.requestId, actorId: actor.userId, expectedVersion: fields.expectedVersion, revision: row.revision + 1, from: row.stage, to: fields.stage, createdAt: new Date(now()).toISOString(), contentHash }, updated = { ...row, revision: row.revision + 1, stage: fields.stage, decisions: [...row.decisions, decision] }, doc = await tx.save({ ...tx.doc, submissions: tx.doc.submissions.map(s => s.id === id ? updated : s) }, calendarFence ? () => calendarFence!.assertCurrent() : undefined);
        return issue(tx, doc, { ...status(doc), decision, replayed: false }, calendarFence); }); },
    submit: (raw: unknown) => { const fields = ProjectSubmitSchema.parse(structuredClone(raw)); if (fields.website) return Promise.resolve({ received: false });
      return store.transaction(null, "submit", async tx => { const keyHash = projectSubmissionKeyHash(fields.idempotencyKey), prior = tx.doc.submissions.find(s => s.keyHash === keyHash), source = attribution(fields.attribution);
        if (prior) { if (fields.formVersion !== prior.formVersion || fields.formDigest !== prior.formDigest) fail("PROJECT_BOOKING_CONFLICT", 409);
          const answers = validateProjectAnswers(projectDefinition(prior.formSnapshot), fields.answers, fields.sportsCoverage);
          if (projectContentHash(prior.formSnapshot, answers, source, fields.sportsCoverage) !== prior.contentHash) fail("PROJECT_BOOKING_CONFLICT", 409); return receipt(tx, tx.doc, prior, true); }
        if (!tx.doc.published.enabled) fail("PROJECT_BOOKING_PAUSED", 409);
        if (fields.formVersion !== tx.doc.published.version || fields.formDigest !== tx.doc.published.digest) fail("PROJECT_BOOKING_CONFLICT", 409);
        const elapsed = now() - fields.startedAt;
        if (elapsed < 1500) fail("PROJECT_BOOKING_INPUT", 400);
        const answers = validateProjectAnswers(projectDefinition(tx.doc.published), fields.answers, fields.sportsCoverage);
        if (elapsed > requestLifetimeMs) fail("PROJECT_BOOKING_EXPIRED", 409);
        if (tx.doc.submissions.length >= 1000) fail("PROJECT_BOOKING_CAPACITY", 409);
        const row: ProjectSubmission = { id: randomBytes(32).toString("base64url"), keyHash, contentHash: projectContentHash(tx.doc.published, answers, source, fields.sportsCoverage), status: "requested", stage: "new", revision: 1, decisions: [], createdAt: new Date(now()).toISOString(), formVersion: tx.doc.published.version, formDigest: tx.doc.published.digest, formSnapshot: structuredClone(tx.doc.published), answers, attribution: source, sportsCoverage: fields.sportsCoverage }, doc = await tx.save({ ...tx.doc, submissions: [...tx.doc.submissions, row] }); return receipt(tx, doc, row, false);
      }); },
    async prepareViewFence(value: object) { const saved = views.get(value); if (!saved) fail("PROJECT_BOOKING_VIEW_CHANGED", 409); const fence = await store.prepareViewFence(saved.actor, saved.version); saved.fence.assertCurrent(); saved.calendarFence?.assertCurrent(); return { assertCurrent() { fence.assertCurrent(); saved.calendarFence?.assertCurrent(); } }; },
  };
}
export type ProjectBookingService = ReturnType<typeof createProjectBookingService>;
