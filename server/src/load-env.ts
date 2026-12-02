import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { config } from "dotenv";

const moduleDir = dirname(fileURLToPath(import.meta.url));
const serverDir = resolve(moduleDir, "..");

// Always let the server-local env win in real runtime. Startup watchers, Codex
// shells, or old Windows environment variables can carry stale owner-auth values
// after a restart; owner auth must come from this server folder every time
// Hermes boots. Tests may opt out before importing the server so they can create
// isolated demo-auth harnesses without reading local secrets.
if (process.env.PHANTOMFORCE_SKIP_SERVER_DOTENV !== "true") {
  // NODE_ENV and DATABASE_URL define *which environment/database this process
  // talks to* — that decision belongs to whoever launches the process
  // (systemd unit, docker-compose, a test harness spinning up an isolated
  // Postgres container), never to this checked-in file. If the override
  // below were allowed to clobber them, an explicitly-configured test/staging
  // server would silently snap back to this folder's production database the
  // moment it booted. Everything else (owner-auth values, session secret)
  // keeps the original "server-local .env always wins over stale shell state"
  // behavior this override exists for.
  const preservedNodeEnv = process.env.NODE_ENV;
  const preservedDatabaseUrl = process.env.DATABASE_URL;
  // Quiescent startup recovery is evidence supplied by the launcher, never a
  // durable .env preference. A direct launch without that evidence stays paused.
  const nativeGoogleMaintenanceReady = process.env.PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY === "true" ? "true" : "false";
  const metaGeneration = process.env.PHANTOMFORCE_NATIVE_META_MAINTENANCE_GENERATION;
  const nativeMetaMaintenanceReady = process.env.PHANTOMFORCE_NATIVE_META_MAINTENANCE_READY === "true" && typeof metaGeneration === "string"
    && /^(?:[A-Za-z0-9_-]{43}|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/u.test(metaGeneration) ? "true" : "false";
  const socialGeneration = process.env.PHANTOMFORCE_LEGACY_SOCIAL_MAINTENANCE_GENERATION;
  const legacySocialMaintenanceReady = process.env.PHANTOMFORCE_LEGACY_SOCIAL_MAINTENANCE_READY === "true" && typeof socialGeneration === "string"
    && /^(?:[A-Za-z0-9_-]{43}|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/u.test(socialGeneration) ? "true" : "false";
  const workforceGeneration = process.env.PHANTOMFORCE_WORKFORCE_MAINTENANCE_GENERATION;
  const workforceMaintenanceReady = process.env.PHANTOMFORCE_WORKFORCE_MAINTENANCE_READY === "true" && typeof workforceGeneration === "string"
    && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(workforceGeneration) ? "true" : "false";
  config({ path: resolve(serverDir, ".env"), override: true });
  config();
  if (preservedNodeEnv !== undefined) process.env.NODE_ENV = preservedNodeEnv;
  if (preservedDatabaseUrl !== undefined) process.env.DATABASE_URL = preservedDatabaseUrl;
  process.env.PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY = nativeGoogleMaintenanceReady;
  process.env.PHANTOMFORCE_NATIVE_META_MAINTENANCE_READY = nativeMetaMaintenanceReady;
  process.env.PHANTOMFORCE_NATIVE_META_MAINTENANCE_GENERATION = nativeMetaMaintenanceReady === "true" ? metaGeneration : "native-meta-paused";
  process.env.PHANTOMFORCE_LEGACY_SOCIAL_MAINTENANCE_READY = legacySocialMaintenanceReady;
  process.env.PHANTOMFORCE_LEGACY_SOCIAL_MAINTENANCE_GENERATION = legacySocialMaintenanceReady === "true" ? socialGeneration : "legacy-social-paused";
  process.env.PHANTOMFORCE_WORKFORCE_MAINTENANCE_READY = workforceMaintenanceReady;
  process.env.PHANTOMFORCE_WORKFORCE_MAINTENANCE_GENERATION = workforceMaintenanceReady === "true" ? workforceGeneration : "workforce-paused";
}
