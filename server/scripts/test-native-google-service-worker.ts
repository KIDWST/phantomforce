import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createNativeGmailService } from "../src/connectors/native-gmail-service.js";
const root = await mkdtemp(join(tmpdir(), "phantom-native-google-one-worker-"));
let checks = 0; const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const calls: Array<{ kind: string; budgetMs: number }> = [], originalInterval = globalThis.setInterval, originalClear = globalThis.clearInterval;
let tick: (() => void) | undefined, intervals = 0, released = false, slow = false, release: () => void = () => {};
const held = new Promise<void>(resolve => { release = resolve; }), fakeTimer = { unref() {} };
const service = await createNativeGmailService({ env: { PHANTOMFORCE_GOOGLE_DATA_DIR: root, PHANTOMFORCE_OAUTH_VAULT_SECRET: "synthetic-single-service-worker-private-master-secret", PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-one-worker", PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY: "true" }, log: { warn() {} } });
try {
  service.runtime().runMaintenanceBatch = async input => {
    calls.push({ kind: "gmail", budgetMs: input?.budgetMs || 0 });
    if (!released) await held; if (slow) { slow = false; await pause(5100); }
    return { ready: false, visited: 0, synced: 0, staged: 0, paused: 0, unavailable: 0, nextCursor: null };
  };
  service.youtubeRuntime().runVerificationBatch = async input => { calls.push({ kind: "youtube", budgetMs: input?.budgetMs || 0 }); return { visited: 0, verified: 0, paused: 0, unavailable: 0, waiting: 0 }; };
  globalThis.setInterval = ((callback: () => void, delay: number) => { intervals++; assert.equal(delay, 15_000); tick = callback; return fakeTimer; }) as unknown as typeof setInterval;
  globalThis.clearInterval = ((value: unknown) => { if (value !== fakeTimer) originalClear(value as NodeJS.Timeout); }) as typeof clearInterval;
  service.start(); service.start(); tick!(); tick!(); await pause(20);
  check(intervals === 1 && calls.length === 1, "One timer and in-flight batch guard prevent overlapping verification/mailbox loops");
  released = true; release(); await pause(30);
  check(calls.map(value => value.kind).join(",") === "gmail,youtube", "First serialized batch shares its budget between existing mailbox maintenance and verification");
  tick!(); await pause(30);
  check(calls.map(value => value.kind).join(",") === "gmail,youtube,youtube,gmail", "Next batch reverses priority so one branch cannot permanently starve the other");
  check(calls.every(value => value.budgetMs >= 1 && value.budgetMs <= 5000) && calls[1].budgetMs < calls[0].budgetMs && calls[3].budgetMs <= calls[2].budgetMs, "Each call gets only the remaining single five-second budget");
  slow = true; tick!(); await pause(5200);
  check(calls.length === 5 && calls[4].kind === "gmail", "Exhausting a batch budget does not start a second full provider batch");
  tick!(); await pause(30);
  check(calls.length === 7 && calls[5].kind === "youtube", "Verification receives first priority after a busy mailbox turn");
  await service.close(); tick!(); await pause(20); check(calls.length === 7, "Service close prevents further scheduled work");
  console.log(JSON.stringify({ ok: true, checks, oneTimer: true, providerCalls: 0, privateFixtureOnly: true }));
} finally { released = true; release(); await service.close(); globalThis.setInterval = originalInterval; globalThis.clearInterval = originalClear; const target = resolve(root); assert.ok(target.startsWith(resolve(tmpdir()) + sep) && target.includes("phantom-native-google-one-worker-")); await rm(target, { recursive: true, force: true }); }
