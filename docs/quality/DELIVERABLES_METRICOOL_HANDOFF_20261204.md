# Deliverables → Metricool handoff

The Creator Hub’s **Deliverables** tab uses the existing workspace media store. Select original media, choose **Prepare Metricool handoff**, review each file result, then download one ZIP containing the actual bytes, a SHA-256 manifest, and instructions. The existing Ideas, Drafts, Publish and Planner tabs remain available.

This is a file handoff for manual upload, **not connected bulk upload**. The existing native Metricool grant remains analytics-only (`mcp:read`). This feature never registers another OAuth client, widens that grant, uploads media to Metricool, schedules posts, publishes, or makes private files public.

## Supported journey

1. Select up to 50 media files. Files are limited to 64 MB each and 200 MB per ZIP.
2. Prepare and review the per-file results. Missing, changed, expired, unverifiable or oversized originals are blocked. Partial packages require a separate acknowledgment and list every excluded file in the manifest.
3. Download and extract the ZIP. Open Metricool, choose the intended brand and Planning, and select the extracted files when creating drafts. Review network requirements, captions and previews in Metricool before scheduling separately.

Metricool documents [local media selection in Planning](https://help.metricool.com/planning-z80uw). Its [CSV bulk import](https://help.metricool.com/how-to-schedule-posts-in-batch-with-a-csv-file-in-metricool-3zwxj) requires public direct image/video links and recommends up to 50 posts per CSV. Private PhantomForce URLs, local files and ZIP filenames are not such links. This feature therefore does not generate a misleading provider-import CSV or invent captions, destinations or posting times. MP4 is preferred by Metricool, but original formats are preserved. If a format is rejected, convert it using an editor that supports MP4; PhantomCut currently exports WebM.

## Boundaries and verification

Local originals use verified data bytes. Synced originals use the existing authenticated asset route with the captured business, login and session. Tenant, asset identity, lifetime, MIME signature, declared size and SHA-256 must match. Arbitrary remote URLs are not fetched. Workspace/session changes abort reads, discard prepared bytes and revoke downloadable object URLs. Selection changes, removal and expiry are rechecked before packaging. No credentials or source URLs enter the manifest.

The ZIP uses standard uncompressed entries with CRC32, safe unique filenames and exact original bytes. Tests cover actual Windows ZIP extraction, all 50 selected files, partial results, scope races, authorization denial, byte/metadata mismatch, unknown ISO-BMFF formats and original-versus-copy photo saving. The fresh loopback browser downloads real ZIPs from the actual library; no real accounts or provider calls are used.

The inline photo editor now opens from a Deliverables image, offers **Save as copy** first, retains **Update original**, supports Ctrl/Cmd+Y and Ctrl/Cmd+Shift+Z redo, and provides explicit image retry without discarding adjustments. Unloaded or failed images cannot save a blank canvas.
