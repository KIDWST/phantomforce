import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildChicagoShotsReplyDrafts } from "../src/phantom-ai/chicagoshots-studio.js";
import { createChicagoShotsInquiry, listChicagoShotsInquiries } from "../src/phantom-ai/chicagoshots-inquiry-store.js";
import { createChicagoShotsCampaign, listChicagoShotsCampaigns, recordChicagoShotsCampaignEmailProviderOutcome, updateChicagoShotsCampaignContactOutcome, updateChicagoShotsCampaignContacts, updateChicagoShotsCampaignDeliverable } from "../src/phantom-ai/chicagoshots-campaign-store.js";

const sampleFollowUps = Array.from({ length: 4 }, (_, index) => ({
  task_id: `synthetic-task-${index + 1}`,
  contact_id: `synthetic-contact-${index + 1}`,
  name: `Sample Contact ${index + 1}`,
  organization: `Sample Organization ${index + 1}`,
  role: "Athletics director",
  sport: "basketball",
  email: `contact-${index + 1}@example.test`,
  instagram: null,
  follow_up_number: 1,
  due_at: "2026-12-19T12:00:00.000Z",
  task_status: "open",
  sequence_status: "active",
  last_subject: "Basketball media coverage",
  priority_score: 50,
  priority_tier: "warm",
  pipeline_value: 0,
}));
const drafts = buildChicagoShotsReplyDrafts(sampleFollowUps, 3);
assert.equal(drafts.length, 3, "The studio should prepare a bounded reply draft queue.");
assert.ok(drafts.every((draft) => draft.status === "approval_required" && draft.external_send === false));
assert.ok(drafts.every((draft) => draft.body.includes("ChicagoShots") && draft.body.includes("Jordan West")));
assert.ok(drafts.every((draft) => draft.body.includes("https://chicagoshots.com/sports/") && draft.body.includes("Need game photo or video coverage? Check us out.")),
  "Outreach drafts should show the sports portfolio and use one direct coverage check.");
assert.ok(drafts.every((draft) => !/\b(?:we|I) (?:can|will|handle|provide)\b|deliverables|coverage option|map out the right coverage/iu.test(draft.body)),
  "Outreach drafts must not prescribe deliverables or promise work.");

