/** Bounded native-registry orchestration. Project claims/acks and slot work are
 * sequential, so no project gate is held while the slot lock is acquired. No
 * human session, provider transport, mail body or ordinary slot mutator is used. */
import { resolve } from "node:path";
import { z } from "zod";
import type { createGoogleGrantLifecycle } from "./google-grant-lifecycle.js";
import { cleanupNativeGmailRegistry, adoptNativeGmailRegistry } from "./native-gmail-store.js";
import { cleanupNativeYouTubeRegistry, adoptNativeYouTubeRegistry } from "./native-youtube-store.js";
import { inspectNativeGoogleRegistryCoverage, observeLegacyNativeGoogleRegistry, type NativeGoogleRegistryInventoryOptions } from "./native-google-registry-inventory.js";
import { closeNativeGoogleRegistryCleanup, closeNativeGoogleRegistryCoverage, inspectNativeGoogleRegistryCoverageReceipt, nativeGoogleRegistryObservationKind } from "./native-google-registry.js";

type Coordinator = Pick<ReturnType<typeof createGoogleGrantLifecycle>, "claimNativeRegistryCleanup" | "acknowledgeNativeRegistryCleanup" | "nativeRegistryCleanupStatus"
  | "claimNativeRegistryCoverage" | "attestNativeRegistryCoverage" | "recordNativeRegistryCoverageFailure" | "prepareNativeGmailRegistryAdoption" | "prepareNativeYouTubeRegistryAdoption" | "acknowledgeNativeGmailRegistryWrite">;
