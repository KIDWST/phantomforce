import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createNativeGmailService } from "../src/connectors/native-gmail-service.js";
import { NATIVE_GOOGLE_CALLBACK_URI } from "../src/connectors/native-gmail-operator-routes.js";

const root = await mkdtemp(join(tmpdir(), "phantom-native-gmail-service-")); let checks = 0;
const check = (value: unknown) => { assert.ok(value); checks++; };
const env = { PHANTOMFORCE_GOOGLE_DATA_DIR: root, PHANTOMFORCE_OAUTH_VAULT_SECRET: "isolated-stable-service-master-key-long-enough", PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture", PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY: "true" };
const warnings: string[] = [], log = { warn: (message: string) => { warnings.push(message); } };
const before = process.env.PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS;
const client = { key: "fixture", projectId: "fixture-project", clientId: "fixture-client.apps.googleusercontent.com", clientSecret: "fixture-secret-private", redirectUri: NATIVE_GOOGLE_CALLBACK_URI, features: ["gmail-inbox" as const] };
const service = await createNativeGmailService({ env, log });
try {
  check(service.store() !== null); check(service.runtime().configurationStatus().state === "configuration_required");
  check(service.youtubeRuntime().readiness().canConnect === false);
  check(service.maintenanceReady());
  const initial = service.runtime();
  await service.update({ expectedRevision: 0, enabled: true, legacyCoverage: "complete-managed", clients: [client] }, async () => true);
  check(service.runtime() !== initial); check(initial.maintenanceStatus().closed); check(service.runtime().configurationStatus().state === "ready");
  check((await service.store()!.readPrivate()).revision === 1);
  await assert.rejects(() => service.update({ expectedRevision: 1, enabled: true, legacyCoverage: "complete-managed", clients: [client] }, async () => false)); checks++;
  check(service.runtime().configurationStatus().state === "ready"); check((await service.store()!.readPrivate()).revision === 1);
  await assert.rejects(() => service.update({ expectedRevision: 0, enabled: true, legacyCoverage: "complete-managed", clients: [client] }, async () => true)); checks++;
  check(service.runtime().configurationStatus().state === "ready");
  await service.update({ expectedRevision: 1, enabled: false, legacyCoverage: "complete-managed", clients: [{ ...client, clientSecret: "rotated-private-fixture-secret" }] }, async () => true);
  check(service.runtime().configurationStatus().state === "configuration_required"); check((await service.store()!.readPrivate()).revision === 2);
  check(process.env.PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS === before); check(!JSON.stringify(warnings).includes(client.clientSecret));
  service.start(); service.start(); await service.close(); check(service.runtime().maintenanceStatus().closed);
  await assert.rejects(() => service.update({ expectedRevision: 2, enabled: true, legacyCoverage: "complete-managed", clients: [client] }, async () => true)); checks++;
  const reloaded = await createNativeGmailService({ env, log }); check((await reloaded.store()!.readPrivate()).revision === 2); check(!reloaded.runtime().configurationStatus().providerAuthorized); await reloaded.close();
  const paused = await createNativeGmailService({ env: { ...env, PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY: "false" }, log });
  await paused.update({ expectedRevision: 2, enabled: true, legacyCoverage: "complete-managed", clients: [client] }, async () => true);
  check(paused.runtime().configurationStatus().state === "attention"); check(!paused.runtime().configurationStatus().canConnect); await paused.close();
  check(!paused.maintenanceReady());
  const lostReturn = await createNativeGmailService({ env, log }), savedStore = lostReturn.store()!, savedUpdate = savedStore.update.bind(savedStore);
  savedStore.update = async (...args) => { await savedUpdate(...args); throw new Error("Synthetic post-commit finalizer failure"); };
  await assert.rejects(() => lostReturn.update({ expectedRevision: 3, enabled: true, legacyCoverage: "complete-managed", clients: [{ ...client, clientSecret: "lost-return-new-private-secret" }] }, async () => true)); checks++;
  check((await savedStore.readPrivate()).revision === 4); check(lostReturn.repairRequired()); check(!lostReturn.canEdit()); check(lostReturn.runtime().maintenanceStatus().closed);
  check(lostReturn.youtubeRuntime().readiness().canConnect === false);
  await lostReturn.close();
  const recovered = await createNativeGmailService({ env, log }); check((await recovered.store()!.readPrivate()).revision === 4); check(recovered.runtime().configurationStatus().state === "ready"); check(recovered.canEdit()); await recovered.close();
  // Wrong key preserves ciphertext and leaves the host service available.
  const wrong = await createNativeGmailService({ env: { ...env, PHANTOMFORCE_OAUTH_VAULT_SECRET: "different-private-service-master-key-long-enough" }, log });
  check(wrong.store() === null); check(wrong.runtime().configurationStatus().state === "configuration_required"); await wrong.close();
  const youtube = await createNativeGmailService({ env: { ...env, PHANTOMFORCE_GOOGLE_DATA_DIR: join(root, "youtube-settings") }, log });
  try {
    const googleClient = { ...client, features: ["gmail-inbox" as const, "youtube-analytics" as const] };
    await youtube.update({ expectedRevision: 0, enabled: false, youtubeEnabled: true, legacyCoverage: "complete-managed", clients: [googleClient] }, async () => true);
    check(youtube.runtime().configurationStatus().canConnect === false); check(youtube.youtubeRuntime().readiness().canConnect);
    await youtube.update({ expectedRevision: 1, enabled: true, legacyCoverage: "complete-managed", clients: [googleClient] }, async () => true);
    check(youtube.runtime().configurationStatus().canConnect); check(youtube.youtubeRuntime().readiness().canConnect); check((await youtube.store()!.readPrivate()).youtubeEnabled);
    const activeYouTube = youtube.youtubeRuntime(), privateStore = youtube.store()!, write = privateStore.update.bind(privateStore);
    privateStore.update = async (...args) => { await write(...args); throw new Error("Synthetic dual-runtime post-commit failure"); };
    await assert.rejects(youtube.update({ expectedRevision: 2, enabled: true, youtubeEnabled: true, legacyCoverage: "complete-managed", clients: [{ ...googleClient, clientSecret: "new-private-youtube-settings-secret" }] }, async () => true)); checks++;
    check(youtube.repairRequired() && !activeYouTube.readiness().canConnect && !youtube.youtubeRuntime().readiness().canConnect);
  } finally { await youtube.close(); }
  console.log(JSON.stringify({ ok: true, checks, privateFixtureOnly: true, providerCalls: 0 }));
} finally { await service.close(); assert.ok(resolve(root).startsWith(resolve(tmpdir()) + "\\") || resolve(root).startsWith(resolve(tmpdir()) + "/")); await rm(root, { recursive: true, force: true }); }
