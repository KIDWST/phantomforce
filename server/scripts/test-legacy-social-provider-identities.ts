import assert from "node:assert/strict";
import { verifyPinterestAccountIdentity, readPinterestAccountIdentity, readLinkedInAuthorizedOrganizations, assertLinkedInOrganizationSelection, verifyLinkedInOrganizationAuthorization } from "../src/connectors/legacy-social-provider-identities.js";

let checks = 0;
const equal = (actual: unknown, expected: unknown, label: string) => { assert.deepEqual(actual, expected, label); checks++; };
const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; };
async function rejected(value: Promise<unknown>, code: string) { await assert.rejects(value, error => (error as { code?: string }).code === code); checks++; }
function invalid(work: () => unknown, code: string) { assert.throws(work, error => (error as { code?: string }).code === code); checks++; }
const accountId = "2783136121146311751";
equal(verifyPinterestAccountIdentity({ id: accountId, username: "mutable_name", business_name: "Business name" }), { accountId, accountName: "Business name", accountHandle: "mutable_name" }, "Pinterest preserves the actual decimal string beyond JS integer precision");
equal(verifyPinterestAccountIdentity({ id: accountId, username: "changed_name" }).accountId, accountId, "Username changes do not change provider identity");
for (const raw of [{ username: "legacy_username" }, { id: 2783136121146311751, username: "name" }, { id: "urn:wrong:1" }, { id: " " + accountId }, { id: "" }, { id_token: "unsigned.jwt.claims", username: "name" }]) invalid(() => verifyPinterestAccountIdentity(raw), "SOCIAL_IDENTITY_UNVERIFIED");
const response = (url: string, value: unknown, status = 200) => { const result = new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } }); Object.defineProperty(result, "url", { value: url }); return result; };
const calls: Array<{ url: string; init?: RequestInit }> = [];
let admitted = 0;
const pinterestOptions = { accessToken: "fixture_pinterest_token", admit: async () => { admitted++; }, fetcher: (async (input, init) => { calls.push({ url: String(input), init }); return response(String(input), { id: accountId, username: "test" }); }) as typeof fetch };
equal((await readPinterestAccountIdentity(pinterestOptions)).accountId, accountId, "Pinterest read establishes ID from the token owner's actual account endpoint");
equal([calls[0].url, calls[0].init?.method, calls[0].init?.redirect, admitted], ["https://api.pinterest.com/v5/user_account", "GET", "error", 2], "Identity read never supplies Business Access override and rechecks authority after the bounded read");
let forbidden = 0;
const mutablePinterest = { ...pinterestOptions, admit: async () => { mutablePinterest.accessToken = "changed_token"; mutablePinterest.fetcher = (async () => { forbidden++; throw Error("wrong transport"); }) as typeof fetch; } };
await readPinterestAccountIdentity(mutablePinterest);
equal([forbidden, new Headers(calls.at(-1)!.init?.headers).get("authorization")], [0, "Bearer fixture_pinterest_token"], "Queued identity reader retains its admitted transport/token snapshot");
await rejected(readPinterestAccountIdentity({ ...pinterestOptions, admit: async () => { throw Object.assign(Error("fixture revoked"), { code: "SOCIAL_AUTHORITY" }); } }), "SOCIAL_AUTHORITY");

