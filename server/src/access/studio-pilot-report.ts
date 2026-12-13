import { lstat } from "node:fs/promises";
import { listHostedIntakeFollowups, prepareWorkGraphViewFence, workGraphRoot } from "../workforce/work-graph.js";
import { listStudioPilotTrialStarts } from "./user-accounts.js";
import { STUDIO_PILOT_OBSERVATION_DAYS, summarizeStudioPilotUsage, type StudioPilotUsageInput, type StudioPilotUsageRun } from "./studio-pilot-usage.js";

const DECISION_WINDOW_MS = STUDIO_PILOT_OBSERVATION_DAYS * 86_400_000;
const MAX_WORKSPACES_READ = 50;

async function graphDirectoryIdentity(root: string) {
  const directory = await lstat(root).catch(() => null);
  return directory?.isDirectory() ? `${directory.dev}:${directory.ino}` : null;
}

export async function buildStudioPilotUsageReport(asOf = new Date()) {
  const { windowDays, from, trials } = await listStudioPilotTrialStarts(asOf);
  const maturedBy = asOf.getTime() - DECISION_WINDOW_MS;
  const graphRoot = workGraphRoot();
  const directory = trials.some(({ signedUpAt }) => signedUpAt.getTime() <= maturedBy) ? await graphDirectoryIdentity(graphRoot) : null;
  let readsRemaining = MAX_WORKSPACES_READ;
  const workspaces: StudioPilotUsageInput["workspaces"][number][] = [];
  for (const { orgId, signedUpAt } of trials) {
    let runs: StudioPilotUsageRun[] | null = null;
    if (directory && signedUpAt.getTime() <= maturedBy && readsRemaining > 0) {
      readsRemaining--;
      try {
        const saved = await listHostedIntakeFollowups({ tenantId: orgId, root: graphRoot });
        const fence = await prepareWorkGraphViewFence(saved);
        fence.assertCurrent();
        runs = saved.map(({ formId, submissionId, state, createdAt, reviewedAt, outcomeAt, outcomeReceiptId, taskStatus, taskDecisions }) => ({
          formId, submissionId, state, createdAt, reviewedAt, outcomeAt, outcomeReceiptId, taskStatus,
          taskDecisions: taskDecisions.map(({ decision, recordedAt, receiptId }) => ({ decision, recordedAt, receiptId })),
        }));
      } catch {
        // Inaccessible or changing evidence reduces coverage for this period.
      }
    }
    workspaces.push({ signedUpAt, runs });
  }
  if (directory && directory !== await graphDirectoryIdentity(graphRoot)) {
    for (const observation of workspaces) observation.runs = null;
  }
  return {
    window_days: windowDays,
    observation_days: STUDIO_PILOT_OBSERVATION_DAYS,
    from: from.toISOString(),
    as_of: asOf.toISOString(),
    ...summarizeStudioPilotUsage({ workspaces, asOf }),
  };
}
