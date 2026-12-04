# Selected organization and current authority

Organization Settings previously selected the first organization where a
person was an owner/admin, while workspace configuration used the selected
tenant. A person who managed multiple businesses could therefore see one
organization's people beside another organization's configuration. The
module cache and asynchronous handlers also survived sign-in/scope changes.

The panel now requires the unique exact `currentTenantId()` organization row.
It never falls back to another owned organization or guesses that a legacy
profile name denotes a database organization. Missing/ambiguous membership
shows an explicit access message without another organization's people.

## Independent capabilities

- **People:** requires the actual current database session and selected
  organization response. Only the selected owner/admin or explicit current
  database superadmin can mutate members/invitations. Members keep the
  server-permitted read-only people view. Unviewable invitation counts are
  unavailable rather than zero.
- **Workspace configuration:** requires an exact-tenant verified configuration
  response and `can_manage_configuration === true`, plus current local/native
  management authority. This preserves authorized legacy-owner profile and
  module-matrix editing without inventing database membership. Legacy/local
  preview sessions do not query or guess a database organization, and never
  acquire invitation/member controls from configuration capability.

The server's existing organization and workspace authority checks remain the
authority for every request. No backend capability, membership or invitation
semantics change. A created invitation is described as created, not delivered
email; no provider-send receipt is inferred.

## Scope, snapshots and private rendering

The module captures tenant, token, native session and complete current/stored
identity, including roles. Requests use captured business/session headers,
`no-store`, an owned abort controller and a ten-second deadline. Checks occur
before each send and after fetch/body awaits. Scope events abort requests and
clear private mounted DOM, data and pending loads. Current native 401/403 also
clears prior people/configuration instead of retaining names or forms.

Each rendered handler retains its exact scope, selected organization and data
epoch. Stale forms or confirmation callbacks cannot send under a new scope.
Mutations retain their target IDs and input body; preview/publish also retain
the original deep-cloned patch and configuration CAS version. A scope, role
or same-scope data reload during preview prevents publication. A preview can
never retarget its old patch to a newer version. Mutation controls are visibly
disabled or temporarily unavailable while the snapshot is pending, and only
the still-current context may display success or reload. Required owner
recovery-module access remains protected.

## Verification and limits

- `node scripts/test-organization-scope.mjs` executes the actual module and
  handlers with a bounded DOM fixture and synthetic native identity/fetches.
- `node scripts/test-organization-scope-browser.mjs` executes the actual
  organization, store and native organization client in a fresh hidden Chrome
  profile, with the actual styles and Settings panel wrapper. It owns a random
  loopback server with synthetic `/health` and API responses; it never uses
  admin-static-server, native recovery, a database, providers or real addresses.
- `node scripts/test-organization-settings.mjs` retains prior UI boundaries.

Cases include selected B with owner A first, missing/duplicate selection,
same-org new login/role changes, A→B→A, late bodies, stale invitation forms,
held preview, immutable CAS version, current denial, member read-only state,
legacy verified configuration and busy controls. Desktop/mobile artifacts are
under `tmp/organization-scope-browser/`.

This is a frontend correctness/authority-continuation fix. It does not claim
real owner activation, membership inventory, invitation delivery, consent,
or provider execution, and performs no format/data migration.
