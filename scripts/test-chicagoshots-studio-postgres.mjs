import { randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const containerName = `pf-cs-studio-test-${process.pid}-${randomUUID().slice(0, 8)}`;
const password = randomBytes(24).toString("hex");
const databaseName = "phantomforce_chicagoshots_crm_test";
const docker = (args, options = {}) => spawnSync("docker", args, {
  cwd: repoRoot,
  encoding: "utf8",
  timeout: options.timeout ?? 30_000,
  stdio: options.inherit ? "inherit" : "pipe",
  windowsHide: true,
});
const npm = (args, env) => spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", args, {
  cwd: repoRoot,
  env,
  encoding: "utf8",
  stdio: "inherit",
  shell: process.platform === "win32",
  windowsHide: true,
});
function assertSuccess(result, label) {
  if (result.error) throw new Error(`${label}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${label} exited with status ${result.status ?? "unknown"}.`);
}

let containerStarted = false;
try {
  const info = docker(["info", "--format", "{{.ServerVersion}}"]);
  assertSuccess(info, "Docker availability check");

  const started = docker([
    "run", "--name", containerName,
    "--env", "POSTGRES_USER=phantomforce",
    "--env", `POSTGRES_PASSWORD=${password}`,
    "--env", `POSTGRES_DB=${databaseName}`,
    "--publish", "127.0.0.1::5432",
    "--detach", "postgres:16-alpine",
  ]);
  assertSuccess(started, "Disposable PostgreSQL startup");
  containerStarted = true;

  let ready = false;
  for (let attempt = 0; attempt < 45; attempt += 1) {
    const probe = docker(["exec", containerName, "pg_isready", "-U", "phantomforce", "-d", databaseName], { timeout: 3_000 });
    if (probe.status === 0) { ready = true; break; }
    await delay(1_000);
  }
  if (!ready) throw new Error("Disposable PostgreSQL did not become ready.");

  const mappedPort = docker(["port", containerName, "5432/tcp"]);
  assertSuccess(mappedPort, "Disposable PostgreSQL port lookup");
  const port = Number(mappedPort.stdout.trim().split(":").at(-1));
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("Disposable PostgreSQL port was invalid.");

  const databaseUrl = `postgresql://phantomforce:${encodeURIComponent(password)}@127.0.0.1:${port}/${databaseName}`;
  const env = {
    ...process.env,
    DATABASE_URL: databaseUrl,
    PHANTOMFORCE_CHICAGOSHOTS_TEST_DATABASE_URL: databaseUrl,
    PHANTOMFORCE_SKIP_SERVER_DOTENV: "true",
  };
  assertSuccess(npm([
    "exec", "--workspace=@phantomforce/server", "--", "prisma", "migrate", "deploy",
    "--schema", join(repoRoot, "server", "prisma", "schema.prisma"),
  ], env), "Disposable database migrations");
  assertSuccess(npm(["run", "test:chicagoshots-studio", "--workspace=@phantomforce/server"], env), "ChicagoShots Studio integration checks");
} finally {
  if (containerStarted) {
    const removed = docker(["rm", "--force", containerName], { timeout: 30_000 });
    assertSuccess(removed, "Disposable PostgreSQL cleanup");
  }
}
