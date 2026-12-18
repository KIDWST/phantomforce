/* Pure, request-free draft snapshots. Network overrides retain explicit empty
 * values; omitted overrides inherit shared values. No provider usage is read. */
const NETWORKS = Object.freeze(['instagram', 'facebook', 'youtube', 'tiktok']);
const FORMATS = new Set(['auto', 'post', 'image', 'carousel', 'reel', 'video', 'short', 'story', 'text']);
const OVERRIDES = ['caption', 'mediaIds', 'thumbnailId', 'scheduledFor'];
const own = (value, key) => Object.hasOwn(value, key);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function invalid(field, message = 'This content draft could not be verified.') { throw Object.assign(new TypeError(message), { code: 'CONTENT_DRAFT_INVALID', field }); }
function copy(value) {
  const visiting = new WeakSet(); let nodes = 0;
  function check(item, depth = 0) {
    if (++nodes > 20000 || depth > 20 || typeof item === 'number' && !Number.isFinite(item) || ['function', 'symbol', 'bigint'].includes(typeof item)) invalid('draft');
    if (!item || typeof item !== 'object') return;
    if (!plain(item) && !Array.isArray(item) || visiting.has(item)) invalid('draft');
    visiting.add(item); Object.values(item).forEach(child => check(child, depth + 1)); visiting.delete(item);
  }
  check(value); try { return structuredClone(value); } catch { return invalid('draft'); }
}
function freeze(value) { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
function string(value, field, maximum = 8000) {
  if (typeof value !== 'string' || value.length > maximum || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) invalid(field);
  return value;
}
function identifier(value, field, empty = false) {
  string(value, field, 512);
  if (empty && value === '') return value;
  if (!value || !/^[\x21-\x7e]+$/u.test(value) || /[\/\\<>"'?#]/u.test(value) || /^(?:https?|data|blob|file|javascript|vbscript):/iu.test(value)) invalid(field, 'Select exact saved media identifiers, rather than URLs.');
  return value;
}
function campaignReference(value) {
  if (value === undefined || value === '') return '';
  if (typeof value !== 'string' || value.length > 180 || !/^[A-Za-z0-9_.:-]+$/u.test(value)) invalid('campaignId', 'Choose a current saved ChicagoShots campaign.');
  return value;
}
function mediaIds(value, field) {
  if (!Array.isArray(value) || value.length > 10) invalid(field, 'A draft can select at most ten saved media items.');
  const result = value.map(id => identifier(id, field));
  if (new Set(result).size !== result.length) invalid(field, 'A media item may appear only once in a selection.');
  return result;
}
function scheduledFor(value, field) {
  string(value, field, 80); if (!value) return '';
  const match = /^(\d{4}-\d\d-\d\d)T(\d\d):(\d\d)(?::(\d\d)(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)?$/u.exec(value);
  if (!match || +match[2] > 23 || +match[3] > 59 || +(match[4] || 0) > 59 || !Number.isFinite(Date.parse(value))
    || new Date(match[1] + 'T00:00:00Z').toISOString().slice(0, 10) !== match[1]) invalid(field, 'Choose a valid publication date and time.');
  return value;
}
function timezone(value) {
  string(value, 'shared.timezone', 100);
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }); } catch { invalid('shared.timezone', 'Choose a supported reporting time zone.'); }
  return value;
}
function timestamp(value, fallback, field) {
  if (value === undefined) return fallback;
  const result = typeof value === 'string' ? Date.parse(value) : value;
  if (!Number.isSafeInteger(result) || result < 0) invalid(field);
  return result;
}
function randomId() {
  if (!globalThis.crypto?.getRandomValues) invalid('id', 'Secure draft identity is unavailable.');
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(32)), alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let result = '', bits = 0, accumulator = 0;
  for (const byte of bytes) { accumulator = (accumulator << 8) | byte; bits += 8; while (bits >= 6) { bits -= 6; result += alphabet[(accumulator >>> bits) & 63]; } }
  if (bits) result += alphabet[(accumulator << (6 - bits)) & 63];
  return result;
}
function sharedFields(input) {
  if (!plain(input)) invalid('shared');
  return { caption: string(input.caption === undefined ? '' : input.caption, 'shared.caption'), mediaIds: mediaIds(input.mediaIds === undefined ? [] : input.mediaIds, 'shared.mediaIds'),
    thumbnailId: identifier(input.thumbnailId === undefined ? '' : input.thumbnailId, 'shared.thumbnailId', true), scheduledFor: scheduledFor(input.scheduledFor === undefined ? '' : input.scheduledFor, 'shared.scheduledFor'), timezone: timezone(input.timezone === undefined ? 'UTC' : input.timezone) };
}
function networkFields(input, network) {
  if (!plain(input)) invalid('networks.' + network);
  const base = 'networks.' + network, enabled = input.enabled === undefined ? false : input.enabled, format = input.format === undefined ? 'auto' : input.format, madeForKids = input.madeForKids ?? null;
  if (typeof enabled !== 'boolean' || !FORMATS.has(format) || madeForKids !== null && typeof madeForKids !== 'boolean') invalid(base);
  const result = { enabled, format, title: string(input.title === undefined ? '' : input.title, base + '.title', 100), madeForKids };
  if (own(input, 'caption') && input.caption !== undefined) result.caption = string(input.caption, base + '.caption');
  if (own(input, 'mediaIds') && input.mediaIds !== undefined) result.mediaIds = mediaIds(input.mediaIds, base + '.mediaIds');
  if (own(input, 'thumbnailId') && input.thumbnailId !== undefined) result.thumbnailId = identifier(input.thumbnailId, base + '.thumbnailId', true);
  if (own(input, 'scheduledFor') && input.scheduledFor !== undefined) result.scheduledFor = scheduledFor(input.scheduledFor, base + '.scheduledFor');
  return result;
}
function legacyAsset(key) { return typeof key === 'string' && key.startsWith('asset:') && key.length > 6 ? identifier(key.slice(6), 'sourceKey') : ''; }

