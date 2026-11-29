# Google connection foundation — November 29, 2026

The central Inbox needs authorized mail and social sources for each brand. The existing generic broker records a handoff request; its completed flag cannot prove mailbox access. Existing social channel records also lack the verified Google principal and complete project-grant lifecycle needed for safe shared-account use.

This change adds tested internal components for native Google authorization and Gmail reading. It does not register routes, activate a feed, configure production credentials, migrate legacy tokens, or represent any real account as connected. The current app build remains `phantom-live-20261129-259`; no app assets changed.

## Components and boundaries

- `google-grant-vault.ts`: AES-256-GCM encrypts the entire credential payload, including tokens, scopes, identities and explicit tenant/resource/capability bindings. Authenticated data commits to the exact project/client/issuer/subject credential and document revision. Per-credential filesystem locks, atomic fsynced replacements, optimistic revisions and opaque detach tombstones reject late writes. Omitted refresh tokens survive only within the same exact credential. Status/inventory never returns tokens. Inventory is authorized-scope bound, paginated and expires idle cursors; it explicitly reports `atomicProjectRevision:false`.
- `google-oauth-state.ts`: durable one-time authorization state binds an exact tenant, authenticated login session, actor, configured project/client/callback, feature and connection revision. Nonce, PKCE verifier and context are encrypted. Ten-minute expiry is checked after waiting for the filesystem lock/read. The single consume precedes code exchange. Directory scanning and pending records are bounded; malformed or unauthenticated storage is preserved and fails closed.
- `google-oidc.ts`: fixed Google signing-key endpoint, strict RS256/RSA verification, bounded keys/body/time, issuer/audience/authorized-party/subject/time/nonce checks and sanitized errors. Google issuer forms normalize only after verification. Email is a display attribute, never the principal.
- `google-oauth-client.ts`: explicit server client-to-project registry, exact pending/client checks, fixed token endpoint, PKCE code exchange, OIDC verification and client-specific refresh transport. Actual returned scopes govern read capability. Read-only grants do not imply sending, composing, labels, read-state changes or access to another workspace. Tokens are internal return values for the encrypted vault, never HTTP/status results.
- `gmail-inbox-reader.ts`: trusted-proof and mailbox-profile checks, fixed GET endpoints, bounded snapshot/history pagination, message/thread/cursor binding, safe plain-text previews, deletions and label changes. It returns a cursor only after complete pagination and reads. History 404 requests a bounded resync. The caller must commit results and cursor atomically. A changed binding discards fetched content. No persistence or mailbox writes are performed.

## Configuration for subsequent integration

The native adapter reads only `PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS`, a server-private JSON array of explicit `key`, `projectId`, `clientId`, `clientSecret`, `redirectUri` and approved `features` (`gmail-inbox`, `youtube-inbox`). Client IDs cannot be duplicated across registry entries. Existing global social credentials are not a fallback and the Cloud project is never inferred from a client-ID prefix.

Credential/state storage requires a dedicated stable `PHANTOMFORCE_OAUTH_VAULT_SECRET` of at least 32 characters. Provision a cryptographically random secret through server-private configuration; no default/session-key fallback or per-process key generation exists. `PHANTOMFORCE_OAUTH_VAULT_KEY_ID` defaults to `oauth-v1`; key changes require an explicit migration. The state and credential encryption keys use different domain-separated derivations.

A boolean-only production configuration check found no native registry, Google client credentials/project or dedicated vault secret. No values were printed or copied and no production configuration was changed.

## Validation

`npm run test:google-connections` runs isolated synthetic suites for vault concurrency/isolation/tampering, cross-process state consumption, queued expiry, OIDC verification, composed token exchange/refresh and Gmail history/resource/cursor behavior. Tests inject provider responses; none authorizes a real account or sends a live provider request. The suite is included in the future release-critical gate.

Final focused verification passed 455 assertions: vault 155, state 56, OIDC 147, client 40 and reader 57. The server/contracts build, full TypeScript check, 635 change-memory checks and existing operations Inbox, private feedback and static privacy regressions also passed. The entire release-critical gate of 82 checks was not rerun for this server-only addition. Logs: `tmp/google-foundation-tests.log`, `tmp/google-foundation-build.log`, `tmp/google-foundation-memory.log` and the corresponding `*-regression.log` files.

Independent reviews corrected a queued-expiry edge, explicit-empty-subject binding and abnormal response-stream cancellation. State configuration now matches vault identity bounds; directory enumeration is streamed and bounded.

Additional review corrected runtime inventory-scope validation, empty-authority count exposure and a maintenance/tenant cursor-namespace collision. In-flight token/cursor/identity/CAS/storage contexts are captured before asynchronous work, so a caller's mutable objects cannot silently change a verified account, skip history or alter a queued write boundary. Synthetic mutation fixtures cover those cases.

## Activation work still required

1. Encrypt cached Gmail content and triage without copying subjects, bodies, authors or notes into the plaintext generic Inbox document. Restrict whole-mailbox visibility to owners/admins or explicitly approved mailbox delegates, independently of ordinary workspace membership and billing write permissions.
2. Add a project/principal revocation lease and revision across every configured client and affected workspace, including callback/refresh races and pre-revocation pending authorizations. A per-credential inventory scan is not an atomic revocation guarantee. Unknown legacy impact must block a broad revoke.
3. Add resumable encrypted staging for capped mailbox enumeration. Currently a mailbox exceeding one bounded run returns explicit partial coverage and no cursor; rerunning the same initial window does not prove a complete mailbox sync.
4. Wire native start/callback/status/disconnect, provider resource selection, current management checks and exact workspace bindings. Keep mailbox read readiness separate from the existing outbound delivery/tracking/reply-sync indicators.
5. Configure the verified provider project/client, obtain the user's official grant in context, verify the selected mailbox/channel and validate real per-brand results. Prepared YouTube comments remain disabled pending these lifecycle checks.

The user’s ongoing goal remains active; these components do not complete the requested multi-provider hub.

## Primary protocol references

- [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)
- [Google web-server OAuth](https://developers.google.com/identity/protocols/oauth2/web-server)
- [Gmail history](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.history/list)
- [Gmail messages](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list)
- [Google Workspace user-data policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy)
