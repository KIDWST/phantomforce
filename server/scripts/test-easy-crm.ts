/* API verification for org-scoped Easy CRM in disposable PostgreSQL:
   fixture provisioning and login -> settings -> contact CRUD -> org isolation. */

import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

const BASE = process.env.BASE ?? "http://127.0.0.1:5392";
const DEV_ADMIN_PASSWORD = process.env.PHANTOMFORCE_EASY_CRM_DEV_PASSWORD ?? "phantom-dev-password";
const runId = Date.now().toString(36);

const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);
const database = new URL(process.env.DATABASE_URL || "postgresql://invalid/");
const server = new URL(BASE);
if (!["postgresql:", "postgres:"].includes(database.protocol) || !loopback.has(database.hostname)
  || database.pathname !== "/phantomforce_crm_test" || server.protocol !== "http:" || !loopback.has(server.hostname)) {
  throw new Error("Easy CRM fixtures require the dedicated loopback Postgres and HTTP test server.");
}

const { createSelfServeAccount } = await import("../src/access/user-accounts.js");
const { prisma } = await import("../src/access/prisma-runtime.js");

let pass = 0;
let fail = 0;

function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail.slice(0, 180)}` : ""}`);
  ok ? pass++ : fail++;
}

async function api(path: string, options: { method?: string; token?: string; businessId?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.businessId) headers["x-phantomforce-business"] = options.businessId;
  const response = await fetch(`${BASE}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, ok: response.ok, json };
}

let devAdminToken = "";

async function ensureWritableTestPlan(orgId: string, prefix: string) {
  if (!devAdminToken) {
    const adminLogin = await api("/auth/login", {
      method: "POST",
      body: { email: "jordan@phantomforce.local", password: DEV_ADMIN_PASSWORD },
    });
    check("test super-admin login returns token", adminLogin.status === 200 && adminLogin.json.token, `HTTP ${adminLogin.status}`);
    if (!adminLogin.json.token) throw new Error("Easy CRM test could not obtain the seeded test super-admin session.");
    devAdminToken = adminLogin.json.token as string;
  }

  const plan = await api(`/admin/orgs/${orgId}/plan`, {
    method: "POST",
    token: devAdminToken,
    body: { planKey: "professional", status: "active", note: "isolated Easy CRM verification" },
  });
  check(`${prefix} receives writable test plan through admin API`, plan.status === 200 && plan.json.entitlements?.planKey === "professional" && plan.json.entitlements?.effectiveStatus === "active", JSON.stringify(plan.json));
  if (!plan.ok) throw new Error(`${prefix} test plan assignment failed.`);
}

async function provisionAndLogin(prefix: string) {
  const email = `${prefix}-${runId}@phantomforce.local`;
  const username = `${prefix}_${runId}`;
  const password = `${prefix}-password-123`;
  const fixtureBase = resolve(tmpdir());
  const customizationRoot = await mkdtemp(join(fixtureBase, "pf-easy-crm-fixture-"));
  const previousCustomizationRoot = process.env.PHANTOMFORCE_CUSTOMIZATION_DIR;
  let orgId: string;
  try {
    process.env.PHANTOMFORCE_CUSTOMIZATION_DIR = customizationRoot;
    const fixture = await createSelfServeAccount({ email, username, password, name: `${prefix} CRM Test`, organizationName: `${prefix} Org` });
    check(`${prefix} direct fixture provisioning creates an isolated organization`, fixture.ok && Boolean(fixture.orgId));
    if (!fixture.ok) throw new Error(`${prefix} fixture provisioning failed: ${fixture.error}`);
    orgId = fixture.orgId;
  } finally {
    if (previousCustomizationRoot === undefined) delete process.env.PHANTOMFORCE_CUSTOMIZATION_DIR;
    else process.env.PHANTOMFORCE_CUSTOMIZATION_DIR = previousCustomizationRoot;
    await prisma?.$disconnect();
    if (dirname(resolve(customizationRoot)) === fixtureBase) await rm(customizationRoot, { recursive: true, force: true });
  }
  await ensureWritableTestPlan(orgId, prefix);
  const login = await api("/auth/login", { method: "POST", body: { email: username, password } });
  check(`${prefix} login returns a token for the fixture organization`, login.status === 200 && login.json.token && login.json.session?.orgId === orgId, `HTTP ${login.status}`);
  if (!login.json.token || login.json.session?.orgId !== orgId) throw new Error(`${prefix} login did not return a session for the isolated organization.`);
  return { token: login.json.token as string, orgId };
}

const primary = await provisionAndLogin("crmprimary");

const settings = await api(`/orgs/${primary.orgId}/crm/settings`, {
  method: "POST",
  token: primary.token,
  body: { dailyPullTarget: 20, sourceMode: "daily", notes: "pull 20 new clients per day", brain: { kind: "phantomforce_org_crm_brain", lastNaturalCommand: "pull 20 new clients per day" } },
});
check("daily pull setting and hidden org brain persist", settings.status === 200 && settings.json.settings?.dailyPullTarget === 20 && settings.json.settings?.brain?.lastNaturalCommand, JSON.stringify(settings.json));

const pull = await api(`/orgs/${primary.orgId}/crm/pull`, {
  method: "POST",
  token: primary.token,
  body: { count: 3, prompt: "pull 3 gym clients per day", audience: "gym clients" },
});
const sourcedContactIds = Array.isArray(pull.json.contacts) ? pull.json.contacts.map((contact: any) => String(contact.id || "")).filter(Boolean) : [];
const successfulResearch = pull.status === 200
  && pull.json.ok === true
  && pull.json.provider_called === true
  && pull.json.outbound_action_executed === false
  && pull.json.public_exposure_changed === false
  && pull.json.source?.provider === "openstreetmap"
  && pull.json.contacts.every((contact: any) => contact.source === "OpenStreetMap public business directory"
    && contact.socials?.source?.startsWith("https://www.openstreetmap.org/")
    && contact.tags?.includes("consent:unknown"));
const truthfulProviderFailure = pull.status === 503
  && pull.json.error === "public_research_temporarily_unavailable"
  && pull.json.created === 0
  && Array.isArray(pull.json.contacts)
  && pull.json.contacts.length === 0
  && pull.json.provider_called === true
  && pull.json.outbound_action_executed === false
  && pull.json.public_exposure_changed === false;
check(
  "natural-language CRM pull sources public organizations or fails truthfully without placeholders",
  successfulResearch || truthfulProviderFailure,
  JSON.stringify(pull.json),
);

const create = await api(`/orgs/${primary.orgId}/crm/contacts`, {
  method: "POST",
  token: primary.token,
  body: {
    name: "Tak Test Contact",
    organization: "Neon Studio",
    email: "tak@example.test",
    phone: "555-0100",
    website: "https://neon.example.test",
    status: "new",
    value: 1500,
    nextStep: "Qualify project",
    socials: { instagram: "tak", tiktok: "takdev" },
    tags: ["creator", "warm"],
    fitScore: 91,
  },
});
const contactId = create.json.contact?.id as string | undefined;
check("contact create stores socials and org ws", create.status === 200 && contactId && create.json.contact.ws === primary.orgId && create.json.contact.socials?.instagram === "tak", JSON.stringify(create.json));
const secondCompanyContact = await api(`/orgs/${primary.orgId}/crm/contacts`, {
  method: "POST", token: primary.token,
  body: { name: "Neon Billing Contact", organization: "  neon   studio  ", email: "billing@neon.example.test", type: "client", status: "won" },
});
const secondCompanyContactId = secondCompanyContact.json.contact?.id as string | undefined;
check("contacts with the same normalized organization name remain distinct CRM contacts",
  secondCompanyContact.status === 200 && secondCompanyContactId && secondCompanyContactId !== contactId,
  JSON.stringify({ first: contactId, second: secondCompanyContactId }));
const companyHistory = await api(`/orgs/${primary.orgId}/crm/contacts/${contactId}/business-history`, { token: primary.token });
check("client history groups matching normalized organization names within the tenant",
  companyHistory.status === 200 && companyHistory.json.account?.name === "Neon Studio" && companyHistory.json.account?.contactCount === 2,
  JSON.stringify(companyHistory.json.account));

const list = await api(`/orgs/${primary.orgId}/crm`, { token: primary.token });
check(
  "CRM list preserves sourced organizations and the manually created contact inside one account",
  list.status === 200
    && list.json.settings?.dailyPullTarget === 3
    && list.json.settings?.sourceMode === (successfulResearch ? "public-research" : "research-required")
    && list.json.contacts?.some((c: any) => c.id === contactId),
  JSON.stringify(list.json),
);

const brainPackage = await api(`/orgs/${primary.orgId}/brain-package`, { token: primary.token });
check(
  "org brain package is hidden app data with CRM, Obsidian brain, and Hermes brain",
  brainPackage.status === 200
    && brainPackage.json.package?.storage?.hiddenInsideApp === true
    && brainPackage.json.package?.crm?.contacts?.some((c: any) => c.id === contactId)
    && brainPackage.json.package?.obsidianBrain?.private === true
    && brainPackage.json.package?.hermesBrain?.private === true
    && brainPackage.json.package?.redaction?.includesSecrets === false,
  JSON.stringify(brainPackage.json),
);

const patch = await api(`/orgs/${primary.orgId}/crm/contacts/${contactId}`, {
  method: "PATCH",
  token: primary.token,
  body: { status: "follow-up", phone: "555-9999", lastTouchAt: new Date().toISOString() },
});
check("contact patch updates pipeline fields without resetting omitted profile data", patch.status === 200
  && patch.json.contact?.status === "follow-up" && patch.json.contact?.phone === "555-9999"
  && patch.json.contact?.organization === "Neon Studio" && patch.json.contact?.email === "tak@example.test"
  && patch.json.contact?.value === 1500 && patch.json.contact?.socials?.instagram === "tak", JSON.stringify(patch.json));

const secondary = await provisionAndLogin("crmsecondary");
const isolatedList = await api(`/orgs/${secondary.orgId}/crm`, { token: secondary.token });
check("second org cannot see first org CRM contacts", isolatedList.status === 200 && isolatedList.json.contacts?.length === 0 && !isolatedList.json.contacts?.some((c: any) => c.id === contactId), JSON.stringify(isolatedList.json));

const wrongOrgFetch = await api(`/orgs/${primary.orgId}/crm`, { token: secondary.token });
check("cross-org CRM access is rejected", wrongOrgFetch.status === 403, JSON.stringify(wrongOrgFetch.json));

const wrongBrainFetch = await api(`/orgs/${primary.orgId}/brain-package`, { token: secondary.token });
check("cross-org brain package access is rejected", wrongBrainFetch.status === 403, JSON.stringify(wrongBrainFetch.json));

async function verifyLinkedProject(recordsRoot: string) {
  const root = await realpath(recordsRoot);
  const relativeRoot = relative(await realpath(tmpdir()), root);
  if (!relativeRoot || isAbsolute(relativeRoot) || relativeRoot.startsWith("..")) throw new Error("Project roundtrip requires a dedicated temporary business records root.");
  if (!contactId) throw new Error("Project roundtrip requires the saved primary CRM contact.");
  const endpoint = "/api/business-workspaces/records";
  const primaryScope = { token: primary.token, businessId: primary.orgId };
  const secondaryScope = { token: secondary.token, businessId: secondary.orgId };
  const directory = await api(`/orgs/${primary.orgId}/crm`, primaryScope);
  const client = directory.json.contacts?.find((row: { id?: string; ws?: string }) => row.id === contactId && row.ws === primary.orgId);
  check("The workspace-scoped CRM directory lists its real saved contact", directory.status === 200 && Boolean(client), `HTTP ${directory.status}`);

  const completedOn = "2026-11-17";
  const created = await api(endpoint, { ...primaryScope, method: "POST", body: {
    kind: "project", title: "Fixture completed studio work", customer: client?.organization || "Neon Studio", clientContactId: contactId,
    status: "complete", due: "2026-11-16", completedOn,
  } });
  const record = created.json.record;
  check("Native Projects saves a completed project with its CRM UUID and distinct completion date", created.status === 200
    && created.json.tenant_id === primary.orgId && record?.tenantId === primary.orgId && record?.clientContactId === contactId
    && record?.status === "complete" && record?.due === "2026-11-16" && record?.completedOn === completedOn && record?.version === 1, `HTTP ${created.status}`);
  if (!record?.id || !Number.isSafeInteger(record.version)) throw new Error("Native project fixture did not return a saved record.");

  const storedFile = join(root, createHash("sha256").update(primary.orgId).digest("hex") + ".json");
  const stored = JSON.parse(await readFile(storedFile, "utf8"));
  const initialRead = await api(endpoint, primaryScope);
  const loaded = initialRead.json.records?.find((row: { id?: string }) => row.id === record.id);
  check("The scoped project reload and isolated file agree on the saved CRM link", initialRead.status === 200 && loaded?.clientContactId === contactId
    && loaded?.completedOn === completedOn && stored.tenantId === primary.orgId && stored.records.some((row: { id?: string; clientContactId?: string; completedOn?: string }) =>
      row.id === record.id && row.clientContactId === contactId && row.completedOn === completedOn));

  const projectRoute = `${endpoint}/${encodeURIComponent(record.id)}`;
  const update = await api(projectRoute, { ...primaryScope, method: "PATCH", body: { expectedVersion: record.version, clientContactId: contactId, status: "production" } });
  check("The native project update verifies the same CRM contact and preserves completion history", update.status === 200
    && update.json.record?.version === record.version + 1 && update.json.record?.status === "production"
    && update.json.record?.clientContactId === contactId && update.json.record?.completedOn === completedOn, `HTTP ${update.status}`);

  const otherContact = await api(`/orgs/${secondary.orgId}/crm/contacts`, { ...secondaryScope, method: "POST", body: {
    name: "Other tenant fixture", organization: "Neon Studio",
  } });
  const otherContactId = otherContact.json.contact?.id;
  if (otherContact.status !== 200 || !otherContactId || otherContact.json.contact?.ws !== secondary.orgId) throw new Error("Could not provision the unrelated real contact fixture.");
  const primaryHistoryAfterForeignContact = await api(`/orgs/${primary.orgId}/crm/contacts/${contactId}/business-history`, { token: primary.token });
  check("matching organization names in another tenant do not enter this company history",
    primaryHistoryAfterForeignContact.status === 200 && primaryHistoryAfterForeignContact.json.account?.contactCount === 2,
    JSON.stringify(primaryHistoryAfterForeignContact.json.account));
  const beforeRejectedLink = await readFile(storedFile, "utf8");
  const crossTenantLink = await api(projectRoute, { ...primaryScope, method: "PATCH", body: { expectedVersion: record.version + 1, clientContactId: otherContactId } });
  const crossTenantRead = await api(endpoint, { token: secondary.token, businessId: primary.orgId });
  check("Another tenant's saved CRM contact cannot be attached to this project", crossTenantLink.status === 404
    && crossTenantRead.status === 403 && await readFile(storedFile, "utf8") === beforeRejectedLink, `HTTP ${crossTenantLink.status} and ${crossTenantRead.status}`);
  if (process.env.PHANTOMFORCE_INVOICE_DIR) await verifyLinkedInvoice(process.env.PHANTOMFORCE_INVOICE_DIR, record.id, contactId, otherContactId);
  await api(`/orgs/${secondary.orgId}/crm/contacts/${otherContactId}`, { ...secondaryScope, method: "DELETE" });
}

async function verifyLinkedInvoice(invoicesRoot: string, projectId: string, savedContactId: string, otherContactId: string) {
  const root = await realpath(invoicesRoot);
  const relativeRoot = relative(await realpath(tmpdir()), root);
  if (!relativeRoot || isAbsolute(relativeRoot) || relativeRoot.startsWith("..")) throw new Error("Invoice roundtrip requires a dedicated temporary invoice root.");
  const endpoint = "/api/invoices";
  const primaryScope = { token: primary.token, businessId: primary.orgId };
  const secondaryScope = { token: secondary.token, businessId: secondary.orgId };
  const post = (invoice: object, idempotencyKey = randomUUID()) => api(endpoint, { ...primaryScope, method: "POST", body: { invoice, idempotencyKey } });
  const draft = { projectId, clientContactId: savedContactId, clientName: "Fixture Billing Recipient", clientCompany: "Fixture Billing Company",
    status: "draft", issueDate: "2026-11-17", dueDate: "2026-12-17", currency: "USD",
    lineItems: [{ description: "Studio work", quantity: 1, unitPriceMinor: 25000 }] };
  const key = randomUUID();
  const attempts = await Promise.all([post(draft, key), post(draft, key), post(draft, key)]);
  const saved = attempts[0].json.invoice;
  check("Authenticated invoice creation links the same-tenant project and CRM contact exactly once", Boolean(saved?.id)
    && attempts.every(row => row.status === 200 && row.json.tenant_id === primary.orgId && row.json.invoice?.id === saved.id
      && row.json.invoice?.projectId === projectId && row.json.invoice?.clientContactId === savedContactId && row.json.invoice?.status === "draft")
    && attempts.filter(row => row.json.created === true).length === 1);
  const storedFile = join(root, primary.orgId + ".json");
  const beforeFailure = await readFile(storedFile, "utf8");
  const conflict = await post({ ...draft, clientCompany: "Changed billing company" }, key);
  const wrongContact = await post({ ...draft, projectId: undefined, clientContactId: otherContactId });
  const mismatch = await post({ ...draft, clientContactId: otherContactId });
  const otherProject = await api("/api/business-workspaces/records", { ...secondaryScope, method: "POST", body: { kind: "project", title: "Other studio project" } });
  if (otherProject.status !== 200 || !otherProject.json.record?.id) throw new Error("Could not provision the unrelated invoice project fixture.");
  const foreignProject = await post({ ...draft, projectId: otherProject.json.record.id });
  check("Conflicting retries and out-of-tenant references preserve the original invoice file", conflict.status === 409
    && wrongContact.status === 404 && mismatch.status === 409 && foreignProject.status === 404 && await readFile(storedFile, "utf8") === beforeFailure);

  const inferred = await post({ ...draft, clientContactId: undefined, clientName: undefined, clientCompany: undefined });
  check("A project-only draft inherits its real CRM contact and original company label", inferred.status === 200
    && inferred.json.invoice?.clientContactId === savedContactId && inferred.json.invoice?.clientCompany === "Neon Studio");

  const renamed = await api(`/orgs/${primary.orgId}/crm/contacts/${savedContactId}`, { ...primaryScope, method: "PATCH", body: { organization: "Renamed Fixture Company" } });
  const actual = await api(endpoint, primaryScope);
  const rows = actual.json.invoices || [];
  check("Invoice labels and links reload independently of later changes to the CRM organization", renamed.status === 200 && actual.status === 200 && rows.length === 2
    && rows.find((row: { id?: string }) => row.id === saved?.id)?.clientCompany === draft.clientCompany
    && rows.find((row: { id?: string }) => row.id === inferred.json.invoice?.id)?.clientCompany === "Neon Studio");
}

if (process.env.PHANTOMFORCE_BUSINESS_RECORDS_DIR) await verifyLinkedProject(process.env.PHANTOMFORCE_BUSINESS_RECORDS_DIR);
else console.log("SKIP  Native Project roundtrip requires an isolated temporary PHANTOMFORCE_BUSINESS_RECORDS_DIR.");

const del = await api(`/orgs/${primary.orgId}/crm/contacts/${contactId}`, { method: "DELETE", token: primary.token });
check("contact delete succeeds", del.status === 200, JSON.stringify(del.json));

for (const sourcedContactId of sourcedContactIds) {
  await api(`/orgs/${primary.orgId}/crm/contacts/${sourcedContactId}`, { method: "DELETE", token: primary.token });
}

await api(`/orgs/${primary.orgId}/crm/contacts/${secondCompanyContactId}`, { method: "DELETE", token: primary.token });
const afterDelete = await api(`/orgs/${primary.orgId}/crm`, { token: primary.token });
check("test contacts are removed after verification", afterDelete.status === 200 && !afterDelete.json.contacts?.some((c: any) => c.id === contactId || c.id === secondCompanyContactId || sourcedContactIds.includes(c.id)), JSON.stringify(afterDelete.json));

console.log(`\nCRM TEST SUMMARY: ${pass} pass, ${fail} fail`);
if (fail) process.exit(1);
