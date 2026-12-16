import assert from "node:assert/strict";
import { createChicagoShotsRequestAttention } from "../app/js/chicagoshots-request-attention.js";

const tenantId = "client-chicagoshots";
const alice = { tenantId, token: "fixture-alice-token", sessionId: "fixture-alice-session", identity: "fixture-alice" };
const bob = { tenantId, token: "fixture-bob-token", identity: "fixture-bob" };
const summary = (newSubmissions, totalSubmissions = newSubmissions, tenant = tenantId) => ({
  ok: true, tenant_id: tenant, canManage: false, counts: { newSubmissions, totalSubmissions },
});
const reply = (payload, ok = true) => ({ ok, json: async () => payload });
const received = (count, total) => reply(summary(count, total));

function fixture(options = {}) {
  const events = [];
  const requests = [];
  const state = { scope: alice, visible: true, now: 0 };
  const controller = createChicagoShotsRequestAttention({
    getScope: () => state.scope,
    isVisible: () => state.visible,
    now: () => state.now,
    onChange: value => events.push(value),
    fetcher: (path, init) => new Promise(resolve => requests.push({ path, init, resolve })),
    ...options,
  });
  return { ...controller, events, requests, state };
}

{
  const attention = fixture();
  attention.state.scope = null;
  assert.equal(await attention.refresh(), null);
  attention.state.scope = { ...alice, tenantId: "another-workspace" };
  assert.equal(await attention.refresh(), null);
  attention.state.scope = { ...alice, token: "" };
  assert.equal(await attention.refresh(), null);
  attention.state.scope = alice;
  attention.state.visible = false;
  assert.equal(await attention.refresh({ force: true }), null);
  assert.equal(attention.requests.length, 0);
  assert.deepEqual(attention.events, []);
}

{
  const attention = fixture();
  const first = attention.refresh();
  assert.equal(attention.refresh({ force: true }), first, "A force refresh joins an existing read for the same scope.");
  await Promise.resolve();
  const [request] = attention.requests;
  assert.equal(request.path, "/api/business-workspaces/project-booking/summary");
  assert.deepEqual({ ...request.init, signal: undefined }, {
    method: "GET", cache: "no-store", referrerPolicy: "no-referrer", signal: undefined, headers: {
      authorization: "Bearer " + alice.token, "x-phantomforce-business": tenantId,
      "x-phantomforce-session": alice.sessionId,
    },
  });
  request.resolve(received(0, 3));
  assert.equal(await first, 0, "A verified empty review list is a valid count even without write access.");
  attention.state.now = 59_999;
  assert.equal(await attention.refresh(), 0);
  assert.equal(attention.requests.length, 1);
  attention.state.now = 60_000;
  const timed = attention.refresh();
  await Promise.resolve();
  assert.equal(attention.requests.length, 2);
  attention.requests[1].resolve(received(0, 3));
  await timed;
  assert.deepEqual(attention.events, [0], "An unchanged verified count does not re-render the shell.");
  const forced = attention.refresh({ force: true });
  await Promise.resolve();
  attention.requests[2].resolve(received(2, 4));
  assert.equal(await forced, 2);
  assert.equal(attention.count(), 2);
  assert.deepEqual(attention.events, [0, 2]);
}

{
  const attention = fixture();
  const start = () => attention.refresh({ force: true });
  let result = start();
  await Promise.resolve();
  attention.requests.at(-1).resolve(received(3));
  await result;
  result = start();
  await Promise.resolve();
  attention.requests.at(-1).resolve(reply(summary(50), false));
  assert.equal(await result, null);
  assert.equal(attention.count(), null, "A denied read clears the previous count.");
  assert.equal(await attention.refresh(), null, "The failed attempt remains rate-limited without a forced recheck.");
  for (const bad of [summary(-1, 0), summary(3, 2), summary(1, 2, "another-workspace"),
    summary(1.2, 2), summary(Number.MAX_SAFE_INTEGER + 1), summary("1", 2),
    { ok: false, tenant_id: tenantId, counts: { newSubmissions: 1, totalSubmissions: 1 } }, null]) {
    result = start();
    await Promise.resolve();
    attention.requests.at(-1).resolve(reply(bad));
    assert.equal(await result, null);
  }
  result = start();
  await Promise.resolve();
  attention.requests.at(-1).resolve({ ok: true, json: async () => { throw Error("malformed fixture"); } });
  assert.equal(await result, null);
  assert.deepEqual(attention.events, [3, null]);
  result = start();
  await Promise.resolve();
  attention.requests.at(-1).resolve(received(1, 2));
  assert.equal(await result, 1);
  assert.deepEqual(attention.events, [3, null, 1]);
}

{
  const attention = fixture();
  let resolveOriginalBody;
  const original = attention.refresh();
  await Promise.resolve();
  attention.requests[0].resolve({ ok: true, json: () => new Promise(resolve => { resolveOriginalBody = resolve; }) });
  await Promise.resolve();
  attention.state.scope = bob;
  attention.invalidate();
  const replacement = attention.refresh();
  await Promise.resolve();
  attention.state.scope = alice;
  attention.invalidate();
  const current = attention.refresh();
  await Promise.resolve();
  assert.equal(attention.requests[0].init.signal.aborted, true);
  assert.equal(attention.requests[1].init.signal.aborted, true);
  assert.equal(await original, null);
  assert.equal(await replacement, null);
  attention.requests[2].resolve(received(2));
  assert.equal(await current, 2);
  resolveOriginalBody(summary(43));
  attention.requests[1].resolve(received(99));
  await Promise.resolve();
  assert.equal(attention.count(), 2);
  assert.deepEqual(attention.events, [2], "Neither replaced A nor B can publish over the current A.");
  attention.state.scope = { ...alice, token: "fixture-new-alice-token" };
  assert.equal(attention.count(), null, "A signed-in identity with a replacement credential starts unverified.");
  const next = attention.refresh();
  await Promise.resolve();
  attention.requests[3].resolve(received(1));
  assert.equal(await next, 1);
  assert.deepEqual(attention.events, [2, null, 1]);
}

{
  const attention = fixture();
  const read = attention.refresh();
  await Promise.resolve();
  attention.state.visible = false;
  attention.requests[0].resolve(received(6));
  assert.equal(await read, null);
  assert.deepEqual(attention.events, []);
  attention.state.visible = true;
  const retry = attention.refresh();
  await Promise.resolve();
  attention.requests[1].resolve(received(1));
  assert.equal(await retry, 1, "A read ignored while hidden does not block the first visible retry.");
  const skipped = attention.refresh({ force: true });
  attention.state.visible = false;
  await Promise.resolve();
  attention.state.visible = true;
  assert.equal(await skipped, null);
  assert.equal(attention.requests.length, 2, "A page hidden before dispatch does not begin a read.");
  assert.equal(attention.count(), 1, "A skipped read does not clear the last verified value.");
}

{
  const attention = fixture({ timeoutMs: 15 });
  const slow = attention.refresh();
  await Promise.resolve();
  assert.equal(await slow, null, "The bounded read releases even if the transport ignores cancellation.");
  assert.equal(attention.requests[0].init.signal.aborted, true);
  const retry = attention.refresh({ force: true });
  await Promise.resolve();
  attention.requests[1].resolve(received(3));
  assert.equal(await retry, 3);
  attention.requests[0].resolve(received(99));
  await Promise.resolve();
  assert.deepEqual(attention.events, [3]);
}

console.log("PASS private ChicagoShots request attention: scoped GET, 60s bound, zero, failure, visibility, A-B-A, and timeout.");
