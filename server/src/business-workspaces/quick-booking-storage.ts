/** Isolated encrypted consultation journal. No implicit key creation, old-grant reuse or repair. */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, renameSync, unlinkSync } from "node:fs";
import { mkdir, open, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { assertNativeGooglePrivateBase } from "../connectors/google-private-storage.js";
import { loadLegacySocialEncryption } from "../connectors/legacy-social-encryption.js";
import { parseStrictSocialJson } from "../connectors/legacy-social-json.js";

import { QuickBookingActorSchema, QuickBookingDocumentSchema, QuickBookingError, bookingFail as fail, defaultQuickBookingSettings, type QuickBookingActor, type QuickBookingDocument } from "./quick-booking-schema.js";
export type QuickBookingOperation = "read" | "start" | "complete" | "provider" | "settings" | "booking" | "disconnect";
export type QuickBookingViewFence = Readonly<{assertCurrent(): void}>;
export type QuickBookingStoreOptions = {root?: string; now?: () => number; encryption?: () => {secret: string; keyId: string} | Promise<{secret: string; keyId: string}>;
 authorize: (actor: QuickBookingActor | null, operation: QuickBookingOperation, ownerUserId?: string) => boolean | Promise<boolean>};
const maximum = 4 * 1024 * 1024, hash = (v: string | Uint8Array) => createHash("sha256").update(v).digest("hex"), random = () => randomBytes(32).toString("base64url");
const envelopeSchema = z.object({purpose:z.literal("phantomforce.quick-booking.custody.v1"),version:z.literal(1),owner:z.string().regex(/^[a-f0-9]{64}$/u),revision:z.number().int().positive().safe(),keyId:z.string().min(1).max(64),iv:z.string().regex(/^[a-f0-9]{24}$/u),tag:z.string().regex(/^[a-f0-9]{32}$/u),ciphertext:z.string().max(maximum).regex(/^[A-Za-z0-9+/]+={0,2}$/u)}).strict();
function checked<T extends z.ZodTypeAny>(schema:T,input:unknown):z.output<T>{const r=schema.safeParse(input);if(!r.success)fail("BOOKING_INPUT",400);return r.data;}
const samePath = (a: string, b: string) => process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../.."), codeRoots = [repo, resolve(repo, "../phantomforce-current"), resolve(repo, "../../deployments/phantomforce-live")];
const servedRoots = codeRoots.flatMap(root => ["app", "assets", "downloads", "support", "phantomstore"].map(name => join(root, name)));
const inside = (base: string, file: string) => { const part = relative(base, file); return part === "" || !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep); };
function privateRoot(root: string) {
  try {
    assertNativeGooglePrivateBase(root);
    let cursor = root;
    while (true) { try { const stat = lstatSync(cursor); if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(realpathSync(cursor), cursor)) fail(); break; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; const parent = dirname(cursor); if (parent === cursor) fail(); cursor = parent; } }
    for (const served of servedRoots) { try { if (inside(realpathSync(served), root)) fail(); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; } }
  } catch { fail("BOOKING_PRIVATE_ROOT"); }
}
function pinned(path: string): Buffer | null {
  let fd: number | undefined, observed = false;
  try {
    const before = lstatSync(path); observed = true;
    const regular = (s: typeof before) => s.isFile() && !s.isSymbolicLink() && s.nlink === 1 && s.size > 0 && s.size <= maximum;
    const matches = (s: typeof before) => regular(s) && s.dev === before.dev && s.ino === before.ino && s.size === before.size && s.mtimeMs === before.mtimeMs && s.ctimeMs === before.ctimeMs;
    if (!regular(before) || !samePath(realpathSync(path), path)) fail();
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); if (!matches(fstatSync(fd))) fail();
    const bytes = Buffer.alloc(before.size); let offset = 0;
    while (offset < bytes.length) { const count = readSync(fd, bytes, offset, Math.min(65536, bytes.length - offset), offset); if (!count) fail(); offset += count; }
    if (readSync(fd, Buffer.alloc(1), 0, 1, offset) !== 0 || !matches(fstatSync(fd)) || !matches(lstatSync(path))) fail();
    return bytes;
  } catch (error) { if (!observed && (error as NodeJS.ErrnoException).code === "ENOENT") return null; if (error instanceof QuickBookingError) throw error; return fail(); }
  finally { if (fd !== undefined) closeSync(fd); }
}

