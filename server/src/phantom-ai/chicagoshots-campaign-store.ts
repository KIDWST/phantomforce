import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type ChicagoShotsCampaignDeliverableStatus = "planned" | "in_progress" | "ready_for_review" | "approved" | "published";
export const CHICAGOSHOT_OUTREACH_CONTACT_STATUSES = ["not_contacted", "draft_ready", "sent", "bounced", "replied", "qualified", "quote_requested", "not_now", "not_a_fit"] as const;
export type ChicagoShotsOutreachContactStatus = typeof CHICAGOSHOT_OUTREACH_CONTACT_STATUSES[number];
export type ChicagoShotsOutreachContactSource = "owner" | "verified_email_event" | "verified_gmail_message";

export type ChicagoShotsCampaign = {
  id: string;
  name: string;
  serviceLine: string;
  dateLabel: string;
  targetOutcome: string;
  attributionTag: string;
  projectId?: string | null;
  projectLinkHistory?: Array<{ fromProjectId: string | null; toProjectId: string | null; actor: string; at: string }>;
  contactIds?: string[];
  contactLinkHistory?: Array<{ fromContactIds: string[]; toContactIds: string[]; actor: string; at: string }>;
  contactOutcomes?: Array<{ contactId: string; status: ChicagoShotsOutreachContactStatus; actor: string; updatedAt: string; source?: ChicagoShotsOutreachContactSource; evidenceEventId?: string }>;
  contactOutcomeHistory?: Array<{ contactId: string; from: ChicagoShotsOutreachContactStatus | null; to: ChicagoShotsOutreachContactStatus; actor: string; at: string; source?: ChicagoShotsOutreachContactSource; evidenceEventId?: string }>;
  gmailSentEvidence?: Array<{ contactId: string; connectionId: string; messageId: string; subject: string; sentAt: string; actor: string; linkedAt: string }>;
  channels: string[];
  deliverables: Array<{
    id: string;
    name: string;
    status: ChicagoShotsCampaignDeliverableStatus;
  }>;
  history: Array<{
    deliverableId: string;
    from: ChicagoShotsCampaignDeliverableStatus;
    to: ChicagoShotsCampaignDeliverableStatus;
    actor: string;
    at: string;
  }>;
  createdAt: string;
  updatedAt: string;
};

type CampaignDocument = { schemaVersion: 1; campaigns: ChicagoShotsCampaign[] };
const moduleDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(moduleDir, "../../..");
const defaultPath = resolve(repoRoot, "server/.local/chicagoshots-campaigns/campaigns.json");
const INTERNAL_STATUSES = new Set<ChicagoShotsCampaignDeliverableStatus>(["planned", "in_progress", "ready_for_review"]);
const CAMPAIGN_TEMPLATES = new Set(["wedding", "conference", "podcast", "sports", "brand", "outreach", "business_discovery", "custom"]);
const OUTREACH_CONTACT_STATUSES = new Set<ChicagoShotsOutreachContactStatus>(CHICAGOSHOT_OUTREACH_CONTACT_STATUSES);
const BUYER_OUTREACH_SERVICE_LINES = new Set(["Athletics buyer outreach", "Business buyer discovery"]);
let lock: Promise<unknown> = Promise.resolve();

function isBuyerOutreachCampaign(campaign: Pick<ChicagoShotsCampaign, "serviceLine">) {
  return BUYER_OUTREACH_SERVICE_LINES.has(campaign.serviceLine);
}

function storePath(override?: string) {
  return resolve(override || process.env.PHANTOMFORCE_CHICAGOSHOTS_CAMPAIGN_FILE || defaultPath);
}

export const chicagoShotsCampaignSourcePath = storePath;

function cleanText(value: unknown, max: number) {
  return String(value ?? "").replace(/\s+/gu, " ").trim().slice(0, max);
}

function normalizedContactIds(value: unknown) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((id) => String(id ?? "").trim()).filter(Boolean))].sort();
}

function slug(value: unknown) {
  return cleanText(value, 120).toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-|-$/gu, "").slice(0, 70) || "campaign";
}

