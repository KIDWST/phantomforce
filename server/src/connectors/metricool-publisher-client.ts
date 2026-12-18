import { createHash } from "node:crypto";

/** Separate opt-in publisher transport. Analytics transport and read-only grant are unchanged.
 * Exact reviewed structured tools only; pinned official endpoints, no retries or URL following. */
export const METRICOOL_MCP_ENDPOINTS = Object.freeze({
  resource: "https://ai.metricool.com/mcp",
  resourceMetadata: "https://ai.metricool.com/.well-known/oauth-protected-resource",
  authorizationMetadata: "https://ai.metricool.com/.well-known/oauth-authorization-server",
  issuer: "https://ai.metricool.com",
  registration: "https://app.metricool.com/oauth/register",
  authorization: "https://app.metricool.com/oauth/authorize",
  token: "https://app.metricool.com/oauth/token",
});
export const METRICOOL_PUBLISHER_CALLBACK_URI = "https://app.phantomforce.online/app/metricool-publisher-callback.html";
export type MetricoolPublisherMcpCode = "METRICOOL_INPUT" | "METRICOOL_DISCOVERY" | "METRICOOL_REGISTRATION" | "METRICOOL_AUTH_REQUIRED"
  | "METRICOOL_SCOPE_REQUIRED" | "METRICOOL_RESPONSE" | "METRICOOL_TOOL_UNAVAILABLE" | "METRICOOL_RATE_LIMITED"
  | "METRICOOL_CAPACITY" | "METRICOOL_TIMEOUT" | "METRICOOL_CANCELLED" | "METRICOOL_UNAVAILABLE";
