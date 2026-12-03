import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile, rm, rename, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getOrganizationConfiguration, publishConfigurationChange } from "../src/customization/customization-service.js";
import { configurationDocumentPath, customRecordsDocumentPath } from "../src/customization/definition-gate.js";
import { createCustomRecord, listCustomRecordTypes, patchCustomRecord, readCustomRecordAnalyticsSnapshot, type CustomRecordAuthority, type CustomRecordStoreOptions } from "../src/business-workspaces/custom-records-store.js";
import { createCustomRecordAnalyticsAdapter } from "../src/business-workspaces/custom-records-analytics.js";
import { createAnalyticsSource, listAnalyticsSources } from "../src/business-workspaces/analytics-source-store.js";
import { createAnalyticsSourceProjectors, type AnalyticsLinkedCandidate } from "../src/business-workspaces/analytics-source-projections.js";

const temporary = await mkdtemp(join(tmpdir(), "pf-custom-record-analytics-")), root = join(temporary, "definitions"), analyticsRoot = join(temporary, "analytics");
const tenants = ["hot-flash-docs", "gridiron-queens", "client-chicagoshots"], tenant = tenants[0], asOf = Date.now() + 60000;
let at = asOf, allowed = true, actor: CustomRecordAuthority = { actorId: "fixture-owner", sessionId: "fixture-custom-record-analytics-session", role: "owner", canWrite: true }, checks = 0;
const equal = (actual: unknown, expected: unknown, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
async function denied(work: () => Promise<unknown>, message: string) { await assert.rejects(work, Error, message); checks++; }
function rejectsSync(work: () => unknown, message: string) { assert.throws(work, Error, message); checks++; }
const options: CustomRecordStoreOptions = { root, now: () => at, authorize: async () => { if (!allowed) throw Error("Fixture current authority revoked"); return { ...actor }; } };
const access = () => ({ canManage: ["owner", "admin"].includes(actor.role), ...actor });
const identity = (selected = tenant) => ({ tenantId: selected, userId: actor.actorId, authSessionId: actor.sessionId });
const adapter = (selected = tenant, override = {}) => createCustomRecordAnalyticsAdapter(identity(selected), { ...options, ...override });
const entitlements = { coBranded: false, whiteLabel: false, internalPhantomForce: false };
const object = (id: string, member = false) => ({ id, singularLabel: "Saved item", pluralLabel: "Saved items " + id, icon: "db", fields: [{ id: "private_note", label: "Private note", type: "long_text", required: false, options: [], readOnly: false }],
  rolePermissions: { owner: ["view", "create", "edit", "delete"], admin: [], member: member ? ["view"] : [], client: [] } });
async function config(selected = tenant) { return (await getOrganizationConfiguration(selected, actor.actorId, root)).configuration; }
async function publish(patch: unknown, selected = tenant) { const before = await config(selected); return publishConfigurationChange({ tenantId: selected, actor: actor.actorId, root, entitlements, expectedVersion: before.version, patch, summary: "Synthetic record analytics fixture" }); }
const choose = (rows: AnalyticsLinkedCandidate[], id: string, metric: string) => rows.find(row => row.label.includes(id) && row.definition.metric === metric)!;
const originalFetch = globalThis.fetch; let providerCalls = 0;
globalThis.fetch = (async () => { providerCalls++; throw Error("No network permitted in custom record analytics fixture"); }) as typeof fetch;

try {
  for (const selected of tenants) await publish({ customObjects: [object("guests", true), object("hidden"), object("empty")] }, selected);
  const type = (await listCustomRecordTypes(tenant, options)).types.find(row => row.objectId === "guests")!;
  const savedIds: string[] = [];
  for (const [index, instant] of ["2026-11-27T23:00:00Z", "2026-11-29T01:00:00Z", "2026-11-29T02:00:00Z"].entries()) {
    at = Date.parse(instant);
    const created = await createCustomRecord(tenant, "guests", { expectedDefinitionDigest: type.definitionDigest, idempotencyKey: "analytics-create-" + index, title: "PRIVATE_RECORD_TITLE_" + index, values: { private_note: "PRIVATE_CUSTOM_VALUE" } }, options);
    savedIds.push(created.record.id);
  }
  at = asOf;
  await patchCustomRecord(tenant, "guests", savedIds[2], { expectedDefinitionDigest: type.definitionDigest, expectedVersion: 1, archived: true }, options);
  const configFile = configurationDocumentPath(tenant, root), dataFile = customRecordsDocumentPath(tenant, root), originalConfig = await readFile(configFile), originalData = await readFile(dataFile);
  const first = adapter(), candidates = await first.candidates(tenant);
  equal(candidates.length, 9, "Each of three viewable published objects has exactly three fixed count metrics");
  const active = choose(candidates, "guests", "active-record-count"), archived = choose(candidates, "guests", "archived-record-count"), created = choose(candidates, "guests", "created-record-count");
  check(active && archived && created, "Actual published custom record type appears in Analytics");
  equal((await first.read(tenant, active.definition)).points.map(row => row.value), [2], "Active snapshot counts actual retained nonarchived records");
  equal((await first.read(tenant, archived.definition)).points.map(row => row.value), [1], "Archived snapshot stays separate from active state");
  equal((await first.read(tenant, active.definition)).points[0].date, new Date(asOf).toISOString().slice(0, 10), "Snapshots are dated by observation, never invented past state");
  const history = await first.read(tenant, created.definition);
  equal(history.points.map(row => [row.date, row.value]), [["2026-11-27", 1], ["2026-11-29", 2]], "Created history includes archived records on genuine UTC creation dates with gaps");
  check(!history.points.some(row => row.date === "2026-11-28"), "Missing dates are not zero-filled");
  equal(active.definition.semantics, "snapshot", "Current-state count has snapshot semantics"); equal(created.definition.semantics, "daily_total", "Creation count has daily-total semantics");
  const emptyActive = choose(candidates, "empty", "active-record-count"), emptyCreated = choose(candidates, "empty", "created-record-count");
  equal((await first.read(tenant, emptyActive.definition)).points[0].value, 0, "Known empty published object has a real zero current snapshot");
  equal((await first.read(tenant, emptyCreated.definition)).points, [], "Empty object creates no invented historical events");
  const fence = await first.prepareView!(); fence.assertCurrent(access()); checks++;
  const serialized = JSON.stringify({ candidates, history, active: await first.read(tenant, active.definition) });
  check(!serialized.includes("PRIVATE_RECORD_TITLE") && !serialized.includes("PRIVATE_CUSTOM_VALUE") && savedIds.every(id => !serialized.includes(id)), "No record title, custom value or source row identity enters Analytics");
  check(!active.definition.reference.includes("guests") && /^crobj_[a-f0-9]{64}$/u.test(active.definition.reference), "Saved references are opaque rather than private object identifiers");
  equal(await readFile(configFile), originalConfig, "Aggregate GET leaves configuration bytes unchanged"); equal(await readFile(dataFile), originalData, "Aggregate GET leaves original record bytes unchanged");
  for (const other of tenants.slice(1)) {
    const sibling = adapter(other), rows = await sibling.candidates(other);
    equal(rows.length, 9, "Same capability works in another brand without configured providers");
    check(!rows.some(row => row.id === active.id), "Opaque count candidates are tenant and lineage bound");
    equal(await sibling.resolveCandidate!(other, active.id), null, "A foreign brand's candidate never resolves");
    await denied(() => sibling.read(other, active.definition), "A foreign saved definition cannot read another brand");
  }
  await denied(() => first.candidates(tenants[1]), "Factory actor cannot be rebound through the tenant argument");
  for (const changes of [{ metric: "arbitrary-sum" }, { semantics: "daily_total" }, { bindingVersion: "forged" }, { reference: "guests" }]) await denied(() => first.read(tenant, { ...active.definition, ...changes } as typeof active.definition), "Malformed selected count semantics/reference cannot execute");
  const source = (await createAnalyticsSource(tenant, { label: "Reviewed saved item count", unit: "count", definition: active.definition }, actor.actorId, { root: analyticsRoot, now: () => asOf, authorize: () => true })).source;
  const persisted = (await listAnalyticsSources(tenant, { root: analyticsRoot, now: () => asOf, authorize: () => true })).sources;
  const projectors = createAnalyticsSourceProjectors(tenant, { additionalAdapters: [adapter()], now: () => asOf, businessRecords: async () => [] });
  equal((await projectors.project(persisted))[0].points[0].value, 2, "Fresh request reconstructs a persisted existing-format link from actual records");
  const issued = await projectors.prepareView();
  equal(issued.applyCurrent(await projectors.project(persisted), await projectors.listCandidates(), access()).sources[0].points[0].value, 2, "Existing shared Analytics final-fence API accepts the exact issued aggregate");
  actor.role = "member";
  const member = adapter(), memberCandidates = await member.candidates(tenant), memberFence = await member.prepareView!();
  equal(memberCandidates.length, 3, "Published object view permission filters candidates independently from Analytics membership");
  check(memberCandidates.every(row => row.label.includes("guests")), "Hidden type labels and counts never enter a member picker");
  memberFence.assertCurrent(access()); checks++;
  actor.role = "client";
  rejectsSync(() => memberFence.assertCurrent(access()), "Member to client demotion is refused although both canManage flags are false");
  await denied(() => member.prepareView!(), "Fresh final authority refresh also refuses role changes");
  equal((await adapter().candidates(tenant)).length, 0, "Client cannot infer record type names or count zeros for hidden definitions");
  actor.role = "owner";
  const ownerFence = await adapter().prepareView!(); actor.role = "admin";
  rejectsSync(() => ownerFence.assertCurrent(access()), "Owner to admin change is refused although both manager flags are true"); actor.role = "owner";
  allowed = false; await denied(() => readCustomRecordAnalyticsSnapshot(tenant, options), "Revoked current authority is not an empty dataset"); allowed = true;
  const expired = await adapter().prepareView!();
  rejectsSync(() => expired.assertCurrent({ ...access(), sessionId: "different-session" }), "Final response binds exact login, not just role");
  rejectsSync(() => expired.assertCurrent({ ...access(), actorId: "different-owner" }), "Final response binds exact actor");
  rejectsSync(() => expired.assertCurrent({ canManage: true }), "Boolean manager status alone cannot authorize custom counts");
  const beforeMutation = await adapter().prepareView!();
  await patchCustomRecord(tenant, "guests", savedIds[1], { expectedDefinitionDigest: type.definitionDigest, expectedVersion: 1, archived: true }, options);
  rejectsSync(() => beforeMutation.assertCurrent(access()), "A record update during another adapter await invalidates the issued count view");
  const afterArchive = adapter(), afterArchiveRows = await afterArchive.candidates(tenant);
  equal((await afterArchive.read(tenant, choose(afterArchiveRows, "guests", "active-record-count").definition)).points[0].value, 1, "New request observes archived state truthfully");
  equal((await afterArchive.read(tenant, choose(afterArchiveRows, "guests", "created-record-count").definition)).points.map(row => row.value), [1, 2], "Archiving never subtracts old creation events");
  const originalAfterArchive = await readFile(dataFile), beforeConfigEdit = await adapter().prepareView!();
  await publish({ customObjects: (await config()).customObjects.map(row => row.id === "guests" ? { ...row, singularLabel: "Participant" } : row) });
  rejectsSync(() => beforeConfigEdit.assertCurrent(access()), "Definition mutation after counts were read cannot pass final source fence");
  const stale = await createAnalyticsSourceProjectors(tenant, { additionalAdapters: [adapter()], businessRecords: async () => [] }).project([source]);
  equal(stale[0].coverage.state, "unavailable", "Saved count pins exact object definition instead of silently rebinding after edits"); equal(stale[0].points, [], "Stale definition never becomes a zero chart");
  equal(await readFile(dataFile), originalAfterArchive, "Definition/chart reads do not migrate or rewrite original records");
  let permissions = 0;
  await denied(() => readCustomRecordAnalyticsSnapshot(tenant, { ...options, authorize: async () => { if (++permissions === 3) throw Error("Permission changed while source was held"); return { ...actor }; } }), "Actual final permission callback loss after the gated read refuses the snapshot");
  const savedData = await readFile(dataFile); let changingReads = 0;
  await denied(() => readCustomRecordAnalyticsSnapshot(tenant, { ...options, authorize: async () => {
    if (++changingReads === 3) { const changed = JSON.parse(savedData.toString()); changed.revision++; changed.records[0].version++; changed.records[0].title = "Concurrent private edit"; await writeFile(dataFile, JSON.stringify(changed)); }
    return { ...actor };
  } }), "Actual file mutation during final authority await cannot authenticate a different dataset head");
  await writeFile(dataFile, savedData);
  const snapshot = await readCustomRecordAnalyticsSnapshot(tenant, options); await snapshot.refreshAuthority();
  await rename(root, join(temporary, "original-definitions")); await symlink(join(temporary, "original-definitions"), root, process.platform === "win32" ? "junction" : "dir");
  rejectsSync(() => snapshot.assertCurrent(access()), "A root junction replacement is rejected even when it resolves to the original leaf bytes");
  await unlink(root); await rename(join(temporary, "original-definitions"), root);
  const configBytes = await readFile(configFile);
  await rename(configFile, configFile + ".fixture-preserved");
  await denied(() => readCustomRecordAnalyticsSnapshot(tenant, options), "Existing saved rows with missing configuration are unavailable, not an empty valid dataset");
  equal((await adapter().candidates(tenant)).length, 0, "Missing configuration never advertises zero-valued sources for existing records");
  equal(await readFile(dataFile), savedData, "Missing configuration preserves saved records"); await rename(configFile + ".fixture-preserved", configFile);
  // Isolated copy of the existing production directory guard derives only
  // synthetic public roots. Never replace a real app/served directory.
  const shadow = join(temporary, "shadow-project"), shadowModule = join(shadow, "server/src/customization/definition-gate.ts"), privateRoot = join(temporary, "shadow-private");
  await mkdir(dirname(shadowModule), { recursive: true }); await mkdir(privateRoot);
  await writeFile(join(shadow, "package.json"), '{"type":"module"}');
  await writeFile(shadowModule, await readFile(fileURLToPath(new URL("../src/customization/definition-gate.ts", import.meta.url))));
  const sharedGuard = (await import(pathToFileURL(shadowModule).href)).assertDefinitionDirectorySync;
  sharedGuard(privateRoot); checks++;
  await symlink(privateRoot, join(shadow, "app"), process.platform === "win32" ? "junction" : "dir");
  rejectsSync(() => sharedGuard(privateRoot), "Shared final directory guard rejects a newly served alias pointing at previously private data");
  await writeFile(configFile, "{broken");
  equal((await adapter().candidates(tenant)).length, 0, "Corrupt configuration is unavailable, not a valid zero source");
  await denied(() => readCustomRecordAnalyticsSnapshot(tenant, options), "Corrupt configuration cannot mint an aggregate view");
  equal(await readFile(configFile, "utf8"), "{broken", "Unknown corrupt configuration is preserved"); await writeFile(configFile, configBytes);
  await writeFile(dataFile, "{foreign");
  await denied(() => readCustomRecordAnalyticsSnapshot(tenant, options), "Corrupt record document cannot become count zeros");
  equal(await readFile(dataFile, "utf8"), "{foreign", "Unknown corrupt records are preserved"); await writeFile(dataFile, savedData);
  for (const mode of ["future", "tenant", "duplicate"]) {
    const invalid = JSON.parse(savedData.toString());
    if (mode === "future") { invalid.records[0].createdAt = invalid.records[0].updatedAt = new Date(asOf + 86400000).toISOString(); }
    if (mode === "tenant") invalid.records[0].tenantId = tenants[1];
    if (mode === "duplicate") invalid.records.push(invalid.records[0]);
    const bytes = JSON.stringify(invalid); await writeFile(dataFile, bytes);
    await denied(() => readCustomRecordAnalyticsSnapshot(tenant, options), "Invalid " + mode + " source refuses aggregate instead of inventing values"); equal(await readFile(dataFile, "utf8"), bytes, "Invalid " + mode + " source remains intact");
  }
  await writeFile(dataFile, savedData);
  const missingLineage = JSON.parse(configBytes.toString()); delete missingLineage.current.customObjects.find((row: { id: string }) => row.id === "empty").lineageId;
  await writeFile(configFile, JSON.stringify(missingLineage));
  check(!(await adapter().candidates(tenant)).some(row => row.label.includes("empty")), "Legacy/missing lineage cannot authorize a new typed count link"); await writeFile(configFile, configBytes);
  const oldEmpty = choose(await adapter().candidates(tenant), "empty", "active-record-count");
  await publish({ customObjects: (await config()).customObjects.filter(row => row.id !== "empty") }); await publish({ customObjects: [...(await config()).customObjects, object("empty")] });
  equal(await adapter().resolveCandidate!(tenant, oldEmpty.id), null, "Removed/recreated empty type cannot rebind old opaque identity");
  const baseline = JSON.parse((await readFile(dataFile)).toString()), template = baseline.records[0];
  baseline.records = Array.from({ length: 5000 }, (_, index) => ({ ...template, id: randomUUID(), keyHash: createHash("sha256").update("fixture-" + index).digest("hex"), archived: index % 2 === 0 }));
  await writeFile(dataFile, JSON.stringify(baseline));
  const capacity = adapter(), capacityRows = await capacity.candidates(tenant);
  equal((await capacity.read(tenant, choose(capacityRows, "guests", "active-record-count").definition)).points[0].value, 2500, "Full five-thousand-record bound is counted without page/recent slicing");
  equal((await capacity.read(tenant, choose(capacityRows, "guests", "archived-record-count").definition)).points[0].value, 2500, "Full archived bound remains independently exact");
  baseline.records.push({ ...template, id: randomUUID(), keyHash: "f".repeat(64) }); await writeFile(dataFile, JSON.stringify(baseline));
  await denied(() => readCustomRecordAnalyticsSnapshot(tenant, options), "Over-capacity source fails explicitly instead of silently slicing"); baseline.records.pop(); await writeFile(dataFile, JSON.stringify(baseline));
  const excessiveDates = { ...baseline, records: Array.from({ length: 1001 }, (_, index) => {
    const stamp = new Date(asOf - index * 86400000).toISOString();
    return { ...template, id: randomUUID(), keyHash: createHash("sha256").update("dated-" + index).digest("hex"), archived: false, createdAt: stamp, updatedAt: stamp };
  }) };
  const datedBytes = JSON.stringify(excessiveDates); await writeFile(dataFile, datedBytes);
  const dated = adapter(), datedCandidates = await dated.candidates(tenant);
  equal((await dated.read(tenant, choose(datedCandidates, "guests", "active-record-count").definition)).points[0].value, 1001, "Date-series capacity does not silently shrink current snapshot counts");
  await denied(() => dated.read(tenant, choose(datedCandidates, "guests", "created-record-count").definition), "Over-thousand-date history is explicitly unavailable rather than truncated");
  equal(await readFile(dataFile, "utf8"), datedBytes, "Projection capacity refusal never rewrites retained history"); await writeFile(dataFile, JSON.stringify(baseline));
  const objects = (await config()).customObjects; await publish({ customObjects: [...objects, ...Array.from({ length: 50 - objects.length }, (_, index) => object("extra_" + index))] });
  equal((await adapter().candidates(tenant)).length, 150, "All fifty published types fit bounded three-metric adapter inventory");
  equal(providerCalls, 0, "Custom count feature never requests a provider or external network");
  console.log(JSON.stringify({ ok: true, suite: "custom-records-analytics", checks, actualPersistedRecords: true, currentPermissionAndSourceFences: true, noProviderCalls: true }));
} finally {
  globalThis.fetch = originalFetch;
  const target = resolve(temporary); assert.ok(dirname(target) === resolve(tmpdir()) && target.includes("pf-custom-record-analytics-")); await rm(target, { recursive: true, force: true });
}
