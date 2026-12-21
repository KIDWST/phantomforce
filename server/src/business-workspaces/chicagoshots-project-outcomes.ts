import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession } from "../access/session.js";
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import { isSavedCustomerPayment, readFinanceBillingEvidence } from "../finance/finance-ledger-store.js";
import { invoicePayments, matchedPaymentTotal } from "../finance/invoice-payment-evidence.js";
import { chicagoDate, recordedDate } from "../finance/recorded-business-date.js";
import type { Invoice } from "../finance/invoice-store.js";
import { listBusinessRecords, projectOutcomePlansViewFence, type BusinessRecord } from "./business-records.js";
import type { ProjectBookingActor } from "./project-booking-schema.js";
import { sourceLandingPath } from "./project-booking-service.js";
import { createProjectBookingStore, type ProjectBookingStoreOptions } from "./project-booking-storage.js";
import { createChicagoShotsSources } from "./chicagoshots-sources.js";
import { businessCanManage, CHICAGOSHOTS_TENANT_ID } from "./business-scope.js";

const tenantId = CHICAGOSHOTS_TENANT_ID;
const recordId = /^[A-Za-z0-9_-]{1,120}$/u;
const clientId = z.string().uuid();
const sourceCampaignToken = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u;
const campaignToken = /^[A-Za-z0-9][A-Za-z0-9._/#~ -]{0,179}$/u;
const reportableCampaignToken = (value: string) => campaignToken.test(value) && (sourceCampaignToken.test(value) || /[._/#~-]/u.test(value));
type PaidWork = { jobs: number; repeatClients: number };
type PaidRequestSource = { source: string; jobs: number };
type PaidInvoiceTotal = { currency: string; totalMinor: number };
type PaidCampaignChannel = { source: string; jobs: number; amountsByCurrency: PaidInvoiceTotal[] | null };
type PaidCampaignPost = { source: string; content: string | null; jobs: number; amountsByCurrency: PaidInvoiceTotal[] | null };
type PaidCampaign = { campaignId: string; name: string; jobs: number; amountsByCurrency: PaidInvoiceTotal[] | null; paidChannels: PaidCampaignChannel[]; paidPosts: PaidCampaignPost[] | null };
type UnlinkedCampaignTag = {
  tag: string;
  requests: number;
  matchingPlans: number;
  paidJobs: number;
  amountsByCurrency: PaidInvoiceTotal[] | null;
  paidPosts: PaidCampaignPost[] | null;
};
type PaidTagAccumulator = {
  jobs: number;
  amounts: Map<string, number>;
  amountsAvailable: boolean;
  posts: Map<string, { source: string; content: string | null; jobs: number; amounts: Map<string, number>; amountsAvailable: boolean }>;
  postsAvailable: boolean;
};
type InvoicePayments = ReturnType<typeof invoicePayments>;
const trackedCampaignSources = new Set(["email", "instagram", "tiktok", "youtube", "facebook", "linkedin", "podcast", "website"]);
const createdAt = z.string().datetime({ offset: true });
const outcomesQuery = z.object({
  tenant_id: z.literal(tenantId).optional(),
  days: z.enum(["30", "90"]).default("30").transform(value => value === "90" ? 90 as const : 30 as const),
}).strict();

type OutcomesOptions = {
  projectsRoot?: string;
  invoicesRoot?: string;
  ledgerRoot?: string;
  asOf?: Date;
  days?: 30 | 90;
};

type AttributionOptions = Pick<OutcomesOptions, "projectsRoot"> & {
  bookingRoot?: string;
  bookingEncryption?: ProjectBookingStoreOptions["encryption"];
  campaignFile?: string;
  loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
};

function hasUniqueIds(rows: readonly { id: string }[]) {
  return new Set(rows.map(row => row.id)).size === rows.length;
}

function projectCohort(records: readonly BusinessRecord[], from: string, to: string, asOf: Date) {
  if (records.length > 10_000 || !hasUniqueIds(records)) return null;
  const projects: BusinessRecord[] = [];
  const allProjects: BusinessRecord[] = [];
  const creationDays = new Set<string>();
  for (const record of records) {
    if (record.kind !== "project") continue;
    const timestamp = createdAt.safeParse(record.createdAt);
    if (typeof record.id !== "string" || !recordId.test(record.id) || !timestamp.success) return null;
    const created = new Date(timestamp.data);
    if (!Number.isFinite(created.getTime())) return null;
    if (created > asOf) continue;
    allProjects.push(record);
    const day = chicagoDate(created);
    if (day < from || day > to) continue;
    projects.push(record);
    creationDays.add(day);
  }
  return { projects, allProjects, creationDays };
}

function outcomeDay(value: unknown, to: string) {
  if (value == null || value === "") return false;
  const day = recordedDate(value);
  return day && !day.startsWith("0000") ? (day <= to ? day : false) : null;
}

function completedProjects(projects: readonly BusinessRecord[], to: string) {
  let completed = 0;
  for (const project of projects) {
    if (typeof project.status !== "string") return null;
    if (project.status.trim().toLowerCase() !== "complete") continue;
    const recorded = outcomeDay(project.completedOn, to);
    if (recorded === null) return null;
    if (recorded) completed += 1;
  }
  return completed;
}

function verifiedDeliveryDays(records: readonly BusinessRecord[], projectIds: Set<string>, to: string, asOf?: Date) {
  const earliest = new Map<string, string>();
  for (const row of records) {
    if (row.kind !== "delivery" || !row.projectId || !projectIds.has(row.projectId)) continue;
    if (typeof row.id !== "string" || !recordId.test(row.id) || typeof row.status !== "string") return null;
    if (row.status.trim().toLowerCase() !== "complete") continue;
    if (asOf) {
      if (!createdAt.safeParse(row.createdAt).success) return null;
      if (new Date(row.createdAt) > asOf) continue;
    }
    const day = outcomeDay(row.deliveredOn, to);
    if (day === null) return null;
    const previous = earliest.get(row.projectId);
    if (day && (!previous || day < previous)) earliest.set(row.projectId, day);
  }
  return earliest;
}

function fullPaymentDay(payments: readonly { date: string; amountMinor: number }[], totalMinor: number) {
  let received = 0;
  for (const payment of payments.slice().sort((a, b) => a.date.localeCompare(b.date))) {
    received += payment.amountMinor;
    if (received >= totalMinor) return payment.date;
  }
  return null;
}

function summarizePaidWork(
  projects: readonly BusinessRecord[], deliveryDays: Map<string, string>, invoicesByProject: Map<string, Invoice[]>,
  payments: InvoicePayments, from: string, to: string,
): { paidWork: PaidWork; projects: BusinessRecord[] } | null {
  const qualifications: { day: string; client: string | null; project: BusinessRecord }[] = [];
  const firstJobByClient = new Map<string, string>();
  for (const project of projects) {
    if (typeof project.status !== "string") return null;
    if (project.status.trim().toLowerCase() !== "complete") continue;
    const completed = outcomeDay(project.completedOn, to);
    if (completed === null) return null;
    const delivered = deliveryDays.get(project.id);
    const invoices = invoicesByProject.get(project.id);
    if (!completed || !delivered || !invoices) continue;

    const client = project.clientContactId ?? null;
    if (client !== null && (!clientId.safeParse(client).success ||
      invoices.some(invoice => invoice.clientContactId && invoice.clientContactId !== client))) return null;
    let qualifiedOn = completed > delivered ? completed : delivered;
    for (const invoice of invoices) {
      const issued = outcomeDay(invoice.issuedOn, to);
      if (issued === null) return null;
      const paid = fullPaymentDay(payments.get(invoice.id) ?? [], invoice.totalMinor);
      if (!issued || !paid) {
        qualifiedOn = "";
        break;
      }
      if (issued > qualifiedOn) qualifiedOn = issued;
      if (paid > qualifiedOn) qualifiedOn = paid;
    }
    if (!qualifiedOn) continue;
    qualifications.push({ day: qualifiedOn, client, project });
    const firstJob = client && firstJobByClient.get(client);
    if (client && (!firstJob || qualifiedOn < firstJob)) firstJobByClient.set(client, qualifiedOn);
  }

  const paidProjects: BusinessRecord[] = [];
  const repeatClients = new Set<string>();
  for (const { day, client, project } of qualifications) {
    if (day < from || day > to) continue;
    paidProjects.push(project);
    const firstJob = client && firstJobByClient.get(client);
    if (client && firstJob && firstJob < day) repeatClients.add(client);
  }
  return { paidWork: { jobs: paidProjects.length, repeatClients: repeatClients.size }, projects: paidProjects };
}

async function readChicagoShotsProjectOutcomeEvidence(options: OutcomesOptions) {
  const { asOf = new Date(), days = 30, projectsRoot, invoicesRoot, ledgerRoot } = options;
  const to = chicagoDate(asOf);
  const start = new Date(to + "T00:00:00Z");
  start.setUTCDate(start.getUTCDate() - days + 1);
  const from = start.toISOString().slice(0, 10);
  const [projectSource, [invoiceSource, ledgerSource]] = await Promise.all([
    listBusinessRecords(tenantId, projectsRoot).catch(() => null),
    readFinanceBillingEvidence({ tenantId, invoicesRoot, ledgerRoot }),
  ]);
  const cohort = projectSource && projectCohort(projectSource, from, to, asOf);
  const result = {
    days, from, to,
    projectsStarted: cohort?.projects.length ?? null,
    projectCreationDays: cohort?.creationDays.size ?? null,
    projectsCompleted: null as number | null,
    projectsDelivered: null as number | null,
    projectsInvoiced: null as number | null,
    projectsCollected: null as number | null,
    projectsMissingIssueDate: null as number | null,
    paidWork: null as PaidWork | null,
  };
  const evidence = { report: result, paidProjects: [] as BusinessRecord[], paidInvoiceTotalsByProject: new Map<string, PaidInvoiceTotal[]>() };

  if (!cohort || !projectSource) return evidence;
  const { projects, allProjects } = cohort;
  const projectIds = new Set(projects.map(project => project.id));
  const allProjectIds = new Set(allProjects.map(project => project.id));
  result.projectsCompleted = completedProjects(projects, to);
  result.projectsDelivered = verifiedDeliveryDays(projectSource, projectIds, to)?.size ?? null;
  if (invoiceSource.status !== "fulfilled" || !hasUniqueIds(invoiceSource.value.invoices)) return evidence;

  const invoices = invoiceSource.value.invoices.filter(invoice =>
    invoice.totalMinor > 0 && (invoice.status === "sent" || invoice.status === "paid") &&
    invoice.projectId && allProjectIds.has(invoice.projectId),
  );
  const projectsById = new Map(allProjects.map(project => [project.id, project]));
  const conflictingInvoiceClient = invoices.some(invoice => {
    const project = invoice.projectId ? projectsById.get(invoice.projectId) : undefined;
    return Boolean(project?.clientContactId && invoice.clientContactId
      && project.clientContactId !== invoice.clientContactId);
  });
  if (conflictingInvoiceClient) return evidence;

  const transactions = ledgerSource.status === "fulfilled" ? ledgerSource.value.transactions : null;
  const payments = transactions && hasUniqueIds(transactions) &&
    hasUniqueIds(transactions.flatMap(row => row.invoiceMatch ? [row.invoiceMatch] : []))
    ? invoicePayments(invoices, transactions, asOf, to) : null;
  const invoicesByProject = new Map<string, Invoice[]>();
  for (const invoice of invoices) {
    if (!invoice.projectId) continue;
    const group = invoicesByProject.get(invoice.projectId) ?? [];
    group.push(invoice);
    invoicesByProject.set(invoice.projectId, group);
  }

  result.projectsInvoiced = 0;
  result.projectsMissingIssueDate = 0;
  result.projectsCollected = payments ? 0 : null;
  for (const [projectId, invoices] of invoicesByProject) {
    if (!projectIds.has(projectId)) continue;
    const dated = invoices.filter(invoice => outcomeDay(invoice.issuedOn, to));
    if (dated.length) result.projectsInvoiced += 1;
    if (dated.length !== invoices.length) {
      result.projectsMissingIssueDate += 1;
      continue;
    }
    if (payments && result.projectsCollected !== null && dated.every(invoice =>
      matchedPaymentTotal(payments.get(invoice.id) ?? []) >= invoice.totalMinor,
    )) result.projectsCollected += 1;
  }
  if (payments && transactions) {
    const invoiceCurrencies = new Map(invoices.map(invoice => [invoice.id, invoice.currency]));
    const inconsistentPayments = transactions.some(row => {
      const currency = row.invoiceMatch && invoiceCurrencies.get(row.invoiceMatch.invoiceId);
      return currency && !row.voidedAt && !row.testMode
        && (row.currency !== currency || !isSavedCustomerPayment(row));
    });
    const deliveryDays = verifiedDeliveryDays(projectSource, allProjectIds, to, asOf);
    if (!inconsistentPayments && deliveryDays) {
      const qualified = summarizePaidWork(allProjects, deliveryDays, invoicesByProject, payments, from, to);
      if (qualified) {
        result.paidWork = qualified.paidWork;
        evidence.paidProjects = qualified.projects;
        for (const project of qualified.projects) {
          const projectInvoices = invoicesByProject.get(project.id);
          if (!projectInvoices?.length) continue;
          const totals = new Map<string, number>();
          let valid = true;
          for (const invoice of projectInvoices) {
            const currency = typeof invoice.currency === "string" ? invoice.currency.toUpperCase() : "";
            const totalMinor = invoice.totalMinor;
            if (!/^[A-Z]{3}$/u.test(currency) || !Number.isSafeInteger(totalMinor) || totalMinor <= 0) { valid = false; break; }
            const sum = (totals.get(currency) ?? 0) + totalMinor;
            if (!Number.isSafeInteger(sum)) { valid = false; break; }
            totals.set(currency, sum);
          }
          if (valid && totals.size) evidence.paidInvoiceTotalsByProject.set(project.id,
            [...totals].map(([currency, totalMinor]) => ({ currency, totalMinor })));
        }
      }
    }
  }
  return evidence;
}

export async function readChicagoShotsProjectOutcomes(options: OutcomesOptions = {}) {
  return (await readChicagoShotsProjectOutcomeEvidence(options)).report;
}

async function preparePaidRequestSources(actor: ProjectBookingActor, projects: readonly BusinessRecord[],
  paidInvoiceTotalsByProject: ReadonlyMap<string, readonly PaidInvoiceTotal[]>, options: AttributionOptions,
  from: string, to: string, asOf: Date) {
  const load = options.loadCurrentSession || loadCurrentGmailMailboxSession;
  async function assertCurrentManager() {
    const current = await load(actor.authSessionId);
    const memberships = current?.memberships?.filter(member => member.orgId === actor.tenantId) ?? [];
    if (current?.id !== "db:" + actor.authSessionId || current.authSessionId !== actor.authSessionId ||
        current.userId !== actor.userId || memberships.length !== 1 || !["owner", "admin"].includes(memberships[0]!.role)) {
      throw new Error("Paid request source access is unavailable.");
    }
  }

  await assertCurrentManager();
  const planFence = projectOutcomePlansViewFence(tenantId, projects, options.projectsRoot);
  planFence.assertCurrent();
  const counts = new Map<string, number>();
  const campaignCounts = new Map<string, PaidCampaign>();
  const campaignAmounts = new Map<string, Map<string, number>>();
  const campaignAmountsAvailable = new Map<string, boolean>();
  const campaignChannels = new Map<string, Map<string, { jobs: number; amounts: Map<string, number>; amountsAvailable: boolean }>>();
  const campaignPosts = new Map<string, Map<string, { source: string; content: string | null; jobs: number; amounts: Map<string, number>; amountsAvailable: boolean }>>();
  const campaignPostsAvailable = new Set<string>();
  const unlinkedPaidTags = new Map<string, PaidTagAccumulator>();
  const addCount = (source: string) => counts.set(source, (counts.get(source) ?? 0) + 1);
  const linked = projects.flatMap(project => {
    if (project.projectRequestSource) return [{ project, binding: project.projectRequestSource }];
    addCount("no-linked-request");
    return [];
  });
  const campaignEvidence = await createChicagoShotsSources({ campaignFile: options.campaignFile }).deliverables().catch(() => null);
  const campaignsByTag = new Map<string, { id: string; name: string }[]>();
  for (const campaign of campaignEvidence?.value.campaigns ?? []) {
    if (campaign.provenance !== "saved_plan" || !campaign.attributionTag) continue;
    const matches = campaignsByTag.get(campaign.attributionTag) ?? [];
    matches.push({ id: campaign.id, name: campaign.name });
    campaignsByTag.set(campaign.attributionTag, matches);
  }
  const store = createProjectBookingStore({
    root: options.bookingRoot,
    encryption: options.bookingEncryption,
    authorize: async reader => {
      if (!reader || reader.tenantId !== actor.tenantId || reader.authSessionId !== actor.authSessionId || reader.userId !== actor.userId) return false;
      await assertCurrentManager();
      return true;
    },
  });
  const tagCounts = new Map<string, number>();
  const bookingFence = await store.transaction(actor, "read", ({ doc, viewFence }) => {
      const submissions = new Map(doc.submissions.map(row => [row.id, row]));
      for (const row of doc.submissions) {
        const created = new Date(row.createdAt);
        if (created > asOf) continue;
        const day = chicagoDate(created);
        if (day < from || day > to) continue;
        const campaignTag = row.attribution.campaignTag.trim();
        const utmCampaign = row.attribution.utmCampaign.trim();
        if (campaignTag && utmCampaign && campaignTag !== utmCampaign) continue;
        const exactTag = campaignTag || utmCampaign;
        if (exactTag && reportableCampaignToken(exactTag)) tagCounts.set(exactTag, (tagCounts.get(exactTag) ?? 0) + 1);
      }
      for (const { project, binding } of linked) {
        const row = submissions.get(binding.submissionId);
        // Custody already checked the content hash against the saved answers, form, and attribution.
        if (!row || row.formSnapshot.formId !== binding.formId || row.formVersion !== binding.formVersion ||
            row.formDigest !== binding.formDigest || row.contentHash !== binding.contentHash) {
          throw new Error("A paid job's original booking does not match.");
        }
        addCount(sourceLandingPath(row.attribution.landingUrl) || "landing-unavailable");
        const campaignTag = row.attribution.campaignTag.trim();
        const utmCampaign = row.attribution.utmCampaign.trim();
        if (campaignTag && utmCampaign && campaignTag !== utmCampaign) continue;
        const exactTag = campaignTag || utmCampaign;
        if (!exactTag || !reportableCampaignToken(exactTag)) continue;
        const matches = campaignsByTag.get(exactTag);
        if (matches?.length !== 1) {
          const rawSource = row.attribution.utmSource.trim().toLowerCase();
          const source = trackedCampaignSources.has(rawSource) ? rawSource : rawSource ? "other" : "unattributed";
          const rawContent = row.attribution.utmContent?.trim() ?? "";
          const content = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u.test(rawContent) ? rawContent : null;
          const tagTotals = unlinkedPaidTags.get(exactTag) ?? {
            jobs: 0, amounts: new Map<string, number>(), amountsAvailable: true,
            posts: new Map(), postsAvailable: true,
          };
          tagTotals.jobs += 1;
          const postKey = JSON.stringify([source, content]);
          const postRow = tagTotals.posts.get(postKey) ?? { source, content, jobs: 0, amounts: new Map<string, number>(), amountsAvailable: true };
          postRow.jobs += 1;
          tagTotals.posts.set(postKey, postRow);
          if (tagTotals.posts.size > 100) tagTotals.postsAvailable = false;
          const projectTotals = paidInvoiceTotalsByProject.get(project.id);
          if (!projectTotals?.length) {
            tagTotals.amountsAvailable = false;
            postRow.amountsAvailable = false;
          } else for (const total of projectTotals) {
            if (!/^[A-Z]{3}$/u.test(total.currency) || !Number.isSafeInteger(total.totalMinor) || total.totalMinor <= 0) {
              tagTotals.amountsAvailable = false;
              postRow.amountsAvailable = false;
              break;
            }
            const totalSum = (tagTotals.amounts.get(total.currency) ?? 0) + total.totalMinor;
            const postSum = (postRow.amounts.get(total.currency) ?? 0) + total.totalMinor;
            if (!Number.isSafeInteger(totalSum) || !Number.isSafeInteger(postSum)) {
              tagTotals.amountsAvailable = false;
              postRow.amountsAvailable = false;
              break;
            }
            tagTotals.amounts.set(total.currency, totalSum);
            postRow.amounts.set(total.currency, postSum);
          }
          unlinkedPaidTags.set(exactTag, tagTotals);
          continue;
        }
        const campaign = matches[0]!;
        const count = campaignCounts.get(campaign.id) ?? { campaignId: campaign.id, name: campaign.name, jobs: 0, amountsByCurrency: null, paidChannels: [], paidPosts: null };
        count.jobs += 1;
        campaignCounts.set(campaign.id, count);
        const rawSource = row.attribution.utmSource.trim().toLowerCase();
        const source = trackedCampaignSources.has(rawSource) ? rawSource : rawSource ? "other" : "unattributed";
        const sourceRows = campaignChannels.get(campaign.id) ?? new Map();
        const sourceRow = sourceRows.get(source) ?? { jobs: 0, amounts: new Map<string, number>(), amountsAvailable: true };
        sourceRow.jobs += 1;
        sourceRows.set(source, sourceRow);
        campaignChannels.set(campaign.id, sourceRows);
        const rawContent = row.attribution.utmContent?.trim() ?? "";
        const content = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u.test(rawContent) ? rawContent : null;
        const postKey = JSON.stringify([source, content]);
        const postRows = campaignPosts.get(campaign.id) ?? new Map();
        const postRow = postRows.get(postKey) ?? { source, content, jobs: 0, amounts: new Map<string, number>(), amountsAvailable: true };
        postRow.jobs += 1;
        postRows.set(postKey, postRow);
        campaignPosts.set(campaign.id, postRows);
        if (!campaignAmountsAvailable.has(campaign.id)) campaignAmountsAvailable.set(campaign.id, true);
        const projectTotals = paidInvoiceTotalsByProject.get(project.id);
        const totals = campaignAmounts.get(campaign.id) ?? new Map<string, number>();
        if (!projectTotals?.length) {
          campaignAmountsAvailable.set(campaign.id, false);
          sourceRow.amountsAvailable = false;
          postRow.amountsAvailable = false;
        }
        else for (const total of projectTotals) {
          if (!/^[A-Z]{3}$/u.test(total.currency) || !Number.isSafeInteger(total.totalMinor) || total.totalMinor <= 0) {
            campaignAmountsAvailable.set(campaign.id, false);
            sourceRow.amountsAvailable = false;
            postRow.amountsAvailable = false;
            break;
          }
          const sum = (totals.get(total.currency) ?? 0) + total.totalMinor;
          const sourceSum = (sourceRow.amounts.get(total.currency) ?? 0) + total.totalMinor;
          const postSum = (postRow.amounts.get(total.currency) ?? 0) + total.totalMinor;
          if (!Number.isSafeInteger(sum) || !Number.isSafeInteger(sourceSum) || !Number.isSafeInteger(postSum)) {
            campaignAmountsAvailable.set(campaign.id, false);
            sourceRow.amountsAvailable = false;
            postRow.amountsAvailable = false;
            break;
          }
          totals.set(total.currency, sum);
          sourceRow.amounts.set(total.currency, sourceSum);
          postRow.amounts.set(total.currency, postSum);
        }
        campaignAmounts.set(campaign.id, totals);
        if (postRows.size <= 100) campaignPostsAvailable.add(campaign.id);
        else campaignPostsAvailable.delete(campaign.id);
      }
      return viewFence();
    });
  const sources: PaidRequestSource[] = [...counts].map(([source, jobs]) => ({ source, jobs }))
    .sort((left, right) => left.source.localeCompare(right.source));
  const paidCampaigns = campaignEvidence
    ? [...campaignCounts.values()].map(row => ({
      ...row,
      amountsByCurrency: campaignAmountsAvailable.get(row.campaignId) && campaignAmounts.get(row.campaignId)?.size
        ? [...campaignAmounts.get(row.campaignId)!.entries()].map(([currency, totalMinor]) => ({ currency, totalMinor }))
          .sort((left, right) => left.currency.localeCompare(right.currency))
        : null,
      paidChannels: [...(campaignChannels.get(row.campaignId)?.entries() ?? [])].map(([source, group]) => ({
        source,
        jobs: group.jobs,
        amountsByCurrency: group.amountsAvailable && group.amounts.size
          ? [...group.amounts.entries()].map(([currency, totalMinor]) => ({ currency, totalMinor }))
            .sort((left, right) => left.currency.localeCompare(right.currency))
          : null,
      })).sort((left, right) => left.source.localeCompare(right.source)),
      paidPosts: campaignPostsAvailable.has(row.campaignId)
        ? [...(campaignPosts.get(row.campaignId)?.values() ?? [])].map(group => ({
          source: group.source,
          content: group.content,
          jobs: group.jobs,
          amountsByCurrency: group.amountsAvailable && group.amounts.size
            ? [...group.amounts.entries()].map(([currency, totalMinor]) => ({ currency, totalMinor }))
              .sort((left, right) => left.currency.localeCompare(right.currency))
            : null,
        })).sort((left, right) => left.source.localeCompare(right.source) || (left.content ?? "").localeCompare(right.content ?? ""))
        : null,
    })).sort((left, right) => left.name.localeCompare(right.name) || left.campaignId.localeCompare(right.campaignId))
    : linked.length ? null : [];
  const unlinkedCampaignTags: UnlinkedCampaignTag[] | null = campaignEvidence && unlinkedPaidTags.size <= 100
    ? [...new Set([...tagCounts.keys(), ...unlinkedPaidTags.keys()])].map(tag => {
      const paid = unlinkedPaidTags.get(tag);
      return {
        tag,
        requests: tagCounts.get(tag) ?? 0,
        matchingPlans: campaignsByTag.get(tag)?.length ?? 0,
        paidJobs: paid?.jobs ?? 0,
        amountsByCurrency: paid?.amountsAvailable && paid.amounts.size
          ? [...paid.amounts.entries()].map(([currency, totalMinor]) => ({ currency, totalMinor }))
            .sort((left, right) => left.currency.localeCompare(right.currency))
          : null,
        paidPosts: !paid ? [] : paid.postsAvailable
          ? [...paid.posts.values()].map(group => ({
            source: group.source,
            content: group.content,
            jobs: group.jobs,
            amountsByCurrency: group.amountsAvailable && group.amounts.size
              ? [...group.amounts.entries()].map(([currency, totalMinor]) => ({ currency, totalMinor }))
                .sort((left, right) => left.currency.localeCompare(right.currency))
              : null,
          })).sort((left, right) => left.source.localeCompare(right.source) || (left.content ?? "").localeCompare(right.content ?? ""))
          : null,
      };
    }).filter(row => row.matchingPlans !== 1)
      .sort((left, right) => right.paidJobs - left.paidJobs || right.requests - left.requests || left.tag.localeCompare(right.tag))
      .slice(0, 100)
    : null;
  return {
    sources, paidCampaigns, unlinkedCampaignTags,
    async assertCurrent() {
      await assertCurrentManager();
      bookingFence?.assertCurrent();
      campaignEvidence?.assertCurrent();
      planFence.assertCurrent();
    },
  };
}

export function registerChicagoShotsProjectOutcomesRoutes(app: FastifyInstance, options: Omit<OutcomesOptions, "asOf" | "days"> & AttributionOptions & {
  now?: () => Date;
} = {}) {
  const prepared = new WeakMap<FastifyRequest, {
    body: object;
    attribution: Awaited<ReturnType<typeof preparePaidRequestSources>>;
  }>();
  app.get("/api/business-workspaces/chicagoshots/project-outcomes", {
    onRequest: async (_request, reply) => { reply.header("Cache-Control", "private, no-store"); },
    onSend: async (request, reply, payload) => {
      const pending = prepared.get(request);
      if (!pending) return payload;
      prepared.delete(request);
      try {
        await pending.attribution.assertCurrent();
        reply.removeHeader("content-length");
        return JSON.stringify({ ...pending.body, paidRequestSources: pending.attribution.sources, paidCampaigns: pending.attribution.paidCampaigns,
          unlinkedCampaignTags: pending.attribution.unlinkedCampaignTags });
      } catch {
        return payload;
      }
    },
  }, async (request, reply) => {
    const session = requireAccessSession(request, reply);
    if (!session) return reply;
    if (session.businessTenantId !== tenantId || !businessCanManage(session, tenantId)) {
      return reply.code(403).send({ ok: false, error: "ChicagoShots owner or admin access is required to view project outcomes." });
    }
    const query = outcomesQuery.safeParse(request.query);
    if (!query.success) {
      return reply.code(400).send({ ok: false, error: "Choose a 30-day or 90-day window." });
    }
    try {
      const asOf = options.now?.() ?? new Date();
      const { report, paidProjects, paidInvoiceTotalsByProject } = await readChicagoShotsProjectOutcomeEvidence({ ...options, days: query.data.days, asOf });
      const body = { ok: true, tenant_id: tenantId, ...report, paidRequestSources: report.paidWork?.jobs === 0 ? [] : null,
        paidCampaigns: report.paidWork?.jobs === 0 ? [] : null, unlinkedCampaignTags: null };
      if (report.paidWork && request.headers["x-phantomforce-business"] === tenantId &&
          session.userId && session.authSessionId && session.id === "db:" + session.authSessionId) {
        const actor: ProjectBookingActor = { tenantId, userId: session.userId, authSessionId: session.authSessionId };
        const attribution = await preparePaidRequestSources(actor, paidProjects, paidInvoiceTotalsByProject, options, report.from, report.to, asOf).catch(() => null);
        if (attribution) prepared.set(request, { body, attribution });
      }
      return body;
    } catch {
      return reply.code(503).send({ ok: false, error: "Saved project outcomes could not be verified." });
    }
  });
}
