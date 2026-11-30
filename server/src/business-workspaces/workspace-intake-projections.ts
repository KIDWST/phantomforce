/** Request-actor-only first-party intake views. Bodies/triage stay in their
 * canonical intake document; generic Inbox and chart stores save no copies. */
import { createHash } from "node:crypto";
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import { businessError } from "./business-scope.js";
import { OperationsInboxTriageInput, type OperationsInboxEphemeralAdapter, type OperationsInboxEphemeralSnapshot, type OperationsInboxItem, type OperationsInboxRequestActor } from "./operations-inbox.js";
import { analyticsCandidateId, type AnalyticsLinkedCandidate, type AnalyticsSourceAdapter } from "./analytics-source-projections.js";
import { readWorkspaceIntakeSubmissions, triageWorkspaceIntake, prepareWorkspaceIntakeViewFence, WORKSPACE_INTAKE_LIMITS, validWorkspaceIntakeTenant, type WorkspaceIntakeSubmission } from "./workspace-intake-store.js";

export type WorkspaceIntakeProjectionOptions = { root?: string; now?: () => number; loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
  categories?: (tenantId: string) => Promise<Array<{ id: string; name?: string }>> };
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex"), sourceId = "hosted-intake", adapterId = "hosted-intake", bindingVersion = "hosted-intake-v1";
const metrics = { "all-submissions": "Submissions", questions: "Questions", reviews: "Reviews", concerns: "Concerns" } as const;
type Metric = keyof typeof metrics;
function unavailable(): OperationsInboxEphemeralSnapshot { return { items: [], sources: [{ id: sourceId, label: "Hosted intake", available: false, connectionState: "unavailable", analyticsState: "not_applicable",
  inboxState: "error", detail: "Private hosted submissions could not be verified. Other sources remain available.", lastSyncedAt: null }] }; }
const identity = (tenantId: string, formId: string, submissionId: string) => ({ id: "inb_" + hash(["phantomforce.hosted-intake-item.v1", tenantId, formId, submissionId]).slice(0, 40),
  sourceId: "intk_" + hash(["phantomforce.hosted-intake-reference.v1", tenantId, formId, submissionId]) });
