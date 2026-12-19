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
  campaigns: [
    campaign("round-lake-media"),
    campaign("direct-campaign", projectId),
    campaign("other-project-campaign", anotherProjectId),
    campaign("starter-template", null, "starter_template"),
  ],
  assets: [
    asset("project-asset", "round-lake-media", projectId),
    asset("legacy-asset", "round-lake-media", null),
    asset("other-project-asset", "round-lake-media", anotherProjectId),
    asset("unrelated-asset", "other-project-campaign", anotherProjectId),
  ],
  publications: [
    publication("legacy-published-post", "round-lake-media", null),
    publication("foreign-project-post", "round-lake-media", anotherProjectId),
    publication("other-project-post", "other-project-campaign", anotherProjectId),
    publication("direct-post", "direct-campaign", projectId),
  ],
  inquiries: [{ attribution: { campaignId: "round-lake-media" } }],
});

assert.equal(rows.length, 2, "Only saved campaigns linked to this project are included.");
const inferred = rows.find(row => row.id === "round-lake-media");
assert.equal(inferred.projectId, projectId, "A campaign resolved through its media carries the resolved project link.");
assert.equal(inferred.evidence.mediaAssets, 2, "The project's assets and legacy unlinked assets remain attached.");
assert.equal(inferred.evidence.publicationRecords, 1, "Legacy posts inherit the project through their linked campaign.");
assert.equal(inferred.evidence.verifiedPublications, 1, "Only verified publication records count as completed posts.");
assert.equal(inferred.evidence.recentAttributedInquiries, 1, "Saved campaign attribution remains connected.");
assert.equal(rows.find(row => row.id === "direct-campaign").evidence.publicationRecords, 1,
  "Directly linked campaigns still include their project publications.");
assert.ok(!rows.some(row => ["other-project-campaign", "starter-template"].includes(row.id)),
  "Other-project campaigns and starter templates are excluded.");

console.log(JSON.stringify({ ok: true, suite: "chicagoshots-project-campaign-linkage", checks: 7 }));