const queues = new Map<string,Promise<unknown>>();
export function createQuickBookingStore(options:QuickBookingStoreOptions){
 const authorize=options.authorize,clock=options.now||Date.now,selectedRoot=options.root||process.env.PHANTOMFORCE_QUICK_BOOKING_DATA_DIR||join(process.env.LOCALAPPDATA||join(homedir(),"AppData","Local"),"PhantomForce","quick-booking");
 if(!isAbsolute(selectedRoot)||typeof authorize!=="function")fail("BOOKING_INPUT",400);
 const root=resolve(selectedRoot);privateRoot(root);
 const encryption=options.encryption||(async()=>{const result=await loadLegacySocialEncryption();if(!result.ready)return fail("BOOKING_KEY_UNAVAILABLE");return {secret:result.secret,keyId:result.keyId};});
 const seen=new Set<string>();
 function validDocument(doc:QuickBookingDocument){
  if(new Set(doc.bookings.map(b=>b.id)).size!==doc.bookings.length||new Set(doc.bookings.map(b=>b.keyHash)).size!==doc.bookings.length||new Set(doc.connection?.calendars.map(c=>c.id)).size!==(doc.connection?.calendars.length||0))fail();
  if(doc.settings.enabled&&(!doc.connection||!doc.connection.calendars.some(c=>c.id===doc.settings.calendarId)))fail();
  for(const b of doc.bookings)if(b.start>=b.end||b.status==="confirmed"&&!b.verifiedAt||b.status!=="confirmed"&&b.verifiedAt)fail();
 }
  async function transaction<T>(rawActor: QuickBookingActor | null, operation: QuickBookingOperation, work: (tx: { actor: QuickBookingActor | null; doc: QuickBookingDocument; save: (next: QuickBookingDocument) => Promise<QuickBookingDocument>; viewFence: () => QuickBookingViewFence; admit: () => Promise<void>; head: () => void }) => Promise<T> | T): Promise<T> {
    const actor = rawActor === null ? null : Object.freeze(QuickBookingActorSchema.parse(structuredClone(rawActor))), owner = hash("quick-booking:client-chicagoshots"), path = join(root, "quick-booking_" + owner + ".json"), lockPath = path + ".lock", pendingPath = path + ".pending";
    let documentOwner: string | undefined;
    const admit = async () => { try { if (await authorize(actor, operation, documentOwner) !== true) fail("BOOKING_AUTHORITY", 403); } catch (error) { if (error instanceof QuickBookingError) throw error; const status = (error as { statusCode?: number }).statusCode; return fail(status === 401 || status === 403 ? "BOOKING_AUTHORITY" : "BOOKING_AUTHORITY_UNAVAILABLE", status === 401 || status === 403 ? 403 : 503); } };
    await admit();
    const previous = queues.get(path) || Promise.resolve();
    const running = previous.catch(() => undefined).then(async () => {
      await admit(); privateRoot(root); await mkdir(root, { recursive: true, mode: 0o700 }); privateRoot(root);
      const rootIdentity = lstatSync(root), deadline = performance.now() + 3000; let gate: FileHandle | undefined;
      while (!gate) { try { gate = await open(lockPath, "wx", 0o600); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; if (performance.now() >= deadline) fail("BOOKING_BUSY"); await delay(15); } }
      const gateIdentity = await gate.stat();
      const guard = () => { privateRoot(root); const currentRoot = lstatSync(root), named = lstatSync(lockPath), opened = fstatSync(gate!.fd); if (currentRoot.dev !== rootIdentity.dev || currentRoot.ino !== rootIdentity.ino || !named.isFile() || named.isSymbolicLink() || named.nlink !== 1 || named.size !== 0 || named.dev !== gateIdentity.dev || named.ino !== gateIdentity.ino || opened.dev !== named.dev || opened.ino !== named.ino) fail(); };
      try {
        const credentials = checked(z.object({ secret: z.string().min(32).max(4096), keyId: z.string().min(1).max(64) }).strict(), await encryption()), key = createHash("sha256").update("phantomforce.quick-booking.custody.key.v1\0").update(credentials.secret).digest();
        const aad = (revision: number) => Buffer.from(JSON.stringify(["phantomforce.quick-booking.custody.v1", owner, revision, credentials.keyId]));
        await admit(); guard(); if (pinned(pendingPath)) fail("BOOKING_RECOVERY_REQUIRED");
        const bytes = pinned(path); let expectedHash = bytes ? hash(bytes) : null;
        if (!bytes && seen.has(path)) fail();
        let doc: QuickBookingDocument;
        if (bytes) {
          try { const sealed = envelopeSchema.parse(parseStrictSocialJson(new TextDecoder("utf8", { fatal: true }).decode(bytes))); if (sealed.owner !== owner || sealed.keyId !== credentials.keyId) fail("BOOKING_ORIGINAL_KEY_REQUIRED"); const cipher = Buffer.from(sealed.ciphertext, "base64"); if (cipher.toString("base64") !== sealed.ciphertext) fail(); const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "hex")); decipher.setAAD(aad(sealed.revision)); decipher.setAuthTag(Buffer.from(sealed.tag, "hex")); const clear = Buffer.concat([decipher.update(cipher), decipher.final()]); try { doc = QuickBookingDocumentSchema.parse(parseStrictSocialJson(new TextDecoder("utf8", { fatal: true }).decode(clear))); } finally { clear.fill(0); } if (doc.version !== sealed.revision || doc.tenantId !== "client-chicagoshots") fail(); validDocument(doc); seen.add(path); } catch (error) { if (error instanceof QuickBookingError) throw error; return fail(); }
        } else doc = { schemaVersion: 1, tenantId: "client-chicagoshots", version: 0, epoch: random(), slotSecret: random(), settings: defaultQuickBookingSettings(), settingsRevision: 0, pending: null, connection: null, bookings: [] };
        const head = () => { guard(); const actual = pinned(path); if ((actual ? hash(actual) : null) !== expectedHash) fail("BOOKING_CONFLICT", 409); };
        const viewFence = (): QuickBookingViewFence => {
          const originalHash = expectedHash, originalRoot = { dev: rootIdentity.dev, ino: rootIdentity.ino };
          return Object.freeze({ assertCurrent() {
            // Intentionally independent of the now-closed transaction gate.
            // The HTTP boundary must perform fresh DB authority first, then
            // this synchronous check last, without another await before send.
            try {
              privateRoot(root); const currentRoot = lstatSync(root);
              if (currentRoot.dev !== originalRoot.dev || currentRoot.ino !== originalRoot.ino) fail("BOOKING_CONFLICT", 409);
              try { lstatSync(pendingPath); fail("BOOKING_CONFLICT", 409); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
              const actual = pinned(path);
              if ((actual ? hash(actual) : null) !== originalHash) fail("BOOKING_CONFLICT", 409);
              privateRoot(root); const finalRoot = lstatSync(root);
              if (finalRoot.dev !== originalRoot.dev || finalRoot.ino !== originalRoot.ino) fail("BOOKING_CONFLICT", 409);
            } catch (error) { if (error instanceof QuickBookingError) throw error; fail(); }
          } });
        };
        documentOwner = doc.connection?.ownerUserId; await admit();
        const save = async (raw: QuickBookingDocument) => {
          const next = QuickBookingDocumentSchema.parse(structuredClone({ ...raw, version: doc.version + 1 })); if (next.tenantId !== "client-chicagoshots") fail(); validDocument(next);
          const clear = Buffer.from(JSON.stringify(next)); if (clear.length > 2 * 1024 * 1024 + 131072) fail("BOOKING_CAPACITY", 409);
          const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(aad(next.version)); let encrypted: Buffer; try { encrypted = Buffer.concat([cipher.update(clear), cipher.final()]); } finally { clear.fill(0); }
          const output = Buffer.from(JSON.stringify({ purpose: "phantomforce.quick-booking.custody.v1", version: 1, owner, revision: next.version, keyId: credentials.keyId, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: encrypted.toString("base64") })); encrypted.fill(0); if (output.length > maximum) fail("BOOKING_CAPACITY", 409);
          let writer: FileHandle | undefined, owned = false; const outputHash = hash(output);
          try { await admit(); head(); writer = await open(pendingPath, "wx+", 0o600); const identity = await writer.stat(); await writer.writeFile(output); await writer.sync(); owned = true;
            await admit(); head(); const staged = lstatSync(pendingPath), stagedBytes = pinned(pendingPath); if (staged.dev !== identity.dev || staged.ino !== identity.ino || !stagedBytes || hash(stagedBytes) !== outputHash) fail();
            renameSync(pendingPath, path); expectedHash = outputHash; owned = false; doc = next; documentOwner = doc.connection?.ownerUserId; seen.add(path); return next;
          } finally { if (owned && writer) { try { const named = lstatSync(pendingPath), opened = fstatSync(writer.fd), staged = pinned(pendingPath); if (named.dev === opened.dev && named.ino === opened.ino && staged && hash(staged) === outputHash) unlinkSync(pendingPath); } catch { /* Unknown residue remains for controlled review. */ } } await writer?.close(); }
        };
        const result = await work({ actor, doc, save, viewFence, admit, head }); await admit(); head(); return result;
      } finally { try { guard(); unlinkSync(lockPath); } finally { await gate.close(); } }
    });
    queues.set(path, running); try { return await running; } catch (error) { if (error instanceof QuickBookingError) throw error; return fail(); } finally { if (queues.get(path) === running) queues.delete(path); }
  }

  return { transaction, prepareViewFence: (actor:QuickBookingActor|null,expectedVersion:number) => transaction(actor,"read",({doc,viewFence})=>{if(doc.version!==expectedVersion)fail("BOOKING_CONFLICT",409);return viewFence();}) };
}
export type QuickBookingStore = ReturnType<typeof createQuickBookingStore>;
