import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { createWorkforceAuthority } from "../src/workforce/workforce-authority.js";
import { registerWorkforceRoutes } from "../src/workforce/workforce-routes.js";

const root = await mkdtemp(join(tmpdir(), "phantomforce-workforce-http-"));
process.env.NODE_ENV = "development";
process.env.PHANTOMFORCE_AUTH_PROVIDER = "demo";
process.env.PHANTOMFORCE_ENABLE_DEMO_AUTH = "true";
process.env.PHANTOMFORCE_SKIP_SERVER_DOTENV = "true";
process.env.PHANTOMFORCE_SERVER_LISTEN = "false";
process.env.PHANTOMFORCE_SERVER_LOGGER = "false";
process.env.PHANTOMFORCE_WORK_GRAPH_DIR = root;

const readJson = <T>(response: { body: string }) => JSON.parse(response.body) as T;
const ownerTenant = "http-workforce-owner";
const origin="https://app.phantomforce.online",ownerSession="fixture-workforce-owner-session",clientSession="fixture-workforce-client-session",ownerToken="fixture-owner-token",clientToken="fixture-client-token";
function session(id:string):AccessSession{return {id:"db:"+id,userId:id===ownerSession?"fixture-owner":"fixture-client",authSessionId:id,label:"Synthetic DB session",role:"client",canManageAccess:false,memberships:[{orgId:id===ownerSession?ownerTenant:"http-other-business",orgName:"Synthetic",role:id===ownerSession?"owner":"client"}]};}
const authority=createWorkforceAuthority({loadLogin:async id=>[ownerSession,clientSession].includes(id)?session(id):undefined,loadEnablingUser:async(userId,tenantId)=>userId==="fixture-owner"&&tenantId===ownerTenant?{userId,tenantId,role:"owner",canWrite:true}:undefined});
const app=Fastify({logger:false});registerWorkforceRoutes(app,{authority,graphRoot:root,authorize:(request,reply)=>{const token=request.headers.authorization;if(token==="Bearer "+ownerToken)return session(ownerSession);if(token==="Bearer "+clientToken)return session(clientSession);reply.code(401).send({ok:false});}});

