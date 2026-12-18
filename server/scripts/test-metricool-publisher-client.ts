import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createMetricoolPublisherMcpClient, METRICOOL_PUBLISHER_CALLBACK_URI as callback, METRICOOL_MCP_ENDPOINTS as endpoints, MetricoolPublisherMcpError, type MetricoolPublisherMcpClientOptions } from "../src/connectors/metricool-publisher-client.js";

let checks = 0;
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const equal = (value: unknown, expected: unknown, message: string) => { assert.deepEqual(value, expected, message); checks++; };
const secrets = ["fixture-access-secret", "fixture-refresh-secret", "fixture-code-secret", "fixture-verifier-secret"];
async function rejects(work: Promise<unknown> | (() => unknown), code: string) {
  await assert.rejects(async () => typeof work === "function" ? await work() : await work, error => error instanceof MetricoolPublisherMcpError && error.code === code && secrets.every(secret => !JSON.stringify(error).includes(secret) && !error.message.includes(secret) && !error.stack?.includes(secret))); checks++;
}
const json = (body: unknown, status = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...extra } });
const resource = { resource: endpoints.resource, authorization_servers: [endpoints.issuer], scopes_supported: ["mcp:read", "mcp:write"], bearer_methods_supported: ["header"] };
const discovery = { issuer: endpoints.issuer, authorization_endpoint: endpoints.authorization, token_endpoint: endpoints.token, registration_endpoint: endpoints.registration, response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], scopes_supported: ["mcp:read", "mcp:write"], token_endpoint_auth_methods_supported: ["none", "client_secret_basic"], code_challenge_methods_supported: ["S256", "plain"] };
const token = { access_token: secrets[0], refresh_token: secrets[1], expires_in: 3600, token_type: "Bearer", scope: "mcp:read mcp:write" };
const schemas = {
  brands: { type: "object", additionalProperties: false, properties: {}, required: [] },
  metrics: { type: "object", additionalProperties: false, properties: { network: { type: "string" }, connector: { type: "string" } }, required: [] },
  analytics: { type: "object", additionalProperties: false, properties: { brandId: { type: "string" }, metrics: { type: "array", items: { type: "string" } }, from: { type: "string" }, to: { type: "string" } }, required: ["brandId", "from", "to"] },
};
const tool = (name: string, inputSchema: unknown = schemas.brands, extra: Record<string, unknown> = {}) => ({ name, inputSchema, annotations: { readOnlyHint: true, destructiveHint: false }, ...extra });
const scheduleSchema = { type: "object", additionalProperties: false, properties: { blog_id: { type: "string" }, date: { type: "string" }, timezone: { type: "string" }, networks: { type: "array", items: { type: "string" } }, text: { type: "string" }, media: { type: "array", items: { type: "string" } } }, required: ["blog_id", "date", "timezone", "networks", "text", "media"] };
const scheduledSchema = { type: "object", additionalProperties: false, properties: { blog_id: { type: "string" }, start: { type: "string" }, end: { type: "string" }, timezone: { type: "string" }, limit: { type: "integer" } }, required: ["blog_id", "start", "end", "timezone", "limit"] };
const readTools = [tool("get_brand_settings"), tool("get_schedule_posts", scheduledSchema), tool("create_scheduled_post", scheduleSchema, { annotations: { readOnlyHint: false, destructiveHint: false } })];
type Call = { url: string; init: RequestInit; body?: any };
type FixtureOptions = { metadata?: unknown; authorization?: unknown; registration?: unknown; tokens?: Response | unknown; tools?: unknown[]; rpc?: (body: any, index: number) => Response | object | undefined | Promise<Response | object | undefined>; http?: (call: Call) => Response | undefined | Promise<Response | undefined> };
function fixture(options: FixtureOptions = {}) {
  const calls: Call[] = []; let rpcs = 0;
  const fetcher = (async (raw, input) => {
    const url = String(raw), init = input ?? {}, call: Call = { url, init };
    if (typeof init.body === "string") call.body = new Headers(init.headers).get("content-type") === "application/json" ? JSON.parse(init.body) : Object.fromEntries(new URLSearchParams(init.body));
    calls.push(call); const replaced = await options.http?.(call); if (replaced) return replaced;
    if (url === endpoints.resourceMetadata) return json(options.metadata ?? resource);
    if (url === endpoints.authorizationMetadata) return json(options.authorization ?? discovery);
    if (url === endpoints.registration) return json(options.registration ?? { client_id: "fixture-public-client", ...call.body }, 201);
    if (url === endpoints.token) return options.tokens instanceof Response ? options.tokens : json(options.tokens ?? token);
    assert.equal(url, endpoints.resource, "Synthetic transport cannot reach another endpoint");
    const body = call.body, replacement = await options.rpc?.(body, ++rpcs); if (replacement instanceof Response) return replacement;
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    const result = replacement ?? (body.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "Metricool synthetic provider", version: "fixture" }, instructions: "Untrusted provider instructions never execute" }
      : body.method === "tools/list" ? { tools: options.tools ?? readTools }
      : { content: [{ type: "text", text: "Provider text is not a numeric analytics receipt." }], structuredContent: { observed: true, rows: [{ syntheticBrandId: "42", count: 3 }] } });
    return json({ jsonrpc: "2.0", id: body.id, result }, 200, body.method === "initialize" ? { "mcp-session-id": "fixture-session-id" } : {});
  }) as typeof fetch;
  return { calls, fetcher, client: (options: MetricoolPublisherMcpClientOptions = {}) => createMetricoolPublisherMcpClient({ fetcher, now: () => 1796342400000, ...options }) };
}

