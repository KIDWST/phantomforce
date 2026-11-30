import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mkdtemp, readFile, writeFile, rename, unlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { getOrganizationConfiguration, publishConfigurationChange } from "../src/customization/customization-service.js";
import { configurationDocumentPath, customRecordsDocumentPath, WorkspaceDefinitionError } from "../src/customization/definition-gate.js";
import { createCustomRecord, patchCustomRecord, getCustomRecord, listCustomRecordTypes, customRecordSummary, type CustomRecordStoreOptions } from "../src/business-workspaces/custom-records-store.js";
import { registerWorkspaceCustomizationRoutes } from "../src/customization/workspace-customization-routes.js";

// Exact synthetic OS file/authority seams. No production roots, accounts,
// provider data, transport, source hooks or implementation stubs are used.
const root = await mkdtemp(join(tmpdir(), "pf-record-publication-boundaries-")), tenant = "fixture-publication-boundaries", userId = "fixture-owner", sessionId = "fixture-current-session",
  configPath = configurationDocumentPath(tenant, root), recordPath = customRecordsDocumentPath(tenant, root), pendingPath = recordPath + ".pending", lockPath = configPath + ".lock",
  entitlements = { coBranded: false, whiteLabel: false, internalPhantomForce: false }, privateTitle = "PRIVATE_ACTUAL_MANUAL_BODY";
let checks = 0, role: "owner" | "member" = "owner", revokeDuringConfig = false, configRevokeOccurred = false,
  releaseHook: (() => Promise<void> | void) | null = null, finalAuthorityHook: (() => Promise<void>) | null = null,
  publicationHook: (() => Promise<void>) | null = null, hookPath = pendingPath;
