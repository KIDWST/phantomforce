import type { ContentPublication } from "../content/content-publication-store.js";
import type { ContentAssetRecord } from "../phantom-ai/content-asset-storage.js";
import type { ChicagoShotsCampaign } from "../phantom-ai/chicagoshots-campaign-store.js";
import { buildChicagoShotsInquiryCampaignResolver } from "./chicagoshots-inquiry-attribution.js";

type SavedCampaign = ChicagoShotsCampaign & { provenance: "starter_template" | "saved_plan" };
type InquiryAttribution = { attribution?: { campaignId?: string | null; campaignTag?: string; utmCampaign?: string } | null };

/** Resolve the project link through saved campaign, media, or publication evidence. */
export function buildChicagoShotsProjectCampaignView(options: {
  projectId: string;
  projectIds: readonly string[];
  campaigns: readonly SavedCampaign[];
  assets: readonly ContentAssetRecord[];
  publications: readonly ContentPublication[];
  inquiries: readonly InquiryAttribution[];
}) {
  const { projectId, projectIds, campaigns, assets, publications, inquiries } = options;
  const knownProjects = new Set(projectIds);
  const resolveInquiryCampaignId = buildChicagoShotsInquiryCampaignResolver(campaigns);
  const evidenceProjectsByCampaign = new Map<string, Set<string>>();
  function addEvidence(campaignId: string | null | undefined, evidenceProjectId: string | null | undefined) {
    if (!campaignId || !evidenceProjectId || !knownProjects.has(evidenceProjectId)) return;
    const linked = evidenceProjectsByCampaign.get(campaignId) ?? new Set<string>();
    linked.add(evidenceProjectId);
    evidenceProjectsByCampaign.set(campaignId, linked);
  }
  for (const asset of assets) addEvidence(asset.campaign_id, asset.project_id);
  for (const publication of publications) addEvidence(publication.campaignId, publication.projectId);
  const savedCampaigns = campaigns.filter(campaign => campaign.provenance === "saved_plan"
    && (campaign.projectId === projectId || (campaign.projectId == null
      && evidenceProjectsByCampaign.get(campaign.id)?.size === 1
      && evidenceProjectsByCampaign.get(campaign.id)?.has(projectId))));
  const linkConflicts = campaigns.flatMap(campaign => {
    if (campaign.provenance !== "saved_plan" || campaign.projectId != null) return [];
    const candidateProjects = evidenceProjectsByCampaign.get(campaign.id);
    return candidateProjects && candidateProjects.size > 1 && candidateProjects.has(projectId)
      ? [{ id: campaign.id, name: campaign.name, candidateProjectCount: candidateProjects.size }]
      : [];
  });
  const rows = savedCampaigns.map(campaign => {
    const inferredProjectLink = campaign.projectId == null;
    const campaignPublications = publications.filter(publication => publication.campaignId === campaign.id
      && (publication.projectId === projectId
        || publication.projectId === null && (campaign.projectId === projectId || inferredProjectLink)));
    const campaignAssets = assets.filter(asset => asset.campaign_id === campaign.id
      && (asset.project_id === projectId
        || asset.project_id === null && (campaign.projectId === projectId || inferredProjectLink)));
    return {
      id: campaign.id, projectId, name: campaign.name,
      dateLabel: campaign.dateLabel, channels: campaign.channels,
      deliverables: {
        total: campaign.deliverables.length,
        inProgress: campaign.deliverables.filter(row => row.status === "in_progress").length,
        readyForReview: campaign.deliverables.filter(row => row.status === "ready_for_review").length,
        finished: campaign.deliverables.filter(row => row.status === "approved" || row.status === "published").length,
      },
      evidence: {
        mediaAssets: campaignAssets.length,
        recentAttributedInquiries: inquiries.filter(inquiry => resolveInquiryCampaignId(inquiry) === campaign.id).length,
        publicationRecords: campaignPublications.length,
        verifiedPublications: campaignPublications.filter(publication =>
          publication.channelResults.some(result => result.status === "published")).length,
        scheduledPublications: campaignPublications.filter(publication => publication.status === "scheduled").length,
        attentionPublications: campaignPublications.filter(publication =>
          ["partial", "failed", "blocked"].includes(publication.status)).length,
        inProgressPublications: campaignPublications.filter(publication =>
          ["draft", "approval_required", "publishing"].includes(publication.status)).length,
      },
      updatedAt: campaign.updatedAt,
    };
  });
  return { campaigns: rows, linkConflicts };
}