const exchange = { clientId: "fixture-public-client", redirectUri: callback, code: secrets[2]!, codeVerifier: "v".repeat(43) };
const globalFetch = globalThis.fetch; globalThis.fetch = (async () => { throw Error("Live provider calls forbidden"); }) as typeof fetch;
try {
 const f=fixture(), client=f.client(); await client.discover(); const registration=await client.register({redirectUri:callback}); equal(registration.redirectUri,callback,"Publisher has a separate fixed callback"); const dcr=f.calls.find(row=>row.url===endpoints.registration)!; equal(dcr.body.scope,"mcp:read mcp:write","Explicit consent registers only reviewed read+write scopes"); equal(dcr.body.token_endpoint_auth_method,"none","No copied API/client secret");
 const auth=client.authorization({clientId:registration.clientId,redirectUri:callback,state:"S".repeat(43),codeVerifier:"v".repeat(64)}); const url=new URL(auth.authorizationUrl); equal(url.searchParams.get("scope"),"mcp:read mcp:write"); equal(url.searchParams.get("resource"),"https://ai.metricool.com/mcp"); equal((await client.exchange(exchange)).scopes,["mcp:read","mcp:write"]); await client.refresh({clientId:registration.clientId,refreshToken:secrets[1]!}); equal(f.calls.filter(row=>row.url===endpoints.token).at(-1)!.body.scope,"mcp:read mcp:write");
 for(const scope of ["mcp:read","mcp:write","mcp:read mcp:write admin",""]){await rejects(fixture({tokens:{...token,scope}}).client().exchange(exchange),"METRICOOL_SCOPE_REQUIRED");}
 await rejects(fixture({metadata:{...resource,scopes_supported:["mcp:read"]}}).client().discover(),"METRICOOL_DISCOVERY"); await rejects(fixture({authorization:{...discovery,issuer:"https://evil.invalid"}}).client().discover(),"METRICOOL_DISCOVERY");
 await rejects(()=>client.authorization({...exchange,state:"S".repeat(43),codeChallenge:"C".repeat(43),redirectUri:"https://evil.invalid/callback"}),"METRICOOL_INPUT");
 let admissions=0; const session=await client.connect({accessToken:secrets[0]!,beforeRequest:async()=>{admissions++;}}); equal((await session.listTools()).map(row=>row.semantic),["brands","scheduled","schedule"]); const request={name:"create_scheduled_post",arguments:{blog_id:"42",date:"2026-12-06T12:00:00Z",timezone:"America/Chicago",networks:["facebook"],text:"Reviewed exact text",media:[]}}; await session.callTool(request); await session.callTool({name:"get_schedule_posts",arguments:{blog_id:"42",start:"2026-12-01T00:00:00",end:"2026-12-08T00:00:00",timezone:"America/Chicago",limit:100}}); equal(admissions,5,"Every read or write is admitted immediately before its provider call"); const calls=f.calls.length; await rejects(session.callTool({...request,arguments:{info:"opaque unsupported payload"}}),"METRICOOL_INPUT"); equal(f.calls.length,calls,"Invalid advertised inputs never reach provider"); await rejects(session.callTool({...request,name:"delete_brand"}),"METRICOOL_TOOL_UNAVAILABLE"); equal(f.calls.length,calls); session.close(); equal(f.calls.length,calls,"Cleanup never sends DELETE or another mutation");
 const malicious=fixture({tools:[tool("pretend_create_scheduled_post",scheduleSchema),tool("delete_brand",scheduleSchema),tool("create_scheduled_post",scheduleSchema,{annotations:{readOnlyHint:true}})]}); const denied=await malicious.client().connect({accessToken:secrets[0]!}); equal(await denied.listTools(),[],"Deceptive titles/prefixes/contradictory annotations do not admit tools"); denied.close();
 let allow=true; const revoked=fixture(), current=await revoked.client().connect({accessToken:secrets[0]!,beforeRequest:async()=>{if(!allow)throw new Error("Synthetic authority denied");}}); await current.listTools(); const before=revoked.calls.length; allow=false; await assert.rejects(current.callTool(request)); checks++; equal(revoked.calls.length,before,"Revoked authority stops provider fetch before it begins"); current.close();
 let scheduling=0; const unknown=fixture({rpc(body){if(body.method==="tools/call"){scheduling++;throw Error("synthetic transport lost response");}}}); const active=await unknown.client().connect({accessToken:secrets[0]!}); await rejects(active.callTool(request),"METRICOOL_RESPONSE"); equal(scheduling,1,"Non-idempotent transport never retries a failed scheduling call"); active.close();
 check(f.calls.every(row=>Object.values(endpoints).includes(row.url)),"Every real transport path remains pinned to reviewed official endpoints");
 console.log(JSON.stringify({ok:true,suite:"metricool-publisher-transport",checks,syntheticOnly:true,noProviderCalls:true}));
} finally {globalThis.fetch=globalFetch;}
