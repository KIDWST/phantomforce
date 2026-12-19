import { createHash } from "node:crypto";
import { createMetricoolPublisherMcpClient, METRICOOL_PUBLISHER_CALLBACK_URI, type MetricoolPublisherMcpSession, type MetricoolPublisherTool } from "./metricool-publisher-client.js";
import { MetricoolPublisherStoreError, type MetricoolPublisherActor, type MetricoolPublisherStore } from "./metricool-publisher-store.js";
import { metricoolData } from "./metricool-analytics-data.js";
import { publisherDraftSchema, publisherResolvedDraftSchema, publisherBrands, publisherCapabilities, publisherArguments, publisherScheduledArguments, publisherPublicationReadbacks, publisherReceipt, assertPublisherReceiptPrivacy, validatePublisherDraft, PublisherDataError, type PublisherAsset, type PublisherNetwork } from "./metricool-publisher-data.js";
type Client = ReturnType<typeof createMetricoolPublisherMcpClient>;
export type PublisherMedia = { describe(actor: MetricoolPublisherActor, selection: { assetId: string; assetVersion: number }, authorize: () => Promise<boolean | void>): Promise<{ assetId: string; assetVersion: number; sha256: string; mimeType: string; sizeBytes: number; originalName: string; assertCurrent(): void }>; issue(input: { actor: MetricoolPublisherActor; authorizationId: string; authorizationDigest: string; network: PublisherNetwork; selection: { assetId: string; assetVersion: number; sha256: string }; expiresAt: number }): Promise<{ url: string; expiresAt: number }> };
const conflict = (): never => { throw new MetricoolPublisherStoreError("METRICOOL_CONFLICT", 409); };
const toolDigest = (tool: MetricoolPublisherTool) => createHash("sha256").update(JSON.stringify([tool.name, tool.inputSchema])).digest("hex");
export function createMetricoolPublisherService(options: { store: MetricoolPublisherStore; client?: Client; media: PublisherMedia; now?: () => number }) {
  const store = options.store, client = options.client || createMetricoolPublisherMcpClient(), media = options.media, now = options.now || Date.now;
  async function status(actor: MetricoolPublisherActor) {
    const value = await store.status(actor), c = value.connection, pending = !!value.pending && value.pending.expiresAt > now();
    return { connection: { version: value.version, state: pending ? "authorizing" : !c ? "disconnected" : c.tokenExpiresAt <= now() ? "attention" : c.selectedBrand && (c.capabilities as { supported?: boolean } | null)?.supported ? "ready" : "authorized", pending, brands: c?.brands || [], selectedBrand: c?.selectedBrand || null, accounts: c?.selectedBrand?.accounts || [], capabilities: c?.capabilities || publisherCapabilities(), quota: { used: null, limit: null } }, submissions: value.submissions, savedDrafts: value.savedDrafts };
  }
  async function start(actor: MetricoolPublisherActor, expectedVersion: number) {
    const beforeRequest = async () => { await store.assertVersion(actor, expectedVersion); };
    await beforeRequest(); const registered = await client.register({ redirectUri: METRICOOL_PUBLISHER_CALLBACK_URI, clientName: "PhantomForce reviewed ChicagoShots publishing", beforeRequest });
    const pending = await store.start(actor, { expectedVersion, oauth: { clientId: registered.clientId, redirectUri: METRICOOL_PUBLISHER_CALLBACK_URI } });
    return { connection: { version: pending.version }, ...client.authorization({ clientId: registered.clientId, redirectUri: registered.redirectUri, state: pending.state, codeChallenge: pending.codeChallenge }), state: pending.state, attemptId: pending.attemptId };
  }
  const unique = async (session: MetricoolPublisherMcpSession, semantic: "brands" | "schedule" | "scheduled") => { const matches = (await session.listTools()).filter(tool => tool.semantic === semantic); if (matches.length !== 1) throw new MetricoolPublisherStoreError("METRICOOL_TOOL_UNAVAILABLE"); return matches[0]!; };
  async function inventory(session: MetricoolPublisherMcpSession) {
    const brandsTool = await unique(session, "brands"), tools = (await session.listTools()).filter(tool => tool.semantic === "schedule"), schedule = tools.length === 1 ? tools[0] : undefined;
    const brands = publisherBrands(metricoolData(await session.callTool({ name: brandsTool.name, arguments: {} })));
    return { brands, capabilities: publisherCapabilities(schedule), schedule };
  }
  async function credentials(actor: MetricoolPublisherActor, expectedVersion: number, providerRead = false) {
    const operation = providerRead ? "providerRead" : "provider";
    let connection = await store.connection(actor, expectedVersion, operation);
    if (connection.tokens.expiresAt <= now() + 60000) { if (!connection.tokens.refreshToken) throw new MetricoolPublisherStoreError("METRICOOL_AUTH_REQUIRED"); const tokens = await client.refresh({ clientId: connection.oauth.clientId, refreshToken: connection.tokens.refreshToken, beforeRequest: () => store.assertConnection(actor, connection.lease, operation) }); connection = await store.refresh(actor, connection.lease, tokens, providerRead ? "providerRead" : "refresh"); }
    return connection;
  }
  async function accounts(actor: MetricoolPublisherActor, expectedVersion: number) { let connection = await credentials(actor, expectedVersion); const session = await client.connect({ accessToken: connection.tokens.accessToken, beforeRequest: () => store.assertConnection(actor, connection.lease) });
    try { const current = await inventory(session); connection = await store.setBrands(actor, connection.lease, current.brands, current.capabilities); } finally { session.close(); } return status(actor); }
  async function complete(actor: MetricoolPublisherActor, input: { attemptId: string; state: string; code: string }) { const attempt = await store.consume(actor, { attemptId: input.attemptId, state: input.state }); const tokens = await client.exchange({ ...attempt.oauth, code: input.code, codeVerifier: attempt.codeVerifier, beforeRequest: () => store.assertExchange(actor, attempt.lease) }); const installed = await store.install(actor, attempt.lease, tokens); return accounts(actor, installed.version); }
  async function select(actor: MetricoolPublisherActor, expectedVersion: number, brandId: string) { const connection = await credentials(actor, expectedVersion); await store.selectBrand(actor, connection.lease, brandId); return status(actor); }
  async function review(actor: MetricoolPublisherActor, expectedVersion: number, rawDraft: unknown, campaignId = "", projectLink: { projectId: string | null; clientContactId: string | null } = { projectId: null, clientContactId: null }) {
    const input = publisherDraftSchema.parse(structuredClone(rawDraft)); let connection = await credentials(actor, expectedVersion);
    const session = await client.connect({ accessToken: connection.tokens.accessToken, beforeRequest: () => store.assertConnection(actor, connection.lease) });
    try {
      const current = await inventory(session); connection = await store.setBrands(actor, connection.lease, current.brands, current.capabilities);
      if (!connection.selectedBrand || !current.schedule || !current.capabilities.supported) throw new PublisherDataError("Choose a verified brand with structured Metricool publishing support.");
      const descriptions: Array<Awaited<ReturnType<PublisherMedia["describe"]>>> = [];
      for (const selected of input.assets) descriptions.push(await media.describe(actor, selected, () => store.assertConnection(actor, connection.lease)));
      const assets = descriptions.map(({ originalName: title, assertCurrent: _guard, ...row }) => ({ ...row, title }));
      const draft = publisherResolvedDraftSchema.parse({ ...input, brandId: connection.selectedBrand.id, toolDigest: toolDigest(current.schedule), assets }); validatePublisherDraft(draft, now());
      for (const target of draft.targets) {
        if (!connection.selectedBrand.accounts.some(account => account.network === target.network && account.accountId === target.accountId)) conflict();
        publisherArguments(current.schedule, draft, target, target.mediaIds.map(() => "https://app.phantomforce.online/review-only-not-a-media-capability"));
      }
      const saved = await store.review(actor, connection.lease, draft, campaignId, () => descriptions.forEach(row => row.assertCurrent()), projectLink.projectId, projectLink.clientContactId);
      const { sessionId: _session, epoch: _epoch, ...publicReview } = saved.review;
      return { connection: { version: saved.version }, review: { ...publicReview, assets: draft.assets } };
    } finally { session.close(); }
  }
  async function schedule(actor: MetricoolPublisherActor, input: { expectedVersion: number; reviewId: string; digest: string; requestId: string }) {
    // Claim precedes every possible non-idempotent call. Exact lost-response retries only inspect it.
    const claimed = await store.claim(actor, input);
    if (claimed.replayed || !claimed.draft) return { ...await status(actor), submission: (await store.status(actor)).submissions.find(row => row.id === claimed.submission.id), replayed: true };
    const draft = claimed.draft;
    try {
      validatePublisherDraft(draft, now());
      let connection = await credentials(actor, claimed.version);
      const preflight = await client.connect({ accessToken: connection.tokens.accessToken, beforeRequest: () => store.assertConnection(actor, connection.lease) }); let scheduleTool: MetricoolPublisherTool;
      try { const current = await inventory(preflight); if (!current.schedule || toolDigest(current.schedule) !== draft.toolDigest) conflict(); scheduleTool = current.schedule!;
        const brand = current.brands.find(brand => brand.id === draft.brandId); if (!brand || draft.targets.some(target => !brand.accounts.some(account => account.network === target.network && account.accountId === target.accountId))) conflict();
      } finally { preflight.close(); }
      for (const target of draft.targets) {
        connection = await store.claimTarget(actor, claimed.submission.id, target.network);
        try {
          const verified: Array<Awaited<ReturnType<PublisherMedia["describe"]>>> = [];
          for (const id of target.mediaIds) { const selected = draft.assets.find(asset => asset.assetId === id)!; const current = await media.describe(actor, { assetId: selected.assetId, assetVersion: selected.assetVersion }, () => store.assertSubmission(actor, claimed.submission.id, target.network)); if (current.sha256 !== selected.sha256 || current.mimeType !== selected.mimeType || current.sizeBytes !== selected.sizeBytes) conflict(); verified.push(current); }
          const urls = [];
          for (const selected of verified) { const result = await media.issue({ actor, authorizationId: claimed.submission.id, authorizationDigest: claimed.submission.digest, network: target.network, selection: { assetId: selected.assetId, assetVersion: selected.assetVersion, sha256: selected.sha256 }, expiresAt: Date.parse(target.scheduledFor) + 86400000 }); urls.push(result.url); }
          const args = publisherArguments(scheduleTool!, draft, target, urls);
          const activeSession = await client.connect({ accessToken: connection.tokens.accessToken, beforeRequest: async () => { await store.assertConnection(actor, connection.lease); await store.assertSubmission(actor, claimed.submission.id, target.network); } });
          try { const currentInventory = await inventory(activeSession), currentBrand = currentInventory.brands.find(brand => brand.id === draft.brandId); if (!currentBrand?.accounts.some(account => account.network === target.network && account.accountId === target.accountId)) conflict(); const actualTool = currentInventory.schedule; if (!actualTool || toolDigest(actualTool) !== draft.toolDigest) conflict(); const result = publisherReceipt(metricoolData(await activeSession.callTool({ name: actualTool!.name, arguments: args }))); assertPublisherReceiptPrivacy(result, [...urls, connection.tokens.accessToken, connection.tokens.refreshToken || ""]); await store.outcome(actor, claimed.submission.id, target.network, result); }
          finally { activeSession.close(); }
        } catch { try { await store.outcome(actor, claimed.submission.id, target.network, null); } catch { /* Claimed residue is already Attention; never retry an unknown send. */ } break; }
      }
    } catch { /* Unattempted/claimed targets remain explicit Attention, without inferred provider success. */ }
    const value = await status(actor); return { ...value, submission: value.submissions.find(row => row.id === claimed.submission.id), replayed: false };
  }
  async function refreshPublications(actor: MetricoolPublisherActor, expectedVersion: number) {
    const connection = await credentials(actor, expectedVersion, true);
    if (!connection.selectedBrand) throw new MetricoolPublisherStoreError("METRICOOL_CONFLICT", 409);
    const before = await status(actor), observedAt = new Date(now()).toISOString();
    const session = await client.connect({ accessToken: connection.tokens.accessToken, beforeRequest: () => store.assertConnection(actor, connection.lease, "providerRead") });
    let updates: ReturnType<typeof publisherPublicationReadbacks>;
    try {
      const tool = await unique(session, "scheduled");
      const args = publisherScheduledArguments(tool, connection.selectedBrand.id, before.submissions, connection.selectedBrand.timezone || "UTC", now());
      const result = await session.callTool({ name: tool.name, arguments: args });
      updates = publisherPublicationReadbacks(metricoolData(result), before.submissions, observedAt);
    } finally { session.close(); }
    await store.applyPublicationReadbacks(actor, connection.lease, updates);
    return { ...await status(actor), readback: { observedAt, matchedTargets: updates.length } };
  }
  return { status, start, complete, accounts, select, review, schedule, refreshPublications, async cancel(actor: MetricoolPublisherActor, expectedVersion: number) { await store.cancel(actor, expectedVersion); return status(actor); }, async disconnect(actor: MetricoolPublisherActor, expectedVersion: number) { await store.disconnect(actor, { expectedVersion }); return status(actor); }, async deleteDraft(actor: MetricoolPublisherActor, input: { draftId: string; expectedRevision: number }) { const result = await store.deleteDraft(actor, input); return { connection: { version: result.version }, draftId: result.draftId, deleted: result.deleted }; }, async saveDraft(actor: MetricoolPublisherActor, input: { draftId: string; expectedRevision: number; draft: unknown }) { const saved = await store.saveDraft(actor, input); return { connection: { version: saved.version }, savedDraft: saved.savedDraft }; } };
}
