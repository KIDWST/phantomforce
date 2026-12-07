import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { composePrivateInboxAdapters } from "../src/business-workspaces/private-inbox-adapters.js";
import { getOperationsInbox, mergeOperationsInboxEphemeral, type OperationsInboxEphemeralAdapter, type OperationsInboxItem, type OperationsInboxSource } from "../src/business-workspaces/operations-inbox.js";
import { registerOperationsInboxRoutes } from "../src/business-workspaces/operations-inbox-routes.js";
import { createNativeYouTubeWorkspaceProjections } from "../src/business-workspaces/native-youtube-workspace-projections.js";
import { createWorkspaceIntakeProjections } from "../src/business-workspaces/workspace-intake-projections.js";
const temporary = await mkdtemp(join(tmpdir(), "pf-private-inbox-fence-")), tenant = "hot-flash-docs", at = "2026-11-29T20:00:00.000Z", sessionId = "private-fence-session-123456789", userId = "fixture-owner";
let checks = 0; const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; }, equal = (left: unknown, right: unknown, label = "") => { assert.deepEqual(left, right, label); checks++; };
const source = (id: string): OperationsInboxSource => ({ id, label: id, available: false, connectionState: "unavailable", analyticsState: "not_connected", inboxState: "error", detail: "Source unavailable", lastSyncedAt: null });
const item = (source: string, n: number): OperationsInboxItem => ({ id: "inb_" + createHash("sha256").update(source + n).digest("hex").slice(0, 40), tenantId: tenant, source, sourceId: "fixture-" + n, sourceLabel: source, kind: "comment", title: source + " comment", body: "PRIVATE_" + source, author: "Fixture", occurredAt: at, url: null, status: "new", priority: "normal", categoryId: "general", assignee: "", notes: "", version: 1, createdAt: at, updatedAt: at, origin: "source", readOnlySource: true, lastObservedAt: null, expiresAt: null });
const adapter = (id: string, count: number): OperationsInboxEphemeralAdapter => { const read = async () => ({ items: Array.from({ length: count }, (_, n) => item(id, n)), sources: [{ ...source(id), available: true, inboxState: "ready" as const }] }); return { read, sync: read, triage: async () => null }; };
try {
  const yt = adapter("native-youtube", 1000), fb = adapter("native-facebook", 1000), ig = adapter("native-instagram", 1000), intake = adapter("hosted-intake", 200), inputs = [{ unavailable: source("native-youtube"), adapter: yt }, { unavailable: source("native-facebook"), adapter: fb }, { unavailable: source("hosted-intake"), adapter: intake }, { unavailable: source("native-instagram"), adapter: ig }];
  const base = await getOperationsInbox(tenant, { root: join(temporary, "inbox"), sources: [], projectors: [] }), composed = composePrivateInboxAdapters(inputs), full = await composed.read();
  equal(mergeOperationsInboxEphemeral(tenant, base, full).items.length, 3200, "Full bounded YouTube/Facebook/Instagram/hosted projections coexist without dropping peers");
  const withProjects = composePrivateInboxAdapters([...inputs, { unavailable: source("native-project-booking"), adapter: adapter("native-project-booking", 100) }]), projectView = await withProjects.read();
  equal(mergeOperationsInboxEphemeral(tenant, base, projectView).items.length, 3300, "All existing private sources plus one hundred actual project requests coexist");
  (await withProjects.prepareView!(projectView)).assertCurrent(); equal(projectView.items.length, 3300);
  const projectOver = await composePrivateInboxAdapters([...inputs, { unavailable: source("native-project-booking"), adapter: adapter("native-project-booking", 101) }]).read();
  equal(projectOver.items.length, 3200, "Oversized project source fails independently without removing existing provider sources"); equal(projectOver.sources.find(row => row.id === "native-project-booking")?.available, false);
  assert.throws(() => mergeOperationsInboxEphemeral(tenant, base, { items: [...projectView.items, item("native-project-booking", 101)], sources: projectView.sources }), { code: "INBOX_CAPACITY" }); checks++;
  const tooMany = await composePrivateInboxAdapters([inputs[0], { unavailable: source("native-facebook"), adapter: adapter("native-facebook", 1001) }, inputs[2]]).read();
  equal(tooMany.items.length, 1200, "Over-cap Facebook adapter fails closed without deleting YouTube/intake from this response"); equal(tooMany.sources.find(row => row.id === "native-facebook")?.available, false);
  const igOver = await composePrivateInboxAdapters([...inputs.slice(0,3), { unavailable: source("native-instagram"), adapter: adapter("native-instagram",1001) }]).read();
  equal(igOver.items.length,2200,"Over-cap Instagram fails independently while all existing bounded sources survive"); equal(igOver.sources.find(row=>row.id==="native-instagram")?.available,false);
  equal(mergeOperationsInboxEphemeral(tenant,base,igOver).items.length,2200,"Safe composition remains readable after one oversized source fails");
  assert.throws(()=>mergeOperationsInboxEphemeral(tenant,base,{items:[...full.items,item("native-instagram",1001)],sources:full.sources}),{code:"INBOX_CAPACITY"});checks++;
  assert.throws(() => mergeOperationsInboxEphemeral(tenant, base, { items: [item("gmail", 1)], sources: [source("gmail")] })); checks++;
  check(!full.sources.some(row => row.id === "gmail"), "Gmail remains a separate authorized in-memory mailbox feed and is excluded from these persistence/snapshot caps");
  const fence = await composed.prepareView!(full); fence.assertCurrent(); equal(full.items.length, 3200); await assert.rejects(composed.prepareView!(structuredClone(full))); checks++;
  let revoked = false, prepared = 0, asserted = 0;
  const guarded = { ...adapter("native-facebook", 1), prepareView: async () => { prepared++; return { assertCurrent() { asserted++; if (revoked) throw Error("share revoked"); } }; } };
  const mixed = composePrivateInboxAdapters([{ unavailable: source("native-youtube"), adapter: adapter("native-youtube", 1) }, { unavailable: source("native-facebook"), adapter: guarded }, { unavailable: source("hosted-intake"), adapter: adapter("hosted-intake", 1) }]);
  const view = await mixed.read(), guard = await mixed.prepareView!(view); revoked = true; guard.assertCurrent(); equal([prepared, asserted], [1, 1]); equal(view.items.map(row => row.source), ["native-youtube", "hosted-intake"], "Failed final Facebook fence removes only Facebook content");
  const failedPrepare = composePrivateInboxAdapters([{ unavailable: source("native-facebook"), adapter: { ...guarded, prepareView: async () => { throw Error("prepare failed"); } } }, { unavailable: source("hosted-intake"), adapter: adapter("hosted-intake", 1) }]);
  const failed = await failedPrepare.read(); (await failedPrepare.prepareView!(failed)).assertCurrent(); equal(failed.items.map(row => row.source), ["hosted-intake"], "Failed asynchronous preparation also preserves independent sources");
  const asyncGuard = composePrivateInboxAdapters([{ unavailable: source("native-facebook"), adapter: { ...guarded, prepareView: async () => ({ assertCurrent: async () => undefined }) } }]);
  const asyncView = await asyncGuard.read(); (await asyncGuard.prepareView!(asyncView)).assertCurrent(); equal(asyncView.items, [], "An asynchronous final assertion cannot silently authorize a response");

  let triageWrites=0,protection="current";const issuedItems=new WeakSet<OperationsInboxItem>();
  const app = Fastify(); let role = "owner", member = true, finalProbe = false, release: (() => void) | undefined, gated = false;
  const session = (): AccessSession => ({ id: "db:" + sessionId, authSessionId: sessionId, userId, role: "client", canManageAccess: false, orgId: tenant, memberships: member ? [{ orgId: tenant, orgName: "Fixture", role }] : [] } as AccessSession);
  const load = async () => { if (finalProbe && !gated) { gated = true; await new Promise<void>(resolve => { release = resolve; }); } return session(); };
  const native = createNativeYouTubeWorkspaceProjections({ runtime: () => { throw Error("Member must not load YouTube"); }, loadCurrentSession: load }).inboxFactory;
  const hosted = createWorkspaceIntakeProjections({ root: join(temporary, "intake"), loadCurrentSession: load }).inboxFactory;
  registerOperationsInboxRoutes(app, { root: join(temporary, "route-inbox"), sources: [], projectors: [], authorize: () => session(), canWrite: () => true, loadCurrentSession: load, ephemeralFactory: actor => composePrivateInboxAdapters([
    { unavailable: source("native-youtube"), adapter: native(actor) }, { unavailable: source("hosted-intake"), adapter: hosted(actor) },
    { unavailable: source("native-facebook"), adapter: { ...adapter("native-facebook", 1), prepareView: async () => { finalProbe = true; return { assertCurrent() { if (revoked) throw Error("share revoked"); } }; },
      triage:async(id,input)=>{if(id!==item("native-facebook",0).id)return null;triageWrites++;const result={...item("native-facebook",0),version:triageWrites+1,notes:String((input as {notes?:string}).notes||"")};issuedItems.add(result);return result;},
      prepareItemView:async(value)=>{if(!issuedItems.has(value))throw Error("foreign receipt");const observed=protection;finalProbe=true;return{assertCurrent(){if(protection!==observed)throw Error("native item protection changed");}};}
    } },
  ]) });
  try {
    revoked = false; const pending = app.inject({ method: "GET", url: "/api/business-workspaces/inbox", headers: { "x-phantomforce-business": tenant } });
    for (let i = 0; i < 100 && !release; i++) await new Promise(resolve => setTimeout(resolve, 5)); check(Boolean(release), "Actual route reaches final outer authority after source preparation"); revoked = true; release!();
    const result = await pending; equal(result.statusCode, 200); check(!result.body.includes("PRIVATE_native-facebook"), "Late share revocation is asserted after final asynchronous actor check");
    for(const change of ["disconnected","sharing-changed","binding-changed"]){finalProbe=false;gated=false;release=undefined;protection="current";revoked=false;const beforeWrites=triageWrites;
      const updating=app.inject({method:"PATCH",url:"/api/business-workspaces/inbox/items/"+item("native-facebook",0).id,headers:{"x-phantomforce-business":tenant,origin:"https://app.phantomforce.online","content-type":"application/json"},payload:{expectedVersion:1,notes:"PRIVATE_SAVED_NATIVE_NOTES"}});
      for(let i=0;i<100&&!release;i++)await new Promise(resolve=>setTimeout(resolve,5));check(Boolean(release),"Actual triage route holds final outer DB permission after preparing exact receipt");protection=change;release!();const updated=await updating;equal(updated.statusCode,409,"Late "+change+" suppresses the old private triage body");check(!updated.body.includes("PRIVATE_native-facebook")&&!updated.body.includes("PRIVATE_SAVED_NATIVE_NOTES"),"No stale private body or notes escape after "+change);equal(triageWrites,beforeWrites+1,"Committed mutation is preserved, never falsely rolled back");}
    role = "member"; finalProbe = false; revoked = false; const shared = await app.inject({ method: "GET", url: "/api/business-workspaces/inbox", headers: { "x-phantomforce-business": tenant } }); equal(shared.statusCode, 200); equal(shared.json().items.map((row: OperationsInboxItem) => row.source), ["native-facebook"], "Member admission preserves adapter-specific YouTube/intake manager restrictions");
    equal((await app.inject({ method: "POST", url: "/api/business-workspaces/inbox/sync", headers: { "x-phantomforce-business": tenant, origin: "https://app.phantomforce.online" }, payload: {} })).statusCode, 403, "Shared read access does not grant generic sync or writes");
    member = false; equal((await app.inject({ method: "GET", url: "/api/business-workspaces/inbox", headers: { "x-phantomforce-business": tenant } })).statusCode, 403, "Missing current membership suppresses the whole private response");
  } finally { release?.(); await app.close(); }
  console.log(JSON.stringify({ ok: true, suite: "private-inbox-fences", checks, aggregatePrivateCap: 3300, gmailSeparate: true, isolatedSourceFailure: true, finalSynchronousFence: true, noProviderCalls: true }));
} finally { await rm(temporary, { recursive: true, force: true }); }
