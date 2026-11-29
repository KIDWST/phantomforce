import { assertNativeYouTubeChannel, type VerifiedNativeYouTubeChannel } from "./native-youtube-channel.js";
import { createYouTubeContext, freezeYouTube, youtubeFail, youtubeRecord, YOUTUBE_ANALYTICS_READONLY_SCOPE,
  type NativeYouTubeGrant, type NativeYouTubeTransportOptions } from "./native-youtube-transport.js";

export const NATIVE_YOUTUBE_DAILY_METRICS = Object.freeze(["views", "estimatedMinutesWatched", "likes", "comments", "shares", "subscribersGained", "subscribersLost"] as const);
export type NativeYouTubeDailyMetric = typeof NATIVE_YOUTUBE_DAILY_METRICS[number];
export type NativeYouTubeAnalyticsInput = { grant: NativeYouTubeGrant; channelProof: VerifiedNativeYouTubeChannel; startDate: string; endDate: string };
function day(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value) || !Number.isFinite(Date.parse(value + "T00:00:00Z"))
    || new Date(value + "T00:00:00Z").toISOString().slice(0, 10) !== value) youtubeFail("YOUTUBE_INPUT"); return value;
}
export type NativeYouTubeAnalyticsResult = Awaited<ReturnType<typeof readNativeYouTubeAnalytics>>;
function pacificDay(time: number): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(time);
  return ["year", "month", "day"].map(type => parts.find(part => part.type === type)!.value).join("-");
}
/** Channel daily activity, never cumulative account snapshots or estimated
 * revenue. Missing days are absent, not measured zero. YouTube may return only
 * processed days: requested endDate does not prove a complete report.
 * https://developers.google.com/youtube/analytics/reference/reports/query
 * https://developers.google.com/youtube/analytics/channel_reports */
export async function readNativeYouTubeAnalytics(input: NativeYouTubeAnalyticsInput, options: NativeYouTubeTransportOptions = {}) {
  const context = createYouTubeContext(input.grant, options), channel = input.channelProof, startDate = day(input.startDate), endDate = day(input.endDate);
  assertNativeYouTubeChannel(context, channel);
  if (!context.grant.scopes.includes(YOUTUBE_ANALYTICS_READONLY_SCOPE)) youtubeFail("YOUTUBE_SCOPE_REQUIRED");
  const start = Date.parse(startDate + "T00:00:00Z"), end = Date.parse(endDate + "T00:00:00Z"), requestedDays = (end - start) / 86_400_000 + 1;
  if (requestedDays < 1 || requestedDays > 90 || endDate > pacificDay(context.now()) || startDate < "2005-01-01") youtubeFail("YOUTUBE_INPUT");
  const body = await context.request("analytics", { ids: `channel==${channel.channelId}`, startDate, endDate,
    metrics: NATIVE_YOUTUBE_DAILY_METRICS.join(","), dimensions: "day", sort: "day", maxResults: "91", startIndex: "1" });
  const expectedHeaders = ["day", ...NATIVE_YOUTUBE_DAILY_METRICS];
  if (!Array.isArray(body.columnHeaders) || body.columnHeaders.length !== expectedHeaders.length) youtubeFail("YOUTUBE_INVALID_RESPONSE");
  body.columnHeaders.forEach((raw, index) => {
    const header = youtubeRecord(raw);
    if (!header || header.name !== expectedHeaders[index] || header.columnType !== (index === 0 ? "DIMENSION" : "METRIC")
      || (index === 0 ? header.dataType !== "STRING" : !["INTEGER", "FLOAT"].includes(String(header.dataType)))) youtubeFail("YOUTUBE_INVALID_RESPONSE");
  });
  const rows = body.rows === undefined ? [] : body.rows;
  if (!Array.isArray(rows) || rows.length > requestedDays) youtubeFail("YOUTUBE_INVALID_RESPONSE");
  let previous = "";
  const observations = rows.map(raw => {
    if (!Array.isArray(raw) || raw.length !== expectedHeaders.length) youtubeFail("YOUTUBE_INVALID_RESPONSE");
    let rowDay: string; try { rowDay = day(raw[0]); } catch { return youtubeFail("YOUTUBE_INVALID_RESPONSE"); }
    if (rowDay < startDate || rowDay > endDate || rowDay <= previous) youtubeFail("YOUTUBE_INVALID_RESPONSE"); previous = rowDay;
    const metrics = {} as Record<NativeYouTubeDailyMetric, number>;
    NATIVE_YOUTUBE_DAILY_METRICS.forEach((metric, index) => {
      const value = raw[index + 1];
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER
        || (metric !== "estimatedMinutesWatched" && !Number.isSafeInteger(value))) youtubeFail("YOUTUBE_INVALID_RESPONSE"); metrics[metric] = value;
    });
    return { date: rowDay, metrics };
  });
  context.check(); assertNativeYouTubeChannel(context, channel);
  return freezeYouTube({ channelId: channel.channelId, credentialRevision: context.grant.credentialRevision,
    observedAt: new Date(context.now()).toISOString(), period: { startDate, endDate, timeZone: "America/Los_Angeles" as const }, metricSemantics: "daily_activity" as const, observations,
    coverage: { requests: context.requests, requestedDays, returnedDays: observations.length, lastReturnedDay: previous || null,
      missingDays: "unavailable_not_zero" as const, providerProcessingLagPossible: true as const, monetaryMetricsIncluded: false as const,
      completeThroughRequestedEnd: false as const } });
}
