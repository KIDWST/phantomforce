import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { consumeGoogleOAuthState, createGoogleOAuthStart, GOOGLE_OAUTH_STATE_TTL_MS,
  GoogleOAuthStateError, sweepGoogleOAuthStates, type GoogleOAuthStateContext } from "../src/connectors/google-oauth-state.js";

const fixture: GoogleOAuthStateContext = { tenantId: "hot-flash-docs", sessionId: "fixture-login-unique-session-1234", actorId: "fixture-owner",
  client: { projectId: "fixture-cloud-project", clientId: "fixture-client.apps.googleusercontent.com", redirectUri: "https://app.example.test/api/connections/google/callback" },
  feature: "gmail-inbox", connectionRevision: 7, authorizationFence: { projectId: "fixture-cloud-project", projectAuthEpoch: 1, registryRevision: 1 } };
const secret = "fixture-only-vault-secret-at-least-32-characters";
const now = 1_795_980_000_000;
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
async function rejectsCode(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: unknown) => error instanceof GoogleOAuthStateError && error.code === code && !error.message.includes(secret)); checks++;
}
async function child(root: string, state: string) {
  return new Promise<string>((resolve, reject) => {
    const processChild = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--consume-fixture", root, state], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "", errors = "";
    processChild.stdout.on("data", chunk => { output += chunk; }); processChild.stderr.on("data", chunk => { errors += chunk; });
    processChild.on("error", reject);
    processChild.on("exit", code => code === 0 ? resolve(output.trim()) : reject(new Error("Fixture child failed: " + errors.slice(0, 300))));
  });
}
if (process.argv[2] === "--consume-fixture") {
  try { await consumeGoogleOAuthState(process.argv[4], fixture, { root: process.argv[3], secret, now: () => now }); process.stdout.write("consumed"); }
  catch (error) { if (error instanceof GoogleOAuthStateError && error.code === "OAUTH_STATE_INVALID") process.stdout.write("rejected"); else throw error; }
} else {
  const root = await mkdtemp(join(tmpdir(), "phantomforce-google-state-")), options = { root, secret, now: () => now };
  try {
    const start = await createGoogleOAuthStart(fixture, options), url = new URL(start.authorizationUrl), state = url.searchParams.get("state")!;
    check(url.origin === "https://accounts.google.com" && url.pathname === "/o/oauth2/v2/auth", "Only fixed Google authorization destination");
    check(url.searchParams.get("client_id") === fixture.client.clientId && url.searchParams.get("redirect_uri") === fixture.client.redirectUri, "Configured client and callback are exact");
    const requested = url.searchParams.get("scope")!.split(" ");
    check(requested.includes("openid") && requested.includes("email") && requested.includes("https://www.googleapis.com/auth/gmail.readonly"), "Identity and mailbox content permission requested");
    check(!requested.some(value => /send|compose|modify|youtube|calendar/u.test(value)), "Mailbox reading grants no outbound or unrelated capabilities");
    check(start.expiresAt === now + GOOGLE_OAUTH_STATE_TTL_MS, "Short expiration returned");
    check(url.searchParams.get("code_challenge_method") === "S256" && !url.searchParams.has("code_verifier"), "Verifier stays off authorization URL");
    const names = (await readdir(root)).filter(value => value.endsWith(".json"));
    check(names.length === 1 && /^[a-f0-9]{64}\.json$/u.test(names[0]), "Pending files use opaque digests");
    const raw = await readFile(join(root, names[0]), "utf8");
    for (const text of [fixture.tenantId, fixture.actorId, fixture.sessionId, fixture.client.clientId, fixture.client.projectId, fixture.client.redirectUri, url.searchParams.get("nonce")!, state, "gmail.readonly"]) {
      check(!raw.includes(text), "Pending context, nonce and session are encrypted");
    }
    const mismatches: GoogleOAuthStateContext[] = [
      { ...fixture, tenantId: "gridiron-queens" }, { ...fixture, sessionId: "another-valid-login-session-5678" }, { ...fixture, actorId: "other-owner" },
      { ...fixture, feature: "youtube-inbox" }, { ...fixture, connectionRevision: 8 },
      { ...fixture, client: { ...fixture.client, clientId: "other-client.apps.googleusercontent.com" } },
      { ...fixture, client: { ...fixture.client, projectId: "another-cloud-project" }, authorizationFence: { ...fixture.authorizationFence, projectId: "another-cloud-project" } },
      { ...fixture, client: { ...fixture.client, redirectUri: "https://app.example.test/another/callback" } },
      { ...fixture, authorizationFence: { ...fixture.authorizationFence, projectAuthEpoch: 2 } },
      { ...fixture, authorizationFence: { ...fixture.authorizationFence, registryRevision: 2 } },
    ];
    for (const mismatch of mismatches) await rejectsCode(consumeGoogleOAuthState(state, mismatch, options), "OAUTH_STATE_INVALID");
    const consumed = await consumeGoogleOAuthState(state, fixture, options);
    check(consumed.nonce === url.searchParams.get("nonce"), "Verified nonce is callback-bound");
    check(createHash("sha256").update(consumed.codeVerifier).digest("base64url") === url.searchParams.get("code_challenge"), "PKCE verifier matches advertised challenge");
    check(!("sessionId" in consumed) && consumed.tenantId === fixture.tenantId && consumed.connectionRevision === 7, "Only bound context returned, no session identity");
    check(consumed.authorizationFence.projectAuthEpoch === 1 && consumed.authorizationFence.registryRevision === 1, "The original unknown-principal authorization retains its captured project fence");
    await rejectsCode(consumeGoogleOAuthState(state, fixture, options), "OAUTH_STATE_INVALID");
    check((await readdir(root)).length === 0, "Consumed state leaves no durable nonce or verifier");
    const makeState = async (input = fixture) => new URL((await createGoogleOAuthStart(input, options)).authorizationUrl).searchParams.get("state")!;
    const parallelState = await makeState();
    const races = await Promise.allSettled(Array.from({ length: 8 }, () => consumeGoogleOAuthState(parallelState, fixture, options)));
    check(races.filter(value => value.status === "fulfilled").length === 1, "Concurrent callback consumes once");
    const processState = await makeState();
    const processRaces = await Promise.all([child(root, processState), child(root, processState), child(root, processState)]);
    check(processRaces.filter(value => value === "consumed").length === 1 && processRaces.filter(value => value === "rejected").length === 2, "Independent processes consume once");
    const expired = await makeState();
    await rejectsCode(consumeGoogleOAuthState(expired, fixture, { ...options, now: () => now + GOOGLE_OAUTH_STATE_TTL_MS }), "OAUTH_STATE_INVALID");
    check((await readdir(root)).length === 0, "Expired state is deleted");
    const queuedState = await makeState();
    await writeFile(join(root, "pending.lock"), "fixture-held-lock", { flag: "wx" });
    let clock = now + GOOGLE_OAUTH_STATE_TTL_MS - 1;
    const queued = consumeGoogleOAuthState(queuedState, fixture, { ...options, now: () => clock });
    // Expiration happens while the request is queued behind another process.
    await new Promise(resolve => setTimeout(resolve, 40));
    clock++;
    await rm(join(root, "pending.lock"));
    await rejectsCode(queued, "OAUTH_STATE_INVALID");
    const future = await makeState();
    await rejectsCode(consumeGoogleOAuthState(future, fixture, { ...options, now: () => now - 1 }), "OAUTH_STATE_INVALID");
    await consumeGoogleOAuthState(future, fixture, options);
    const youtube = await makeState({ ...fixture, feature: "youtube-inbox" });
    const yt = await consumeGoogleOAuthState(youtube, { ...fixture, feature: "youtube-inbox" }, options);
    check(yt.requestedScopes.includes("https://www.googleapis.com/auth/youtube.readonly") && !yt.requestedScopes.some(value => value.includes("gmail")), "YouTube authorization remains a distinct explicit feature");
    check(yt.authorizationId === undefined, "Existing YouTube state without an authorization ID remains consumable");
    const recordContext: GoogleOAuthStateContext = { ...fixture, feature: "youtube-inbox", connectionRecordId: "R".repeat(43) };
    const recordState = await makeState(recordContext);
    await rejectsCode(consumeGoogleOAuthState(recordState, { ...recordContext, connectionRecordId: "S".repeat(43) }, options), "OAUTH_STATE_INVALID");
    await rejectsCode(consumeGoogleOAuthState(recordState, { ...recordContext, connectionRecordId: undefined }, options), "OAUTH_STATE_INVALID");
    check((await consumeGoogleOAuthState(recordState, recordContext, options)).connectionRecordId === recordContext.connectionRecordId,
      "Wrong or missing record context cannot consume the original record-bound YouTube state");
    await rejectsCode(createGoogleOAuthStart({ ...fixture, connectionRecordId: "R".repeat(43) }, options), "OAUTH_STATE_INPUT");
    const authorizationId = randomBytes(32).toString("base64url"), ytAnalyticsContext: GoogleOAuthStateContext = { ...fixture, feature: "youtube-analytics", authorizationId };
    const ytAnalyticsStart = await createGoogleOAuthStart(ytAnalyticsContext, options), ytAnalyticsUrl = new URL(ytAnalyticsStart.authorizationUrl);
    check(ytAnalyticsUrl.searchParams.get("scope") === "openid email https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly", "Explicit YouTube analytics requests both documented read scopes with identity scopes");
    check(!ytAnalyticsUrl.href.includes(authorizationId), "The internal authorization ID is not sent as a URL or OAuth scope parameter");
    const ytAnalyticsState = ytAnalyticsUrl.searchParams.get("state")!, ytAnalyticsFile = join(root, createHash("sha256").update(ytAnalyticsState).digest("hex") + ".json");
    check(!(await readFile(ytAnalyticsFile, "utf8")).includes(authorizationId), "Authorization ID is encrypted with the complete state context");
    await rejectsCode(consumeGoogleOAuthState(ytAnalyticsState, { ...ytAnalyticsContext, authorizationId: randomBytes(32).toString("base64url") }, options), "OAUTH_STATE_INVALID");
    await rejectsCode(consumeGoogleOAuthState(ytAnalyticsState, { ...ytAnalyticsContext, authorizationId: undefined }, options), "OAUTH_STATE_INVALID");
    const ytAnalytics = await consumeGoogleOAuthState(ytAnalyticsState, ytAnalyticsContext, options);
    check(ytAnalytics.authorizationId === authorizationId && ytAnalytics.requestedScopes.length === 4 && !ytAnalytics.requestedScopes.some(value => value.includes("gmail")), "Analytics consumes only its exact attempt ID and four requested scopes");
    const gmailContext = { ...fixture, authorizationId: randomBytes(32).toString("base64url") };
    const gmailStart = await createGoogleOAuthStart(gmailContext, options), gmailUrl = new URL(gmailStart.authorizationUrl), gmailState = gmailUrl.searchParams.get("state")!;
    check(gmailUrl.searchParams.get("scope") === "openid email https://www.googleapis.com/auth/gmail.readonly" && !gmailUrl.href.includes(gmailContext.authorizationId), "Universal Gmail nonce keeps its original narrow scopes and stays off the provider URL");
    const gmailFile = join(root, createHash("sha256").update(gmailState).digest("hex") + ".json");
    check(!(await readFile(gmailFile, "utf8")).includes(gmailContext.authorizationId), "Gmail per-attempt identity is encrypted with the pending context");
    await rejectsCode(consumeGoogleOAuthState(gmailState, { ...gmailContext, authorizationId: randomBytes(32).toString("base64url") }, options), "OAUTH_STATE_INVALID");
    await rejectsCode(consumeGoogleOAuthState(gmailState, { ...gmailContext, authorizationId: undefined }, options), "OAUTH_STATE_INVALID");
    const gmailConsumed = await consumeGoogleOAuthState(gmailState, gmailContext, options);
    check(gmailConsumed.authorizationId === gmailContext.authorizationId && gmailConsumed.requestedScopes.length === 3, "A nonced Gmail callback consumes only the same fresh authorization attempt");
    const tampered = await makeState(), file = join(root, createHash("sha256").update(tampered).digest("hex") + ".json"), before = await readFile(file, "utf8");
    const envelope = JSON.parse(before); envelope.expiresAt++;
    await writeFile(file, JSON.stringify(envelope));
    await rejectsCode(consumeGoogleOAuthState(tampered, fixture, options), "OAUTH_STATE_STORAGE");
    check((await readFile(file, "utf8")) === JSON.stringify(envelope), "Tampered state preserved for administrator review");
    await writeFile(file, before);
    await rejectsCode(consumeGoogleOAuthState(tampered, fixture, { ...options, secret: secret + "wrong" }), "OAUTH_STATE_STORAGE");
    await rejectsCode(consumeGoogleOAuthState(tampered, fixture, { ...options, keyId: "different-key" }), "OAUTH_STATE_STORAGE");
    await consumeGoogleOAuthState(tampered, fixture, options);
    await makeState(); await makeState();
    const swept = await sweepGoogleOAuthStates({ ...options, now: () => now + GOOGLE_OAUTH_STATE_TTL_MS });
    check(swept.removed === 2 && swept.remaining === 0 && (await readdir(root)).length === 0, "Authenticated expired pending records are swept");
    const invalid: GoogleOAuthStateContext[] = [
      { ...fixture, tenantId: " hot-flash-docs" }, { ...fixture, tenantId: "../hot-flash-docs" }, { ...fixture, actorId: "owner\nsecond" },
      { ...fixture, sessionId: "reused-user-id" }, { ...fixture, connectionRevision: -1 },
      { ...fixture, authorizationId: "invalid" }, { ...fixture, feature: "youtube-inbox", authorizationId: "invalid" },
      { ...fixture, authorizationFence: { ...fixture.authorizationFence, projectId: "another-project" } },
      { ...fixture, client: { ...fixture.client, redirectUri: "https://app.example.test/callback?next=evil" } },
      { ...fixture, client: { ...fixture.client, redirectUri: "https://evil@app.example.test/callback" } },
      { ...fixture, client: { ...fixture.client, redirectUri: "http://remote.example.test/callback" } },
    ];
    for (const input of invalid) await rejectsCode(createGoogleOAuthStart(input, options), "OAUTH_STATE_INPUT");
    await rejectsCode(createGoogleOAuthStart(fixture, { ...options, secret: "short" }), "OAUTH_STATE_CONFIG");
    await rejectsCode(createGoogleOAuthStart(fixture, { ...options, secret: secret + "\ninside" }), "OAUTH_STATE_CONFIG");
    await rejectsCode(consumeGoogleOAuthState("../../private", fixture, options), "OAUTH_STATE_INVALID");
    await rejectsCode(createGoogleOAuthStart(fixture, { ...options, now: () => Number.NaN }), "OAUTH_STATE_INPUT");
    check((await readdir(root)).length === 0, "Invalid requests produce no state files");
    const crowdedRoot = join(root, "crowded");
    await mkdir(crowdedRoot);
    await Promise.all(Array.from({ length: 1101 }, (_, index) => writeFile(join(crowdedRoot, `unmanaged-${index}.tmp`), "fixture")));
    await rejectsCode(createGoogleOAuthStart(fixture, { ...options, root: crowdedRoot }), "OAUTH_STATE_CAPACITY");
    check((await readdir(crowdedRoot)).length === 1101, "Unmanaged entries are bounded and preserved, never silently purged");
    console.log(`Google OAuth state: ${checks} checks passed (synthetic fixtures only).`);
  } finally {
    // The resolved target is the exact unique directory created above under the system temp root.
    await rm(root, { recursive: true, force: true });
  }
}
