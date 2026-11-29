import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
const parent = resolve("tmp"), root = await mkdtemp(join(parent, "native-google-env-fixture-"));
try {
  const server = join(root, "server"), src = join(server, "src"); await mkdir(src, { recursive: true });
  // This module computes its .env location from import.meta.url, so copying the
  // unchanged source into the owned fixture proves the actual loader behavior.
  await writeFile(join(src, "load-env.mjs"), await readFile("server/src/load-env.ts"));
  await writeFile(join(server, ".env"), "PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY=true\nPHANTOMFORCE_ENV_FIXTURE=fixture-only\n");
  let checks = 0;
  for (const [supplied, expected] of [[undefined, "false"], ["false", "false"], ["true", "true"]]) {
    const env = { ...process.env }; delete env.PHANTOMFORCE_SKIP_SERVER_DOTENV; delete env.PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY;
    if (supplied !== undefined) env.PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY = supplied;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", 'await import("./src/load-env.mjs"); console.log(JSON.stringify({ready:process.env.PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY,fixture:process.env.PHANTOMFORCE_ENV_FIXTURE}));'], { cwd: server, env, encoding: "utf8", windowsHide: true, timeout: 5000 });
    assert.equal(result.status, 0); const output = JSON.parse(result.stdout.trim()); assert.equal(output.ready, expected); assert.equal(output.fixture, "fixture-only"); checks += 3;
  }
  console.log(JSON.stringify({ ok: true, checks, startupEvidenceOverridesDotenv: true, productionReads: false }));
} finally { assert.ok(resolve(root).startsWith(parent + "\\") || resolve(root).startsWith(parent + "/")); await rm(root, { recursive: true, force: true }); }
