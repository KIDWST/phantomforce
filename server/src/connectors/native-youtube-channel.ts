/** channels.list(mine=true) verifies the channel context selected in Google
 * OAuth. It does not enumerate all Brand Accounts, confer a Studio role, or
 * equate a Google OIDC subject/email with a channel ID. No public id/handle lookup
 * can substitute for this proof. https://developers.google.com/youtube/v3/docs/channels/list */
import { createYouTubeContext, freezeYouTube, youtubeFail, youtubeGrantFingerprint, youtubeInteger, youtubeItems, youtubePageToken,
  youtubeRecord, youtubeText, youtubeTimestamp, type NativeYouTubeContext, type NativeYouTubeGrant, type NativeYouTubeTransportOptions } from "./native-youtube-transport.js";
export type VerifiedNativeYouTubeChannel = Readonly<{ channelId: string; title: string; description: string; verifiedAt: string; expiresAt: string;
  identity: Readonly<NativeYouTubeGrant["identity"]>; credentialRevision: number; evidence: "channels.list:mine" }>;
const proofs = new WeakMap<object, { fingerprint: string; issued: number; expires: number }>();
export type NativeYouTubeChannelOptions = NativeYouTubeTransportOptions & { maxPages?: number; maxChannels?: number };
export async function discoverNativeYouTubeChannels(grant: NativeYouTubeGrant, options: NativeYouTubeChannelOptions = {}) {
  const context = createYouTubeContext(grant, options), maxPages = youtubeInteger(options.maxPages, 3, 3), maxChannels = youtubeInteger(options.maxChannels, 50, 50);
  if (!context.grant.scopes.includes("openid")) youtubeFail("YOUTUBE_SCOPE_REQUIRED");
  const userinfo = await context.request("userinfo", {});
  if (typeof userinfo.sub !== "string" || userinfo.sub !== context.grant.identity.principal.subject) youtubeFail("YOUTUBE_PRINCIPAL_MISMATCH");
  const channels: VerifiedNativeYouTubeChannel[] = [], ids = new Set<string>(), pages = new Set<string>();
  let page: string | null = null, truncated = false;
  for (let index = 0; index < maxPages; index++) {
    const body = await context.request("channels", { part: "id,snippet", mine: "true", maxResults: "50", ...(page ? { pageToken: page } : {}) });
    for (const raw of youtubeItems(body)) {
      const item = youtubeRecord(raw), snippet = youtubeRecord(item?.snippet);
      if (typeof item?.id !== "string" || !/^UC[A-Za-z0-9_-]{22}$/u.test(item.id) || !snippet || ids.has(item.id)) youtubeFail("YOUTUBE_INVALID_RESPONSE");
      ids.add(item.id); if (channels.length >= maxChannels) { truncated = true; continue; }
      const time = youtubeTimestamp(context.now), expires = Math.min(time + 300_000, Date.parse(context.grant.expiresAt));
      const channel = freezeYouTube({ channelId: item.id, title: youtubeText(snippet.title, 200, context.grant).text,
        description: youtubeText(snippet.description ?? "", 1000, context.grant).text, identity: structuredClone(context.grant.identity),
        credentialRevision: context.grant.credentialRevision, verifiedAt: new Date(time).toISOString(), expiresAt: new Date(expires).toISOString(), evidence: "channels.list:mine" as const });
      proofs.set(channel, { fingerprint: youtubeGrantFingerprint(context.grant), issued: time, expires }); channels.push(channel);
    }
    page = youtubePageToken(body.nextPageToken);
    if (page?.includes(context.grant.accessToken)) youtubeFail("YOUTUBE_INVALID_RESPONSE");
    if (!page) break;
    if (pages.has(page)) youtubeFail("YOUTUBE_INVALID_RESPONSE"); pages.add(page);
    if (index === maxPages - 1 || channels.length >= maxChannels) { truncated = true; break; }
  }
  context.check();
  return freezeYouTube({ channels, coverage: { requests: context.requests, truncated, allBrandAccountsEnumerated: false as const, basis: "selected_oauth_channel_context" as const } });
}
export async function verifyNativeYouTubeChannel(grant: NativeYouTubeGrant, expectedChannelId: string, options: NativeYouTubeChannelOptions = {}) {
  if (typeof expectedChannelId !== "string" || !/^UC[A-Za-z0-9_-]{22}$/u.test(expectedChannelId)) youtubeFail("YOUTUBE_INPUT");
  const result = await discoverNativeYouTubeChannels(grant, options), selected = result.channels.find(channel => channel.channelId === expectedChannelId);
  if (!selected) youtubeFail("YOUTUBE_CHANNEL_MISMATCH"); return selected;
}
/** Live internal evidence only: cloning or serializing a proof invalidates it.
 * This is resource proof, not a current workspace ACL/group-epoch permit. */
export function assertNativeYouTubeChannel(context: NativeYouTubeContext, channel: VerifiedNativeYouTubeChannel): void {
  const stored = channel && typeof channel === "object" ? proofs.get(channel) : undefined;
  const time = youtubeTimestamp(context.now);
  if (!stored || stored.expires <= time || stored.issued > time || stored.fingerprint !== youtubeGrantFingerprint(context.grant)) youtubeFail("YOUTUBE_PROOF_REQUIRED");
}
