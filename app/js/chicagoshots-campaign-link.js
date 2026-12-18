const SOURCES = Object.freeze({
  Email: { source: "email", medium: "outreach" },
  Instagram: { source: "instagram", medium: "organic-social" },
  TikTok: { source: "tiktok", medium: "organic-social" },
  YouTube: { source: "youtube", medium: "organic-social" },
  Facebook: { source: "facebook", medium: "organic-social" },
  LinkedIn: { source: "linkedin", medium: "organic-social" },
  Podcast: { source: "podcast", medium: "referral" },
  Website: { source: "website", medium: "owned" },
});

export const CHICAGOSHOT_CAMPAIGN_LINK_CHANNELS = Object.freeze(Object.keys(SOURCES));

export function buildChicagoShotsCampaignLink(tag, channel = "Email") {
  if (typeof tag !== "string" || !tag.trim() || tag.length > 180 || /[\x00-\x1f\x7f]/u.test(tag)) {
    throw new TypeError("A valid saved campaign tag is required.");
  }
  const tracking = SOURCES[channel] || SOURCES.Email;
  const url = new URL("https://chicagoshots.com/");
  url.searchParams.set("pf_campaign", tag);
  url.searchParams.set("utm_source", tracking.source);
  url.searchParams.set("utm_medium", tracking.medium);
  url.searchParams.set("utm_campaign", tag);
  url.hash = "contact";
  return url.href;
}
