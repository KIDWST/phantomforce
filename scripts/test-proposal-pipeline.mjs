import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

const files = {
  store: read("server/src/proposals/proposal-store.ts"),
  server: read("server/src/index.ts"),
  coreClient: read("app/js/store.js"),
  client: read("app/js/proposalpipeline.js"),
  workspaces: read("app/js/workspaces.js"),
  staticServer: read("ops/admin-live/admin-static-server.mjs"),
  audit: read("scripts/audit-client-setup-data-model.mjs"),
  packageJson: read("package.json"),
};

const must = (source, pattern, message) => assert.match(source, pattern, message);

must(files.store, /ProposalDocument/u, "Proposal store must define a durable document.");
must(files.store, /ProposalStatus/u, "Proposal store must define proposal statuses.");
must(files.store, /"draft" \| "sent-ready" \| "sent" \| "won" \| "lost" \| "invoice-ready"/u, "Proposal statuses must preserve the existing forge states.");
must(files.store, /createProposalDraft/u, "Proposal store must create draft proposals.");
must(files.store, /updateProposalDraft/u, "Proposal store must update draft proposals.");
must(files.store, /deleteProposalDraft/u, "Proposal store must delete draft proposals.");
must(files.store, /acceptProposalVersion/u, "Proposal store must bind acceptance to an immutable proposal version.");
must(files.store, /convertAcceptedProposal/u, "Proposal store must convert accepted proposals idempotently.");
must(files.store, /priceMinor/u, "Proposal totals must use integer minor-unit arithmetic.");
must(files.store, /payloadHash/u, "Proposal versions must carry deterministic payload hashes.");
must(files.store, /serverBacked:\s*true/u, "Proposal drafts must be marked server-backed after normalization.");

