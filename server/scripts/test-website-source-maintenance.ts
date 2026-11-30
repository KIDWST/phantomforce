import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as store from "../src/business-workspaces/website-source-store.js";
import { validateWebsiteSourceDocument } from "../src/business-workspaces/website-source-storage.js";

let checks = 0; const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; }, equal = (actual: unknown, expected: unknown, label: string) => { assert.deepEqual(actual, expected, label); checks++; };
const reject = async (value: Promise<unknown>, code?: string) => { if (code) await assert.rejects(value, { code }); else await assert.rejects(value); checks++; };
const temporary = await mkdtemp(join(tmpdir(), "pf-website-maintenance-")), root = join(temporary, "sources"), gateRoot = join(temporary, "gates"), intakeRoot = join(temporary, "intake");
let at = Date.parse("2026-01-01T12:00:00.000Z"); const now = () => at, opaque = () => randomBytes(32).toString("base64url"), hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const options: store.WebsiteSourceStoreOptions = { root, gateRoot, intakeRoot, now, actorId: "fixture-expiry-owner", authorize: async () => true as const }, system = { root, gateRoot, now }, origin = "https://website.example.test", publicOptions = { ...system, intakeRoot, origin };
async function install(tenantId: string, key = "fixture-source-create") { const created = await store.createWebsiteSource(tenantId, { expectedVersion: 0, idempotencyKey: key, label: tenantId, origin }, options); return store.patchWebsiteSource(tenantId, created.installation.id, { expectedVersion: 1, enabled: true }, options); }
const tenants = ["arbitrary-user-org-A", "arbitrary-user-org-B", "arbitrary-user-org-C"], rows = [];
for (const tenant of tenants) { const row = await install(tenant); rows.push(row); await store.receiveWebsiteSourceEvent(tenant, row.publicId, { eventId: opaque(), event: "page_view" }, publicOptions); }
const firstPath = store.websiteSourceDocumentPath(tenants[0]!, root), beforeExpiry = await readFile(firstPath, "utf8");
at += 86400000 - 1; equal(await store.expireWebsiteSourceData(tenants[0]!, system), { expiredDays: 0, expiredReceipts: 0 }, "Unexpired retry receipts and aggregates are retained");
equal(await readFile(firstPath, "utf8"), beforeExpiry, "A no-op maintenance pass does not rewrite observation lifetimes");
at++; equal(await store.expireWebsiteSourceData(tenants[0]!, system), { expiredDays: 0, expiredReceipts: 1 }, "Exact 24-hour maintenance physically removes the retry identifier hash");
const afterDedup = JSON.parse(await readFile(firstPath, "utf8")); equal(afterDedup.receipts, [], "Expired retry metadata is absent from canonical storage"); equal(afterDedup.installations[0].days[0].page_view, 1, "Dedup expiry does not erase retained daily counts");
await store.removeWebsiteSource(tenants[0]!, rows[0]!.id, { expectedVersion: rows[0]!.version }, options);
const retained = JSON.parse(await readFile(firstPath, "utf8")); check(retained.installations[0].removedAt !== null && retained.installations[0].days.length === 1, "A removed lineage retains data until the explicit aggregate policy expires it");
at = Date.parse("2026-01-31T00:00:00.000Z");
let cursor: string | null = null, totalVisited = 0, totalDays = 0, passes = 0;
do { const report = await store.maintainWebsiteSourceData({ ...system, maxFiles: 1, cursor }); passes++; check(report.visited <= 1, "Maintenance obeys the selected per-pass file budget"); equal(report.unavailable, 0, "Valid arbitrary-workspace data is verified without a membership or profile catalog"); totalVisited += report.visited; totalDays += report.expiredDays; cursor = report.nextCursor; if (cursor) at += 60000; if (passes > 10) throw Error("Cursor did not progress"); } while (cursor);
equal(totalVisited, 3, "Bounded continuation visits every user-created workspace once"); equal(totalDays, 3, "The 30-UTC-day policy also expires removed tombstone aggregates");
for (const tenant of tenants) { const saved = JSON.parse(await readFile(store.websiteSourceDocumentPath(tenant, root), "utf8")); equal(saved.installations[0].days, [], "Expired aggregate bytes are physically absent for " + tenant); equal(saved.receipts, [], "No old retry identity remains for " + tenant); }
check(JSON.parse(await readFile(firstPath, "utf8")).installations[0].removedAt !== null, "Retained tombstone identity is never reused or silently deleted");
const pendingPass = await store.maintainWebsiteSourceData({ ...system, maxFiles: 1 }); check(pendingPass.nextCursor, "A bounded scan issues an opaque continuation"); at += 600001;
const expiredCursor = await store.maintainWebsiteSourceData({ ...system, maxFiles: 1, cursor: pendingPass.nextCursor }); check(expiredCursor.unavailable === 1 && expiredCursor.nextCursor === null, "Expired cursor explicitly resets instead of wedging all future maintenance");
check((await store.maintainWebsiteSourceData({ ...system, maxFiles: 100 })).complete, "A fresh scan resumes safely after cursor expiry");
const corruptPath = store.websiteSourceDocumentPath(tenants[1]!, root); await writeFile(corruptPath, "unknown corrupt source bytes");
const invalidPath = store.websiteSourceDocumentPath("filename-owner", root), wrong = JSON.parse(await readFile(firstPath, "utf8")); wrong.tenantId = "different-internal-owner"; await writeFile(invalidPath, JSON.stringify(wrong));
const unknownPath = join(root, "website_unknown.tmp"); await writeFile(unknownPath, "unknown old copy");
const unverified = await store.maintainWebsiteSourceData({ ...system, maxFiles: 100 }); check(unverified.unavailable >= 3, "Corrupt, wrong-file tenant and unknown data are not interpreted as owned expiry work");
equal(await readFile(corruptPath, "utf8"), "unknown corrupt source bytes", "Corrupt data is preserved"); equal(await readFile(invalidPath, "utf8"), JSON.stringify(wrong), "Wrong-tenant filename data is preserved"); equal(await readFile(unknownPath, "utf8"), "unknown old copy", "Unknown copies are preserved");
const orphanRoot = join(temporary, "orphan"), orphan = join(orphanRoot, "website_" + "f".repeat(64) + ".json.pending"); await mkdir(orphanRoot); await writeFile(orphan, "orphan pending copy");
const orphanReport = await store.maintainWebsiteSourceData({ root: orphanRoot, gateRoot, now }); equal(orphanReport.unavailable, 1, "A pending copy without a known main document blocks a complete ownership claim"); equal(await readFile(orphan, "utf8"), "orphan pending copy", "An unindexed pending copy is never deleted");

