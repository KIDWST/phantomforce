/** Authenticated storage only. No provider requests, actor assumptions or key creation. */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync, renameSync, unlinkSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { parseStrictSocialJson } from "./legacy-social-json.js";
import { assertLegacySocialPrivateDirectorySync, LEGACY_SOCIAL_STORE_ID } from "./legacy-social-paths.js";
import { assertLegacySocialGate, type LegacySocialGate } from "./legacy-social-gate.js";
import { LEGACY_SOCIAL_MAX_BYTES, LegacySocialDocumentSchema, canonicalSocialJson, validateLegacySocialDocument, migrateLegacySocialAccountsDocument, type LegacySocialDocument } from "./legacy-social-schema.js";

export class LegacySocialStorageError extends Error { constructor(public readonly code: string, public readonly statusCode = 503) { super(code === "SOCIAL_CONFLICT" ? "The saved social connection changed. Refresh before continuing." : "Private social custody requires controlled recovery."); this.name = "LegacySocialStorageError"; } }
export const socialFail = (code = "SOCIAL_STORAGE", status = 503): never => { throw new LegacySocialStorageError(code, status); };
export const socialDigest = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const envelope = z.object({ version: z.literal(2), purpose: z.literal("phantomforce.legacy-social.custody.v2"), storeId: z.literal(LEGACY_SOCIAL_STORE_ID), revision: z.number().int().positive().safe(), keyId: z.string().min(1).max(64), iv: z.string().regex(/^[a-f0-9]{24}$/u), tag: z.string().regex(/^[a-f0-9]{32}$/u), ciphertext: z.string().max(LEGACY_SOCIAL_MAX_BYTES).regex(/^[A-Za-z0-9+/]+={0,2}$/u) }).strict();
const samePath = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
export function readPinnedSocialBytes(path: string, maximum = LEGACY_SOCIAL_MAX_BYTES): Buffer | null {
  let fd: number | undefined, observed = false;
  try {
    const before = lstatSync(path); observed = true;
    const regular = (info: typeof before) => info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && info.size > 0 && info.size <= maximum;
    const matches = (info: typeof before) => regular(info) && info.dev === before.dev && info.ino === before.ino && info.size === before.size && info.mtimeMs === before.mtimeMs && info.ctimeMs === before.ctimeMs;
    if (!regular(before) || !samePath(realpathSync(path), path)) return socialFail();
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); if (!matches(fstatSync(fd))) return socialFail();
    const bytes = Buffer.alloc(before.size); let offset = 0;
    while (offset < bytes.length) { const count = readSync(fd, bytes, offset, Math.min(65536, bytes.length - offset), offset); if (!count) return socialFail(); offset += count; }
    if (!matches(fstatSync(fd)) || !matches(lstatSync(path)) || !samePath(realpathSync(path), path)) return socialFail(); return bytes;
  } catch (error) { if (!observed && (error as NodeJS.ErrnoException).code === "ENOENT") return null; if (error instanceof LegacySocialStorageError) throw error; return socialFail(); }
  finally { if (fd !== undefined) closeSync(fd); }
}
export function createLegacySocialStorage(options: { path: string; secret: string; keyId: string }) {
  const { path, keyId } = options, root = dirname(path), key = createHash("sha256").update("phantomforce.legacy-social.custody.key.v2\0").update(options.secret).digest();
  const metadata = new WeakMap<object, { sha256: string; byteLength: number }>();
  let observedHead = false;
  const aad = (revision: number) => Buffer.from(JSON.stringify(["phantomforce.legacy-social.custody.v2", 2, LEGACY_SOCIAL_STORE_ID, revision, keyId]));
  function read(file = path): LegacySocialDocument | null {
    assertLegacySocialPrivateDirectorySync(root); const bytes = readPinnedSocialBytes(file); if (!bytes) { if (file === path && observedHead) return socialFail(); return null; } if (file === path) observedHead = true;
    try { const sealed = envelope.parse(parseStrictSocialJson(new TextDecoder("utf8", { fatal: true }).decode(bytes))); if (sealed.keyId !== keyId) return socialFail("SOCIAL_ORIGINAL_KEY_REQUIRED");
      const encrypted = Buffer.from(sealed.ciphertext, "base64"); if (encrypted.toString("base64") !== sealed.ciphertext) return socialFail();
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "hex")); decipher.setAAD(aad(sealed.revision)); decipher.setAuthTag(Buffer.from(sealed.tag, "hex"));
      const clear = Buffer.concat([decipher.update(encrypted), decipher.final()]); let value: LegacySocialDocument;
      try { value = LegacySocialDocumentSchema.parse(parseStrictSocialJson(new TextDecoder("utf8", { fatal: true }).decode(clear))); validateLegacySocialDocument(value); } finally { clear.fill(0); }
      if (value.storeId !== LEGACY_SOCIAL_STORE_ID || value.revision !== sealed.revision) return socialFail(); assertLegacySocialPrivateDirectorySync(root);
      metadata.set(value, { sha256: socialDigest(bytes), byteLength: bytes.length }); return value;
    } catch (error) { if (error instanceof LegacySocialStorageError) throw error; return socialFail(); }
  }
  function validatePending(current: LegacySocialDocument | null, pending: LegacySocialDocument) {
    if (pending.revision !== (current?.revision || 0) + 1 && !(current && pending.revision === current.revision && socialDigest(JSON.stringify(pending)) === socialDigest(JSON.stringify(current)))) return socialFail();
    if (current?.version === 2 && pending.version === 3) {
      if (current.migration?.phase === "prepared" || canonicalSocialJson(pending) !== canonicalSocialJson({ ...migrateLegacySocialAccountsDocument(current), revision: current.revision + 1 })) return socialFail("SOCIAL_MIGRATION_CONFLICT");
      return;
    }
    if (current?.version === 3 && pending.version !== 3) return socialFail("SOCIAL_MIGRATION_CONFLICT");
    for (const row of pending.connections) {
      const old = current?.connections.find(item => item.tenantId === row.tenantId && item.connection.platform === row.connection.platform && (current.version === 2 || item.connection.incarnation === row.connection.incarnation));
      if (old && canonicalSocialJson(old.connection) === canonicalSocialJson(row.connection)) continue;
      if (!current && pending.migration?.phase === "prepared" && row.connection.issuerState === "legacy_unverified") continue;
      const attempt = current?.attempts.find(item => item.attemptId === row.connection.authorizationAttemptId && item.tenantId === row.tenantId && item.platform === row.connection.platform && (item.phase === "consumed" || item.phase === "selecting"));
      const completed = pending.attempts.find(item => item.attemptId === attempt?.attemptId);
      if (!attempt?.app || attempt.appDigest !== row.connection.appDigest || attempt.app.protocol !== row.connection.protocol || row.connection.issuerState !== "authorization_exchange"
        || row.connection.accountIdentity && (row.connection.accountIdentity.clientId !== attempt.app.clientId || row.connection.accountIdentity.resourceId !== row.connection.accountId)
        || row.connection.revision !== (old?.connection.revision || 0) + 1 || old && (row.connection.incarnation !== old.connection.incarnation || row.connection.connectedAt !== old.connection.connectedAt || Date.parse(row.connection.updatedAt) <= Date.parse(old.connection.updatedAt))
        || (old ? !attempt.expected || attempt.expected.incarnation !== old.connection.incarnation || attempt.expected.revision !== old.connection.revision || attempt.expected.updatedAt !== old.connection.updatedAt : attempt.expected !== null)
        || completed?.phase !== "completed" || completed.completed?.incarnation !== row.connection.incarnation || completed.completed?.revision !== row.connection.revision || completed.completed?.updatedAt !== row.connection.updatedAt) return socialFail();
    }
  }
  function pending(current: LegacySocialDocument | null) { const value = read(path + ".pending"); if (value) validatePending(current, value); return value; }
  function assertHead(current: LegacySocialDocument | null) {
    const actual = read(path); if (!current && !actual) return;
    if (!current || !actual || metadata.get(actual)?.sha256 !== metadata.get(current)?.sha256) return socialFail("SOCIAL_CONFLICT", 409);
  }
  function cleanPending(gate: LegacySocialGate, current: LegacySocialDocument | null) {
    const value = pending(current); if (!value) return; const observed = metadata.get(value)!;
    if (current?.version === 2 && value.version === 3) return socialFail("SOCIAL_MIGRATION_REQUIRED");
    const again = read(path + ".pending"); if (!again || metadata.get(again)?.sha256 !== observed.sha256) return socialFail();
    assertLegacySocialGate(gate, { root, storeId: LEGACY_SOCIAL_STORE_ID }); assertHead(current); unlinkSync(path + ".pending");
  }
  async function save(gate: LegacySocialGate, current: LegacySocialDocument | null, input: LegacySocialDocument, admit: () => Promise<void>, purpose: "runtime" | "legacy-import" | "accounts-migrate") {
    if (purpose === "runtime" && (current?.version === 2 || input.version !== 3)) return socialFail("SOCIAL_MIGRATION_REQUIRED");
    if (purpose === "legacy-import" && (input.version !== 2 || !input.migration || current && (current.version !== 2 || current.migration?.phase !== "prepared"))) return socialFail("SOCIAL_MIGRATION_CONFLICT");
    if (purpose === "accounts-migrate" && (!current || current.version !== 2 || current.migration?.phase === "prepared"
      || canonicalSocialJson(input) !== canonicalSocialJson(migrateLegacySocialAccountsDocument(current)))) return socialFail("SOCIAL_MIGRATION_CONFLICT");
    const next = LegacySocialDocumentSchema.parse({ ...structuredClone(input), revision: (current?.revision || 0) + 1 }); validateLegacySocialDocument(next);
    const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(aad(next.revision));
    const clear = Buffer.from(JSON.stringify(next)); let ciphertext: Buffer; try { if (clear.length > LEGACY_SOCIAL_MAX_BYTES) return socialFail("SOCIAL_CAPACITY", 409); ciphertext = Buffer.concat([cipher.update(clear), cipher.final()]); } finally { clear.fill(0); }
    const bytes = Buffer.from(JSON.stringify({ version: 2, purpose: "phantomforce.legacy-social.custody.v2", storeId: LEGACY_SOCIAL_STORE_ID, revision: next.revision, keyId, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: ciphertext.toString("base64") })); ciphertext.fill(0);
    if (bytes.length > LEGACY_SOCIAL_MAX_BYTES) return socialFail("SOCIAL_CAPACITY", 409);
    let handle: FileHandle | undefined, identity: { dev: number; ino: number } | undefined; const digest = socialDigest(bytes);
    const owned = () => { if (!handle || !identity) return false; const named = lstatSync(path + ".pending"), opened = fstatSync(handle.fd); if (!named.isFile() || named.isSymbolicLink() || named.nlink !== 1 || named.dev !== identity.dev || named.ino !== identity.ino || opened.dev !== identity.dev || opened.ino !== identity.ino || named.size !== bytes.length || opened.size !== bytes.length) return false; const observed = readPinnedSocialBytes(path + ".pending"); return observed !== null && socialDigest(observed) === digest; };
    try {
      await admit(); assertLegacySocialGate(gate, { root, storeId: LEGACY_SOCIAL_STORE_ID }); assertLegacySocialPrivateDirectorySync(root); assertHead(current);
      handle = await open(path + ".pending", "wx+", 0o600); const stat = await handle.stat(); identity = { dev: stat.dev, ino: stat.ino }; await handle.writeFile(bytes); await handle.sync();
      await admit(); assertLegacySocialGate(gate, { root, storeId: LEGACY_SOCIAL_STORE_ID }); assertLegacySocialPrivateDirectorySync(root); assertHead(current); if (!owned()) return socialFail();
      // No awaited work follows the final admission and exact file comparisons.
      renameSync(path + ".pending", path); observedHead = true; identity = undefined; metadata.set(next, { sha256: digest, byteLength: bytes.length }); return next;
    } finally { if (identity) { try { if (owned()) unlinkSync(path + ".pending"); } catch { /* Foreign or damaged pending bytes are preserved. */ } } await handle?.close(); }
  }
  function accountsMigration(current: LegacySocialDocument | null): "none" | "required" | "resume_required" | "complete" {
    const staged = pending(current);
    if (current?.version === 2 && staged?.version === 3) return "resume_required";
    return current ? current.version === 2 ? "required" : "complete" : "none";
  }
  async function migrateAccounts(gate: LegacySocialGate, current: LegacySocialDocument | null, admit: () => Promise<void>, options: { resumeOnly?: boolean } = {}) {
    if (Object.keys(options).some(key => key !== "resumeOnly") || options.resumeOnly !== undefined && typeof options.resumeOnly !== "boolean") return socialFail("SOCIAL_MIGRATION_CONFLICT");
    const resumeOnly = options.resumeOnly === true;
    if (current) { const source = current, copy = structuredClone(source), observed = metadata.get(source); if (!observed) return socialFail("SOCIAL_CONFLICT", 409); metadata.set(copy, { ...observed }); current = copy; }
    await admit(); assertLegacySocialGate(gate, { root, storeId: LEGACY_SOCIAL_STORE_ID }); assertHead(current);
    const staged = pending(current);
    if (current?.version === 2 && staged?.version === 3) {
      const observed = metadata.get(staged)!; await admit(); assertLegacySocialGate(gate, { root, storeId: LEGACY_SOCIAL_STORE_ID }); assertHead(current);
      const again = pending(current); if (!again || metadata.get(again)?.sha256 !== observed.sha256 || metadata.get(again)?.byteLength !== observed.byteLength) return socialFail("SOCIAL_MIGRATION_CONFLICT");
      // No awaited work follows final authority and pinned-head comparisons.
      renameSync(path + ".pending", path); observedHead = true; return again;
    }
    if (staged && !resumeOnly) return socialFail("SOCIAL_RECOVERY_REQUIRED");
    if (!current || current.version === 3 || resumeOnly) return current;
    if (current.migration?.phase === "prepared") return socialFail("SOCIAL_MIGRATION_REQUIRED");
    return save(gate, current, migrateLegacySocialAccountsDocument(current), admit, "accounts-migrate");
  }
  return { read, pending, cleanPending,
    save: (gate: LegacySocialGate, current: LegacySocialDocument | null, input: LegacySocialDocument, admit: () => Promise<void>) => save(gate, current, input, admit, "runtime"),
    saveLegacyMigration: (gate: LegacySocialGate, current: LegacySocialDocument | null, input: LegacySocialDocument, admit: () => Promise<void>) => save(gate, current, input, admit, "legacy-import"),
    accountsMigration, migrateAccounts, assertHead, metadata: (document: LegacySocialDocument) => metadata.get(document) };
}
export type LegacySocialStorage = ReturnType<typeof createLegacySocialStorage>;
