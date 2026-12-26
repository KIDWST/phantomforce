import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { CHICAGOSHOTS_WEBSITE_SOURCES, renderChicagoShotsTrafficSources } from "../app/js/chicagoshots-website-activity.js";
import { chicagoShotsMetricoolPostSnapshot, chicagoShotsPostSnapshot } from "../app/js/chicagoshots-social-attribution.js";
import { checkedPaidCampaigns, checkedStudioPaidCampaignOutcomes, paidCampaignsMarkup, unlinkedCampaignTagsMarkup } from "../app/js/chicagoshots-project-outcomes.js";
import { buildChicagoShotsCampaignLink, isTrackableChicagoShotsCampaignTag, isUniqueChicagoShotsCampaignTag, resolveChicagoShotsCampaignTag } from "../app/js/chicagoshots-campaign-link.js";
import { checkedReport as checkedJobFinanceReport, resultsMarkup as renderJobFinanceReport } from "../app/js/chicagoshots-job-finance-report.js";

const main = readFileSync(new URL("../app/js/main.js", import.meta.url), "utf8");
const studio = readFileSync(new URL("../app/js/chicagoshots-studio.js", import.meta.url), "utf8");
const metricoolPerformance = readFileSync(new URL("../app/js/chicagoshots-metricool-performance.js", import.meta.url), "utf8");
const projectCampaigns = readFileSync(new URL("../app/js/project-campaigns.js", import.meta.url), "utf8");
const outcomes = readFileSync(new URL("../app/js/chicagoshots-project-outcomes.js", import.meta.url), "utf8");
const websiteDesk = readFileSync(new URL("../app/js/chicagoshots-website-desk.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../app/chicagoshots-studio.css", import.meta.url), "utf8");
const server = readFileSync(new URL("../server/src/index.ts", import.meta.url), "utf8");
const campaignStore = readFileSync(new URL("../server/src/phantom-ai/chicagoshots-campaign-store.ts", import.meta.url), "utf8");
const gmailEvidence = readFileSync(new URL("../server/src/phantom-ai/chicagoshots-gmail-evidence.ts", import.meta.url), "utf8");
const storage = readFileSync(new URL("../server/src/phantom-ai/content-asset-storage.ts", import.meta.url), "utf8");

const jobFinanceFixture = {
  ok: true, tenant_id: "client-chicagoshots", today: "2030-04-04",
  sources: { invoices: true, ledger: true }, currencies: ["USD"], currency: "USD",
  page: 1, total: 1, page_size: 20,
  items: [{ id: "job-estimate", title: "Recorded job", clientLabel: "Saved client",
    invoiced_minor: 30_000, received_minor: 20_000, outstanding_minor: 10_000,
    expenses_minor: 5_000, owner_labor_minor: 8_000, net_cash_minor: 15_000,
    contribution_after_owner_labor_minor: 7_000 }],
};
const checkedJobFinance = checkedJobFinanceReport(jobFinanceFixture, "client-chicagoshots");
assert.equal(checkedJobFinance.items[0].contribution_after_owner_labor_minor, 7_000,
  "The report verifies cash contribution after recorded owner time");
const jobFinanceMarkup = renderJobFinanceReport(checkedJobFinance);
assert.match(jobFinanceMarkup, /Owner time estimate[\s\S]*After owner time/u);
assert.match(jobFinanceMarkup, /After owner time is an estimate, not profit/u);
assert.throws(() => checkedJobFinanceReport({
  ...jobFinanceFixture,
  items: [{ ...jobFinanceFixture.items[0], contribution_after_owner_labor_minor: 7_001 }],
}, "client-chicagoshots"), /Saved job finances could not be verified/u,
"The report rejects an after-owner-time total that does not match the saved records");
const ownerTimeOnly = checkedJobFinanceReport({
  ...jobFinanceFixture, sources: { invoices: false, ledger: false },
  items: [{ ...jobFinanceFixture.items[0], invoiced_minor: null, received_minor: null,
    outstanding_minor: null, expenses_minor: null, net_cash_minor: null, contribution_after_owner_labor_minor: null }],
}, "client-chicagoshots");
assert.equal(ownerTimeOnly.items[0].owner_labor_minor, 8_000,
  "Owner-time evidence stays visible when invoice and ledger sources are unavailable");
const noOwnerTime = checkedJobFinanceReport({
  ...jobFinanceFixture,
  items: [{ ...jobFinanceFixture.items[0], owner_labor_minor: null, contribution_after_owner_labor_minor: null }],
}, "client-chicagoshots");
assert.match(renderJobFinanceReport(noOwnerTime), /Not recorded/u,
  "The report distinguishes unrecorded owner time from zero or unavailable evidence");
const legacyJobFinanceRow = { ...jobFinanceFixture.items[0] };
delete legacyJobFinanceRow.owner_labor_minor;
delete legacyJobFinanceRow.contribution_after_owner_labor_minor;
const legacyJobFinance = checkedJobFinanceReport({ ...jobFinanceFixture, items: [legacyJobFinanceRow] }, "client-chicagoshots");
assert.equal(legacyJobFinance.ownerLaborAvailable, false,
  "A rolling deployment identifies when the older API does not include owner-time estimates");
assert.match(renderJobFinanceReport(legacyJobFinance), /Unavailable/u,
  "An older API is not misrepresented as having no owner time recorded");

