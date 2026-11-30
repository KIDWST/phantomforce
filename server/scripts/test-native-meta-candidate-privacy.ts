/** Actual encrypted OAuth candidate -> signed cleanup -> fresh selection. */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeFacebookPagesFixture } from "./native-facebook-pages-fixture.js";

let checks = 0;
const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; };
for (const kind of ["comments", "reviews", "metrics"] as const) {
  const f = nativeFacebookPagesFixture(await mkdtemp(join(tmpdir(), "pf-meta-peer-candidate-")));
  try {
    await f.configure(); await f.connect();
    const features = { comments: kind === "comments", analytics: kind === "metrics", liveUpdates: kind === "reviews" }, index = await f.service.list(f.peer);
    const start = await f.service.start(f.peer, { appKey: index.apps[0]!.appKey, intent: "connect", expectedConnectionVersion: 0, features, autoSync: { enabled: false }, shareWithWorkspace: false });
    const accepted = await f.service.complete(f.peer, { attemptId: start.attemptId, attemptVersion: 1, state: start.state, code: "peer-code" });
    check(accepted.attempt.phase === "selecting" && accepted.record === null, "Peer consent is an actual accepted candidate, not an installed record");
    const payload = Buffer.from(JSON.stringify({ algorithm: "HMAC-SHA256", user_id: "777", issued_at: Math.floor(f.now / 1000) })).toString("base64url"), signature = createHmac("sha256", f.appSecret).update(payload, "ascii").digest("base64url");
    const receipt = await f.service.acceptDataDeletion({ signedRequest: signature + "." + payload });
    check(receipt.privacyComplete === (kind === "metrics"), "A known peer body candidate requires an honest body-only repair barrier; pure metrics do not");
    const status = await f.service.deletionStatus(receipt.confirmationCode);
    check(status.state === (kind === "metrics" ? "complete" : "repair_required"), "The human deletion status includes prospective accepted peer content");
    const beforeExchange = f.requests.filter(row => row.path.endsWith("/oauth/access_token")).length;
    const selected = await f.service.select(f.peer, start.attemptId, { attemptVersion: 1, selectionKey: accepted.attempt.options[0]!.selectionKey, expectedConnectionVersion: 0 });
    check(selected.record?.state === "connected", "Independent peer identity and accepted credentials survive cleanup");
    check(f.requests.filter(row => row.path.endsWith("/oauth/access_token")).length === beforeExchange, "Privacy invalidation revalidates the accepted candidate without replaying the OAuth code");
    const record = selected.record!; const beforeComments = f.requests.filter(row => row.path.endsWith("/comments")).length;
    await f.service.sync(f.peer, record.recordId, { expectedConnectionVersion: record.version });
    check(f.requests.filter(row => row.path.endsWith("/comments")).length === beforeComments, "Known unmapped peer content is not fetched after cleanup");
    if (kind !== "metrics") { await assert.rejects(f.service.items(f.peer, record.recordId, { expectedConnectionVersion: record.version }), { code: "META_PRIVACY_REPAIR" }); checks++; }
    else { const metrics = await f.service.analytics(f.peer, record.recordId, { expectedConnectionVersion: record.version }); check(metrics.metrics.some(metric => metric.points.length > 0), "Independent measured metrics remain usable after another principal's cleanup"); }
    check((await f.service.list(f.actor)).records.length === 0, "The actual subject's indexed owned connection was removed");
  } finally { await f.service.close(); }
}
console.log(`PASS native Meta peer candidate privacy: ${checks} actual encrypted consent/cleanup/revalidation checks; synthetic provider only.`);
