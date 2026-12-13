import assert from "node:assert/strict";
import { test } from "node:test";
import { STUDIO_PILOT_OBSERVATION_DAYS, summarizeStudioPilotUsage, type StudioPilotUsageRun } from "../src/access/studio-pilot-usage.js";

const DAY_MS = 86_400_000;
const signedUpAt = new Date("2026-06-01T12:00:00Z");
const at = (days: number, offsetMs = 0) => new Date(signedUpAt.getTime() + days * DAY_MS + offsetMs);
const asOf = at(STUDIO_PILOT_OBSERVATION_DAYS);
const handle = (recordedAt: Date, receiptId = "fixture-handle") => ({ decision: "handle" as const, recordedAt: recordedAt.toISOString(), receiptId });

function completed(submissionId: string, when: Date, overrides: Partial<StudioPilotUsageRun> = {}): StudioPilotUsageRun {
  return {
    formId: "fixture-form", submissionId, createdAt: signedUpAt.toISOString(), state: "approved",
    reviewedAt: when.toISOString(), outcomeAt: when.toISOString(), outcomeReceiptId: "fixture-review",
    taskStatus: "done", taskDecisions: [handle(when)], ...overrides,
  };
}

const summarize = (...runs: StudioPilotUsageRun[]) => summarizeStudioPilotUsage({ asOf, workspaces: [{ signedUpAt, runs }] });

test("counts only signups with a completed observation window as eligible", () => {
  const result = summarizeStudioPilotUsage({ asOf, workspaces: [
    { signedUpAt, runs: [] },
    { signedUpAt: at(-1), runs: null },
    { signedUpAt: at(0, 1), runs: [completed("recent", at(1))] },
    { signedUpAt: at(15), runs: [] },
    { signedUpAt: new Date(NaN), runs: [] },
  ] });
  assert.deepEqual(result, {
    in_window_signup_count: 3, eligible_workspace_count: 2, covered_eligible_workspace_count: 1,
    temporal_incomplete_workspace_count: 0, activated_workspace_count: 0, repeat_workspace_count: 0,
  });
});

test("uses a half-open trial interval and excludes evidence that predates signup", () => {
  const covered = summarize(
    completed("at-signup", at(0)),
    completed("at-deadline", asOf),
    completed("beyond-observation", at(16)),
    completed("created-before-signup", at(1), { createdAt: at(-1).toISOString() }),
    completed("approved-before-signup", at(2), { reviewedAt: at(0, -1).toISOString() }),
    completed("handled-before-signup", at(3), { taskDecisions: [handle(at(0, -1))] }),
  );
  assert.equal(covered.covered_eligible_workspace_count, 1);
  assert.equal(covered.activated_workspace_count, 1);
  assert.equal(covered.repeat_workspace_count, 0);
  assert.equal(summarize(completed("just-before-deadline", at(14, -1))).activated_workspace_count, 1);
});

test("requires approval and a handle receipt on the same validated run", () => {
  const result = summarize(
    completed("same-original", at(1), { taskStatus: "open", taskDecisions: [] }),
    completed("same-original", at(1), { state: "pending_review", reviewedAt: null, outcomeAt: null, outcomeReceiptId: undefined }),
    completed("rejected", at(1), { state: "rejected", outcomeAt: null, outcomeReceiptId: undefined }),
    completed("independent-open", at(2), { taskStatus: "open", taskDecisions: [] }),
  );
  assert.equal(result.covered_eligible_workspace_count, 1);
  assert.equal(result.activated_workspace_count, 0);
});

test("requires a distinct original on a distinct UTC date for repeat use", () => {
  const first = completed("first", new Date("2026-06-02T19:59:00-04:00"));
  const next = new Date("2026-06-02T20:01:00-04:00");
  const firstRehandled = completed("first", next, { taskDecisions: [
    first.taskDecisions[0], { decision: "reopen", recordedAt: next.toISOString(), receiptId: "fixture-reopen" }, handle(next, "fixture-rehandle"),
  ] });
  assert.equal(summarize(firstRehandled, first, completed("first", at(3))).repeat_workspace_count, 0);
  assert.equal(summarize(first, completed("second", at(1))).repeat_workspace_count, 0);
  assert.equal(summarize(first, completed("second", next)).repeat_workspace_count, 1);
  assert.equal(summarize(first, completed("first", next, { formId: "second-form" })).repeat_workspace_count, 1);
});

test("completion date uses the later of the verified outcome and first handle", () => {
  const wasHandledBeforeApproval = completed("first", at(1), { taskDecisions: [handle(at(0))], outcomeAt: at(2).toISOString() });
  assert.equal(summarize(wasHandledBeforeApproval, completed("second", at(1))).repeat_workspace_count, 1);
  assert.equal(summarize(wasHandledBeforeApproval, completed("second", at(2))).repeat_workspace_count, 0);
  const firstHandledLater = completed("first", at(1), { taskDecisions: [handle(at(2))] });
  assert.equal(summarize(firstHandledLater, completed("second", at(2))).repeat_workspace_count, 0);
});

test("keeps undated positive legacy evidence out of the covered denominator", () => {
  const undatedApproval = completed("legacy-approval", at(1), { reviewedAt: null });
  const undatedHandle = completed("legacy-handle", at(1), { taskDecisions: [] });
  const brokenHandle = completed("unusable-handle", at(1), { taskDecisions: [{ ...handle(at(1)), recordedAt: "malformed" }] });
  const afterTrial = { ...undatedApproval, createdAt: asOf.toISOString() };
  const example = completed("known-completion", at(2));
  const result = summarizeStudioPilotUsage({ asOf, workspaces: [
    { signedUpAt, runs: [example, undatedApproval] },
    { signedUpAt, runs: [undatedHandle] },
    { signedUpAt, runs: [brokenHandle] },
    { signedUpAt, runs: [afterTrial, example] },
    { signedUpAt, runs: null },
  ] });
  assert.deepEqual(result, {
    in_window_signup_count: 5, eligible_workspace_count: 5, covered_eligible_workspace_count: 1,
    temporal_incomplete_workspace_count: 3, activated_workspace_count: 1, repeat_workspace_count: 0,
  });
});
