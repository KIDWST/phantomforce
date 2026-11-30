import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createNativeGoogleConfigurationStore, NativeGoogleConfigurationError } from "../src/connectors/native-gmail-configuration.js";
import type { GoogleOAuthClientConfiguration } from "../src/connectors/google-oauth-client.js";

const root = await mkdtemp(join(tmpdir(), "phantomforce-google-configuration-"));
const env = { LOCALAPPDATA: root, PHANTOMFORCE_GOOGLE_DATA_DIR: join(root, "native") };
const encryption = { ready: true as const, source: "environment" as const, created: false, keyId: "fixture-v1", secret: "fixture-stable-master-secret-32-characters-or-more" };
const client: GoogleOAuthClientConfiguration = { key: "fixture-main", projectId: "fixture-project", clientId: "fixture-main.apps.googleusercontent.com",
  clientSecret: "fixture-client-secret-private", redirectUri: "https://app.example.test/app/google-mailbox-callback.html", features: ["gmail-inbox"] };
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
async function rejects(work: Promise<unknown>, code: string) {
  await assert.rejects(work, (error: unknown) => error instanceof NativeGoogleConfigurationError && error.code === code && !error.message.includes(client.clientSecret)); checks++;
}
try {
  const store = createNativeGoogleConfigurationStore({ env, encryption });
  const initial = await store.operatorStatus();
  check(initial.revision === 0 && !initial.enabled && !initial.youtubeEnabled && initial.clients.length === 0 && initial.legacyCoverage === "unknown", "Unconfigured providers remain independently disabled and unverified");
  await assert.rejects(readdir(env.PHANTOMFORCE_GOOGLE_DATA_DIR), { code: "ENOENT" }); checks++;
  const input = { expectedRevision: 0, enabled: true, legacyCoverage: "complete-managed" as const, clients: [client] };
  await rejects(store.update(input, async () => false), "GOOGLE_CONFIGURATION_AUTHORITY");
  await rejects(store.update(input, async () => "false" as unknown as boolean), "GOOGLE_CONFIGURATION_AUTHORITY");
  await rejects(store.update(input, async () => { throw new Error(client.clientSecret); }), "GOOGLE_CONFIGURATION_AUTHORITY");
  let publicationChecks = 0;
  await rejects(store.update(input, async () => ++publicationChecks === 1), "GOOGLE_CONFIGURATION_AUTHORITY");
  check(publicationChecks === 2 && (await store.readPrivate()).revision === 0, "A role lost after fsync cannot publish the staged configuration");
  check((await readdir(env.PHANTOMFORCE_GOOGLE_DATA_DIR)).length === 0, "Denied publication cleans only its own temporary file and lock");
  const first = await store.update(input, async (_previous, next) => { next.clients[0].features.push("youtube-inbox"); return true; });
  check(first.revision === 1 && first.clients[0].secretConfigured && first.clients[0].features.join(",") === "gmail-inbox", "Authority callback cannot mutate the validated private configuration");
  check(!JSON.stringify(first).includes(client.clientSecret) && !Object.hasOwn(first.clients[0], "clientSecret"), "Operator responses never contain saved client secrets");
  const file = join(env.PHANTOMFORCE_GOOGLE_DATA_DIR, "oauth-clients.encrypted.json"), raw = await readFile(file, "utf8");
  for (const text of [client.clientSecret, client.clientId, client.projectId, client.redirectUri]) check(!raw.includes(text), "Only ciphertext persists provider credentials and configuration");
  check((await store.readPrivate()).clients[0].clientSecret === client.clientSecret, "Trusted runtime can decrypt the exact configured secret");
  await rejects(store.update(input, async () => true), "GOOGLE_CONFIGURATION_CONFLICT");
  const { clientSecret: _secret, ...publicClient } = client;
  const second = await store.update({ ...input, expectedRevision: 1, clients: [publicClient] }, async () => true);
  check(second.revision === 2 && (await store.readPrivate()).clients[0].clientSecret === client.clientSecret, "Omitted secret is preserved only for the same key/project/client identity");
  await rejects(store.update({ ...input, expectedRevision: 2, clients: [{ ...publicClient, clientId: "another.apps.googleusercontent.com" }] }, async () => true), "GOOGLE_CONFIGURATION_INPUT");
  await rejects(store.update({ ...input, expectedRevision: 2, clients: [{ ...publicClient, projectId: "another-project" }] }, async () => true), "GOOGLE_CONFIGURATION_INPUT");
  const attempts = await Promise.allSettled([store.update({ ...input, expectedRevision: 2 }, async () => true), store.update({ ...input, expectedRevision: 2 }, async () => true)]);
  check(attempts.filter(value => value.status === "fulfilled").length === 1 && attempts.filter(value => value.status === "rejected").length === 1, "Concurrent updates have one durable optimistic winner");
  const thirdBytes = await readFile(file, "utf8"), bad = JSON.parse(thirdBytes); bad.revision++;
  await writeFile(file, JSON.stringify(bad));
  await rejects(store.readPrivate(), "GOOGLE_CONFIGURATION_UNAVAILABLE");
  await rejects(store.update({ ...input, expectedRevision: 3 }, async () => true), "GOOGLE_CONFIGURATION_UNAVAILABLE");
  check((await readFile(file, "utf8")) === JSON.stringify(bad), "Corrupt metadata is preserved and never reset by a write");
  await writeFile(file, thirdBytes);
  await rejects(createNativeGoogleConfigurationStore({ env, encryption: { ...encryption, secret: encryption.secret + "wrong" } }).readPrivate(), "GOOGLE_CONFIGURATION_UNAVAILABLE");
  await rejects(createNativeGoogleConfigurationStore({ env, encryption: { ...encryption, keyId: "other" } }).readPrivate(), "GOOGLE_CONFIGURATION_UNAVAILABLE");
  assert.throws(() => createNativeGoogleConfigurationStore({ env, encryption: { ...encryption, secret: "weak" } }), NativeGoogleConfigurationError); checks++;
  const mutable = structuredClone({ ...input, expectedRevision: 3 });
  const fourth = await store.update(mutable, async () => { mutable.clients[0].clientSecret = "mutated-unvalidated-secret"; return true; });
  check(fourth.revision === 4 && (await store.readPrivate()).clients[0].clientSecret === client.clientSecret, "Caller mutation after validation cannot change a queued secret");
  check((await readdir(env.PHANTOMFORCE_GOOGLE_DATA_DIR)).join(",") === "oauth-clients.encrypted.json", "Settled writes leave no plaintext or pending/lock artifacts");
  const youtube = await store.update({ ...input, expectedRevision: 4, enabled: false, youtubeEnabled: true }, async () => true);
  check(youtube.youtubeEnabled && !youtube.enabled, "YouTube can be allowed independently while the Gmail switch stays disabled");
  const legacySave = await store.update({ ...input, expectedRevision: 5, enabled: false }, async () => true);
  check(legacySave.youtubeEnabled && !legacySave.enabled, "An older configuration client omitting YouTube cannot silently change its independent switch");
  const youtubeOff = await store.update({ ...input, expectedRevision: 6, enabled: true, youtubeEnabled: false }, async () => true);
  check(!youtubeOff.youtubeEnabled && youtubeOff.enabled, "YouTube remains off when explicitly disabled without changing Gmail behavior");
  const managedEnv = { ...env, PHANTOMFORCE_GOOGLE_DATA_DIR: join(root, "managed"), PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS: JSON.stringify([client]), PHANTOMFORCE_NATIVE_GMAIL_ENABLED: "true" };
  const managed = createNativeGoogleConfigurationStore({ env: managedEnv, encryption });
  check((await managed.operatorStatus()).managedByEnvironment && (await managed.readPrivate()).clients[0].clientSecret === client.clientSecret, "Existing explicit server registry is read without copying it to a file");
  await rejects(managed.update(input, async () => true), "GOOGLE_CONFIGURATION_MANAGED");
  await assert.rejects(readdir(managedEnv.PHANTOMFORCE_GOOGLE_DATA_DIR), { code: "ENOENT" }); checks++;
  if (process.platform === "win32") {
    const outside = join(root, "outside"), alias = join(root, "alias"); await mkdir(outside); await symlink(outside, alias, "junction");
    const unsafe = createNativeGoogleConfigurationStore({ env: { ...env, PHANTOMFORCE_GOOGLE_DATA_DIR: join(alias, "new-private") }, encryption });
    await rejects(unsafe.update(input, async () => true), "GOOGLE_CONFIGURATION_UNAVAILABLE");
    check((await readdir(outside)).length === 0, "Ancestor reparse aliases are rejected before creating outside directories");
  }
  console.log(`Native Google configuration: ${checks} checks passed (isolated encrypted operator data; no provider calls).`);
} finally {
  const target = resolve(root), parent = resolve(tmpdir()) + sep;
  assert.ok(target.startsWith(parent) && target.includes("phantomforce-google-configuration-"));
  await rm(target, { recursive: true, force: true });
}
