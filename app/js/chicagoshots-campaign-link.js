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

export function isTrackableChicagoShotsCampaignTag(tag) {
  return typeof tag === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u.test(tag);
}

/** Recover the exact campaign tag from a previously sent ChicagoShots link. */
export function resolveChicagoShotsCampaignTag(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw || isTrackableChicagoShotsCampaignTag(raw)) return raw;
  if (raw.length > 2048 || /[\x00-\x1f\x7f]/u.test(raw)) {
    throw new TypeError("Paste a campaign tag or a full ChicagoShots tracked link.");
  }
  let url;
  try { url = new URL(raw); } catch {
    throw new TypeError("Paste a campaign tag or a full ChicagoShots tracked link.");
  }
  if (url.protocol !== "https:" || !["chicagoshots.com", "www.chicagoshots.com"].includes(url.hostname.toLowerCase())
    || url.username || url.password || url.port && url.port !== "443") {
    throw new TypeError("Use a tracked link from chicagoshots.com.");
  }
  const valuesByKey = ["pf_campaign", "utm_campaign"].map(key => url.searchParams.getAll(key));
  if (valuesByKey.some(values => values.length > 1 || values.length === 1 && !values[0])) {
    throw new TypeError("That tracked link has duplicate or empty campaign tags.");
  }
  const tags = valuesByKey.flat().filter(Boolean);
  if (!tags.length) throw new TypeError("That link does not contain a ChicagoShots campaign tag.");
  if (tags.some(tag => tag !== tags[0])) throw new TypeError("The campaign tags in that link do not match.");
  if (!isTrackableChicagoShotsCampaignTag(tags[0])) {
    throw new TypeError("The campaign tag must use 1–80 letters, numbers, underscores, or hyphens.");
  }
  return tags[0];
}

export function isUniqueChicagoShotsCampaignTag(campaigns, campaignId, tag) {
  if (!Array.isArray(campaigns) || typeof campaignId !== "string" || !isTrackableChicagoShotsCampaignTag(tag)) return false;
  const matches = campaigns.filter(campaign => campaign?.attributionTag === tag);
  return matches.length === 1 && matches[0]?.id === campaignId;
}

export function buildChicagoShotsCampaignLink(tag, channel = "Email", content = "", destination = "home") {
  if (typeof tag !== "string" || !tag.trim() || tag.length > 180 || /[\x00-\x1f\x7f]/u.test(tag)) {
    throw new TypeError("A valid saved campaign tag is required.");
  }
  if (content !== "" && !isTrackableChicagoShotsCampaignTag(content)) {
    throw new TypeError("Post tracking labels must use 1–80 letters, numbers, underscores, or hyphens.");
  }
  if (destination !== "home" && destination !== "sports") {
    throw new TypeError("A supported ChicagoShots campaign destination is required.");
  }
  const tracking = SOURCES[channel] || SOURCES.Email;
  const url = new URL(destination === "sports" ? "https://chicagoshots.com/sports/" : "https://chicagoshots.com/");
  url.searchParams.set("pf_campaign", tag);
  url.searchParams.set("utm_source", tracking.source);
  url.searchParams.set("utm_medium", tracking.medium);
  url.searchParams.set("utm_campaign", tag);
  if (content) url.searchParams.set("utm_content", content);
  if (destination === "home") url.hash = "contact";
  return url.href;
}
