import assert from "node:assert/strict";
import { summarizeChicagoShotsCampaignFunnel as summarize } from "../src/phantom-ai/chicagoshots-campaign-funnel.js";

const inquiry = (campaignId: string, utmSource: string, status: "qualified" | "booked" | "new") => ({
  attribution: { campaignId, campaignTag: "", utmSource, utmMedium: "", utmCampaign: "", landingUrl: "", referrerUrl: "" },
  status,
});
assert.deepEqual(summarize([
  inquiry("wedding", "Instagram", "qualified"),
  inquiry("wedding", " instagram ", "booked"),
  inquiry("wedding", "facebook", "new"),
  inquiry("sports", "instagram", "booked"),
  inquiry("wedding", "", "new"),
  inquiry("wedding", "private-unrecognized-source", "qualified"),
], "wedding"), {
  qualified_inquiries: 2,
  booked_inquiries: 1,
  inquiry_sources: [
    { source: "instagram", inquiries: 2, qualified: 1, marked_booked: 1 },
    { source: "facebook", inquiries: 1, qualified: 0, marked_booked: 0 },
    { source: "other", inquiries: 1, qualified: 1, marked_booked: 0 },
    { source: "untagged", inquiries: 1, qualified: 0, marked_booked: 0 },
  ],
});
assert.deepEqual(summarize([], "wedding"), {
  qualified_inquiries: 0, booked_inquiries: 0, inquiry_sources: [],
});
console.log("Campaign source funnel: counts, isolation, normalization, and empty states passed.");