const messages: Record<MetricoolPublisherMcpCode, string> = {
  METRICOOL_INPUT: "The Metricool request is invalid.", METRICOOL_DISCOVERY: "Metricool's authorization configuration could not be verified.",
  METRICOOL_REGISTRATION: "Metricool could not verify this client registration.", METRICOOL_AUTH_REQUIRED: "Metricool requires fresh authorization.",
  METRICOOL_SCOPE_REQUIRED: "Metricool did not grant the required explicit publishing permissions.", METRICOOL_RESPONSE: "Metricool returned an unsupported response.",
  METRICOOL_TOOL_UNAVAILABLE: "The requested Metricool publishing tool is unavailable.", METRICOOL_RATE_LIMITED: "Metricool is temporarily limiting requests.",
  METRICOOL_CAPACITY: "The Metricool request exceeded its bounded capacity.", METRICOOL_TIMEOUT: "The Metricool request timed out.",
  METRICOOL_CANCELLED: "The Metricool request was cancelled.", METRICOOL_UNAVAILABLE: "Metricool is temporarily unavailable.",
};
export class MetricoolPublisherMcpError extends Error {
  constructor(public readonly code: MetricoolPublisherMcpCode) { super(messages[code]); this.name = "MetricoolPublisherMcpError"; }
}
function fail(code: MetricoolPublisherMcpCode): never { throw new MetricoolPublisherMcpError(code); }
export type MetricoolPublisherMcpClientOptions = { fetcher?: typeof fetch; now?: () => number; timeoutMs?: number; maxBodyBytes?: number; signal?: AbortSignal };
type Admission = { beforeRequest?: () => Promise<void> };
export type MetricoolTokens = { accessToken: string; refreshToken?: string; expiresAt: number; scopes: ["mcp:read", "mcp:write"]; tokenType: "Bearer" };
export type MetricoolOAuthRegistration = Readonly<{ clientId: string; redirectUri: string; clientName: string }>;
export type MetricoolPublisherSemantic = "brands" | "schedule" | "scheduled";
export type MetricoolPublisherTool = Readonly<{ name: string; semantic: MetricoolPublisherSemantic; inputSchema: Readonly<Record<string, unknown>>; outputSchema?: Readonly<Record<string, unknown>> }>;
export type MetricoolPublisherResult = Readonly<{ content: readonly Readonly<{ type: "text"; text: string }>[]; structuredContent?: unknown }>;
export type MetricoolPublisherMcpSession = { listTools(): Promise<readonly MetricoolPublisherTool[]>; callTool(input: { name: string; arguments: Record<string, unknown> }): Promise<MetricoolPublisherResult>; close(): void };
type JsonObject = Record<string, unknown>;
const object = (value: unknown): value is JsonObject => value !== null && typeof value === "object" && !Array.isArray(value);
const ascii = (value: unknown, maximum: number) => typeof value === "string" && value.length > 0 && value.length <= maximum && /^[\x21-\x7e]+$/u.test(value);
function clock(now: () => number) { const value = now(); if (!Number.isSafeInteger(value) || value <= 0 || value > 8_640_000_000_000_000 - 2_592_000_000) fail("METRICOOL_INPUT"); return value; }
function callback(value: unknown): string { if (value !== METRICOOL_PUBLISHER_CALLBACK_URI) fail("METRICOOL_INPUT"); return value; }
function clientId(value: unknown): string { if (!ascii(value, 512)) fail("METRICOOL_INPUT"); return value as string; }
function secret(value: unknown): string { if (!ascii(value, 32768)) fail("METRICOOL_INPUT"); return value as string; }
function freeze<T>(value: T): T { if (value && typeof value === "object") { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; }
/** Rejects non-JSON/cyclic/prototype-bearing inputs before any await, with
 * independent depth/node/byte bounds. Provider data is data, never instructions. */
function jsonCopy(value: unknown, maximum = 65536): unknown {
  let nodes = 0; const seen = new Set<object>();
  const copy = (input: unknown, depth: number): unknown => {
    if (++nodes > 10000 || depth > 16) fail("METRICOOL_CAPACITY");
    if (input === null || typeof input === "boolean" || typeof input === "string") return input;
    if (typeof input === "number" && Number.isFinite(input)) return input;
    if (!input || typeof input !== "object" || seen.has(input)) fail("METRICOOL_INPUT");
    if (!Array.isArray(input) && Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null) fail("METRICOOL_INPUT");
    seen.add(input);
    const result = Array.isArray(input) ? input.map(item => copy(item, depth + 1)) : Object.fromEntries(Object.keys(input).map(key => {
      if (["__proto__", "prototype", "constructor"].includes(key)) fail("METRICOOL_INPUT");
      const property = Object.getOwnPropertyDescriptor(input, key); if (!property || !("value" in property)) fail("METRICOOL_INPUT");
      return [key, copy(property.value, depth + 1)];
    }));
    seen.delete(input); return result;
  };
  const result = copy(value, 0); if (Buffer.byteLength(JSON.stringify(result)) > maximum) fail("METRICOOL_CAPACITY"); return result;
}

const schemaKeywords = new Set(["$schema", "title", "description", "default", "examples", "deprecated", "readOnly", "writeOnly", "type", "properties", "required", "additionalProperties", "items", "enum", "const", "anyOf", "oneOf", "allOf", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "minItems", "maxItems", "uniqueItems", "format"]);
function validSchema(schema: unknown, depth = 0): schema is JsonObject {
  if (!object(schema) || depth > 8 || Object.keys(schema).some(key => !schemaKeywords.has(key))) return false;
  if (schema.type !== undefined && !(typeof schema.type === "string" ? [schema.type] : schema.type instanceof Array ? schema.type : []).every(type => typeof type === "string" && ["object", "array", "string", "number", "integer", "boolean", "null"].includes(type))) return false;
  if (schema.type instanceof Array && (!schema.type.length || schema.type.length > 7)) return false;
  if (schema.type !== undefined && typeof schema.type !== "string" && !Array.isArray(schema.type)) return false;
  for (const key of ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"]) if (schema[key] !== undefined && (typeof schema[key] !== "number" || !Number.isFinite(schema[key]))) return false;
  for (const key of ["minLength", "maxLength", "minItems", "maxItems"]) if (schema[key] !== undefined && (!Number.isSafeInteger(schema[key]) || (schema[key] as number) < 0)) return false;
  if (schema.uniqueItems !== undefined && typeof schema.uniqueItems !== "boolean") return false;
  if (schema.format !== undefined && !["date", "date-time", "uri", "email"].includes(schema.format as string)) return false;
  if (schema.properties !== undefined && (!object(schema.properties) || Object.keys(schema.properties).length > 64 || Object.values(schema.properties).some(child => !validSchema(child, depth + 1)))) return false;
  if (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.length > 64 || schema.required.some(key => typeof key !== "string" || !object(schema.properties) || !Object.hasOwn(schema.properties, key)) || new Set(schema.required).size !== schema.required.length)) return false;
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== "boolean" && !validSchema(schema.additionalProperties, depth + 1)) return false;
  if (schema.items !== undefined && !validSchema(schema.items, depth + 1)) return false;
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || !schema.enum.length || schema.enum.length > 100)) return false;
  for (const key of ["anyOf", "oneOf", "allOf"]) if (schema[key] !== undefined && (!Array.isArray(schema[key]) || !(schema[key] as unknown[]).length || (schema[key] as unknown[]).length > 16 || (schema[key] as unknown[]).some(child => !validSchema(child, depth + 1)))) return false;
  return true;
}
function matches(value: unknown, schema: JsonObject, strictProperties = false): boolean {
  if (schema.const !== undefined && JSON.stringify(value) !== JSON.stringify(schema.const)) return false;
  if (Array.isArray(schema.enum) && !schema.enum.some(item => JSON.stringify(item) === JSON.stringify(value))) return false;
  const kinds = typeof schema.type === "string" ? [schema.type] : Array.isArray(schema.type) ? schema.type : [];
  if (kinds.length && !kinds.some(kind => kind === "null" ? value === null : kind === "array" ? Array.isArray(value) : kind === "object" ? object(value) : kind === "integer" ? Number.isSafeInteger(value) : kind === "number" ? typeof value === "number" && Number.isFinite(value) : typeof value === kind)) return false;
  if (Array.isArray(schema.anyOf) && !schema.anyOf.some(child => matches(value, child as JsonObject, strictProperties))) return false;
  if (Array.isArray(schema.oneOf) && schema.oneOf.filter(child => matches(value, child as JsonObject, strictProperties)).length !== 1) return false;
  if (Array.isArray(schema.allOf) && !schema.allOf.every(child => matches(value, child as JsonObject, strictProperties))) return false;
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum || typeof schema.maximum === "number" && value > schema.maximum || typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum || typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) return false;
  }
  if (typeof value === "string") {
    const length = [...value].length; if (typeof schema.minLength === "number" && length < schema.minLength || typeof schema.maxLength === "number" && length > schema.maxLength) return false;
    if (schema.format === "date-time" && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/u.test(value) || !Number.isFinite(Date.parse(value)))) return false;
    if (schema.format === "date" && (!/^\d{4}-\d\d-\d\d$/u.test(value) || !Number.isFinite(Date.parse(value)))) return false;
    if (schema.format === "uri") { try { new URL(value); } catch { return false; } }
    if (schema.format === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value)) return false;
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems || typeof schema.maxItems === "number" && value.length > schema.maxItems || schema.uniqueItems === true && new Set(value.map(item => JSON.stringify(item))).size !== value.length) return false;
    if (object(schema.items) && !value.every(item => matches(item, schema.items as JsonObject, strictProperties))) return false;
  }
  if (object(value)) {
    if (Array.isArray(schema.required) && schema.required.some(key => !Object.hasOwn(value, key as string))) return false;
    const properties = object(schema.properties) ? schema.properties : {};
    for (const [key, item] of Object.entries(value)) {
      if (Object.hasOwn(properties, key)) { if (!matches(item, properties[key] as JsonObject, strictProperties)) return false; }
      else if (strictProperties || schema.additionalProperties === false) return false;
      else if (object(schema.additionalProperties) && !matches(item, schema.additionalProperties)) return false;
    }
  }
  return true;
}
function semantic(name: string): MetricoolPublisherSemantic | undefined {
  // CamelCase aliases were observed in the legitimately installed official app
  // metadata; snake_case aliases are documented by Metricool. Never authorize
  // a tool from its title, description, prefix resemblance, or LLM suggestion.
  const key = name.replace(/^metricool\./u, "").replace(/[ _-]/gu, "").toLowerCase();
  if (["getbrands", "getbrandsettings"].includes(key)) return "brands";
  if (key === "createscheduledpost") return "schedule";
  if (["getscheduledposts", "getscheduleposts"].includes(key)) return "scheduled";
  return undefined;
}