assert.match(main, /chicagoshots:\s*\{\s*title: "ChicagoShots Studio"[\s\S]{0,160}render:\s*\(body\)\s*=>\s*\{\s*const focusCampaignId = pendingChicagoShotsCampaignFocus;\s*pendingChicagoShotsCampaignFocus = "";\s*return renderChicagoShotsStudio\(body,/u,
  "Studio consumes a selected campaign focus before rendering its linked project view.");
assert.match(main, /return renderChicagoShotsStudio\(body,\s*\{[\s\S]{0,2000}focusCampaignId,/u,
  "The selected campaign focus is passed into the ChicagoShots Studio renderer.");
assert.match(main, /chicagoshots-studio\.css\?v=phantom-live-[0-9-]+/u);
assert.doesNotMatch(main, /\{ id: "chicagoshots",\s+label: "ChicagoShots"/u, "ChicagoShots remains an organization workspace, not public platform navigation.");
assert.match(studio, /Upload a batch[\s\S]*data-cs-upload-input[\s\S]*multiple/u);
assert.match(studio, /Route this batch to[\s\S]*data-cs-upload-campaign[\s\S]*campaign_id/u);
assert.match(studio, /outcomes\?\.assets_total[\s\S]*attributed inquiries/u);
assert.match(studio, /outcomes\?\.social_publications[\s\S]*verified posts[\s\S]*direct scheduled[\s\S]*manual records[\s\S]*direct needs attention/u);
assert.match(studio, /data-cs-publish-campaign[\s\S]*Create linked post/u);
assert.match(studio, /metricool-publisher[\s\S]*preserveOnForbidden/u);
assert.match(studio, /Metricool scheduled[\s\S]*Metricool needs attention[\s\S]*Metricool in progress/u);
assert.match(studio, /data-cs-refresh-metricool/u);
assert.match(studio, /metricool-publisher\/readback/u);
assert.match(studio, /Metricool verified live/u);
assert.match(studio, /safeMetricoolPostUrl[\s\S]*Open \$\{esc\(post\.network\)\} post/u);
assert.match(studio, /safeMetricoolPostUrl\(target\.publication\?\.publicUrl[\s\S]*target\.publication\?\.status === 'PUBLISHED' && publicUrl/u,
  'Campaigns count a Metricool post as live only when its exact result includes a public link.');
assert.match(studio, /createFacebookPagesClient[\s\S]*createInstagramClient[\s\S]*readNativePostSnapshots/u,
  'Studio reads only its tenant-scoped saved social post observations for attribution.');
assert.match(studio, /chicagoShotsPostSnapshot\(target, data\.nativePostSnapshots/u,
  'Campaign metrics attach only to the confirmed published post target.');
assert.match(studio, /readChicagoShotsMetricoolPerformance\([\s\S]*submissions: result\.submissions/u,
  "Studio and project records share the same exact-post performance reader.");
assert.match(metricoolPerformance, /client\.videos\(expectedVersion, network, 365\)/u,
  "The explicit post refresh requests bounded Metricool content analytics for a one-year window.");
assert.match(studio, /chicagoShotsMetricoolPostSnapshot\(target, data\.metricoolPerformance\?\.reports/u,
  "Metricool performance attaches only to a matching published post row.");
assert.match(projectCampaigns, /chicagoShotsMetricoolPostSnapshot\(post\.target, metricoolPerformance\.reports/u,
  "Project campaign records attach exact Metricool post evidence to saved published links.");
assert.match(projectCampaigns, /fresh post metrics \$\{matchedPostCount\}\/\$\{postEvidence\.length\}/u,
  "Project campaign records show how many published posts have fresh matching measurements.");
assert.deepEqual(checkedPaidCampaigns([{ campaignId: "saved-campaign", name: "Sports campaign", jobs: 2 }], 3),
  [{ campaignId: "saved-campaign", name: "Sports campaign", jobs: 2, amountsByCurrency: null, paidChannels: null, paidPosts: null }], "Paid campaign summaries retain the exact saved campaign ID and accept only a bounded subset of paid jobs.");
assert.deepEqual(checkedPaidCampaigns([{ campaignId: "saved-campaign", name: "Sports campaign", jobs: 2, amountsByCurrency: [{ currency: "USD", totalMinor: 12500 }] }], 3),
  [{ campaignId: "saved-campaign", name: "Sports campaign", jobs: 2, amountsByCurrency: [{ currency: "USD", totalMinor: 12500 }], paidChannels: null, paidPosts: null }], "Paid campaign invoice totals are retained by currency.");
assert.deepEqual(checkedPaidCampaigns([{ campaignId: "saved-campaign", name: "Sports campaign", jobs: 2, paidChannels: [
  { source: "email", jobs: 1, amountsByCurrency: [{ currency: "USD", totalMinor: 2500 }] },
  { source: "instagram", jobs: 1, amountsByCurrency: [{ currency: "USD", totalMinor: 10000 }] },
] }], 3)?.[0]?.paidChannels, [
  { source: "email", jobs: 1, amountsByCurrency: [{ currency: "USD", totalMinor: 2500 }] },
  { source: "instagram", jobs: 1, amountsByCurrency: [{ currency: "USD", totalMinor: 10000 }] },
], "Paid outcomes preserve only bounded tracked source categories with their own invoice totals.");
assert.deepEqual(checkedPaidCampaigns([{ campaignId: "saved-campaign", name: "Sports campaign", jobs: 2, paidPosts: [
  { source: "instagram", content: "gq-reel-01", jobs: 1, amountsByCurrency: [{ currency: "USD", totalMinor: 10000 }] },
  { source: "instagram", content: "gq-photo-02", jobs: 1, amountsByCurrency: [{ currency: "USD", totalMinor: 2500 }] },
] }], 3)?.[0]?.paidPosts, [
  { source: "instagram", content: "gq-reel-01", jobs: 1, amountsByCurrency: [{ currency: "USD", totalMinor: 10000 }] },
  { source: "instagram", content: "gq-photo-02", jobs: 1, amountsByCurrency: [{ currency: "USD", totalMinor: 2500 }] },
], "Paid post labels retain exact source, job counts, and invoice totals.");
assert.equal(checkedPaidCampaigns([{ campaignId: "saved-campaign", name: "Sports campaign", jobs: 2, paidPosts: [
  { source: "instagram", content: "gq-reel-01", jobs: 1, amountsByCurrency: null },
] }], 3), null, "Post-label groups must account for every matched paid job.");
assert.equal(checkedPaidCampaigns([{ campaignId: "saved-campaign", name: "Sports campaign", jobs: 1, paidPosts: [
  { source: "instagram", content: "<img>", jobs: 1, amountsByCurrency: null },
] }], 3), null, "Untrusted post labels cannot enter the owner-facing report.");
assert.equal(checkedPaidCampaigns([{ campaignId: "saved-campaign", name: "Sports campaign", jobs: 2, paidChannels: [
  { source: "instagram", jobs: 1, amountsByCurrency: null },
] }], 3), null, "Paid source groups must account for every paid job in the campaign.");
assert.equal(checkedPaidCampaigns([{ campaignId: "saved-campaign", name: "Sports campaign", jobs: 1, paidChannels: [
  { source: "<img>", jobs: 1, amountsByCurrency: null },
] }], 3), null, "Untrusted source labels cannot enter the owner-facing report.");
assert.equal(checkedPaidCampaigns([{ campaignId: "saved-campaign", name: "Sports campaign", jobs: 2, amountsByCurrency: [{ currency: "usd", totalMinor: 12500 }] }], 3), null,
  "Malformed or unverified currency totals are rejected.");
assert.equal(checkedPaidCampaigns([{ campaignId: "saved-campaign", name: "Sports campaign", jobs: 4 }], 3), null,
  "Campaign attribution cannot exceed verified paid jobs.");
assert.equal(checkedPaidCampaigns([{ campaignId: "x", name: "<img src=x>", jobs: 1 }, { campaignId: "x", name: "Duplicate", jobs: 1 }], 2), null,
  "Duplicate campaign rows are rejected before rendering.");
const instagramCampaignLink = new URL(buildChicagoShotsCampaignLink("FVPD.Winter 2026/Media#1", "Instagram"));
assert.equal(instagramCampaignLink.searchParams.get("pf_campaign"), "FVPD.Winter 2026/Media#1");
assert.equal(instagramCampaignLink.searchParams.get("utm_campaign"), "FVPD.Winter 2026/Media#1");
assert.equal(instagramCampaignLink.searchParams.get("utm_source"), "instagram");
assert.equal(instagramCampaignLink.searchParams.get("utm_medium"), "organic-social");
assert.equal(instagramCampaignLink.hash, "#contact");
const emailCampaignLink = new URL(buildChicagoShotsCampaignLink("fvpd-winter-basketball", "Email"));
assert.equal(resolveChicagoShotsCampaignTag(emailCampaignLink.href), "fvpd-winter-basketball", "A full ChicagoShots tracked link resolves to its saved campaign tag.");
assert.equal(resolveChicagoShotsCampaignTag("fvpd-winter-basketball"), "fvpd-winter-basketball", "A raw campaign tag remains accepted.");
assert.equal(resolveChicagoShotsCampaignTag("  "), "", "A blank tag still lets PhantomForce create one.");
assert.throws(() => resolveChicagoShotsCampaignTag("https://evil.invalid/?pf_campaign=fvpd-winter-basketball"), /chicagoshots\.com/u);
assert.throws(() => resolveChicagoShotsCampaignTag("https://chicagoshots.com/?pf_campaign=first&utm_campaign=second"), /do not match/u);
assert.throws(() => resolveChicagoShotsCampaignTag("https://chicagoshots.com/?pf_campaign=first&pf_campaign=first"), /duplicate or empty/u);
const postCampaignLink = new URL(buildChicagoShotsCampaignLink("fvpd-winter-basketball", "Instagram", "gq-media-reel-1"));
const sportsCampaignLink = new URL(buildChicagoShotsCampaignLink("fvpd-winter-basketball", "Email", "", "sports"));
assert.equal(postCampaignLink.searchParams.get("utm_content"), "gq-media-reel-1");
assert.equal(sportsCampaignLink.pathname, "/sports/");
assert.equal(sportsCampaignLink.searchParams.get("pf_campaign"), "fvpd-winter-basketball");
assert.equal(sportsCampaignLink.searchParams.get("utm_source"), "email");
assert.equal(sportsCampaignLink.searchParams.get("utm_campaign"), "fvpd-winter-basketball");
assert.equal(sportsCampaignLink.hash, "", "Sports links show the portfolio before the inquiry route.");
assert.throws(() => buildChicagoShotsCampaignLink("fvpd-winter-basketball", "Instagram", "private label"), TypeError);
assert.throws(() => buildChicagoShotsCampaignLink("fvpd-winter-basketball", "Email", "", "../request"), TypeError);
assert.equal(emailCampaignLink.searchParams.get("utm_source"), "email");
assert.equal(emailCampaignLink.searchParams.get("utm_medium"), "outreach");
assert.throws(() => buildChicagoShotsCampaignLink("bad\nvalue", "Email"), TypeError);
const escapedCampaignMarkup = paidCampaignsMarkup([{ name: "<img src=x onerror=alert(1)>", jobs: 1, paidPosts: [
  { source: "instagram", content: "<img>", jobs: 1, amountsByCurrency: null },
] }]);
assert.match(escapedCampaignMarkup, /&lt;img src=x onerror=alert\(1\)&gt;/u);
assert.match(escapedCampaignMarkup, /Instagram · &lt;img&gt;/u);
assert.doesNotMatch(escapedCampaignMarkup, /<img/u, "Campaign labels are escaped before rendering.");
const escapedUnlinkedCampaignMarkup = unlinkedCampaignTagsMarkup([{ tag: "<img src=x>", requests: 1, matchingPlans: 0,
  paidJobs: 1, amountsByCurrency: [{ currency: "USD", totalMinor: 500 }],
  paidPosts: [{ source: "email", content: "newsletter-01", jobs: 1, amountsByCurrency: [{ currency: "USD", totalMinor: 500 }] }] }]);
assert.match(escapedUnlinkedCampaignMarkup, /data-cs-use-campaign-tag="&lt;img src=x&gt;"/u);
assert.match(escapedUnlinkedCampaignMarkup, /1 fully paid job/u);
assert.match(escapedUnlinkedCampaignMarkup, /Email · newsletter-01: 1 job/u);
assert.doesNotMatch(escapedUnlinkedCampaignMarkup, /<img/u, "Unlinked campaign tags are escaped before rendering.");
const paidTo = "2026-12-18";
const paidFrom = new Date(Date.parse(`${paidTo}T00:00:00Z`) - 89 * 86_400_000).toISOString().slice(0, 10);
const verifiedPaidReport = {
  ok: true, tenant_id: "client-chicagoshots", days: 90, from: paidFrom, to: paidTo,
  projectsStarted: 3, projectCreationDays: 3, projectsCompleted: 3, projectsDelivered: 3,
  projectsInvoiced: 3, projectsCollected: 3, projectsMissingIssueDate: 0,
  paidWork: { jobs: 3, repeatClients: 1 }, paidRequestSources: [{ source: "/sports", jobs: 3 }],
  paidCampaigns: [{ campaignId: "saved-campaign", name: "Sports campaign", jobs: 2, amountsByCurrency: [{ currency: "USD", totalMinor: 12500 }], paidChannels: [
    { source: "email", jobs: 1, amountsByCurrency: [{ currency: "USD", totalMinor: 2500 }] },
    { source: "instagram", jobs: 1, amountsByCurrency: [{ currency: "USD", totalMinor: 10000 }] },
  ], paidPosts: [
    { source: "email", content: null, jobs: 1, amountsByCurrency: [{ currency: "USD", totalMinor: 2500 }] },
    { source: "instagram", content: "gq-reel-01", jobs: 1, amountsByCurrency: [{ currency: "USD", totalMinor: 10000 }] },
  ] }],
  unlinkedCampaignTags: [{ tag: "unmatched-email-tag", requests: 1, matchingPlans: 0, paidJobs: 1,
    amountsByCurrency: [{ currency: "USD", totalMinor: 2500 }],
    paidPosts: [{ source: "email", content: "email-followup-01", jobs: 1, amountsByCurrency: [{ currency: "USD", totalMinor: 2500 }] }] }],
};
const checkedPaidOutcomes = checkedStudioPaidCampaignOutcomes(verifiedPaidReport, [
  { id: "saved-campaign", provenance: "saved_plan" },
]);
assert.ok(checkedPaidOutcomes, "A valid paid job under an unmatched campaign tag remains a valid outcomes report.");
assert.deepEqual({ jobsByCampaign: { ...checkedPaidOutcomes.jobsByCampaign }, amountsByCampaign: { ...checkedPaidOutcomes.amountsByCampaign }, channelsByCampaign: { ...checkedPaidOutcomes.channelsByCampaign }, postsByCampaign: { ...checkedPaidOutcomes.postsByCampaign } },
  { jobsByCampaign: { "saved-campaign": 2 }, amountsByCampaign: { "saved-campaign": [{ currency: "USD", totalMinor: 12500 }] }, channelsByCampaign: { "saved-campaign": verifiedPaidReport.paidCampaigns[0].paidChannels }, postsByCampaign: { "saved-campaign": verifiedPaidReport.paidCampaigns[0].paidPosts } }, "Only verified paid jobs, invoice values, tracked channels, and exact post labels matched to current saved campaign IDs enter Studio.");
assert.equal(checkedStudioPaidCampaignOutcomes({ ...verifiedPaidReport, paidCampaigns: null }, [
  { id: "saved-campaign", provenance: "saved_plan" },
]), null, "Missing attribution evidence stays unavailable instead of becoming zero.");
assert.equal(checkedStudioPaidCampaignOutcomes(verifiedPaidReport, [
  { id: "different-campaign", provenance: "saved_plan" },
]), null, "A campaign report cannot attach to a plan whose saved identity changed.");
const observedAt = "2026-12-18T18:00:00.000Z";
const snapshotTarget = { network: "instagram", publication: { status: "PUBLISHED", publicUrl: "https://www.instagram.com/p/AbC_123/?utm_source=planner" } };
const savedInstagramPost = { sourceUrl: "https://www.instagram.com/p/AbC_123/", observedAt, expiresAt: "2026-12-20T18:00:00.000Z", likeCount: { state: "ready", value: 24, observedAt, expiresAt: "2026-12-20T18:00:00.000Z" } };
assert.deepEqual(chicagoShotsPostSnapshot(snapshotTarget, [savedInstagramPost], Date.parse("2026-12-18T20:00:00.000Z"))?.metrics,
  [{ label: "Likes", value: 24, observedAt }], "A fresh Instagram post snapshot links by exact canonical permalink.");
assert.equal(chicagoShotsPostSnapshot(snapshotTarget, [{ ...savedInstagramPost, sourceUrl: "https://www.instagram.com/p/Other/" }], Date.parse("2026-12-18T20:00:00.000Z")), null,
  "A different post never inherits the observed likes.");
assert.equal(chicagoShotsPostSnapshot({ ...snapshotTarget, publication: { ...snapshotTarget.publication, status: "SCHEDULED" } }, [savedInstagramPost]), null,
  "Scheduled posts do not present cached engagement as live performance.");
assert.equal(chicagoShotsPostSnapshot(snapshotTarget, [{ ...savedInstagramPost, likeCount: { ...savedInstagramPost.likeCount, expiresAt: observedAt } }], Date.parse("2026-12-18T20:00:00.000Z")), null,
  "Expired observations are excluded.");
assert.equal(chicagoShotsPostSnapshot(snapshotTarget, [savedInstagramPost, savedInstagramPost], Date.parse("2026-12-18T20:00:00.000Z")), null,
  "Ambiguous duplicate source rows fail closed.");
assert.deepEqual(chicagoShotsPostSnapshot({ network: "facebook", publication: { status: "PUBLISHED", publicUrl: "https://www.facebook.com/permalink.php?story_fbid=42&id=81" } }, [
  { sourceUrl: "https://www.facebook.com/permalink.php?id=81&story_fbid=42", observedAt, expiresAt: "2026-12-20T18:00:00.000Z", totalReactions: { state: "ready", value: 31, observedAt, expiresAt: "2026-12-20T18:00:00.000Z" }, likesIncludingCare: { state: "ready", value: 28, observedAt, expiresAt: "2026-12-20T18:00:00.000Z" } },
], Date.parse("2026-12-18T20:00:00.000Z"))?.metrics, [
  { label: "Reactions", value: 31, observedAt }, { label: "Likes incl. Care", value: 28, observedAt },
], "Facebook metrics match the exact page and story identifiers, regardless of query ordering.");
assert.equal(chicagoShotsPostSnapshot({ network: "instagram", publication: { status: "PUBLISHED", publicUrl: "https://evil.example/p/AbC_123/" } }, [savedInstagramPost]), null,
  "Untrusted post links cannot attach a social snapshot.");
const metricoolObservedAt = "2026-12-18T18:00:00.000Z";
const youtubePost = { network: "youtube", publication: { status: "PUBLISHED", publicUrl: "https://youtu.be/AbC123_XY" } };
const youtubeReport = { network: "youtube", observedAt: metricoolObservedAt, rows: [{ network: "youtube", contentId: "AbC123_XY", url: "https://www.youtube.com/watch?v=AbC123_XY", metrics: [
  { id: "YTVV06", label: "Views", name: "Views", unit: "count", value: 513, aggregation: "SUM" },
  { id: "YTVV07", label: "Watch time", name: "Watch time", unit: "minutes", value: 18, aggregation: "SUM" },
] }] };
assert.deepEqual(chicagoShotsMetricoolPostSnapshot(youtubePost, [youtubeReport], Date.parse("2026-12-18T20:00:00.000Z"))?.metrics.map(({ label, value, unit, observedAt: stamp }) => ({ label, value, unit, observedAt: stamp })), [
  { label: "Views", value: 513, unit: "count", observedAt: metricoolObservedAt },
  { label: "Watch time", value: 18, unit: "minutes", observedAt: metricoolObservedAt },
], "Metricool performance joins a confirmed post by exact canonical video identity and keeps its units and observation time.");
assert.equal(chicagoShotsMetricoolPostSnapshot(youtubePost, [{ ...youtubeReport, rows: [{ ...youtubeReport.rows[0], url: "https://youtu.be/a-different-video" }] }], Date.parse("2026-12-18T20:00:00.000Z")), null,
  "Metricool metrics from a different video never attach to this post.");
assert.equal(chicagoShotsMetricoolPostSnapshot(youtubePost, [youtubeReport], Date.parse("2026-12-19T18:00:00.000Z")), null,
  "Metricool performance observations expire after 24 hours.");
assert.equal(chicagoShotsMetricoolPostSnapshot({ ...youtubePost, publication: { ...youtubePost.publication, status: "SCHEDULED" } }, [youtubeReport]), null,
  "Scheduled posts cannot inherit Metricool content metrics.");
assert.match(css, /\.cs-metricool-live[\s\S]*#ee3348/u);
assert.match(studio, /openTab\.v1", "publish"/u);
assert.match(studio, /copyCampaignLink[\s\S]*buildChicagoShotsCampaignLink[\s\S]*data-cs-copy-campaign/u);
assert.match(studio, /campaign\.serviceLine === "Sports \+ athletes" \|\| isBuyerOutreachCampaign\(campaign\) \? "sports" : "home"/u,
  "Saved sports and buyer-discovery plans link to the sports portfolio while other plans keep the homepage destination.");
assert.match(studio, /data-cs-link-source[\s\S]*Copy tracked link/u);
assert.match(studio, /Save campaign to create a tracked link/u);
assert.match(css, /\.cs-attribution-row select/u);
assert.match(studio, /Attribution shows real matched inquiries only\./u);
const replyDraftQueueRoute = server.slice(server.indexOf('app.post("/phantom-ai/ops/chicagoshots/reply-drafts/queue"'), server.indexOf('app.patch("/phantom-ai/ops/chicagoshots/proposal-history/:id/status"'));
assert.match(replyDraftQueueRoute, /createWorkspaceApproval[\s\S]*external_send:\s*false[\s\S]*Approval records a decision; it does not send a message/u,
  "The retained reply-draft endpoint only creates an approval and never sends an external message.");
assert.match(main, /function openMetricoolScheduling\(\)[\s\S]{0,320}workspaceStorageSetItem\('pf\.contenthub\.openTab\.v1', 'publish'\);\s+routeWorkspace\('content'\)/u);
assert.match(main, /renderChicagoShotsStudio\(body,\s*\{\s*\.\.\.mediaOpts\(\),\s*onOpenScheduling: openMetricoolScheduling,\s*onOpenAccounting: openChicagoShotsAccounting\b/u);
assert.match(main, /STUDIO_ACCOUNTING_SECTIONS = \{ invoices: '\[data-saved-invoices\]', receipts: '\[data-finance-receipts\]' \}/u);
assert.match(main, /function openChicagoShotsAccounting\(section\)[\s\S]*?selectAccountingTab\('overview'\);\s*if \(section === 'invoices'\) selectSavedInvoiceStatus\('all'\);\s*return routeWorkspace\('money', true, STUDIO_ACCOUNTING_SECTIONS\[section\]\)/u);
assert.doesNotMatch(studio, /popup\.opener = null|social-oauth\/start/u, "Studio must route to the one authenticated Social account flow.");
assert.match(studio, /content\/assets\/\$\{encodeURIComponent\(id\)\}\/thumbnail/u);
assert.match(studio, /local-assets\/refresh[\s\S]*Rescan camera folder/u);
assert.match(studio, /class="cs-eyebrow">CAMPAIGNS[\s\S]*Plans & outcomes/u);
assert.match(studio, /data-cs-new-campaign[\s\S]*Campaign blueprint[\s\S]*Sports \+ athletes[\s\S]*Athletics buyer outreach[\s\S]*Business buyer discovery/u);
assert.match(studio, /data-cs-campaign-template[\s\S]*data-cs-campaign-buyer-contact-field[\s\S]*name="contact_ids"/u,
  "The campaign builder exposes CRM contacts before saving a buyer outreach plan.");
assert.match(studio, /isBuyerOutreachTemplate\(template\) && !contactIds\.length[\s\S]*Choose at least one CRM contact/u,
  "Buyer outreach cannot be created from Studio without first choosing a CRM contact.");
assert.match(studio, /contact_ids:\s*contactIds/u,
  "The selected contact IDs travel with the campaign create request.");
assert.match(studio, /data-cs-campaign-template[\s\S]*data-cs-campaign-buyer-contact-select[\s\S]*select\.required = isBuyerOutreach && !select\.disabled/u,
  "Buyer-contact selection becomes visible and required only for buyer outreach plans.");
assert.match(studio, /const isBuyerOutreach = isBuyerOutreachCampaign\(campaign\)/u);
assert.match(studio, /Select the CRM contacts tied to this outreach\./u,
  "Buyer-discovery plans use generic CRM contact language rather than school-only labels.");
assert.match(studio, /isBuyerOutreach \? '' : `<button type="button" data-cs-publish-campaign/u,
  "Email outreach plans do not offer social publishing actions.");
assert.match(studio, /data-cs-campaign-form[\s\S]*Campaign tracking tag or link[\s\S]*Paste the full chicagoshots\.com link you already sent[\s\S]*leave this blank and PhantomForce will create one[\s\S]*Create campaign engine/u);
assert.match(studio, /name="attribution_tag" maxlength="2048"/u);
assert.match(outcomes, /data-cs-use-campaign-tag[\s\S]*Create a campaign with this tag/u);
assert.match(studio, /useCampaignTag\(tag\)[\s\S]*campaignAttributionTag = tag[\s\S]*focus\(\{\s*preventScroll:\s*true\s*\}\)/u);
assert.match(studio, /resolveChicagoShotsCampaignTag\(values\.get\("attribution_tag"\)\)[\s\S]*attribution_tag:\s*attributionTag/u);
assert.match(studio, /api\("\/phantom-ai\/ops\/chicagoshots\/campaigns"[\s\S]*method: "POST"/u);
assert.match(studio, /Creates an internal plan only\. No post, email, or CRM message is sent\./u);
assert.match(studio, /campaigns\/\$\{encodeURIComponent\(campaignId\)\}\/deliverables[\s\S]*ready_for_review/u);
assert.match(server, /api\/public\/chicagoshots\/inquiries[\s\S]*createWorkspaceApproval/u);
assert.match(server, /post\("\/phantom-ai\/ops\/chicagoshots\/campaigns"[\s\S]*createChicagoShotsCampaign/u);
assert.match(server, /buyerOutreach && !contactIds\.length[\s\S]*Link at least one saved ChicagoShots CRM contact/u,
  "The API also blocks unlinked buyer plans, even if the browser validation is bypassed.");
assert.match(server, /createChicagoShotsCampaign\(\{[\s\S]*projectId:\s*project\?\.id \?\? null,\s*contactIds,/u,
  "The backend stores selected CRM contacts as part of the initial campaign save.");
assert.match(server, /get\("\/phantom-ai\/ops\/chicagoshots\/campaign-options"[\s\S]*provenance === "saved_plan"/u);
assert.match(server, /get\("\/phantom-ai\/ops\/chicagoshots\/campaign-contact-options"[\s\S]*canManageWorkspaceModules[\s\S]*select: \{ id: true, name: true, organization: true, status: true, type: true, crmStage: true \}/u,
  "Only ChicagoShots managers can read the minimal CRM contact labels used by outreach plans.");
assert.match(server, /campaigns\/:campaignId\/contacts[\s\S]*orgId: CHICAGOSHOTS_WORKSPACE_ID, id: \{ in: contactIds \}[\s\S]*updateChicagoShotsCampaignContacts/u,
  "Outreach contact links are checked against the ChicagoShots tenant before being stored.");
assert.match(studio, /campaign-contact-options[\s\S]*updateCampaignContacts[\s\S]*data-cs-campaign-contact-form[\s\S]*Save contacts/u,
  "Studio lets the owner link saved CRM contacts directly to athletics outreach.");
assert.match(server, /campaigns\/:campaignId\/contacts\/:contactId\/outcome[\s\S]*orgId: CHICAGOSHOTS_WORKSPACE_ID, id: contactId[\s\S]*updateChicagoShotsCampaignContactOutcome/u,
  "Outreach outcomes can be recorded only against verified ChicagoShots CRM contacts.");
assert.match(server, /contacts\/:contactId\/sent-evidence[\s\S]*nativeGmailService\.runtime\(\)\.sentMessageEvidence[\s\S]*recordChicagoShotsCampaignGmailSentEvidence/u,
  "A linked sent message is revalidated from the current native Gmail cache before it becomes campaign evidence.");
assert.match(server, /item\.hasBcc !== false[\s\S]*chicagoShotsSentRecipientMatches\(item\.headers, linked\.contact\.email\)/u,
  "Unknown or hidden-copy recipient state cannot be treated as one-to-one evidence.");
assert.match(gmailEvidence, /to\.length === 1 && to\[0\] === expected && cc\.length === 0 && bcc\.length === 0/u,
  "Only messages sent to exactly one linked contact, without other copied recipients, can be surfaced to Studio.");
assert.match(campaignStore, /gmailSentEvidence[\s\S]*verified_gmail_message[\s\S]*already_linked/u,
  "Sent Gmail evidence is idempotent and stored separately from reply and paid-work evidence.");
assert.match(campaignStore, /contactOutcomeHistory[\s\S]*expectedStatus[\s\S]*Starter templates cannot track CRM buyer outcomes/u,
  "Buyer outcome changes are audited, stale writes conflict, and starter templates stay out of real buyer tracking.");
for (const label of ["Buyer progress", "Verified sent Gmail message", "Linked sent email", "Check sent Gmail", "Link sent message", "No email was sent"]) {
  assert.ok(studio.includes(label), `Studio includes the owner-reviewed sent Gmail evidence state: ${label}`);
}
assert.doesNotMatch(campaignStore, /contactOutcomeHistory[^\n]*paid_project|quote_requested[^\n]*paid/u,
  "Paid work must stay connected to verified project and invoice evidence, not a manually selected outreach status.");
assert.match(server, /campaign_id[\s\S]*campaignId[\s\S]*Choose a current saved ChicagoShots campaign/u);
assert.match(server, /social_publications:[\s\S]*verified_posts:[\s\S]*scheduled_posts:[\s\S]*manual_records:[\s\S]*attention_posts/u);
assert.match(server, /campaign_id[\s\S]*ChicagoShots campaign not found\.[\s\S]*campaignId/u);
assert.match(server, /campaign_tag[\s\S]*attributedCampaign[\s\S]*inquiries_total/u);
assert.match(server, /campaigns\/:campaignId\/deliverables\/:deliverableId[\s\S]*campaign-deliverable-review/u);
assert.match(server, /campaign_updates_are_internal:\s*true/u);
assert.match(server, /local_library:[\s\S]*localAssets\.slice\(0, limit\)\.map\(publicLocalAsset\)/u);
assert.match(server, /content\/assets\/:id\/thumbnail[\s\S]*x-phantom-thumbnail-state/u);
assert.match(storage, /video\/quicktime[\s\S]*video\/webm/u);
assert.match(storage, /campaign_id:\s*string \| null[\s\S]*schemaVersion:\s*3/u);
assert.doesNotMatch(studio, /external_send\s*:\s*true/u);
assert.match(css, /\.cs-campaign-engine[\s\S]*\.cs-campaign-builder[\s\S]*\.cs-metricool-panel[\s\S]*\.cs-client-work-panel[\s\S]*@media/u);
assert.match(studio, /dashboardHeading\(\)[\s\S]*operationsMarkup\(\)[\s\S]*class="cs-home-grid"[\s\S]*metricsMarkup\(data\)[\s\S]*data-cs-studio-analytics[\s\S]*data-cs-studio-more[\s\S]*data-cs-studio-tools/u);
const studioDashboardMarkup = studio.slice(studio.indexOf("function renderDashboard"), studio.indexOf("function paintWebsiteActivity"));
assert.match(studioDashboardMarkup, /class="cs-studio cs-studio-home[\s\S]*data-cs-schedule-slot[\s\S]*metricsMarkup\(data\)[\s\S]*data-cs-studio-analytics[\s\S]*<details class="cs-studio-more"[\s\S]*data-cs-priorities-slot[\s\S]*data-cs-project-outcomes-slot[\s\S]*clientWorkMarkup\(data\)[\s\S]*websiteInboxMarkup\(data\)/u,
  "The live calendar, workload, and analytics lead the one-screen overview; detailed work stays available in its overlay.");
const studioDashboardHeading = studio.slice(studio.indexOf("function dashboardHeading"), studio.indexOf("function productionRecords"));
assert.match(studioDashboardHeading, /studioState\.status === "ready" && canManageActiveOrg\(\)[\s\S]*data-cs-new-campaign[\s\S]*New campaign/u,
  "Only an authorized ChicagoShots manager sees the direct campaign entry point when Studio data is ready.");
assert.match(studio, /on\("\[data-cs-new-campaign\]", "click", \(\) => \{\s*studioState\.showCampaignForm = !studioState\.showCampaignForm;\s*studioState\.moreOpen = true;\s*studioState\.toolsOpen = true;\s*rerender\(\);/u,
  "The direct campaign entry point opens the existing tools panel and builder without changing the save route.");
assert.match(css, /workspace-page\[data-workspace-page="chicagoshots"\][\s\S]*overflow:hidden !important[\s\S]*\.cs-studio\.cs-studio-home[\s\S]*grid-template-rows:auto minmax\(0,1fr\) auto auto/u,
  "ChicagoShots Studio fills its viewport without adding a page scroll bar.");
assert.match(css, /\.cs-studio-more\[open\][\s\S]*position:absolute[\s\S]*overflow:auto/u,
  "Expanded Studio activity opens inside the dashboard overlay.");
assert.doesNotMatch(studio, /NexProspex|data\.crm\b|response_drafts|queue-replies|Automatic response drafts/u,
  "ChicagoShots Studio does not surface another business's prospect pipeline or generated follow-ups.");
const chicagoShotsStudioRoute = server.slice(server.indexOf('app.get("/phantom-ai/ops/chicagoshots/studio"'), server.indexOf('app.get("/phantom-ai/ops/chicagoshots/campaign-options"'));
assert.doesNotMatch(chicagoShotsStudioRoute, /getChicagoShotsNexProspexCrm|buildChicagoShotsReplyDrafts|response_drafts|crm_reply_drafts/u,
  "The ChicagoShots Studio API does not load or return the NexProspex prospect and reply-draft data.");
assert.match(studio, /data-cs-billing-activity-slot[\s\S]*if \(billingSlot && mayViewBilling\)/u);

let answerRequest;
let inboxClick;
const requests = [];
const opened = [];
const invalidated = [];
const studioClicks = new Map();
let activeWorkspace = "chicagoshots-org-test";
let activeCanManage = true;
const nativeReadCalls = [];
const nativeTestRows = [
  { recordId: "shared-record", state: "connected", access: { read: true }, shareWithWorkspace: true, features: { media: true } },
  { recordId: "private-record", state: "connected", access: { read: true }, shareWithWorkspace: false, features: { media: true } },
];
const nativeClient = kind => ({
  async load() { nativeReadCalls.push(`${kind}:load`); return { records: nativeTestRows }; },
  async postReactions(record) {
    nativeReadCalls.push(`${kind}:read:${record.recordId}`);
    return { posts: [{ sourceUrl: "https://www.facebook.com/permalink.php?id=81&story_fbid=42", observedAt: "2026-12-18T08:00:00.000Z", expiresAt: "2099-12-20T18:00:00.000Z", totalReactions: { state: "ready", value: 31, observedAt: "2026-12-18T08:00:00.000Z", expiresAt: "2099-12-20T18:00:00.000Z" }, likesIncludingCare: { state: "ready", value: 28, observedAt: "2026-12-18T08:00:00.000Z", expiresAt: "2099-12-20T18:00:00.000Z" } }], media: [], page: { nextCursor: null } };
  },
  async media(record) {
    nativeReadCalls.push(`${kind}:read:${record.recordId}`);
    return { media: [{ sourceUrl: "https://www.instagram.com/p/AbC_123/", observedAt: "2026-12-18T08:00:00.000Z", expiresAt: "2099-12-20T18:00:00.000Z", likeCount: { state: "ready", value: 24, observedAt: "2026-12-18T08:00:00.000Z", expiresAt: "2099-12-20T18:00:00.000Z" } }], posts: [], page: { nextCursor: null } };
  },
  destroy() { nativeReadCalls.push(`${kind}:destroy`); },
});
const inboxRoot = {
  isConnected: true,
  querySelector: (selector) => selector === "[data-cs-inbox]"
    ? { addEventListener: (_event, listener) => { inboxClick = listener; } }
    : null,
  querySelectorAll: (selector) => {
    if (selector === '[data-cs-inbox]') return [inboxRoot.querySelector(selector)];
    if (selector === '[data-cs-new-campaign]') return [{ addEventListener: (_event, listener) => studioClicks.set("newCampaign", listener) }];
    if (['[data-cs-open-social]', '[data-cs-open-publishing]'].includes(selector)) return [{ addEventListener: (_event, listener) => studioClicks.set(selector, listener) }];
    if (selector === '[data-cs-operation]') return ['clients', 'projects', 'invoices', 'receipts'].map(id => ({
      addEventListener: (_event, listener) => studioClicks.set(id, () => listener({ currentTarget: { dataset: { csOperation: id } } })),
    }));
    return [];
  },
};
const environment = createContext({
  AbortController,
  AbortSignal,
  URL,
  CHICAGOSHOT_CAMPAIGN_LINK_CHANNELS: ["Email", "Instagram", "TikTok", "YouTube", "Facebook", "LinkedIn", "Podcast", "Website"],
  isTrackableChicagoShotsCampaignTag,
  isUniqueChicagoShotsCampaignTag,
  CHICAGOSHOTS_WEBSITE_SOURCES,
  renderChicagoShotsTrafficSources,
  chicagoShotsPostSnapshot,
  chicagoShotsMetricoolPostSnapshot,
  metricoolVideoValue: metric => metric?.value === null ? "Unavailable" : String(metric?.value ?? ""),
  inboxRoot,
  opened,
  currentWs: () => activeWorkspace,
  canManageActiveOrg: () => activeCanManage,
  createFacebookPagesClient: () => nativeClient("facebook"),
  createInstagramClient: () => nativeClient("instagram"),
  invalidateOrgCrmCache: (scope) => invalidated.push(scope),
  session: { token: () => "test-token", get: () => ({ sessionId: "test-session" }) },
  fetch: (url, options) => {
    requests.push({ url, options });
    return new Promise((resolve) => {
      answerRequest = (payload, ok = true) => resolve({ ok, status: ok ? 200 : 500, json: async () => payload });
    });
  },
});
const run = (script) => runInContext(script, environment);
run(studio.replace(/^import [^\r\n]+\r?\n/gm, "").replace(/^export function /gm, "function "));
run(`studioState = { status: "ready", workspace: currentWs(), data: {} };`);
assert.match(run("dashboardHeading()"), /data-cs-new-campaign[\s\S]*New campaign/u,
  "A ready ChicagoShots manager sees New campaign in the dashboard header.");
activeCanManage = false;
assert.doesNotMatch(run("dashboardHeading()"), /data-cs-new-campaign/u,
  "A non-manager cannot see the campaign-write shortcut.");
activeCanManage = true;
run(`
  beginStudioLease(inboxRoot, { openWorkspace: (route) => opened.push(route) });
  const unlinked = { id: "inquiry/1", projectType: "Elite <sports>", eventDate: "2026-12-05", location: "Chicago", status: "new", name: "Test customer" };
  const linked = { ...unlinked, id: "2", crm_contact_id: "contact-2", status: "booked" };
  const inbox = { new: 1, recent: [unlinked, linked], can_add_to_crm: true };
  studioState = { status: "ready", workspace: currentWs(), data: { inquiries: inbox } };
  studioOpts = { openWorkspace: (route) => opened.push(route), onOpenScheduling: () => opened.push('publish'), onOpenAccounting: section => opened.push('money:' + section) };
  wire(inboxRoot);
`);
const rerenderOriginal = run("rerender");
environment.rerender = () => {};
run("studioState.showCampaignForm = false; studioState.moreOpen = false; studioState.toolsOpen = false;");
studioClicks.get("newCampaign")();
assert.equal(run("studioState.showCampaignForm"), true, "New campaign reveals the existing builder.");
assert.equal(run("studioState.moreOpen"), true, "New campaign opens the Studio activity panel.");
assert.equal(run("studioState.toolsOpen"), true, "New campaign opens the production tools section.");
environment.rerender = rerenderOriginal;

const campaignForSocial = { id: 'campaign-linked', provenance: 'saved_plan', dateLabel: 'Ongoing', name: 'Linked sports campaign', serviceLine: 'Sports', targetOutcome: 'Track a verified social handoff.', channels: ['Instagram'], attributionTag: 'linked-sports', deliverables: [], outcomes: {} };
run(`studioState = { status: 'ready', workspace: currentWs(), data: { campaigns: [${JSON.stringify(campaignForSocial)}], metricool: { submissions: [{ campaignId: 'campaign-linked', targets: [{ network: 'instagram', state: 'scheduled', publication: { status: 'PUBLISHED', publicUrl: 'https://evil.invalid/not-a-post' } }] }] } } };`);
let linkedCampaignMarkup = run('campaignMarkup(studioState.data)');
assert.match(linkedCampaignMarkup, /0 Metricool verified live/u, 'A status without a valid social URL is not counted as a verified post.');
assert.doesNotMatch(linkedCampaignMarkup, /Open instagram post/u);
run("studioState.data.metricool.submissions[0].targets[0].publication.publicUrl = 'https://www.instagram.com/p/verified-post/';");
linkedCampaignMarkup = run('campaignMarkup(studioState.data)');
assert.match(linkedCampaignMarkup, /1 Metricool verified live/u);
assert.match(linkedCampaignMarkup, /Checking paid outcomes/u, "Campaign paid-job counts load separately without delaying the Studio dashboard.");
assert.match(linkedCampaignMarkup, /data-cs-link-source[\s\S]*value="Instagram"[\s\S]*value="Email"/u,
  "A campaign keeps its planned channel first while still allowing an email tracking link.");
assert.match(linkedCampaignMarkup, /href="https:\/\/www\.instagram\.com\/p\/verified-post\//u);
assert.match(linkedCampaignMarkup, /rel="noopener noreferrer"/u);
run(`studioState.data.website = { ok: true, tenant_id: 'client-chicagoshots', measurement_state: 'ready', page_views: 5, cta_clicks: 3, inquiry_starts: 2, inquiry_submissions: 1, campaign_activity: [{ campaignId: 'campaign-linked', page_views: 1, cta_clicks: 1, inquiry_starts: 1, inquiry_submissions: 1 }] };`);
assert.match(run('campaignMarkup(studioState.data)'), /1 site view · 1 CTA click · 1 form started · 1 form submitted/u,
  'The saved campaign card shows exact-tag website engagement counts.');
run(`studioState.data.website.unlinked_campaign_activity = { total: 2, truncated: false, items: [
  { campaignTag: 'email-follow-up-1', reason: 'unlinked', page_views: 3, cta_clicks: 2, inquiry_starts: 1, inquiry_submissions: 0, sports_opening_clicks: 0 },
  { campaignTag: 'duplicate-tag', reason: 'ambiguous', page_views: 1, cta_clicks: 0, inquiry_starts: 0, inquiry_submissions: 0, sports_opening_clicks: 0 },
] };`);
assert.match(run('campaignMarkup(studioState.data)'), /Website tracking needs a campaign match · 2 tags/u,
  'Studio surfaces unmatched and ambiguous tracking tags separately from attributed campaign results.');
assert.match(run('campaignMarkup(studioState.data)'), /<code>email-follow-up-1<\/code>[\s\S]*No saved plan uses this tag[\s\S]*3 views · 2 CTA clicks · 1 form start/u);
assert.match(run('campaignMarkup(studioState.data)'), /<code>duplicate-tag<\/code>[\s\S]*Multiple saved plans use this tag/u);
run('studioState.data.website.unlinked_campaign_activity = { total: 0, truncated: false, items: [] };');
assert.match(run('campaignMarkup(studioState.data)'), /All observed website tracking tags match one saved campaign plan/u,
  'Studio confirms when every observed tag has exactly one saved plan match.');
run('studioState.data.website.unlinked_campaign_activity = null;');
assert.match(run('campaignMarkup(studioState.data)'), /Website campaign matching could not be verified/u,
  'Unavailable match diagnostics stay distinct from an empty unlinked-tag result.');
run(`studioState.data.website.unlinked_campaign_activity = { total: 1, truncated: false, items: [{ campaignTag: 'email-follow-up-1', reason: 'unlinked', page_views: 3, cta_clicks: 2, inquiry_starts: 1, inquiry_submissions: 0, sports_opening_clicks: 0 }] };`);
run("studioState.data.website.campaign_activity.push({ ...studioState.data.website.campaign_activity[0], page_views: 5 });");
assert.match(run('campaignMarkup(studioState.data)'), /Website attribution ambiguous/u,
  'Duplicate campaign rows fail closed and are labeled ambiguous, not as zero activity.');
run("studioState.data.website.campaign_activity = [{ ...studioState.data.website.campaign_activity[0], page_views: 1 }];");
run(`studioState.data.nativePostSnapshots = { instagram: [{ sourceUrl: 'https://www.instagram.com/p/verified-post/', observedAt: '2026-12-18T08:00:00.000Z', expiresAt: '2099-12-20T18:00:00.000Z', likeCount: { state: 'ready', value: 24, observedAt: '2026-12-18T08:00:00.000Z', expiresAt: '2099-12-20T18:00:00.000Z' } }] };`);
linkedCampaignMarkup = run('campaignMarkup(studioState.data)');
assert.match(linkedCampaignMarkup, /Likes: 24[\s\S]*observed/u, 'An exact fresh native snapshot is visible beside its published post link.');
run(`studioState.data.metricoolPerformance = { reports: [{ network: 'instagram', observedAt: new Date().toISOString(), rows: [{ network: 'instagram', contentId: 'verified-post', url: 'https://www.instagram.com/reel/verified-post/', metrics: [{ id: 'IGRE07', label: 'Views', name: 'Views', aggregation: 'SUM', unit: 'count', value: 513 }] }] }] };`);
linkedCampaignMarkup = run('campaignMarkup(studioState.data)');
assert.match(linkedCampaignMarkup, /Metricool Views: 513[\s\S]*observed/u, 'A current exact Metricool video row is shown beside its verified post.');
run(`studioState.data.metricoolPerformance.reports[0].rows[0].url = 'https://www.instagram.com/reel/not-the-saved-post/';`);
assert.doesNotMatch(run('campaignMarkup(studioState.data)'), /Metricool Views: 513/u, 'A different Metricool content row cannot cross-link into a campaign.');
run('studioState.data.metricoolPerformance = null;');
run("studioState.data.paidCampaignOutcomes = { jobsByCampaign: { 'campaign-linked': 2 }, amountsByCampaign: { 'campaign-linked': [{ currency: 'USD', totalMinor: 12500 }] }, channelsByCampaign: { 'campaign-linked': [{ source: 'instagram', jobs: 1, amountsByCurrency: [{ currency: 'USD', totalMinor: 10000 }] }, { source: 'email', jobs: 1, amountsByCurrency: [{ currency: 'USD', totalMinor: 2500 }] }] }, postsByCampaign: { 'campaign-linked': [{ source: 'instagram', content: 'gq-reel-01', jobs: 1, amountsByCurrency: [{ currency: 'USD', totalMinor: 10000 }] }, { source: 'email', content: null, jobs: 1, amountsByCurrency: [{ currency: 'USD', totalMinor: 2500 }] }] } }; studioState.data.paidCampaignOutcomesLoaded = true;");
assert.match(run('campaignMarkup(studioState.data)'), /2 attributed paid jobs · 90d[\s\S]*USD[\s\S]*125\.00[\s\S]*paid invoice value[\s\S]*Paid from Instagram: 1 job · USD\s+100\.00[\s\S]*Paid from Email: 1 job · USD\s+25\.00[\s\S]*Paid post · Instagram · gq-reel-01: 1 job · USD\s+100\.00[\s\S]*Paid post · Email · Post label not captured: 1 job · USD\s+25\.00/u, "The campaign card joins paid jobs and invoice value to the tracked source and exact post label.");
run("studioState.data.paidCampaignOutcomes = null;");
assert.match(run('campaignMarkup(studioState.data)'), /Paid outcomes unavailable/u, "An unavailable paid report never renders a false zero.");
run("studioState.data.nativePostSnapshots.instagram[0].likeCount.expiresAt = '2026-12-18T08:00:00.000Z';");
assert.doesNotMatch(run('campaignMarkup(studioState.data)'), /Likes: 24/u, 'Expired snapshots are not rendered in Studio.');
run('studioState.data = { inquiries: inbox };');

assert.equal(run("websiteInboxMarkup({ inquiries: { new: 0, recent: [] } })"), "");
assert.match(run("websiteInboxMarkup({})"), /Earlier website inquiries are unavailable/u);
run('const verifiedSite = { ok: true, tenant_id: TENANT_ID, visit_sessions: 0, page_views: 0, cta_clicks: 0, inquiry_starts: 0, inquiry_submissions: 0 }');
assert.match(run('siteMarkup(verifiedSite)'), /Page views<\/dt><dd>0/u);
const traffic = run('siteMarkup({ ...verifiedSite, page_views: 15, inquiry_starts: 4, sources: { google: 9, facebook: 6, unrecognized: 7 } })');
assert.match(traffic, /Page views<\/dt><dd>15[\s\S]*Forms started<\/dt><dd>4[\s\S]*Google[\s\S]*Facebook/u);
assert.doesNotMatch(traffic, /unrecognized/u);
assert.doesNotMatch(traffic, /data-cs-traffic-sources/u, 'Older reports still display their page-view sources without inventing quote counts.');
const sourceReport = {
  ok: true, tenant_id: 'client-chicagoshots', measurement_state: 'ready',
  visit_sessions: 4, page_views: 5, cta_clicks: 3, inquiry_starts: 1, inquiry_submissions: 1,
  sources: { google: 4, bing: 1 },
  source_activity: {
    google: { page_views: 4, cta_clicks: 1, inquiry_starts: 0, inquiry_submissions: 0 },
    bing: { page_views: 1, cta_clicks: 2, inquiry_starts: 1, inquiry_submissions: 1 },
  },
};
const trafficDetails = renderChicagoShotsTrafficSources(sourceReport);
assert.match(trafficDetails, /<details\b[^>]*\bdata-cs-traffic-sources\b[\s\S]*Quote activity by source/u);
const bingRow = trafficDetails.match(/<tr>\s*<th\b[^>]*>Bing<\/th>[\s\S]*?<\/tr>/u)?.[0];
assert.ok(bingRow, 'Bing is shown as its own source.');
const bingCounts = Array.from(bingRow.matchAll(/<td\b[^>]*>\s*(\d+)\s*<\/td>/gu), ([, count]) => Number(count));
assert.deepEqual(bingCounts, [1, 2, 1, 1], 'The row displays measured views, quote clicks, form starts, and form submissions independently.');
assert.ok(run('siteMarkup(' + JSON.stringify(sourceReport) + ')').includes(trafficDetails),
  'Studio renders the shared traffic breakdown for a verified ChicagoShots report.');
assert.doesNotMatch(run('siteMarkup(' + JSON.stringify({ ...sourceReport, tenant_id: 'other-workspace' }) + ')'),
  /data-cs-traffic-sources/u, 'Studio does not render traffic breakdowns for another workspace.');
assert.equal(renderChicagoShotsTrafficSources({ ...sourceReport, measurement_state: 'uninitialized' }), '');
assert.equal(renderChicagoShotsTrafficSources({ ...sourceReport, page_views: 6 }), '', 'Inconsistent totals cannot be shown as source-level counts.');
assert.equal(renderChicagoShotsTrafficSources({
  ...sourceReport, source_activity: {
    ...sourceReport.source_activity,
    bing: { ...sourceReport.source_activity.bing, inquiry_submissions: '1' },
  },
}), '', 'String counts cannot be shown as measurements.');
const siteDeskNodes = new Map();
const siteDeskRoot = {
  isConnected: true,
  querySelector(selector) {
    if (!siteDeskNodes.has(selector)) {
      siteDeskNodes.set(selector, { isConnected: true, innerHTML: '', replaceChildren() { this.innerHTML = ''; } });
    }
    return siteDeskNodes.get(selector);
  },
  querySelectorAll: () => [],
};
let siteDeskReport = sourceReport;
const deskEnvironment = createContext({
  AbortController, AbortSignal, CHICAGOSHOTS_WEBSITE_SOURCES, renderChicagoShotsTrafficSources,
  ctx: { session: { sessionId: 'test-session' } },
  currentTenantId: () => sourceReport.tenant_id, session: { token: () => 'test-token' },
  siteDeskRoot,
  fetchSiteDesk: async () => ({ ok: true, json: async () => siteDeskReport }),
});
runInContext(websiteDesk.replace(/^import [^\r\n]+\r?\n/gm, "").replace(/^export function /gm, "function "), deskEnvironment);
runInContext("renderChicagoShotsWebsite(siteDeskRoot, { fetcher: fetchSiteDesk, followDraftHandoff: false });", deskEnvironment);
await new Promise(resolve => setImmediate(resolve));
assert.equal(siteDeskRoot.querySelector('[data-cs-web-traffic-sources]').innerHTML, trafficDetails);
assert.match(siteDeskRoot.querySelector('[data-cs-web-sources]').innerHTML, /Bing/u);
siteDeskReport = { ...sourceReport, tenant_id: 'other-workspace' };
siteDeskRoot.querySelector('[data-cs-web-refresh]').onclick();
await new Promise(resolve => setImmediate(resolve));
assert.equal(siteDeskRoot.querySelector('[data-cs-web-traffic-sources]').innerHTML, '', 'Refresh clears the earlier source breakdown when the response belongs to another workspace.');
const openingCount = /<dt>Homepage Sports link clicks<\/dt><dd(?: data-unavailable)?>([^<]+)<\/dd>/u;
const sportsActivity = (opening, siteFields = {}) => run(`siteMarkup({ ...verifiedSite, page_views: 15, cta_clicks: 3,
  sports_page: { page_views: 8, cta_clicks: 2, at_capacity: false },
  ...${JSON.stringify({ sports_opening: opening, ...siteFields })} }, 1)`);
assert.equal(sportsActivity(null).match(openingCount)?.[1], 'Unavailable');
assert.equal(sportsActivity(null, { measurement_state: 'ready' }).match(openingCount)?.[1], 'Awaiting website activity');
assert.equal(sportsActivity(undefined).match(openingCount)?.[1], 'Unavailable', 'Legacy responses do not imply zero clicks');
assert.equal(sportsActivity({ home_views: 5, clicks: 0, at_capacity: false }).match(openingCount)?.[1], '0');
const knownOpening = sportsActivity({ home_views: null, clicks: 4, at_capacity: true });
assert.equal(knownOpening.match(openingCount)?.[1], '4', 'Recorded clicks are viewable without a recorded homepage view');
assert.match(knownOpening, /Page views<\/dt><dd>8<\/dd>[\s\S]*Booking link clicks<\/dt><dd>2<\/dd>[\s\S]*Saved requests from Sports landing<\/dt><dd>1<\/dd>/u);
assert.match(knownOpening, /Browser counts may be incomplete/u);
const businessFunnel = sportsActivity(null, { measurement_state: 'ready' });
assert.match(businessFunnel, /Sports-business inquiries[\s\S]*Route page views<\/dt><dd data-unavailable>Awaiting tagged route activity<\/dd>/u,
  'A launched but unused route is labeled as awaiting tagged activity instead of a false historical zero.');
assert.match(businessFunnel, /Business-page inquiries[\s\S]*Tracked page views<\/dt><dd data-unavailable>Awaiting tagged route activity<\/dd>/u,
  'The business page has its own funnel and does not inherit a false zero from the sports route.');
const measuredBusinessFunnel = sportsActivity(null, {
  inquiry_starts: 1, inquiry_submissions: 1,
  sports_business: { page_views: 2, cta_clicks: 1, inquiry_starts: 1, inquiry_submissions: 1, at_capacity: false },
  brand_business: { page_views: 3, cta_clicks: 1, inquiry_starts: 0, inquiry_submissions: 0, at_capacity: false },
});
assert.match(measuredBusinessFunnel, /Route page views<\/dt><dd>2<\/dd>[\s\S]*Sports-page CTA clicks<\/dt><dd>1<\/dd>[\s\S]*Forms started<\/dt><dd>1<\/dd>[\s\S]*Browser form submissions<\/dt><dd>1<\/dd>/u);
assert.match(measuredBusinessFunnel, /Business-page inquiries[\s\S]*Tracked page views<\/dt><dd>3<\/dd>[\s\S]*Business-page CTA clicks<\/dt><dd>1<\/dd>[\s\S]*Forms started<\/dt><dd>0<\/dd>/u,
  'Business-page activity stays separate from sports-business route counts.');
assert.match(measuredBusinessFunnel, /Form submissions are not confirmed saved requests/u,
  'Browser submission counts are kept distinct from durable request receipts.');
assert.match(sportsActivity(null, {
  sports_business: { page_views: 16, cta_clicks: 0, inquiry_starts: 0, inquiry_submissions: 0, at_capacity: false },
}), /Route page views<\/dt><dd data-unavailable>Awaiting tagged route activity<\/dd>/u,
  'An inconsistent route-view count is rejected and never displayed as a measurement.');
assert.match(sportsActivity(null, {
  brand_business: { page_views: 16, cta_clicks: 0, inquiry_starts: 0, inquiry_submissions: 0, at_capacity: false },
}), /Tracked page views<\/dt><dd data-unavailable>Awaiting tagged route activity<\/dd>/u,
  'An inconsistent business-route count is rejected and never displayed as a measurement.');
const savedDateRanges = /<dt>Sports requests with a date range<\/dt><dd(?: data-unavailable)?>([^<]+)<\/dd>/u;
assert.equal(run('siteMarkup(verifiedSite, 0, 2)').match(savedDateRanges)?.[1], '2');
assert.equal(run('siteMarkup(null, 1, 0)').match(savedDateRanges)?.[1], '0', 'Saved requests remain readable without browser analytics');
assert.equal(run('siteMarkup(verifiedSite, 1)').match(savedDateRanges)?.[1], 'Unavailable', 'A legacy summary has no verified date-range count');
const leagueRequests = /<dt>League or tournament requests<\/dt><dd(?: data-unavailable)?>([^<]+)<\/dd>/u;
assert.equal(run('siteMarkup(verifiedSite, 0, 0, 2)').match(leagueRequests)?.[1], '2',
  'The League or tournament path can produce saved requests without dates or Sports landing attribution');
assert.equal(run('siteMarkup(null, 1, 0, 0)').match(leagueRequests)?.[1], '0');
assert.equal(run('siteMarkup(verifiedSite, 1, 0)').match(leagueRequests)?.[1], 'Unavailable');
assert.doesNotMatch(run('siteMarkup(verifiedSite)'), /Elgin film page views/u, 'No film row before any measurement');
assert.match(sportsActivity(null, { elgin_film: { page_views: 4, cta_clicks: 0, at_capacity: true } }),
  /Elgin film page views<\/dt><dd>4<\/dd>[\s\S]*Elgin film booking clicks<\/dt><dd>0<\/dd>[\s\S]*Browser counts may be incomplete/u);
assert.doesNotMatch(sportsActivity(null, { elgin_film: { page_views: 16, cta_clicks: 0, at_capacity: false } }),
  /Elgin film page views/u, 'Film counts cannot exceed the corresponding total');
const footballActivity = (browser, requests) => run(`siteMarkup(${JSON.stringify(browser)}, 0, 0, 0, ${JSON.stringify(requests)})`);
const footballWebsite = { ok: true, tenant_id: 'client-chicagoshots', measurement_state: 'ready',
  visit_sessions: 10, page_views: 15, cta_clicks: 3, inquiry_starts: 0, inquiry_submissions: 0 };
const footballPage = { page_views: 4, cta_clicks: 0, at_capacity: true };
assert.doesNotMatch(footballActivity(footballWebsite, 0), /data-cs-football-activity/u, 'A pre-launch zero does not expose the new row');
assert.doesNotMatch(footballActivity({ ...footballWebsite, football_coverage: { ...footballPage, page_views: 0 } }, 0),
  /data-cs-football-activity/u, 'Browser zeroes alone do not expose the row');
assert.match(footballActivity(null, 2), /Football page views<\/dt><dd data-unavailable>Unavailable<\/dd>[\s\S]*Football booking link clicks<\/dt><dd data-unavailable>Unavailable<\/dd>[\s\S]*Saved requests from Football landing<\/dt><dd>2/u,
  'A verified landing request remains readable without browser activity');
assert.match(footballActivity({ ...footballWebsite, football_coverage: footballPage }, 0),
  /Football page views<\/dt><dd>4<\/dd>[\s\S]*Football booking link clicks<\/dt><dd>0<\/dd>[\s\S]*Saved requests from Football landing<\/dt><dd>0<\/dd>[\s\S]*Browser counts may be incomplete/u);
assert.match(footballActivity({ ...footballWebsite, football_coverage: footballPage }, undefined),
  /Saved requests from Football landing<\/dt><dd data-unavailable>Unavailable/u, 'Older request summaries do not imply zero');
assert.doesNotMatch(footballActivity({ ...footballWebsite, football_coverage: { ...footballPage, page_views: 16 } }, null),
  /data-cs-football-activity/u, 'The dedicated views cannot exceed the corresponding journal total');
assert.doesNotMatch(footballActivity({ ...footballWebsite, tenant_id: 'other-workspace', football_coverage: footballPage }, null),
  /data-cs-football-activity/u, 'A foreign website source cannot reveal the football row');
const basketballActivity = (browser, requests, footballRequests = 0) => run(
  'siteMarkup(' + JSON.stringify(browser) + ', 0, 0, 0, ' + JSON.stringify(footballRequests) + ', ' + JSON.stringify(requests) + ')');
assert.doesNotMatch(basketballActivity(footballWebsite, 0), /data-cs-basketball-activity/u,
  'A verified empty count stays quiet until real basketball traffic or a saved request arrives');
assert.match(basketballActivity(null, 1), /Basketball page views<\/dt><dd data-unavailable>Unavailable<\/dd>[\s\S]*Saved requests from Basketball landing<\/dt><dd>1/u);
const measuredBasketball = { ...footballWebsite, football_coverage: footballPage,
  basketball_coverage: { page_views: 0, cta_clicks: 2, at_capacity: true } };
assert.match(basketballActivity(measuredBasketball, 0, 3),
  /Saved requests from Football landing<\/dt><dd>3<\/dd>[\s\S]*Basketball page views<\/dt><dd>0<\/dd>[\s\S]*Basketball booking link clicks<\/dt><dd>2<\/dd>[\s\S]*Saved requests from Basketball landing<\/dt><dd>0<\/dd>/u);
assert.match(basketballActivity(measuredBasketball, undefined),
  /Saved requests from Basketball landing<\/dt><dd data-unavailable>Unavailable/u);
assert.doesNotMatch(basketballActivity({ ...measuredBasketball, basketball_coverage: { page_views: 0, cta_clicks: 4, at_capacity: false } }, 0),
  /data-cs-basketball-activity/u, 'A dedicated basketball count cannot exceed the site total');
assert.doesNotMatch(basketballActivity({ ...measuredBasketball, tenant_id: 'other-workspace' }, 0), /data-cs-basketball-activity/u);
for (const invalid of [
  { home_views: null, clicks: 0, at_capacity: false }, { home_views: 16, clicks: 2, at_capacity: false },
  { home_views: 3, clicks: 50001, at_capacity: false }, { home_views: 3, clicks: 2.5, at_capacity: false },
  { home_views: 3, clicks: 2, at_capacity: 'false' }, { clicks: 2, at_capacity: false },
]) assert.equal(sportsActivity(invalid).match(openingCount)?.[1], 'Unavailable');
const measuredOpening = { home_views: 3, clicks: 2, at_capacity: false };
assert.equal(sportsActivity(measuredOpening, { tenant_id: 'other-workspace' }).match(openingCount)?.[1], 'Unavailable');
assert.equal(sportsActivity(measuredOpening, { measurement_state: 'uninitialized' }).match(openingCount)?.[1], 'Unavailable');
run('studioState.status = "loading"');
assert.equal(sportsActivity(measuredOpening).match(openingCount)?.[1], 'Checking…');
run('studioState.status = "ready"');
assert.match(run('metricsMarkup({ inquiries: { new: 8 }, newWebsiteRequests: 0 })'), /data-open-ws="business-bookings">\s*<span>New website requests<\/span><strong>0[\s\S]*Active projects<\/span><strong>—/u);
assert.match(run('metricsMarkup({ inquiries: { new: 8 } })'), /New website requests<\/span><strong>—<\/strong>\s*<small>Unavailable<\/small>/u);
run('studioState.workspace = currentWs()');
const scopedWork = { tenant_id: activeWorkspace, records: [
  { id: 'p-complete', businessId: activeWorkspace, kind: 'project', title: 'Winter basketball', customer: 'Fox Valley Park District', clientContactId: 'contact-fvpd', status: 'complete', completedOn: '2026-12-12' },
  { id: 'p-active', businessId: activeWorkspace, kind: 'project', title: 'Team portraits', customer: 'Fox Valley Park District', clientContactId: 'contact-fvpd', status: 'editing', updatedAt: '2026-12-18T18:00:00.000Z' },
  { id: 'p-unlinked', businessId: activeWorkspace, kind: 'project', title: 'Portfolio test shoot', customer: '', clientContactId: null, status: 'briefing' },
] };
const clientWork = run(`clientWorkMarkup({ production: ${JSON.stringify(scopedWork)} })`);
assert.match(clientWork, /1<\/b> client with linked work[\s\S]*2<\/b> active projects[\s\S]*1<\/b> completed project[\s\S]*1<\/b> project without a client link/u,
  'Studio relationship counts come from saved ChicagoShots project and client-link records.');
assert.match(clientWork, /data-cs-open-client-work-project="p-active">Team portraits[\s\S]*Fox Valley Park District[\s\S]*data-cs-open-client-work-project="p-complete">Winter basketball[\s\S]*data-cs-open-client-work-project="p-unlinked">Portfolio test shoot[\s\S]*No client linked/u,
  'Studio links real recent work into its saved project and client records, and exposes unlinked work for cleanup.');
assert.doesNotMatch(clientWork, /contact-fvpd|email|NexProspex/u, 'Studio never renders CRM identifiers or another business’s outreach data.');
const foreignProduction = { tenant_id: activeWorkspace, records: [{ businessId: 'occasionally-odd', kind: 'project', id: 'foreign', title: 'Private other business project' }] };
const foreignWork = run(`clientWorkMarkup({ production: ${JSON.stringify(foreignProduction)} })`);
assert.match(foreignWork, /project records are unavailable/u);
assert.doesNotMatch(foreignWork, /Private other business project/u, 'A cross-tenant project response fails closed.');
const completedMetric = run(`metricsMarkup({ production: ${JSON.stringify(scopedWork)}, crm: { summary: { follow_ups_due_or_ready: 999 } } })`);
assert.match(completedMetric, /Completed work<\/span><strong>1<\/strong>/u);
assert.doesNotMatch(completedMetric, /999|NexProspex|Follow-ups due/u, 'Dashboard work totals do not reuse the unrelated CRM pipeline.');
const metricool = run("socialMarkup({ socials: { available: true, connected: 0, total: 7, providers: [{ name: 'Unlinked native account' }] } })");
assert.match(metricool, /Publish with Metricool[\s\S]*data-cs-open-publishing[\s\S]*data-cs-open-social/u);
assert.doesNotMatch(metricool, /0 \/ 7|Unlinked native account|data-cs-connect/u, 'Native inventory cannot appear as the Metricool account list.');
assert.match(run("websiteInboxMarkup(studioState.data)"), /Earlier website inquiries[\s\S]*Elite &lt;sports&gt;[\s\S]*Requested date[\s\S]*Chicago[\s\S]*Add to CRM[\s\S]*In CRM/u);
assert.doesNotMatch(run("websiteInboxMarkup({ inquiries: { ...inbox, can_add_to_crm: false } })"), /data-cs-inquiry-add/u);
assert.equal(run('inquiryPriority(unlinked, calendarDay("2026-11-28"))'), 0);
assert.equal(run('inquiryPriority({ ...unlinked, eventDate: "2026-02-29" }, calendarDay("2026-11-28"))'), 1);
assert.equal(run('inquiryPriority(linked, calendarDay("2026-11-28"))'), 3);
assert.match(run('runwayMarkup({ tenant_id: currentWs(), records: [] }, currentWs())'), /No upcoming shoots are scheduled/u);
assert.match(run('runwayMarkup({ tenant_id: currentWs(), records: [{ ws: "unrelated", title: "Other organization" }] }, currentWs())'), /Shoot plans are unavailable/u);
assert.match(run(`runwayMarkup({ tenant_id: currentWs(), records: [
  { ws: currentWs(), title: "League media day", due: "2099-09-23", kind: "shoot", status: "scheduled" },
] }, currentWs())`), /League media day/u);

const first = run('addInquiryToCrm("inquiry/1")');
await run('addInquiryToCrm("inquiry/1")');
await run('addInquiryToCrm("2")');
assert.equal(requests.length, 1, "A pending or already-linked inquiry cannot be submitted again.");
assert.match(run("inquiryCrmControls(unlinked, true)"), /aria-disabled="true" aria-busy="true"/u);
assert.equal(requests[0].url, "/phantom-ai/ops/chicagoshots/inquiries/inquiry%2F1/crm");
assert.equal(requests[0].options.method, "POST");
assert.equal(requests[0].options.headers.Authorization, "Bearer test-token");
answerRequest({ ok: false }, false);
await first;
assert.match(run("inquiryCrmControls(unlinked, true)"), /Retry CRM add/u);

const retry = run('addInquiryToCrm("inquiry/1")');
answerRequest({ ok: true, result: "existing", contactId: "contact-1" });
await retry;
assert.match(run("inquiryCrmControls(unlinked, true)"), /Open CRM/u);
assert.equal(run("inquiryCrmFeedback(unlinked)"), "Contact already in CRM.");
inboxClick({ target: { closest: (selector) => selector === "[data-cs-inbox-crm]" ? {} : null } });
assert.deepEqual(opened, ["leads"]);
assert.deepEqual(invalidated, ["chicagoshots-org-test", "chicagoshots-org-test"]);

const requestsBeforeSocial = requests.length;
studioClicks.get('[data-cs-open-publishing]')();
studioClicks.get('[data-cs-open-social]')();
assert.deepEqual(opened, ["leads", "publish", "business-social"], "Studio opens the shared Metricool publishing and Social accounts flows.");
for (const operation of ['clients', 'projects', 'invoices', 'receipts']) studioClicks.get(operation)();
assert.deepEqual(opened.slice(3), ["clients", "business-projects", "money:invoices", "money:receipts"], 'Studio operations open their distinct existing workspace destinations.');
inboxRoot.isConnected = false;
studioClicks.get('[data-cs-open-publishing]')();
studioClicks.get('receipts')();
assert.equal(opened.length, 7, 'Detached Studio cannot launch publishing or accounting.');
assert.equal(requests.length, requestsBeforeSocial, "Studio entry cannot exchange or open a detached provider authorization itself.");
activeWorkspace = "client-chicagoshots";
inboxRoot.isConnected = true;
run("beginStudioLease(inboxRoot, {});");
const nativeFixture = { submissions: [{ targets: [
  { network: "instagram", publication: { status: "PUBLISHED", publicUrl: "https://www.instagram.com/p/AbC_123/" } },
  { network: "facebook", publication: { status: "PUBLISHED", publicUrl: "https://www.facebook.com/permalink.php?story_fbid=42&id=81" } },
] }] };
const linkedSnapshots = await run(`readNativePostSnapshots(studioLease, ${JSON.stringify(nativeFixture)})`);
assert.deepEqual(nativeReadCalls.filter(value => value.includes(":read:")), ["facebook:read:shared-record", "instagram:read:shared-record"],
  "Studio reads only the connected social records explicitly shared with the ChicagoShots workspace.");
assert.equal(chicagoShotsPostSnapshot(nativeFixture.submissions[0].targets[0], linkedSnapshots.instagram)?.metrics[0]?.value, 24);
assert.equal(chicagoShotsPostSnapshot(nativeFixture.submissions[0].targets[1], linkedSnapshots.facebook)?.metrics[0]?.value, 31);
run("disposeChicagoShotsStudio();");
console.log("ChicagoShots Studio UI checks passed.");
