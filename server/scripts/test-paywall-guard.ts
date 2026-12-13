/*
 * test-paywall-guard.ts — proves the paywall enforcement is un-bypassable.
 *
 * The classifier is FAIL CLOSED: views are free, known read-only POSTs are free,
 * and everything else that mutates needs write access. The preHandler 403s a
 * free (view-only) session on any write, lets it view, and lets owners write —
 * even when the free client calls the write API directly (no UI involved).
 *
 * Run: npx tsx scripts/test-paywall-guard.ts
 */

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

const { requiresWrite, makePaywallPreHandler } = await import("../src/access/paywall-guard.js");

// ---- classifier: views + read-only POSTs are free ----
assert(requiresWrite("GET", "/client-access-workflow") === false, "GET is free (view)");
assert(requiresWrite("HEAD", "/anything") === false, "HEAD is free");
assert(requiresWrite("POST", "/auth/demo-login") === false, "login is free");
assert(!requiresWrite("POST", "/billing/stripe/webhook"), "Stripe delivers signed requests without an app session");
for (const method of ["PUT", "PATCH", "DELETE"]) assert(requiresWrite(method, "/billing/stripe/webhook"), "Only the Stripe delivery method reaches signature verification");
for (const url of ["/billing/stripe/webhook/", "/billing/stripe/webhook?test=1", "/billing/stripe/webhook/other"]) {
  assert(requiresWrite("POST", url), "The Stripe signature route cannot exempt another billing request");
}
for (const action of ["checkout-session", "portal"]) {
  const billingPath = "/orgs/example-studio/billing/stripe/" + action;
  assert(!requiresWrite("POST", billingPath), "A read-only subscription can reach the route-owned organization manager check");
  assert(requiresWrite("PATCH", billingPath), "Billing access applies only to hosted POST actions");
  assert(requiresWrite("POST", billingPath + "/extra"), "Additional path segments keep their normal entitlement checks");
  assert(requiresWrite("POST", billingPath + "?plan=pro"), "The hosted billing path takes no URL overrides");
}
assert(requiresWrite("POST", "/orgs/example-studio/entitlements"), "Billing recovery does not exempt plan assignments");
assert(requiresWrite("POST", "/orgs/example-studio/invitations"), "Billing recovery does not exempt adjacent workspace writes");
assert(requiresWrite("POST", "/api/public/chicagoshots/inquiries") === false, "public ChicagoShots inquiry intake is route-guarded");
assert(requiresWrite("POST", "/api/public/chicagoshots/inquiries/anything") === true, "ChicagoShots public intake exemption is exact");
assert(!requiresWrite("POST", "/api/public/chicagoshots/quick-booking/bookings"), "Exact public booking reaches its availability and receipt boundary");
assert(!requiresWrite("POST", "/api/public/chicagoshots/quick-booking/requests"), "Exact preferred-time request reaches its own bounded intake boundary");
assert(!requiresWrite("POST", "/api/public/chicagoshots/booking-form/submissions"), "Exact public project form reaches its typed field and published revision boundary");
for (const path of ["/api/public/chicagoshots/booking-form", "/api/public/chicagoshots/booking-form/draft", "/api/public/chicagoshots/booking-form/publish", "/api/public/chicagoshots/booking-form/submissions/private"]) assert(requiresWrite("POST", path), "Public project intake exemption is exact");
for (const method of ["PUT", "PATCH", "DELETE"]) assert(requiresWrite(method, "/api/public/chicagoshots/booking-form/submissions"), "Public project intake only exempts POST");
for (const path of ["/api/public/chicagoshots/quick-booking", "/api/public/chicagoshots/quick-booking/slots", "/api/public/chicagoshots/quick-booking/bookings/private", "/api/public/chicagoshots/quick-booking/settings"]) assert(requiresWrite("POST", path), "Public booking exemption is exact");
for (const method of ["PUT", "PATCH", "DELETE"]) assert(requiresWrite(method, "/api/public/chicagoshots/quick-booking/bookings"), "Public booking exemption only accepts POST");
for (const path of ["/api/public/chicagoshots/quick-booking/requests/private", "/api/public/chicagoshots/quick-booking/requests-anything"]) assert(requiresWrite("POST", path), "Preferred-time intake is exact");
for (const method of ["PUT", "PATCH", "DELETE"]) assert(requiresWrite(method, "/api/public/chicagoshots/quick-booking/requests"), "Preferred-time intake only accepts POST");
for (const [prefix, action] of [["workspace-intake", "submissions"], ["workspace-websites", "events"]]) {
  const path = "/api/public/" + prefix + "/hot-flash-docs/" + "A".repeat(43) + "/" + action;
  assert(!requiresWrite("POST", path), "Exact anonymous receipt reaches its route-owned validation");
  for (const candidate of [path + "/other", path.replace("A".repeat(43), "short"), path.replace("/" + action, "/publish")]) assert(requiresWrite("POST", candidate), "Public receipt exemption cannot expand to other paths");
  assert(requiresWrite("DELETE", path), "Public receipt exemption does not allow arbitrary methods");
}
assert(!requiresWrite("POST", "/api/native-meta/configuration"), "Meta app setup uses current platform-owner authority");
for (const action of ["setup", "start", "complete", "disconnect", "attempts/" + "A".repeat(43) + "/cancel"]) assert(!requiresWrite("POST", "/phantom-ai/ops/social-oauth/" + action), "Generic authorization reaches its current login/workspace authority gate");
assert(!requiresWrite("POST", "/phantom-ai/ops/social-analytics/sync"), "Generic read sync uses current workspace authority");
for (const path of ["/phantom-ai/ops/social-oauth/publish", "/phantom-ai/ops/social-oauth/send", "/phantom-ai/ops/social-oauth/attempts/short/cancel", "/phantom-ai/ops/social-oauth/complete/other", "/phantom-ai/ops/social-analytics/sync/other"]) assert(requiresWrite("POST", path), "Generic auth/read exemptions remain exact");
assert(requiresWrite("PATCH", "/phantom-ai/ops/social-oauth/complete"), "Generic auth exemption does not apply to arbitrary methods");
for (const action of ["webhook", "deauthorization", "data-deletion"]) assert(!requiresWrite("POST", "/api/native-meta/callbacks/123456/" + action), "Exact Meta callbacks reach their signature boundary");
for (const action of ["start", "complete", "attempts/" + "A".repeat(43) + "/select", "A".repeat(43) + "/sync", "A".repeat(43) + "/disconnect"]) assert(!requiresWrite("POST", "/api/business-workspaces/facebook-pages/" + action), "Native Page authorization/read-sync uses route authority");
assert(!requiresWrite("POST", "/api/business-workspaces/facebook-pages/" + "A".repeat(43) + "/post-reactions/sync"), "Bounded read-only post reaction sync reaches its workspace authority gate");
for (const path of ["/api/business-workspaces/facebook-pages/" + "A".repeat(43) + "/post-reactions/publish", "/api/business-workspaces/facebook-pages/short/post-reactions/sync"]) assert(requiresWrite("POST", path), "Reaction sync exemption remains an exact native read route");
assert(!requiresWrite("PATCH", "/api/business-workspaces/facebook-pages/" + "A".repeat(43) + "/settings"), "Page sharing approval uses exact current manager authority");
for (const action of ["start", "complete", "attempts/" + "A".repeat(43) + "/select", "A".repeat(43) + "/sync", "A".repeat(43) + "/disconnect"]) assert(!requiresWrite("POST", "/api/business-workspaces/instagram/" + action), "Instagram authorization/read-sync reaches its exact workspace authority gate");
assert(!requiresWrite("PATCH", "/api/business-workspaces/instagram/" + "A".repeat(43) + "/settings"), "Instagram sharing uses current manager authority");
for (const action of ["A".repeat(43) + "/publish", "A".repeat(43) + "/send", "short/sync"]) assert(requiresWrite("POST", "/api/business-workspaces/instagram/" + action), "Instagram exemptions do not authorize provider writes or arbitrary IDs");
assert(requiresWrite("PATCH", "/api/business-workspaces/instagram/" + "A".repeat(43) + "/items/comment/triage"), "Instagram private triage retains paid write checks");
for (const path of ["/api/native-meta/configuration/other", "/api/native-meta/callbacks/not-an-app/webhook", "/api/native-meta/callbacks/123456/other", "/api/business-workspaces/facebook-pages/" + "A".repeat(43) + "/publish", "/api/business-workspaces/facebook-pages/" + "A".repeat(43) + "/send"]) assert(requiresWrite("POST", path), "Meta exemptions do not expand to other provider actions");
assert(requiresWrite("PATCH", "/api/business-workspaces/facebook-pages/" + "A".repeat(43) + "/items/comment/triage"), "Private triage retains normal write entitlement");
assert(requiresWrite("POST", "/phantom-ai/security/scan/preview") === false, "preview is free");
assert(requiresWrite("POST", "/phantom-ai/hermes/interaction-memory/persist-preview") === false, "persist-preview is free");
assert(requiresWrite("POST", "/client-provisioning/dry-run") === false, "dry-run is free");
assert(requiresWrite("POST", "/actions/validate") === false, "validate is free");
assert(requiresWrite("POST", "/falcon/jobs/validate") === false, "falcon validate is free");
assert(requiresWrite("POST", "/phantom-ai/chat") === false, "chat view is free");
assert(requiresWrite("POST", "/api/phantomplay/ai-edit") === false, "loopback-gated PhantomPlay desktop edit bypasses account paywall");
assert(requiresWrite("POST", "/api/phantomplay/ai-edit?provider=codex") === false, "PhantomPlay desktop edit query variants bypass account paywall");
assert(requiresWrite("PUT", "/api/phantomplay/connections/openrouter") === false, "loopback-gated PhantomPlay key vault bypasses account paywall");
assert(requiresWrite("DELETE", "/api/phantomplay/connections/openrouter") === false, "PhantomPlay key-vault disconnect bypasses account paywall");
assert(requiresWrite("PUT", "/api/phantomplay/connections/openrouter?replace=true") === false, "PhantomPlay key-vault query variants bypass account paywall");

