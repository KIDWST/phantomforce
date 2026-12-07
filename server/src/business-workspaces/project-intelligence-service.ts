/** Persisted advisory output. A durable claim precedes the one permitted inference. */
import { randomBytes } from "node:crypto";
import { IntelligenceActorSchema, IntelligenceSourceSchema, ProjectIntelligenceAnalyzeSchema, ProjectIntelligenceError, intelligenceFail as fail, intelligenceHash, type ProjectIntelligenceActor, type ProjectIntelligenceAnalysis, type ProjectIntelligenceSourceReader, type IntelligenceSourceView } from "./project-intelligence-schema.js";
import { ProjectInferenceError, type ProjectIntelligenceProvider } from "./project-intelligence-provider.js";
import type { ProjectIntelligenceStore } from "./project-intelligence-storage.js";

export function createProjectIntelligenceService(options: { store: ProjectIntelligenceStore; source: ProjectIntelligenceSourceReader; provider: ProjectIntelligenceProvider; now?: () => number }) {
  const { store, source, provider } = options, now = options.now || Date.now;
  const issued = new WeakMap<object, { actor: ProjectIntelligenceActor; sourceView: IntelligenceSourceView; version: number }>();
  const actorOf = (raw: ProjectIntelligenceActor) => Object.freeze(IntelligenceActorSchema.parse(structuredClone(raw)));
  function freeze<T>(value: T): Readonly<T> { if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
  function sourceFailure(error: unknown): never {
    const status = (error as { statusCode?: number })?.statusCode;
    fail(status === 403 ? "PROJECT_INTELLIGENCE_AUTHORITY" : status === 409 ? "PROJECT_INTELLIGENCE_CONFLICT" : "PROJECT_INTELLIGENCE_SOURCE_UNAVAILABLE", status === 403 ? 403 : status === 409 ? 409 : 503);
  }
  async function currentSource(view: IntelligenceSourceView) {
    try { await source.assertCurrent(view); } catch (error) { sourceFailure(error); }
  }
  async function preparePublication(view: IntelligenceSourceView) {
    try {
      const fence = await source.prepareViewFence(view);
      return () => { try { fence.assertCurrent(); } catch (error) { sourceFailure(error); } };
    } catch (error) { return sourceFailure(error); }
  }
  function publicAnalysis(row: ProjectIntelligenceAnalysis | undefined) {
    if (!row) return null;
    return { id: row.id, requestId: row.requestId, state: row.state === "in_progress" ? "attention" : row.state, sourceDigest: row.source.contentHash, formDigest: row.source.formDigest,
      result: structuredClone(row.result), provenance: structuredClone(row.provenance), createdAt: row.createdAt, updatedAt: row.updatedAt, errorCode: row.state === "in_progress" ? "unknown_outcome" : row.errorCode };
  }
  async function response(actor: ProjectIntelligenceActor, view: IntelligenceSourceView, preferredId?: string) {
    const state = await store.transaction(actor, "read", async tx => {
      const current = await provider.inspect(actor, tx.admit); await currentSource(view); await tx.admit(); tx.head();
      const matching = tx.doc.analyses.filter(a => a.source.submissionId === view.source.submissionId && a.source.contentHash === view.source.contentHash && a.source.formDigest === view.source.formDigest);
      const row = preferredId ? matching.find(a => a.id === preferredId) : matching.at(-1);
      if (preferredId && !row) fail("PROJECT_INTELLIGENCE_CONFLICT", 409);
      return { version: tx.doc.version, value: { source: structuredClone(view.source), readiness: current.readiness,
        automatic: { supported: false as const, enabled: false as const, reason: "explicit_standing_activation_required" }, analysis: publicAnalysis(row) } };
    });
    freeze(state.value); issued.set(state.value, { actor, sourceView: view, version: state.version }); return state.value;
  }
  async function get(rawActor: ProjectIntelligenceActor, id: string) {
    const actor = actorOf(rawActor), view = await source.read(actor, id); IntelligenceSourceSchema.parse(view.source); return response(actor, view);
  }
  async function analyze(rawActor: ProjectIntelligenceActor, id: string, raw: unknown) {
    const actor = actorOf(rawActor), input = ProjectIntelligenceAnalyzeSchema.parse(structuredClone(raw)), view = await source.read(actor, id);
    const expected = { ...view.source, revision: input.expectedRevision, formDigest: input.formDigest, contentHash: input.contentHash };
    const commandHash = intelligenceHash(["project-intelligence-command-v1", actor.userId, id, input.expectedRevision, input.formDigest, input.contentHash, input.requestId]);
    const analysisId = await store.transaction(actor, "analyze", async tx => {
      const prior = tx.doc.analyses.find(a => a.requestId === input.requestId);
      if (prior) {
        if (prior.actorId !== actor.userId || prior.commandHash !== commandHash || prior.source.submissionId !== id || view.source.contentHash !== prior.source.contentHash || view.source.formDigest !== prior.source.formDigest) fail("PROJECT_INTELLIGENCE_CONFLICT", 409);
        await currentSource(view); return prior.id;
      }
      if (view.source.revision !== input.expectedRevision || view.source.formDigest !== input.formDigest || view.source.contentHash !== input.contentHash) fail("PROJECT_INTELLIGENCE_CONFLICT", 409);
      if (tx.doc.analyses.length >= 1000) fail("PROJECT_INTELLIGENCE_CAPACITY", 409);
      const guard = async () => { await tx.admit(); await currentSource(view); await tx.admit(); tx.head(); };
      await guard(); const ready = await provider.inspect(actor, guard); await guard();
      const timestamp = new Date(now()).toISOString();
      const claim: ProjectIntelligenceAnalysis = { id: randomBytes(32).toString("base64url"), requestId: input.requestId, actorId: actor.userId, commandHash,
        source: expected, selection: ready.selection, state: ready.selection ? "in_progress" : "unavailable", result: null, provenance: null, createdAt: timestamp, updatedAt: timestamp, errorCode: ready.readiness.reason };
      const claimFence = await preparePublication(view);
      let document = await tx.save({ ...tx.doc, analyses: [...tx.doc.analyses, claim] }, claimFence);
      if (!ready.selection) return claim.id;
      let outcome: ProjectIntelligenceAnalysis;
      try {
        const generated = await provider.generate(actor, ready.selection, view.brief, guard);
        await guard(); await provider.assertSelection(actor, ready.selection, guard); await guard();
        outcome = { ...claim, state: "ready", result: generated.result, provenance: generated.provenance, errorCode: null, updatedAt: new Date(now()).toISOString() };
      } catch (error) {
        // Revocation or changed evidence cannot authorize a second write. The durable claim remains Attention.
        if (error instanceof ProjectIntelligenceError || typeof (error as { code?: string })?.code === "string" && /^(?:PROJECT_BOOKING_|PROJECT_INTELLIGENCE_)/u.test((error as { code: string }).code)) throw error;
        await guard();
        const known = error instanceof ProjectInferenceError;
        outcome = { ...claim, state: known && !error.providerCalled ? "unavailable" : "attention", errorCode: known ? error.code : "unknown_outcome", updatedAt: new Date(now()).toISOString() };
      }
      const outcomeFence = await preparePublication(view);
      document = await tx.save({ ...document, analyses: document.analyses.map(a => a.id === claim.id ? outcome : a) }, outcomeFence);
      return claim.id;
    });
    return response(actor, view, analysisId);
  }
  async function prepareViewFence(value: object) {
    const record = issued.get(value); if (!record) fail("PROJECT_INTELLIGENCE_AUTHORITY", 403);
    const sourceFence = await source.prepareViewFence(record.sourceView), ownFence = await store.prepareViewFence(record.actor, record.version);
    sourceFence.assertCurrent(); ownFence.assertCurrent();
    return Object.freeze({ assertCurrent() { if (issued.get(value) !== record) fail("PROJECT_INTELLIGENCE_CONFLICT", 409); sourceFence.assertCurrent(); ownFence.assertCurrent(); } });
  }
  return { get, analyze, prepareViewFence };
}
export type ProjectIntelligenceService = ReturnType<typeof createProjectIntelligenceService>;
