/** Fixed-origin read/authentication transport. Never logs provider bodies/URLs.
 * https://developers.facebook.com/documentation/facebook-login/guides/access-tokens
 * https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started */
import { createHmac } from "node:crypto";
import { z } from "zod";

export type NativeMetaErrorCode = "META_INPUT" | "META_UNAVAILABLE" | "META_TIMEOUT" | "META_CANCELLED" | "META_RESPONSE" | "META_AUTH_REQUIRED" | "META_SCOPE_REQUIRED" | "META_CAPACITY";
export class NativeMetaError extends Error {
  constructor(public readonly code: NativeMetaErrorCode, public readonly statusCode = 409) { super({ META_INPUT: "Check the native Meta fields.", META_UNAVAILABLE: "Meta verification is unavailable.", META_TIMEOUT: "Meta verification timed out.", META_CANCELLED: "Meta verification was canceled.", META_RESPONSE: "Meta returned an unverifiable response.", META_AUTH_REQUIRED: "Reconnect the intended Meta business account.", META_SCOPE_REQUIRED: "Meta did not grant the required access.", META_CAPACITY: "Meta verification reached its bounded capacity." }[code]); this.name = "NativeMetaError"; }
}
export const metaFail = (code: NativeMetaErrorCode): never => { throw new NativeMetaError(code); };
export const NativeMetaIdSchema = z.string().regex(/^[1-9][0-9]{0,79}$/u);
export const NativeMetaVersionSchema = z.string().regex(/^v[2-9][0-9]\.0$/u);
export const NativeMetaOpaqueSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
export type NativeMetaTransportOptions = { fetcher?: typeof fetch; now?: () => number; signal?: AbortSignal; totalTimeoutMs?: number; requestTimeoutMs?: number; maximumBytes?: number; maximumRequests?: number; longLivedFacebookTokens?: boolean };
const secret = z.string().min(1).max(262144).regex(/^[\x21-\x7e]+$/u), cursor = z.string().min(1).max(8192).regex(/^[\x21-\x7e]+$/u);
export function metaChecked<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> { const checked = schema.safeParse(input); if (!checked.success) return metaFail("META_INPUT"); return checked.data; }
function bound(value: unknown, fallback: number, maximum: number) { if (value === undefined) return fallback; if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > maximum) metaFail("META_INPUT"); return Number(value); }
export function metaTime(clock: () => number) { const value = clock(); if (!Number.isSafeInteger(value) || value <= 0 || value > 8640000000000000) metaFail("META_INPUT"); return value; }
export function freezeMeta<T>(value: T): Readonly<T> { if (value && typeof value === "object") { for (const item of Object.values(value)) freezeMeta(item); Object.freeze(value); } return value; }
export function metaObject(value: unknown): Record<string, unknown> { if (!value || typeof value !== "object" || Array.isArray(value)) metaFail("META_RESPONSE"); return value as Record<string, unknown>; }

