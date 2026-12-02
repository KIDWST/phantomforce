/** Run the actual dotenv loader in a disposable shadow server. No real .env,
 * credentials, database or inherited Node preload environment is inspected. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const temporary = await mkdtemp(join(tmpdir(), "pf-workforce-env-flags-")), shadowServer = join(temporary, "server"), sourceDir = join(shadowServer, "src"),
  workingDir = join(temporary, "launcher-cwd"), modulePath = join(sourceDir, "load-env.mjs"), ready = "PHANTOMFORCE_WORKFORCE_MAINTENANCE_READY",
  generation = "PHANTOMFORCE_WORKFORCE_MAINTENANCE_GENERATION", fresh = "23456789-1234-4123-8123-123456789abc", forged = "12345678-1234-4123-8123-123456789abc",
  metaReady = "PHANTOMFORCE_NATIVE_META_MAINTENANCE_READY", metaGeneration = "PHANTOMFORCE_NATIVE_META_MAINTENANCE_GENERATION",
  socialReady = "PHANTOMFORCE_LEGACY_SOCIAL_MAINTENANCE_READY", socialGeneration = "PHANTOMFORCE_LEGACY_SOCIAL_MAINTENANCE_GENERATION";
let checks = 0;
const equal = (actual: unknown, expected: unknown, label: string) => { assert.deepEqual(actual, expected, label); checks++; };
try {
  await mkdir(sourceDir, { recursive: true }); await mkdir(workingDir);
  await writeFile(modulePath, await readFile(fileURLToPath(new URL("../src/load-env.ts", import.meta.url)), "utf8"));
  await symlink(fileURLToPath(new URL("../../node_modules", import.meta.url)), join(temporary, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  const dotenv = (flag: string, nonce: string) => `${ready}=${flag}\n${generation}=${nonce}\n${metaReady}=true\n${metaGeneration}=${forged}\n${socialReady}=true\n${socialGeneration}=${forged}\nPHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY=true\nPHANTOMFORCE_SKIP_SERVER_DOTENV=true\nNODE_ENV=forged-file-environment\nDATABASE_URL=postgresql://fixture.invalid/forged-file-db\nPF_WORKFORCE_LOADER_ORDINARY=server-file\n`;
  await writeFile(join(shadowServer, ".env"), dotenv("true", forged));
  await writeFile(join(workingDir, ".env"), `${ready}=true\n${generation}=34567890-1234-4123-8123-123456789abc\nPF_WORKFORCE_LOADER_CWD=working-file\n`);
  // Only synthetic flag/generation fields and boolean environment comparisons
  // are printed by this owned child. Never dump a real environment or URL.
  const script = `await import(${JSON.stringify(pathToFileURL(modulePath).href)});console.log(JSON.stringify({ready:process.env.${ready},generation:process.env.${generation},metaReady:process.env.${metaReady},metaGeneration:process.env.${metaGeneration},socialReady:process.env.${socialReady},socialGeneration:process.env.${socialGeneration},googleReady:process.env.PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY,nodePreserved:process.env.NODE_ENV==='fixture-launch-environment',databasePreserved:process.env.DATABASE_URL==='postgresql://fixture.invalid/launcher-db',serverLoaded:process.env.PF_WORKFORCE_LOADER_ORDINARY==='server-file',cwdLoaded:process.env.PF_WORKFORCE_LOADER_CWD==='working-file'}));`;
  function evaluate(extra: Record<string, string | undefined> = {}) {
    const env: NodeJS.ProcessEnv = { SystemRoot: process.env.SystemRoot, PATH: dirname(process.execPath), TEMP: temporary, TMP: temporary,
      NODE_ENV: "fixture-launch-environment", DATABASE_URL: "postgresql://fixture.invalid/launcher-db", ...extra };
    for (const [key, value] of Object.entries(env)) if (value === undefined) delete env[key];
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: workingDir, env, windowsHide: true, encoding: "utf8", timeout: 5000, maxBuffer: 16384 });
    equal(child.status, 0, "The copied actual dotenv loader completes in its isolated child");
    const value = JSON.parse(child.stdout.trim().split(/\r?\n/u).at(-1)!);
    equal([value.nodePreserved, value.databasePreserved], [true, true], "Launcher environment and database choice survive dotenv override");
    equal([value.serverLoaded, value.cwdLoaded], [true, true], "Ordinary server and working-directory dotenv configuration still loads");
    return value;
  }
  const projection = (value: ReturnType<typeof evaluate>) => ({ ready: value.ready, generation: value.generation }), paused = { ready: "false", generation: "workforce-paused" };
  let value = evaluate(); equal(projection(value), paused, "A direct launch cannot borrow a complete workforce readiness pair from either dotenv file");
  equal([value.metaReady, value.metaGeneration, value.socialReady, value.socialGeneration, value.googleReady], ["false", "native-meta-paused", "false", "legacy-social-paused", "false"], "Durable files cannot bootstrap another native family's readiness");
  for (const [flag, nonce] of [
    ["false", fresh], [undefined, fresh], ["TRUE", fresh], ["1", fresh], ["true", undefined], ["true", ""], ["true", "workforce-paused"],
    ["true", "forged-durable-generation"], ["true", "A".repeat(43)], ["true", "12345678-1234-1123-8123-123456789abc"],
    ["true", "12345678-1234-4123-c123-123456789abc"], ["true", "23456789123441238123123456789abc"], ["true", " " + fresh], ["true", fresh + "\n"],
  ] as const) equal(projection(evaluate({ [ready]: flag, [generation]: nonce })), paused, "Missing, false or malformed launcher proof cannot be laundered into workforce readiness");
  equal(projection(evaluate({ [ready]: "true", [generation]: fresh })), { ready: "true", generation: fresh }, "The original valid launcher UUIDv4 wins over a different valid durable generation");
  await writeFile(join(shadowServer, ".env"), dotenv("false", "not-a-generation"));
  equal(projection(evaluate({ [ready]: "true", [generation]: fresh })), { ready: "true", generation: fresh }, "A contradictory paused durable file cannot replace the valid captured launcher pair");
  value = evaluate({ [metaReady]: "true", [metaGeneration]: "M".repeat(43), [socialReady]: "true", [socialGeneration]: forged, PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY: "true" });
  equal(projection(value), paused, "Valid native/social launcher evidence cannot substitute for a missing workforce proof");
  equal([value.metaReady, value.metaGeneration, value.socialReady, value.socialGeneration, value.googleReady], ["true", "M".repeat(43), "true", forged, "true"], "Existing native/Meta/social launcher preservation remains independent and intact");
  console.log(`PASS workforce load-env: ${checks} actual isolated dotenv/launcher-proof regressions; no real .env, database or provider calls.`);
} finally {
  const tail = relative(resolve(tmpdir()), resolve(temporary));
  if (!tail || tail === ".." || tail.startsWith("..\\") || tail.startsWith("../") || !resolve(temporary).includes("pf-workforce-env-flags-")) throw Error("Unsafe fixture cleanup");
  await rm(temporary, { recursive: true, force: true });
}
