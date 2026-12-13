import {createProjectOwnerTransport,projectOwnerOpaque as opaque,projectOwnerDigest as digest,projectOwnerText as text,projectOwnerInteger as integer,projectOwnerStamp as stamp,projectOwnerFreeze as freeze,projectOwnerContract as invalid} from './project-owner-client.js?v=phantom-live-20261213-361';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu;

export function isProjectHandoffClientId(value) {
  return typeof value === 'string' && UUID.test(value);
}

export function projectHandoffView(raw, id) {
  if (!raw || raw.ok !== true || raw.tenant_id !== 'client-chicagoshots' ||
      typeof raw.canManage !== 'boolean' || raw.externalActions !== false ||
      typeof raw.created !== 'boolean' || !opaque(id)) throw invalid();
  const source = raw.source;
  if (!source || source.submissionId !== id || !opaque(source.formId) ||
      !integer(source.revision) || source.revision < 1 || !integer(source.formVersion) ||
      source.formVersion < 1 || !digest(source.formDigest) || !digest(source.contentHash)) throw invalid();
  const { formId, formVersion, revision, formDigest, contentHash } = source;

  let plan = null;
  if (raw.plan !== null) {
    const record = raw.plan, binding = record?.projectRequestSource;
    if (!record || !isProjectHandoffClientId(record.id) || record.kind !== 'project' ||
        !['draft', 'briefing', 'production', 'editing', 'review', 'complete'].includes(record.status) ||
        !integer(record.version) || record.version < 1 || !text(record.title, 180) || !record.title ||
        !text(record.customer, 180) || !text(record.due, 40) || !text(record.notes, 6000) ||
        !stamp(record.createdAt) || !stamp(record.updatedAt) ||
        ['tenantId', 'businessId', 'ws'].some(key => record[key] !== 'client-chicagoshots') ||
        (record.clientContactId != null && !isProjectHandoffClientId(record.clientContactId)) ||
        !binding || binding.submissionId !== id || binding.formId !== formId ||
        binding.formVersion !== formVersion || binding.formDigest !== formDigest ||
        binding.contentHash !== contentHash || !record.metadata ||
        typeof record.metadata !== 'object' || Array.isArray(record.metadata)) throw invalid();
    plan = structuredClone(record);
  }
  return freeze({
    canManage: raw.canManage, source: { submissionId: id, formId, formVersion, revision, formDigest, contentHash },
    plan, created: raw.created, externalActions: false,
  });
}

export function createProjectHandoffClient(options) {
  const transport = createProjectOwnerTransport('/api/business-workspaces/project-handoff', options);
  return {
    active: transport.active,
    destroy: transport.destroy,
    async load(id) {
      if (!opaque(id)) throw invalid();
      return projectHandoffView(await transport.request('/submissions/' + id), id);
    },
    async create(id, body) {
      if (!opaque(id) || !integer(body?.expectedRevision) || body.expectedRevision < 1 ||
          !opaque(body.requestId) || !digest(body.formDigest) || !digest(body.contentHash) ||
          (body.clientContactId !== undefined && !isProjectHandoffClientId(body.clientContactId))) throw invalid();
      const { expectedRevision, requestId, formDigest, contentHash, clientContactId } = body;
      const result = projectHandoffView(await transport.request('/submissions/' + id + '/plan', {
        expectedRevision, requestId, formDigest, contentHash,
        ...(clientContactId === undefined ? {} : { clientContactId }),
      }), id);
      if (!result.plan || !result.canManage || result.source.formDigest !== formDigest ||
          result.source.contentHash !== contentHash ||
          (result.plan.clientContactId ?? null) !== (clientContactId ?? null)) throw invalid();
      return result;
    },
  };
}
