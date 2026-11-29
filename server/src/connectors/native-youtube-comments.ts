import { createHash } from "node:crypto";
import { z } from "zod";
import { googleGrantBindingId, googleGrantCredentialId } from "./google-grant-vault.js";
import { assertNativeYouTubeChannel, type VerifiedNativeYouTubeChannel } from "./native-youtube-channel.js";
import { createYouTubeContext, freezeYouTube, NativeYouTubeError, youtubeFail, youtubeGrantFingerprint, youtubeInteger, youtubeItems, youtubePageToken,
  youtubeRecord, youtubeText, youtubeTimestamp, type NativeYouTubeGrant, type NativeYouTubeTransportOptions } from "./native-youtube-transport.js";

const channelId = z.string().regex(/^UC[A-Za-z0-9_-]{22}$/u), commentId = z.string().regex(/^[A-Za-z0-9_.-]{1,200}$/u);
const bindingSchema = z.object({ tenantId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u), connectionId: z.string().regex(/^ggb_[a-f0-9]{40}$/u),
  principalId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u), channelId, revision: z.string().regex(/^[1-9][0-9]{0,15}$/u) }).strict();
export type NativeYouTubeInboxBinding = z.infer<typeof bindingSchema>;
const replySchema = z.object({ topId: commentId, threadId: commentId, videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/u).nullable(),
  nextPageToken: z.string().regex(/^[A-Za-z0-9_=-]{1,2048}$/u).nullable(), readReplies: z.number().int().nonnegative().max(2000),
  totalReplyCount: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).strict();
const continuationSchema = z.object({ version: z.literal(1), binding: bindingSchema, credentialId: z.string().regex(/^ggc_[a-f0-9]{64}$/u),
  credentialRevision: z.number().int().positive().safe(), grantFingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
  windowStart: z.string().datetime(), nextThreadPageToken: z.string().regex(/^[A-Za-z0-9_=-]{1,2048}$/u).nullable(), threadEnumerationDone: z.boolean(),
  pendingReplies: z.array(replySchema).max(100), seenIds: z.array(commentId).max(2000), pageDigests: z.array(z.string().regex(/^[a-f0-9]{64}$/u)).max(128),
  totalItems: z.number().int().nonnegative().max(2000), totalPages: z.number().int().nonnegative().max(128), batches: z.number().int().min(1).max(128),
  createdAt: z.number().int().positive().safe(), expiresAt: z.number().int().positive().safe(),
  paused: z.enum(["capacity", "page_limit", "batch_limit", "reply_count_changed"]).nullable() }).strict();
/** Sensitive, encrypted-cache-only checkpoint, never an HTTP DTO. It contains
 * provider page tokens and exact native resource identifiers, but no OAuth
 * tokens or comment bodies. A fresh same-grant channel proof can resume it. */
export type NativeYouTubeCommentsContinuation = z.infer<typeof continuationSchema>;
export type NativeYouTubeComment = { id: string; sourceId: string; channelId: string; threadId: string; videoId: string | null;
  parentId: string | null; kind: "comment" | "reply"; body: string; bodyTruncated: boolean; author: string; authorChannelId: string | null;
  publishedAt: string; updatedAt: string; likeCount: number; sourceUrl: string };
export type NativeYouTubeCommentsOptions = NativeYouTubeTransportOptions & { maxThreadPages?: number; maxReplyPages?: number; maxItems?: number; pageSize?: number };
export type NativeYouTubeCommentsInput = { grant: NativeYouTubeGrant; channelProof: VerifiedNativeYouTubeChannel; binding: NativeYouTubeInboxBinding;
  windowStart?: string; continuation?: NativeYouTubeCommentsContinuation | null };