const root = await mkdtemp(join(tmpdir(), "phantomforce-chicagoshots-inquiry-"));
const file = join(root, "inquiries.json");
try {
  const testDatabase = process.env.PHANTOMFORCE_CHICAGOSHOTS_TEST_DATABASE_URL;
  assert(testDatabase, "Run through the disposable PostgreSQL Studio test runner.");
  const database = new URL(testDatabase);
  assert.equal(database.protocol, "postgresql:");
  assert.ok(["127.0.0.1", "localhost"].includes(database.hostname));
  assert.equal(database.pathname, "/phantomforce_chicagoshots_crm_test");
  Object.assign(process.env, {
    NODE_ENV: "test",
    DATABASE_URL: testDatabase,
    PHANTOMFORCE_ACCESS_REPOSITORY: "",
    PHANTOMFORCE_AUTH_PROVIDER: "database",
    PHANTOMFORCE_ENABLE_DEMO_AUTH: "false",
    PHANTOMFORCE_SKIP_SERVER_DOTENV: "true",
    PHANTOMFORCE_ALLOW_UNSIGNED_SESSION_HEADER: "false",
    PHANTOMFORCE_SEED_DEV_IDENTITIES: "false",
    PHANTOMFORCE_SESSION_SECRET: randomUUID(),
    PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR: join(root, "social"),
    PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET: randomUUID() + randomUUID(),
    PHANTOMFORCE_LOCAL_ASSET_ROOT: join(root, "local-assets"),
    PHANTOMFORCE_CHICAGOSHOTS_INQUIRY_FILE: join(root, "route-inquiries.json"),
    PHANTOMFORCE_CHICAGOSHOTS_CAMPAIGN_FILE: join(root, "route-campaigns.json"),
    PHANTOMFORCE_WORKSPACE_APPROVAL_DIR: join(root, "approvals"),
    PHANTOMFORCE_CONTENT_ASSET_DIR: join(root, "assets"),
    PHANTOMFORCE_CONTENT_PUBLICATION_DIR: join(root, "publications"),
    PHANTOMFORCE_SERVER_LISTEN: "false",
    PHANTOMFORCE_SERVER_LOGGER: "false",
  });

  const campaignFile = join(root, "campaigns.json");
  const seededCampaigns = await listChicagoShotsCampaigns(campaignFile);
  assert.equal(seededCampaigns.length, 3, "The Studio should seed the user-provided wedding, conference, and podcast growth campaigns.");
  const started = await updateChicagoShotsCampaignDeliverable({
    campaignId: "wedding-2026-09-26",
    deliverableId: "shot-map",
    status: "in_progress",
    actor: "test-operator",
    root: campaignFile,
  });
  assert.equal(started.changed, true);
  assert.equal(started.deliverable.status, "in_progress");
  assert.equal(started.campaign.history[0]?.actor, "test-operator");
  const sportsCampaign = await createChicagoShotsCampaign({
    name: "Fall Athlete Recruitment Engine",
    template: "sports",
    dateLabel: "Fall 2026",
    targetOutcome: "Turn game-day coverage into athlete inquiries and sponsor conversations.",
    actor: "test-operator",
    root: campaignFile,
  });
  assert.equal(sportsCampaign.serviceLine, "Sports + athletes");
  assert.equal(sportsCampaign.deliverables.length, 6);
  assert.ok(sportsCampaign.attributionTag.startsWith("cs-fall-athlete-recruitment-engine-"));
  assert.match(sportsCampaign.attributionTag, /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u,
    "Generated campaign tags fit the live ChicagoShots website analytics token format.");
  assert.ok(sportsCampaign.channels.includes("TikTok"));
  const outreachCampaign = await createChicagoShotsCampaign({
    name: "2027 school athletics outreach",
    template: "outreach",
    targetOutcome: "Find school programs with a recurring need for sports media coverage.",
    attributionTag: "cs-athletics-outreach-2027",
    actor: "test-operator",
    root: campaignFile,
  });
  assert.equal(outreachCampaign.serviceLine, "Athletics buyer outreach");
  assert.deepEqual(outreachCampaign.channels, ["Email"]);
  assert.deepEqual(outreachCampaign.deliverables.map(row => row.name), [
    "Verify school athletics contacts",
    "Share sports portfolio",
    "Record buyer responses",
    "Confirm recurring need and buying path",
    "Track qualified inquiries",
  ]);
  const linkedBuyers = await updateChicagoShotsCampaignContacts({
    campaignId: outreachCampaign.id,
    expectedContactIds: [],
    contactIds: ["crm-school-1", "crm-school-2"],
    actor: "test-operator",
    root: campaignFile,
  });
  assert.deepEqual(linkedBuyers.campaign.contactIds, ["crm-school-1", "crm-school-2"]);
  assert.deepEqual(linkedBuyers.campaign.contactLinkHistory?.[0]?.toContactIds, ["crm-school-1", "crm-school-2"]);
  const markedDraft = await updateChicagoShotsCampaignContactOutcome({
    campaignId: outreachCampaign.id, contactId: "crm-school-1", expectedStatus: null, status: "draft_ready", actor: "test-operator", root: campaignFile,
  });
  assert.equal(markedDraft.campaign.contactOutcomes?.[0]?.status, "draft_ready");
  assert.equal(markedDraft.campaign.contactOutcomeHistory?.[0]?.from, null);
  assert.equal(markedDraft.campaign.contactOutcomeHistory?.[0]?.to, "draft_ready");
  const markedSent = await updateChicagoShotsCampaignContactOutcome({
    campaignId: outreachCampaign.id, contactId: "crm-school-1", expectedStatus: "draft_ready", status: "sent", actor: "test-operator", root: campaignFile,
  });
  assert.equal(markedSent.campaign.contactOutcomes?.[0]?.status, "sent");
  await assert.rejects(
    () => updateChicagoShotsCampaignContactOutcome({
      campaignId: outreachCampaign.id, contactId: "crm-school-1", expectedStatus: "draft_ready", status: "replied", actor: "test-operator", root: campaignFile,
    }),
    /status changed/u,
  );
  const providerDelivered = await recordChicagoShotsCampaignEmailProviderOutcome({
    contactId: "crm-school-1", eventId: "evt-school-delivered-1", eventType: "delivered", actor: "provider:gmail", root: campaignFile,
  });
  assert.equal(providerDelivered.state, "synchronized");
  assert.equal(providerDelivered.campaign?.contactOutcomes?.find(row => row.contactId === "crm-school-1")?.status, "sent");
  assert.equal(providerDelivered.campaign?.contactOutcomes?.find(row => row.contactId === "crm-school-1")?.source, "verified_email_event");
  const providerDeliveredReplay = await recordChicagoShotsCampaignEmailProviderOutcome({
    contactId: "crm-school-1", eventId: "evt-school-delivered-1", eventType: "delivered", actor: "provider:gmail", root: campaignFile,
  });
  assert.equal(providerDeliveredReplay.state, "already_recorded", "A provider event replay must not duplicate a campaign outcome.");
  const providerReply = await recordChicagoShotsCampaignEmailProviderOutcome({
    contactId: "crm-school-1", eventId: "evt-school-reply-1", eventType: "replied", actor: "provider:gmail", root: campaignFile,
  });
  assert.equal(providerReply.state, "synchronized");
  assert.equal(providerReply.campaign?.contactOutcomes?.find(row => row.contactId === "crm-school-1")?.status, "replied");
  const lateDelivery = await recordChicagoShotsCampaignEmailProviderOutcome({
    contactId: "crm-school-1", eventId: "evt-school-late-delivery", eventType: "delivered", actor: "provider:gmail", root: campaignFile,
  });
  assert.equal(lateDelivery.state, "newer_outcome_preserved", "A delivery event cannot downgrade a verified reply.");
  const ownerQualified = await updateChicagoShotsCampaignContactOutcome({
    campaignId: outreachCampaign.id, contactId: "crm-school-1", expectedStatus: "replied", status: "qualified", actor: "test-operator", root: campaignFile,
  });
  assert.equal(ownerQualified.campaign.contactOutcomes?.find(row => row.contactId === "crm-school-1")?.source, "owner");
  const providerAfterQualification = await recordChicagoShotsCampaignEmailProviderOutcome({
    contactId: "crm-school-1", eventId: "evt-school-after-qualification", eventType: "replied", actor: "provider:gmail", root: campaignFile,
  });
  assert.equal(providerAfterQualification.state, "owner_status_preserved", "Provider events cannot overwrite an owner qualification.");
  const providerBounce = await recordChicagoShotsCampaignEmailProviderOutcome({
    contactId: "crm-school-2", eventId: "evt-school-bounce-1", eventType: "bounced", actor: "provider:gmail", root: campaignFile,
  });
  assert.equal(providerBounce.state, "synchronized");
  assert.equal(providerBounce.campaign?.contactOutcomes?.find(row => row.contactId === "crm-school-2")?.status, "bounced");
  await assert.rejects(
    () => updateChicagoShotsCampaignContactOutcome({
      campaignId: outreachCampaign.id, contactId: "crm-school-3", expectedStatus: null, status: "replied", actor: "test-operator", root: campaignFile,
    }),
    /Link this ChicagoShots CRM contact/u,
  );
  await assert.rejects(
    () => updateChicagoShotsCampaignContactOutcome({
      campaignId: "wedding-2026-09-26", contactId: "crm-school-1", expectedStatus: null, status: "replied", actor: "test-operator", root: campaignFile,
    }),
    /Starter templates/u,
  );
  await assert.rejects(
    () => updateChicagoShotsCampaignContacts({
      campaignId: outreachCampaign.id,
      expectedContactIds: [],
      contactIds: ["crm-school-3"],
      actor: "test-operator",
      root: campaignFile,
    }),
    /contacts changed/u,
  );
  const unlinkedBuyers = await updateChicagoShotsCampaignContacts({
    campaignId: outreachCampaign.id,
    expectedContactIds: ["crm-school-1", "crm-school-2"],
    contactIds: [],
    actor: "test-operator",
    root: campaignFile,
  });
  assert.deepEqual(unlinkedBuyers.campaign.contactIds, []);
  await assert.rejects(
    () => updateChicagoShotsCampaignContacts({
      campaignId: "wedding-2026-09-26",
      expectedContactIds: [],
      contactIds: [],
      actor: "test-operator",
      root: campaignFile,
    }),
    /Starter templates cannot be linked/u,
  );
  const longNameCampaign = await createChicagoShotsCampaign({
    name: "A".repeat(120), template: "custom", targetOutcome: "Keep generated tracking links within the site limit.",
    actor: "test-operator", root: campaignFile,
  });
  assert.match(longNameCampaign.attributionTag, /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u,
    "Long names generate a website-trackable campaign tag without truncating a user-provided tag.");
  assert.equal((await listChicagoShotsCampaigns(campaignFile)).length, 6, "Reusable production and buyer-outreach plans persist beside the seeded engines.");
  const linkedCampaign = await createChicagoShotsCampaign({
    name: "Fox Valley winter basketball introduction",
    template: "sports",
    targetOutcome: "Connect the existing outreach link to future inquiries and completed work.",
    attributionTag: "fvpd-winter-basketball",
    actor: "test-operator",
    root: campaignFile,
  });
  assert.equal(linkedCampaign.attributionTag, "fvpd-winter-basketball", "An existing UTM campaign value is preserved exactly for attribution joins.");
  await assert.rejects(
    () => createChicagoShotsCampaign({
      name: "Duplicate attribution campaign",
      template: "sports",
      targetOutcome: "This must not reuse an existing campaign attribution tag.",
      attributionTag: "fvpd-winter-basketball",
      actor: "test-operator",
      root: campaignFile,
    }),
    /already linked to another campaign/u,
  );
  await assert.rejects(
    () => createChicagoShotsCampaign({
      name: "Invalid attribution campaign",
      template: "sports",
      targetOutcome: "This campaign tag contains a forbidden control character.",
      attributionTag: "invalid\u0000tag",
      actor: "test-operator",
      root: campaignFile,
    }),
    /180 characters or less/u,
  );
  await assert.rejects(
    () => createChicagoShotsCampaign({
      name: "Overlong attribution campaign",
      template: "sports",
      targetOutcome: "An overlong source tag must not be silently truncated.",
      attributionTag: "a".repeat(181),
      actor: "test-operator",
      root: campaignFile,
    }),
    /180 characters or less/u,
  );
  assert.equal((await listChicagoShotsCampaigns(campaignFile)).length, 7, "An exact-link campaign is persisted once beside existing engines.");
  const businessDiscoveryCampaign = await createChicagoShotsCampaign({
    name: "BUILT Human Performance buyer discovery",
    template: "business_discovery",
    targetOutcome: "Validate a recurring membership growth need and its buyer-confirmed baseline.",
    attributionTag: "built-growth-validation-20261224",
    actor: "test-operator",
    root: campaignFile,
  });
  assert.equal(businessDiscoveryCampaign.serviceLine, "Business buyer discovery");
  assert.deepEqual(businessDiscoveryCampaign.channels, ["Email", "Website"]);
  assert.deepEqual(businessDiscoveryCampaign.deliverables.map(row => row.name), [
    "Verify business and decision-maker",
    "Share relevant ChicagoShots work",
    "Record buyer-stated need and baseline",
    "Confirm buying route, workaround, and timing",
    "Track inquiry and next step",
  ]);
  await updateChicagoShotsCampaignContacts({
    campaignId: businessDiscoveryCampaign.id, expectedContactIds: [], contactIds: ["crm-built-buyer-1"], actor: "test-operator", root: campaignFile,
  });
  const businessBuyerReply = await recordChicagoShotsCampaignEmailProviderOutcome({
    contactId: "crm-built-buyer-1", eventId: "evt-built-buyer-reply-1", eventType: "replied", actor: "provider:gmail", root: campaignFile,
  });
  assert.equal(businessBuyerReply.state, "synchronized");
  assert.equal(businessBuyerReply.campaign?.serviceLine, "Business buyer discovery");
  assert.equal(businessBuyerReply.campaign?.contactOutcomes?.find(row => row.contactId === "crm-built-buyer-1")?.status, "replied");
  assert.equal(businessBuyerReply.campaign?.contactOutcomes?.find(row => row.contactId === "crm-built-buyer-1")?.source, "verified_email_event");
  await updateChicagoShotsCampaignContacts({
    campaignId: outreachCampaign.id, expectedContactIds: [], contactIds: ["crm-school-1"], actor: "test-operator", root: campaignFile,
  });
  const duplicateOutreachCampaign = await createChicagoShotsCampaign({
    name: "Duplicate athletics outreach link", template: "outreach", targetOutcome: "Confirm ambiguous buyer links are skipped.",
    actor: "test-operator", root: campaignFile,
  });
  await updateChicagoShotsCampaignContacts({
    campaignId: duplicateOutreachCampaign.id, expectedContactIds: [], contactIds: ["crm-school-1"], actor: "test-operator", root: campaignFile,
  });
  const ambiguousProviderEvent = await recordChicagoShotsCampaignEmailProviderOutcome({
    contactId: "crm-school-1", eventId: "evt-school-ambiguous", eventType: "replied", actor: "provider:gmail", root: campaignFile,
  });
  assert.equal(ambiguousProviderEvent.state, "ambiguous", "A contact linked to multiple outreach plans must not be attributed automatically.");
  assert.equal(ambiguousProviderEvent.changed, false);
  await assert.rejects(
    () => updateChicagoShotsCampaignDeliverable({
      campaignId: "wedding-2026-09-26",
      deliverableId: "shot-map",
      status: "approved",
      actor: "test-operator",
      root: campaignFile,
    }),
    /Approval and published states must come from/u,
  );

  const first = await createChicagoShotsInquiry({
    idempotencyKey: "test-inquiry-123456",
    name: "Taylor Example",
    email: "taylor@example.com",
    projectType: "Conference or event",
    eventDate: "2026-10-15",
    location: "Chicago",
    message: "We need conference coverage and social cutdowns.",
    attribution: {
      campaignId: "physician-conference-2026-10",
      campaignTag: "cs-physician-conference-2026-10",
      utmSource: "linkedin",
      utmMedium: "organic-social",
      utmCampaign: "cs-physician-conference-2026-10",
      landingUrl: "https://chicagoshots.com/conferences?secret=must-not-persist#contact",
      referrerUrl: "https://www.linkedin.com/feed/?tracking=must-not-persist",
    },
    root: file,
  });
  assert.equal(first.created, true);
  assert.equal(first.inquiry.responseDraft.externalSent, false);
  assert.equal(first.inquiry.attribution.campaignId, "physician-conference-2026-10");
  assert.equal(first.inquiry.attribution.landingUrl, "https://chicagoshots.com/conferences");
  assert.equal(first.inquiry.attribution.referrerUrl, "https://www.linkedin.com/feed/");
  const repeated = await createChicagoShotsInquiry({
    idempotencyKey: "test-inquiry-123456",
    name: "Taylor Example",
    email: "taylor@example.com",
    projectType: "Conference or event",
    message: "Repeated request should be idempotent.",
    root: file,
  });
  assert.equal(repeated.created, false);
  assert.equal((await listChicagoShotsInquiries(10, file)).length, 1);

  const { app } = await import("../src/index.js");
  const { prisma } = await import("../src/access/prisma-runtime.js");
  const { syncPlanCatalog, assignOrgPlan } = await import("../src/access/entitlements.js");
  const { mintDatabaseSessionToken } = await import("../src/access/session.js");
  const { DB_SESSION_PREFIX } = await import("../src/access/user-accounts.js");
  assert(prisma, "The isolated Studio test database must be configured.");
  assert.equal(await prisma.user.count(), 0, "The disposable Studio test database must be empty before fixtures are created.");
  assert.equal(await prisma.authSession.count(), 0, "The disposable Studio test database must contain no existing sessions.");
  const tenantId = "client-chicagoshots";
  await prisma.org.upsert({ where: { id: tenantId }, create: { id: tenantId, name: "ChicagoShots Studio fixture" }, update: { name: "ChicagoShots Studio fixture" } });
  await syncPlanCatalog();
  const plan = await assignOrgPlan({ orgId: tenantId, planKey: "professional", status: "active" });
  assert(plan.ok, "The isolated ChicagoShots workspace needs an active test plan.");
  const owner = await prisma.user.create({
    data: {
      email: `chicagoshots-studio-${randomUUID()}@example.test`,
      name: "Studio Test Owner",
      activeOrgId: tenantId,
      memberships: { create: { orgId: tenantId, role: "owner" } },
    },
  });
  const schoolContact = await prisma.contact.create({
    data: {
      orgId: tenantId,
      name: "Riley Example",
      email: "private-school-contact@example.test",
      phone: "555-0100",
      organization: "Example High School Athletics",
      status: "new",
      type: "prospect",
      notes: "Private test note must not be returned.",
      crmStage: "Prospect",
    },
  });
  const businessContact = await prisma.contact.create({
    data: {
      orgId: tenantId,
      name: "Shane Gomez",
      email: "shane@builthumanperformance.example.test",
      organization: "BUILT Human Performance",
      status: "new",
      type: "prospect",
      crmStage: "Prospect",
    },
  });
  await prisma.org.upsert({ where: { id: "other-school-tenant" }, create: { id: "other-school-tenant", name: "Other School Tenant" }, update: {} });
  const foreignSchoolContact = await prisma.contact.create({
    data: { orgId: "other-school-tenant", name: "Foreign School Contact", organization: "Other District" },
  });
  const authSession = await prisma.authSession.create({
    data: { userId: owner.id, activeOrgId: tenantId, expiresAt: new Date(Date.now() + 60_000) },
  });
  const bearer = mintDatabaseSessionToken(`${DB_SESSION_PREFIX}${authSession.id}`);
  assert(bearer, "The test owner needs a database-backed session token.");
  const token = bearer.token;
  try {
    const publicInquiry = await app.inject({
      method: "POST",
      url: "/api/public/chicagoshots/inquiries",
      headers: { "Content-Type": "application/json", Origin: "https://chicagoshots.com" },
      payload: JSON.stringify({
        idempotency_key: "public-inquiry-123456",
        name: "Morgan Example",
        email: "morgan@example.com",
        project_type: "Wedding or milestone",
        event_date: "2026-09-26",
        location: "Chicago",
        message: "We need a wedding film and a short social teaser.",
        campaign_tag: "cs-wedding-2026-09-26",
        utm_source: "instagram",
        utm_medium: "organic-social",
        utm_campaign: "cs-wedding-2026-09-26",
        landing_url: "https://chicagoshots.com/?private=removed#contact",
        referrer_url: "https://www.instagram.com/?tracking=removed",
        started_at: Date.now() - 2_000,
      }),
    });
    assert.equal(publicInquiry.statusCode, 201);
    assert.equal(publicInquiry.headers["access-control-allow-origin"], "https://chicagoshots.com");

    const sessionCheck = await app.inject({ method: "GET", url: "/session", headers: { Authorization: `Bearer ${token}` } });
    assert.equal(sessionCheck.statusCode, 200, "The owner must authenticate through the database-backed session resolver.");
    const studio = await app.inject({
      method: "GET",
      url: "/phantom-ai/ops/chicagoshots/studio?limit=5",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(studio.statusCode, 200);
    const studioBody = JSON.parse(studio.payload) as { inquiries: { total: number }; campaigns: Array<{ id: string; outcomes: { inquiries_total: number; assets_total: number } }>; safety: { external_send: boolean; campaign_updates_are_internal: boolean } };
    assert.equal(studioBody.inquiries.total, 1);
    assert.equal(studioBody.campaigns.length, 3);
    assert.equal(studioBody.campaigns.find((campaign) => campaign.id === "wedding-2026-09-26")?.outcomes.inquiries_total, 1);
    assert.equal(studioBody.safety.external_send, false);
    assert.equal(studioBody.safety.campaign_updates_are_internal, true);
    assert.equal(Object.hasOwn(studioBody, "crm"), false, "Studio does not return prospect CRM records from another workflow.");
    assert.equal(Object.hasOwn(studioBody, "response_drafts"), false, "Studio does not surface generated outreach drafts.");

    const campaignTag = "Founder.authority Q4/2026#1";
    const campaignCreate = await app.inject({
      method: "POST",
      url: "/phantom-ai/ops/chicagoshots/campaigns",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      payload: JSON.stringify({
        name: "Chicago Founder Authority Series",
        template: "brand",
        date_label: "Q4 2026",
        target_outcome: "Generate qualified founder interviews and measurable business inquiries.",
        attribution_tag: campaignTag,
        channels: ["LinkedIn", "YouTube"],
      }),
    });
    assert.equal(campaignCreate.statusCode, 201);
    const campaignCreateBody = JSON.parse(campaignCreate.payload) as { campaign: { id: string; serviceLine: string; channels: string[]; deliverables: unknown[]; attributionTag: string }; external_send: boolean; external_publish: boolean; approval_bypassed: boolean };
    assert.equal(campaignCreateBody.campaign.serviceLine, "Brand + business content");
    assert.deepEqual(campaignCreateBody.campaign.channels, ["LinkedIn", "YouTube"]);
    assert.equal(campaignCreateBody.campaign.deliverables.length, 6);
    assert.equal(campaignCreateBody.campaign.attributionTag, campaignTag);
    assert.equal(campaignCreateBody.external_send, false);
    assert.equal(campaignCreateBody.external_publish, false);
    assert.equal(campaignCreateBody.approval_bypassed, false);

    const contactOptionsResponse = await app.inject({
      method: "GET",
      url: "/phantom-ai/ops/chicagoshots/campaign-contact-options",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(contactOptionsResponse.statusCode, 200);
    const contactOptionsBody = JSON.parse(contactOptionsResponse.payload) as { tenant_id: string; contacts: Array<Record<string, unknown>> };
    assert.equal(contactOptionsBody.tenant_id, tenantId);
    const schoolOption = contactOptionsBody.contacts.find((contact) => contact.id === schoolContact.id);
    assert.equal(schoolOption?.name, "Riley Example");
    assert.equal(schoolOption?.organization, "Example High School Athletics");
    assert.equal(Object.hasOwn(schoolOption || {}, "email"), false, "Campaign contact options do not return CRM email addresses.");
    assert.equal(Object.hasOwn(schoolOption || {}, "phone"), false, "Campaign contact options do not return CRM phone numbers.");
    assert.equal(Object.hasOwn(schoolOption || {}, "notes"), false, "Campaign contact options do not return private CRM notes.");

    const missingBuyerContactResponse = await app.inject({
      method: "POST",
      url: "/phantom-ai/ops/chicagoshots/campaigns",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      payload: JSON.stringify({
        name: "Unlinked outreach should be blocked",
        template: "outreach",
        target_outcome: "Find school programs with a recurring need for sports media coverage.",
        attribution_tag: "cs-unlinked-school-outreach-2027",
      }),
    });
    assert.equal(missingBuyerContactResponse.statusCode, 400, "Buyer outreach cannot be saved before its CRM contacts are linked.");
    const athleticsCampaignResponse = await app.inject({
      method: "POST",
      url: "/phantom-ai/ops/chicagoshots/campaigns",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      payload: JSON.stringify({
        name: "2027 school buyer outreach",
        template: "outreach",
        target_outcome: "Find school programs with a recurring need for sports media coverage.",
        attribution_tag: "cs-school-buyer-outreach-2027",
        contact_ids: [schoolContact.id],
      }),
    });
    assert.equal(athleticsCampaignResponse.statusCode, 201);
    const athleticsCampaign = JSON.parse(athleticsCampaignResponse.payload) as { campaign: { id: string; serviceLine: string; contactIds?: string[] } };
    assert.equal(athleticsCampaign.campaign.serviceLine, "Athletics buyer outreach");
    assert.deepEqual(athleticsCampaign.campaign.contactIds, [schoolContact.id], "The CRM contact is linked in the same save that creates the tracked outreach plan.");
    const saveContacts = (contactIds: string[], expectedContactIds: string[]) => app.inject({
      method: "PATCH",
      url: `/phantom-ai/ops/chicagoshots/campaigns/${encodeURIComponent(athleticsCampaign.campaign.id)}/contacts`,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      payload: JSON.stringify({ contact_ids: contactIds, expected_contact_ids: expectedContactIds }),
    });
    const linkedContactResponse = await saveContacts([schoolContact.id], [schoolContact.id]);
    assert.equal(linkedContactResponse.statusCode, 200);
    const linkedContactBody = JSON.parse(linkedContactResponse.payload) as { campaign: { contactIds?: string[] }; changed: boolean };
    assert.deepEqual(linkedContactBody.campaign.contactIds, [schoolContact.id]);
    assert.equal(linkedContactBody.changed, false);
    const saveBuyerOutcome = (contactId: string, status: string, expectedStatus: string | null) => app.inject({
      method: "PATCH",
      url: `/phantom-ai/ops/chicagoshots/campaigns/${encodeURIComponent(athleticsCampaign.campaign.id)}/contacts/${encodeURIComponent(contactId)}/outcome`,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      payload: JSON.stringify({ status, expected_status: expectedStatus }),
    });
    const markedBuyerSent = await saveBuyerOutcome(schoolContact.id, "sent", null);
    assert.equal(markedBuyerSent.statusCode, 200);
    const markedBuyerSentBody = JSON.parse(markedBuyerSent.payload) as { campaign: { contactOutcomes?: Array<{ contactId: string; status: string }> }; changed: boolean; external_send: boolean };
    assert.deepEqual(markedBuyerSentBody.campaign.contactOutcomes?.map(({ contactId, status }) => ({ contactId, status })), [{ contactId: schoolContact.id, status: "sent" }]);
    assert.equal(markedBuyerSentBody.changed, true);
    assert.equal(markedBuyerSentBody.external_send, false, "Recording a status never sends an email.");
    assert.equal((await saveBuyerOutcome(schoolContact.id, "replied", null)).statusCode, 409, "A stale status write cannot skip over a more recent update.");
    assert.equal((await saveBuyerOutcome(foreignSchoolContact.id, "replied", null)).statusCode, 400, "A CRM contact from another tenant cannot receive an outreach status.");
    assert.equal((await saveBuyerOutcome(schoolContact.id, "paid_project", "sent")).statusCode, 400, "Paid outcomes cannot be self-reported through the outreach status picker.");
    const crossTenantContact = await saveContacts([foreignSchoolContact.id], [schoolContact.id]);
    assert.equal(crossTenantContact.statusCode, 400, "Contacts from another tenant cannot be linked to a ChicagoShots campaign.");
    const staleContactWrite = await saveContacts([], []);
    assert.equal(staleContactWrite.statusCode, 409, "A stale CRM contact form cannot silently overwrite a newer link.");

    const lateBusinessCampaignTag = "cs-built-business-discovery-2027";
    const latePlanInquiry = await app.inject({
      method: "POST",
      url: "/api/public/chicagoshots/inquiries",
      headers: { "Content-Type": "application/json", Origin: "https://chicagoshots.com" },
      payload: JSON.stringify({
        idempotency_key: "late-business-campaign-inquiry-123",
        name: "Morgan Example",
        email: "morgan@example.com",
        project_type: "Business marketing",
        location: "Naperville",
        message: "I would like to talk about recurring marketing support.",
        campaign_tag: lateBusinessCampaignTag,
        utm_source: "email",
        utm_medium: "outreach",
        utm_campaign: lateBusinessCampaignTag,
        landing_url: `https://chicagoshots.com/?pf_campaign=${encodeURIComponent(lateBusinessCampaignTag)}&utm_campaign=${encodeURIComponent(lateBusinessCampaignTag)}#contact`,
        started_at: Date.now() - 2_000,
      }),
    });
    assert.equal(latePlanInquiry.statusCode, 201);
    const latePlanInquiryId = (JSON.parse(latePlanInquiry.payload) as { inquiry_id: string }).inquiry_id;

    const businessDiscoveryResponse = await app.inject({
      method: "POST",
      url: "/phantom-ai/ops/chicagoshots/campaigns",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      payload: JSON.stringify({
        name: "BUILT Human Performance buyer discovery",
        template: "business_discovery",
        target_outcome: "Validate a recurring membership growth need and its buyer-confirmed baseline.",
        attribution_tag: lateBusinessCampaignTag,
        contact_ids: [businessContact.id],
      }),
    });
    assert.equal(businessDiscoveryResponse.statusCode, 201);
    const businessDiscovery = JSON.parse(businessDiscoveryResponse.payload) as { campaign: { id: string; serviceLine: string; channels: string[]; deliverables: Array<{ name: string }>; contactIds?: string[] } };
    assert.equal(businessDiscovery.campaign.serviceLine, "Business buyer discovery");
    assert.deepEqual(businessDiscovery.campaign.channels, ["Email", "Website"]);
    assert.deepEqual(businessDiscovery.campaign.contactIds, [businessContact.id], "Commercial buyer contacts are saved with their campaign before tracking begins.");
    const linkBusinessContact = await app.inject({
      method: "PATCH",
      url: `/phantom-ai/ops/chicagoshots/campaigns/${encodeURIComponent(businessDiscovery.campaign.id)}/contacts`,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      payload: JSON.stringify({ contact_ids: [businessContact.id], expected_contact_ids: [businessContact.id] }),
    });
    assert.equal(linkBusinessContact.statusCode, 200);
    assert.deepEqual((JSON.parse(linkBusinessContact.payload) as { campaign: { contactIds?: string[] } }).campaign.contactIds, [businessContact.id]);
    assert.equal((JSON.parse(linkBusinessContact.payload) as { changed: boolean }).changed, false);
    const businessBuyerOutcome = await app.inject({
      method: "PATCH",
      url: `/phantom-ai/ops/chicagoshots/campaigns/${encodeURIComponent(businessDiscovery.campaign.id)}/contacts/${encodeURIComponent(businessContact.id)}/outcome`,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      payload: JSON.stringify({ status: "draft_ready", expected_status: null }),
    });
    assert.equal(businessBuyerOutcome.statusCode, 200);
    assert.equal((JSON.parse(businessBuyerOutcome.payload) as { external_send: boolean }).external_send, false,
      "A business-discovery status update never sends an email.");

    const linkedPublicInquiry = await app.inject({
      method: "POST",
      url: "/api/public/chicagoshots/inquiries",
      headers: { "Content-Type": "application/json", Origin: "https://chicagoshots.com" },
      payload: JSON.stringify({
        idempotency_key: "linked-campaign-inquiry-123",
        name: "Alex Example",
        email: "alex@example.com",
        project_type: "Sports or athlete media",
        location: "Fox Valley",
        message: "Please tell us what coverage you are looking for.",
        campaign_tag: campaignTag,
        utm_source: "linkedin",
        utm_medium: "organic-social",
        utm_campaign: campaignTag,
        landing_url: `https://chicagoshots.com/?pf_campaign=${encodeURIComponent(campaignTag)}&utm_campaign=${encodeURIComponent(campaignTag)}#contact`,
        started_at: Date.now() - 2_000,
      }),
    });
    assert.equal(linkedPublicInquiry.statusCode, 201, "The exact tracked campaign link can save a public inquiry.");
    const linkedStudio = await app.inject({
      method: "GET",
      url: "/phantom-ai/ops/chicagoshots/studio?limit=5",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(linkedStudio.statusCode, 200);
    const linkedStudioBody = JSON.parse(linkedStudio.payload) as {
      inquiries: { total: number; recent: Array<{ id: string; attribution: { campaignId: string | null } }> };
      campaigns: Array<{ id: string; outcomes: { inquiries_total: number } }>;
    };
    assert.equal(linkedStudioBody.inquiries.total, 3);
    assert.equal(linkedStudioBody.campaigns.find((campaign) => campaign.id === campaignCreateBody.campaign.id)?.outcomes.inquiries_total, 1,
      "Studio joins a tracked inquiry back to the saved campaign using the exact existing UTM value.");
    assert.equal(linkedStudioBody.campaigns.find((campaign) => campaign.id === businessDiscovery.campaign.id)?.outcomes.inquiries_total, 1,
      "Studio reattaches an inquiry submitted before the matching business-discovery plan was saved.");
    assert.equal(linkedStudioBody.inquiries.recent.find((inquiry) => inquiry.id === latePlanInquiryId)?.attribution.campaignId, businessDiscovery.campaign.id,
      "The Studio inquiry list exposes its exact tag-resolved saved campaign ID.");

    const campaignAsset = await app.inject({
      method: "POST",
      url: "/phantom-ai/content/assets",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      payload: JSON.stringify({
        tenant_id: "client-chicagoshots",
        campaign_id: "wedding-2026-09-26",
        filename: "wedding-hero.png",
        image: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      }),
    });
    assert.equal(campaignAsset.statusCode, 200);
    const campaignAssetBody = JSON.parse(campaignAsset.payload) as { asset: { campaign_id: string | null } };
    assert.equal(campaignAssetBody.asset.campaign_id, "wedding-2026-09-26");

    const danglingCampaignAsset = await app.inject({
      method: "POST",
      url: "/phantom-ai/content/assets",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      payload: JSON.stringify({
        tenant_id: "client-chicagoshots",
        campaign_id: "campaign-does-not-exist",
        filename: "orphan.png",
        image: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      }),
    });
    assert.equal(danglingCampaignAsset.statusCode, 400, "Uploads must not be routed into a campaign that does not exist.");

    const invalidCampaign = await app.inject({
      method: "POST",
      url: "/phantom-ai/ops/chicagoshots/campaigns",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      payload: JSON.stringify({ name: "No", template: "custom", target_outcome: "tiny" }),
    });
    assert.equal(invalidCampaign.statusCode, 400);

    const campaignStart = await app.inject({
      method: "PATCH",
      url: "/phantom-ai/ops/chicagoshots/campaigns/wedding-2026-09-26/deliverables/shot-map",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      payload: JSON.stringify({ status: "in_progress" }),
    });
    assert.equal(campaignStart.statusCode, 200);
    const campaignReady = await app.inject({
      method: "PATCH",
      url: "/phantom-ai/ops/chicagoshots/campaigns/wedding-2026-09-26/deliverables/shot-map",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      payload: JSON.stringify({ status: "ready_for_review" }),
    });
    assert.equal(campaignReady.statusCode, 200);
    const campaignReadyBody = JSON.parse(campaignReady.payload) as { approval_queued: boolean; external_publish: boolean; approval_bypassed: boolean };
    assert.equal(campaignReadyBody.approval_queued, true);
    assert.equal(campaignReadyBody.external_publish, false);
    assert.equal(campaignReadyBody.approval_bypassed, false);
    const campaignUnsafe = await app.inject({
      method: "PATCH",
      url: "/phantom-ai/ops/chicagoshots/campaigns/wedding-2026-09-26/deliverables/shot-map",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      payload: JSON.stringify({ status: "approved" }),
    });
    assert.equal(campaignUnsafe.statusCode, 400, "The production tracker must not bypass Approvals.");

    const queue = await app.inject({
      method: "POST",
      url: "/phantom-ai/ops/chicagoshots/reply-drafts/queue",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      payload: JSON.stringify({ limit: 3 }),
    });
    assert.equal(queue.statusCode, 201);
    const queueBody = JSON.parse(queue.payload) as { queued: unknown[]; external_send: boolean; source_crm_mutated: boolean };
    assert.equal(queueBody.queued.length, 3);
    assert.equal(queueBody.external_send, false);
    assert.equal(queueBody.source_crm_mutated, false);
  } finally {
    await app.close();
    await prisma.$disconnect();
  }
} finally {
  await rm(root, { recursive: true, force: true });
}

console.log("ChicagoShots Studio campaign, reply-draft template, and inquiry checks passed.");
