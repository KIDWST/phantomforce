/** Durable, encrypted custody for opt-in ChicagoShots due-task Web Push. */
import { createCipheriv, createDecipheriv, createECDH, ECDH, createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { renameSync } from "node:fs";
import { open, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { assertLegacySocialGate, withLegacySocialGate } from "../connectors/legacy-social-gate.js";
import { loadLegacySocialEncryption } from "../connectors/legacy-social-encryption.js";
import { parseStrictSocialJson } from "../connectors/legacy-social-json.js";
import { readPinnedSocialBytes } from "../connectors/legacy-social-storage.js";

const purpose = "phantomforce.chicagoshots.due-task-push.v1";
const gateId = createHash("sha256").update(purpose).digest("base64url");
const maximumBytes = 768 * 1024;
const endpointPatterns = new Map<string, RegExp>([
  ["fcm.googleapis.com", /^\/fcm\/send\/[A-Za-z0-9_:%.-]+$/u],
  ["updates.push.services.mozilla.com", /^\/wpush\/v[12]\/[A-Za-z0-9_-]+$/u],
  ["web.push.apple.com", /^\/[A-Za-z0-9_-]+$/u],
]);

export const dueTaskPushFingerprint = (endpoint: string) => createHash("sha256").update(endpoint).digest("hex");
export const dueTaskPushEndpoint = z.string().min(12).max(2048).refine(value => {
  try {
    const parsed = new URL(value);
    return parsed.href === value && parsed.protocol === "https:" && !parsed.port && !parsed.username && !parsed.password
      && !parsed.search && !parsed.hash && !/%(?:00|0a|0d|2e|2f|5c)/iu.test(parsed.pathname)
      && endpointPatterns.get(parsed.hostname)?.test(parsed.pathname) === true;
  } catch { return false; }
});

const auth = z.string().length(22).regex(/^[A-Za-z0-9_-]+$/u).refine(value => Buffer.from(value, "base64url").toString("base64url") === value);
const p256dh = z.string().length(87).regex(/^[A-Za-z0-9_-]+$/u).refine(value => {
  const publicKey = Buffer.from(value, "base64url");
  if (publicKey[0] !== 4 || publicKey.toString("base64url") !== value) return false;
  try { ECDH.convertKey(publicKey, "prime256v1"); return true; } catch { return false; }
});
export const dueTaskPushSubscription = z.object({
  endpoint: dueTaskPushEndpoint,
  expirationTime: z.number().int().positive().safe().nullable().optional(),
  keys: z.object({ auth, p256dh }).strict(),
}).strict();

export type DueTaskPushSubscription = z.infer<typeof dueTaskPushSubscription>;
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/u);
const deviceSchema = z.object({
  enrollmentId: z.string().uuid(),
  fingerprint,
  userId: z.string().min(1).max(180).regex(/^[\x21-\x7e]+$/u),
  subscription: dueTaskPushSubscription,
}).strict().refine(device => device.fingerprint === dueTaskPushFingerprint(device.subscription.endpoint));
const receiptSchema = z.object({
  fingerprint,
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  attempts: z.number().int().min(1).max(3),
  attemptedAt: z.number().int().positive().safe(),
  state: z.enum(["claimed", "retry", "finished"]),
}).strict();
const stateSchema = z.object({
  version: z.literal(1),
  devices: z.array(deviceSchema).max(64),
  receipts: z.array(receiptSchema).max(1024),
}).strict().refine(state => new Set(state.devices.map(device => device.fingerprint)).size === state.devices.length
  && new Set(state.receipts.map(receipt => receipt.day + receipt.fingerprint)).size === state.receipts.length);
const envelopeSchema = z.object({
  version: z.literal(1),
  keyId: z.string().min(1).max(64),
  iv: z.string().regex(/^[a-f0-9]{24}$/u),
  tag: z.string().regex(/^[a-f0-9]{32}$/u),
  ciphertext: z.string().max(maximumBytes).regex(/^[A-Za-z0-9+/]+={0,2}$/u),
}).strict();

type State = z.infer<typeof stateSchema>;
export type DueTaskPushDevice = z.infer<typeof deviceSchema>;
type Encryption = { secret: string; keyId: string };
export type DueTaskPushStorageOptions = {
  root?: string;
  encryption?: () => Encryption | null | Promise<Encryption | null>;
};

export class DueTaskPushError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) { super(message); }
}

