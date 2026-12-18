/** Actual prior/current production stores and projectors, fresh processes and
 * one persistent synthetic data set. No restore, provider or real DB/auth use. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const baseCommit = "880fd0787aec8ab3e9cb300499677d2204ec908e", sourceRoot = fileURLToPath(new URL("../../", import.meta.url)), self = fileURLToPath(import.meta.url);
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

async function worker(phase: string, phaseSource: string, dataRoot: string) {
  const childRoot = relative(realpathSync(tmpdir()), realpathSync(dataRoot));
  assert.ok(childRoot && !childRoot.startsWith("..") && !isAbsolute(childRoot), "Only the test's OS-temp stores may be used");
  const originalFetch = globalThis.fetch; let networkCalls = 0, checks = 0;
  globalThis.fetch = (async () => { networkCalls++; throw Error("No provider or network operation is allowed"); }) as typeof fetch;
  const equal = (actual: unknown, expected: unknown, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
  const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
  const load = (name: string): Promise<any> => import(pathToFileURL(join(phaseSource, "server/src", name + ".ts")).href);
  try {
    const [analytics, projections, records, customization, gates] = await Promise.all([
      load("business-workspaces/analytics-source-store"), load("business-workspaces/analytics-source-projections"), load("business-workspaces/custom-records-store"),
      load("customization/customization-service"), load("customization/definition-gate"),
    ]);
    const tenantId = "hot-flash-docs", actorId = "synthetic-continuity-owner", sessionId = "synthetic-continuity-session", objectId = "cases",
      workspaceRoot = join(dataRoot, "workspace"), analyticsRoot = join(dataRoot, "analytics"), controlPath = join(dataRoot, "fixture-control.json");
    const state: any = phase === "base" ? {} : JSON.parse(readFileSync(controlPath, "utf8"));
    const authority = async () => ({ actorId, sessionId, role: "owner", canWrite: true });
    const recordOptions = { root: workspaceRoot, now: Date.now, authorize: authority, categories: async () => [{ id: "general", name: "General" }] },
      analyticsOptions = { root: analyticsRoot, now: Date.now, authorize: async () => true }, viewAccess = { canManage: true, role: "owner", actorId, sessionId };
    const paths = { config: gates.configurationDocumentPath(tenantId, workspaceRoot), records: gates.customRecordsDocumentPath(tenantId, workspaceRoot), analytics: analytics.analyticsSourceDocumentPath(tenantId, analyticsRoot) };
    const bytes = () => Object.fromEntries(Object.entries(paths).map(([key, path]) => [key, readFileSync(path as string)]));
    const hashes = () => Object.fromEntries(Object.entries(bytes()).map(([key, value]) => [key, sha(value)]));
    const savedDocument = () => JSON.parse(readFileSync(paths.analytics, "utf8"));
    const selectedSource = (rows: any[]) => rows.find(row => row.id === state.linkedSource?.id);
    if (phase === "base") {
      const current = (await customization.getOrganizationConfiguration(tenantId, actorId, workspaceRoot)).configuration;
      await customization.publishConfigurationChange({ tenantId, actor: actorId, root: workspaceRoot, expectedVersion: current.version, summary: "Synthetic continuity definition",
        entitlements: { coBranded: false, whiteLabel: false, internalPhantomForce: false }, patch: { customObjects: [{ id: objectId, singularLabel: "Private item", pluralLabel: "PRIVATE_TYPE_LABEL",
          fields: [{ id: "name_text", label: "Private name", type: "short_text", required: true }], rolePermissions: { owner: ["view", "create", "edit", "delete"] } }] } });
      const type = (await records.listCustomRecordTypes(tenantId, recordOptions)).types[0];
      state.recordIds = [];
      for (let index = 0; index < 2; index++) {
        const result = await records.createCustomRecord(tenantId, objectId, { expectedDefinitionDigest: type.definitionDigest, idempotencyKey: "continuity-record-" + index,
          title: "PRIVATE_RECORD_TITLE_" + index, values: { name_text: "PRIVATE_RECORD_VALUE_" + index } }, recordOptions);
        state.recordIds.push(result.record.id); check(result.created, "Prior code creates the actual canonical record");
      }
      const manual = await analytics.createAnalyticsSource(tenantId, { label: "Recorded manual snapshot", unit: "count", definition: { kind: "manual", semantics: "snapshot" }, idempotencyKey: "continuity-manual-source" }, actorId, analyticsOptions);
      const point = await analytics.putAnalyticsSourcePoint(tenantId, manual.source.id, "2026-12-01", { expectedVersion: manual.source.version, value: 7, note: "Synthetic pre-candidate work" }, actorId, analyticsOptions);
      state.manualId = manual.source.id; state.manualVersion = point.source.version;
      equal((await records.listCustomRecords(tenantId, objectId, {}, recordOptions)).records.length, 2, "Prior code persists two real custom records");
      equal((await analytics.listAnalyticsSources(tenantId, analyticsOptions)).sources[0].points[0].value, 7, "Prior code persists its unrelated manual Analytics value");
    } else {
      const before = bytes(), saved = await analytics.listAnalyticsSources(tenantId, analyticsOptions);
      let projectors: any;
      if (phase === "rollback") {
        equal(existsSync(join(phaseSource, "server/src/business-workspaces/custom-records-analytics.ts")), false, "Rollback executes a genuine prior tree with no new adapter module");
        projectors = projections.createAnalyticsSourceProjectors(tenantId, { adapters: [] });
      } else {
        const module = await load("business-workspaces/custom-records-analytics"), adapter = module.createCustomRecordAnalyticsAdapter({ tenantId, userId: actorId, authSessionId: sessionId }, recordOptions);
        projectors = projections.createAnalyticsSourceProjectors(tenantId, { adapters: [adapter] });
      }
      if (phase === "candidate") {
        const candidates = await projectors.listCandidates(), choice = candidates.find((row: any) => row.definition.metric === "active-record-count");
        check(choice && choice.definition.semantics === "snapshot", "The actual adapter supplies the snapshot candidate and its canonical semantics");
        const selected = await projectors.resolveCandidate(choice.id), fence = await projectors.prepareView();
        const input = state.linkInput = { label: "Saved work count", description: "A workspace-visible count selected by its manager.", unit: selected.unit, definition: selected.definition, idempotencyKey: "continuity-link-once" };
        const result = await analytics.createAnalyticsSource(tenantId, input, actorId, { ...analyticsOptions, authorize: async () => {
          check(fence.applyCurrent([], [selected], viewAccess).candidates.some((row: any) => row.id === selected.id), "The production candidate proof remains current at durable admission"); return true;
        } });
        check(result.created, "Candidate saves one real linked source through the existing store"); state.linkedSource = result.source;
        state.linkReceipt = savedDocument().receipts.find((row: any) => row.key === input.idempotencyKey);
        const current = await analytics.listAnalyticsSources(tenantId, analyticsOptions), projected = await projectors.project(current.sources), finalFence = await projectors.prepareView(), visible = finalFence.applyCurrent(projected, [], viewAccess).sources;
        equal(selectedSource(visible).points.map((point: any) => point.value), [2], "Candidate projects both actually saved records");
        equal(selectedSource(current.sources).points, [], "The linked source persists no aggregate point cache");
        check(!readFileSync(paths.analytics, "utf8").includes("PRIVATE_"), "Shared source metadata does not automatically copy private type labels or record values");
        equal(current.sources.length, 2, "Linking preserves the prior manual source");
      } else {
        equal(selectedSource(saved.sources), state.linkedSource, "The existing linked row retains its exact identity, definition, version and empty stored points");
        equal(savedDocument().receipts.find((row: any) => row.key === state.linkInput.idempotencyKey), state.linkReceipt, "The original creation nonce and receipt remain intact");
        const projected = await projectors.project(saved.sources), fence = await projectors.prepareView(), visible = fence.applyCurrent(projected, [], viewAccess).sources;
        if (phase === "rollback") {
          equal(selectedSource(visible).coverage.state, "unavailable", "Actual old projectors preserve an unknown adapter as unavailable");
          equal(selectedSource(visible).points, [], "Old code supplies neither fabricated zero nor a manual-value fallback");
          equal(bytes(), before, "Old reads byte-preserve Analytics, custom records and published definitions");
          const manual = saved.sources.find((row: any) => row.id === state.manualId);
          const point = await analytics.putAnalyticsSourcePoint(tenantId, state.manualId, "2026-12-02", { expectedVersion: manual.version, value: 11, note: "Legitimate work during rollback" }, actorId, analyticsOptions);
          state.manualVersion = point.source.version;
          const type = (await records.listCustomRecordTypes(tenantId, recordOptions)).types[0];
          await records.patchCustomRecord(tenantId, objectId, state.recordIds[0], { expectedDefinitionDigest: type.definitionDigest, expectedVersion: 1, archived: true }, recordOptions);
          equal(selectedSource((await analytics.listAnalyticsSources(tenantId, analyticsOptions)).sources), state.linkedSource, "An unrelated old writer preserves the unknown linked row");
          equal(savedDocument().receipts.find((row: any) => row.key === state.linkInput.idempotencyKey), state.linkReceipt, "An old whole-document write preserves the candidate's original idempotency receipt");
          state.afterRollback = hashes();
        } else {
          equal(selectedSource(visible).coverage.state, "linked", "Returning candidate code resumes the existing link without relinking");
          equal(selectedSource(visible).points.map((point: any) => point.value), [1], "The stateless projection observes the archive performed by actual old code");
          equal(saved.sources.find((row: any) => row.id === state.manualId).points.map((point: any) => point.value), [7, 11], "Legitimate work saved during rollback is retained");
          const replay = await analytics.createAnalyticsSource(tenantId, state.linkInput, actorId, analyticsOptions);
          equal([replay.created, replay.source], [false, state.linkedSource], "The exact original nonce recovers the existing source without duplication");
          equal((await analytics.listAnalyticsSources(tenantId, analyticsOptions)).sources.length, 2, "Return creates no duplicate source");
          equal(hashes(), state.afterRollback, "Return reads and retry byte-preserve all current files rather than restoring candidate-era data");
        }
      }
    }
    equal(networkCalls, 0, "Every phase performs no network/provider operation");
    writeFileSync(controlPath, JSON.stringify(state));
    console.log(JSON.stringify({ ok: true, phase, checks, syntheticOnly: true, networkCalls }));
  } finally { globalThis.fetch = originalFetch; }
}

if (process.argv[2] === "--worker") {
  const [phase, phaseSource, dataRoot] = process.argv.slice(3); await worker(phase, phaseSource, dataRoot);
} else {
  const args = process.argv.slice(2);
  assert.ok(!args.length || args.length === 2 && args[0] === "--candidate-ref" && /^[a-f0-9]{40}$/u.test(args[1]), "Only --candidate-ref <exact 40-character commit OID> is accepted; no production root, environment or database arguments");
  const candidateRef = args[1] || null;
  const temporary = mkdtempSync(join(tmpdir(), "pf-custom-analytics-continuity-")), prior = join(temporary, "prior-source"), candidateRoot = candidateRef ? join(temporary, "candidate-source") : sourceRoot, dataRoot = join(temporary, "persistent-stores");
  let checks = 0;
  const env = { ...Object.fromEntries(["PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP", "COMSPEC", "USERPROFILE"].filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]])), NODE_ENV: "test", DATABASE_URL: "" };
  const equal = (actual: unknown, expected: unknown, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
  function dependencyLock(commit?: string) {
    const result = commit
      ? spawnSync("git", ["-C", sourceRoot, "show", commit + ":package-lock.json"], { encoding: "utf8", windowsHide: true, maxBuffer: 8 * 1024 * 1024 })
      : { status: 0, stdout: readFileSync(join(sourceRoot, "package-lock.json"), "utf8"), stderr: "" };
    equal(result.status, 0, "The exact " + (commit ? "committed" : "working") + " package lock is available for isolated compilation");
    const lock = JSON.parse(result.stdout), zod = Object.entries(lock.packages || {}).filter(([name]) => /(^|\/)node_modules\/zod$/u.test(name)).map(([, value]: any) => value);
    assert.ok(zod.length, "The package lock must identify Zod for each actual source phase");
    const versions = [...new Set(zod.map((entry: any) => entry.version))];
    assert.equal(versions.length, 1, "The isolated historical worker must resolve one unambiguous Zod version");
    const integrity = zod.find((entry: any) => entry.integrity)?.integrity || (versions[0] === "3.25.76" ? "sha512-gzUt/qt81nXsFGKIFcC3YnfEAx5NkunCfnDlvuBSSFS02bcXu4Lmea0AFIUwbLWxWPx3d9p8S5QoaujKcNQxcQ==" : null);
    assert.ok(integrity, "Every historical Zod package must have a verified integrity pin");
    return { zodVersion: versions[0], zodIntegrity: integrity, typescriptVersion: lock.packages["node_modules/typescript"]?.version };
  }
  function lockedZodTarget(version: string, integrity: string) {
    const installed = [join(sourceRoot, "node_modules/zod"), join(sourceRoot, "server/node_modules/zod"), join(sourceRoot, "packages/contracts/node_modules/zod")]
      .find(path => existsSync(join(path, "package.json")) && JSON.parse(readFileSync(join(path, "package.json"), "utf8")).version === version);
    if (installed) return installed;
    const packageRoot = join(temporary, "locked-zod-" + version);
    mkdirSync(packageRoot);
    const runPack = (offline: boolean) => spawnSync("npm", ["pack", "zod@" + version, "--json", "--pack-destination", packageRoot, ...(offline ? ["--offline"] : [])], { cwd: sourceRoot, encoding: "utf8", windowsHide: true, timeout: 60000, maxBuffer: 2 * 1024 * 1024, shell: process.platform === "win32" });
    let packed = runPack(true);
    if (packed.status !== 0) packed = runPack(false);
    equal(packed.status, 0, "The exact locked Zod " + version + " archive is available for isolated source compilation: " + (packed.error?.message || packed.stderr || packed.stdout));
    const info = JSON.parse(packed.stdout)[0], archive = join(packageRoot, info.filename), bytes = readFileSync(archive);
    equal(info.version, version, "The isolated package archive matches its historical lock version");
    equal(info.integrity, integrity, "The isolated package archive matches its verified integrity pin");
    equal("sha512-" + createHash("sha512").update(bytes).digest("base64"), integrity, "The package archive bytes match the verified lock integrity");
    const extract = spawnSync("tar", ["-xf", archive, "-C", packageRoot], { encoding: "utf8", windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024 });
    equal(extract.status, 0, "The exact historical Zod package extracts into the test's isolated temporary directory");
    return join(packageRoot, "package");
  }
  function materialize(commit: string, target: string, label: string) {
    mkdirSync(target);
    const archive = spawnSync("git", ["-c", "core.autocrlf=false", "-c", "core.eol=lf", "-C", sourceRoot, "archive", "--format=tar", commit, "server/src", "server/package.json", "packages/contracts", "package.json", "tsconfig.base.json"], { encoding: "buffer", windowsHide: true, timeout: 30000, maxBuffer: 32 * 1024 * 1024 });
    equal(archive.status, 0, "Only committed " + label + " public source is materialized");
    const extract = spawnSync("tar", ["-xf", "-", "-C", target], { input: archive.stdout, encoding: "buffer", windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 }); equal(extract.status, 0, "The exact " + label + " tree subset is extracted into the isolated test root");
    // Reuse only toolchain packages whose exact versions match this phase's
    // committed lock. The historical schema package is reconstructed from its
    // verified npm tarball and contracts are compiled from that phase's source.
    const modules = join(target, "node_modules"); mkdirSync(modules);
    for (const entry of readdirSync(join(sourceRoot, "node_modules"), { withFileTypes: true })) if (entry.isDirectory() && entry.name !== "@phantomforce") symlinkSync(join(sourceRoot, "node_modules", entry.name), join(modules, entry.name), "junction");
    mkdirSync(join(modules, "@phantomforce")); symlinkSync(join(target, "packages/contracts"), join(modules, "@phantomforce/contracts"), "junction");
    const locked = dependencyLock(commit), installedTypeScript = JSON.parse(readFileSync(join(sourceRoot, "node_modules/typescript/package.json"), "utf8")).version;
    equal(locked.typescriptVersion, installedTypeScript, label + " contracts compile using the exact locked TypeScript version");
    symlinkSync(lockedZodTarget(locked.zodVersion, locked.zodIntegrity), join(modules, "zod"), "junction");
    const compiler = join(modules, "typescript/bin/tsc"), build = spawnSync(process.execPath, [compiler, "-p", join(target, "packages/contracts/tsconfig.json")], { cwd: target, encoding: "utf8", windowsHide: true, timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
    equal(build.status, 0, label + " contracts compile from their own source against locked Zod " + locked.zodVersion + ": " + (build.stderr || build.stdout));
  }
  function sourceHashes(commit: string, target: string, files: string[], label: string) {
    return Object.fromEntries(files.map(file => {
      const original = spawnSync("git", ["-C", sourceRoot, "show", commit + ":server/src/" + file], { encoding: "buffer", windowsHide: true, maxBuffer: 2 * 1024 * 1024 }); equal(original.status, 0, "The " + label + " implementation is identified by its exact Git blob");
      const fingerprint = sha(original.stdout); equal(sha(readFileSync(join(target, "server/src", file))), fingerprint, label + " worker source bytes match its exact commit"); return [file, fingerprint];
    }));
  }
  try {
    mkdirSync(dataRoot);
    const baseDependencies = dependencyLock(baseCommit), candidateDependencies = dependencyLock(candidateRef || undefined);
    equal(baseDependencies.typescriptVersion, candidateDependencies.typescriptVersion, "The isolated continuity compiler is compatible with both locked source phases");
    materialize(baseCommit, prior, "prior");
    const oldFiles = ["business-workspaces/analytics-source-store.ts", "business-workspaces/analytics-source-projections.ts", "business-workspaces/custom-records-store.ts", "customization/customization-service.ts"];
    const expectedHashes = sourceHashes(baseCommit, prior, oldFiles, "Prior");
    let candidateHashes: Record<string, string> | null = null;
    if (candidateRef) {
      const type = spawnSync("git", ["-C", sourceRoot, "cat-file", "-t", candidateRef], { encoding: "utf8", windowsHide: true }); equal(type.status === 0 && type.stdout.trim(), "commit", "The exact candidate OID must identify a commit, never a tree or a mutable ref");
      materialize(candidateRef, candidateRoot, "candidate");
      candidateHashes = sourceHashes(candidateRef, candidateRoot, ["business-workspaces/custom-records-analytics.ts", "business-workspaces/custom-records-store.ts", "business-workspaces/custom-records-access.ts", "business-workspaces/custom-records-routes.ts", "business-workspaces/analytics-source-store.ts", "business-workspaces/analytics-source-projections.ts", "business-workspaces/analytics-source-routes.ts"], "Candidate");
    }
    for (const phase of ["base", "candidate", "rollback", "return"]) {
      const codeRoot = phase === "base" || phase === "rollback" ? prior : candidateRoot;
      const child = spawnSync(process.execPath, ["--import", "tsx", self, "--worker", phase, codeRoot, dataRoot], { cwd: sourceRoot, env, windowsHide: true, encoding: "utf8", timeout: 45000, maxBuffer: 2 * 1024 * 1024 });
      equal(child.status, 0, phase + " actual-store worker: " + (child.stderr || child.error?.message || child.stdout));
      const result = JSON.parse(child.stdout.trim()); equal(result.ok, true, "Fresh " + phase + " process completed"); checks += result.checks;
    }
    for (const [file, fingerprint] of Object.entries(expectedHashes)) equal(sha(readFileSync(join(prior, "server/src", file))), fingerprint, "Rehearsal never modifies prior source");
    for (const [file, fingerprint] of Object.entries(candidateHashes || {})) equal(sha(readFileSync(join(candidateRoot, "server/src", file))), fingerprint, "Rehearsal never modifies committed candidate source");
    console.log(JSON.stringify({ ok: true, suite: "custom-record-analytics-continuity", checks, baseCommit, ...(candidateRef ? { candidateCommit: candidateRef, candidateSourceHashes: candidateHashes } : {}), phases: ["B", "C", "R", "C2"], samePersistentFiles: true, stateRestores: 0, networkCalls: 0, syntheticOnly: true }));
  } finally {
    const absolute = realpathSync(temporary), parent = realpathSync(tmpdir()); assert.ok(dirname(absolute) === parent && absolute.startsWith(parent + sep) && absolute.includes("pf-custom-analytics-continuity-"));
    rmSync(absolute, { recursive: true, force: true });
  }
}