function templateDefinition(template: string) {
  const definitions: Record<string, { serviceLine: string; channels: string[]; deliverables: string[] }> = {
    wedding: { serviceLine: "Wedding + milestone", channels: ["Instagram", "TikTok", "YouTube", "Website"], deliverables: ["Shot map + release plan", "Hero wedding film", "Vertical story set", "Social cutdown batch", "Vendor referral kit", "Outcome case study"] },
    conference: { serviceLine: "Conference + expert media", channels: ["LinkedIn", "YouTube", "Instagram", "Podcast"], deliverables: ["Speaker + session capture map", "Conference recap film", "Expert clip series", "Sponsor asset package", "60–90 day authority calendar", "Performance + inquiry report"] },
    podcast: { serviceLine: "Podcast + expert series", channels: ["Podcast", "YouTube", "Instagram", "LinkedIn"], deliverables: ["Episode production brief", "Master episode", "Short-form clip batch", "Thumbnail system", "Release calendar", "Monthly growth report"] },
    sports: { serviceLine: "Sports + athletes", channels: ["Instagram", "TikTok", "YouTube", "Website"], deliverables: ["Game-day capture plan", "Game or season recap", "Athlete feature set", "Vertical highlight batch", "Sponsor asset package", "Performance + inquiry report"] },
    outreach: { serviceLine: "Athletics buyer outreach", channels: ["Email"], deliverables: ["Verify school athletics contacts", "Share sports portfolio", "Record buyer responses", "Confirm recurring need and buying path", "Track qualified inquiries"] },
    business_discovery: { serviceLine: "Business buyer discovery", channels: ["Email", "Website"], deliverables: ["Verify business and decision-maker", "Share relevant ChicagoShots work", "Record buyer-stated need and baseline", "Confirm buying route, workaround, and timing", "Track inquiry and next step"] },
    brand: { serviceLine: "Brand + business content", channels: ["LinkedIn", "Instagram", "YouTube", "Website"], deliverables: ["Audience + outcome brief", "Hero brand film", "Social cutdown batch", "Thumbnail + still set", "Release calendar", "Performance + inquiry report"] },
    custom: { serviceLine: "Custom media campaign", channels: ["Instagram", "YouTube", "Website"], deliverables: ["Campaign brief", "Capture plan", "Master edit", "Social cutdown batch", "Approval package", "Outcome report"] },
  };
  return definitions[template] || definitions.custom;
}

function seedCampaigns(): ChicagoShotsCampaign[] {
  const createdAt = "2026-09-14T00:00:00.000Z";
  return [
    {
      id: "wedding-2026-09-26",
      name: "Wedding Story Engine",
      serviceLine: "Wedding + milestone",
      dateLabel: "September 26, 2026",
      targetOutcome: "A premium story, vendor referral loop, and permission-cleared case study",
      attributionTag: "cs-wedding-2026-09-26",
      channels: ["Instagram", "TikTok", "YouTube", "Website"],
      deliverables: [
        { id: "shot-map", name: "Shot map + release plan", status: "planned" },
        { id: "hero-film", name: "Hero wedding film", status: "planned" },
        { id: "vertical-stories", name: "Vertical story set", status: "planned" },
        { id: "social-cutdowns", name: "Ten social cutdowns", status: "planned" },
        { id: "vendor-kit", name: "Vendor referral kit", status: "planned" },
        { id: "case-study", name: "Outcome case study", status: "planned" },
      ],
      history: [],
      createdAt,
      updatedAt: createdAt,
    },
    {
      id: "physician-conference-2026-10",
      name: "Physician Conference Authority Engine",
      serviceLine: "Conference + expert media",
      dateLabel: "October 2026",
      targetOutcome: "Extend the conference into a 60–90 day expert-education campaign",
      attributionTag: "cs-physician-conference-2026-10",
      channels: ["LinkedIn", "YouTube", "Instagram", "Podcast"],
      deliverables: [
        { id: "speaker-map", name: "Speaker + session capture map", status: "planned" },
        { id: "recap-film", name: "Conference recap film", status: "planned" },
        { id: "expert-clips", name: "Expert clip series", status: "planned" },
        { id: "sponsor-assets", name: "Sponsor asset package", status: "planned" },
        { id: "authority-calendar", name: "60–90 day authority calendar", status: "planned" },
        { id: "outcome-report", name: "Performance + inquiry report", status: "planned" },
      ],
      history: [],
      createdAt,
      updatedAt: createdAt,
    },
    {
      id: "menopause-podcast-always-on",
      name: "Menopause Podcast Always-On",
      serviceLine: "Podcast + expert series",
      dateLabel: "Ongoing",
      targetOutcome: "Build a recognizable authority channel with a repeatable release rhythm",
      attributionTag: "cs-menopause-podcast-always-on",
      channels: ["Podcast", "YouTube", "Instagram", "LinkedIn"],
      deliverables: [
        { id: "episode-batch", name: "Next episode batch", status: "planned" },
        { id: "clip-batch", name: "Short-form clip batch", status: "planned" },
        { id: "thumbnail-system", name: "Thumbnail system", status: "planned" },
        { id: "release-calendar", name: "Release calendar", status: "planned" },
        { id: "monthly-report", name: "Monthly growth report", status: "planned" },
      ],
      history: [],
      createdAt,
      updatedAt: createdAt,
    },
  ];
}

