# Manual project intelligence — 2026-12-07

The owner can explicitly analyze a saved ChicagoShots project request using the workspace's saved AI route. The analysis is advisory: scope, deliverables, missing information, risks, follow-up questions and qualitative pricing factors. It cannot reserve a date, quote a price, send a message, charge a customer or run agent tools. Automatic analysis and automatic notifications are not enabled.

## Authority and model admission

Both endpoints require the exact ChicagoShots native database session, a unique current owner/admin membership, and captured tenant/user/session scope. Analyze additionally requires the current write entitlement and an allowed native app origin. A fresh check runs before private reads/decryption, before each provider request, before saving and at the final response boundary.

A saved tenant route and an explicit model are required. Supported tool-free routes are DeepSeek, OpenRouter and a specifically installed local Ollama model. Cloud inference reads only the tenant's encrypted provider credential; machine-wide defaults are not inherited. Unsupported agent routes, default unsaved settings, missing tenant credentials and an unavailable local model are reported honestly. GET never runs inference. No provider operation was performed during implementation or verification.

## API

- `GET /api/business-workspaces/project-intelligence/submissions/:id` reads current readiness and the latest saved analysis for that exact immutable source.
- `POST /api/business-workspaces/project-intelligence/submissions/:id/analyze` accepts only `{expectedRevision,formDigest,contentHash,requestId}`. The brief comes from the opaque canonical source reader, never HTTP-provided answers.

The returned source identifies submission, revision, form version/digest and immutable content hash. Ready output includes actual provider/model/route-version/time provenance and reported token counts (unknown counts remain null). The public advisory view excludes original answers, actor IDs, command hashes, private credential fingerprints and keys.

A durable encrypted claim is saved before one model call. The same nonce and exact original actor/source/body reuse that attempt without another inference. Changed-body reuse conflicts. A timeout, malformed output, unsupported tool response or interrupted attempt cannot become Ready. An unfinished durable claim is shown as Attention on later reads; it is never automatically retried. A fresh explicit owner action may create a separate review.

## Source and storage continuity

Immutable original questions/answers are loaded through the existing canonical project service. Manual project-stage updates and unrelated requests do not invalidate the original source hash. An actual changed source, route, credential or authority prevents a stale model response from being saved. Issued response views are frozen and fenced against both current source and encrypted analysis heads after all other asynchronous work.

Analysis uses a separate purpose-derived AES-GCM namespace rooted outside public/code directories, using the existing protected encryption getter. There is no migration or rewrite of project forms, project requests, old call receipts, native provider grants or publication custody. Existing readers simply do not consume this new namespace; backing out its UI/server registration leaves the encrypted reviews intact.

Limits are explicit: 1,000 retained attempts, an 8 MiB plaintext journal, 24,000 input characters / 64 KiB input bytes, 128 KiB provider response bytes and 32 KiB validated advisory output. Capacity rejects before replacing old data. Unknown files, pending publications, locks, corrupt custody and changed roots fail closed and remain preserved. A process crash leaving a lock/pending file requires trusted quiescent review; this checkpoint does not add a generic automatic recovery or replay engine.

## Verification

Focused synthetic tests exercise actual project storage and the canonical opaque source reader, tenant-only credentials, tool-free transport, encrypted pre-call claim, strict output, source/config/key/role changes during inference, exact nonce retries, unknown outcomes, corruption/root guards, final HTTP fences and the actual owner client/parser. Tests use synthetic keys/data and intercepted inference; Fastify inject creates no native server listener.