function item(actor: OperationsInboxRequestActor, formId: string, row: WorkspaceIntakeSubmission): OperationsInboxItem {
  return { ...identity(actor.tenantId, formId, row.id), tenantId: actor.tenantId, source: sourceId, sourceLabel: "Hosted intake", kind: row.kind,
    title: row.kind === "question" ? "Visitor question" : row.kind === "review" ? "Visitor review" : "Visitor concern", author: row.name || "Anonymous visitor",
    body: ["PRIVATE VISITOR SUBMISSION — identity is not verified.", "", row.message, ...(row.email ? ["", "Contact supplied by visitor: " + row.email] : []),
      "", "No quote publication permission. This submission has not been published."].join("\n"), url: null, ...row.triage, version: row.version,
    createdAt: row.createdAt, occurredAt: row.createdAt, updatedAt: row.updatedAt, origin: "source", readOnlySource: true, lastObservedAt: row.createdAt, expiresAt: null };
}
export function createWorkspaceIntakeProjections(options: WorkspaceIntakeProjectionOptions = {}) {
  const load = options.loadCurrentSession || loadCurrentGmailMailboxSession, root = options.root, now = options.now || Date.now, categories = options.categories;
  function captured(raw: OperationsInboxRequestActor) {
    if (!validWorkspaceIntakeTenant(raw?.tenantId) || typeof raw.userId !== "string" || !/^[\x21-\x7e]{1,180}$/u.test(raw.userId)
      || typeof raw.authSessionId !== "string" || !/^[\x21-\x7e]{16,180}$/u.test(raw.authSessionId)) throw businessError("INTAKE_AUTHORITY", "Current workspace manager access is required.", 403);
    return Object.freeze({ tenantId: raw.tenantId, userId: raw.userId, authSessionId: raw.authSessionId });
  }
  async function current(actor: OperationsInboxRequestActor) {
    const session = await load(actor.authSessionId), rows = session?.memberships?.filter(row => row.orgId === actor.tenantId) || [];
    if (!session || session.id !== "db:" + actor.authSessionId || session.authSessionId !== actor.authSessionId || session.userId !== actor.userId || rows.length !== 1 || !["owner", "admin"].includes(rows[0].role)) throw businessError("INTAKE_AUTHORITY", "Current workspace manager access is required.", 403);
    return true;
  }
  const data = (actor: OperationsInboxRequestActor) => readWorkspaceIntakeSubmissions(actor.tenantId, { root, now, authorize: () => current(actor) });
  function inboxFactory(raw: OperationsInboxRequestActor): OperationsInboxEphemeralAdapter {
    const actor = captured(raw), views = new WeakMap<OperationsInboxEphemeralSnapshot, object>(), itemViews = new WeakMap<OperationsInboxItem, object>(), read = async (): Promise<OperationsInboxEphemeralSnapshot> => {
      try { const snapshot = await data(actor), form = snapshot.form, rows = snapshot.submissions.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
        const value: OperationsInboxEphemeralSnapshot = { items: form ? rows.slice(0, WORKSPACE_INTAKE_LIMITS.projected).map(row => item(actor, form.formId, row)) : [], sources: [{ id: sourceId, label: "Hosted intake", available: Boolean(form),
          connectionState: form ? form.enabled ? "connected" : "paused" : "not_connected", analyticsState: "not_applicable", inboxState: !form ? "not_configured" : rows.length > WORKSPACE_INTAKE_LIMITS.projected ? "partial" : "ready",
          detail: !form ? "Create a hosted question, review and concern form in Channels." : `${form.enabled ? "Public collection is enabled." : "Public collection is paused; saved submissions remain private."} Visitor-submitted questions, reviews and concerns; identity is not verified. Showing up to ${WORKSPACE_INTAKE_LIMITS.projected} newest of ${rows.length} saved submissions.`,
          lastSyncedAt: rows.map(row => row.createdAt).sort().at(-1) || null }] }; views.set(value, snapshot); return value;
      } catch { return unavailable(); }
    };
    return { read, sync: read, requiresManagement: true, async prepareView(view) { const actual = views.get(view); if (!actual) { if (view.items.length || view.sources.some(source => source.available)) throw businessError("INTAKE_AUTHORITY", "Current intake access is required.", 403); return { assertCurrent() {} }; } return prepareWorkspaceIntakeViewFence(actual); },
      async prepareItemView(value) { const actual = itemViews.get(value); if (!actual) throw businessError("INTAKE_AUTHORITY", "Current intake access is required.", 403); return prepareWorkspaceIntakeViewFence(actual); }, async triage(id, rawInput) {
      const input = OperationsInboxTriageInput.safeParse(rawInput); if (!input.success || !/^inb_[a-f0-9]{40}$/u.test(id)) throw businessError("INTAKE_INPUT", "Check the triage fields.", 400);
      const snapshot = await data(actor); if (!snapshot.form) return null;
      const row = snapshot.submissions.find(row => identity(actor.tenantId, snapshot.form!.formId, row.id).id === id); if (!row) return null;
      if (input.data.categoryId) { const available = categories ? await categories(actor.tenantId) : ["general", "questions", "reviews", "concerns", "inquiries", "email"].map(id => ({ id }));
        if (!available.some(row => row.id === input.data.categoryId)) throw businessError("INTAKE_INPUT", "Choose a category from this workspace.", 400); }
      const changed = await triageWorkspaceIntake(actor.tenantId, row.id, input.data, { root, now, authorize: () => current(actor) }); await current(actor);
      const value = item(actor, snapshot.form.formId, changed); itemViews.set(value, changed); return value;
    } };
  }
  function analyticsAdaptersFactory(raw: OperationsInboxRequestActor): AnalyticsSourceAdapter[] {
    const actor = captured(raw), definition = (form: string, metric: Metric) => ({ kind: "linked" as const, adapterId, reference: form, metric, bindingVersion, semantics: "daily_total" as const });
    let snapshotPromise: ReturnType<typeof data> | null = null, actual: object | null = null;
    const snapshotFor = () => snapshotPromise ||= data(actor).then(value => { actual = value; return value; });
    return [{ id: adapterId, requiresManagement: true, async prepareView() { if (!actual) throw businessError("INTAKE_AUTHORITY", "Current intake access is required.", 403); return prepareWorkspaceIntakeViewFence(actual); }, async candidates(tenant) {
      if (tenant !== actor.tenantId) return []; let snapshot; try { snapshot = await snapshotFor(); } catch { return []; } if (!snapshot.form) return [];
      return (Object.keys(metrics) as Metric[]).map(metric => { const selected = definition(snapshot.form!.formId, metric); return { id: analyticsCandidateId(tenant, selected), label: "Hosted intake · " + metrics[metric],
        description: "Saved private visitor submissions by UTC creation date. This is not a verified customer review or a website visit count.", unit: "count", definition: selected } satisfies AnalyticsLinkedCandidate; });
    }, async read(tenant, selected) {
      if (tenant !== actor.tenantId || selected.adapterId !== adapterId || selected.bindingVersion !== bindingVersion || selected.semantics !== "daily_total" || !Object.hasOwn(metrics, selected.metric)) throw businessError("INTAKE_INPUT", "Choose an available hosted intake source.", 400);
      const snapshot = await snapshotFor(); if (!snapshot.form || selected.reference !== snapshot.form.formId) throw businessError("INTAKE_NOT_FOUND", "The hosted intake source is unavailable.", 404);
      const selectedKind = ({ questions: "question", reviews: "review", concerns: "concern" } as const)[selected.metric as "questions" | "reviews" | "concerns"], buckets = new Map<string, { value: number; at: string }>();
      for (const row of snapshot.submissions) if (!selectedKind || row.kind === selectedKind) { const date = new Date(row.createdAt).toISOString().slice(0, 10), previous = buckets.get(date); buckets.set(date, { value: (previous?.value || 0) + 1, at: !previous || row.createdAt > previous.at ? row.createdAt : previous.at }); }
      const observedAt = new Date(now()).toISOString(); await current(actor);
      return { points: [...buckets].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({ date, value: value.value, provenance: "linked" as const, recordedAt: value.at })), observedAt, partial: false,
        detail: "Counts of saved private visitor submissions by UTC creation date. Visitor identity is not verified; no missing dates are filled with zero. Public form views and external website activity are not included." };
    } }];
  }
  return { inboxFactory, analyticsAdaptersFactory };
}