export function dueTaskPushUnavailable() {
  return new DueTaskPushError(503, "DUE_TASK_PUSH_UNAVAILABLE", "PhantomForce could not access private notification storage.");
}

export function createDueTaskPushStorage(options: DueTaskPushStorageOptions = {}) {
  const configuredRoot = options.root || process.env.PHANTOMFORCE_DUE_TASK_PUSH_DIR
    || join(process.env.LOCALAPPDATA || join(homedir(), ".local", "share"), "PhantomForce", "due-task-notifications");
  const root = resolve(configuredRoot);
  const file = join(root, "subscriptions.v1.json");
  const loadEncryption = options.encryption ?? (async () => {
    const source = await loadLegacySocialEncryption();
    return source.ready ? { secret: source.secret, keyId: source.keyId } : null;
  });
  const keyFor = async () => {
    if (!isAbsolute(configuredRoot)) throw dueTaskPushUnavailable();
    const credentials = await loadEncryption();
    if (credentials && (credentials.secret.length < 32 || credentials.secret.length > 4096 || !credentials.keyId || credentials.keyId.length > 64)) {
      throw dueTaskPushUnavailable();
    }
    return credentials;
  };

  async function transact<T>(work: (state: State) => { result: T; changed?: boolean }, authorizeCommit?: () => Promise<void>): Promise<T> {
    const credentials = await keyFor();
    if (!credentials) throw dueTaskPushUnavailable();
    return withLegacySocialGate({ root, storeId: gateId }, async gate => {
      const aad = Buffer.from(JSON.stringify([purpose, credentials.keyId]), "utf8");
      const key = createHmac("sha256", credentials.secret).update(aad).update("\0state").digest();
      const bytes = readPinnedSocialBytes(file, maximumBytes);
      let state: State = { version: 1, devices: [], receipts: [] };
      if (bytes) {
        try {
          const envelope = envelopeSchema.parse(parseStrictSocialJson(bytes.toString("utf8")));
          if (envelope.keyId !== credentials.keyId) throw dueTaskPushUnavailable();
          const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "hex"));
          decipher.setAAD(aad);
          decipher.setAuthTag(Buffer.from(envelope.tag, "hex"));
          const clear = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "base64")), decipher.final()]);
          try { state = stateSchema.parse(parseStrictSocialJson(clear.toString("utf8"))); }
          finally { clear.fill(0); }
        } catch { throw dueTaskPushUnavailable(); }
      }
      const { result, changed } = work(state);
      if (!changed) return result;

      const next = stateSchema.safeParse(state);
      if (!next.success) throw dueTaskPushUnavailable();
      const clear = Buffer.from(JSON.stringify(next.data));
      try {
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", key, iv);
        cipher.setAAD(aad);
        const ciphertext = Buffer.concat([cipher.update(clear), cipher.final()]);
        const output = JSON.stringify({
          version: 1, keyId: credentials.keyId, iv: iv.toString("hex"),
          tag: cipher.getAuthTag().toString("hex"), ciphertext: ciphertext.toString("base64"),
        });
        if (Buffer.byteLength(output) > maximumBytes) throw dueTaskPushUnavailable();
        const pending = file + "." + randomUUID() + ".pending";
        const writer = await open(pending, "wx", 0o600);
        try {
          try { await writer.writeFile(output); await writer.sync(); }
          finally { await writer.close(); }
          await authorizeCommit?.();
          assertLegacySocialGate(gate, { root, storeId: gateId });
          const current = readPinnedSocialBytes(file, maximumBytes);
          if (bytes ? !current?.equals(bytes) : current) throw dueTaskPushUnavailable();
          renameSync(pending, file);
        } finally {
          await unlink(pending).catch(error => {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          });
        }
      } finally { clear.fill(0); }
      return result;
    });
  }

  async function vapidKeys() {
    const credentials = await keyFor();
    if (!credentials) return null;
    // Separate the stable VAPID signing key from the encrypted custody key.
    for (let counter = 0; counter < 4; counter += 1) {
      const privateKey = createHmac("sha256", credentials.secret).update(purpose + "\0vapid\0" + counter).digest();
      try {
        const curve = createECDH("prime256v1");
        curve.setPrivateKey(privateKey);
        return { privateKey: privateKey.toString("base64url"), publicKey: curve.getPublicKey().toString("base64url") };
      } catch { /* Retry the negligible out-of-range elliptic curve scalar. */ }
      finally { privateKey.fill(0); }
    }
    throw dueTaskPushUnavailable();
  }

  return { transact, vapidKeys };
}
