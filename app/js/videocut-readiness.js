/* Shared inspector/export readiness. Unloaded media must not become a blank
 * clip in a finished delivery. */
export function videoEditReadiness(clips = [], { exporting = false, supported = true } = {}) {
  const failed = clips.filter(clip => clip.ready === 'error').length;
  const decoded = clip => clip.ready === 'ready' && (clip.kind !== 'video' || clip.el?.readyState >= 2 && clip.el.videoWidth > 0 && !clip.el.seeking);
  const loading = clips.filter(clip => clip.ready !== 'error' && !decoded(clip)).length;
  const temporary = clips.filter(clip => String(clip.url || '').startsWith('blob:')).length;
  const ready = clips.length > 0 && !failed && !loading && supported && !exporting;
  const message = exporting ? 'Export in progress. Keep this tab open until the download finishes.'
    : !clips.length ? 'Start with your media. Drop photos or videos here, then select a clip to trim and frame it.'
    : failed ? `${failed} clip${failed === 1 ? '' : 's'} could not load. Remove or replace them before exporting.`
    : loading ? `Loading ${loading} clip${loading === 1 ? '' : 's'}. Export becomes available when every clip is ready.`
    : !supported ? 'This browser cannot export WebM. Open the project in a browser with MediaRecorder support.'
    : `${clips.length} clip${clips.length === 1 ? '' : 's'} ready. Preview your edit, then export a WebM video.`;
  return { ready, failed, loading, temporary, message };
}

/* Metadata alone is not a drawable frame. Await decoding/seek completion before
 * starting the recording clock, so setup time cannot become black footage. */
export function waitForVideoFrame(video, { signal, timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    let timer;
    const events = ['loadeddata', 'canplay', 'seeked'];
    const cleanup = () => { clearTimeout(timer); for (const name of events) video.removeEventListener(name, check); video.removeEventListener('error', failed); signal?.removeEventListener('abort', aborted); };
    const finish = error => { cleanup(); error ? reject(error) : resolve(); };
    const failed = () => finish(new Error('A video frame could not be decoded. Replace the failed clip before exporting.'));
    const aborted = () => finish(Object.assign(new Error('Export preparation cancelled.'), { name: 'AbortError' }));
    function check() { if (signal?.aborted) return aborted(); if (video.error) return failed(); if (video.readyState >= 2 && video.videoWidth > 0 && !video.seeking) finish(); }
    for (const name of events) video.addEventListener(name, check);
    video.addEventListener('error', failed); signal?.addEventListener('abort', aborted, { once: true });
    timer = setTimeout(() => finish(new Error('A video is still buffering. Wait for its preview, then try exporting again.')), timeoutMs);
    check();
  });
}
