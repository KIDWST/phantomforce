/** One native runtime and bounded worker per API process. No secret is written
 * back into process.env, and a failed private load leaves the rest of the API up. */
import { loadNativeGoogleEncryption } from "./native-gmail-encryption.js";
import { createNativeGoogleConfigurationStore, type NativeGoogleOperatorConfiguration } from "./native-gmail-configuration.js";
import { createNativeGmailRuntime, type NativeGmailRuntime } from "./native-gmail-runtime.js";
import { createNativeYouTubeRuntime, type NativeYouTubeRuntime, type NativeYouTubeRuntimeOptions } from "./native-youtube-runtime.js";
import type { NativeGoogleConfigurationUpdate } from "./native-gmail-operator-routes.js";

type Log = { warn: (message: string) => void };
export async function createNativeGmailService(options: { env?: Record<string, string | undefined>; log: Log; categories?: (tenantId: string) => Promise<Array<{ id: string; name: string; active?: boolean }>>; loadCurrentApprover?: NativeYouTubeRuntimeOptions["loadCurrentApprover"] }) {
  const env = Object.freeze({ ...(options.env || process.env) }), categories = options.categories, loadCurrentApprover = options.loadCurrentApprover;
  let store: ReturnType<typeof createNativeGoogleConfigurationStore> | null = null;
  let master: { secret: string; keyId: string } | null = null;
  let timer: ReturnType<typeof setInterval> | null = null, batch: Promise<void> | null = null, stopped = false, changing = false, repairRequired = false;
  let maintenanceTurn = 0;
  const maintenanceReady = () => !stopped && !changing && !repairRequired && env.PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY === "true";
  const unavailableEnv = { ...env, PHANTOMFORCE_GOOGLE_DATA_DIR: undefined, PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS: "[]", PHANTOMFORCE_OAUTH_VAULT_SECRET: undefined, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: undefined, PHANTOMFORCE_NATIVE_GMAIL_ENABLED: "false", PHANTOMFORCE_NATIVE_YOUTUBE_ENABLED: "false" };
  let runtime: NativeGmailRuntime = createNativeGmailRuntime({ env: unavailableEnv, maintenanceReady: () => false });
  let youtubeRuntime: NativeYouTubeRuntime = createNativeYouTubeRuntime({ env: unavailableEnv, maintenanceReady: () => false });
  function build(configuration: NativeGoogleOperatorConfiguration) {
    if (!master) throw new Error("Native Google encryption unavailable");
    const configuredEnv = { ...env, PHANTOMFORCE_OAUTH_VAULT_SECRET: master.secret, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: master.keyId,
      PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS: JSON.stringify(configuration.clients), PHANTOMFORCE_NATIVE_GMAIL_ENABLED: String(configuration.enabled), PHANTOMFORCE_NATIVE_YOUTUBE_ENABLED: String(configuration.youtubeEnabled), PHANTOMFORCE_GOOGLE_LEGACY_COVERAGE: configuration.legacyCoverage };
    return { gmail: createNativeGmailRuntime({ env: configuredEnv, maintenanceReady, categories }), youtube: createNativeYouTubeRuntime({ env: configuredEnv, maintenanceReady, categories, loadCurrentApprover }) };
  }
  try {
    const encryption = await loadNativeGoogleEncryption(env);
    if (encryption.ready) {
      master = { secret: encryption.secret, keyId: encryption.keyId };
      store = createNativeGoogleConfigurationStore({ env, encryption });
      const loaded = await store.readPrivate(), built = build(loaded); runtime = built.gmail; youtubeRuntime = built.youtube;
    }
  } catch { store = null; master = null; options.log.warn("Native Gmail setup is paused. Private configuration needs administrator review."); }
  async function maintain() {
    // Provider readiness may be paused while retention deadlines continue.
    // Exact indexed local cleanup still needs the loaded private key/config;
    // each runtime separately gates provider reads on maintenanceReady().
    if (stopped || changing || batch || repairRequired || !master || !store) return batch;
    const current = runtime, currentYouTube = youtubeRuntime, youtubeFirst = maintenanceTurn++ % 2 === 1;
    batch = (async () => {
      const deadline = performance.now() + 5000;
      // Alternate first priority so a busy branch cannot starve verification
      // or mailbox maintenance. Both share this one timer and total budget.
      for (const kind of youtubeFirst ? ["youtube", "gmail"] : ["gmail", "youtube"]) {
        const remaining = Math.floor(deadline - performance.now()); if (remaining <= 0) break;
        const result = kind === "youtube" ? await currentYouTube.runVerificationBatch({ limit: 1, budgetMs: remaining }) : await current.runMaintenanceBatch({ limit: 1, budgetMs: remaining });
        if (result.unavailable) options.log.warn("Native Google maintenance preserved unavailable records for administrator review.");
      }
    })().catch(() => { options.log.warn("Native Google maintenance could not finish. Committed data was preserved."); }).finally(() => { batch = null; });
    return batch;
  }
  return {
    runtime: () => runtime,
    youtubeRuntime: () => youtubeRuntime,
    store: () => store,
    canEdit: () => Boolean(store) && !stopped && !repairRequired,
    repairRequired: () => repairRequired,
    maintenanceReady,
    async update(input: NativeGoogleConfigurationUpdate, authorize: () => Promise<boolean>) {
      if (!store || stopped || changing || repairRequired) throw new Error("Native Google configuration unavailable");
      const snapshot = structuredClone(input);
      changing = true;
      const previous = runtime, previousYouTube = youtubeRuntime; let persisted = false, before: string | null = null;
      try {
        await batch;
        // The runtime owns the slot/journal fences. Its transition guard must
        // prevent a connection being installed after the configuration check.
        await previousYouTube.prepareConfigurationChange(); await previous.prepareConfigurationChange();
        before = JSON.stringify(await store.readPrivate());
        let coverageVerified = false;
        await store.update(snapshot, async (before, next) => {
          if (!coverageVerified) { if (!await authorize() || !await previousYouTube.configurationChangeAllowed(before, next) || !await previous.configurationChangeAllowed(before, next)) return false; coverageVerified = true; }
          return await authorize();
        });
        persisted = true;
        const replacement = build(await store.readPrivate());
        runtime = replacement.gmail; youtubeRuntime = replacement.youtube; await previous.close(); await previousYouTube.close();
      } catch (error) {
        // A rejected return is not proof that the atomic rename did not commit.
        // Only an exact authenticated pre-write payload permits rollback/resume.
        if (!persisted) {
          try { persisted = before === null || JSON.stringify(await store.readPrivate()) !== before; }
          catch { persisted = true; }
        }
        if (persisted) { repairRequired = true; await previous.close(); await previousYouTube.close(); if (runtime !== previous) await runtime.close(); if (youtubeRuntime !== previousYouTube) await youtubeRuntime.close(); }
        throw error;
      }
      finally { try { try { await previous.finishConfigurationChange(persisted); } finally { await previousYouTube.finishConfigurationChange(persisted); } } finally { changing = false; } }
    },
    start() { if (stopped || timer) return; void maintain(); timer = setInterval(() => { void maintain(); }, 15_000); timer.unref(); },
    async close() { stopped = true; if (timer) clearInterval(timer); timer = null; await runtime.close(); await youtubeRuntime.close(); await batch; master = null; store = null; },
  };
}
