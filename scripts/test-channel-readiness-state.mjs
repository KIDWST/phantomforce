/** Pure state checks against current client-compatible synthetic metadata DTOs. */
import { summarizeChannels } from '../app/js/channel-readiness-state.js';
const LABELS = Object.freeze({ gmail: 'Gmail', youtube: 'YouTube', facebook: 'Facebook Pages', instagram: 'Instagram', tiktok: 'TikTok', x: 'X', linkedin: 'LinkedIn', pinterest: 'Pinterest' });
const GENERIC = ['tiktok', 'x', 'linkedin', 'pinterest'];
export async function runChannelReadinessStateChecks() {
  const { createChannelMetadataFixtures, CHANNEL_METADATA_SCENARIOS, CHANNEL_METADATA_DEFAULTS } = await import("./fixtures/channel-readiness-metadata.mjs");
  const ctx = { tenantId: CHANNEL_METADATA_DEFAULTS.tenantId, now: CHANNEL_METADATA_DEFAULTS.now };
  let checks = 0;
  const check = (condition, name) => { if (!condition) throw new Error("Channel readiness state check failed: " + name); checks++; };
  const by = (value, id) => value.providers.find(row => row.id === id);
  for (const scenario of CHANNEL_METADATA_SCENARIOS) {
    const fixtures = createChannelMetadataFixtures(scenario), before = JSON.stringify(fixtures), value = summarizeChannels(fixtures, ctx);
    check(value.providers.length === 8 && value.providers.every(row => row.metadata === "available"), scenario + " exact DTOs");
    check(JSON.stringify(fixtures) === before, scenario + " no input mutation");
    check(Object.isFrozen(value) && Object.isFrozen(by(value, "instagram").counts), scenario + " immutable summary");
    check(value.providers.every(row => LABELS[row.id] === row.label), scenario + " fixed provider catalog");
    const serialized = JSON.stringify(value);
    check(!/synthetic-mailbox|m18-synthetic-google|m18_synthetic|999000000000001|UCaaaaaaaa|displayName|recordId|tenant_id|sourceUrl|clientKey|appKey|address|body|authorizationUrl|grantedCapabilities|customerMessage/.test(serialized), scenario + " no private identifiers");
    check(GENERIC.every(id => by(value, id).operations.comments.coverage.not_supported === 1 && by(value, id).lastSuccessfulSyncAt === null), scenario + " no generic Inbox or inferred activity");
    if (scenario === "manager_empty") {
      check(value.providers.slice(0, 4).every(row => row.metadata === "available" && row.counts.visibleRecords === 0 && row.counts.savedVisible === 0 && row.counts.pendingKnown && !row.counts.workspaceTotalsKnown), "ready manager empty reports visible zero without global inventory proof");
      check(value.providers.every(row => row.lastSuccessfulSyncAt === null), "setup is not successful activity");
      check(GENERIC.every(id => by(value, id).counts.visibleRecords === 0), "generic catalog row is not an account");
    }
    if (scenario === "member_empty") {
      check(value.providers.slice(0, 4).every(row => row.counts.savedVisible === 0 && !row.counts.workspaceTotalsKnown && row.access.visibility === "accessible_only"), "member empty is only accessible view");
      check(by(value, "facebook").setup.reportedCanConnect && !by(value, "facebook").access.canStartConnection, "Meta app readiness is not membership action");
      check(value.providers.every(row => !row.access.canStartConnection), "member cannot start through setup flag");
      check(by(value, "youtube").setup.state === "unknown", "YouTube member gate is not platform setup evidence");
    }
    if (scenario === "healthy_attention") {
      check(["youtube", "facebook", "instagram"].every(id => { const counts = by(value, id).counts; return counts.savedVisible === 2 && counts.readableVisible === 1 && counts.attentionVisible === 1; }), "attention peer does not erase healthy account");
      check(by(value, "facebook").operations.reviews.readReadyVisible === 0 && by(value, "facebook").operations.reviews.coverage.historical_unavailable === 1, "historical review absence is not readiness");
      check(by(value, "facebook").operations.liveUpdates.readReadyVisible === 0, "unsubscribed is not ready");
      check(by(value, "facebook").syncPermittedVisible === 2 && by(value, "facebook").syncReadyVisible === null && by(value, "instagram").stagedVisible === null, "Meta permission does not fabricate readiness or staging");
      check(by(value, "youtube").operations.comments.coverage.partial === 1, "exhaustion cannot claim full channel history");
    }
    if (scenario === "limited") {
      check(by(value, "gmail").counts.readableVisible === 1 && !by(value, "gmail").access.canManage && by(value, "gmail").syncReadyVisible === 0, "delegated read is independent of management");
      check(by(value, "facebook").operations.comments.coverage.not_requested === 1 && by(value, "facebook").operations.analytics.readReadyVisible === 1, "requested features remain independent");
      check(by(value, "instagram").operations.media.coverage.not_requested === 1 && by(value, "instagram").operations.analytics.readReadyVisible === 1, "IG media off does not erase Insights");
      check(by(value, "tiktok").analyticsAuthorization === "not_authorized", "identity-only is not analytics permission");
    }
    if (scenario === "pending_reconnect") {
      check(value.providers.slice(0, 4).every(row => row.counts.savedVisible === 1 && row.counts.pendingVisible === 1 && row.counts.readableVisible === 1), "reconnect attempt is not another installed account");
      check(value.providers.slice(0, 4).every(row => row.counts.waitingVisible === 1 && row.counts.freshAuthorizationRequiredVisible === 0 && row.counts.recoveryRequiredVisible === 0), "live ordinary attempts can wait independently of accepted connection");
      check(by(value, "tiktok").counts.savedVisible === 1 && by(value, "tiktok").counts.pendingVisible === 1, "generic pending does not erase saved authorization");
      check(by(value, "tiktok").counts.waitingVisible === null, "generic boolean does not prove active waiting");
    }
    if (scenario === "comments_denied_metrics_available") {
      check(["facebook", "instagram"].every(id => by(value, id).operations.comments.readReadyVisible === 0 && by(value, id).operations.comments.coverage.unavailable === 1), "intent cannot restore denied comments");
      check(["facebook", "instagram"].every(id => by(value, id).operations.analytics.readReadyVisible === 1), "independent metrics stay available");
    }
    if (scenario === "expired_pending_reconnect") {
      check(["gmail", "youtube", "facebook"].every(id => by(value, id).counts.freshAuthorizationRequiredVisible === 1 && by(value, id).counts.waitingVisible === 0), "actual expired list entries require fresh authorization");
      check(by(value, "instagram").counts.pendingVisible === 0 && by(value, "instagram").counts.savedVisible === 1, "actual IG list omits expired attempts while preserving accepted record");
    }
    if (scenario === "fresh_authorization_required_reconnect") check(["facebook", "instagram"].every(id => by(value, id).counts.freshAuthorizationRequiredVisible === 1 && by(value, id).counts.waitingVisible === 0 && by(value, id).counts.readableVisible === 1), "actual selection-expiry flag overrides unexpired attempt TTL");
    if (scenario === "recovery_required_reconnect") check(value.providers.slice(0, 4).every(row => row.counts.recoveryRequiredVisible === 1 && row.counts.waitingVisible === 0 && row.counts.savedVisible === 1 && row.counts.readableVisible === 1), "actual interrupted installs preserve existing accepted records");
    if (scenario === "retiring_recovery_after_expiry") {
      const row = by(value, "youtube");
      check(row.counts.recoveryRequiredVisible === 1 && row.counts.freshAuthorizationRequiredVisible === 0 && row.counts.waitingVisible === 0, "actual accepted retirement metadata is recovery not fresh consent");
      check(row.counts.savedVisible === 1 && row.counts.readableVisible === 1 && row.lastSuccessfulSyncAt !== null, "accepted retirement does not erase cached coverage");
    }
  }
  const fixture = () => createChannelMetadataFixtures("healthy_attention");
  let input = fixture(); input.gmail.tenant_id = "other-workspace";
  let value = summarizeChannels(input, ctx);
  check(by(value, "gmail").metadata === "invalid" && by(value, "gmail").counts.savedVisible === null, "wrong tenant cannot become zero or ready");
  check(["youtube", "facebook", "instagram"].every(id => by(value, id).metadata === "available"), "source failure isolated");
  input = fixture(); input.instagram = null; value = summarizeChannels(input, ctx);
  check(by(value, "instagram").counts.readableVisible === null && by(value, "facebook").counts.readableVisible === 1, "missing source cannot erase peer or invent zero");
  input = fixture(); input.youtube.records[0].hasConnection = false; input.youtube.records[0].readReady = false; input.youtube.records[0].commentsReady = false; input.youtube.records[0].analyticsReady = false; input.youtube.records[0].syncReady = false;
  input.youtube.records[0].pendingAuthorization = { phase: "installing", expiresAt: new Date(ctx.now + 60000).toISOString(), needsRecovery: false }; value = summarizeChannels(input, ctx);
  check(by(value, "youtube").counts.savedVisible === 1 && by(value, "youtube").counts.pendingVisible === 1 && by(value, "youtube").counts.readableVisible === 0, "pending-only record does not become saved or readable");
  input = fixture(); input.facebook.records[0].features.comments = true; input.facebook.records[0].coverage.comments.state = "not_synced"; input.facebook.records[0].coverage.comments.committedAt = null;
  value = summarizeChannels(input, ctx); check(by(value, "facebook").operations.comments.readReadyVisible === 0, "intent plus no sync is not positive coverage");
  input = fixture(); input.facebook.records[0].coverage.reviews.state = "events_not_subscribed"; value = summarizeChannels(input, ctx);
  check(by(value, "facebook").operations.reviews.readReadyVisible === 0, "reviews require actual event readiness");
  input = fixture(); input.facebook.records[0].coverage.reviews.state = "events_ready"; input.facebook.records[0].coverage.reviews.eventsSince = new Date(ctx.now - 1000).toISOString();
  input.facebook.records[0].coverage.comments.committedAt = null; input.facebook.records[0].coverage.analytics.committedAt = null; value = summarizeChannels(input, ctx);
  check(by(value, "facebook").operations.reviews.readReadyVisible === 1 && by(value, "facebook").operations.reviews.coverageSince !== null && by(value, "facebook").lastSuccessfulSyncAt === null, "subscription readiness is not received review or sync");
  input = fixture(); input.gmail.mailboxes[0].cache.lastSyncedAt = new Date(ctx.now + 60000).toISOString(); value = summarizeChannels(input, ctx);
  check(by(value, "gmail").lastSuccessfulSyncAt === null, "future timestamp not successful receipt");
  input = fixture(); input.gmail.mailboxes[0].readReady = false; input.gmail.mailboxes[0].access.read = false; value = summarizeChannels(input, ctx);
  check(by(value, "gmail").lastSuccessfulSyncAt === null && by(value, "gmail").counts.savedVisible === 1, "unreadable saved metadata does not claim cached content");
  input = fixture(); input.gmail.readiness.state = "configuration_required"; input.gmail.readiness.canConnect = false; value = summarizeChannels(input, ctx);
  check(by(value, "gmail").setup.state === "configuration_required" && by(value, "gmail").counts.readableVisible === 1, "setup and existing readable cache remain separate");
  input = createChannelMetadataFixtures("manager_empty"); input.gmail.readiness.state = "configuration_required"; input.gmail.readiness.canConnect = false; input.facebook.readiness.state = "configuration_required"; input.facebook.readiness.canConnect = false; value = summarizeChannels(input, ctx);
  check(["gmail", "facebook"].every(id => by(value, id).counts.savedVisible === 0 && !by(value, id).counts.workspaceTotalsKnown && !by(value, id).counts.pendingKnown), "unconfigured empty fallback does not prove no saved accounts");
  input = fixture(); input.generic.social_connections.providers.find(row => row.provider === "tiktok").connectionUpdatedAt = "not a date, not a sync"; value = summarizeChannels(input, ctx);
  check(by(value, "tiktok").metadata === "available" && by(value, "tiktok").lastSuccessfulSyncAt === null, "connection update is never parsed as sync");
  check(by(value, "tiktok").setup.providerAppAvailable === true && by(value, "tiktok").setup.reportedCanConnect === null && by(value, "tiktok").access.canStartConnection === null, "generic app credentials do not prove callback start readiness");
  input = fixture(); input.generic.social_connections.providers.push({ ...input.generic.social_connections.providers.find(row => row.provider === "tiktok") }); value = summarizeChannels(input, ctx);
  check(by(value, "tiktok").metadata === "invalid" && by(value, "x").metadata === "available", "duplicate provider fails only exact source");
  input = fixture(); input.generic.social_connections.providers = input.generic.social_connections.providers.filter(row => row.provider !== "pinterest"); value = summarizeChannels(input, ctx);
  check(by(value, "pinterest").metadata === "unavailable" && by(value, "pinterest").counts.savedVisible === null, "missing provider is unknown not disconnected");
  input = fixture(); const canary = "PRIVATE-CANARY-DO-NOT-RETURN";
  for (const dto of [input.gmail, input.youtube, input.facebook, input.instagram, input.generic]) { dto.accessToken = canary; dto.error = canary; dto.body = canary; dto.userId = canary; }
  for (const row of [...input.gmail.mailboxes, ...input.youtube.records, ...input.facebook.records, ...input.instagram.records, ...input.generic.social_connections.providers]) { row.displayName = canary; row.address = canary; row.body = canary; row.sourceUrl = canary; row.customerMessage = canary; }
  value = summarizeChannels(input, ctx);
  check(!JSON.stringify(value).includes(canary), "unrelated secret or identity strings never copied");
  check(by(value, "facebook").operations.reactionSnapshots.coverage.not_reported === 2 && by(value, "instagram").operations.mediaLikeSnapshots.coverage.not_reported === 2, "metadata is not per-item count evidence");
  input = fixture(); input.youtube.records = Array(21).fill(input.youtube.records[0]); value = summarizeChannels(input, ctx);
  check(by(value, "youtube").metadata === "invalid" && by(value, "youtube").counts.savedVisible === null, "bounded input fails without fabricated truncation");
  input = fixture(); input.instagram.records[0].coverage.comments.state = "anything-provider-returned"; value = summarizeChannels(input, ctx);
  check(by(value, "instagram").metadata === "invalid" && !JSON.stringify(value).includes("anything-provider-returned"), "unknown enum is not displayed");
  input = createChannelMetadataFixtures("pending_reconnect");
  input.gmail.pendingAuthorization.expiresAt = new Date(ctx.now - 1).toISOString(); input.youtube.records[0].pendingAuthorization.expiresAt = new Date(ctx.now - 1).toISOString();
  for (const kind of ["facebook", "instagram"]) input[kind].pendingAuthorizations[0].expiresAt = ctx.now - 1;
  value = summarizeChannels(input, ctx);
  check(value.providers.slice(0, 4).every(row => row.counts.pendingVisible === 1 && row.counts.waitingVisible === 0 && row.counts.freshAuthorizationRequiredVisible === 1), "expired nonterminal attempts are never ordinary waiting");
  check(value.providers.slice(0, 4).every(row => row.counts.savedVisible === 1 && row.counts.readableVisible === 1 && row.lastSuccessfulSyncAt !== null), "expiry preserves independent accepted connection and committed sync");
  input = createChannelMetadataFixtures("pending_reconnect");
  for (const kind of ["facebook", "instagram"]) input[kind].pendingAuthorizations[0].requiresFreshAuthorization = true;
  value = summarizeChannels(input, ctx);
  check(["facebook", "instagram"].every(id => by(value, id).counts.waitingVisible === 0 && by(value, id).counts.freshAuthorizationRequiredVisible === 1), "expired selection evidence requires fresh authorization despite live attempt TTL");
  input = createChannelMetadataFixtures("pending_reconnect");
  for (const pending of [input.gmail.pendingAuthorization, input.youtube.records[0].pendingAuthorization, input.facebook.pendingAuthorizations[0], input.instagram.pendingAuthorizations[0]]) { pending.phase = "installing"; pending.needsRecovery = true; }
  value = summarizeChannels(input, ctx);
  check(value.providers.slice(0, 4).every(row => row.counts.waitingVisible === 0 && row.counts.recoveryRequiredVisible === 1 && row.counts.freshAuthorizationRequiredVisible === 0), "interrupted installs are recovery work rather than ordinary pending");
  check(value.providers.slice(0, 4).every(row => row.counts.savedVisible === 1 && row.counts.readableVisible === 1), "recovery state does not erase accepted reconnect source");
  input = createChannelMetadataFixtures("pending_reconnect"); input.youtube.records[0].pendingAuthorization.phase = "retiring"; input.youtube.records[0].pendingAuthorization.needsRecovery = true; input.youtube.records[0].pendingAuthorization.expiresAt = new Date(ctx.now - 86400000).toISOString();
  value = summarizeChannels(input, ctx);
  check(by(value, "youtube").counts.pendingVisible === 1 && by(value, "youtube").counts.recoveryRequiredVisible === 1 && by(value, "youtube").counts.freshAuthorizationRequiredVisible === 0 && by(value, "youtube").counts.waitingVisible === 0, "accepted YouTube retirement ignores expired original OAuth TTL");
  check(by(value, "youtube").counts.savedVisible === 1 && by(value, "youtube").counts.readableVisible === 1, "accepted retiring channel remains separate from cleanup status");
  input.youtube.records[0].pendingAuthorization.needsRecovery = false; value = summarizeChannels(input, ctx);
  check(by(value, "youtube").counts.pendingVisible === 1 && by(value, "youtube").counts.waitingVisible === 0 && by(value, "youtube").counts.freshAuthorizationRequiredVisible === 0, "active retirement is unfinished cleanup rather than sign-in wait");
  input = createChannelMetadataFixtures("pending_reconnect"); input.facebook.pendingAuthorizations[0].expiresAt = ctx.now - 1; input.facebook.pendingAuthorizations[0].needsRecovery = true; input.facebook.pendingAuthorizations[0].phase = "exchanging"; value = summarizeChannels(input, ctx);
  check(by(value, "facebook").counts.pendingVisible === 1 && by(value, "facebook").counts.waitingVisible === 0 && by(value, "facebook").counts.freshAuthorizationRequiredVisible === 1 && by(value, "facebook").counts.recoveryRequiredVisible === 1, "overlapping attention never double counts unfinished total");
  input = createChannelMetadataFixtures("pending_reconnect"); input.gmail.pendingAuthorization.expiresAt = ctx.now + 60000; value = summarizeChannels(input, ctx);
  check(by(value, "gmail").metadata === "invalid" && by(value, "gmail").counts.pendingVisible === null && by(value, "youtube").metadata === "available", "wrong native expiry type fails closed only its source");
  return { ok: true, checks, scenarios: CHANNEL_METADATA_SCENARIOS.length, syntheticOnly: true, networkRequests: 0, storageWrites: 0, productChanges: 0 };
}

console.log(JSON.stringify(await runChannelReadinessStateChecks()));