export type NativeGoogleRegistryMaintenanceOptions = NativeGoogleRegistryInventoryOptions & { limit?: number; budgetMs?: number; forceCoverage?: boolean };
const checkedFields = z.object({ limit: z.number().int().min(1).max(5).default(1), budgetMs: z.number().int().min(1).max(5000).default(5000), forceCoverage: z.boolean().default(false) }).strict();
const lastCoverage = new WeakMap<object, number>();
export async function runNativeGoogleRegistryMaintenance(coordinator: Coordinator, input: NativeGoogleRegistryMaintenanceOptions) {
  const fields = checkedFields.parse({ limit: input.limit, budgetMs: input.budgetMs, forceCoverage: input.forceCoverage }),
    options: NativeGoogleRegistryInventoryOptions = { root: resolve(input.root), env: Object.freeze({ ...(input.env || process.env) }), now: input.now || Date.now,
      registryProjects: input.registryProjects?.map(row => Object.freeze({ projectId: row.projectId, gateRoot: resolve(row.gateRoot) })) },
    started = performance.now(), deadline = started + fields.budgetMs;
  const report = { visited: 0, acknowledged: 0, adopted: 0, waiting: 0, unavailable: 0, coverageReady: false, repairRequired: false };
  let status: Awaited<ReturnType<Coordinator["nativeRegistryCleanupStatus"]>>;
  try { status = await coordinator.nativeRegistryCleanupStatus(); }
  catch { report.unavailable++; return report; }
  report.coverageReady = status.coverage === "managed"; report.repairRequired = status.repairRequired;
  for (let count = 0; count < fields.limit && performance.now() < deadline; count++) {
    let claim: Awaited<ReturnType<Coordinator["claimNativeRegistryCleanup"]>>;
    try { claim = await coordinator.claimNativeRegistryCleanup(); }
    catch { report.unavailable++; break; }
    report.waiting = Math.max(report.waiting, claim.waiting); report.unavailable += claim.unavailable;
    if (!claim.claim) break;
    report.visited++;
    try {
      const receipt = await (claim.claim.scope.instance.kind === "gmail" ? cleanupNativeGmailRegistry(claim.claim, options) : cleanupNativeYouTubeRegistry(claim.claim, options));
      await coordinator.acknowledgeNativeRegistryCleanup(receipt); report.acknowledged++;
    } catch { report.unavailable++; }
    finally { closeNativeGoogleRegistryCleanup(claim.claim.capability); }
  }
  if (performance.now() >= deadline) return report;
  const due = fields.forceCoverage || !report.coverageReady || started - (lastCoverage.get(coordinator) ?? -Infinity) >= 60_000;
  if (!due) return report;
  let claimed: Awaited<ReturnType<Coordinator["claimNativeRegistryCoverage"]>>;
  try { claimed = await coordinator.claimNativeRegistryCoverage(); }
  catch { report.unavailable++; return report; }
  if (!claimed.claim) { if (claimed.waiting) report.waiting++; return report; }
  const invalidate = async (evidence: unknown, reason: Parameters<Coordinator["recordNativeRegistryCoverageFailure"]>[1]) => {
    report.coverageReady = false;
    try { await coordinator.recordNativeRegistryCoverageFailure(evidence, reason); }
    catch { report.unavailable++; }
  };
  try {
    // Observe only authenticated main records. The coordinator verifies existing
    // installed ownership or grants cleanup-only adoption; pending data never
    // establishes a connection or its permissions.
    const legacy = await observeLegacyNativeGoogleRegistry(claimed.claim, options);
    report.unavailable += legacy.unavailable;
    // Keep one adoption opportunity independent of the cleanup limit: an old
    // cleanup can fail because its slot still needs legacy adoption. Counting
    // that failure against adoption would retry the same deadlock forever.
    if (legacy.observations.length && performance.now() < deadline) {
      const observation = legacy.observations[0], kind = nativeGoogleRegistryObservationKind(observation);
      const adoption = await (kind === "gmail" ? coordinator.prepareNativeGmailRegistryAdoption(observation) : coordinator.prepareNativeYouTubeRegistryAdoption(observation));
      report.visited++;
      const { instance, permit, expectedSlotRevision } = adoption;
      const receipt = await (instance.kind === "gmail"
        ? adoptNativeGmailRegistry({ instance, permit, expectedRevision: expectedSlotRevision }, options)
        : adoptNativeYouTubeRegistry({ instance, permit, expectedRevision: expectedSlotRevision }, options));
      await coordinator.acknowledgeNativeGmailRegistryWrite(receipt); report.adopted++;
      // The adoption advanced the project coverage revision. A fresh claim/scan
      // on the next bounded invocation is required before attestation.
      report.coverageReady = false; report.waiting++; return report;
    }
    if (!legacy.complete || legacy.unavailable || legacy.observations.length || performance.now() >= deadline) {
      await invalidate(claimed.claim, legacy.observations.length ? "legacy_unregistered" : "incomplete_scan");
      if (legacy.observations.length) report.waiting += legacy.observations.length; return report;
    }
    // Observation consumes/closes its namespace capability. Coverage gets a
    // fresh project revision and live scan capability rather than reusing it.
    closeNativeGoogleRegistryCoverage(claimed.claim.capability);
    claimed = await coordinator.claimNativeRegistryCoverage();
    if (!claimed.claim) { report.coverageReady = false; if (claimed.waiting) report.waiting++; return report; }
    const receipt = await inspectNativeGoogleRegistryCoverage(claimed.claim, options), evidence = inspectNativeGoogleRegistryCoverageReceipt(receipt);
    if (!evidence.complete || evidence.unavailable) {
      await invalidate(receipt, "incomplete_scan"); report.unavailable += Math.max(1, evidence.unavailable); return report;
    }
    const accepted = await coordinator.attestNativeRegistryCoverage(receipt);
    report.coverageReady = accepted.coverage === "managed"; report.repairRequired = accepted.repairRequired;
    lastCoverage.set(coordinator, performance.now()); return report;
  } catch { if (claimed.claim) await invalidate(claimed.claim, "scan_failed"); report.coverageReady = false; report.unavailable++; return report; }
  finally { if (claimed.claim) closeNativeGoogleRegistryCoverage(claimed.claim.capability); }
}
