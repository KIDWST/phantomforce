import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { getOrganizationConfiguration, publishConfigurationChange, previewConfigurationChange } from "../src/customization/customization-service.js";
import { configurationDocumentPath, customRecordsDocumentPath, WorkspaceDefinitionError } from "../src/customization/definition-gate.js";
import { createCustomRecord, patchCustomRecord, listCustomRecordTypes, getCustomRecord, readCustomRecordsDocument, type CustomRecordStoreOptions } from "../src/business-workspaces/custom-records-store.js";
import type { OrganizationConfiguration } from "../src/customization/schemas.js";
const entitlements = { coBranded: false, whiteLabel: false, internalPhantomForce: false }, tenant = "fixture-record-definition", actor = { actorId: "fixture-owner", sessionId: "fixture-login", role: "owner" as const };
const opts = (root: string): CustomRecordStoreOptions => ({ root, authorize: async () => actor });
const current = async (root: string) => (await getOrganizationConfiguration(tenant, actor.actorId, root)).configuration;
const publish = async (root: string, patch: unknown) => { const state = await current(root); return publishConfigurationChange({ tenantId: tenant, actor: actor.actorId, root, patch, expectedVersion: state.version, summary: "Definition fixture", entitlements }); };
const simple = () => ({ id: "cases", singularLabel: "Case", pluralLabel: "Cases", fields: [{ id: "name_text", label: "Name", type: "short_text" as const, required: true }], rolePermissions: { owner: ["view", "create", "edit", "delete"] } });
if (["--race-create", "--race-publish"].includes(process.argv[2])) {
  const [mode, root, digest] = process.argv.slice(2);
  try { if (mode === "--race-create") await createCustomRecord(tenant, "cases", { expectedDefinitionDigest: digest, idempotencyKey: "race-create-001", title: "Racing record", values: { name_text: "Saved" } }, opts(root));
    else { const config = await current(root); await publish(root, { customObjects: config.customObjects.map(row => ({ ...row, fields: [...row.fields, { id: "required_later", label: "Required later", type: "short_text", required: true }] })) }); }
    process.stdout.write("accepted"); process.exit(0);
  } catch (error) { if (error instanceof WorkspaceDefinitionError && error.code === "CUSTOM_RECORDS_CONFLICT" || error instanceof z.ZodError) { process.stdout.write("conflict"); process.exit(0); } process.stderr.write(String((error as { code?: string }).code || "Unexpected fixture failure")); process.exit(1); }
}
let checks = 0; const root = await mkdtemp(join(tmpdir(), "pf-custom-definitions-")), check = (value: unknown, message: string) => { assert.ok(value, message); checks++; }, reject = async (work: () => Promise<unknown>) => { await assert.rejects(work); checks++; };
const runChild = (mode: string, childRoot: string, digest: string) => new Promise<string>((resolve, rejectChild) => { const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), mode, childRoot, digest], { cwd: process.cwd(), windowsHide: true }); let output = "", error = ""; child.stdout.on("data", value => output += value); child.stderr.on("data", value => error += value); child.on("error", rejectChild); child.on("exit", code => code === 0 ? resolve(output) : rejectChild(new Error(error))); });
try {
  const scalarTypes = ["long_text", "number", "currency", "percentage", "date", "datetime", "checkbox", "select", "multi_select", "email", "phone", "url", "status"] as const;
  await publish(root, { customObjects: [{ ...simple(), fields: [...simple().fields, ...scalarTypes.map((type, index) => ({ id: "field_" + index, label: type, type, options: ["One", "Two"] }))] }] });
  let definition = (await current(root)).customObjects[0], digest = (await listCustomRecordTypes(tenant, opts(root))).types[0].definitionDigest;
  const values = { name_text: "First", field_0: "Multiline\nprivate text", field_1: -4.25, field_2: 12.34, field_3: 105.5, field_4: "2024-02-29", field_5: "2026-11-29T07:00:00-06:00", field_6: false,
    field_7: "One", field_8: ["One", "Two"], field_9: "private@example.test", field_10: "+1 (312) 555-0100", field_11: "https://example.test/project", field_12: "Two" };
  const created = await createCustomRecord(tenant, "cases", { expectedDefinitionDigest: digest, idempotencyKey: "all-scalar-values", title: "All scalar fields", values }, opts(root));
  check(created.record.values.field_2 === 12.34 && created.record.values.field_3 === 105.5, "Currency/percentage preserve finite decimal operator values without minor-unit or range inference");
  check(created.record.values.field_5 === "2026-11-29T13:00:00.000Z" && created.record.values.field_6 === false, "Datetime normalizes explicit offset to UTC; false checkbox remains a value");
  for (const [key, value] of [["field_1", "4"], ["field_2", Infinity], ["field_4", "2026-02-29"], ["field_5", "2026-02-30T10:00:00Z"], ["field_5", "2026-11-29T10:00"], ["field_6", "false"], ["field_7", "Unpublished"], ["field_8", ["One", "One"]], ["field_9", "not-an-email"], ["field_11", "javascript:alert(1)"], ["field_11", "https://user:pass@example.test"], ["name_text", "x".repeat(241)]] as Array<[string, unknown]>) {
    await reject(() => createCustomRecord(tenant, "cases", { expectedDefinitionDigest: digest, idempotencyKey: "bad-scalar-" + key, title: "Rejected", values: { ...values, [key]: value } }, opts(root)));
  }
  await reject(() => createCustomRecord(tenant, "cases", { expectedDefinitionDigest: digest, idempotencyKey: "oversized-values", title: "Rejected", values: { ...values, field_0: "x".repeat(6001) } }, opts(root)));
  const sourceBytes = await readFile(customRecordsDocumentPath(tenant, root));
  for (const patch of [
    { customObjects: [{ ...definition, fields: definition.fields.filter(field => field.id !== "field_0") }] },
    { customObjects: [{ ...definition, fields: definition.fields.map(field => field.id === "field_1" ? { ...field, type: "short_text" } : field) }] },
    { customObjects: [{ ...definition, fields: definition.fields.map(field => field.id === "field_7" ? { ...field, options: ["Two"] } : field) }] },
    { customObjects: [{ ...definition, fields: [...definition.fields, { id: "new_required", label: "New required", type: "short_text", required: true }] }] }
  ]) { const preview = await previewConfigurationChange({ tenantId: tenant, actor: actor.actorId, root, patch, entitlements }); check(!preview.valid, "Definition preview protects existing populated values"); await reject(() => publish(root, patch)); }
  check((await readFile(customRecordsDocumentPath(tenant, root))).equals(sourceBytes), "Every rejected definition change preserves exact saved record bytes");
  await publish(root, { customObjects: [{ ...definition, fields: definition.fields.map(field => field.id === "field_0" ? { ...field, readOnly: true } : field) }] });
  digest = (await listCustomRecordTypes(tenant, opts(root))).types[0].definitionDigest;
  const retained = await patchCustomRecord(tenant, "cases", created.record.id, { expectedDefinitionDigest: digest, expectedVersion: 1, values: { name_text: "Edited" } }, opts(root));
  check(retained.values.field_0 === values.field_0 && !Object.hasOwn(retained.values, "field_1"), "Full editable replacement preserves readonly values and clears omitted editable values");
  await reject(() => patchCustomRecord(tenant, "cases", created.record.id, { expectedDefinitionDigest: digest, expectedVersion: 2, values: { name_text: "Edited", field_0: "Overwrite readonly" } }, opts(root)));
  definition = (await current(root)).customObjects[0];
  await publish(root, { customObjects: [...(await current(root)).customObjects, { ...simple(), id: "legacy_type" }] });
  const file = configurationDocumentPath(tenant, root), legacyDoc = JSON.parse(await readFile(file, "utf8")); delete legacyDoc.current.customObjects.find((row: { id: string }) => row.id === "legacy_type").lineageId; await writeFile(file, JSON.stringify(legacyDoc));
  const legacyBefore = await readFile(file), legacyView = (await listCustomRecordTypes(tenant, opts(root))).types.find(type => type.objectId === "legacy_type")!;
  check(legacyView.definitionState === "read_only" && !legacyView.access.create && (await readFile(file)).equals(legacyBefore), "Legacy no-lineage definition is read-only; GET performs no backfill");
  await publish(root, { theme: { primary: "#22ee88" } }); check((await listCustomRecordTypes(tenant, opts(root))).types.find(type => type.objectId === "legacy_type")?.definitionState === "read_only", "Cosmetic publication cannot activate legacy definitions");
  await publish(root, { customObjects: (await current(root)).customObjects }); check((await listCustomRecordTypes(tenant, opts(root))).types.find(type => type.objectId === "legacy_type")?.definitionState === "ready", "Explicit manager definition republish assigns legacy lineage");
  for (let index = 0; index < 2; index++) {
    const childRoot = join(root, "race-" + index); await publish(childRoot, { customObjects: [simple()] }); const oldDigest = (await listCustomRecordTypes(tenant, opts(childRoot))).types[0].definitionDigest;
    const outcomes = await Promise.all([runChild("--race-create", childRoot, oldDigest), runChild("--race-publish", childRoot, oldDigest)]);
    check(outcomes.filter(value => value === "accepted").length === 1, "ACTUAL separate processes cannot both publish an incompatible required field and save the old draft");
    const saved = await readCustomRecordsDocument(tenant, childRoot), final = await current(childRoot);
    check(!saved?.records.length || !final.customObjects[0].fields.some(field => field.id === "required_later"), "Final authoritative configuration and saved rows remain mutually valid");
  }
  const visible = await getCustomRecord(tenant, "cases", created.record.id, opts(root)); check(visible.values.name_text === "Edited" && visible.values.field_0 === values.field_0, "Reconstruction reads exact retained manual values");
  console.log(JSON.stringify({ ok: true, checks, actualCrossProcessDefinitionRace: true }));
} finally { await rm(root, { recursive: true, force: true }); }
