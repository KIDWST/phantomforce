# Project Calendar — 2026-12-07

Project reservations use a separate native Google Calendar connection and an encrypted private journal. They do not reuse, convert or rewrite the earlier consultation journal, Google grants, project submissions or inquiry data. No production authorization, Calendar query, event creation, notification or private account inspection was performed during implementation.

## Connection and setup

The owner can save a dedicated Google web client through authenticated native settings. Its ID and secret are encrypted using the existing protected encryption getter and a separate purpose-derived key; status never returns the secret. An existing dedicated `PHANTOMFORCE_CALENDAR_GOOGLE_CLIENT` is also supported. No arbitrary registered app, ChatGPT Calendar connection, Gmail grant or machine credential is silently selected.

The pinned redirect is `https://app.phantomforce.online/app/google-mailbox-callback.html`. OAuth is state/nonce/PKCE protected, bound to the exact native actor/session and app configuration, and durably consumed before exchanging the code. Completion verifies the Google identity and owned calendar inventory. Lost start/completion replies can recover the same original pending or completed receipt without exchanging a code twice. App replacement requires disconnection first; disconnect preserves old records and external events. The owner must explicitly select an owned calendar before reserving.

Current missing platform configuration is reported as `calendar_client_unconfigured`; it is not shown as a real connection. A Google web client and its approved redirect must actually exist, and its owner must grant Calendar consent before the native service can reserve projects.

## Private API

Base: `/api/business-workspaces/project-calendar`.

All success envelopes contain `ok`, exact `tenant_id`, `canManage`, and current `version`. GET supports `?offset=N`; each page contains at most 100 reservations with exact coverage counts, up to 1,000 retained records.

- `POST /application`: `{expectedVersion,application:{clientId,clientSecret}}`. The nested application avoids confusing a Google app client ID with the existing business-scope selector.
- `POST /start`: `{expectedVersion}`. Returns `attemptId`, `state`, `authorizationUrl`, `expiresAt`, and current version.
- `POST /complete`: `{attemptId,state,code}`.
- `POST /calendars`, `/disconnect`: `{expectedVersion}`.
- `POST /settings`: `{expectedVersion,calendarId}`.
- `POST /submissions/:id/reserve`: `{expectedVersion,requestId,start,end,timezone,bufferMinutes}`.
- `POST /submissions/:id/reconcile`: `{expectedVersion,reservationId}`.

Native current owner/admin membership is checked before private reads/decryption, every provider call, mutation, and the final response. Mutations also require fresh write entitlement and an allowed app origin. Original grant-owner standing membership/entitlement is rechecked before using its tokens. No public activation or automatic reservation endpoint exists.

## Reservation proof

The owner explicitly supplies a future positive interval of at most 14 days, an IANA timezone and 0–1,440 buffer minutes. Each supplied endpoint offset must match that timezone, including DST. The start must be within 730 days for a new reservation. The backend never invents start/end times from a date-only project answer.

Before taking the Calendar gate, the service reads the immutable project through the opaque canonical source reader and prepares its synchronous publication fence. Only that synchronous fence is called while the Calendar gate is held: the Calendar transaction never acquires the project gate. It runs after asynchronous admission/fsync and immediately before source-sensitive journal renames. This lock ordering is compatible with the project-stage path holding the project gate and then validating the Calendar receipt.

Under the private process-safe Calendar gate, the service checks existing pending/attention/confirmed blockers and live Google free/busy for the full buffered interval. A durable encrypted pending claim precedes the single event insertion. Its deterministic provider event ID and separate event digest bind original project content/form, interval, timezone/buffer, exact calendar, Google principal, app and authorization epoch. Google receives only a private project title and optional original contact name/email; the full brief, attendees and outbound notifications are excluded.

A successful create response alone is insufficient. A subsequent lookup must verify the exact ID, confirmed opaque event, time interval and private binding digest before the native reservation is confirmed. An unknown provider result remains Attention and blocks overlapping native reservations. Exact original retries and explicit reconciliation only look up that original ID: they never reinsert. A new nonce cannot bypass an existing reservation for the same project.

Explicit reconciliation demotes a deleted, malformed or unavailable receipt to Attention and clears current verification/link fields. A separate encrypted historical receipt is retained. Reauthorization to the same original app/principal/calendar permits rechecking the original event without inserting another. Another principal or calendar cannot confirm it.

`assertBookingConfirmed(actor, originalSubmission)` checks the original immutable content hash and live bound event while holding only the Calendar gate, then returns a synchronous Calendar-head fence for the project stage's final publication. Root integration must carry that fence through the project write and final response. An unverified project cannot become Booked.

## Limits and honest guarantees

This prevents concurrent PhantomForce writers from double-booking a checked interval and includes Google busy events observed during admission. Google free/busy and event insertion are separate API operations. A different person/app can still add a conflicting Google event between those calls; the system does not claim an atomic cross-provider availability guarantee. Google Calendar would need an exclusive writer policy to make that stronger guarantee.

No background worker automatically reserves, reschedules or deletes events. This checkpoint does not add remote cancellation or move an already approved reservation to a new interval. Existing unknown outcomes and blockers are never pruned to force a green status. Corrupt files, unknown pending writes, changed roots and unknown locks fail closed and remain preserved for trusted quiescent review. There is no data migration or rollback restore.

## Verification

Focused synthetic tests use actual encrypted project/Calendar stores, the actual canonical source reader, signed synthetic Google ID tokens and intercepted pinned Calendar transport. They exercise consent/replay, exact calendars, DST/full intervals, live/local conflicts, simultaneous reservations, durable pre-call claims, lost create replies, missing/deleted events, same-principal reconsent, authority changes, source changes at the final rename boundary, encryption and unknown residue. Native Fastify inject tests bridge through the actual owner parser/client and final-response fences without starting a native API listener.