// Test-owned valid persisted snapshots place the store directly at its public
// documented capacity boundaries; production endpoints never accept these rows.
const capacityRoot = join(temporary, "capacity"), capacityOptions = { ...options, root: capacityRoot }, capacitySystem = { ...system, root: capacityRoot }, capacityPublic = { ...publicOptions, root: capacityRoot }, capacityTenant = "capacity-tenant";
let capacityRow = await installCapacity();
async function installCapacity() { const made = await store.createWebsiteSource(capacityTenant, { expectedVersion: 0, idempotencyKey: "capacity-initial", label: "Capacity", origin }, capacityOptions); return store.patchWebsiteSource(capacityTenant, made.installation.id, { expectedVersion: 1, enabled: true }, capacityOptions); }
const capacityPath = store.websiteSourceDocumentPath(capacityTenant, capacityRoot), base = JSON.parse(await readFile(capacityPath, "utf8"));
function saveSeed(value: unknown) { validateWebsiteSourceDocument(value, capacityTenant); return writeFile(capacityPath, JSON.stringify(value) + "\n"); }
const nineteen = structuredClone(base); for (let index = 1; index < 19; index++) { const copy = structuredClone(nineteen.installations[0]); copy.id = randomUUID(); copy.installationId = opaque(); copy.publicId = opaque(); copy.enabled = false; nineteen.installations.push(copy); }
await saveSeed(nineteen);
await store.createWebsiteSource(capacityTenant, { expectedVersion: 0, idempotencyKey: "actual-twentieth-source", label: "Twentieth", origin }, capacityOptions); const fullTwenty = await readFile(capacityPath, "utf8");
await reject(store.createWebsiteSource(capacityTenant, { expectedVersion: 0, idempotencyKey: "never-twenty-first", label: "Twenty first", origin }, capacityOptions), "WEBSITE_SOURCE_CAPACITY"); equal(await readFile(capacityPath, "utf8"), fullTwenty, "20 live installations are a rejection boundary, never silent eviction");
await store.removeWebsiteSource(capacityTenant, capacityRow.id, { expectedVersion: capacityRow.version }, capacityOptions);
const afterRemoval = await store.createWebsiteSource(capacityTenant, { expectedVersion: 0, idempotencyKey: "replacement-after-remove", label: "Replacement", origin }, capacityOptions); check(afterRemoval.installation.installationId !== capacityRow.installationId, "Removing a source frees live capacity without reusing its lineage");
const hundred = structuredClone(base); hundred.installations = []; for (let index = 0; index < 100; index++) { const copy = structuredClone(base.installations[0]); copy.id = randomUUID(); copy.installationId = opaque(); copy.publicId = opaque(); copy.enabled = false; copy.removedAt = new Date(at).toISOString(); hundred.installations.push(copy); } hundred.createReceipts = [];
await saveSeed(hundred); const hundredBytes = await readFile(capacityPath, "utf8");
await reject(store.createWebsiteSource(capacityTenant, { expectedVersion: 0, idempotencyKey: "never-lifetime-101", label: "Lifetime capacity", origin }, capacityOptions), "WEBSITE_SOURCE_CAPACITY"); equal(await readFile(capacityPath, "utf8"), hundredBytes, "100 lifetime rows and tombstones are preserved without history deletion");
await saveSeed(base); capacityRow = (await store.listWebsiteSources(capacityTenant, capacityOptions)).installations[0]!;
const reports = structuredClone(base), stamp = new Date(at).toISOString(); reports.updatedAt = stamp; reports.installations[0].lastReceivedAt = stamp; reports.installations[0].currentPublicLastReceivedAt = stamp; reports.installations[0].days = [{ date: stamp.slice(0, 10), page_view: 19999, contact_open: 0, lastReceivedAt: stamp }];
reports.receipts = Array.from({ length: 19999 }, (_, index) => ({ keyHash: hash(["fixture-retry", index]), installationId: capacityRow.installationId, event: "page_view", receivedAt: stamp, expiresAt: new Date(at + 86400000).toISOString() })); await saveSeed(reports);
const last = { eventId: opaque(), event: "page_view" as const }; await store.receiveWebsiteSourceEvent(capacityTenant, capacityRow.publicId, last, capacityPublic); const fullReceipts = await readFile(capacityPath, "utf8");
equal(JSON.parse(fullReceipts).receipts.length, 20000, "The 20,000th live retry receipt is accepted");
await reject(store.receiveWebsiteSourceEvent(capacityTenant, capacityRow.publicId, { ...last, eventId: opaque() }, capacityPublic), "WEBSITE_SOURCE_CAPACITY"); equal(await readFile(capacityPath, "utf8"), fullReceipts, "A full retry window rejects new reports without deleting live dedup evidence");
equal(await store.receiveWebsiteSourceEvent(capacityTenant, capacityRow.publicId, last, capacityPublic), { received: true, duplicate: true }, "A known retry remains idempotent at capacity");
const capped = await store.readWebsiteSourceAggregates(capacityTenant, capacityOptions); check(capped.installations[0]!.coverage.atCapacity && capped.installations[0]!.days[0]!.page_view === 20000, "Coverage exposes the limit while preserving exact accepted counts");
at += 86400000; const expiration = await store.expireWebsiteSourceData(capacityTenant, capacitySystem); equal(expiration.expiredReceipts, 20000, "System expiry releases the full retry window after its real TTL");
await store.receiveWebsiteSourceEvent(capacityTenant, capacityRow.publicId, { ...last, eventId: opaque() }, capacityPublic); equal(JSON.parse(await readFile(capacityPath, "utf8")).receipts.length, 1, "A new report resumes after physical retry expiry");
await writeFile(capacityPath, Buffer.alloc(store.WEBSITE_SOURCE_LIMITS.bytes + 1, 120)); await reject(store.listWebsiteSources(capacityTenant, capacityOptions)); equal((await readFile(capacityPath)).length, store.WEBSITE_SOURCE_LIMITS.bytes + 1, "Oversize private data is preserved without replacement");
console.log(`PASS website source maintenance: ${checks} actual sparse-retention/discovery/cursor/capacity/tombstone/preservation checks.`);
