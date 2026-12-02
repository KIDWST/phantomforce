/* Settings projection only. The server remains the authority for capacity,
 * mailbox permissions and every record-specific operation. */
const recordId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const phases = new Set(['preparing', 'pending', 'exchanging', 'installing', 'completed', 'failed', 'cancelled']);
const invalid = () => { throw new Error('Mailbox setup could not be verified. Refresh mailboxes before continuing.'); };

export function gmailMailboxSetupState(data) {
  if (!data) return { rows: [], pending: [], canManage: false, ready: false, capacity: null, canAdd: false, expectedNewVersion: 0 };
  if (!Array.isArray(data.mailboxes) || data.mailboxes.length > 16 || ![undefined, 1, 2].includes(data.schemaVersion)) invalid();
  const modern = data.schemaVersion === 2, canManage = data.canManage === true, ready = data.readiness?.canConnect === true;
  if (!modern && data.mailboxes.length > 1) invalid();
  const ids = new Set(), records = new Set();
  for (const row of data.mailboxes) {
    if (!row || typeof row.id !== 'string' || !row.id || row.id.length > 180 || !integer(row.version) || ids.has(row.id)) invalid();
    ids.add(row.id);
    if (modern) { if (!recordId(row.recordId) || records.has(row.recordId)) invalid(); records.add(row.recordId); }
  }
  const rows = data.mailboxes.filter(row => row.access?.read === true || row.access?.manage === true);
  let pending = [], capacity = null;
  if (canManage) {
    if (modern) {
      if (!Array.isArray(data.pendingAuthorizations) || data.pendingAuthorizations.length > 16) invalid();
      pending = data.pendingAuthorizations;
      const attempts = new Set(), pendingRecords = new Set();
      for (const attempt of pending) {
        if (!attempt || !recordId(attempt.recordId) || typeof attempt.attemptId !== 'string' || !attempt.attemptId || attempt.attemptId.length > 180 || !integer(attempt.attemptVersion) || attempt.attemptVersion < 1
          || !integer(attempt.connectionVersion) || !phases.has(attempt.phase) || typeof attempt.needsRecovery !== 'boolean' || typeof attempt.expiresAt !== 'string' || !Number.isFinite(Date.parse(attempt.expiresAt))
          || attempts.has(attempt.attemptId) || pendingRecords.has(attempt.recordId)) invalid();
        attempts.add(attempt.attemptId); pendingRecords.add(attempt.recordId);
        const row = rows.find(row => row.recordId === attempt.recordId);
        if (row && (attempt.connectionId !== row.id || attempt.connectionVersion !== row.version)) invalid();
        if (attempt.connectionId && rows.some(row => row.id === attempt.connectionId && row.recordId !== attempt.recordId)) invalid();
      }
      if (data.capacity !== undefined && data.capacity !== null) {
        const value = data.capacity;
        if (value.limit !== 16 || !integer(value.used) || !integer(value.remaining) || value.used > 16 || value.remaining !== 16 - value.used
          || value.used < new Set([...records, ...pendingRecords]).size) invalid();
        capacity = { limit: 16, used: value.used, remaining: value.remaining };
      }
    } else if (data.pendingAuthorization) {
      const value = data.pendingAuthorization;
      if (typeof value.attemptId !== 'string' || !value.attemptId || !integer(value.attemptVersion) || value.attemptVersion < 1 || !phases.has(value.phase)) invalid();
      pending = [value];
    }
  }
  return { rows, pending, canManage, ready, capacity,
    canAdd: canManage && ready && (modern ? Boolean(capacity && capacity.remaining > 0) : !rows.length && !pending.length),
    expectedNewVersion: modern ? 0 : integer(data.connectionVersion) ? data.connectionVersion : 0 };
}
