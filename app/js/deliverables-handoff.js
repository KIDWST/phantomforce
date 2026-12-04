/* Actual-file handoff only. Metricool's existing mcp:read grant is never used
 * for upload/scheduling. No public media link or publishing job is created. */
export const DELIVERABLE_HANDOFF_LIMITS = Object.freeze({ files: 50, fileBytes: 64 * 1024 * 1024, packageBytes: 200 * 1024 * 1024 });
export const METRICOOL_PLANNER_URL = 'https://app.metricool.com';
const EVENTS = ['pf:business-switch-start', 'pf:session-change', 'pagehide'];
const MIME = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' };
const problem = message => Object.assign(new Error(message), { code: 'handoff_file' });
const changed = () => Object.assign(new Error('Workspace or sign-in changed. Reopen Deliverables.'), { code: 'handoff_scope' });
const esc = v => String(v ?? '').replace(/[&<>"']/gu, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const bytesLabel = v => v < 1024 * 1024 ? Math.ceil(v / 1024) + ' KB' : (v / 1024 / 1024).toFixed(1) + ' MB';
const safeName = value => String(value || 'deliverable').normalize('NFKC').replace(/[^A-Za-z0-9_-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 70) || 'deliverable';
const signature = asset => JSON.stringify([asset.id, asset.syncedId || '', asset.url || '', asset.updatedAt || 0, asset.createdAt || 0, asset.expiresAt || 0, asset.type, asset.title]);
function sniff(bytes) {
  const ascii = (start, end) => String.fromCharCode(...bytes.subarray(start, end));
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(ascii(0, 6))) return 'image/gif';
  if (bytes.length >= 12 && ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (['avif', 'avis'].includes(brand)) return 'image/avif';
    if (brand === 'qt  ') return 'video/quicktime';
    if (['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'iso7', 'iso8', 'iso9', 'mp41', 'mp42', 'avc1', 'M4V ', 'M4VH', 'M4VP', 'MSNV', 'dash'].includes(brand)) return 'video/mp4';
    throw problem('This container format is not a verified MP4, MOV or AVIF file. Re-export it in a supported format.');
  }
  if (bytes.length >= 4 && [26, 69, 223, 163].every((v, i) => bytes[i] === v)) return 'video/webm';
  throw problem('File format could not be verified. Re-export the original image or video.');
}
export function parseDeliverableDataUrl(value) {
  if (typeof value !== 'string' || value.length > Math.ceil(DELIVERABLE_HANDOFF_LIMITS.fileBytes * 4 / 3) + 200) throw problem('File exceeds the 64 MB handoff limit.');
  const match = /^data:([A-Za-z0-9.+/-]+);base64,([A-Za-z0-9+/]+={0,2})$/u.exec(value);
  if (!match || match[2].length % 4 !== 0) throw problem('Original file bytes are unavailable. Restore or upload the file again.');
  let decoded; try { decoded = atob(match[2]); } catch { throw problem('Original file data is invalid.'); }
  const bytes = Uint8Array.from(decoded, c => c.charCodeAt(0));
  if (!bytes.length || bytes.length > DELIVERABLE_HANDOFF_LIMITS.fileBytes) throw problem('File exceeds the 64 MB handoff limit.');
  const mimeType = sniff(bytes), declared = match[1].toLowerCase().replace('image/jpg', 'image/jpeg').replace(/video\/(?:x-m4v|m4v)$/u, 'video/mp4');
  if (declared !== mimeType) throw problem('File contents do not match the saved media type. Re-export the original.');
  return { bytes, mimeType, extension: MIME[mimeType] };
}
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => { for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1; return n >>> 0; });
function crc32(bytes) { let crc = 0xffffffff; for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ crc >>> 8; return (crc ^ 0xffffffff) >>> 0; }
/** ZIP STORE preserves the exact file bytes and MIME-derived extensions. No
 * third-party library, recompression, transcoding or upload is involved. */
export function buildDeliverablesZip(entries) {
  if (!Array.isArray(entries) || !entries.length || entries.length > 52) throw problem('The download package is invalid.');
  const parts = [], central = [], names = new Set(); let offset = 0, total = 0;
  for (const entry of entries) {
    if (!(entry.bytes instanceof Uint8Array) || typeof entry.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/u.test(entry.name) || names.has(entry.name)) throw problem('A package filename or file is invalid.');
    names.add(entry.name); total += entry.bytes.length; if (total > DELIVERABLE_HANDOFF_LIMITS.packageBytes + 1024 * 1024) throw problem('The package exceeds 200 MB. Select a smaller batch.');
    const name = new TextEncoder().encode(entry.name), crc = crc32(entry.bytes), local = new Uint8Array(30), l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x0800, true); l.setUint16(12, 33, true); l.setUint32(14, crc, true); l.setUint32(18, entry.bytes.length, true); l.setUint32(22, entry.bytes.length, true); l.setUint16(26, name.length, true);
    const header = new Uint8Array(46), c = new DataView(header.buffer); c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(14, 33, true); c.setUint32(16, crc, true); c.setUint32(20, entry.bytes.length, true); c.setUint32(24, entry.bytes.length, true); c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
    parts.push(local, name, entry.bytes); central.push(header, name); offset += local.length + name.length + entry.bytes.length;
  }
  const size = central.reduce((sum, part) => sum + part.length, 0), end = new Uint8Array(22), e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true); e.setUint32(12, size, true); e.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}
export function createDeliverablesHandoff({ tenantId, getTenant, getToken, getSessionId = () => '', getIdentity = () => null, isActive = () => true, getAssets, getDisplayUrl = asset => asset.url || '', fetcher = globalThis.fetch, eventTarget = globalThis.window, onChange = () => {}, now = Date.now }) {
  const captured = { tenantId, token: getToken(), sessionId: getSessionId(), identity: getIdentity() }; let disposed = false, working = false, rows = [], epoch = 0;
  const requests = new Set();
  const active = () => { try { return !disposed && isActive() && getTenant() === tenantId && getToken() === captured.token && getSessionId() === captured.sessionId && getIdentity() === captured.identity; } catch { return false; } };
  function destroy() { if (disposed) return; disposed = true; epoch++; working = false; rows = []; for (const controller of requests) controller.abort(); for (const event of EVENTS) eventTarget?.removeEventListener(event, invalidate); }
  function invalidate() { destroy(); onChange(); }
  for (const event of EVENTS) eventTarget?.addEventListener(event, invalidate);
  function admit() { if (!active()) { invalidate(); throw changed(); } }
  function current(row) { admit(); const asset = getAssets().find(a => a.id === row.id); if (!asset || signature(asset) !== row.signature || asset.expiresAt && asset.expiresAt <= now()) throw problem('This file changed, expired or was removed. Select it again.'); return asset; }
  function view() { return { active: active(), working, rows: rows.map(({ bytes, signature: ignored, ...row }) => ({ ...row })), ready: rows.filter(r => r.state === 'ready').length, blocked: rows.filter(r => r.state === 'blocked').length }; }
  async function source(asset) {
    if (asset.syncedId) {
      if (!/^[A-Za-z0-9_-]{1,180}$/u.test(asset.syncedId)) throw problem('Saved file reference is invalid.');
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 25000); requests.add(controller); let reader;
      try {
        admit(); const response = await fetcher('/phantom-ai/content/assets/' + encodeURIComponent(asset.syncedId) + '/file?tenant_id=' + encodeURIComponent(tenantId), { method: 'GET', cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: controller.signal, headers: { 'x-phantomforce-business': tenantId, ...(captured.token ? { Authorization: 'Bearer ' + captured.token } : {}), ...(captured.sessionId ? { 'x-phantomforce-session': captured.sessionId } : {}) } });
        admit(); if ([401, 403].includes(response.status)) { invalidate(); throw changed(); } if (!response.ok) throw problem('Saved original file is unavailable. Restore it before handoff.');
        let size = 0; const chunks = []; reader = response.body?.getReader?.();
        if (reader) { for (;;) { const part = await reader.read(); admit(); if (part.done) break; size += part.value.byteLength; if (size > 18 * 1024 * 1024) { await reader.cancel(); throw problem('Saved file response exceeds its supported limit.'); } chunks.push(part.value); } }
        else { const bytes = new TextEncoder().encode(await response.text()); if (bytes.length > 18 * 1024 * 1024) throw problem('Saved file response exceeds its supported limit.'); chunks.push(bytes); size = bytes.length; }
        const body = new Uint8Array(size); let offset = 0; for (const part of chunks) { body.set(part, offset); offset += part.length; }
        let value; try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); } catch { throw problem('Saved file response could not be verified.'); } admit();
        if (value?.ok !== true || value.tenant_id !== tenantId || value.asset?.id !== asset.syncedId || value.asset.owner_scope !== tenantId || value.asset.status !== 'active' || !Number.isFinite(Date.parse(value.asset.expires_at)) || Date.parse(value.asset.expires_at) <= now()) throw problem('Saved file ownership or lifetime could not be verified.');
        const parsed = parseDeliverableDataUrl(value.image);
        if (parsed.bytes.length !== value.asset.size_bytes || parsed.mimeType !== value.asset.mime_type || !/^[a-f0-9]{64}$/u.test(value.asset.checksum_sha256)) throw problem('Saved file metadata does not match its bytes.');
        const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', parsed.bytes))].map(n => n.toString(16).padStart(2, '0')).join(''); admit();
        if (digest !== value.asset.checksum_sha256) throw problem('Saved original checksum did not match.'); return parsed;
      } finally { reader?.releaseLock(); clearTimeout(timer); requests.delete(controller); }
    }
    const url = getDisplayUrl(asset); admit();
    // No arbitrary URLs, token-bearing links or public hosting. Local originals
    // are preserved as bytes; synced originals use only the scoped route above.
    if (typeof url === 'string' && url.startsWith('data:')) return parseDeliverableDataUrl(url);
    throw problem('Original file is not available locally or in this workspace backup. Upload or restore it first.');
  }
  async function prepare(selectedIds) {
    admit(); if (working) return view();
    if (!Array.isArray(selectedIds) || !selectedIds.length || selectedIds.length > DELIVERABLE_HANDOFF_LIMITS.files || selectedIds.some(id => typeof id !== 'string') || new Set(selectedIds).size !== selectedIds.length) { rows = []; epoch++; onChange(); throw problem('Choose 1–50 media files for one handoff.'); }
    const assets = getAssets(); rows = selectedIds.map((id, index) => { const asset = assets.find(a => a.id === id); return { id, title: String(asset?.title || 'Missing file').slice(0, 250), signature: asset ? signature(asset) : '', index, state: 'waiting', reason: null, fileName: null, mimeType: null, size: null, sha256: null, bytes: null }; });
    const generation = ++epoch; working = true; onChange(); let total = 0;
    try { for (const row of rows) { admit(); if (generation !== epoch) throw changed(); row.state = 'reading'; onChange();
      try { const asset = current(row); if (!['video', 'image'].includes(asset.type)) throw problem('Select an original image or video, not a post record.'); const parsed = await source(asset); current(row); if (!parsed.mimeType.startsWith(asset.type + '/')) throw problem('The original file does not match its saved image/video type.');
        if (total + parsed.bytes.length > DELIVERABLE_HANDOFF_LIMITS.packageBytes) throw problem('This file would exceed the 200 MB batch limit. Use another batch.');
        const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', parsed.bytes))].map(n => n.toString(16).padStart(2, '0')).join(''); current(row);
        row.bytes = parsed.bytes; row.mimeType = parsed.mimeType; row.size = parsed.bytes.length; row.sha256 = hash; row.fileName = String(row.index + 1).padStart(2, '0') + '-' + safeName(row.title) + '.' + parsed.extension; row.state = 'ready'; total += row.size;
      } catch (error) { if (!active() || error.code === 'handoff_scope') throw changed(); row.state = 'blocked'; row.reason = error.code === 'handoff_file' ? error.message : 'Original file could not be read. Try restoring it or use a smaller batch.'; row.bytes = null; } onChange();
    } } finally { working = false; if (active()) onChange(); }
    return view();
  }
  function downloadPackage({ allowPartial = false } = {}) {
    admit(); if (working || !rows.length || rows.some(r => !['ready', 'blocked'].includes(r.state))) throw problem('Prepare the selected files before downloading.');
    const ready = rows.filter(r => r.state === 'ready'), blocked = rows.filter(r => r.state === 'blocked');
    if (!ready.length || blocked.length && !allowPartial) throw problem('Review unavailable files and explicitly confirm a partial package.');
    let invalidated = false;
    for (const row of ready) { try { current(row); } catch (error) { if (!active()) throw changed(); row.state = 'blocked'; row.reason = error.message; row.bytes = null; invalidated = true; } }
    if (invalidated) { onChange(); throw problem('Some selected files changed. Review the blocked rows and prepare the selection again.'); }
    const createdAt = new Date(now()).toISOString(), manifest = { schemaVersion: 1, tenantId, createdAt, externalUpload: false, scheduled: false, published: false, files: ready.map(({ id, title, fileName, mimeType, size, sha256 }) => ({ id, title, fileName, mimeType, bytes: size, sha256 })), blocked: blocked.map(({ id, title, reason }) => ({ id, title, reason })) };
    const instructions = ['PhantomForce — Metricool file handoff', '', 'This ZIP contains actual selected files, not uploaded or scheduled posts.', '1. Extract this ZIP on your computer.', '2. Open https://app.metricool.com and choose the intended brand, then Planning.', '3. Create a draft and select the extracted media files from your computer. Review each network’s format/size requirements, caption and preview.', '4. Save as draft. Publish or schedule only after your separate review in Metricool.', '', 'The current PhantomForce Metricool connection remains read-only. No upload, schedule or publication was performed.', 'Not every video format is accepted by every network. If Metricool rejects a format, convert the original to MP4 in an editor that supports MP4 before uploading. Filenames preserve the original format.', 'CSV import requires public direct media links. These private files were not made public and no CSV pretending to upload them was generated.', blocked.length ? `PARTIAL PACKAGE: ${ready.length} included, ${blocked.length} blocked. See manifest.json for every result.` : `All ${ready.length} selected files are included.`, '', 'Official guidance:', 'https://help.metricool.com/how-to-schedule-posts-in-batch-with-a-csv-file-in-metricool-3zwxj', 'https://help.metricool.com/planning-z80uw', ''].join('\n');
    const encode = text => new TextEncoder().encode(text), blob = buildDeliverablesZip([...ready.map(r => ({ name: r.fileName, bytes: r.bytes })), { name: 'manifest.json', bytes: encode(JSON.stringify(manifest, null, 2)) }, { name: 'READ-ME.txt', bytes: encode(instructions) }]);
    for (const row of ready) current(row); return { blob, fileName: 'phantomforce-' + safeName(tenantId) + '-metricool-handoff.zip', manifest };
  }
  return Object.freeze({ active, view, prepare, downloadPackage, destroy });
}
export function mountDeliverablesHandoff(host, options) {
  let notice = '', partial = false, url = null, disposed = false;
  const model = createDeliverablesHandoff({ ...options, isActive: () => !disposed && host.isConnected && (options.isActive?.() ?? true), onChange: render });
  function render() { if (disposed) return; const state = model.view(); if (!state.active) { if (url) URL.revokeObjectURL(url); url = null; host.replaceChildren(); return; }
    host.classList.add('deliverables-handoff');
    host.innerHTML = `<header><div><h3>Metricool handoff</h3><p>Prepare the actual selected files in one download, then add them in Metricool. Nothing is uploaded or scheduled here.</p></div><a href="${METRICOOL_PLANNER_URL}" target="_blank" rel="noopener noreferrer">Open Metricool planner</a></header><p>The Metricool analytics link cannot upload files. Extract the ZIP, choose the right brand in Metricool Planning, and select the files from your computer for a draft.</p><p class="dh-limits">Up to 50 files · 64 MB per file · 200 MB per package. MP4 is preferred for video; network requirements still apply.</p>${notice ? `<p role="status">${esc(notice)}</p>` : ''}${state.rows.length ? `<div class="dh-summary">${state.working ? 'Reading files…' : `${state.ready} files ready · ${state.blocked} blocked`}</div><ul>${state.rows.map(row => `<li class="is-${row.state}"><span><b>${esc(row.title)}</b><small>${row.fileName ? esc(row.fileName) + ' · ' + bytesLabel(row.size) : esc(row.reason || (row.state === 'reading' ? 'Reading original file…' : 'Waiting'))}</small></span><strong>${({ waiting: 'Waiting', reading: 'Reading', ready: 'File ready', blocked: 'Blocked' })[row.state]}</strong></li>`).join('')}</ul>${state.blocked && state.ready ? `<label class="dh-partial"><input type="checkbox" data-dh-partial ${partial ? 'checked' : ''}>Download only the ${state.ready} ready files; list all ${state.blocked} blocked files in the manifest.</label>` : ''}<button type="button" data-dh-download ${state.working || !state.ready || state.blocked && !partial ? 'disabled' : ''}>Download ${state.blocked ? 'reviewed partial ' : ''}ZIP</button>` : '<p>Select media in Deliverables, then choose Prepare Metricool handoff. Post records without original files are not included.</p>'}`;
  }
  async function prepare(selectedIds = options.selectedIds()) { if (url) URL.revokeObjectURL(url); url = null; notice = ''; partial = false; const ids = Array.isArray(selectedIds) ? selectedIds.slice() : selectedIds; try { await model.prepare(ids); } catch (error) { if (model.active()) { notice = error.code === 'handoff_file' ? error.message : 'Handoff stopped because workspace access changed.'; render(); } } }
  function click(event) { if (event.target.closest?.('[data-dh-download]') && model.active()) { try { const prepared = model.downloadPackage({ allowPartial: partial }); if (url) URL.revokeObjectURL(url); url = URL.createObjectURL(prepared.blob); if (!model.active()) { URL.revokeObjectURL(url); return; } const link = document.createElement('a'); link.href = url; link.download = prepared.fileName; host.append(link); link.click(); link.remove(); notice = `ZIP download started with ${prepared.manifest.files.length} actual files. Extract it and upload in Metricool; provider upload has not happened.`; render(); } catch (error) { if (model.active()) { notice = error.code === 'handoff_file' ? error.message : 'The package could not be created. Prepare a smaller selection.'; render(); } } } }
  function change(event) { if (event.target.matches?.('[data-dh-partial]')) { partial = event.target.checked; render(); } }
  host.addEventListener('click', click); host.addEventListener('change', change); render();
  return Object.freeze({ prepare, destroy() { if (disposed) return; disposed = true; model.destroy(); if (url) URL.revokeObjectURL(url); url = null; host.removeEventListener('click', click); host.removeEventListener('change', change); host.replaceChildren(); } });
}