// ---- classifier: real mutations require write ----
assert(requiresWrite("POST", "/client-access/abc/status/propose") === true, "propose needs write");
assert(requiresWrite("POST", "/client-access-approvals/xyz/decision") === true, "approval decision needs write");
assert(requiresWrite("POST", "/client-provisioning/propose") === true, "provisioning propose needs write");
assert(requiresWrite("POST", "/phantom-ai/ops/chicagoshots/proposal-history/save") === true, "save needs write");
assert(requiresWrite("PATCH", "/phantom-ai/ops/chicagoshots/proposal-history/7/status") === true, "status change needs write");
assert(requiresWrite("POST", "/phantom-ai/agents/actions/run") === true, "action run needs write");
assert(requiresWrite("POST", "/client-access-workflow/snapshot") === true, "snapshot needs write");
assert(requiresWrite("DELETE", "/anything") === true, "DELETE needs write");
assert(requiresWrite("POST", "/some/brand-new/write-route") === true, "unknown mutation needs write (fail closed)");
assert(requiresWrite("POST", "/api/phantomplay/ai-edit/anything") === true, "only the exact PhantomPlay desktop edit route is exempt");
assert(requiresWrite("POST", "/api/phantomplay/ai-edit-anything") === true, "desktop exemption is exact and fail closed");
assert(requiresWrite("PUT", "/api/phantomplay/connections/openrouter/anything") === true, "only the exact PhantomPlay key-vault route is exempt");
assert(requiresWrite("PUT", "/api/phantomplay/connections/openrouter-anything") === true, "key-vault exemption is exact and fail closed");

