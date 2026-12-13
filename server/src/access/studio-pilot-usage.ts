import type { HostedIntakeFollowupRun } from "../workforce/work-graph.js";

const DAY_MS = 86_400_000;
export const STUDIO_PILOT_OBSERVATION_DAYS = 14;

export type StudioPilotUsageRun = Pick<HostedIntakeFollowupRun,
  "formId" | "submissionId" | "createdAt" | "state" | "reviewedAt" | "outcomeAt" | "outcomeReceiptId" | "taskStatus"> & {
  taskDecisions: readonly Pick<HostedIntakeFollowupRun["taskDecisions"][number], "decision" | "recordedAt" | "receiptId">[];
};

export type StudioPilotUsageInput = {
  asOf: Date;
  workspaces: readonly { signedUpAt: Date; runs: readonly StudioPilotUsageRun[] | null }[];
};

/** Returns the number of distinct UTC completion dates, or null for undated positive evidence. */
function completionDates(runs: readonly StudioPilotUsageRun[], trialStart: number, trialEnd: number) {
  const completions = new Map<string, number>();
  for (const run of runs) {
    const createdAt = Date.parse(run.createdAt);
    if (!Number.isFinite(createdAt)) {
      if (run.state === "approved" || run.taskStatus === "done" || run.taskDecisions.some(({ decision }) => decision === "handle")) return null;
      continue;
    }
    if (createdAt < trialStart || createdAt >= trialEnd) continue;

    const reviewedAt = Date.parse(run.reviewedAt ?? "");
    const outcomeAt = Date.parse(run.outcomeAt ?? "");
    if (run.state === "approved" && (!run.outcomeReceiptId || !Number.isFinite(reviewedAt) || !Number.isFinite(outcomeAt))) return null;

    let handledAt = Infinity;
    for (const decision of run.taskDecisions) {
      if (decision.decision !== "handle") continue;
      const recordedAt = Date.parse(decision.recordedAt);
      if (!decision.receiptId || !Number.isFinite(recordedAt)) return null;
      handledAt = Math.min(handledAt, recordedAt);
    }
    if (run.taskStatus === "done" && handledAt === Infinity) return null;

    if (run.state !== "approved" || reviewedAt < createdAt || outcomeAt < reviewedAt || handledAt < createdAt) continue;
    const completedAt = Math.max(outcomeAt, handledAt);
    if (completedAt >= trialEnd) continue;

    const key = JSON.stringify([run.formId, run.submissionId]);
    completions.set(key, Math.min(completions.get(key) ?? Infinity, completedAt));
  }
  return new Set([...completions.values()].map(time => Math.floor(time / DAY_MS))).size;
}

/** The caller supplies one workspace per signup in the acquisition window.
 * Only fully observed trials contribute usage. Events use the half-open trial
 * interval from signup to 14 elapsed days, with repeat use on distinct UTC dates. */
export function summarizeStudioPilotUsage({ workspaces, asOf }: StudioPilotUsageInput) {
  const observedThrough = asOf.getTime();
  if (!Number.isFinite(observedThrough)) throw new RangeError("Studio pilot observation date is invalid.");

  const counts = {
    in_window_signup_count: 0,
    eligible_workspace_count: 0,
    covered_eligible_workspace_count: 0,
    temporal_incomplete_workspace_count: 0,
    activated_workspace_count: 0,
    repeat_workspace_count: 0,
  };
  for (const { signedUpAt, runs } of workspaces) {
    const trialStart = signedUpAt.getTime();
    if (!Number.isFinite(trialStart) || trialStart > observedThrough) continue;
    counts.in_window_signup_count++;
    const trialEnd = trialStart + STUDIO_PILOT_OBSERVATION_DAYS * DAY_MS;
    if (trialEnd > observedThrough) continue;
    counts.eligible_workspace_count++;
    if (runs === null) continue;

    const dates = completionDates(runs, trialStart, trialEnd);
    if (dates === null) {
      counts.temporal_incomplete_workspace_count++;
      continue;
    }
    counts.covered_eligible_workspace_count++;
    if (dates >= 1) counts.activated_workspace_count++;
    if (dates >= 2) counts.repeat_workspace_count++;
  }
  return counts;
}
