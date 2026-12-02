/** Provider identity readers only. No token exchange, grant installation or
 * browser DTO can establish authority through these helpers. Callers must bind
 * results to the current encrypted attempt, app, actor and exact account record.
 * Pinterest's Account.id is a decimal STRING, separate from mutable username:
 * https://github.com/pinterest/api-description/blob/main/v5/openapi.yaml
 * LinkedIn's authenticated roleAssignee finder supplies approved organization
 * ACLs; q=organization can list other members and is not used as caller proof:
 * https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-access-control-by-role
 */
import { z } from "zod";
import { requestLegacySocialJson, LegacySocialTransportError } from "./legacy-social-transport.js";

const decimal = z.string().regex(/^[0-9]{1,100}$/u);
const organizationId = z.string().regex(/^[0-9]{1,30}$/u);
const label = z.string().max(256).refine(value => !/[\u0000-\u001f\u007f]/u.test(value));
const token = z.string().min(1).max(16_384).regex(/^[\x21-\x7e]+$/u);
const version = z.string().regex(/^[0-9]{4}(?:0[1-9]|1[0-2])$/u);
export const LINKEDIN_ORGANIZATION_LIMIT = 100;
export const LINKEDIN_ORGANIZATION_PAGE_LIMIT = 4;
export type LinkedInOrganization = Readonly<{ id: string; name: string }>;
export type LinkedInOrganizationDiscovery = Readonly<{ organizations: readonly LinkedInOrganization[]; verifiedAt: string }>;
export class SocialProviderIdentityError extends Error {
  constructor(readonly code: "SOCIAL_IDENTITY_UNVERIFIED" | "SOCIAL_ORGANIZATION_UNAVAILABLE" | "SOCIAL_ORGANIZATION_LIMIT" | "SOCIAL_INPUT", readonly statusCode = 409) {
    super(code === "SOCIAL_ORGANIZATION_LIMIT" ? "LinkedIn returned more organizations than this bounded selection can verify. Review organization access before trying again."
      : code === "SOCIAL_IDENTITY_UNVERIFIED" ? "The provider did not return a stable account ID. The existing connection was preserved."
        : code === "SOCIAL_INPUT" ? "Check the provider identity request fields." : "LinkedIn could not verify the selected organization's current administrator access.");
    this.name = "SocialProviderIdentityError";
  }
}
function fail(code: ConstructorParameters<typeof SocialProviderIdentityError>[0], status = 409): never { throw new SocialProviderIdentityError(code, status); }
function parse<T extends z.ZodTypeAny>(schema: T, raw: unknown, code: ConstructorParameters<typeof SocialProviderIdentityError>[0]): z.output<T> {
  const result = schema.safeParse(raw); if (!result.success) fail(code); return result.data;
}
export function verifyPinterestAccountIdentity(raw: unknown) {
  // Optional display fields never substitute for the provider's immutable ID.
  const account = parse(z.object({ id: decimal, username: label.optional(), business_name: label.nullable().optional() }).passthrough(), raw, "SOCIAL_IDENTITY_UNVERIFIED");
  const accountHandle = account.username?.trim() || "";
  return Object.freeze({ accountId: account.id, accountName: account.business_name?.trim() || accountHandle || "Pinterest account", accountHandle });
}
type ReadOptions = { fetcher: typeof fetch; accessToken: string; admit: () => void | Promise<void>; signal?: AbortSignal; now?: () => number };
export async function readPinterestAccountIdentity(rawOptions: ReadOptions) {
  const options = Object.freeze({ ...rawOptions });
  const accessToken = parse(token, options.accessToken, "SOCIAL_INPUT");
  if (typeof options.fetcher !== "function" || typeof options.admit !== "function") fail("SOCIAL_INPUT", 400);
  await options.admit();
  // Do not supply ad_account_id: Business Access would switch operation owner.
  const profile = await requestLegacySocialJson(options.fetcher, "https://api.pinterest.com/v5/user_account", { method: "GET", headers: { Authorization: `Bearer ${accessToken}` }, signal: options.signal }, 2500);
  await options.admit(); return verifyPinterestAccountIdentity(profile);
}
const organizationUrn = z.string().regex(/^urn:li:organization:[0-9]{1,30}$/u);
const aclRow = z.object({ role: z.string().max(100), state: z.string().max(100), organization: organizationUrn.optional(), organizationTarget: organizationUrn.optional() }).passthrough();
const page = z.object({ elements: z.array(aclRow).max(100), paging: z.object({ start: z.number().int().nonnegative().safe(), count: z.number().int().min(1).max(100),
  total: z.number().int().nonnegative().safe().optional(), links: z.array(z.object({ rel: z.string().max(32), href: z.string().max(4096).optional() }).passthrough()).max(10).optional() }).passthrough() }).passthrough();
