import assert from "node:assert/strict";
import { buildChicagoShotsProjectCampaignView } from "../server/src/business-workspaces/chicagoshots-project-campaign-view.ts";

const projectId = "00000000-0000-4000-8000-000000000001";
const anotherProjectId = "00000000-0000-4000-8000-000000000002";
const campaign = (id, linkedProjectId = null, provenance = "saved_plan") => ({
  id, name: id, serviceLine: "sports", dateLabel: "Dec 2026", targetOutcome: "Portfolio",
  attributionTag: id, projectId: linkedProjectId, channels: ["instagram"],
  deliverables: [{ id: id + "-deliverable", name: "Game recap", status: "published" }],
  history: [], createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-02T00:00:00.000Z", provenance,
});
const asset = (id, campaignId, linkedProjectId) => ({
  id, owner_scope: "client-chicagoshots", campaign_id: campaignId, project_id: linkedProjectId,
});
const publication = (id, campaignId, linkedProjectId, status = "published") => ({
  id, campaignId, projectId: linkedProjectId, status, channelResults: [{ status }],
});

const rows = buildChicagoShotsProjectCampaignView({
  projectId,
  projectIds: [projectId, anotherProjectId],
  campaigns: [
    campaign("round-lake-media"),
    campaign("ambiguous-campaign"),
    campaign("direct-campaign", projectId),
    campaign("other-project-campaign", anotherProjectId),
    campaign("starter-template", null, "starter_template"),
  ],
  assets: [
    asset("project-asset", "round-lake-media", projectId),
    asset("legacy-asset", "round-lake-media", null),
    asset("ambiguous-current-asset", "ambiguous-campaign", projectId),
    asset("ambiguous-other-asset", "ambiguous-campaign", anotherProjectId),
    asset("unrelated-asset", "other-project-campaign", anotherProjectId),
  ],
  publications: [
    publication("legacy-published-post", "round-lake-media", null),
    publication("ambiguous-other-post", "ambiguous-campaign", anotherProjectId),
    publication("other-project-post", "other-project-campaign", anotherProjectId),
    publication("direct-post", "direct-campaign", projectId),
  ],
  inquiries: [{ attribution: { campaignId: "round-lake-media" } }],
});

assert.equal(rows.campaigns.length, 2, "Only direct or uniquely inferred saved campaigns are included.");
const inferred = rows.campaigns.find(row => row.id === "round-lake-media");
assert.equal(inferred.projectId, projectId, "A campaign resolved through its media carries the resolved project link.");
assert.equal(inferred.evidence.mediaAssets, 2, "The project's assets and legacy unlinked assets remain attached.");
assert.equal(inferred.evidence.publicationRecords, 1, "Legacy posts inherit the project through their linked campaign.");
assert.equal(inferred.evidence.verifiedPublications, 1, "Only verified publication records count as completed posts.");
assert.equal(inferred.evidence.recentAttributedInquiries, 1, "Saved campaign attribution remains connected.");
assert.equal(rows.campaigns.find(row => row.id === "direct-campaign").evidence.publicationRecords, 1,
  "Directly linked campaigns still include their project publications.");
assert.ok(!rows.campaigns.some(row => ["other-project-campaign", "starter-template", "ambiguous-campaign"].includes(row.id)),
  "Other-project campaigns and starter templates are excluded.");
assert.equal(rows.linkConflicts.length, 1, "A campaign with evidence in multiple projects is flagged instead of copied into results.");
assert.equal(rows.linkConflicts[0].id, "ambiguous-campaign");
assert.equal(rows.linkConflicts[0].candidateProjectCount, 2);
const otherProject = buildChicagoShotsProjectCampaignView({
  projectId: anotherProjectId, projectIds: [projectId, anotherProjectId],
  campaigns: [campaign("ambiguous-campaign"), campaign("other-project-campaign", anotherProjectId)],
  assets: [asset("ambiguous-current-asset", "ambiguous-campaign", projectId), asset("ambiguous-other-asset", "ambiguous-campaign", anotherProjectId), asset("unrelated-asset", "other-project-campaign", anotherProjectId)],
  publications: [publication("ambiguous-other-post", "ambiguous-campaign", anotherProjectId), publication("other-project-post", "other-project-campaign", anotherProjectId)],
  inquiries: [],
});
assert.ok(!otherProject.campaigns.some(row => row.id === "ambiguous-campaign"),
  "Ambiguous campaign evidence is not attributed to a second project either.");
assert.equal(otherProject.linkConflicts[0]?.id, "ambiguous-campaign");

const tagCampaign = { ...campaign("tag-campaign", projectId), attributionTag: "exact-business-tag" };
const tagLinked = buildChicagoShotsProjectCampaignView({
  projectId,
  projectIds: [projectId],
  campaigns: [tagCampaign],
  assets: [],
  publications: [],
  inquiries: [
    { id: "late-plan-inquiry", attribution: { campaignId: null, campaignTag: "exact-business-tag", utmCampaign: "exact-business-tag" } },
    { id: "utm-only-inquiry", attribution: { campaignId: null, campaignTag: "", utmCampaign: "exact-business-tag" } },
    { id: "direct-inquiry", attribution: { campaignId: "tag-campaign", campaignTag: "old-tag", utmCampaign: "conflicting-tag" } },
    { id: "mismatched-tags-inquiry", attribution: { campaignId: null, campaignTag: "exact-business-tag", utmCampaign: "different-tag" } },
  ],
});
assert.equal(tagLinked.campaigns[0]?.evidence.recentAttributedInquiries, 3,
  "Exact saved campaign tags reconnect older inquiries and retain direct-ID links, but conflicting tags remain unattributed.");

const duplicateTag = buildChicagoShotsProjectCampaignView({
  projectId,
  projectIds: [projectId],
  campaigns: [
    { ...campaign("duplicate-tag-a", projectId), attributionTag: "duplicate-tag" },
    { ...campaign("duplicate-tag-b", projectId), attributionTag: "duplicate-tag" },
    { ...campaign("starter-with-tag", projectId, "starter_template"), attributionTag: "duplicate-tag" },
  ],
  assets: [],
  publications: [],
  inquiries: [{ id: "ambiguous-tag-inquiry", attribution: { campaignId: null, campaignTag: "duplicate-tag", utmCampaign: "duplicate-tag" } }],
});
assert.ok(duplicateTag.campaigns.every(row => row.evidence.recentAttributedInquiries === 0),
  "Duplicate saved tags and starter templates never receive inferred inquiry attribution.");

console.log(JSON.stringify({ ok: true, suite: "chicagoshots-project-campaign-linkage", checks: 15 }));
