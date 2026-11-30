import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, unlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createGoogleGrantLifecycle } from "../src/connectors/google-grant-lifecycle.js";
import { createNativeGmailSlotStore, inspectNativeGmailRegistryCoverage } from "../src/connectors/native-gmail-store.js";
import { createNativeYouTubeSlotStore } from "../src/connectors/native-youtube-store.js";
import { inspectNativeGoogleRegistryCoverage, observeLegacyNativeGoogleRegistry } from "../src/connectors/native-google-registry-inventory.js";
import { deriveNativeGoogleRegistryCoverageClaim, closeNativeGoogleRegistryCoverage, inspectNativeGoogleRegistryCoverageReceipt, nativeYouTubeSlotDigest } from "../src/connectors/native-google-registry.js";

const temporary = await mkdtemp(join(tmpdir(), "pf-joint-registry-")), root = join(temporary, "slots"), gateRoot = join(temporary, "gate"), projectId = "fixture-joint-registry",
  env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: "fixture-joint-registry-secret-not-production-0123456789", PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-joint-key" },
  options = { root, env, registryProjects: [{ projectId, gateRoot }] },
  coordinator = createGoogleGrantLifecycle({ root: gateRoot, env, vault: { root: join(temporary, "vault"), env }, nativeRegistry: { gmailRoot: root },
    registry: { projectId, clientIds: ["fixture.apps.googleusercontent.com"], revision: 1, legacyCoverage: "complete-managed" }, authorize: () => false }),
  gmail = createNativeGmailSlotStore(options), youtube = createNativeYouTubeSlotStore(options);
let checks = 0;
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const equal = (actual: unknown, expected: unknown, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
async function denied(work: Promise<unknown>, code?: string) { await assert.rejects(work, (error: any) => !code || error.code === code); checks++; }
async function claim() { const selected = await coordinator.claimNativeRegistryCoverage(); assert.ok(selected.claim); return selected.claim; }
try {
  await coordinator.initialize(); await gmail.update("client-chicagoshots", { expectedRevision: 0 }, draft => { draft.pendingVersion++; });
  await youtube.createRecord("gridiron-queens", { expectedRevision: 0 });
  const youtubePath = join(root, "yslot_" + nativeYouTubeSlotDigest("gridiron-queens") + ".json"), original = await readFile(youtubePath);
  const parentOnly = await claim(); await denied(inspectNativeGmailRegistryCoverage(parentOnly, options), "GMAIL_SLOT_REGISTRY"); closeNativeGoogleRegistryCoverage(parentOnly.capability);
  equal((await coordinator.nativeRegistryCleanupStatus()).coverage, "unverified", "A parent cannot be checked by only the Gmail namespace");
  const parent = await claim(), child = deriveNativeGoogleRegistryCoverageClaim(parent, "gmail"), childReceipt = await inspectNativeGmailRegistryCoverage(child, options);
  const childEvidence = inspectNativeGoogleRegistryCoverageReceipt(childReceipt);
  check(childEvidence.complete && childEvidence.instances.length === 0 && childEvidence.scope.namespace === "gmail", "Even a complete zero-instance child remains proof of only its named format");
  await denied(coordinator.attestNativeRegistryCoverage(childReceipt), "GOOGLE_LIFECYCLE_COVERAGE"); closeNativeGoogleRegistryCoverage(parent.capability);
  const observed = await observeLegacyNativeGoogleRegistry(await claim(), options);
  equal([observed.complete, observed.unavailable, observed.observations.length], [true, 0, 0], "Both typed namespaces authenticate empty record metadata without adopting channels");
  const complete = await inspectNativeGoogleRegistryCoverage(await claim(), options), completeEvidence = inspectNativeGoogleRegistryCoverageReceipt(complete);
  check(completeEvidence.complete && completeEvidence.unavailable === 0 && completeEvidence.scope.namespace === "all", "Only the actual combined parent receipt proves both complete namespace scans");
  equal(completeEvidence.committedMainInstances, [], "Empty metadata records are not committed account publications");
  equal((await coordinator.attestNativeRegistryCoverage(complete)).coverage, "managed", "A joint typed inventory can attest the unchanged exact project revision");
  equal(await readFile(youtubePath), original, "Coverage and observations never write YouTube records");
  await writeFile(youtubePath, "synthetic corrupt youtube ciphertext");
  const bad = await inspectNativeGoogleRegistryCoverage(await claim(), options), badEvidence = inspectNativeGoogleRegistryCoverageReceipt(bad);
  check(badEvidence.unavailable > 0, "Corrupt YouTube cannot be hidden behind a successful Gmail scan");
  await denied(coordinator.attestNativeRegistryCoverage(bad), "GOOGLE_LIFECYCLE_COVERAGE");
  check((await coordinator.recordNativeRegistryCoverageFailure(bad, "incomplete_scan")).recorded, "Joint failure evidence durably invalidates prior managed coverage");
  check(!(await coordinator.nativeRegistryCleanupStatus()).privacyComplete, "Corrupt counterpart data cannot produce a privacy-complete status");
  equal(await readFile(youtubePath, "utf8"), "synthetic corrupt youtube ciphertext", "Corrupt counterpart bytes remain preserved"); await writeFile(youtubePath, original);
  const wrong = join(root, "yslot_" + "f".repeat(64) + ".json"); await writeFile(wrong, original);
  const wrongEvidence = inspectNativeGoogleRegistryCoverageReceipt(await inspectNativeGoogleRegistryCoverage(await claim(), options));
  check(wrongEvidence.unavailable > 0, "The YouTube child rejects authenticated ciphertext under another tenant digest"); await unlink(wrong);
  const unknown = join(root, "yslot_unmanaged.json"); await writeFile(unknown, "preserved");
  const unknownEvidence = inspectNativeGoogleRegistryCoverageReceipt(await inspectNativeGoogleRegistryCoverage(await claim(), options));
  check(unknownEvidence.unavailable > 0, "Counterpart exceptions do not become a generic filename whitelist"); await unlink(unknown);
  equal((await coordinator.attestNativeRegistryCoverage(await inspectNativeGoogleRegistryCoverage(await claim(), options))).coverage, "managed", "Fresh full evidence verifies a repaired unchanged namespace");
  console.log(`Native Google joint registry inventory: ${checks} synthetic checks passed; no provider calls.`);
} finally { await gmail.close(); await youtube.close(); const target = resolve(temporary); assert.ok(target.startsWith(resolve(tmpdir()) + sep) && target.includes("pf-joint-registry-")); await rm(target, { recursive: true, force: true }); }