function nextStart(raw: z.infer<typeof page>, requestedStart: number, requestedCount: number) {
  const paging = raw.paging;
  if (paging.start !== requestedStart || paging.count > requestedCount || raw.elements.length > paging.count) fail("SOCIAL_ORGANIZATION_UNAVAILABLE");
  const next = paging.links?.filter(link => link.rel === "next");
  if (next && next.length > 1) fail("SOCIAL_ORGANIZATION_UNAVAILABLE");
  const expected = paging.start + paging.count;
  if (next?.length) {
    let url: URL; try { url = new URL(next[0].href || "", "https://api.linkedin.com"); } catch { return fail("SOCIAL_ORGANIZATION_UNAVAILABLE"); }
    const keys = [...url.searchParams.keys()];
    if (!next[0].href || url.origin !== "https://api.linkedin.com" || url.pathname !== "/rest/organizationAcls" || url.username || url.password || url.hash
      || keys.length !== new Set(keys).size || keys.some(key => !["q", "role", "state", "start", "count"].includes(key))
      || url.searchParams.get("q") !== "roleAssignee" || url.searchParams.get("role") !== "ADMINISTRATOR" || url.searchParams.get("state") !== "APPROVED"
      || url.searchParams.get("start") !== String(expected) || url.searchParams.get("count") !== String(paging.count) || raw.elements.length === 0) fail("SOCIAL_ORGANIZATION_UNAVAILABLE");
    return expected;
  }
  if (paging.total !== undefined && paging.total > expected || paging.links === undefined && raw.elements.length === paging.count) return expected;
  return null;
}
async function organizationNames(options: ReadOptions & { apiVersion: string }, organizations: Map<string, LinkedInOrganization>, deadline: number) {
  const remaining = Math.floor(deadline - performance.now()); if (remaining <= 0) return;
  const ids = [...organizations.keys()];
  await options.admit(); let payload: any;
  try {
    // Names decorate only ACL-issued IDs; this lookup never grants selection.
    // https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-lookup-api
    payload = await requestLegacySocialJson(options.fetcher, `https://api.linkedin.com/rest/organizations?ids=List(${ids.join(",")})`, { method: "GET", headers: {
      Authorization: `Bearer ${options.accessToken}`, "LinkedIn-Version": options.apiVersion, "X-Restli-Protocol-Version": "2.0.0" }, signal: options.signal }, Math.min(2500, remaining));
  } catch (error) { if (!(error instanceof LegacySocialTransportError)) throw error; }
  await options.admit();
  if (!payload?.results || typeof payload.results !== "object" || Array.isArray(payload.results)) return;
  for (const id of ids) {
    const value = payload.results[id], sourceId = typeof value?.id === "string" ? value.id : Number.isSafeInteger(value?.id) ? String(value.id) : "";
    const name = label.safeParse(value?.localizedName);
    if (sourceId !== id || payload.statuses?.[id] !== 200 || payload.errors?.[id] !== undefined || !name.success || !name.data.trim()) continue;
    organizations.set(id, Object.freeze({ id, name: name.data.trim() }));
  }
}
export async function readLinkedInAuthorizedOrganizations(rawOptions: ReadOptions & { apiVersion: string }): Promise<LinkedInOrganizationDiscovery> {
  const options = Object.freeze({ ...rawOptions });
  const accessToken = parse(token, options.accessToken, "SOCIAL_INPUT"), apiVersion = parse(version, options.apiVersion, "SOCIAL_INPUT");
  if (typeof options.fetcher !== "function" || typeof options.admit !== "function" || options.now !== undefined && typeof options.now !== "function") fail("SOCIAL_INPUT", 400);
  const now = options.now || Date.now, organizations = new Map<string, LinkedInOrganization>(), deadline = performance.now() + 10_000;
  let start = 0;
  for (let index = 0; index < LINKEDIN_ORGANIZATION_PAGE_LIMIT; index++) {
    await options.admit();
    const remaining = Math.floor(deadline - performance.now()); if (remaining <= 0) fail("SOCIAL_ORGANIZATION_UNAVAILABLE");
    const query = new URLSearchParams({ q: "roleAssignee", role: "ADMINISTRATOR", state: "APPROVED", count: "25", start: String(start) });
    const raw = await requestLegacySocialJson(options.fetcher, `https://api.linkedin.com/rest/organizationAcls?${query}`, { method: "GET", headers: {
      Authorization: `Bearer ${accessToken}`, "LinkedIn-Version": apiVersion, "X-Restli-Protocol-Version": "2.0.0" }, signal: options.signal }, Math.min(2500, remaining));
    await options.admit();
    const response = parse(page, raw, "SOCIAL_ORGANIZATION_UNAVAILABLE");
    for (const row of response.elements) {
      if (row.role !== "ADMINISTRATOR" || row.state !== "APPROVED") continue;
      const urn = row.organization || row.organizationTarget;
      if (!urn || row.organization && row.organizationTarget && row.organization !== row.organizationTarget) fail("SOCIAL_ORGANIZATION_UNAVAILABLE");
      const id = urn.slice("urn:li:organization:".length);
      organizations.set(id, Object.freeze({ id, name: `LinkedIn organization ${id}` }));
      if (organizations.size > LINKEDIN_ORGANIZATION_LIMIT) fail("SOCIAL_ORGANIZATION_LIMIT");
    }
    const next = nextStart(response, start, 25);
    if (next === null) {
      if (!organizations.size) fail("SOCIAL_ORGANIZATION_UNAVAILABLE");
      await organizationNames({ ...options, accessToken, apiVersion }, organizations, deadline);
      const at = now(); if (!Number.isSafeInteger(at) || at < 1 || at > 8_640_000_000_000_000) fail("SOCIAL_INPUT", 400);
      await options.admit();
      return Object.freeze({ organizations: Object.freeze([...organizations.values()]), verifiedAt: new Date(at).toISOString() });
    }
    start = next;
  }
  fail("SOCIAL_ORGANIZATION_LIMIT");
}
export function assertLinkedInOrganizationSelection(discovery: Pick<LinkedInOrganizationDiscovery, "organizations">, selectedId: unknown): LinkedInOrganization {
  const id = parse(organizationId, selectedId, "SOCIAL_INPUT"), organizations = parse(z.array(z.object({ id: organizationId, name: label }).strict()).min(1).max(LINKEDIN_ORGANIZATION_LIMIT), discovery.organizations, "SOCIAL_ORGANIZATION_UNAVAILABLE");
  if (new Set(organizations.map(row => row.id)).size !== organizations.length) fail("SOCIAL_ORGANIZATION_UNAVAILABLE");
  const selected = organizations.find(row => row.id === id); if (!selected) fail("SOCIAL_ORGANIZATION_UNAVAILABLE");
  return Object.freeze({ ...selected });
}
export async function verifyLinkedInOrganizationAuthorization(options: ReadOptions & { apiVersion: string; organizationId: string }) {
  const selectedId = parse(organizationId, options.organizationId, "SOCIAL_INPUT");
  return assertLinkedInOrganizationSelection(await readLinkedInAuthorizedOrganizations(options), selectedId);
}
