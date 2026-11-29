/** One native runtime and bounded worker per API process. No secret is written
 * back into process.env, and a failed private load leaves the rest of the API up. */
import { loadNativeGoogleEncryption } from "./native-gmail-encryption.js";
import { createNativeGoogleConfigurationStore, type NativeGoogleOperatorConfiguration } from "./native-gmail-configuration.js";
import { createNativeGmailRuntime, type NativeGmailRuntime } from "./native-gmail-runtime.js";
import type { NativeGoogleConfigurationUpdate } from "./native-gmail-operator-routes.js";

type Log = { warn: (message: string) => void };
export async function createNativeGmailService(options: { env?: Record<string, string | undefined>; log: Log }) {
  const env = Object.freeze({ ...(options.env || process.env) });
  let store: ReturnType<typeof createNativeGoogleConfigurationStore> | null = null;
  let master: { secret: string; keyId: string } | null = null;
  let timer: ReturnType<typeof setInterval> | null = null, batch: Promise<void> | null = null, stopped = false, changing = false, repairRequired = false;
  const maintenanceReady = () => !stopped && !changing && !repairRequired && env.PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY === "true";
  const unavailableEnv = { ...env, PHANTOMFORCE_GOOGLE_DATA_DIR: undefined, PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS: "[]", PHANTOMFORCE_OAUTH_VAULT_SECRET: undefined, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: undefined, PHANTOMFORCE_NATIVE_GMAIL_ENABLED: "false" };
  let runtime: NativeGmailRuntime = createNativeGmailRuntime({ env: unavailableEnv, maintenanceReady: () => false });
  function build(configuration: NativeGoogleOperatorConfiguration) {
    if (!master) throw new Error("Native Google encryption unavailable");
    return createNativeGmailRuntime({ env: { ...env, PHANTOMFORCE_OAUTH_VAULT_SECRET: master.secret, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: master.keyId,
      PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS: JSON.stringify(configuration.clients), PHANTOMFORCE_NATIVE_GMAIL_ENABLED: String(configuration.enabled), PHANTOMFORCE_GOOGLE_LEGACY_COVERAGE: configuration.legacyCoverage }, maintenanceReady });
  }
  try {
    const encryption = await loadNativeGoogleEncryption(env);
    if (encryption.ready) {
      master = { secret: encryption.secret, keyId: encryption.keyId };
      store = createNativeGoogleConfigurationStore({ env, encryption });
      const loaded = await store.readPrivate(); runtime = build(loaded);
    }
  } catch { store = null; master = null; options.log.warn("Native Gmail setup is paused. Private configuration needs administrator review."); }
  async function maintain() {
    if (stopped || changing || batch || !maintenanceReady()) return batch;
    const current = runtime;
    batch = current.runMaintenanceBatch({ limit: 1, budgetMs: 5000 }).then(result => {
      if (result.unavailable) options.log.warn("Native Gmail maintenance preserved unavailable records for administrator review.");
    }).catch(() => { options.log.warn("Native Gmail maintenance could not finish. Committed mailbox data was preserved."); }).finally(() => { batch = null; });
    return batch;
  }
  return {
    runtime: () => runtime,
    store: () => store,
    canEdit: () => Boolean(store) && !stopped && !repairRequired,
    repairRequired: () => repairRequired,
    maintenanceReady,
    async update(input: NativeGoogleConfigurationUpdate, authorize: () => Promise<boolean>) {
      if (!store || stopped || changing || repairRequired) throw new Error("Native Google configuration unavailable");
      const snapshot = structuredClone(input);
      changing = true;
      const previous = runtime; let persisted = false, before: string | null = null;
      try {
        await batch;
        // The runtime owns the slot/journal fences. Its transition guard must
        // prevent a connection being installed after the configuration check.
        await previous.prepareConfigurationChange();
        before = JSON.stringify(await store.readPrivate());
        let coverageVerified = false;
        await store.update(snapshot, async (before, next) => {
          if (!coverageVerified) { if (!await authorize() || !await previous.configurationChangeAllowed(before, next)) return false; coverageVerified = true; }
          return await authorize();
        });
        persisted = true;
        const replacement = build(await store.readPrivate());
        runtime = replacement; await previous.close();
      } catch (error) {
        // A rejected return is not proof that the atomic rename did not commit.
        // Only an exact authenticated pre-write payload permits rollback/resume.
        if (!persisted) {
          try { persisted = before === null || JSON.stringify(await store.readPrivate()) !== before; }
          catch { persisted = true; }
        }
        if (persisted) { repairRequired = true; await previous.close(); if (runtime !== previous) await runtime.close(); }
        throw error;
      }
      finally { try { await previous.finishConfigurationChange(persisted); } finally { changing = false; } }
    },
    start() { if (stopped || timer) return; void maintain(); timer = setInterval(() => { void maintain(); }, 15_000); timer.unref(); },
    async close() { stopped = true; if (timer) clearInterval(timer); timer = null; await runtime.close(); await batch; master = null; store = null; },
  };
}