export function createNativeMetaTransport(appInput: { appId: string; appSecret: string; graphVersion: string }, rawOptions: NativeMetaTransportOptions = {}) {
  const app = metaChecked(z.object({ appId: NativeMetaIdSchema, appSecret: secret, graphVersion: NativeMetaVersionSchema }).strict(), appInput), settings = { ...rawOptions },
    fetcher = settings.fetcher || fetch, now = settings.now || Date.now, callerSignal = settings.signal,
    total = bound(settings.totalTimeoutMs, 15000, 20000), perRequest = bound(settings.requestTimeoutMs, 4000, 10000), maximum = bound(settings.maximumBytes, 524288, 2097152), requests = bound(settings.maximumRequests, 80, 100),
    started = performance.now();
  if (typeof fetcher !== "function" || typeof now !== "function" || callerSignal !== undefined && !(callerSignal instanceof AbortSignal)) metaFail("META_INPUT");
  const issuedAt = metaTime(now); let used = 0, highWater = issuedAt, providerStopped: NativeMetaErrorCode | null = null;
  function check() { const at = metaTime(now); if (at < highWater) metaFail("META_INPUT"); highWater = at; if (callerSignal?.aborted) metaFail("META_CANCELLED"); if (providerStopped) metaFail(providerStopped); if (performance.now() - started >= total) metaFail("META_TIMEOUT"); }
  async function request(path: string, params: Record<string, string>, accessToken?: string, method: "GET" | "POST" = "GET"): Promise<Record<string, unknown>> {
    check(); if (++used > requests) metaFail("META_CAPACITY");
    const url = new URL(`https://graph.facebook.com/${app.graphVersion}/${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const headers = new Headers({ accept: "application/json" });
    if (accessToken) { metaChecked(secret, accessToken); headers.set("authorization", "Bearer " + accessToken); url.searchParams.set("appsecret_proof", createHmac("sha256", app.appSecret).update(accessToken).digest("hex")); }
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined, onAbort: (() => void) | undefined, timedOut = false, reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const work = (async () => {
      const response = await fetcher(url.href, { method, headers, redirect: "error", cache: "no-store", signal: controller.signal });
      if (controller.signal.aborted) { void response.body?.cancel().catch(() => undefined); check(); metaFail(timedOut ? "META_TIMEOUT" : "META_CANCELLED"); }
      if (response.status >= 300 && response.status < 400 || response.redirected) { void response.body?.cancel().catch(() => undefined); metaFail("META_RESPONSE"); }
      // These terminal statuses are meaningful even when an upstream returns
      // HTML, invalid JSON or no body. Never continue to the next field.
      if ([401, 403, 429].includes(response.status)) {
        void response.body?.cancel().catch(() => undefined);
        providerStopped = response.status === 429 ? "META_CAPACITY" : response.status === 401 ? "META_AUTH_REQUIRED" : "META_SCOPE_REQUIRED";
        metaFail(providerStopped);
      }
      const servedVersion = response.headers.get("facebook-api-version"); if (servedVersion !== null && servedVersion !== app.graphVersion) { void response.body?.cancel().catch(() => undefined); metaFail("META_RESPONSE"); }
      if (response.url) { const final = new URL(response.url); if (final.origin !== url.origin || final.pathname !== url.pathname || final.username || final.password) { void response.body?.cancel().catch(() => undefined); metaFail("META_RESPONSE"); } }
      const length = response.headers.get("content-length"); if (length && (!/^[0-9]+$/u.test(length) || Number(length) > maximum)) { void response.body?.cancel().catch(() => undefined); metaFail("META_CAPACITY"); }
      const body = response.body; if (!body) return metaFail("META_RESPONSE"); reader = body.getReader();
      const chunks: Uint8Array[] = []; let bytes = 0;
      while (true) { check(); const part = await reader.read(); if (controller.signal.aborted) metaFail(timedOut ? "META_TIMEOUT" : "META_CANCELLED"); if (part.done) break; bytes += part.value.byteLength; if (bytes > maximum) metaFail("META_CAPACITY"); chunks.push(part.value); }
      check(); const all = new Uint8Array(bytes); let offset = 0; for (const part of chunks) { all.set(part, offset); offset += part.byteLength; }
      let payload; try { payload = metaObject(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(all))); } catch { return metaFail("META_RESPONSE"); }
      if (!response.ok || payload.error) { const error = payload.error && typeof payload.error === "object" ? payload.error as Record<string, unknown> : {};
        // Graph's documented app/user/Page/custom limits stop this transport;
        // callers cannot continue to another field after a caught throttle.
        if ([4, 17, 32, 613, 80002].includes(Number(error.code))) { providerStopped = "META_CAPACITY"; metaFail(providerStopped); }
        if (error.code === 190) { providerStopped = "META_AUTH_REQUIRED"; metaFail(providerStopped); }
        if ([10, 200, 294].includes(Number(error.code))) { providerStopped = "META_SCOPE_REQUIRED"; metaFail(providerStopped); }
        metaFail("META_UNAVAILABLE"); }
      return payload;
    })();
    try { return await Promise.race([work, new Promise<never>((_resolve, reject) => {
      onAbort = () => { controller.abort(); reject(new NativeMetaError("META_CANCELLED")); }; callerSignal?.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(() => { timedOut = true; controller.abort(); reject(new NativeMetaError("META_TIMEOUT")); }, Math.max(1, Math.min(perRequest, total - (performance.now() - started)))); if (callerSignal?.aborted) onAbort();
    })]); }
    catch (error) { if (error instanceof NativeMetaError) throw error; return metaFail(timedOut ? "META_TIMEOUT" : callerSignal?.aborted ? "META_CANCELLED" : "META_UNAVAILABLE"); }
    finally { if (timer) clearTimeout(timer); if (onAbort) callerSignal?.removeEventListener("abort", onAbort); controller.abort(); try { void reader?.cancel().catch(() => undefined); } catch { /* No provider diagnostics. */ } }
  }
  const next = (after?: string): Record<string, string> => after === undefined ? {} : { after: metaChecked(cursor, after) };
  return Object.freeze({ check, get requests() { return used; },
    exchangeCode(code: string, redirectUri: string) { return request("oauth/access_token", { client_id: app.appId, client_secret: app.appSecret, code: metaChecked(secret, code), redirect_uri: redirectUri }); },
    exchangeLongLivedUserToken(token: string) { return request("oauth/access_token", { grant_type: "fb_exchange_token", client_id: app.appId, client_secret: app.appSecret, fb_exchange_token: metaChecked(secret, token) }); },
    inspectToken(token: string) { return request("debug_token", { input_token: metaChecked(secret, token) }, app.appId + "|" + app.appSecret); },
    identity(token: string, unified: boolean) { return request("me", { fields: unified ? "id,client_business_id" : "id" }, token); },
    pages(token: string, after?: string) { return request("me/accounts", { fields: "id,name,access_token,tasks,instagram_business_account{id,username}", limit: "50", ...next(after) }, token); },
    facebookPages(token: string, after?: string) { return request("me/accounts", { fields: "id,name,access_token,tasks", limit: "50", ...next(after) }, token); },
    instagramAccounts(token: string, after?: string) { return request("me/assigned_instagram_accounts", { fields: "id,username", limit: "50", ...next(after) }, token); },
    pageIdentity(token: string) { return request("me", { fields: "id,name" }, token); },
    linkedInstagram(userToken: string, pageId: string) { return request(metaChecked(NativeMetaIdSchema, pageId), { fields: "id,instagram_business_account{id,username}" }, userToken); },
    instagramIdentity(token: string, accountId: string) { return request(metaChecked(NativeMetaIdSchema, accountId), { fields: "id,username" }, token); },
    // Instagram Facebook-Login reads deliberately use their original User
    // credential. No arbitrary path/field/query transport is exported.
    instagramPageTasks(token: string, after?: string) { return request("me/accounts", { fields: "id,tasks", limit: "50", ...next(after) }, token); },
    instagramMedia(token: string, accountId: string, after?: string) { return request(metaChecked(NativeMetaIdSchema, accountId) + "/media", { fields: "id,owner{id},media_type,media_product_type,timestamp,shortcode,permalink,like_count", limit: "25", ...next(after) }, token); },
    instagramCommentMedia(token: string, accountId: string, after?: string) { return request(metaChecked(NativeMetaIdSchema, accountId) + "/media", { fields: "id,owner{id},media_type,media_product_type,timestamp,shortcode,permalink", limit: "25", ...next(after) }, token); },
    instagramMediaIdentity(token: string, mediaId: string) { return request(metaChecked(NativeMetaIdSchema, mediaId), { fields: "id,owner{id},media_type,media_product_type,timestamp,shortcode,permalink,like_count" }, token); },
    instagramCommentMediaIdentity(token: string, mediaId: string) { return request(metaChecked(NativeMetaIdSchema, mediaId), { fields: "id,owner{id},media_type,media_product_type,timestamp,shortcode,permalink" }, token); },
    instagramCommentIdentity(token: string, commentId: string) { return request(metaChecked(NativeMetaIdSchema, commentId), { fields: "id,media{id},parent_id" }, token); },
    instagramMediaComments(token: string, mediaId: string, after?: string) { return request(metaChecked(NativeMetaIdSchema, mediaId) + "/comments", { fields: "id,text,timestamp,from{id,username},parent_id,media{id}", limit: "50", ...next(after) }, token); },
    instagramCommentReplies(token: string, commentId: string, after?: string) { return request(metaChecked(NativeMetaIdSchema, commentId) + "/replies", { fields: "id,text,timestamp,from{id,username},parent_id,media{id}", limit: "50", ...next(after) }, token); },
    instagramAccountInsights(token: string, accountId: string, metric: "reach" | "likes" | "views", since: number, until: number) {
      metaChecked(z.enum(["reach", "likes", "views"]), metric); metaChecked(z.number().int().positive().max(8640000000000), since); metaChecked(z.number().int().positive().max(8640000000000), until);
      if (until < since || until - since > 7 * 86400) metaFail("META_INPUT");
      return request(metaChecked(NativeMetaIdSchema, accountId) + "/insights", { metric, period: "day", metric_type: metric === "reach" ? "time_series" : "total_value", since: String(since), until: String(until) }, token);
    },
    pageFeed(token: string, pageId: string, after?: string) { return request(metaChecked(NativeMetaIdSchema, pageId) + "/feed", { fields: "id,from{id},created_time,updated_time,is_published", limit: "25", ...next(after) }, token); },
    postComments(token: string, postId: string, after?: string) { return request(metaChecked(z.string().regex(/^[1-9][0-9]{0,79}_[1-9][0-9]{0,79}$/u), postId) + "/comments",
      { fields: "id,message,from{id,name},parent{id},created_time", filter: "stream", limit: "50", ...next(after) }, token); },
    postReactionSnapshot(token: string, postId: string, kind: "total" | "like") {
      metaChecked(z.enum(["total", "like"]), kind);
      return request(metaChecked(z.string().regex(/^[1-9][0-9]{0,79}_[1-9][0-9]{0,79}$/u), postId),
        { fields: "id,from{id},is_published,created_time," + (kind === "like" ? "reactions.type(LIKE).limit(0).summary(total_count)" : "reactions.limit(0).summary(total_count)") }, token);
    },
    pageInsights(token: string, pageId: string, metric: "page_follows" | "page_media_view" | "page_post_engagements", since: number, until: number) {
      metaChecked(z.enum(["page_follows", "page_media_view", "page_post_engagements"]), metric);
      metaChecked(z.number().int().positive(), since); metaChecked(z.number().int().positive(), until); if (until <= since || until - since > 90 * 86400) metaFail("META_INPUT");
      return request(metaChecked(NativeMetaIdSchema, pageId) + "/insights", { metric, period: "day", since: String(since), until: String(until) }, token);
    },
    pageSubscriptions(token: string, pageId: string) { return request(metaChecked(NativeMetaIdSchema, pageId) + "/subscribed_apps", { fields: "id,subscribed_fields" }, token); },
    appSubscriptions() { return request(app.appId + "/subscriptions", {}, app.appId + "|" + app.appSecret); },
    subscribePage(token: string, pageId: string, includeRatings: boolean) { if (typeof includeRatings !== "boolean") metaFail("META_INPUT"); return request(metaChecked(NativeMetaIdSchema, pageId) + "/subscribed_apps", { subscribed_fields: includeRatings ? "feed,ratings" : "feed" }, token, "POST"); },
  });
}
