/** One Meta app and one bounded maintenance worker per API process. The root
 * gate serializes first app selection across processes; all provider-bearing
 * configuration and runtime data remain in the single encrypted app document. */
import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { lstat, mkdir, open, unlink } from "node:fs/promises";
import { loadNativeMetaEncryption } from "./native-meta-encryption.js";
import { assertNativeMetaPrivateDirectory, nativeMetaPrivateRoots } from "./native-meta-paths.js";
import { readNativeMetaAppCandidates } from "./native-meta-startup.js";
import { createNativeMetaFoundation, inspectNativeMetaApplicationMetadata, NativeMetaActorSchema, type NativeMetaActor } from "./native-meta-foundation.js";
import { createNativeMetaAuthority, type NativeMetaAuthorityOptions } from "./native-meta-authority.js";
import { nativeMetaCallbackProofServices } from "./native-meta-callback-proof.js";
import type { NativeInstagramIndex, NativeInstagramService } from "./native-instagram-contracts.js";
import { NATIVE_META_CALLBACK_PATH, NATIVE_META_GRAPH_VERSION, type NativeFacebookPagesIndex, type NativeFacebookPagesService, type NativeMetaCategory, type NativeMetaConfigurationInput, type NativeMetaConfigurationView } from "./native-meta-contracts.js";
import type { NativeMetaOperatorView } from "./native-meta-operator-routes.js";

