import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chicagoDate } from "../src/finance/recorded-business-date.js";
import {
  acceptProposalVersion,
  convertAcceptedProposal,
  createProposalDraft,
  deleteProposalDraft,
  getProposalDocument,
  ProposalPolicyError,
  publicProposalDocument,
  updateProposalDraft,
} from "../src/proposals/proposal-store.js";

const root = await mkdtemp(join(tmpdir(), "phantom-proposals-"));

try {
  const created = await createProposalDraft({
    tenantId: "org-alpha",
    actor: "owner-alpha",
    root,
    proposal: {
      client: "Montréal Café 東京",
      contact: "Operations",
      pkg: "growth",
      price: 19.99,
      currency: "cad",
      status: "sent-ready",
      scope: ["Launch", "Mesure"],
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    },
  });
  assert.equal(created.result.priceMinor, 1999, "currency values must be stored in minor units");
  assert.equal(created.result.currency, "CAD");
  assert.equal(created.result.versions.length, 1);
  const firstVersion = structuredClone(created.result.versions[0]);

  const revised = await updateProposalDraft({
    tenantId: "org-alpha",
    proposalId: created.result.id,
    actor: "owner-alpha",
    root,
    patch: { scope: ["Launch", "Mesure", "Reporting"], price: 24.5 },
  });
  assert.equal(revised.result.versions.length, 2, "content edits must append an immutable version");
  assert.deepEqual(revised.result.versions[0], firstVersion, "older proposal versions must remain immutable");
  assert.equal(revised.result.priceMinor, 2450);
  const activeVersion = revised.result.versions[1];
  assert.notEqual(activeVersion.payloadHash, firstVersion.payloadHash);

  const statusOnly = await updateProposalDraft({
    tenantId: "org-alpha",
    proposalId: created.result.id,
    actor: "owner-alpha",
    root,
    patch: { status: "sent" },
  });
  assert.equal(statusOnly.result.versions.length, 2, "status changes must not fabricate content versions");

  await assert.rejects(
    acceptProposalVersion({
      tenantId: "org-alpha",
      proposalId: created.result.id,
      versionId: activeVersion.id,
      expectedPayloadHash: "0".repeat(64),
      actor: "client-alpha",
      root,
    }),
    /proposal_payload_changed/u,
    "acceptance must bind to the exact reviewed payload",
  );

  const accepted = await acceptProposalVersion({
    tenantId: "org-alpha",
    proposalId: created.result.id,
    versionId: activeVersion.id,
    expectedPayloadHash: activeVersion.payloadHash,
    actor: "client-alpha",
    root,
  });
  assert.equal(accepted.result.totalMinor, 2450);
  assert.equal(accepted.result.currency, "CAD");
  assert.equal(accepted.result.versionId, activeVersion.id);

  const acceptedAgain = await acceptProposalVersion({
    tenantId: "org-alpha",
    proposalId: created.result.id,
    versionId: activeVersion.id,
    expectedPayloadHash: activeVersion.payloadHash,
    actor: "client-alpha",
    root,
  });
  assert.equal(acceptedAgain.result.id, accepted.result.id, "repeated acceptance must be idempotent");

  const converted = await convertAcceptedProposal({
    tenantId: "org-alpha",
    proposalId: created.result.id,
    idempotencyKey: "invoice-alpha-001",
    actor: "owner-alpha",
    root,
  });
  const convertedAgain = await convertAcceptedProposal({
    tenantId: "org-alpha",
    proposalId: created.result.id,
    idempotencyKey: "invoice-alpha-001",
    actor: "owner-alpha",
    root,
  });
  assert.equal(convertedAgain.result.id, converted.result.id, "downstream conversion must be idempotent");
  assert.equal(converted.document.proposals[0].status, "invoice-ready");

  const expired = await createProposalDraft({
    tenantId: "org-alpha",
    actor: "owner-alpha",
    root,
    proposal: {
      client: "Expired",
      price: 1,
      status: "sent",
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    },
  });
  await assert.rejects(
    acceptProposalVersion({
      tenantId: "org-alpha",
      proposalId: expired.result.id,
      versionId: expired.result.activeVersionId,
      expectedPayloadHash: expired.result.versions[0].payloadHash,
      actor: "client-alpha",
      root,
    }),
    /proposal_expired/u,
  );

  const otherTenant = await getProposalDocument("org-beta", "owner-beta", root);
  assert.equal(otherTenant.proposals.length, 0, "proposal records must not cross tenant boundaries");

  const persisted = await getProposalDocument("org-alpha", "owner-alpha", root);
  const publicDocument = publicProposalDocument(persisted);
  assert.equal(publicDocument.schemaVersion, 2);
  assert.equal(publicDocument.proposals.find((proposal) => proposal.id === created.result.id)?.versions.length, 2);

  const chicago = { tenantId: "client-chicagoshots", actor: "chicago-owner", root };
  const quote = {
    id: randomUUID(), pkg: "custom", status: "draft", priceMinor: 549_99, currency: "USD",
    client: "League North", contact: "", pain: "", retainer: "",
    scope: ["Game coverage", "Edited highlights"], timeline: "",
  };
  const policy = (code: string, statusCode: number) => (error: unknown) =>
    error instanceof ProposalPolicyError && error.code === code && error.statusCode === statusCode;
  await assert.rejects(createProposalDraft({ ...chicago, proposal: { ...quote, scope: [] } }), policy("proposal_invalid", 400));
  await assert.rejects(createProposalDraft({ ...chicago, proposal: { ...quote, priceMinor: -1 } }), policy("proposal_invalid", 400));
  await assert.rejects(createProposalDraft({ ...chicago, proposal: { ...quote, status: "won" } }), policy("proposal_invalid", 400));
  const [saved, retried] = await Promise.all([
    createProposalDraft({ ...chicago, proposal: quote }),
    createProposalDraft({ ...chicago, proposal: quote }),
  ]);
  assert.equal(saved.result.id, quote.id);
  assert.equal(saved.result.contact, "");
  assert.equal(saved.result.timeline, "");
  assert.equal(saved.result.pain, "");
  assert.equal(saved.document.version, retried.document.version);
  assert.equal(retried.document.proposals.length, 1);
  assert.deepEqual(saved.result.versions[0], retried.result.versions[0]);
  assert.equal(retried.document.audit.length, 1);
  await assert.rejects(createProposalDraft({ ...chicago, proposal: { ...quote, priceMinor: 1 } }), policy("proposal_create_conflict", 409));
  await assert.rejects(createProposalDraft({ ...chicago, proposal: { ...quote, pkg: "core" } }), policy("proposal_create_conflict", 409));

  const target = { ...chicago, proposalId: quote.id };
  const first = saved.result.versions[0];
  const initialVersion = { expectedVersionId: first.id, expectedPayloadHash: first.payloadHash };
  await assert.rejects(updateProposalDraft({ ...target, patch: { priceMinor: 57500 } }), policy("proposal_version_changed", 409));
  await assert.rejects(updateProposalDraft({ ...target, ...initialVersion, patch: { status: "won" } }), policy("proposal_invalid", 400));
  const edits = await Promise.allSettled([
    updateProposalDraft({ ...target, ...initialVersion, patch: { priceMinor: 57500 } }),
    updateProposalDraft({ ...target, ...initialVersion, patch: { priceMinor: 72500 } }),
  ]);
  const forged = edits[1];
  assert.ok(forged.status === "rejected" && policy("proposal_version_changed", 409)(forged.reason));
  assert.equal(edits[0].status, "fulfilled");
  const current = await getProposalDocument(chicago.tenantId, chicago.actor, root);
  const latest = current.proposals[0].versions[1];
  assert.equal(current.proposals[0].priceMinor, 57500);
  const retryAfterEdit = await createProposalDraft({ ...chicago, proposal: quote });
  assert.equal(retryAfterEdit.result.activeVersionId, latest.id);
  assert.deepEqual(retryAfterEdit.result.versions[0], first);
  assert.equal(retryAfterEdit.document.version, current.version);

  const now = new Date("2026-12-13T02:10:00.000Z"); // December 12 in Chicago.
  const agreement = {
    ...target, versionId: latest.id, expectedPayloadHash: latest.payloadHash,
    acceptedOn: "2026-12-12", evidenceReference: "  Email thread: rates  and scope approved  ", now,
  };
  await assert.rejects(acceptProposalVersion({ ...agreement, acceptedOn: undefined }), policy("proposal_acceptance_evidence_required", 400));
  await assert.rejects(acceptProposalVersion({ ...agreement, acceptedOn: "2026-12-13" }), policy("proposal_acceptance_evidence_required", 400));
  await assert.rejects(acceptProposalVersion({ ...agreement, acceptedOn: "2026-11-31" }), policy("proposal_acceptance_evidence_required", 400));
  await assert.rejects(acceptProposalVersion({ ...agreement, evidenceReference: "Client\nEmail" }), policy("proposal_acceptance_evidence_required", 400));
  await assert.rejects(acceptProposalVersion({ ...agreement, evidenceReference: "x".repeat(241) }), policy("proposal_acceptance_evidence_required", 400));
  await assert.rejects(acceptProposalVersion({ ...agreement, versionId: first.id, expectedPayloadHash: first.payloadHash }), policy("proposal_version_changed", 409));
  await assert.rejects(acceptProposalVersion({ ...agreement, versionId: randomUUID() }), policy("proposal_version_changed", 409));
  const acceptedChicago = await acceptProposalVersion(agreement);
  const restoredChicago = await getProposalDocument(chicago.tenantId, chicago.actor, root);
  assert.equal(acceptedChicago.result.acceptedOn, "2026-12-12");
  assert.equal(acceptedChicago.result.evidenceReference, "Email thread: rates  and scope approved");
  assert.equal(acceptedChicago.result.acceptedAt, now.toISOString());
  assert.equal(acceptedChicago.result.totalMinor, 57500);
  assert.equal(restoredChicago.proposals[0].status, "won");
  assert.deepEqual(restoredChicago.proposals[0].acceptanceReceipt, acceptedChicago.result);
  const repeatChicago = await acceptProposalVersion(agreement);
  assert.deepEqual(repeatChicago.result, acceptedChicago.result);
  assert.equal(repeatChicago.document.version, acceptedChicago.document.version);
  await assert.rejects(acceptProposalVersion({ ...agreement, evidenceReference: "Different receipt" }), policy("proposal_acceptance_evidence_conflict", 409));
  await assert.rejects(acceptProposalVersion({ ...agreement, acceptedOn: "2026-12-11" }), policy("proposal_acceptance_evidence_conflict", 409));
  await assert.rejects(updateProposalDraft({ ...target, patch: { status: "draft" } }), policy("proposal_accepted_immutable", 409));
  await assert.rejects(updateProposalDraft({ ...target, expectedVersionId: latest.id, expectedPayloadHash: latest.payloadHash,
    patch: { priceMinor: 72000 } }), policy("proposal_accepted_immutable", 409));
  await assert.rejects(deleteProposalDraft(target), policy("proposal_accepted_immutable", 409));
  await assert.rejects(acceptProposalVersion({ ...agreement, tenantId: "org-beta" }), /not found/u);
  assert.equal((await getProposalDocument(chicago.tenantId, chicago.actor, root)).version, acceptedChicago.document.version);

  process.env.NODE_ENV = "development";
  process.env.PHANTOMFORCE_SERVER_LISTEN = "false";
  process.env.PHANTOMFORCE_SERVER_LOGGER = "false";
  process.env.PHANTOMFORCE_AUTH_PROVIDER = "demo";
  process.env.PHANTOMFORCE_ENABLE_DEMO_AUTH = "true";
  process.env.PHANTOMFORCE_SKIP_SERVER_DOTENV = "true";
  process.env.PHANTOMFORCE_ALLOW_UNSIGNED_SESSION_HEADER = "false";
  process.env.PHANTOMFORCE_PROPOSAL_DIR = join(root, "http-proposals");
  const { app } = await import("../src/index.js");
  try {
    async function login(sessionId: string) {
      const result = await app.inject({ method: "POST", url: "/auth/demo-login", payload: { sessionId } });
      assert.equal(result.statusCode, 200);
      return { authorization: `Bearer ${result.json<{ token: string }>().token}`, "x-phantomforce-business": chicago.tenantId };
    }
    const [owner, member] = await Promise.all([login("admin-jordan"), login("client-chicagoshots")]);
    const api = "/api/proposals";
    const quotePayload = { tenant_id: chicago.tenantId, proposal: quote };
    const asMember = await app.inject({ method: "POST", url: api, headers: member, payload: quotePayload });
    assert.equal(asMember.statusCode, 403);
    const createdHttp = await app.inject({ method: "POST", url: api, headers: owner, payload: quotePayload });
    assert.equal(createdHttp.statusCode, 200);
    assert.equal(createdHttp.headers["cache-control"], "private, no-store");
    const body = createdHttp.json<{ proposal: typeof saved.result }>();
    const httpVersion = body.proposal.versions[0];
    const acceptUrl = `${api}/${quote.id}/accept`;
    const httpAgreement = {
      tenant_id: chicago.tenantId,
      version_id: httpVersion.id,
      payload_hash: httpVersion.payloadHash,
      accepted_on: chicagoDate(new Date()),
      evidence_reference: "Acceptance from authorized client contact  A",
    };
    const missing = await app.inject({ method: "POST", url: acceptUrl, headers: owner, payload: { ...httpAgreement, evidence_reference: undefined } });
    assert.equal(missing.statusCode, 400);
    assert.equal(missing.json().code, "proposal_acceptance_evidence_required");
    const stale = await app.inject({ method: "POST", url: acceptUrl, headers: owner, payload: { ...httpAgreement, version_id: randomUUID() } });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().code, "proposal_version_changed");
    const receipt = await app.inject({ method: "POST", url: acceptUrl, headers: owner, payload: httpAgreement });
    assert.equal(receipt.statusCode, 200);
    assert.equal(receipt.json().acceptance_receipt.evidenceReference, httpAgreement.evidence_reference);
    assert.equal(receipt.json().outbound_action_executed, false);
    for (const headers of [member, {}]) {
      const hidden = await app.inject({ method: "GET", url: `${api}?tenant_id=${chicago.tenantId}`, headers });
      assert.ok([401, 403].includes(hidden.statusCode));
      assert.doesNotMatch(hidden.body, /authorized client contact|evidenceReference/u);
    }
    const listed = await app.inject({ method: "GET", url: `${api}?tenant_id=${chicago.tenantId}`, headers: owner });
    assert.equal(listed.statusCode, 200);
    assert.equal(listed.json().document.proposals[0].acceptanceReceipt.id, receipt.json().acceptance_receipt.id);
  } finally {
    await app.close();
  }

  console.log(JSON.stringify({
    ok: true,
    product: "Proposal lifecycle",
    immutableVersions: true,
    minorUnitMath: true,
    payloadBoundAcceptance: true,
    expirationEnforced: true,
    idempotentAcceptance: true,
    idempotentConversion: true,
    tenantIsolation: true,
    scopedQuoteAgreement: true,
    privateAgreementHttp: true,
  }, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