function identifier(value: unknown) { const parsed = commentId.safeParse(value); if (!parsed.success) youtubeFail("YOUTUBE_INVALID_RESPONSE"); return parsed.data; }
function date(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/u.test(value) || !Number.isFinite(Date.parse(value))) youtubeFail("YOUTUBE_INVALID_RESPONSE");
  const normalized = new Date(Date.parse(value)).toISOString();
  if (normalized.slice(0, 19) !== value.slice(0, 19)) youtubeFail("YOUTUBE_INVALID_RESPONSE"); return normalized;
}
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** Published top-level comments in an explicit time window and their replies.
 * Replies to older top-level comments, community posts, DMs and moderation are
 * not covered. Stage every batch with its continuation atomically; promote only
 * when complete=true. A bounded page is never an authoritative deletion list.
 * https://developers.google.com/youtube/v3/docs/commentThreads/list
 * https://developers.google.com/youtube/v3/docs/comments/list */
export async function readNativeYouTubeComments(input: NativeYouTubeCommentsInput, options: NativeYouTubeCommentsOptions = {}) {
  const context = createYouTubeContext(input.grant, options), channel = input.channelProof;
  assertNativeYouTubeChannel(context, channel);
  const parsedBinding = bindingSchema.safeParse(input.binding); if (!parsedBinding.success) youtubeFail("YOUTUBE_INPUT"); const binding = parsedBinding.data;
  if (binding.channelId !== channel.channelId || binding.principalId !== context.grant.identity.principal.subject
    || binding.connectionId !== googleGrantBindingId({ tenantId: binding.tenantId, identity: context.grant.identity, resourceType: "youtube_channel", resourceId: channel.channelId })) youtubeFail("YOUTUBE_CHANNEL_MISMATCH");
  const maxThreadPages = youtubeInteger(options.maxThreadPages, 4, 4), maxReplyPages = youtubeInteger(options.maxReplyPages, 4, 4),
    maxItems = youtubeInteger(options.maxItems, 500, 500), pageSize = youtubeInteger(options.pageSize, 100, 50), time = youtubeTimestamp(context.now);
  const credentialId = googleGrantCredentialId(context.grant.identity), grantFingerprint = youtubeGrantFingerprint(context.grant);
  let state: NativeYouTubeCommentsContinuation;
  if (input.continuation != null) {
    const parsed = continuationSchema.safeParse(input.continuation); if (!parsed.success) youtubeFail("YOUTUBE_CONTINUATION_INVALID"); state = parsed.data;
    if (JSON.stringify(state.binding) !== JSON.stringify(binding) || state.credentialId !== credentialId || state.credentialRevision !== context.grant.credentialRevision
      || state.grantFingerprint !== grantFingerprint || state.expiresAt !== state.createdAt + 86_400_000 || state.createdAt > time || state.expiresAt <= time
      || state.totalItems !== state.seenIds.length || state.totalPages !== state.pageDigests.length || new Set(state.seenIds).size !== state.seenIds.length
      || new Set(state.pageDigests).size !== state.pageDigests.length || state.pendingReplies.some(ref => !state.seenIds.includes(ref.topId))
      || Date.parse(state.windowStart) > state.createdAt || Date.parse(state.windowStart) < state.createdAt - 29 * 86_400_000
      || state.seenIds.some(id => id.includes(context.grant.accessToken))
      || state.nextThreadPageToken?.includes(context.grant.accessToken) || state.pendingReplies.some(ref => ref.nextPageToken?.includes(context.grant.accessToken))
      || (input.windowStart !== undefined && date(input.windowStart) !== state.windowStart)) youtubeFail("YOUTUBE_CONTINUATION_INVALID");
    if (state.batches === 128) state.paused = "batch_limit"; else state.batches++;
  } else {
    const windowStart = input.windowStart === undefined ? new Date(time - 29 * 86_400_000).toISOString() : date(input.windowStart);
    if (Date.parse(windowStart) > time || Date.parse(windowStart) < time - 29 * 86_400_000) youtubeFail("YOUTUBE_INPUT");
    state = { version: 1, binding, credentialId, credentialRevision: context.grant.credentialRevision, grantFingerprint, windowStart,
      nextThreadPageToken: null, threadEnumerationDone: false, pendingReplies: [], seenIds: [], pageDigests: [], totalItems: 0, totalPages: 0,
      batches: 1, createdAt: time, expiresAt: time + 86_400_000, paused: null };
  }
  const items: NativeYouTubeComment[] = [], seen = new Set(state.seenIds); let threads = 0, replies = 0, threadPages = 0, replyPages = 0, disabledComments = false;
  function parse(raw: unknown, threadId: string, videoId: string | null, parentId: string | null) {
    const item = youtubeRecord(raw), snippet = youtubeRecord(item?.snippet), id = identifier(item?.id);
    if (!snippet || (snippet.channelId !== undefined && snippet.channelId !== channel.channelId)
      || (snippet.videoId !== undefined && snippet.videoId !== videoId) || (parentId ? snippet.parentId !== parentId : snippet.parentId !== undefined)) youtubeFail("YOUTUBE_CHANNEL_MISMATCH");
    if (seen.has(id) || id.includes(context.grant.accessToken) || threadId.includes(context.grant.accessToken)) youtubeFail("YOUTUBE_INVALID_RESPONSE");
    const body = youtubeText(snippet.textDisplay, 12000, context.grant), author = youtubeText(snippet.authorDisplayName, 200, context.grant).text;
    const authorRecord = youtubeRecord(snippet.authorChannelId), authorChannelId = authorRecord?.value ?? null;
    if (authorChannelId !== null && (typeof authorChannelId !== "string" || !/^UC[A-Za-z0-9_-]{22}$/u.test(authorChannelId))) youtubeFail("YOUTUBE_INVALID_RESPONSE");
    if (typeof snippet.likeCount !== "number" || !Number.isSafeInteger(snippet.likeCount) || snippet.likeCount < 0) youtubeFail("YOUTUBE_INVALID_RESPONSE");
    const link = new URL(videoId ? "https://www.youtube.com/watch" : `https://www.youtube.com/channel/${channel.channelId}`);
    if (videoId) link.searchParams.set("v", videoId); link.searchParams.set("lc", id);
    return { id, sourceId: `youtube:${channel.channelId}:${id}`, channelId: channel.channelId, threadId, videoId, parentId,
      kind: parentId ? "reply" as const : "comment" as const, body: body.text, bodyTruncated: body.truncated, author, authorChannelId,
      publishedAt: date(snippet.publishedAt), updatedAt: date(snippet.updatedAt), likeCount: snippet.likeCount, sourceUrl: link.href };
  }
  function add(item: NativeYouTubeComment) { seen.add(item.id); state.seenIds.push(item.id); state.totalItems++; items.push(item); }
  function pageDone(key: unknown) {
    const keyDigest = digest(key); if (state.pageDigests.includes(keyDigest)) youtubeFail("YOUTUBE_INVALID_RESPONSE");
    state.pageDigests.push(keyDigest); state.totalPages++;
  }
  try {
    while (!state.paused && !(state.threadEnumerationDone && state.pendingReplies.length === 0)) {
      if (state.totalItems >= 2000) { state.paused = "capacity"; break; }
      if (state.totalPages >= 128) { state.paused = "page_limit"; break; }
      if (items.length >= maxItems) break;
      const count = Math.min(pageSize, maxItems - items.length, 2000 - state.totalItems);
      if (state.pendingReplies.length) {
        if (replyPages >= maxReplyPages) break;
        const ref = state.pendingReplies[0], page = ref.nextPageToken;
        const body = await context.request("replies", { part: "snippet", parentId: ref.topId, textFormat: "plainText", maxResults: String(count), ...(page ? { pageToken: page } : {}) });
        const values = youtubeItems(body); if (values.length > count) youtubeFail("YOUTUBE_INVALID_RESPONSE");
        const parsed = values.map(value => parse(value, ref.threadId, ref.videoId, ref.topId));
        if (new Set(parsed.map(item => item.id)).size !== parsed.length) youtubeFail("YOUTUBE_INVALID_RESPONSE");
        pageDone(["replies", ref.topId, page]); replyPages++;
        parsed.forEach(item => { add(item); replies++; ref.readReplies++; });
        ref.nextPageToken = youtubePageToken(body.nextPageToken);
        if (ref.nextPageToken?.includes(context.grant.accessToken)) youtubeFail("YOUTUBE_INVALID_RESPONSE");
        if (ref.nextPageToken && state.pageDigests.includes(digest(["replies", ref.topId, ref.nextPageToken]))) youtubeFail("YOUTUBE_INVALID_RESPONSE");
        if (!ref.nextPageToken) {
          if (ref.readReplies < ref.totalReplyCount) { state.paused = "reply_count_changed"; break; }
          state.pendingReplies.shift();
        }
      } else {
        if (threadPages >= maxThreadPages) break;
        const page = state.nextThreadPageToken;
        const body = await context.request("threads", { part: "snippet", allThreadsRelatedToChannelId: channel.channelId,
          moderationStatus: "published", order: "time", textFormat: "plainText", maxResults: String(count), ...(page ? { pageToken: page } : {}) });
        const values = youtubeItems(body); if (values.length > count) youtubeFail("YOUTUBE_INVALID_RESPONSE");
        const parsed = values.map(raw => {
          const thread = youtubeRecord(raw), snippet = youtubeRecord(thread?.snippet), threadId = identifier(thread?.id);
          if (!snippet || snippet.channelId !== channel.channelId) youtubeFail("YOUTUBE_CHANNEL_MISMATCH");
          const videoId = snippet.videoId === undefined ? null : snippet.videoId;
          if (videoId !== null && (typeof videoId !== "string" || !/^[A-Za-z0-9_-]{11}$/u.test(videoId))) youtubeFail("YOUTUBE_INVALID_RESPONSE");
          if (typeof snippet.totalReplyCount !== "number" || !Number.isSafeInteger(snippet.totalReplyCount) || snippet.totalReplyCount < 0) youtubeFail("YOUTUBE_INVALID_RESPONSE");
          return { item: parse(snippet.topLevelComment, threadId, videoId, null), totalReplyCount: snippet.totalReplyCount };
        });
        if (new Set(parsed.map(value => value.item.id)).size !== parsed.length) youtubeFail("YOUTUBE_INVALID_RESPONSE");
        pageDone(["threads", page]); threadPages++;
        for (const { item, totalReplyCount } of parsed) {
          if (item.publishedAt < state.windowStart) { state.threadEnumerationDone = true; continue; }
          add(item); threads++;
          if (totalReplyCount) state.pendingReplies.push({ topId: item.id, threadId: item.threadId, videoId: item.videoId, totalReplyCount, readReplies: 0, nextPageToken: null });
        }
        state.nextThreadPageToken = youtubePageToken(body.nextPageToken);
        if (state.nextThreadPageToken?.includes(context.grant.accessToken)) youtubeFail("YOUTUBE_INVALID_RESPONSE");
        if (!state.nextThreadPageToken) state.threadEnumerationDone = true;
        else if (state.pageDigests.includes(digest(["threads", state.nextThreadPageToken]))) youtubeFail("YOUTUBE_INVALID_RESPONSE");
      }
    }
  } catch (error) {
    if (error instanceof NativeYouTubeError && error.code === "YOUTUBE_LIMIT") { /* Persist this batch and resume from exact next page. */ }
    else if (error instanceof NativeYouTubeError && error.code === "YOUTUBE_COMMENTS_DISABLED" && state.totalItems === 0) disabledComments = true;
    else throw error;
  }
  context.check(); assertNativeYouTubeChannel(context, channel);
  const complete = state.threadEnumerationDone && state.pendingReplies.length === 0 && !state.paused && !disabledComments;
  return freezeYouTube({ binding, observedAt: new Date(youtubeTimestamp(context.now)).toISOString(), items, complete,
    continuation: complete || disabledComments ? null : state,
    coverage: { outcome: disabledComments ? "comments_disabled" as const : complete ? "window_exhausted" as const : "bounded" as const,
      windowStart: state.windowStart, threads, replies, threadPages, replyPages, requests: context.requests, totalItems: state.totalItems,
      truncated: !complete, paused: state.paused, canContinue: !complete && !disabledComments && state.paused === null, disabledComments,
      communityPostsIncluded: false as const, moderationIncluded: false as const, directMessagesIncluded: false as const,
      repliesToOlderThreadsIncluded: false as const, order: "top_level_time" as const, completeHistory: false as const } });
}
export type NativeYouTubeCommentsResult = Awaited<ReturnType<typeof readNativeYouTubeComments>>;
