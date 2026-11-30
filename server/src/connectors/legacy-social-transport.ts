/** Fixed-origin legacy provider transport. Does not establish a native grant or
 * substitute a token from another product. Raw provider errors stay private. */
import { LegacySocialAuthorityError } from "./legacy-social-authority.js";
import { LegacySocialStorageError } from "./legacy-social-storage.js";
const hosts = new Set(["oauth2.googleapis.com","www.googleapis.com","graph.facebook.com","open.tiktokapis.com","api.x.com","api.linkedin.com","www.linkedin.com","api.pinterest.com"]);
const maximum = 2 * 1024 * 1024;
export class LegacySocialTransportError extends Error {
  constructor(public readonly code: "SOCIAL_PROVIDER_REJECTED" | "SOCIAL_TIMEOUT" | "SOCIAL_UNAVAILABLE", public readonly statusCode = code === "SOCIAL_PROVIDER_REJECTED" ? 502 : 503) {
    super(code === "SOCIAL_TIMEOUT" ? "The social provider request timed out." : code === "SOCIAL_PROVIDER_REJECTED" ? "The social provider could not verify this request." : "The social provider response could not be verified.");
    this.name = "LegacySocialTransportError";
  }
}
export async function requestLegacySocialJson(fetcher: typeof fetch, rawUrl: string, init: RequestInit = {}, timeoutMs = 12_000): Promise<any> {
  let url: URL; try { url = new URL(rawUrl); } catch { throw new LegacySocialTransportError("SOCIAL_UNAVAILABLE"); }
  if (url.protocol !== "https:" || !hosts.has(url.hostname) || url.username || url.password || url.port || url.hash || url.href.length > 32768 || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 45_000) throw new LegacySocialTransportError("SOCIAL_UNAVAILABLE");
  const controller = new AbortController(), external = init.signal, abort = () => controller.abort(), timer = setTimeout(abort,timeoutMs);
  let rejectAbort: (reason: unknown) => void = () => undefined;
  const interrupted = new Promise<never>((_resolve,reject) => { rejectAbort = reject; });
  // A signal can already be aborted before the first race attaches its handler.
  void interrupted.catch(()=>undefined);
  const onAbort = () => rejectAbort(new LegacySocialTransportError("SOCIAL_TIMEOUT"));
  controller.signal.addEventListener("abort",onAbort,{once:true}); external?.addEventListener("abort",abort,{once:true}); if (external?.aborted) abort();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let response: Response | undefined, finished = false;
  const cancelBody = (value: Response) => { try { void value.body?.cancel().catch(()=>undefined); } catch {} };
  try {
    if (controller.signal.aborted) throw new LegacySocialTransportError("SOCIAL_TIMEOUT");
    const pending = Promise.resolve().then(()=>fetcher(url.href,{...init,redirect:"error",cache:"no-store",referrerPolicy:"no-referrer",signal:controller.signal})).then(value=>{
      // Some injected/provider transports ignore abort. Dispose a late body
      // even when its caller has already returned the bounded timeout.
      if (finished || controller.signal.aborted) cancelBody(value);
      return value;
    });
    response = await Promise.race([pending,interrupted]);
    if (controller.signal.aborted) throw new LegacySocialTransportError("SOCIAL_TIMEOUT");
    if (response.redirected || response.url && new URL(response.url).href !== url.href) throw new LegacySocialTransportError("SOCIAL_UNAVAILABLE");
    if (!response.ok) throw new LegacySocialTransportError("SOCIAL_PROVIDER_REJECTED");
    const length = response.headers.get("content-length");
    if (length !== null && (!/^(?:0|[1-9][0-9]*)$/u.test(length) || Number(length) > maximum)) throw new LegacySocialTransportError("SOCIAL_UNAVAILABLE");
    const type = response.headers.get("content-type") || "";
    if (!/^application\/(?:[a-z0-9!#$&^_.+-]+\+)?json(?:\s*;|$)/iu.test(type) || !response.body) throw new LegacySocialTransportError("SOCIAL_UNAVAILABLE");
    reader = response.body.getReader(); let size = 0; const chunks: Uint8Array[] = [];
    while (true) { const part = await Promise.race([reader.read(),interrupted]); if (part.done) break;
      size += part.value.byteLength; if (size > maximum) throw new LegacySocialTransportError("SOCIAL_UNAVAILABLE"); chunks.push(part.value); }
    if (controller.signal.aborted || length !== null && Number(length) !== size) throw new LegacySocialTransportError("SOCIAL_UNAVAILABLE");
    const bytes = Buffer.concat(chunks,size), payload = JSON.parse(new TextDecoder("utf8",{fatal:true}).decode(bytes));
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new LegacySocialTransportError("SOCIAL_UNAVAILABLE"); return payload;
  } catch (error) { if (error instanceof LegacySocialTransportError || error instanceof LegacySocialAuthorityError || error instanceof LegacySocialStorageError) throw error; throw new LegacySocialTransportError(controller.signal.aborted ? "SOCIAL_TIMEOUT" : "SOCIAL_UNAVAILABLE"); }
  finally { finished = true; clearTimeout(timer); external?.removeEventListener("abort",abort); controller.signal.removeEventListener("abort",onAbort); if (reader) { void reader.cancel().catch(()=>undefined); try { reader.releaseLock(); } catch {} } else if (response) cancelBody(response); }
}