const acl = (id: string, alias = false) => ({ role: "ADMINISTRATOR", state: "APPROVED", [alias ? "organizationTarget" : "organization"]: "urn:li:organization:" + id });
function linkedin(payloads: unknown[], admit = async () => {}) {
  const requests: string[] = [];
  const options = { accessToken: "fixture_linkedin_token", apiVersion: "202609", now: () => 1_795_980_000_000, admit,
    fetcher: (async (input, init) => { const url = String(input); requests.push(url); equal([init?.method, init?.redirect, new Headers(init?.headers).get("LinkedIn-Version"), new Headers(init?.headers).get("X-Restli-Protocol-Version")], ["GET", "error", "202609", "2.0.0"], "LinkedIn discovery uses the fixed read protocol"); return response(url, payloads[requests.length - 1] || { results: {}, statuses: {}, errors: {} }); }) as typeof fetch };
  return { requests, options };
}
const discovery = linkedin([{ elements: [acl("123"), acl("456", true), acl("123"), { ...acl("999"), state: "REVOKED" }], paging: { count: 25, start: 0, links: [] } }]);
const organizations = await readLinkedInAuthorizedOrganizations(discovery.options);
equal(organizations.organizations.map(row => row.id), ["123", "456"], "Only distinct currently approved administrator organizations become choices");
equal(organizations.verifiedAt, "2026-11-29T19:20:00.000Z", "Verification time is explicit and deterministic");
equal(assertLinkedInOrganizationSelection(organizations, "456").id, "456", "The operator explicitly chooses the second organization");
invalid(() => assertLinkedInOrganizationSelection(organizations, "999"), "SOCIAL_ORGANIZATION_UNAVAILABLE");
invalid(() => assertLinkedInOrganizationSelection(organizations, 123), "SOCIAL_INPUT");
check(Object.isFrozen(organizations) && Object.isFrozen(organizations.organizations), "Issued discovery cannot be retargeted in memory");
const next = "/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=1&start=1";
const pages = linkedin([{ elements: [acl("1")], paging: { count: 1, start: 0, links: [{ rel: "next", href: next }] } }, { elements: [acl("2")], paging: { count: 25, start: 1, links: [] } }]);
equal((await readLinkedInAuthorizedOrganizations(pages.options)).organizations.map(row => row.id), ["1", "2"], "Bounded paging preserves verified organizations beyond the first page");
check(pages.requests.every(url => new URL(url).origin === "https://api.linkedin.com" && (new URL(url).pathname === "/rest/organizationAcls" && new URL(url).searchParams.get("q") === "roleAssignee" || new URL(url).pathname === "/rest/organizations")), "Only locally constructed ACL/name lookup paths are used");
const named = linkedin([{ elements: [acl("123"), acl("456")], paging: { count: 25, start: 0, links: [] } }, { results: { "123": { id: 123, localizedName: "Verified business name" }, "456": { id: 999, localizedName: "Wrong organization name" }, "789": { id: 789, localizedName: "Unlisted organization" } }, statuses: { "123": 200, "456": 200, "789": 200 }, errors: {} }]);
equal((await readLinkedInAuthorizedOrganizations(named.options)).organizations, [{ id: "123", name: "Verified business name" }, { id: "456", name: "LinkedIn organization 456" }], "Names decorate only the exact authorized IDs; mismatched and unlisted organizations cannot become choices");
for (const payload of [
  { elements: [acl("1")], paging: { count: 25, start: 1, links: [] } },
  { elements: [acl("1")], paging: { count: 25, start: 0, links: [{ rel: "next", href: "https://attacker.example/read?token=leak" }] } },
  { elements: [{ ...acl("1"), organizationTarget: "urn:li:organization:2" }], paging: { count: 25, start: 0, links: [] } },
  { elements: [{ ...acl("1"), organization: "urn:li:person:1" }], paging: { count: 25, start: 0, links: [] } },
  { elements: [], paging: { count: 25, start: 0, links: [] } },
  { elements: [acl("1")] },
]) await rejected(readLinkedInAuthorizedOrganizations(linkedin([payload]).options), "SOCIAL_ORGANIZATION_UNAVAILABLE");
const repeatedPages = Array.from({ length: 4 }, (_, page) => ({ elements: Array.from({ length: 25 }, (_, offset) => acl(String(page * 25 + offset + 1))), paging: { start: page * 25, count: 25, links: [{ rel: "next", href: `/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=25&start=${(page + 1) * 25}` }] } }));
const bounded = linkedin(repeatedPages); await rejected(readLinkedInAuthorizedOrganizations(bounded.options), "SOCIAL_ORGANIZATION_LIMIT"); equal(bounded.requests.length, 4, "Exhausted discovery never presents an unverified partial list as complete");
await rejected(verifyLinkedInOrganizationAuthorization({ ...linkedin([{ elements: [acl("123")], paging: { count: 25, start: 0, links: [] } }]).options, organizationId: "456" }), "SOCIAL_ORGANIZATION_UNAVAILABLE");
equal((await verifyLinkedInOrganizationAuthorization({ ...linkedin([{ elements: [acl("456")], paging: { count: 25, start: 0, links: [] } }]).options, organizationId: "456" })).id, "456", "Selection rechecks current authenticated authorization without exchanging any code");
check([...calls.map(row => row.url), ...discovery.requests, ...pages.requests, ...bounded.requests].every(url => !/oauth|token|publish|send/u.test(new URL(url).pathname)), "Every helper operation is a read; there is no code replay or external publication");
console.log(`Legacy social provider identities: ${checks} synthetic checks passed; no real providers or credentials.`);
