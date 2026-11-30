/** Actual dotenv loader in a disposable shadow server; never reads the real .env. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const temporary = await mkdtemp(join(tmpdir(), "pf-social-env-flags-")), shadowServer = join(temporary, "server"), sourceDir = join(shadowServer, "src"), workingDir = join(temporary, "launcher-cwd"), modulePath = join(sourceDir, "load-env.mjs");
let checks = 0;
const ready = "PHANTOMFORCE_LEGACY_SOCIAL_MAINTENANCE_READY", generation = "PHANTOMFORCE_LEGACY_SOCIAL_MAINTENANCE_GENERATION", metaReady = "PHANTOMFORCE_NATIVE_META_MAINTENANCE_READY", metaGeneration = "PHANTOMFORCE_NATIVE_META_MAINTENANCE_GENERATION";
const forged = "12345678-1234-4123-8123-123456789abc", fresh = "23456789-1234-4123-8123-123456789abc", opaque = "A".repeat(43);
const equal = (actual: unknown, expected: unknown, label: string) => { assert.deepEqual(actual, expected, label); checks++; };
try {
  await mkdir(sourceDir, { recursive: true }); await mkdir(workingDir);
  await writeFile(modulePath, await readFile(fileURLToPath(new URL("../src/load-env.ts", import.meta.url)), "utf8"));
  await symlink(fileURLToPath(new URL("../../node_modules", import.meta.url)), join(temporary, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  const dotenv = `${ready}=true\n${generation}=${forged}\n${metaReady}=true\n${metaGeneration}=${forged}\nPHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY=true\nPHANTOMFORCE_SKIP_SERVER_DOTENV=true\nNODE_ENV=forged-file-environment\nDATABASE_URL=postgresql://fixture.invalid/forged-file-db\nPF_LOADER_FIXTURE_ORDINARY=server-file\n`;
  await writeFile(join(shadowServer, ".env"), dotenv);
  await writeFile(join(workingDir, ".env"), `${ready}=true\n${generation}=${"D".repeat(43)}\nPF_LOADER_FIXTURE_CWD=working-file\n`);
  const script = `await import(${JSON.stringify(pathToFileURL(modulePath).href)});console.log(JSON.stringify({ready:process.env.${ready},generation:process.env.${generation},metaReady:process.env.${metaReady},metaGeneration:process.env.${metaGeneration},googleReady:process.env.PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY,launchEnvironmentPreserved:process.env.NODE_ENV==='fixture-launch-environment',launchDatabasePreserved:process.env.DATABASE_URL==='postgresql://fixture.invalid/launcher-db',ordinaryServerLoaded:process.env.PF_LOADER_FIXTURE_ORDINARY==='server-file',cwdLoaded:process.env.PF_LOADER_FIXTURE_CWD==='working-file'}));`;
  function evaluate(extra: Record<string, string | undefined> = {}) {
    // No inherited credential/database/Node preload environment. Only synthetic
    // values plus the Windows runtime location needed to start this owned child.
    const env: NodeJS.ProcessEnv = { SystemRoot: process.env.SystemRoot, PATH: dirname(process.execPath), TEMP: temporary, TMP: temporary, NODE_ENV: "fixture-launch-environment", DATABASE_URL: "postgresql://fixture.invalid/launcher-db", ...extra };
    for (const [key, value] of Object.entries(env)) if (value === undefined) delete env[key];
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: workingDir, env, windowsHide: true, encoding: "utf8", timeout: 5000, maxBuffer: 16384 });
    assert.equal(child.status, 0, "Actual isolated dotenv module completed"); checks++;
    const lines = child.stdout.trim().split(/\r?\n/u), result = JSON.parse(lines.at(-1)!); equal([result.launchEnvironmentPreserved, result.launchDatabasePreserved, result.ordinaryServerLoaded, result.cwdLoaded], [true, true, true, true], "Environment/DB launch decisions survive while ordinary dotenv configuration still loads"); return result;
  }
  const paused = { ready: "false", generation: "legacy-social-paused" }, social = (value: ReturnType<typeof evaluate>) => ({ ready: value.ready, generation: value.generation });
  let result = evaluate(); equal(social(result), paused, "A valid-looking durable server/cwd .env generation cannot grant legacy social startup readiness");
  equal([result.metaReady, result.metaGeneration, result.googleReady], ["false", "native-meta-paused", "false"], "Legacy dotenv cannot bootstrap other native family readiness either");
  for (const [flag, nonce] of [["true", undefined], ["true", ""], ["true", "forged-durable-generation"], ["true", "12345678-1234-1123-8123-123456789abc"], ["false", fresh], ["TRUE", fresh], [undefined, opaque]] as const)
    equal(social(evaluate({ [ready]: flag, [generation]: nonce })), paused, "Missing/false/malformed launcher evidence never borrows its missing component from a dotenv file");
  equal(social(evaluate({ [ready]: "true", [generation]: fresh })), { ready: "true", generation: fresh }, "Actual loader preserves the original launcher UUID generation rather than the forged file generation");
  equal(social(evaluate({ [ready]: "true", [generation]: opaque })), { ready: "true", generation: opaque }, "Actual loader preserves the valid opaque launcher generation");
  result = evaluate({ [metaReady]: "true", [metaGeneration]: fresh }); equal(social(result), paused, "Another native family's valid launcher proof cannot stand in for the legacy social generation"); equal([result.metaReady, result.metaGeneration], ["true", fresh], "Existing Meta launcher evidence remains intact");
  console.log(`PASS legacy social load-env: ${checks} actual isolated dotenv/launcher-generation/environment regressions; no real .env or provider calls.`);
} finally { const tail = relative(resolve(tmpdir()), resolve(temporary)); if (!tail || tail === ".." || tail.startsWith("..\\") || tail.startsWith("../")) throw new Error("Unsafe fixture cleanup"); await rm(temporary, { recursive: true, force: true }); }