export function createMetricoolPublisherMcpClient(options: MetricoolPublisherMcpClientOptions = {}) {
  const fetcher = options.fetcher ?? fetch, now = options.now ?? Date.now, timeoutMs = options.timeoutMs ?? 12000,
    maximum = options.maxBodyBytes ?? 1024 * 1024, parentSignal = options.signal;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000 || !Number.isSafeInteger(maximum) || maximum < 128 || maximum > 2 * 1024 * 1024) fail("METRICOOL_INPUT");
  async function request(url: string, init: RequestInit, parse: (read: () => Promise<string | null>, response: Response) => Promise<unknown>, cap = maximum, beforeRequest?: () => Promise<void>, allowOAuthError = false): Promise<unknown> {
    const controller = new AbortController(), external = init.signal, signals = [parentSignal, external].filter((signal): signal is AbortSignal => !!signal);
    let finished = false, reader: ReadableStreamDefaultReader<Uint8Array> | undefined, response: Response | undefined, bytes = 0, admissionError: unknown;
    const cancel = (value?: Response) => { try { if (reader) void reader.cancel().catch(() => undefined); else if (value) void value.body?.cancel().catch(() => undefined); } catch {} };
    let rejectAbort: (error: unknown) => void = () => undefined;
    const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject; }); void aborted.catch(() => undefined);
    const onAbort = () => { cancel(response); rejectAbort(new MetricoolPublisherMcpError(signals.some(signal => signal.aborted) ? "METRICOOL_CANCELLED" : "METRICOOL_TIMEOUT")); };
    const abort = () => controller.abort(); controller.signal.addEventListener("abort", onAbort, { once: true });
    for (const signal of signals) { signal.addEventListener("abort", abort, { once: true }); if (signal.aborted) abort(); }
    const timer = setTimeout(abort, timeoutMs), decoder = new TextDecoder("utf-8", { fatal: true });
    try {
      if (controller.signal.aborted) fail("METRICOOL_CANCELLED");
      response = await Promise.race([Promise.resolve().then(async () => {
        try { await beforeRequest?.(); } catch (error) { admissionError = error; throw error; }
        if (finished || controller.signal.aborted) fail("METRICOOL_CANCELLED");
        return fetcher(url, { ...init, redirect: "error", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", signal: controller.signal });
      }).then(value => { if (finished || controller.signal.aborted) cancel(value); return value; }), aborted]);
      if (controller.signal.aborted) fail("METRICOOL_CANCELLED");
      if (response.redirected || response.url && response.url !== url || response.status >= 300 && response.status < 400) fail("METRICOOL_RESPONSE");
      if (response.status === 401) fail("METRICOOL_AUTH_REQUIRED"); if (response.status === 403) fail("METRICOOL_SCOPE_REQUIRED"); if (response.status === 429) fail("METRICOOL_RATE_LIMITED");
      if (!response.ok && !(allowOAuthError && response.status === 400)) fail("METRICOOL_UNAVAILABLE");
      const length = response.headers.get("content-length"); if (length !== null && (!/^(?:0|[1-9][0-9]*)$/u.test(length) || Number(length) > cap)) fail("METRICOOL_CAPACITY");
      reader = response.body?.getReader(); let ended = false;
      const read = async () => {
        if (ended) return null;
        const part = reader ? await Promise.race([reader.read(), aborted]) : { done: true as const, value: undefined };
        if (controller.signal.aborted) fail("METRICOOL_CANCELLED");
        if (part.done) { ended = true; if (length !== null && Number(length) !== bytes) fail("METRICOOL_RESPONSE"); const tail = decoder.decode(); return tail || null; }
        bytes += part.value.byteLength; if (bytes > cap) fail("METRICOOL_CAPACITY"); return decoder.decode(part.value, { stream: true });
      };
      return await Promise.race([parse(read, response), aborted]);
    } catch (error) { if (error instanceof MetricoolPublisherMcpError || admissionError !== undefined && error === admissionError) throw error; return fail("METRICOOL_RESPONSE"); }
    finally { finished = true; clearTimeout(timer); for (const signal of signals) signal.removeEventListener("abort", abort); controller.signal.removeEventListener("abort", onAbort); cancel(response); try { reader?.releaseLock(); } catch {} controller.abort(); }
  }
  async function json(url: string, init: RequestInit, cap: number, beforeRequest?: () => Promise<void>, allowOAuthError = false): Promise<JsonObject> {
    return await request(url, init, async (read, response) => {
      if (!/^application\/(?:[a-z0-9!#$&^_.+-]+\+)?json(?:\s*;|$)/iu.test(response.headers.get("content-type") ?? "")) fail("METRICOOL_RESPONSE");
      let text = ""; for (;;) { const part = await read(); if (part === null) break; text += part; }
      const value: unknown = JSON.parse(text); if (!object(value)) fail("METRICOOL_RESPONSE");
      if (allowOAuthError && !response.ok) fail(value.error === "invalid_grant" ? "METRICOOL_AUTH_REQUIRED" : "METRICOOL_RESPONSE");
      return value;
    }, cap, beforeRequest, allowOAuthError) as JsonObject;
  }
  async function discover() {
    const resource = await json(METRICOOL_MCP_ENDPOINTS.resourceMetadata, { method: "GET", headers: { Accept: "application/json" } }, 32768);
    const authorization = await json(METRICOOL_MCP_ENDPOINTS.authorizationMetadata, { method: "GET", headers: { Accept: "application/json" } }, 32768);
    const has = (value: unknown, expected: string) => Array.isArray(value) && value.includes(expected);
    if (resource.resource !== METRICOOL_MCP_ENDPOINTS.resource || !Array.isArray(resource.authorization_servers) || resource.authorization_servers.length !== 1 || resource.authorization_servers[0] !== METRICOOL_MCP_ENDPOINTS.issuer || !has(resource.bearer_methods_supported, "header") || (!has(resource.scopes_supported, "mcp:read") || !has(resource.scopes_supported, "mcp:write"))
      || authorization.issuer !== METRICOOL_MCP_ENDPOINTS.issuer || authorization.authorization_endpoint !== METRICOOL_MCP_ENDPOINTS.authorization || authorization.token_endpoint !== METRICOOL_MCP_ENDPOINTS.token || authorization.registration_endpoint !== METRICOOL_MCP_ENDPOINTS.registration
      || !has(authorization.token_endpoint_auth_methods_supported, "none") || !has(authorization.code_challenge_methods_supported, "S256") || !has(authorization.response_types_supported, "code") || !has(authorization.grant_types_supported, "authorization_code") || !has(authorization.grant_types_supported, "refresh_token") || (!has(authorization.scopes_supported, "mcp:read") || !has(authorization.scopes_supported, "mcp:write"))) fail("METRICOOL_DISCOVERY");
    return METRICOOL_MCP_ENDPOINTS;
  }
  async function register(input: { redirectUri: string; clientName?: string } & Admission): Promise<MetricoolOAuthRegistration> {
    const redirectUri = callback(input.redirectUri), clientName = input.clientName ?? "PhantomForce explicit publishing", beforeRequest = input.beforeRequest;
    if (typeof clientName !== "string" || !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/u.test(clientName)) fail("METRICOOL_INPUT");
    await discover();
    const payload = await json(METRICOOL_MCP_ENDPOINTS.registration, { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({ client_name: clientName, redirect_uris: [redirectUri], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], scope: "mcp:read mcp:write" }) }, 65536, beforeRequest);
    if (!ascii(payload.client_id, 512) || payload.client_secret !== undefined || payload.token_endpoint_auth_method !== "none" || !Array.isArray(payload.redirect_uris) || payload.redirect_uris.length !== 1 || payload.redirect_uris[0] !== redirectUri || payload.scope !== undefined && (typeof payload.scope !== "string" || [...new Set(payload.scope.split(" "))].sort().join(" ") !== "mcp:read mcp:write")) fail("METRICOOL_REGISTRATION");
    return freeze({ clientId: payload.client_id as string, redirectUri, clientName });
  }
  function authorization(input: { clientId: string; redirectUri: string; state: string; codeVerifier?: string; codeChallenge?: string }) {
    const id = clientId(input.clientId), redirectUri = callback(input.redirectUri), state = input.state,
      codeVerifier = input.codeVerifier;
    if (typeof state !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(state) || codeVerifier !== undefined && (typeof codeVerifier !== "string" || !/^[A-Za-z0-9_-]{43,128}$/u.test(codeVerifier))) fail("METRICOOL_INPUT");
    const derived = codeVerifier === undefined ? undefined : createHash("sha256").update(codeVerifier).digest("base64url"), codeChallenge = input.codeChallenge ?? derived;
    if (typeof codeChallenge !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(codeChallenge) || derived !== undefined && derived !== codeChallenge) fail("METRICOOL_INPUT");
    const url = new URL(METRICOOL_MCP_ENDPOINTS.authorization);
    url.search = new URLSearchParams({ client_id: id, redirect_uri: redirectUri, response_type: "code", state, code_challenge: codeChallenge, code_challenge_method: "S256", scope: "mcp:read mcp:write", resource: METRICOOL_MCP_ENDPOINTS.resource }).toString();
    return freeze({ authorizationUrl: url.href, ...(codeVerifier === undefined ? {} : { codeVerifier }), codeChallenge });
  }
  function tokens(payload: JsonObject): MetricoolTokens {
    const at = clock(now), expires = payload.expires_in;
    if (!ascii(payload.access_token, 32768) || typeof payload.token_type !== "string" || payload.token_type.toLowerCase() !== "bearer" || typeof expires !== "number" || !Number.isSafeInteger(expires) || expires < 1 || expires > 2592000 || payload.refresh_token !== undefined && !ascii(payload.refresh_token, 32768)) fail("METRICOOL_RESPONSE");
    // RFC 6749 permits omission only when scope is identical to the request.
    if (payload.scope !== undefined && (typeof payload.scope !== "string" || [...new Set(payload.scope.split(" "))].sort().join(" ") !== "mcp:read mcp:write")) fail("METRICOOL_SCOPE_REQUIRED");
    return freeze({ accessToken: payload.access_token as string, ...(payload.refresh_token === undefined ? {} : { refreshToken: payload.refresh_token as string }), expiresAt: at + expires * 1000, tokenType: "Bearer" as const, scopes: ["mcp:read", "mcp:write"] as ["mcp:read", "mcp:write"] });
  }
  async function tokenRequest(parameters: URLSearchParams, beforeRequest?: () => Promise<void>) {
    const payload = await json(METRICOOL_MCP_ENDPOINTS.token, { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" }, body: parameters.toString() }, 65536, beforeRequest, true);
    if (payload.error !== undefined) fail(payload.error === "invalid_grant" ? "METRICOOL_AUTH_REQUIRED" : "METRICOOL_RESPONSE"); return tokens(payload);
  }
  async function exchange(input: { clientId: string; redirectUri: string; code: string; codeVerifier: string } & Admission): Promise<MetricoolTokens> {
    const id = clientId(input.clientId), redirectUri = callback(input.redirectUri), code = input.code, verifier = input.codeVerifier, beforeRequest = input.beforeRequest;
    if (!ascii(code, 4096) || !/^[A-Za-z0-9_-]{43,128}$/u.test(verifier)) fail("METRICOOL_INPUT");
    const parameters = new URLSearchParams({ grant_type: "authorization_code", client_id: id, redirect_uri: redirectUri, code, code_verifier: verifier, resource: METRICOOL_MCP_ENDPOINTS.resource });
    await discover(); return tokenRequest(parameters, beforeRequest);
  }
  async function refresh(input: { clientId: string; refreshToken: string } & Admission): Promise<MetricoolTokens> {
    const beforeRequest = input.beforeRequest;
    const parameters = new URLSearchParams({ grant_type: "refresh_token", client_id: clientId(input.clientId), refresh_token: secret(input.refreshToken), scope: "mcp:read mcp:write", resource: METRICOOL_MCP_ENDPOINTS.resource });
    await discover(); return tokenRequest(parameters, beforeRequest);
  }
  async function connect(input: { accessToken: string; signal?: AbortSignal } & Admission): Promise<MetricoolPublisherMcpSession> {
    const accessToken = secret(input.accessToken), sessionAbort = new AbortController(), externalSignal = input.signal, beforeRequest = input.beforeRequest;
    const abort = () => sessionAbort.abort(); externalSignal?.addEventListener("abort", abort, { once: true }); if (externalSignal?.aborted) abort();
    const started = performance.now(); let closed = false, requests = 0, nextId = 0, sessionId: string | undefined, protocol: string | undefined;
    let catalog: readonly MetricoolPublisherTool[] | undefined, listing: Promise<readonly MetricoolPublisherTool[]> | undefined;
    const close = () => { closed = true; sessionAbort.abort(); externalSignal?.removeEventListener("abort", abort); catalog = undefined; };
    const assertOpen = (checkBudget = false) => { if (closed || sessionAbort.signal.aborted || parentSignal?.aborted) fail("METRICOOL_CANCELLED"); if (performance.now() - started > 120000 || checkBudget && requests >= 24) fail("METRICOOL_CAPACITY"); };
    async function rpc(method: string, params: unknown, notification = false): Promise<JsonObject> {
      assertOpen(true); requests++; const id = notification ? undefined : ++nextId;
      const headers: Record<string, string> = { Accept: "application/json, text/event-stream", "Content-Type": "application/json", Authorization: "Bearer " + accessToken };
      if (sessionId) headers["Mcp-Session-Id"] = sessionId; if (protocol) headers["MCP-Protocol-Version"] = protocol;
      const body = JSON.stringify({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), method, ...(params === undefined ? {} : { params }) });
      return await request(METRICOOL_MCP_ENDPOINTS.resource, { method: "POST", headers, body, signal: sessionAbort.signal }, async (read, response) => {
        const receivedSession = response.headers.get("mcp-session-id");
        if (method === "initialize") { if (receivedSession !== null && !ascii(receivedSession, 1024)) fail("METRICOOL_RESPONSE"); sessionId = receivedSession ?? undefined; }
        else if (receivedSession !== null && receivedSession !== sessionId) fail("METRICOOL_RESPONSE");
        if (notification) { if (response.status !== 202) fail("METRICOOL_RESPONSE"); for (;;) { const part = await read(); if (part === null) break; if (part.length) fail("METRICOOL_RESPONSE"); } return {}; }
        const accept = (value: unknown): JsonObject | undefined => {
          if (!object(value) || value.jsonrpc !== "2.0") fail("METRICOOL_RESPONSE");
          if (typeof value.method === "string") {
            // No sampling, elicitation, roots, requests, instructions or callback
            // URLs are acted on. Only bounded progress/log notifications ignored.
            if (Object.hasOwn(value, "id") || !["notifications/message", "notifications/progress"].includes(value.method)) fail("METRICOOL_RESPONSE"); return undefined;
          }
          if (value.id !== id || Object.hasOwn(value, "error") || !object(value.result)) fail("METRICOOL_RESPONSE"); return value.result;
        };
        const type = response.headers.get("content-type") ?? "";
        if (/^application\/json(?:\s*;|$)/iu.test(type)) { let text = ""; for (;;) { const part = await read(); if (part === null) break; text += part; } const result = accept(JSON.parse(text)); if (!result) fail("METRICOOL_RESPONSE"); return result; }
        if (!/^text\/event-stream(?:\s*;|$)/iu.test(type)) fail("METRICOOL_RESPONSE");
        let buffer = "", events = 0, previousCr = false;
        for (;;) {
          const part = await read(); if (part === null) fail("METRICOOL_RESPONSE");
          if (part.length) { const text = previousCr && part.startsWith("\n") ? part.slice(1) : part; previousCr = part.endsWith("\r"); buffer += text.replace(/\r\n?/gu, "\n"); }
          for (;;) {
            const separator = /\n\n/u.exec(buffer); if (!separator) break;
            const frame = buffer.slice(0, separator.index); buffer = buffer.slice(separator.index + separator[0].length); if (++events > 128) fail("METRICOOL_CAPACITY");
            let data: string[] = [], event: string | undefined;
            for (const line of frame.split("\n")) { if (!line || line.startsWith(":")) continue; const colon = line.indexOf(":"), field = colon < 0 ? line : line.slice(0, colon), value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /u, ""); if (field === "data") data.push(value); else if (field === "event") event = value; else if (!["id", "retry"].includes(field)) fail("METRICOOL_RESPONSE"); }
            if (!data.length) continue; if (event !== undefined && event !== "message") fail("METRICOOL_RESPONSE");
            const result = accept(JSON.parse(data.join("\n"))); if (result) return result;
          }
        }
      }, maximum, beforeRequest) as JsonObject;
    }
    async function listTools(): Promise<readonly MetricoolPublisherTool[]> {
      assertOpen(); if (catalog) return catalog; if (listing) return listing;
      listing = (async () => {
        const tools: MetricoolPublisherTool[] = [], names = new Set<string>(), cursors = new Set<string>(); let cursor: string | undefined, total = 0;
        for (let page = 0; page < 4; page++) {
          const result = await rpc("tools/list", cursor === undefined ? {} : { cursor });
          if (!Array.isArray(result.tools) || result.tools.length > 256 || (total += result.tools.length) > 256) fail("METRICOOL_CAPACITY");
          for (const item of result.tools) {
            if (!object(item) || typeof item.name !== "string" || !/^[A-Za-z][A-Za-z0-9_. -]{0,127}$/u.test(item.name) || names.has(item.name)) fail("METRICOOL_RESPONSE"); names.add(item.name);
            const kind = semantic(item.name); if (!kind) continue;
            // MCP annotations are optional advisory metadata. Independent
            // provider-specific semantics authorize only the exact aliases
            // above; hints never admit an otherwise unknown tool. Explicit
            // unsafe or malformed hints still fail closed.
            if (item.annotations !== undefined) {
              const hints = item.annotations;
              if (!object(hints) || ["brands", "scheduled"].includes(kind) && hints.readOnlyHint === false || kind === "schedule" && hints.readOnlyHint === true || hints.destructiveHint === true || ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"].some(key => hints[key] !== undefined && typeof hints[key] !== "boolean")) continue;
            }
            const schema = jsonCopy(item.inputSchema, 32768); if (!validSchema(schema) || schema.type !== "object") continue;
            const output = item.outputSchema === undefined ? undefined : jsonCopy(item.outputSchema, 32768); if (output !== undefined && !validSchema(output)) continue;
            tools.push(freeze({ name: item.name, semantic: kind, inputSchema: schema, ...(output === undefined ? {} : { outputSchema: output as JsonObject }) }));
          }
          if (result.nextCursor === undefined) { catalog = freeze(tools); return catalog; }
          if (!ascii(result.nextCursor, 1024) || cursors.has(result.nextCursor as string)) fail("METRICOOL_RESPONSE"); cursor = result.nextCursor as string; cursors.add(cursor);
        }
        return fail("METRICOOL_CAPACITY");
      })();
      try { return await listing; } finally { listing = undefined; }
    }
    async function callTool(input: { name: string; arguments: Record<string, unknown> }): Promise<MetricoolPublisherResult> {
      const name = input.name, args = jsonCopy(input.arguments, 16384); if (typeof name !== "string" || !object(args)) fail("METRICOOL_INPUT");
      const tool = (await listTools()).find(value => value.name === name); if (!tool) fail("METRICOOL_TOOL_UNAVAILABLE");
      if (!matches(args, tool.inputSchema, true)) fail("METRICOOL_INPUT");
      const result = await rpc("tools/call", { name: tool.name, arguments: args });
      if (result.isError !== undefined && result.isError !== false || !Array.isArray(result.content) || result.content.length > 64) fail("METRICOOL_RESPONSE");
      const content = result.content.map(item => { if (!object(item) || item.type !== "text" || typeof item.text !== "string" || Object.keys(item).some(key => !["type", "text", "annotations", "_meta"].includes(key))) fail("METRICOOL_RESPONSE"); return { type: "text" as const, text: item.text }; });
      if (result.structuredContent !== undefined && !object(result.structuredContent) && !Array.isArray(result.structuredContent)) fail("METRICOOL_RESPONSE");
      const structured = result.structuredContent === undefined ? undefined : jsonCopy(result.structuredContent, maximum);
      if (tool.outputSchema !== undefined && (structured === undefined || !matches(structured, tool.outputSchema))) fail("METRICOOL_RESPONSE");
      assertOpen(); return freeze({ content, ...(structured === undefined ? {} : { structuredContent: structured }) });
    }
    try {
      const initialized = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "PhantomForce-explicit-publishing", version: "1.0.0" } });
      if (!["2025-03-26", "2025-06-18", "2025-11-25"].includes(initialized.protocolVersion as string) || !object(initialized.capabilities) || !object(initialized.capabilities.tools) || !object(initialized.serverInfo) || typeof initialized.serverInfo.name !== "string" || !/^[\x20-\x7e]{1,256}$/u.test(initialized.serverInfo.name)) fail("METRICOOL_RESPONSE");
      protocol = initialized.protocolVersion as string; await rpc("notifications/initialized", undefined, true);
      return Object.freeze({ listTools, callTool, close });
    } catch (error) { close(); throw error; }
  }
  return Object.freeze({ discover, register, authorization, exchange, refresh, connect });
}

export const metricoolPublisherMatches = (value: unknown, schema: unknown) => object(schema) && validSchema(schema) && matches(value, schema, true);
