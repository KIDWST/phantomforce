/*
 * paywall-guard.ts — the un-bypassable server-side enforcement of the paywall.
 *
 * Registered once as a Fastify preHandler (see index.ts):
 *     app.addHook("preHandler", paywallPreHandler);
 *
 * Every request passes through here. Views (GET/HEAD) are always free. Any
 * mutating request (POST/PUT/PATCH/DELETE) requires write entitlement UNLESS its
 * path is an explicit read-only endpoint (login, previews, dry-runs, schema
 * validation, conversational chat). This is FAIL CLOSED: a route that isn't on
 * the read-only allowlist needs write access by default, so a newly added write
 * endpoint can never silently be free. The browser cannot influence this — the
 * decision comes from the server-resolved session only.
 */

import type { FastifyReply, FastifyRequest } from "fastify";

import { canWrite, getPaywallDecision } from "./paywall.js";
import { resolveAccessSession } from "./session.js";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Does this method+path perform a write that requires paid entitlement? */
export function requiresWrite(method: string, url: string): boolean {
  const m = (method || "GET").toUpperCase();
  if (!MUTATING.has(m)) return false; // GET/HEAD/OPTIONS = view = always free

  const path = (url || "").split("?")[0];
  const seg = path.split("/").filter(Boolean).pop() || "";

  // --- endpoints exempt from the session paywall ---
  if (/^(session|owner|demo)-login$/.test(seg)) return false; // signing in
  if (path.startsWith("/auth/")) return false; // identity/auth flows are guarded by auth itself, not subscription state
  if (path === "/billing/webhook") return false; // authenticated by its own signing secret, not a session
  // Stripe verifies its own signature over the original body before any billing writes.
  if (m === "POST" && url === "/billing/stripe/webhook") return false;
  // Organization managers must be able to upgrade or recover billing before a plan is writable.
  if (m === "POST" && /^\/orgs\/[A-Za-z0-9][A-Za-z0-9_.-]{0,79}\/billing\/stripe\/(?:checkout-session|portal)$/u.test(url)) return false;
  if (path === "/api/email/provider/events") return false; // authenticated by the dedicated email-provider HMAC
  if (path === "/api/social/provider/events") return false; // authenticated by the dedicated social-provider HMAC
  // ChicagoShots.com lead intake is intentionally public. The route owns its
  // honeypot, timing, rate-limit, validation, and idempotency boundaries; it
  // only records an inquiry and an approval-required response draft.
  if (path === "/api/public/chicagoshots/inquiries" || path === "/api/public/chicagoshots/website-events") return false;
  if (m === "POST" && path === "/api/public/chicagoshots/feedback") return false; // Origin-validated private feedback intake; never quote publication.
  // Only the exact public booking submission bypasses account entitlement.
  // Its route validates the active owner-approved schedule, busy windows and
  // bounded input before recording any appointment.
  if (m === "POST" && /^\/api\/public\/chicagoshots\/quick-booking\/(?:bookings|requests)$/u.test(path)) return false;
  if (m === "POST" && /^\/api\/public\/chicagoshots\/booking-form\/(?:submissions|receipt)$/u.test(path)) return false;
  // Anonymous website signals and hosted messages have exact public routes.
  // Each route owns origin, active installation/form, rate and input checks.
  if (m === "POST" && /^\/api\/public\/workspace-websites\/[A-Za-z0-9][A-Za-z0-9_.-]{0,79}\/[A-Za-z0-9_-]{43}\/events$/u.test(path)) return false;
  if (m === "POST" && /^\/api\/public\/workspace-intake\/[A-Za-z0-9][A-Za-z0-9_.-]{0,79}\/[A-Za-z0-9_-]{43}\/submissions$/u.test(path)) return false;
  // Account authorization and private read synchronization have their own fresh
  // owner/delegate checks. No send/publish route is covered by this list.
  if (m === "POST" && path === "/api/native-google/configuration") return false;
  if (m === "POST" && path === "/api/native-meta/configuration") return false;
  if (m === "POST" && /^\/phantom-ai\/ops\/social-oauth\/(?:setup|start|complete|disconnect|attempts\/[A-Za-z0-9_-]{43}\/cancel)$/u.test(path)) return false;
  if (m === "POST" && path === "/phantom-ai/ops/social-analytics/sync") return false;
  // Meta callbacks authenticate original bytes with the configured app secret;
  // they carry no dashboard session. Exact native account/read-sync routes use
  // fresh workspace authority and never publish or send to Facebook.
  if (m === "POST" && /^\/api\/native-meta\/callbacks\/[1-9][0-9]{0,79}\/(?:webhook|deauthorization|data-deletion)$/u.test(path)) return false;
  if (m === "POST" && /^\/api\/business-workspaces\/facebook-pages\/(?:start|complete|attempts\/[A-Za-z0-9_-]{43}\/(?:select|cancel|recover)|[A-Za-z0-9_-]{43}\/(?:sync|disconnect|post-reactions\/sync))$/u.test(path)) return false;
  if (m === "PATCH" && /^\/api\/business-workspaces\/facebook-pages\/[A-Za-z0-9_-]{43}\/settings$/u.test(path)) return false;
  if (m === "POST" && /^\/api\/business-workspaces\/instagram\/(?:start|complete|attempts\/[A-Za-z0-9_-]{43}\/(?:select|cancel|recover)|[A-Za-z0-9_-]{43}\/(?:sync|disconnect))$/u.test(path)) return false;
  if (m === "PATCH" && /^\/api\/business-workspaces\/instagram\/[A-Za-z0-9_-]{43}\/settings$/u.test(path)) return false;
  if (m === "POST" && /^\/api\/business-workspaces\/mailboxes\/(?:start|complete|attempts\/[A-Za-z0-9_-]{16,180}\/(?:cancel|recover)|ggb_[a-f0-9]{40}\/(?:sync|disconnect|revocations\/preview))$/u.test(path)) return false;
  if (m === "PATCH" && /^\/api\/business-workspaces\/mailboxes\/ggb_[a-f0-9]{40}\/settings$/u.test(path)) return false;
  if (path === "/api/public/occasionally-odd/inquiries") return false; // Scoped, validated draft intake; never payment or fulfillment.
  if (/(^|-)(preview|dry-run|preflight|contract|validate)$/.test(seg)) return false; // read-only computes
  if (path === "/phantom-ai/chat") return false; // conversational; its side effects are separately gated
  // Native PhantomPlay deliberately has no browser/account session. These
  // routes perform their own strict loopback-only checks, so the subscription
  // paywall must let the desktop request reach the route-level boundary first.
  // Remote callers still fail at that boundary.
  if (
    path === "/api/phantomplay/ai-edit"
    || path === "/api/phantomplay/connections/openrouter"
    || path === "/api/phantomplay/engine/commands"
    || /^\/api\/phantomplay\/engine\/commands\/pe-[a-f0-9-]+\/cancel$/u.test(path)
  ) return false;

  return true; // fail closed: everything else that mutates needs write access
}

/**
 * Build the preHandler. Accepts an optional session resolver for testing; in
 * production it uses the real server-side session resolution.
 */
export function makePaywallPreHandler(resolve: (request: FastifyRequest) => unknown = resolveAccessSession) {
  return async function paywallPreHandler(request: FastifyRequest, reply: FastifyReply) {
    if (!requiresWrite(request.method, request.url)) return;

    const session = resolve(request) as Parameters<typeof canWrite>[0];
    if (!session) {
      reply.code(401).send({
        ok: false,
        error: "Missing or invalid Authorization bearer token.",
      });
      return reply;
    }

    if (canWrite(session)) return;

    const decision = getPaywallDecision(session);
    reply.code(403).send({
      ok: false,
      error: "read_only_plan",
      tier: decision.tier,
      canView: decision.canView,
      reason: decision.reason,
      upgrade: "This is a change action. Upgrade to a paid plan to make changes.",
    });
    return reply;
  };
}

export const paywallPreHandler = makePaywallPreHandler();