for (const route of [
  /app\.get\("\/api\/proposals"/u,
  /app\.post\("\/api\/proposals"/u,
  /app\.post\("\/api\/proposals\/:proposalId"/u,
  /app\.delete\("\/api\/proposals\/:proposalId"/u,
  /app\.post\("\/api\/proposals\/:proposalId\/accept"/u,
  /app\.post\("\/api\/proposals\/:proposalId\/convert"/u,
]) {
  must(files.server, route, `Server route missing: ${route}`);
}

must(files.server, /canWriteCrm\(session\)/u, "Proposal routes must require the same member write boundary as CRM.");
must(files.server, /provider_called:\s*false/u, "Proposal routes must not claim provider calls.");
must(files.server, /outbound_action_executed:\s*false/u, "Proposal routes must not send outbound actions.");
must(files.server, /public_exposure_changed:\s*false/u, "Proposal routes must not change public exposure.");
must(files.staticServer, /urlPath\.startsWith\("\/api\/proposals"\)/u, "Static server must proxy proposal API routes.");

for (const exported of ["loadProposals", "createProposal", "updateProposal", "deleteProposal"]) {
  must(files.client, new RegExp(`export async function ${exported}`, "u"), `Client API must export ${exported}.`);
}
must(files.coreClient, /export function friendlyBackendError/u, "Shared client core must expose a friendly backend error formatter.");
must(files.client, /friendlyBackendError[\s\S]*Sign in to load server-backed proposals/u, "Proposal client must hide raw auth transport errors behind a clean sign-in message.");

must(files.workspaces, /Server proposals saved/u, "Proposal Forge must display server proposal state.");
must(files.workspaces, /loadProposals/u, "Proposal Forge must load server proposals.");
must(files.workspaces, /createServerProposal/u, "Proposal Forge must create server proposals.");
must(files.workspaces, /updateServerProposal/u, "Proposal Forge must update server proposals.");
must(files.workspaces, /deleteServerProposal/u, "Proposal Forge must delete server proposals.");
must(files.workspaces, /proposalServerAvailable\(\)[\s\S]*createServerProposal\(\{ \.\.\.p, leadId: l\.id \}\)/u, "Lead conversion must create server-backed proposal drafts when signed in.");
must(files.workspaces, /Nothing was sent/u, "Proposal Forge must clearly preserve the draft-only send boundary.");
must(files.audit, /PERSIST-PROPOSALS/u, "Structured audit must report proposal persistence.");
must(files.packageJson, /test:proposal-pipeline/u, "Root package must expose the proposal pipeline regression test.");

const proposalRouteStart = files.server.indexOf('app.get("/api/proposals"');
const proposalRouteEnd = files.server.indexOf('app.get("/api/finance/ledger"', proposalRouteStart);
assert.ok(proposalRouteStart >= 0 && proposalRouteEnd > proposalRouteStart, "Proposal route safety scope must be discoverable.");
const proposalRoutes = files.server.slice(proposalRouteStart, proposalRouteEnd);
const joined = `${files.store}\n${proposalRoutes}\n${files.client}\n${files.workspaces}`;
assert.doesNotMatch(joined, /provider_called:\s*true|outbound_action_executed:\s*true|public_exposure_changed:\s*true/iu, "Proposal pipeline must not perform external/provider/public actions.");
assert.doesNotMatch(files.store, /fake email|fake phone|invent real/iu, "Proposal store must not seed fake contact details.");

const tenant = "client-chicagoshots";
const project = {
  id: "573d7652-93b8-4ad3-ac8a-230fcb2b3c49",
  clientContactId: "51aefcc2-fafa-4ef0-88c2-32f7a5a5af20",
  updatedAt: "2026-12-13T14:00:00.000Z",
  title: "Fixture tournament job", buyer: "Fixture league", contact: "Fixture organizer",
};
let currentProject = project;
const createQuoteClient = runInNewContext(
  files.client.replace(/^import [^\r\n]+/gm, "").replace(/^export /gm, "") + "\ncreateChicagoShotsQuoteClient;",
  {
    AbortSignal,
    currentTenantId: () => tenant,
    session: { token: () => "fixture-token", get: () => ({ sessionId: "fixture-session" }) },
    fetch: async (path, options) => {
      assert.equal(path, `/api/proposals/project-draft?tenant_id=${tenant}&project_id=${project.id}`);
      assert.equal(options.method ?? "GET", "GET");
      assert.equal(options.cache, "no-store");
      return Response.json({ ok: true, tenant_id: tenant, project: currentProject });
    },
  },
);
const quoteClient = createQuoteClient({ isCurrent: () => true, signal: new AbortController().signal });
const readDraft = async () => JSON.parse(JSON.stringify(await quoteClient.loadQuoteDraftProject(project.id)));
assert.deepEqual(await readDraft(), project, "Standalone jobs and older responses remain usable.");
const originalRequest = {
  status: "available", sportsCoverage: "multi-date", dateStart: "2027-01-09", dateEnd: "2027-01-10",
  timeStart: "10:00", location: "Fixture venue", deliverables: ["Recap", "Vertical clips"],
  brief: "Film both dates.\nStart with the afternoon games.",
};
currentProject = { ...project, originalRequest };
assert.deepEqual((await readDraft()).originalRequest, originalRequest, "Review context preserves the exact supported fields.");
currentProject = { ...project, originalRequest: { ...originalRequest, contactEmail: "private@example.invalid" } };
assert.equal((await readDraft()).originalRequest.contactEmail, undefined, "Unrecognized request fields are never trusted.");
for (const badContext of [
  { status: "future-state" },
  { ...originalRequest, sportsCoverage: "other" },
  { ...originalRequest, dateStart: "2027-02-30" },
  { ...originalRequest, timeStart: "25:00" },
  { ...originalRequest, deliverables: ["Recap", { text: "unsupported" }] },
  { ...originalRequest, brief: "x".repeat(6001) },
]) {
  currentProject = { ...project, originalRequest: badContext };
  assert.deepEqual(await readDraft(), { ...project, originalRequest: { status: "unavailable" } },
    "Unverifiable review context does not block the saved buyer and job.");
}

console.log(JSON.stringify({
  ok: true,
  product: "Proposal drafts server persistence",
  routes: 6,
  statuses: ["draft", "sent-ready", "sent", "won", "lost", "invoice-ready"],
  serverBacked: true,
  externalActions: false,
}, null, 2));
