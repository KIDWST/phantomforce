import type { ChicagoShotsInquiry } from "./chicagoshots-inquiry-store.js";

const namedSources = new Set(["facebook", "instagram", "youtube", "tiktok", "linkedin", "google", "email", "referral", "direct"]);
type Counts = { inquiries: number; qualified: number; marked_booked: number };

export function summarizeChicagoShotsCampaignFunnel(
  inquiries: readonly Pick<ChicagoShotsInquiry, "attribution" | "status">[],
  campaignId: string,
) {
  const sources = new Map<string, Counts>();
  let qualified = 0, markedBooked = 0;
  for (const inquiry of inquiries) {
    if (inquiry.attribution?.campaignId !== campaignId) continue;
    const tag = String(inquiry.attribution.utmSource ?? "").trim().toLowerCase();
    const source = !tag ? "untagged" : namedSources.has(tag) ? tag : "other";
    const counts = sources.get(source) ?? { inquiries: 0, qualified: 0, marked_booked: 0 };
    counts.inquiries++;
    if (inquiry.status === "qualified") { counts.qualified++; qualified++; }
    if (inquiry.status === "booked") { counts.marked_booked++; markedBooked++; }
    sources.set(source, counts);
  }
  return {
    qualified_inquiries: qualified,
    booked_inquiries: markedBooked,
    inquiry_sources: [...sources].map(([source, counts]) => ({ source, ...counts }))
      .sort((a, b) => b.inquiries - a.inquiries || a.source.localeCompare(b.source)),
  };
}
