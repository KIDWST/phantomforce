/** Private first-party configuration/aggregate storage. Unknown pending data is
 * preserved; this module never steals a lock or promotes a crash copy. */
import { createHash } from "node:crypto";
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync, renameSync, unlinkSync, type Stats } from "node:fs";
import { lstat, open, type FileHandle } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { assertDefinitionDirectory, assertWorkspaceDefinitionGate, definitionRoot, withWorkspaceDefinitionGate, type WorkspaceDefinitionGate } from "../customization/definition-gate.js";
import { parseStrictSocialJson } from "../connectors/legacy-social-json.js";
import { WEBSITE_SOURCE_LIMITS, WebsiteSourceDocumentSchema, type WebsiteSourceDocument } from "./website-source-schema.js";
import { validBusinessTenant } from "./business-scope.js";

export class WebsiteSourceError extends Error {
  constructor(public readonly code: string, public readonly statusCode = 503) { super(code === "WEBSITE_SOURCE_INPUT" ? "Check the website installation fields." : code === "WEBSITE_SOURCE_AUTHORITY" ? "Current workspace permission is required." : code === "WEBSITE_SOURCE_NOT_FOUND" ? "This website installation is unavailable." : code === "WEBSITE_SOURCE_CONFLICT" ? "The website installation changed. Refresh before continuing." : code === "WEBSITE_SOURCE_CAPACITY" ? "This workspace has reached its website source capacity." : code === "WEBSITE_SOURCE_CONTACT_UNAVAILABLE" ? "Create this workspace's hosted intake form before enabling its contact button." : "Website source storage needs controlled review. Saved data was preserved."); this.name = "WebsiteSourceError"; }
}
export const websiteSourceFailure = (code = "WEBSITE_SOURCE_STORAGE", status = 503): never => { throw new WebsiteSourceError(code, status); };
export const websiteSourceHash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../.."), codeRoots = [repo, resolve(repo, "../phantomforce-current"), resolve(repo, "../../deployments/phantomforce-live")], publicRoots = codeRoots.flatMap(root => ["app", "assets", "downloads", "support", "phantomstore"].map(name => join(root, name)));
const canonical = (path: string) => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
export function websiteSourceDocumentPath(tenantId: string, root?: string) { if (!validBusinessTenant(tenantId) || tenantId === "occasionally-odd") return websiteSourceFailure("WEBSITE_SOURCE_INPUT", 400); const base = definitionRoot(root || process.env.PHANTOMFORCE_WEBSITE_SOURCES_DIR || join(repo, "server/.local/website-sources")); return join(base, "website_" + websiteSourceHash(["workspace-website-source-v1", tenantId]) + ".json"); }
export function assertWebsiteSourceDirectorySync(root: string) {
  definitionRoot(root); let current = resolve(root);
  while (true) { try { const info = lstatSync(current); if (!info.isDirectory() || info.isSymbolicLink() || canonical(realpathSync(current)) !== canonical(current)) return websiteSourceFailure(); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; } const parent = dirname(current); if (parent === current) break; current = parent; }
  for (const served of [...codeRoots, ...publicRoots]) { let actual: string; try { actual = canonical(realpathSync(served)); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; } const target = canonical(root); if (target === actual || publicRoots.includes(served) && target.startsWith(actual + sep)) return websiteSourceFailure(); }
}
const regular = (value: Stats) => value.isFile() && !value.isSymbolicLink() && value.nlink === 1 && value.size > 0 && value.size <= WEBSITE_SOURCE_LIMITS.bytes;
const same = (a: Stats, b: Stats) => regular(b) && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const signature = (value: Stats) => JSON.stringify([value.dev, value.ino, value.size, value.mtimeMs, value.ctimeMs]);
export type WebsiteSourceHead = { signature: string | null; digest: string | null };
export function websiteSourceHead(path: string): WebsiteSourceHead {
  assertWebsiteSourceDirectorySync(dirname(path)); try { const stat = lstatSync(path); if (!regular(stat) || canonical(realpathSync(path)) !== canonical(path)) return websiteSourceFailure(); return { signature: signature(stat), digest: null }; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { signature: null, digest: null }; throw error; }
}
export const websiteConfiguration = (doc: WebsiteSourceDocument) => websiteSourceHash([doc.tenantId, doc.configurationRevision, doc.installations.map(({ days: _, lastReceivedAt: _last, currentPublicLastReceivedAt: _current, ...configuration }) => configuration), doc.createReceipts]);
export function validateWebsiteSourceDocument(raw: unknown, tenantId?: string): WebsiteSourceDocument {
  const parsed = WebsiteSourceDocumentSchema.safeParse(raw); if (!parsed.success) return websiteSourceFailure(); const doc = parsed.data, ids = new Set<string>(), installations = new Set<string>(), publics = new Set<string>(), receipts = new Set<string>(), creates = new Set<string>();
  if (tenantId !== undefined && doc.tenantId !== tenantId || doc.configurationRevision > doc.revision || doc.installations.filter(row => row.removedAt === null).length > WEBSITE_SOURCE_LIMITS.installations) return websiteSourceFailure();
  for (const row of doc.installations) { if (ids.has(row.id) || installations.has(row.installationId) || publics.has(row.publicId) || row.removedAt !== null && row.enabled || Date.parse(row.updatedAt) < Date.parse(row.createdAt) || row.currentPublicLastReceivedAt !== null && (row.lastReceivedAt === null || Date.parse(row.currentPublicLastReceivedAt) > Date.parse(row.lastReceivedAt)) || row.contact.enabled && row.contact.formId === null) return websiteSourceFailure(); ids.add(row.id); installations.add(row.installationId); publics.add(row.publicId);
    const days = new Set<string>(); for (const day of row.days) { if (days.has(day.date) || !Number.isFinite(Date.parse(day.date + "T00:00:00.000Z")) || new Date(day.date + "T00:00:00.000Z").toISOString().slice(0, 10) !== day.date || day.lastReceivedAt.slice(0, 10) !== day.date || day.page_view + day.contact_open < 1) return websiteSourceFailure(); days.add(day.date); }
  }
  for (const receipt of doc.receipts) { if (receipts.has(receipt.keyHash) || !installations.has(receipt.installationId) || Date.parse(receipt.expiresAt) !== Date.parse(receipt.receivedAt) + WEBSITE_SOURCE_LIMITS.dedupWindowMs) return websiteSourceFailure(); receipts.add(receipt.keyHash); }
  for (const receipt of doc.createReceipts) { if (creates.has(receipt.keyHash) || !ids.has(receipt.id)) return websiteSourceFailure(); creates.add(receipt.keyHash); }
  return doc;
}
async function readStoredWebsiteDocument(path: string, tenantId?: string): Promise<{ document: WebsiteSourceDocument | null; head: WebsiteSourceHead }> {
  let handle: FileHandle | undefined, observed = false;
  try { await assertDefinitionDirectory(dirname(path)); const before = await lstat(path); observed = true; if (!regular(before) || canonical(realpathSync(path)) !== canonical(path)) return websiteSourceFailure(); handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); const opened = await handle.stat(); if (!same(before, opened)) return websiteSourceFailure();
    const chunks: Buffer[] = []; let size = 0; while (true) { const bytes = Buffer.alloc(65536), part = await handle.read(bytes, 0, bytes.length, null); if (!part.bytesRead) break; size += part.bytesRead; if (size > WEBSITE_SOURCE_LIMITS.bytes) return websiteSourceFailure(); chunks.push(bytes.subarray(0, part.bytesRead)); }
    if (size !== before.size || !same(opened, await handle.stat()) || !same(opened, await lstat(path))) return websiteSourceFailure(); assertWebsiteSourceDirectorySync(dirname(path)); const bytes = Buffer.concat(chunks), value = validateWebsiteSourceDocument(parseStrictSocialJson(new TextDecoder("utf8", { fatal: true }).decode(bytes)), tenantId); return { document: value, head: { signature: signature(opened), digest: createHash("sha256").update(bytes).digest("hex") } };
  } catch (error) { if (!observed && (error as NodeJS.ErrnoException).code === "ENOENT") return { document: null, head: { signature: null, digest: null } }; if (error instanceof WebsiteSourceError) throw error; return websiteSourceFailure(); }
  finally { await handle?.close(); }
}
export function readWebsiteSourceDocument(path: string, tenantId: string) { return readStoredWebsiteDocument(path, tenantId); }
/** Internal expiry discovery: scope only, never configuration or aggregate rows. */
export async function inspectWebsiteSourceStoredScope(path: string) { const result = await readStoredWebsiteDocument(path); if (!result.document || websiteSourceDocumentPath(result.document.tenantId, dirname(path)) !== resolve(path)) return websiteSourceFailure(); return { tenantId: result.document.tenantId }; }
type Pending = { fd: number; dev: number; ino: number; bytes: Buffer; prepared: boolean; configuration: string };
const pendingOwners = new Map<string, Pending>(), transitions = new Map<string, Map<string, { previous: string | null; configuration: string }>>();
export function assertWebsiteSourceArtifacts(path: string, configuration?: string) {
  let names: string[]; try { names = readdirSync(dirname(path)); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  if (names.some(name => name.startsWith(basename(path) + ".") && name !== basename(path) + ".pending")) return websiteSourceFailure("WEBSITE_SOURCE_RECOVERY_REQUIRED");
  if (!names.includes(basename(path) + ".pending")) return; const owned = pendingOwners.get(path); if (!owned?.prepared || configuration !== undefined && owned.configuration !== configuration || !samePending(path, owned)) return websiteSourceFailure("WEBSITE_SOURCE_RECOVERY_REQUIRED");
}
function samePending(path: string, value: Pending) { try { const opened = fstatSync(value.fd), named = lstatSync(path + ".pending"); if (!regular(opened) || !same(opened, named) || opened.dev !== value.dev || opened.ino !== value.ino || opened.size !== value.bytes.length || canonical(realpathSync(path + ".pending")) !== canonical(path + ".pending")) return false;
  let position = 0; while (position < value.bytes.length) { const bytes = Buffer.alloc(Math.min(65536, value.bytes.length - position)), count = readSync(value.fd, bytes, 0, bytes.length, position); if (!count || !value.bytes.subarray(position, position + count).equals(bytes.subarray(0, count))) return false; position += count; } return same(opened, fstatSync(value.fd)) && same(opened, lstatSync(path + ".pending")); } catch { return false; } }
function pinnedHeadBytes(path: string) { let fd: number | undefined; try { const named = lstatSync(path); if (!regular(named)) return websiteSourceFailure(); fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); const opened = fstatSync(fd); if (!same(named, opened)) return websiteSourceFailure(); const bytes = Buffer.alloc(opened.size); let position = 0; while (position < bytes.length) { const count = readSync(fd, bytes, position, Math.min(65536, bytes.length - position), position); if (!count) return websiteSourceFailure(); position += count; } if (!same(opened, fstatSync(fd)) || !same(opened, lstatSync(path)) || canonical(realpathSync(path)) !== canonical(path)) return websiteSourceFailure(); return bytes; } finally { if (fd !== undefined) closeSync(fd); } }
export function assertWebsiteSourceTransition(path: string, original: WebsiteSourceHead, configuration: string) {
  assertWebsiteSourceDirectorySync(dirname(path)); assertWebsiteSourceArtifacts(path, configuration); const current = websiteSourceHead(path); if (current.signature === original.signature) return;
  let key = current.signature; const history = transitions.get(path), visited = new Set<string>(); while (key !== original.signature) { if (key === null || visited.has(key)) return websiteSourceFailure("WEBSITE_SOURCE_CONFLICT", 409); visited.add(key); const entry = history?.get(key); if (!entry || entry.configuration !== configuration) return websiteSourceFailure("WEBSITE_SOURCE_CONFLICT", 409); key = entry.previous; }
}
export async function writeWebsiteSourceDocument(gate: WorkspaceDefinitionGate, scope: { tenantId: string; root: string; gateRoot: string; path: string }, previous: WebsiteSourceHead, input: WebsiteSourceDocument, beforeCommit: () => Promise<void>) {
  const value = validateWebsiteSourceDocument(input, scope.tenantId), bytes = Buffer.from(JSON.stringify(value) + "\n"); if (bytes.length > WEBSITE_SOURCE_LIMITS.bytes) return websiteSourceFailure("WEBSITE_SOURCE_CAPACITY", 429); let handle: FileHandle | undefined, pending: Pending | undefined, admissionFailed = false;
  const assert = () => { assertWorkspaceDefinitionGate(gate, scope.tenantId, scope.gateRoot); assertWebsiteSourceDirectorySync(scope.root); const current = websiteSourceHead(scope.path); if (current.signature !== previous.signature || current.signature !== null && createHash("sha256").update(pinnedHeadBytes(scope.path)).digest("hex") !== previous.digest) return websiteSourceFailure("WEBSITE_SOURCE_CONFLICT", 409); };
  try { assert(); assertWebsiteSourceArtifacts(scope.path); handle = await open(scope.path + ".pending", "wx+", 0o600); const info = await handle.stat(); pending = { fd: handle.fd, dev: info.dev, ino: info.ino, bytes, prepared: false, configuration: websiteConfiguration(value) }; pendingOwners.set(scope.path, pending); await handle.writeFile(bytes); await handle.sync(); pending.prepared = true;
    try { await beforeCommit(); } catch (error) { admissionFailed = true; throw error; } assert(); if (!samePending(scope.path, pending)) return websiteSourceFailure(); renameSync(scope.path + ".pending", scope.path); pendingOwners.delete(scope.path); pending = undefined;
    const head = websiteSourceHead(scope.path); if (head.signature === null) return websiteSourceFailure(); const history = transitions.get(scope.path) || new Map(); history.set(head.signature, { previous: previous.signature, configuration: websiteConfiguration(value) }); while (history.size > 1024) history.delete(history.keys().next().value!); transitions.set(scope.path, history); while (transitions.size > 256) transitions.delete(transitions.keys().next().value!); return head;
  } catch (error) { if (admissionFailed || error instanceof WebsiteSourceError) throw error; return websiteSourceFailure(); }
  finally { if (pending) { try { if (samePending(scope.path, pending)) unlinkSync(scope.path + ".pending"); } catch { /* Unknown or changed pending data is preserved. */ } if (pendingOwners.get(scope.path) === pending) pendingOwners.delete(scope.path); } await handle?.close(); }
}
export { withWorkspaceDefinitionGate };
