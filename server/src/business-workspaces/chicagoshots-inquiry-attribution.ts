type CampaignCandidate = {
  id: string;
  attributionTag: string;
  provenance?: "starter_template" | "saved_plan";
};

type InquiryAttributionCandidate = {
  attribution?: {
    campaignId?: string | null;
    campaignTag?: string | null;
    utmCampaign?: string | null;
  } | null;
};

/** Resolve exact saved-plan tags for older inquiries that arrived before their plan existed. */
export function buildChicagoShotsInquiryCampaignResolver(campaigns: readonly CampaignCandidate[]) {
  const campaignIdsByTag = new Map<string, string[]>();
  for (const campaign of campaigns) {
    const tag = String(campaign.attributionTag ?? "").trim();
    if (campaign.provenance !== "saved_plan" || !tag) continue;
    const matches = campaignIdsByTag.get(tag) ?? [];
    matches.push(campaign.id);
    campaignIdsByTag.set(tag, matches);
  }

  return (inquiry: InquiryAttributionCandidate): string | null => {
    const attribution = inquiry.attribution;
    const directCampaignId = attribution?.campaignId?.trim();
    if (directCampaignId) return directCampaignId;

    const campaignTag = attribution?.campaignTag?.trim() ?? "";
    const utmCampaign = attribution?.utmCampaign?.trim() ?? "";
    if (campaignTag && utmCampaign && campaignTag !== utmCampaign) return null;
    const exactTag = campaignTag || utmCampaign;
    if (!exactTag) return null;

    const matches = campaignIdsByTag.get(exactTag);
    return matches?.length === 1 ? matches[0]! : null;
  };
}
