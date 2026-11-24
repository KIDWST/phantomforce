const KEY = 'pf.contenthub.publishAttempt.v1';
const copy = value => JSON.parse(JSON.stringify(value));
const durableDraft = draft => {
  const frozen = copy(draft);
  // Original bytes belong to the Media Pool. Never duplicate a multi-megabyte
  // data URI or temporary blob reference in the durable publishing journal.
  frozen.thumbnailUrl = typeof draft.thumbnailUrl === 'string' && draft.thumbnailUrl.length <= 2_048 && /^https:\/\//i.test(draft.thumbnailUrl) ? draft.thumbnailUrl : '';
  return frozen;
};
const failure = (code, message, attempt) => Object.assign(new Error(message), { code, attempt });
const fingerprint = (draft, scheduled) => JSON.stringify([
  Boolean(scheduled), [...draft.platforms].sort(), draft.caption, draft.postType,
  draft.sourceKey || '', draft.sourceRevision || '', draft.thumbnailKey || '', draft.thumbnailRevision || '',
  scheduled ? draft.scheduledFor : '',
]);

export function createPublishAttemptController({ getItem, setItem, removeItem, tenantId, withLock = async (_scope, run) => run() }) {
  const running = new Set();
  const current = () => {
    const value = getItem(KEY, { migrateGlobal: false });
    if (!value) return null;
    try {
      const attempt = JSON.parse(value);
      if (attempt.version !== 1 || attempt.tenantId !== tenantId() || !attempt.draft?.id || !attempt.fingerprint) throw new Error();
      return attempt;
    } catch { throw failure('publish_attempt_unreadable', 'The earlier publishing attempt could not be read. Review the destination before starting a new post.'); }
  };
  const save = attempt => {
    if (attempt.tenantId !== tenantId()) throw failure('publish_business_changed', 'The business changed. Return to the original business to check this attempt.');
    const value = JSON.stringify(attempt);
    setItem(KEY, value);
    if (getItem(KEY, { migrateGlobal: false }) !== value) throw failure('publish_attempt_not_saved', 'This browser could not save the publishing state safely. Check the earlier attempt before trying another post.', attempt);
    return attempt;
  };
  const clear = () => {
    if (running.has(tenantId())) throw failure('publish_attempt_running', 'Wait for the current publishing check before starting another post.');
    removeItem(KEY);
    if (getItem(KEY, { migrateGlobal: false })) throw failure('publish_attempt_not_cleared', 'The earlier attempt could not be cleared. No separate post was started.');
  };
  const execute = async (draft, scheduled, prepareMedia, approve) => {
    const scope = tenantId();
    if (running.has(scope)) throw failure('publish_attempt_running', 'This publishing attempt is already being checked. Wait for its result.');
    running.add(scope);
    try {
      return await withLock(scope, async () => {
        let attempt = current();
        const requested = fingerprint(draft, scheduled);
        if (attempt && attempt.fingerprint !== requested) {
          if (attempt.state !== 'rejected') throw failure('publish_attempt_changed', 'The earlier attempt may already have posted. Check its status, or choose New post after reviewing the destination. Your edited caption has been kept.', attempt);
          attempt = null; // Server proved that this rejected attempt never dispatched.
        }
        if (attempt && ['scheduled', 'submitted', 'published'].includes(attempt.state)) throw failure('publish_attempt_already_submitted', 'This post already has an approved schedule or submission. Check its publication status instead of sending it again.', attempt);
        attempt ||= { version: 1, tenantId: scope, fingerprint: requested, scheduled: Boolean(scheduled), draft: durableDraft(draft), phase: 'frozen', state: 'pending', publicationId: '' };
        save(attempt); // Durably freeze the ID and payload before any approval HTTP.
        const previouslyUncertain = attempt.state === 'uncertain';
        try {
          if (attempt.phase === 'frozen') {
            const media = await prepareMedia(copy(attempt.draft));
            attempt.draft.serverSourceAssetId = media.serverSourceAssetId || '';
            attempt.draft.serverThumbnailAssetId = media.serverThumbnailAssetId || '';
            attempt.phase = 'ready';
            save(attempt);
          }
          attempt.phase = 'requested';
          save(attempt);
          const result = await approve(copy(attempt.draft), { scheduled: attempt.scheduled });
          const publication = result.publication || {};
          attempt.publicationId = publication.id || attempt.publicationId;
          attempt.state = ['published', 'partial'].includes(publication.status) ? 'published'
            : publication.status === 'scheduled' ? 'scheduled'
              : publication.dispatchClaimId || publication.externalSent || publication.channelResults?.some(row => ['submitted', 'published'].includes(row.status)) ? 'submitted' : 'uncertain';
          try { save(attempt); }
          catch (error) {
            Object.assign(error, { publication, provider_called: result.provider_called, outbound_action_executed: result.outbound_action_executed, public_exposure_changed: result.public_exposure_changed });
            throw error;
          }
          return { result, draft: copy(attempt.draft) };
        } catch (error) {
          const publication = error.publication || {};
          attempt.publicationId = publication.id || attempt.publicationId;
          const rejected = attempt.phase !== 'requested' || !previouslyUncertain && error.provider_called === false && error.outbound_action_executed === false
            && error.publication && !publication.dispatchClaimId && !publication.externalSent
            && (publication.channelResults || []).every(row => row.status === 'pending');
          attempt.state = rejected ? 'rejected' : 'uncertain';
          try { save(attempt); } catch { /* The previously verified frozen request still prevents a fresh-ID retry. */ }
          error.attempt = copy(attempt);
          error.frozenDraft = copy(attempt.draft);
          throw error;
        }
      });
    } finally { running.delete(scope); }
  };
  return { current, clear, execute };
}