/** Canonical timestamps are integer milliseconds. Legacy top-level metadata is
 * cloned and retained, while all effective selections use the canonical IDs. */
export function normalizeContentDraft(input = {}) {
  if (!plain(input) || input.schemaVersion !== undefined && input.schemaVersion !== 1) invalid('schemaVersion');
  const now = Date.now(), legacy = input.schemaVersion === undefined, sourceId = legacy ? legacyAsset(input.sourceKey) : '';
  const shared = sharedFields(input.shared === undefined ? { caption: input.caption ?? '', mediaIds: sourceId ? [sourceId] : [],
    thumbnailId: legacyAsset(input.thumbnailKey), scheduledFor: input.scheduledFor ?? input.scheduleAt ?? '', timezone: input.timezone ?? 'UTC' } : input.shared);
  const rawNetworks = input.networks === undefined ? {} : input.networks; if (!plain(rawNetworks) || Object.keys(rawNetworks).some(key => !NETWORKS.includes(key))) invalid('networks');
  if (legacy && input.platforms !== undefined && (!Array.isArray(input.platforms) || input.platforms.some(value => typeof value !== 'string'))) invalid('platforms');
  const networks = Object.fromEntries(NETWORKS.map(network => [network, networkFields(own(rawNetworks, network) ? rawNetworks[network] : {
    enabled: legacy && (input.platforms || []).includes(network), format: legacy && FORMATS.has(input.postType) ? input.postType : 'auto',
  }, network)]));
  const revision = input.revision ?? 1; if (!Number.isSafeInteger(revision) || revision < 1) invalid('revision');
  const savedCreated = timestamp(input.createdAt, undefined, 'createdAt'), savedUpdated = timestamp(input.updatedAt, undefined, 'updatedAt');
  const createdAt = savedCreated ?? savedUpdated ?? now, updatedAt = savedUpdated ?? createdAt;
  if (updatedAt < createdAt) invalid('updatedAt');
  return freeze({ ...copy(input), schemaVersion: 1, id: input.id === undefined ? randomId() : identifier(input.id, 'id'), revision, createdAt, updatedAt, campaignId: campaignReference(input.campaignId), shared, networks });
}
export function createContentDraft(input = {}) { return normalizeContentDraft(input); }

/** Undefined removes a network override; empty strings/arrays are retained.
 * Identity and the existing revision cannot be replaced through a patch. */
export function updateContentDraft(input, patch = {}) {
  const draft = normalizeContentDraft(input); if (!plain(patch)) invalid('patch');
  for (const key of ['id', 'schemaVersion', 'revision', 'createdAt', 'updatedAt']) if (own(patch, key) && patch[key] !== draft[key]) invalid(key);
  if (patch.shared !== undefined && !plain(patch.shared)) invalid('shared');
  if (patch.networks !== undefined && (!plain(patch.networks) || Object.keys(patch.networks).some(key => !NETWORKS.includes(key)))) invalid('networks');
  const networks = copy(draft.networks);
  for (const network of NETWORKS) {
    if (!own(patch.networks || {}, network)) continue;
    if (!plain(patch.networks[network])) invalid('networks.' + network);
    networks[network] = { ...networks[network], ...copy(patch.networks[network]) };
    for (const key of OVERRIDES) if (own(patch.networks[network], key) && patch.networks[network][key] === undefined) delete networks[network][key];
  }
  return normalizeContentDraft({ ...copy(draft), ...copy(patch), shared: { ...draft.shared, ...copy(patch.shared || {}) }, networks,
    id: draft.id, revision: draft.revision + 1, createdAt: draft.createdAt, updatedAt: Math.max(Date.now(), draft.updatedAt + 1) });
}

export function resolveContentDraft(input) {
  const draft = normalizeContentDraft(input), targets = [], issues = [];
  const issue = (network, field, code, message) => issues.push({ network, field, code, message });
  for (const network of NETWORKS) {
    const variant = draft.networks[network]; if (!variant.enabled) continue;
    const target = { network, caption: own(variant, 'caption') ? variant.caption : draft.shared.caption,
      mediaIds: [...(own(variant, 'mediaIds') ? variant.mediaIds : draft.shared.mediaIds)],
      thumbnailId: own(variant, 'thumbnailId') ? variant.thumbnailId : draft.shared.thumbnailId,
      scheduledFor: own(variant, 'scheduledFor') ? variant.scheduledFor : draft.shared.scheduledFor,
      timezone: draft.shared.timezone, format: variant.format, title: variant.title, madeForKids: variant.madeForKids };
    if (!target.mediaIds.length && (['image', 'carousel', 'reel', 'video', 'short', 'story'].includes(target.format) || ['instagram', 'youtube', 'tiktok'].includes(network) && ['auto', 'post'].includes(target.format))) issue(network, 'mediaIds', 'media_required', 'Select saved media for this network.');
    if (network === 'youtube') {
      if (!target.title.trim()) issue(network, 'title', 'youtube_title_required', 'Add a YouTube title.');
      if (target.madeForKids === null) issue(network, 'madeForKids', 'youtube_audience_required', 'Choose whether this YouTube video is made for kids.');
    }
    targets.push(target);
  }
  return freeze({ draft, targets, issues });
}
export function draftQuotaPreview(input) {
  const { targets } = resolveContentDraft(input);
  return freeze({ scope: 'shared', limit: 20, selectedTargets: targets.length, remaining: null, usageKnown: false });
}
