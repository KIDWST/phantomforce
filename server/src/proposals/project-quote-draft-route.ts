import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { businessCanManage, CHICAGOSHOTS_TENANT_ID } from "../business-workspaces/business-scope.js";
import { projectProductionPlanViewFence, readProjectProductionPlan, type BusinessRecord } from "../business-workspaces/business-records.js";
import { projectContentHash, type ProjectBookingActor, type ProjectSubmission } from "../business-workspaces/project-booking-schema.js";
import { createProjectBookingService } from "../business-workspaces/project-booking-service.js";
import { createProjectBookingStore, type ProjectBookingStoreOptions } from "../business-workspaces/project-booking-storage.js";
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import { ProjectQuoteSourceError, readProjectQuoteDraftWithJob } from "./project-quote-source.js";

const tenantId = CHICAGOSHOTS_TENANT_ID;
const querySchema = z.object({ tenant_id: z.literal(tenantId), project_id: z.string().uuid() }).strict();
const dateSchema = z.string().date();
const unavailable = { status: "unavailable" } as const;

type RouteOptions = {
  readDraft?: typeof readProjectQuoteDraftWithJob;
  authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined;
  loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
  recordRoot?: string;
  bookingRoot?: string;
  encryption?: ProjectBookingStoreOptions["encryption"];
};

function reviewFields(row: Omit<ProjectSubmission, "keyHash" | "contentHash">) {
  const answer = (role: string) => {
    const field = row.formSnapshot.fields.find(item => item.visible && item.role === role);
    return field ? row.answers[field.id] : undefined;
  };
  const text = (role: string, limit: number) => {
    const value = answer(role);
    return typeof value === "string" ? value.trim().slice(0, limit) || undefined : undefined;
  };
  const date = (role: string) => {
    const result = dateSchema.safeParse(answer(role));
    return result.success ? result.data : undefined;
  };
  const time = answer("timeStart");
  const deliverableAnswer = answer("deliverables");
  const deliverables = (Array.isArray(deliverableAnswer) ? deliverableAnswer
    : typeof deliverableAnswer === "string" ? deliverableAnswer.split(/\r?\n/u) : [])
    .map(item => item.trim().slice(0, 1000)).filter(Boolean).slice(0, 60);
  return {
    status: "available" as const,
    sportsCoverage: row.sportsCoverage,
    dateStart: date("dateStart"),
    dateEnd: date("dateEnd"),
    timeStart: typeof time === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(time) ? time : undefined,
    location: text("location", 1000),
    deliverables: deliverables.length ? deliverables : undefined,
    brief: text("brief", 6000),
    reference: text("reference", 6000),
  };
}

async function prepareOriginalRequest(job: BusinessRecord, actor: ProjectBookingActor, options: RouteOptions) {
  const binding = job.projectRequestSource;
  if (!binding) return null;
  const load = options.loadCurrentSession || loadCurrentGmailMailboxSession;
  async function assertCurrentManager() {
    const current = await load(actor.authSessionId);
    const roles = current?.memberships?.filter(member => member.orgId === actor.tenantId) ?? [];
    if (current?.id !== "db:" + actor.authSessionId || current.authSessionId !== actor.authSessionId ||
        current.userId !== actor.userId || roles.length !== 1 || !["owner", "admin"].includes(roles[0]!.role)) {
      throw new Error("Original request access is unavailable.");
    }
  }
  const store = createProjectBookingStore({ root: options.bookingRoot, encryption: options.encryption,
    authorize: async reader => {
      if (!reader || reader.tenantId !== actor.tenantId || reader.authSessionId !== actor.authSessionId || reader.userId !== actor.userId) return false;
      await assertCurrentManager();
      return true;
    },
  });
  const service = createProjectBookingService({ store });
  const detail = await service.detail(actor, binding.submissionId);
  const row = detail.submission;
  if (row.id !== binding.submissionId || row.formSnapshot.formId !== binding.formId || row.formVersion !== binding.formVersion ||
      row.formDigest !== binding.formDigest || projectContentHash(row.formSnapshot, row.answers, row.attribution, row.sportsCoverage) !== binding.contentHash) {
    return null;
  }
  const linked = await readProjectProductionPlan(tenantId, binding, options.recordRoot);
  if (!linked || linked.id !== job.id || JSON.stringify(linked) !== JSON.stringify(job)) return null;

  const jobFence = projectProductionPlanViewFence(tenantId, binding.submissionId, job, options.recordRoot);
  return {
    context: reviewFields(row),
    async assertCurrent() {
      const requestFence = await service.prepareViewFence(detail);
      await assertCurrentManager();
      requestFence.assertCurrent();
      jobFence.assertCurrent();
    },
  };
}

export function registerProjectQuoteDraftRoute(app: FastifyInstance, options: RouteOptions = {}) {
  const authorize = options.authorize || requireAccessSession;
  const readDraft = options.readDraft || readProjectQuoteDraftWithJob;
  const prepared = new WeakMap<FastifyRequest, {
    body: { ok: true; tenant_id: typeof tenantId; project: Awaited<ReturnType<typeof readDraft>>["project"] };
    original: NonNullable<Awaited<ReturnType<typeof prepareOriginalRequest>>>;
  }>();
  app.get("/api/proposals/project-draft", {
    onRequest: async (_request, reply) => { reply.header("Cache-Control", "private, no-store"); },
    onSend: async (request, reply, payload) => {
      const saved = prepared.get(request);
      if (!saved) return payload;
      prepared.delete(request);
      try {
        await saved.original.assertCurrent();
        reply.removeHeader("content-length");
        return JSON.stringify({ ...saved.body, project: { ...saved.body.project, originalRequest: saved.original.context } });
      } catch {
        return payload;
      }
    },
  }, async (request, reply) => {
    const session = authorize(request, reply);
    if (!session) return reply;
    if (session.businessTenantId !== tenantId || !businessCanManage(session, tenantId)) {
      return reply.code(403).send({ ok: false, error: "ChicagoShots owner or admin access is required." });
    }
    const query = querySchema.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ ok: false, error: "Choose a saved ChicagoShots job." });
    try {
      const { job, project } = await readDraft(query.data.project_id);
      const body = { ok: true, tenant_id: tenantId, project } as const;
      if (!job.projectRequestSource) return body;

      if (request.headers["x-phantomforce-business"] === tenantId && session.userId && session.authSessionId &&
          session.id === "db:" + session.authSessionId) {
        const actor: ProjectBookingActor = { tenantId, userId: session.userId, authSessionId: session.authSessionId };
        const original = await prepareOriginalRequest(job, actor, options).catch(() => null);
        if (original) prepared.set(request, { body, original });
      }
      return { ...body, project: { ...project, originalRequest: unavailable } };
    } catch (error) {
      if (error instanceof ProjectQuoteSourceError) {
        return reply.code(error.statusCode).send({ ok: false, code: error.code, error: error.message });
      }
      return reply.code(503).send({ ok: false, error: "The selected job and CRM client could not be verified." });
    }
  });
}