// ---- preHandler behaviour ----
const freeSession = { id: "gateway:member@acme.com" };            // signed in, view only
const ownerSession = { id: "owner-admin", canManageAccess: true }; // full access

function fakeReply() {
  return {
    statusCode: 0,
    body: undefined as unknown,
    code(c: number) { this.statusCode = c; return this; },
    send(b: unknown) { this.body = b; return this; },
  };
}

const asFree = makePaywallPreHandler(() => freeSession);
const asOwner = makePaywallPreHandler(() => ownerSession);
const asAnon = makePaywallPreHandler(() => null);

// free session hitting a write endpoint directly (bypassing any UI) is refused
let r = fakeReply();
await asFree({ method: "POST", url: "/client-access/abc/status/propose", headers: {} } as never, r as never);
assert(r.statusCode === 403, "free member is 403'd on a write endpoint");
assert((r.body as { error?: string })?.error === "read_only_plan", "403 says read_only_plan");

// free session may still VIEW
r = fakeReply();
await asFree({ method: "GET", url: "/client-access-workflow", headers: {} } as never, r as never);
assert(r.statusCode === 0, "free member is NOT blocked from viewing");

// free session may still hit a read-only preview
r = fakeReply();
await asFree({ method: "POST", url: "/phantom-ai/security/scan/preview", headers: {} } as never, r as never);
assert(r.statusCode === 0, "free member is NOT blocked from a read-only preview");

// Native PhantomPlay has no account bearer token. The route itself applies a
// loopback-only gate, so this global paywall must allow the request to reach it.
r = fakeReply();
await asAnon({ method: "POST", url: "/api/phantomplay/ai-edit", headers: {} } as never, r as never);
assert(r.statusCode === 0, "anonymous local desktop edit is NOT rejected before its route-level loopback gate");

r = fakeReply();
await asAnon({ method: "PUT", url: "/api/phantomplay/connections/openrouter", headers: {} } as never, r as never);
assert(r.statusCode === 0, "anonymous local desktop key save is NOT rejected before its route-level loopback gate");

r = fakeReply();
await asAnon({ method: "DELETE", url: "/api/phantomplay/connections/openrouter", headers: {} } as never, r as never);
assert(r.statusCode === 0, "anonymous local desktop key removal is NOT rejected before its route-level loopback gate");

// owner may write
r = fakeReply();
await asOwner({ method: "POST", url: "/client-access/abc/status/propose", headers: {} } as never, r as never);
assert(r.statusCode === 0, "owner is NOT blocked from writing");

// anonymous caller hitting a write is refused
r = fakeReply();
await asAnon({ method: "POST", url: "/client-access/abc/status/propose", headers: {} } as never, r as never);
assert(r.statusCode === 401, "anonymous caller is 401'd on a write endpoint");

console.log(
  JSON.stringify(
    {
      ok: true,
      failClosedClassifier: true,
      freeMemberWriteBlocked: true,
      freeMemberCanViewAndPreview: true,
      ownerCanWrite: true,
      anonWriteBlocked: true,
      anonWriteStatus: 401,
      phantomPlayDesktopBridgeReachesRouteGate: true,
      phantomPlayDesktopVaultReachesRouteGate: true,
      directApiBypassBlocked: true,
    },
    null,
    2,
  ),
);