async function readDocument(override?: string): Promise<CampaignDocument> {
  try {
    const parsed = JSON.parse(await readFile(storePath(override), "utf8")) as Partial<CampaignDocument>;
    return { schemaVersion: 1, campaigns: Array.isArray(parsed.campaigns) ? parsed.campaigns.slice(0, 100) : seedCampaigns() };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, campaigns: seedCampaigns() };
    throw error;
  }
}

async function writeDocument(document: CampaignDocument, override?: string) {
  const target = storePath(override);
  await mkdir(dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  await rename(temporary, target);
}

export async function listChicagoShotsCampaigns(root?: string) {
  const document = await readDocument(root);
  const starters = new Map(seedCampaigns().map(row => [row.id, JSON.stringify(row)]));
  return document.campaigns
    .slice()
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
    .map(row => ({...row, provenance: starters.get(row.id) === JSON.stringify(row) ? 'starter_template' as const : 'saved_plan' as const}));
}

export async function createChicagoShotsCampaign(input: {
  name: string;
  template: string;
  dateLabel?: string;
  targetOutcome: string;
  attributionTag?: string;
  projectId?: string | null;
  contactIds?: string[];
  channels?: string[];
  actor: string;
  root?: string;
}) {
  const name = cleanText(input.name, 120);
  const targetOutcome = cleanText(input.targetOutcome, 320);
  const requestedAttributionTag = String(input.attributionTag ?? "").trim();
  const template = CAMPAIGN_TEMPLATES.has(input.template) ? input.template : "custom";
  if (name.length < 3) throw Object.assign(new Error("Campaign name must be at least 3 characters."), { statusCode: 400 });
  if (targetOutcome.length < 10) throw Object.assign(new Error("Target outcome must be at least 10 characters."), { statusCode: 400 });
  if (requestedAttributionTag.length > 180 || /[\u0000-\u001f\u007f]/u.test(requestedAttributionTag)) {
    throw Object.assign(new Error("The UTM campaign value must be 180 characters or less and contain no control characters."), { statusCode: 400 });
  }
  const current = lock;
  let release = () => {};
  lock = new Promise<void>((resolveLock) => { release = resolveLock; });
  await current.catch(() => undefined);
  try {
    const document = await readDocument(input.root);
    if (requestedAttributionTag && document.campaigns.some((campaign) => campaign.attributionTag === requestedAttributionTag)) {
      throw Object.assign(new Error("That attribution tag is already linked to another campaign."), { statusCode: 409 });
    }
    const definition = templateDefinition(template);
    const initialContactIds = normalizedContactIds(input.contactIds);
    if ((input.contactIds?.length ?? 0) > 20 || initialContactIds.length !== (input.contactIds?.length ?? 0)) {
      throw Object.assign(new Error("Choose each of up to 20 CRM contacts once."), { statusCode: 400 });
    }
    if (initialContactIds.length && !isBuyerOutreachCampaign({ serviceLine: definition.serviceLine })) {
      throw Object.assign(new Error("CRM buyer contacts can only be attached to buyer outreach plans."), { statusCode: 409 });
    }
    const now = new Date().toISOString();
    const unique = randomUUID().slice(0, 8);
    const channels = [...new Set((Array.isArray(input.channels) ? input.channels : [])
      .map((channel) => cleanText(channel, 40))
      .filter(Boolean))].slice(0, 8);
    const campaign: ChicagoShotsCampaign = {
      id: `${slug(name)}-${unique}`,
      name,
      serviceLine: definition.serviceLine,
      dateLabel: cleanText(input.dateLabel, 80) || "Timing open",
      targetOutcome,
      attributionTag: requestedAttributionTag || `cs-${slug(name).slice(0, 68)}-${unique}`,
      projectId: input.projectId ?? null,
      projectLinkHistory: input.projectId ? [{ fromProjectId: null, toProjectId: input.projectId, actor: String(input.actor || "unknown").slice(0, 180), at: now }] : [],
      contactIds: initialContactIds,
      contactLinkHistory: initialContactIds.length ? [{ fromContactIds: [], toContactIds: initialContactIds, actor: String(input.actor || "unknown").slice(0, 180), at: now }] : [],
      channels: channels.length ? channels : definition.channels,
      deliverables: definition.deliverables.map((deliverable, index) => ({
        id: `${slug(deliverable)}-${index + 1}`,
        name: deliverable,
        status: "planned",
      })),
      history: [],
      createdAt: now,
      updatedAt: now,
    };
    document.campaigns.unshift(campaign);
    document.campaigns = document.campaigns.slice(0, 100);
    await writeDocument(document, input.root);
    return campaign;
  } finally {
    release();
  }
}

export async function updateChicagoShotsCampaignContacts(input: {
  campaignId: string;
  expectedContactIds: string[];
  contactIds: string[];
  actor: string;
  root?: string;
}) {
  const contactIds = normalizedContactIds(input.contactIds);
  if (input.contactIds.length > 20 || contactIds.some((id) => id.length > 180)) {
    throw Object.assign(new Error("Choose up to 20 saved CRM contacts."), { statusCode: 400 });
  }
  if (contactIds.length !== input.contactIds.length) {
    throw Object.assign(new Error("Choose each CRM contact once."), { statusCode: 400 });
  }
  const expectedContactIds = normalizedContactIds(input.expectedContactIds);
  const current = lock;
  let release = () => {};
  lock = new Promise<void>((resolveLock) => { release = resolveLock; });
  await current.catch(() => undefined);
  try {
    const document = await readDocument(input.root);
    const campaign = document.campaigns.find((item) => item.id === input.campaignId);
    if (!campaign) throw Object.assign(new Error("Campaign not found."), { statusCode: 404 });
    if (seedCampaigns().some((starter) => starter.id === campaign.id)) {
      throw Object.assign(new Error("Starter templates cannot be linked to CRM contacts. Create a saved campaign first."), { statusCode: 409 });
    }
    if (!isBuyerOutreachCampaign(campaign)) {
      throw Object.assign(new Error("CRM buyer contacts can only be attached to buyer outreach plans."), { statusCode: 409 });
    }
    const previous = normalizedContactIds(campaign.contactIds);
    if (JSON.stringify(previous) !== JSON.stringify(expectedContactIds)) {
      throw Object.assign(new Error("This campaign’s CRM contacts changed. Refresh Studio before saving again."), { statusCode: 409 });
    }
    if (JSON.stringify(previous) === JSON.stringify(contactIds)) return { campaign, changed: false };
    const now = new Date().toISOString();
    campaign.contactIds = contactIds;
    campaign.contactLinkHistory = [...(campaign.contactLinkHistory ?? []), {
      fromContactIds: previous,
      toContactIds: contactIds,
      actor: String(input.actor || "unknown").slice(0, 180),
      at: now,
    }].slice(-100);
    campaign.updatedAt = now;
    await writeDocument(document, input.root);
    return { campaign, changed: true };
  } finally {
    release();
  }
}

export async function updateChicagoShotsCampaignContactOutcome(input: {
  campaignId: string;
  contactId: string;
  expectedStatus: ChicagoShotsOutreachContactStatus | null;
  status: ChicagoShotsOutreachContactStatus;
  actor: string;
  root?: string;
}) {
  if (!OUTREACH_CONTACT_STATUSES.has(input.status) || (input.expectedStatus !== null && !OUTREACH_CONTACT_STATUSES.has(input.expectedStatus))) {
    throw Object.assign(new Error("Choose a valid outreach status."), { statusCode: 400 });
  }
  const contactId = String(input.contactId || "").trim();
  if (!contactId || contactId.length > 180) throw Object.assign(new Error("Choose a saved ChicagoShots CRM contact."), { statusCode: 400 });
  const current = lock;
  let release = () => {};
  lock = new Promise<void>((resolveLock) => { release = resolveLock; });
  await current.catch(() => undefined);
  try {
    const document = await readDocument(input.root);
    const campaign = document.campaigns.find((item) => item.id === input.campaignId);
    if (!campaign) throw Object.assign(new Error("Campaign not found."), { statusCode: 404 });
    if (seedCampaigns().some((starter) => starter.id === campaign.id)) {
      throw Object.assign(new Error("Starter templates cannot track CRM buyer outcomes. Create a saved campaign first."), { statusCode: 409 });
    }
    if (!isBuyerOutreachCampaign(campaign)) {
      throw Object.assign(new Error("CRM buyer outcomes can only be recorded on buyer outreach plans."), { statusCode: 409 });
    }
    if (!normalizedContactIds(campaign.contactIds).includes(contactId)) {
      throw Object.assign(new Error("Link this ChicagoShots CRM contact to the outreach plan before tracking its status."), { statusCode: 409 });
    }
    const outcomes = campaign.contactOutcomes ?? [];
    if (!Array.isArray(outcomes) || outcomes.some((row) => !row || typeof row.contactId !== "string" || !OUTREACH_CONTACT_STATUSES.has(row.status)
      || typeof row.actor !== "string" || typeof row.updatedAt !== "string"
      || (row.source !== undefined && row.source !== "owner" && row.source !== "verified_email_event" && row.source !== "verified_gmail_message"))) {
      throw Object.assign(new Error("Saved outreach status data needs owner review before it can be changed."), { statusCode: 503 });
    }
    const existing = outcomes.find((row) => row.contactId === contactId) ?? null;
    const previous = existing?.status ?? null;
    if (previous !== input.expectedStatus) {
      throw Object.assign(new Error("This buyer’s outreach status changed. Refresh Studio before saving again."), { statusCode: 409 });
    }
    if (previous === input.status) return { campaign, changed: false };
    const now = new Date().toISOString();
    campaign.contactOutcomes = [...outcomes.filter((row) => row.contactId !== contactId), {
      contactId,
      status: input.status,
      actor: String(input.actor || "unknown").slice(0, 180),
      updatedAt: now,
      source: "owner" as const,
    }].slice(-20);
    campaign.contactOutcomeHistory = [...(campaign.contactOutcomeHistory ?? []), {
      contactId,
      from: previous,
      to: input.status,
      actor: String(input.actor || "unknown").slice(0, 180),
      at: now,
      source: "owner" as const,
    }].slice(-500);
    campaign.updatedAt = now;
    await writeDocument(document, input.root);
    return { campaign, changed: true };
  } finally {
    release();
  }
}

export async function recordChicagoShotsCampaignEmailProviderOutcome(input: {
  contactId: string;
  eventId: string;
  eventType: "delivered" | "bounced" | "replied";
  actor: string;
  root?: string;
}) {
  const contactId = String(input.contactId || "").trim();
  const eventId = String(input.eventId || "").trim();
  if (!contactId || contactId.length > 180 || !eventId || eventId.length > 240) {
    throw Object.assign(new Error("A saved ChicagoShots contact and verified email event are required."), { statusCode: 400 });
  }
  const statusByEvent = { delivered: "sent", bounced: "bounced", replied: "replied" } as const;
  const nextStatus = statusByEvent[input.eventType];
  if (!nextStatus) throw Object.assign(new Error("Choose a valid verified email event."), { statusCode: 400 });
  const current = lock;
  let release = () => {};
  lock = new Promise<void>((resolveLock) => { release = resolveLock; });
  await current.catch(() => undefined);
  try {
    const document = await readDocument(input.root);
    const matches = document.campaigns.filter((campaign) =>
      !seedCampaigns().some((starter) => starter.id === campaign.id)
      && isBuyerOutreachCampaign(campaign)
      && normalizedContactIds(campaign.contactIds).includes(contactId));
    if (matches.length === 0) return { state: "not_linked" as const, changed: false };
    if (matches.length > 1) return { state: "ambiguous" as const, changed: false };
    const campaign = matches[0]!;
    const outcomes = campaign.contactOutcomes ?? [];
    if (!Array.isArray(outcomes) || outcomes.some((row) =>
      !row || typeof row.contactId !== "string" || !OUTREACH_CONTACT_STATUSES.has(row.status)
      || typeof row.actor !== "string" || typeof row.updatedAt !== "string"
      || (row.source !== undefined && row.source !== "owner" && row.source !== "verified_email_event" && row.source !== "verified_gmail_message"))) {
      throw Object.assign(new Error("Saved outreach status data needs owner review before it can be changed."), { statusCode: 503 });
    }
    const history = campaign.contactOutcomeHistory ?? [];
    if (!Array.isArray(history) || history.some((row) =>
      !row || typeof row.contactId !== "string" || !OUTREACH_CONTACT_STATUSES.has(row.to)
      || (row.from !== null && !OUTREACH_CONTACT_STATUSES.has(row.from))
      || typeof row.actor !== "string" || typeof row.at !== "string"
      || (row.source !== undefined && row.source !== "owner" && row.source !== "verified_email_event" && row.source !== "verified_gmail_message")
      || (row.evidenceEventId !== undefined && typeof row.evidenceEventId !== "string"))) {
      throw Object.assign(new Error("Saved outreach history data needs owner review before it can be changed."), { statusCode: 503 });
    }
    if (history.some((row) => row.evidenceEventId === eventId)) return { state: "already_recorded" as const, changed: false, campaign };
    const existing = outcomes.find((row) => row.contactId === contactId) ?? null;
    const previous = existing?.status ?? null;
    const preservedOwnerStatuses = new Set<ChicagoShotsOutreachContactStatus>(["replied", "qualified", "quote_requested", "not_now", "not_a_fit"]);
    if (existing && existing.source !== "verified_email_event" && preservedOwnerStatuses.has(existing.status)) {
      return { state: "owner_status_preserved" as const, changed: false, campaign };
    }
    if (existing?.source === "verified_email_event" && ["replied", "bounced"].includes(existing.status) && nextStatus === "sent") {
      return { state: "newer_outcome_preserved" as const, changed: false, campaign };
    }
    if (existing?.status === nextStatus && existing.source === "verified_email_event") {
      return { state: "already_recorded" as const, changed: false, campaign };
    }
    const now = new Date().toISOString();
    const actor = String(input.actor || "provider:email").slice(0, 180);
    campaign.contactOutcomes = [...outcomes.filter((row) => row.contactId !== contactId), {
      contactId,
      status: nextStatus,
      actor,
      updatedAt: now,
      source: "verified_email_event" as const,
      evidenceEventId: eventId,
    }].slice(-20);
    campaign.contactOutcomeHistory = [...history, {
      contactId,
      from: previous,
      to: nextStatus,
      actor,
      at: now,
      source: "verified_email_event" as const,
      evidenceEventId: eventId,
    }].slice(-500);
    campaign.updatedAt = now;
    await writeDocument(document, input.root);
    return { state: "synchronized" as const, changed: true, campaign };
  } finally {
    release();
  }
}

export async function recordChicagoShotsCampaignGmailSentEvidence(input: {
  campaignId: string;
  contactId: string;
  connectionId: string;
  messageId: string;
  subject: string;
  sentAt: string;
  actor: string;
  root?: string;
}) {
  const campaignId = String(input.campaignId || "").trim(), contactId = String(input.contactId || "").trim();
  const connectionId = String(input.connectionId || "").trim(), messageId = String(input.messageId || "").trim(), subject = cleanText(input.subject, 240), sentAt = String(input.sentAt || "").trim();
  if (!campaignId || campaignId.length > 180 || !contactId || contactId.length > 180 || !messageId || messageId.length > 240
    || !connectionId || connectionId.length > 180
    || !subject || !Number.isFinite(Date.parse(sentAt)) || new Date(sentAt).toISOString() !== sentAt) {
    throw Object.assign(new Error("A verified sent Gmail message and linked ChicagoShots contact are required."), { statusCode: 400 });
  }
  const current = lock;
  let release = () => {};
  lock = new Promise<void>((resolveLock) => { release = resolveLock; });
  await current.catch(() => undefined);
  try {
    const document = await readDocument(input.root);
    const campaign = document.campaigns.find((item) => item.id === campaignId);
    if (!campaign) throw Object.assign(new Error("Campaign not found."), { statusCode: 404 });
    if (seedCampaigns().some((starter) => starter.id === campaign.id)) {
      throw Object.assign(new Error("Starter templates cannot track CRM buyer evidence. Create a saved campaign first."), { statusCode: 409 });
    }
    if (!isBuyerOutreachCampaign(campaign)) {
      throw Object.assign(new Error("Gmail evidence can only be linked to a buyer outreach plan."), { statusCode: 409 });
    }
    if (!normalizedContactIds(campaign.contactIds).includes(contactId)) {
      throw Object.assign(new Error("Link this ChicagoShots CRM contact to the outreach plan before attaching Gmail evidence."), { statusCode: 409 });
    }
    const evidenceValid = (value: unknown) => value === undefined || Array.isArray(value) && value.every((row) => row && typeof row.contactId === "string"
      && typeof row.connectionId === "string"
      && typeof row.messageId === "string" && typeof row.subject === "string" && typeof row.sentAt === "string"
      && typeof row.actor === "string" && typeof row.linkedAt === "string");
    if (document.campaigns.some((row) => !evidenceValid(row.gmailSentEvidence))) {
      throw Object.assign(new Error("Saved Gmail evidence needs owner review before it can be changed."), { statusCode: 503 });
    }
    const campaignEvidence = campaign.gmailSentEvidence ?? [];
    const allEvidence = document.campaigns.flatMap((row) => row.gmailSentEvidence ?? []);
    const prior = allEvidence.find((row) => row.connectionId === connectionId && row.messageId === messageId);
    if (prior) {
      if (prior.contactId === contactId && campaignEvidence.includes(prior)
        && prior.subject === subject && prior.sentAt === sentAt) return { campaign, changed: false, state: "already_linked" as const };
      throw Object.assign(new Error("This Gmail message is already linked to another campaign or contact."), { statusCode: 409 });
    }
    const now = new Date().toISOString(), actor = String(input.actor || "unknown").slice(0, 180);
    campaign.gmailSentEvidence = [...(campaign.gmailSentEvidence || []), { contactId, connectionId, messageId, subject, sentAt, actor, linkedAt: now }].slice(-200);
    const outcomes = campaign.contactOutcomes || [];
    if (!Array.isArray(outcomes) || outcomes.some((row) => !row || typeof row.contactId !== "string" || !OUTREACH_CONTACT_STATUSES.has(row.status)
      || typeof row.actor !== "string" || typeof row.updatedAt !== "string"
      || (row.source !== undefined && row.source !== "owner" && row.source !== "verified_email_event" && row.source !== "verified_gmail_message"))) {
      throw Object.assign(new Error("Saved outreach status data needs owner review before it can be changed."), { statusCode: 503 });
    }
    const existing = outcomes.find((row) => row.contactId === contactId) || null;
    if (!existing || ["not_contacted", "draft_ready"].includes(existing.status) || existing.status === "sent" && existing.source === "owner") {
      const previous = existing?.status ?? null;
      campaign.contactOutcomes = [...outcomes.filter((row) => row.contactId !== contactId), {
        contactId, status: "sent" as const, actor, updatedAt: now, source: "verified_gmail_message" as const, evidenceEventId: `${connectionId}:${messageId}`,
      }].slice(-20);
      campaign.contactOutcomeHistory = [...(campaign.contactOutcomeHistory || []), {
        contactId, from: previous, to: "sent" as const, actor, at: now, source: "verified_gmail_message" as const, evidenceEventId: `${connectionId}:${messageId}`,
      }].slice(-500);
    }
    campaign.updatedAt = now;
    await writeDocument(document, input.root);
    return { campaign, changed: true, state: "linked" as const };
  } finally {
    release();
  }
}

export async function updateChicagoShotsCampaignProject(input: {
  campaignId: string;
  expectedProjectId: string | null;
  projectId: string | null;
  actor: string;
  root?: string;
}) {
  const current = lock;
  let release = () => {};
  lock = new Promise<void>((resolveLock) => { release = resolveLock; });
  await current.catch(() => undefined);
  try {
    const document = await readDocument(input.root);
    const campaign = document.campaigns.find((item) => item.id === input.campaignId);
    if (!campaign) throw Object.assign(new Error("Campaign not found."), { statusCode: 404 });
    if (seedCampaigns().some((starter) => starter.id === campaign.id)) {
      throw Object.assign(new Error("Starter templates cannot be linked to real project records. Create a saved campaign first."), { statusCode: 409 });
    }
    const previous = campaign.projectId ?? null;
    if (previous !== input.expectedProjectId) {
      throw Object.assign(new Error("This campaign’s project link changed. Refresh Studio before saving again."), { statusCode: 409 });
    }
    if (previous === input.projectId) return { campaign, changed: false };
    const now = new Date().toISOString();
    campaign.projectId = input.projectId;
    campaign.projectLinkHistory = [...(campaign.projectLinkHistory ?? []), {
      fromProjectId: previous,
      toProjectId: input.projectId,
      actor: String(input.actor || "unknown").slice(0, 180),
      at: now,
    }].slice(-100);
    campaign.updatedAt = now;
    await writeDocument(document, input.root);
    return { campaign, changed: true };
  } finally {
    release();
  }
}

export async function updateChicagoShotsCampaignDeliverable(input: {
  campaignId: string;
  deliverableId: string;
  status: ChicagoShotsCampaignDeliverableStatus;
  actor: string;
  root?: string;
}) {
  if (!INTERNAL_STATUSES.has(input.status)) {
    throw Object.assign(new Error("Approval and published states must come from the approval and provider-receipt systems."), { statusCode: 400 });
  }
  const current = lock;
  let release = () => {};
  lock = new Promise<void>((resolveLock) => { release = resolveLock; });
  await current.catch(() => undefined);
  try {
    const document = await readDocument(input.root);
    const campaign = document.campaigns.find((item) => item.id === input.campaignId);
    if (!campaign) throw Object.assign(new Error("Campaign not found."), { statusCode: 404 });
    const deliverable = campaign.deliverables.find((item) => item.id === input.deliverableId);
    if (!deliverable) throw Object.assign(new Error("Campaign deliverable not found."), { statusCode: 404 });
    const previous = deliverable.status;
    if (previous === "approved" || previous === "published") {
      throw Object.assign(new Error("Approved or published work cannot be changed from the production tracker."), { statusCode: 409 });
    }
    if (previous !== input.status) {
      const now = new Date().toISOString();
      deliverable.status = input.status;
      campaign.updatedAt = now;
      campaign.history.unshift({
        deliverableId: deliverable.id,
        from: previous,
        to: input.status,
        actor: String(input.actor || "unknown").slice(0, 180),
        at: now,
      });
      campaign.history = campaign.history.slice(0, 500);
      await writeDocument(document, input.root);
    }
    return { campaign, deliverable, changed: previous !== input.status };
  } finally {
    release();
  }
}