const equal = (actual: unknown, expected: unknown, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
async function rejects(work: Promise<unknown>, code?: string) { await assert.rejects(work, error => error instanceof WorkspaceDefinitionError && (!code || error.code === code) && !error.message.includes(privateTitle)); checks++; }
async function authority() {
  if (finalAuthorityHook) { const hook = finalAuthorityHook; finalAuthorityHook = null; await hook(); }
  if (publicationHook && existsSync(hookPath)) { const hook = publicationHook; publicationHook = null; await hook(); }
  return { actorId: userId, sessionId, role, canWrite: true };
}
const options: CustomRecordStoreOptions = { root, authorize: authority }, originalOpen = fs.open, originalUnlink = fs.unlink, originalFetch = globalThis.fetch, app = Fastify();
fs.open = (async (...args: Parameters<typeof fs.open>) => { const result = await originalOpen(...args);
  if (String(args[0]) === configPath && revokeDuringConfig && existsSync(pendingPath)) { revokeDuringConfig = false; configRevokeOccurred = true; role = "member"; }
  return result;
}) as typeof fs.open;
fs.unlink = (async (...args: Parameters<typeof fs.unlink>) => { const result = await originalUnlink(...args);
  if (String(args[0]) === lockPath && releaseHook) { const hook = releaseHook; releaseHook = null; await hook(); } return result;
}) as typeof fs.unlink;
syncBuiltinESMExports(); globalThis.fetch = (async () => { throw new Error("Provider calls forbidden in manual record fixtures."); }) as typeof fetch;
const current = async () => (await getOrganizationConfiguration(tenant, userId, root)).configuration;
async function publish(patch: unknown, authorize?: () => Promise<boolean>) { const configuration = await current(); return publishConfigurationChange({ tenantId: tenant, actor: userId, root,
  patch, expectedVersion: configuration.version, entitlements, summary: "Boundary fixture", authorize }); }
try {
  const object = { id: "cases", singularLabel: "Case", pluralLabel: "Cases", fields: [{ id: "notes", label: "Notes", type: "short_text", required: true }], rolePermissions: { owner: ["view", "create", "edit", "delete"], member: ["view"] } };
  await publish({ customObjects: [object] }); const digest = (await listCustomRecordTypes(tenant, options)).types[0]!.definitionDigest;
  const created = await createCustomRecord(tenant, "cases", { expectedDefinitionDigest: digest, idempotencyKey: "boundary-create-001", title: privateTitle, values: { notes: "Owned manual record" } }, options), id = created.record.id,
    baseline = await readFile(recordPath), patch = () => patchCustomRecord(tenant, "cases", id, { expectedDefinitionDigest: digest, expectedVersion: 1, title: "Expected authorized edit" }, options);
  for (const replacement of ["bytes", "inode"] as const) {
    let foreign = "", preserved = "";
    publicationHook = async () => { const value = JSON.parse(await readFile(pendingPath, "utf8")); value.records[0].title = "FOREIGN_PENDING_" + replacement; foreign = JSON.stringify(value) + "\n";
      if (replacement === "inode") { preserved = pendingPath + ".fixture-original"; await rename(pendingPath, preserved); } await writeFile(pendingPath, foreign); };
    await rejects(patch()); equal(publicationHook, null, "The actual pre-commit authority boundary was exercised");
    equal(await readFile(recordPath), baseline, "A foreign pending " + replacement + " change never replaces canonical records");
    equal(await readFile(pendingPath, "utf8"), foreign, "Foreign pending bytes are preserved for controlled review");
    if (preserved) { ok((await readFile(preserved, "utf8")).includes("Expected authorized edit"), "The held original file is distinct from the foreign replacement"); await unlink(preserved); } await unlink(pendingPath);
  }
  revokeDuringConfig = true; await rejects(patch(), "CUSTOM_RECORDS_AUTHORITY");
  ok(configRevokeOccurred && !revokeDuringConfig, "Role changed inside the actual awaited final configuration read");
  equal(await readFile(recordPath), baseline, "Loss of role during config I/O prevents durable publication");
  ok(!existsSync(pendingPath), "Denied publication removes its own unmodified pending file"); role = "owner";

  const malformed = JSON.parse(baseline.toString("utf8")); malformed.revision++; malformed.records.push({ ...malformed.records[0] }); const duplicate = JSON.stringify(malformed);
  await writeFile(pendingPath, duplicate); await rejects(patch());
  equal(await readFile(pendingPath, "utf8"), duplicate, "A next-revision duplicate-ID pending document is corrupt and cannot be discarded");
  equal(await readFile(recordPath), baseline, "Corrupt pending cannot reset or update canonical records"); await unlink(pendingPath);

  const configBaseline = await readFile(configPath); hookPath = configPath + ".pending"; let foreignConfig = "";
  publicationHook = async () => { const value = JSON.parse(await readFile(hookPath, "utf8")); value.current.theme.primary = "#117733"; foreignConfig = JSON.stringify(value); await writeFile(hookPath, foreignConfig); };
  await rejects(publish({ theme: { primary: "#4477aa" } }, async () => { await authority(); return true; }));
  equal(publicationHook, null, "Configuration publication uses the same final authority boundary");
  equal(await readFile(configPath), configBaseline, "Foreign config pending cannot replace the published definition");
  equal(await readFile(hookPath, "utf8"), foreignConfig, "Foreign config pending remains untouched"); await unlink(hookPath); hookPath = pendingPath;

  for (const read of [() => getCustomRecord(tenant, "cases", id, options), () => listCustomRecordTypes(tenant, options), () => customRecordSummary(tenant, options)]) {
    releaseHook = () => { role = "member"; }; await rejects(read(), "CUSTOM_RECORDS_AUTHORITY");
    equal(releaseHook, null, "The actual parent-gate release boundary changed current role"); role = "owner";
  }
  equal(await readFile(recordPath), baseline, "Final-return role loss never mutates held records");
  releaseHook = () => { finalAuthorityHook = async () => { const state = await current(); await publish({ customObjects: state.customObjects.map(row => ({ ...row, rolePermissions: { owner: [] } })) }); }; };
  await rejects(getCustomRecord(tenant, "cases", id, options), "CUSTOM_RECORDS_CONFLICT");
  equal(finalAuthorityHook, null, "An actual independent definition publish completed during the final authority await");
  equal(await readFile(recordPath), baseline, "A concurrent current-definition change suppresses a held private read without retargeting its rows");
  equal((await current()).customObjects[0]!.rolePermissions.owner, [], "The concurrently published view revocation is authoritative");
  // Authenticated legacy shape: the incarnation field did not exist in older
  // files. No manager publication or provider migration has occurred yet.
  const oldSchema = JSON.parse(await readFile(configPath, "utf8")); oldSchema.current.customObjects.push({ ...object, id: "legacy_type", singularLabel: "Legacy type", pluralLabel: "Legacy types" });
  await writeFile(configPath, JSON.stringify(oldSchema)); let operator = true;
  const login: AccessSession = { id: "db:" + sessionId, userId, authSessionId: sessionId, role: "client", label: "Fixture current account", canManageAccess: false };
  registerWorkspaceCustomizationRoutes(app, { root, authorize: () => structuredClone(login), entitlements: () => entitlements, tenantForSession: (_session, requested) => requested || tenant,
    loadCurrentSession: async requested => requested === sessionId ? { id: "db:" + sessionId, userId, authSessionId: sessionId, isSuperAdmin: operator,
      memberships: operator ? [] : [{ orgId: tenant, role: "owner" }] } : undefined });
  const requestPublish = (patch: object, version: number) => app.inject({ method: "POST", url: "/phantom-ai/customization/publish", headers: { origin: "https://app.phantomforce.online" },
    payload: { tenant_id: tenant, expected_version: version, patch } });
  let response = await requestPublish({ theme: { primary: "#3377aa" } }, (await current()).version);
  equal(response.statusCode, 200, "Verified platform operator can publish cosmetics with no workspace membership");
  ok(!response.json().can_manage_definitions && !response.body.includes("Legacy type"), "Cosmetic authority grants no private definition capability or response metadata");
  const legacy = (await listCustomRecordTypes(tenant, options)).types.find(type => type.objectId === "legacy_type")!;
  equal([legacy.definitionState, legacy.access.create], ["read_only", false], "A cosmetic-only publication preserves absent lineage and readonly legacy records");
  ok((await current()).customObjects.find(type => type.id === "legacy_type")!.lineageId === undefined, "No hidden lineage migration occurs during cosmetic publication");
  await rejects(createCustomRecord(tenant, "legacy_type", { expectedDefinitionDigest: legacy.definitionDigest, idempotencyKey: "legacy-not-yet-published", title: "Unapproved legacy activation", values: { notes: "Must wait" } }, options), "CUSTOM_RECORDS_AUTHORITY");
  operator = false; const beforeDefinition = await current(); response = await requestPublish({ customObjects: beforeDefinition.customObjects }, beforeDefinition.version);
  equal(response.statusCode, 200, "An ordinary current workspace owner can explicitly republish definitions");
  ok(response.json().can_manage_definitions === true, "Definition activation uses actual workspace authority without a platform flag");
  const activated = (await listCustomRecordTypes(tenant, options)).types.find(type => type.objectId === "legacy_type")!;
  equal([activated.definitionState, activated.access.create], ["ready", true], "Explicit owner definition publication assigns the new server lineage");
  equal(await readFile(recordPath), baseline, "Neither cosmetic nor definition publication rewrites existing manual record bytes");
  console.log(JSON.stringify({ ok: true, suite: "custom-records-publication-boundaries", checks, actualPendingInodeAndBytes: true, finalRoleAndDefinitionFences: true }));
} finally {
  fs.open = originalOpen; fs.unlink = originalUnlink; syncBuiltinESMExports(); globalThis.fetch = originalFetch;
  await app.close(); if (!resolve(root).startsWith(resolve(tmpdir()))) throw new Error("Unsafe fixture cleanup target"); await rm(root, { recursive: true, force: true });
}