const publicOrigin = "https://app.phantomforce.online" as const;
function fail(code: "META_STORAGE" | "META_CONFIGURATION" | "META_CONFLICT" | "META_BUSY" | "META_AUTHORITY", statusCode = 503): never { throw Object.assign(new Error("Private Meta configuration requires review."), { code, statusCode }); }
export async function createNativeMetaController(options: { env?: Record<string, string | undefined>; log: { warn: (message: string) => void }; categories: (tenantId: string) => Promise<NativeMetaCategory[]>; authority?: NativeMetaAuthorityOptions; now?: () => number; fetcher?: typeof fetch }) {
  const env = Object.freeze({ ...(options.env || process.env) }), authority = createNativeMetaAuthority({ ...options.authority, ...(options.now ? { now: options.now } : {}) }), clock = options.now || Date.now;
  let master: { secret: string; keyId: string } | null = null, roots: ReturnType<typeof nativeMetaPrivateRoots> | null = null, current: NativeFacebookPagesService | null = null, currentInstagram: NativeInstagramService | null = null, instagramTurn = false;
  let repairRequired = false, stopped = false, changing = false, timer: ReturnType<typeof setInterval> | null = null, batch: Promise<void> | null = null, workerAbort: AbortController | null = null;
  const validGeneration = typeof env.PHANTOMFORCE_NATIVE_META_MAINTENANCE_GENERATION === "string" && /^(?:[A-Za-z0-9_-]{43}|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/u.test(env.PHANTOMFORCE_NATIVE_META_MAINTENANCE_GENERATION);
  const startup = () => ({ ready: !stopped && !repairRequired && validGeneration && env.PHANTOMFORCE_NATIVE_META_MAINTENANCE_READY === "true", generation: validGeneration ? env.PHANTOMFORCE_NATIVE_META_MAINTENANCE_GENERATION! : "native-meta-paused", message: "Controlled private Meta startup is required before Page activity can be used." });
  const construct = async (appId: string): Promise<{ pages: NativeFacebookPagesService; instagram: NativeInstagramService }> => {
    if (!master || !roots) fail("META_CONFIGURATION");
    const shared = { root: roots.apps, appId, encryption: master, publicOrigin, now: clock, fetcher: options.fetcher, callbackProofs: nativeMetaCallbackProofServices, startup, ...authority, categories: options.categories },
      foundation = createNativeMetaFoundation({ root: shared.root, appId, encryption: master, now: clock, authorizePlatformOwner: authority.authorizePlatformOwner, authorizeWorkspace: authority.authorizeWorkspace, runtime: shared, instagramRuntime: shared });
    if (!foundation.pages || !foundation.instagram) fail("META_CONFIGURATION"); return { pages: foundation.pages, instagram: foundation.instagram };
  };
  async function discover() {
    if (!roots || !master) fail("META_CONFIGURATION"); const found = await readNativeMetaAppCandidates(roots.apps);
    if (!found.complete) fail("META_STORAGE");
    if (found.appId) { const metadata = await inspectNativeMetaApplicationMetadata({ root: roots.apps, appId: found.appId, encryption: master, now: clock }); if (!metadata || metadata.pendingPresent) fail("META_STORAGE"); }
    return found;
  }
  try {
    roots = nativeMetaPrivateRoots(env); const encryption = await loadNativeMetaEncryption(env);
    if (encryption.ready) { master = { secret: encryption.secret, keyId: encryption.keyId }; const found = await discover(); if (found.appId) { const services = await construct(found.appId); current = services.pages; currentInstagram = services.instagram; } }
    else { const found = await readNativeMetaAppCandidates(roots.apps); if (!found.complete || found.appId) fail("META_STORAGE"); }
  } catch { repairRequired = true; options.log.warn("Native Meta is paused. Private configuration needs administrator review."); }
  async function owner(actorInput: NativeMetaActor) { const actor = Object.freeze(NativeMetaActorSchema.parse(actorInput)); if (!await authority.authorizePlatformOwner(actor)) fail("META_AUTHORITY", 403); return actor; }
  const empty = (): NativeMetaConfigurationView => ({ configured: false, configRevision: 0, appId: null, authModel: "facebook_page_linked", graphVersion: NATIVE_META_GRAPH_VERSION, enabled: false, features: { comments: true, analytics: true, liveUpdates: false }, instagramFeatures: { comments: false, media: false, analytics: false, liveUpdates: false }, instagramOauthRedirectUri: publicOrigin + "/app/instagram-callback.html", secretConfigured: false, webhookVerifyTokenConfigured: false, oauthRedirectUri: publicOrigin + NATIVE_META_CALLBACK_PATH, webhookUrl: "", deauthorizationUrl: "", deletionUrl: "", maintenanceReady: startup().ready, readiness: { state: repairRequired ? "attention" : "configuration_required", canConnect: false, message: repairRequired ? "Private Meta configuration needs platform review." : "The platform owner needs to configure a Meta application before account sign-in is available." }, privacyRepairRequired: false });
  async function configuration(actorInput: NativeMetaActor): Promise<NativeMetaOperatorView> {
    const actor = await owner(actorInput), view = current && !changing && !repairRequired && !stopped ? await current.configuration(actor) : empty(); await owner(actor);
    return { ...view, ok: true, encryptionReady: Boolean(master), canEdit: Boolean(master) && !changing && !repairRequired && !stopped && startup().ready, repairRequired };
  }
  async function configure(actorInput: NativeMetaActor, raw: NativeMetaConfigurationInput): Promise<NativeMetaOperatorView> {
    const actor = await owner(actorInput), input = structuredClone(raw); if (!roots || !master || stopped || repairRequired || !startup().ready) fail("META_CONFIGURATION"); if (changing) fail("META_BUSY"); changing = true;
    let candidate = current, candidateInstagram = currentInstagram, lock: Awaited<ReturnType<typeof open>> | undefined, identity: Awaited<ReturnType<typeof lstat>> | undefined, lockMarker = "", created = false, attempted = false;
    try {
      workerAbort?.abort(); await batch;
      await assertNativeMetaPrivateDirectory(roots.base); await mkdir(roots.base, { recursive: true, mode: 0o700 }); await assertNativeMetaPrivateDirectory(roots.base);
      try { lock = await open(roots.configurationLock, "wx", 0o600); } catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") fail("META_BUSY"); throw error; }
      identity = await lock.stat(); lockMarker = JSON.stringify({ version: 1, purpose: "native-meta-configuration", pid: process.pid, nonce: randomUUID() }); await lock.writeFile(lockMarker); await lock.sync();
      const found = await discover();
      if (found.appId && found.appId !== input.application.appId || current && current.applicationId() !== input.application.appId) fail("META_CONFLICT", 409);
      if (!candidate) { const services = await construct(input.application.appId); candidate = services.pages; candidateInstagram = services.instagram; created = true; }
      if (!candidate || !candidateInstagram) fail("META_CONFIGURATION");
      await candidate.prepareConfigurationChange(); await candidateInstagram.prepareConfigurationChange(); await owner(actor); attempted = true; await candidate.configure(actor, input); current = candidate; currentInstagram = candidateInstagram;
    } catch (error) {
      if (created && candidate) { await candidate.close(); await candidateInstagram?.close(); if (attempted) {
        // A rejected write is not proof that rename did not commit. Only a
        // complete, authenticated empty app inventory permits a normal retry.
        let provenEmpty = false; try { provenEmpty = (await discover()).appId === null; } catch { /* Preserve ambiguity for controlled startup. */ }
        if (!provenEmpty) { repairRequired = true; options.log.warn("Native Meta setup may have committed. Controlled restart is required before it resumes."); }
      } }
      throw error;
    } finally {
      try { candidate?.finishConfigurationChange(); candidateInstagram?.finishConfigurationChange(); }
      finally {
        try { if (lock && roots) {
          await lock.close(); const actual = lstatSync(roots.configurationLock);
          if (!identity || !actual.isFile() || actual.isSymbolicLink() || actual.nlink !== 1 || actual.dev !== identity.dev || actual.ino !== identity.ino || actual.size > 2048 || readFileSync(roots.configurationLock, "utf8") !== lockMarker) { repairRequired = true; fail("META_STORAGE"); }
          await unlink(roots.configurationLock);
        } } catch { repairRequired = true; fail("META_STORAGE"); }
        finally { changing = false; }
      }
    }
    return configuration(actor);
  }
  async function maintain() {
    if (stopped || changing || repairRequired || batch || !current || !master) return batch;
    const service = current, instagram = currentInstagram; batch = (async () => {
      await service.runMaintenanceBatch({ limit: 10, budgetMs: 3000 }); await instagram?.runMaintenanceBatch({ limit: 10, budgetMs: 3000 });
      if (!startup().ready || changing || stopped) return; workerAbort = new AbortController();
      const timeout = setTimeout(() => workerAbort?.abort(), 18000);
      try { instagramTurn = !instagramTurn; await (instagramTurn && instagram ? instagram : service).runVerificationBatch({ limit: 1, signal: workerAbort.signal }); } finally { clearTimeout(timeout); workerAbort = null; }
    })().catch(() => { options.log.warn("Native Meta maintenance could not finish. Committed data was preserved."); }).finally(() => { batch = null; }); return batch;
  }
  return {
    service: () => !stopped && !repairRequired && !changing ? current : null,
    instagramService: () => !stopped && !repairRequired && !changing ? currentInstagram : null,
    // Privacy callbacks retain their own app-gate/signature authority when
    // provider reads are disabled. They never borrow workspace login authority.
    callbackService: () => !stopped ? current : null,
    configuration, configure, authorizePlatformOwner: authority.authorizePlatformOwner,
    async unconfiguredList(actorInput: NativeMetaActor): Promise<NativeFacebookPagesIndex> { const actor = Object.freeze(NativeMetaActorSchema.parse(actorInput)); if (!await authority.authorizeWorkspace(actor, "read")) fail("META_AUTHORITY", 403); const canManage = await authority.authorizeWorkspace(actor, "manage"), view = empty(); if (!await authority.authorizeWorkspace(actor, "read")) fail("META_AUTHORITY", 403); return { ok: true, tenant_id: actor.tenantId, canManage, readiness: view.readiness, apps: [], records: [], pendingAuthorizations: [] }; },
    async unconfiguredInstagramList(actorInput: NativeMetaActor): Promise<NativeInstagramIndex> { const actor = Object.freeze(NativeMetaActorSchema.parse(actorInput)); if (!await authority.authorizeWorkspace(actor, "read")) fail("META_AUTHORITY", 403); const canManage = await authority.authorizeWorkspace(actor, "manage"), view = empty(); if (!await authority.authorizeWorkspace(actor, "read")) fail("META_AUTHORITY", 403); return { ok: true, tenant_id: actor.tenantId, canManage, readiness: view.readiness, apps: [], records: [], pendingAuthorizations: [] }; },
    start() { if (stopped || timer) return; void maintain(); timer = setInterval(() => { void maintain(); }, 15000); timer.unref(); },
    async close() { stopped = true; if (timer) clearInterval(timer); timer = null; workerAbort?.abort(); await Promise.all([current?.close(), currentInstagram?.close()]); await batch; current = null; currentInstagram = null; master = null; },
  };
}