try {
  const unauthorized = await app.inject({ method: "GET", url: `/api/workforce/heartbeat?tenant_id=${ownerTenant}` });
  assert.equal(unauthorized.statusCode, 401, "the heartbeat must reject anonymous reads");
  const unauthorizedList = await app.inject({ method: "GET", url: `/api/workforce/actions?tenant_id=${ownerTenant}&type=email.send` });
  assert.equal(unauthorizedList.statusCode, 401, "the action list must reject anonymous reads");

  const ownerHeaders = { authorization: `Bearer ${ownerToken}`,"x-phantomforce-business":ownerTenant,origin,"content-type":"application/json" };

  const action = {
    type: "task.create",
    proposedBy: "user",
    rationale: "Prove the owner heartbeat over the real HTTP boundary.",
    policy: { surface: "internal", reversible: true, requiresApproval: false },
    payload: { title: "Verify workforce HTTP lifecycle", priority: "high", project: "Operations" },
  } as const;
  const create = await app.inject({
    method: "POST",
    url: "/api/workforce/actions",
    headers: ownerHeaders,
    payload: { tenant_id: ownerTenant, idempotency_key: "http:task:one", action },
  });
  assert.equal(create.statusCode, 200);
  const created = readJson<{ ok: boolean; action: { id: string; status: string; receipt: { id: string; verifiedAt: string } }; replayed: boolean }>(create);
  assert.equal(created.ok, true);
  assert.equal(created.action.status, "verified_complete");
  assert.ok(created.action.receipt.id);
  assert.ok(created.action.receipt.verifiedAt);

  const replay = await app.inject({
    method: "POST",
    url: "/api/workforce/actions",
    headers: ownerHeaders,
    payload: { tenant_id: ownerTenant, idempotency_key: "http:task:one", action },
  });
  assert.equal(readJson<{ replayed: boolean; action: { id: string } }>(replay).replayed, true);
  assert.equal(readJson<{ action: { id: string } }>(replay).action.id, created.action.id);

  const emailSend = await app.inject({
    method: "POST",
    url: "/api/workforce/actions",
    headers: ownerHeaders,
    payload: {
      tenant_id: ownerTenant,
      idempotency_key: "http:email:blocked",
      action: {
        type: "email.send",
        proposedBy: "ai",
        rationale: "Exercise the governed external-action boundary.",
        policy: { surface: "external", reversible: false, requiresApproval: true },
        payload: {
          to: ["client@example.com"],
          subject: "Follow-up",
          body: "Approved follow-up.",
          crmContactId: "crm-contact-42",
          clientDraftId: "comm-browser-42",
        },
      },
    },
  });
  const pending = readJson<{ action: { id: string; status: string } }>(emailSend).action;
  assert.equal(pending.status, "awaiting_approval");

  const emailActions = await app.inject({
    method: "GET",
    url: `/api/workforce/actions?tenant_id=${ownerTenant}&type=email.send&limit=20`,
    headers: ownerHeaders,
  });
  assert.equal(emailActions.statusCode, 200);
  const listed = readJson<{ actions: Array<{ id: string; type: string; payload: { crmContactId?: string; clientDraftId?: string } }>; total: number; document_version: number; checksum: string }>(emailActions);
  assert.equal(listed.total, 1);
  assert.equal(listed.actions[0]?.id, pending.id);
  assert.equal(listed.actions[0]?.type, "email.send");
  assert.equal(listed.actions[0]?.payload.crmContactId, "crm-contact-42");
  assert.equal(listed.actions[0]?.payload.clientDraftId, "comm-browser-42");
  assert.ok(listed.document_version > 0);
  assert.match(listed.checksum, /^[a-f0-9]{64}$/);

  const decision = await app.inject({
    method: "POST",
    url: `/api/workforce/actions/${pending.id}/decision`,
    headers: ownerHeaders,
    payload: { tenant_id: ownerTenant, decision: "approve" },
  });
  assert.equal(decision.statusCode, 200);
  const blocked = readJson<{ action: { status: string; receipt: { blockedReason: string; remediation: string } } }>(decision).action;
  assert.equal(blocked.status, "blocked");
  assert.match(blocked.receipt.blockedReason, /No verified email delivery connector/i);
  assert.match(blocked.receipt.remediation, /Connect and verify Gmail or Outlook/i);

  const heartbeatResponse = await app.inject({
    method: "GET",
    url: `/api/workforce/heartbeat?tenant_id=${ownerTenant}`,
    headers: ownerHeaders,
  });
  assert.equal(heartbeatResponse.statusCode, 200);
  const heartbeat = readJson<{
    heartbeat: { verified: unknown[]; blocked: unknown[]; nothingSlips: { openTaskCount: number } };
    execution: { verification: string; external_actions: string };
    outbound_action_executed: boolean;
  }>(heartbeatResponse);
  assert.equal(heartbeat.heartbeat.verified.length, 1);
  assert.equal(heartbeat.heartbeat.blocked.length, 1);
  assert.equal(heartbeat.heartbeat.nothingSlips.openTaskCount, 1);
  assert.equal(heartbeat.execution.verification, "read_back_required");
  assert.equal(heartbeat.execution.external_actions, "connector_gated");
  assert.equal(heartbeat.outbound_action_executed, false);

  const crossTenant = await app.inject({
    method: "GET",
    url: `/api/workforce/heartbeat?tenant_id=${ownerTenant}`,
    headers: { authorization: `Bearer ${clientToken}`,"x-phantomforce-business":ownerTenant },
  });
  assert.equal(crossTenant.statusCode, 403, "an ordinary client cannot read another tenant's work graph");
  const crossTenantList = await app.inject({
    method: "GET",
    url: `/api/workforce/actions?tenant_id=${ownerTenant}&type=email.send`,
    headers: { authorization: `Bearer ${clientToken}`,"x-phantomforce-business":ownerTenant },
  });
  assert.equal(crossTenantList.statusCode, 403, "an ordinary client cannot list another tenant's email actions");

  console.log(JSON.stringify({
    ok: true,
    suite: "workforce-http",
    anonymousRejected: true,
    tenantBoundaryRejected: true,
    durableActionListing: true,
    idempotentReplay: true,
    verifiedReceipt: true,
    externalConnectorTruth: true,
  }, null, 2));
} finally {
  await app.close();
  await rm(root, { recursive: true, force: true });
}
