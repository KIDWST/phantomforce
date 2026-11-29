# Native Gmail connection candidate — 2026-11-29

The workspace Inbox now has a native Gmail connection flow, cached message
reading and workspace triage. This milestone is part of the broader command hub:
all social networks, multiple mailboxes, explicit shared-account routing,
Outlook, separate analytics and more workspace features remain active work.

## Account and workspace boundaries

- The static callback is a relay to the exact opener. The authenticated opener
  completes a one-use PKCE/OIDC state tied to its current login, tenant, client,
  project, selected feature and authorization fence. No unauthenticated GET
  exchanges a code. Query material is cleared and cannot load third parties.
- A fresh owner/admin membership manages connections. Canonical encrypted ACLs
  govern reading, syncing and triage. Ordinary tenant membership, a billing flag
  or platform ownership alone does not grant mailbox access.
- Only a verified Google principal plus a bounded Gmail profile response binds
  the mailbox. This first slice supports one dedicated mailbox per workspace.
  Shared accounts need an explicit routing review; no other tenant identity or
  count is exposed in that response.
- Reconnect pins the existing Google subject and exact client/project identity.
  It preserves committed mail, triage and delegates through durable recovery.
  Local disconnect fences workers, purges that mailbox's cache and policy, and
  detaches its binding; it does not claim Google revoked the provider grant.
- Read-only Gmail never enables sending, creates email drafts, enters generic
  inbox storage, or persists private mail in browser storage. Authorized mail is
  composed into All activity in memory and clears when workspace/session changes.

## Private configuration and worker

- A dedicated 64-byte random master is protected with Windows DPAPI CurrentUser.
  It is loaded through private pipes and never written into `.env` or logs.
  Existing configuration/data requires its original key; corruption or a wrong
  user/key does not silently reset it. Explicit dedicated environment keys remain
  supported. The real server's protected key was initialized and reloaded; no
  provider client or mailbox grant was created by that operation.
- The owner-only app setup API returns client metadata and `secretConfigured`,
  never secrets. Client secrets are encrypted server-side. Blank preserves a
  secret only for the same exact app key/project/client ID. Environment-managed
  configuration is read-only. Every save checks a fresh platform-owner login.
- Coverage remains unknown until the operator accounts for all OAuth clients in
  each dedicated project. No provider grant is inferred from configuration.
  Runtime transitions pause and drain work, reject unsafe identity changes and
  advance monotonic empty-project fences before replacing the runtime.
- Automatic sync is unchecked by default. An encrypted stable approval identifies
  the approving workspace owner/admin; the worker rechecks that user's current
  role and exact approval/policy/resource epochs. It borrows no expiring human
  login and has no manage/send authority. Work runs in bounded batches, retaining
  encrypted provider continuation and promoting only complete staged snapshots.
- Controlled startup serializes launcher instances, proves writers quiescent,
  inventories known locks and performs same-handle NTFS recovery. Unknown/busy
  locks pause native Gmail while other PhantomForce APIs continue. There is no
  online age-based lock theft or automatic data/key reset.

## Verification and rollout

This document describes the candidate until a commit, deployment and source
doctor result are recorded below. Tests use disposable synthetic accounts,
provider responses and private directories; they do not send mail, import real
mail, authorize accounts or demonstrate live provider acceptance.

The Google Cloud OAuth client and actual workspace account grants remain absent.
Production connections must stay setup-required until the operator completes
the private app setup and each workspace's official authorization. YouTube native
purge adapters and activation remain separate work; the older optional reader
stays disabled.

## Operator setup after rollout

1. Use a dedicated Google Cloud project and enable the Gmail API. Account for
   every OAuth client in that project before confirming managed coverage.
2. Complete Google's audience, consent, scope and verification requirements for
   the intended users. This reader requests `openid`, `email` and
   `https://www.googleapis.com/auth/gmail.readonly`. Google classifies the latter
   as restricted; follow its applicable publishing and assessment requirements.
   See [Google's Gmail scope documentation](https://developers.google.com/workspace/gmail/api/auth/scopes).
3. Create a **Web application** OAuth client with the exact authorized redirect
   `https://app.phantomforce.online/app/google-mailbox-callback.html`.
   See [Google's web-server OAuth setup](https://developers.google.com/identity/protocols/oauth2/web-server).
4. In PhantomForce Connections, open the platform Google app setup as a platform
   owner. Enter project/client metadata and the secret into its password field.
   Keep credentials out of chat, process notes, screenshots and repository files.
5. Confirm coverage only after that review, save, and refresh the saved status.
   Configuration readiness is separate from a mailbox grant. Native maintenance
   attention must be resolved before authorizing or syncing.
6. Select the correct brand workspace, confirm the mailbox is dedicated to it,
   choose automatic sync only if wanted, and use Connect Gmail. Review Google's
   actual account and read permission. Other brands do not inherit this grant.
7. Finish the authenticated popup return, perform a bounded sync, and verify the
   real mailbox identity, committed coverage and current workspace. A partial
   stage is not a completed sync; an unavailable provider is not a zero count.
8. Use local disconnect to remove this workspace's mailbox data. The UI reports
   local cleanup separately from Google-side revocation; project-wide execution
   and shared-mailbox routing remain later milestones.

## Current evidence and limits

- Build `phantom-live-20261129-260`; the full release gate passed 84/84 checks.
  Existing Google foundation tests passed 989 checks. After final review, the
  native suite passed 709 checks and the UI fixtures passed 205 checks. Both
  PowerShell versions passed the 35 launcher and 46 lock-recovery checks. Final
  contracts/server build, 644 local change-memory checks and diff validation
  passed. The shared process vault retains the rollout/source receipt;
  synthetic fixtures are not account grants.
- The first cache is bounded to 1,000 messages and 8 MiB. A capacity failure
  preserves the committed snapshot and reports attention instead of dropping
  messages or claiming complete coverage. Paged long-term mailbox storage,
  multiple slots and explicit shared routing remain goal work.
- Plain-text previews, headers and labels are supported. HTML, attachment bytes
  and provider sending are outside this read connection.
- Removing the final app client for a project with a persisted private root
  requires a managed migration. The form cannot silently orphan that project's
  journal and make the next startup fail inventory. Same-project empty-registry
  client-ID correction remains supported; existing data is never deleted to make
  a configuration edit pass.
- Windows WMI inventory timed out during the actual machine checks. A narrowly
  verified core API replacement can use a private process identity receipt;
  explicit one-time legacy migration is separate from Google writer quiescence.
  Unknown writer inventory leaves native Google paused while the core API runs.
