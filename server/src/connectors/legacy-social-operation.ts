/** Server-only per-request admission. A serialized actor or a browser role is
 * not an operation context. Every provider step and durable commit reloads the
 * current login and exact workspace role through admit(). */
import { createLegacySocialAuthority, LegacySocialActorSchema, LegacySocialAuthorityError, type LegacySocialActor, type LegacySocialAuthority, type LegacySocialAuthorityLease } from "./legacy-social-authority.js";

export type LegacySocialOperation = Readonly<{ actor: Readonly<LegacySocialActor>; admit: () => Promise<void>; assertCurrent: () => void }>;
const contexts = new WeakMap<object, { actor: LegacySocialActor; assertCurrent: () => void }>();
export function createLegacySocialOperation(input: LegacySocialActor, authority: LegacySocialAuthority = createLegacySocialAuthority()): LegacySocialOperation {
  const actor = Object.freeze(LegacySocialActorSchema.parse(input)); let lease: LegacySocialAuthorityLease | null = null;
  function assertCurrent() { if (!lease) throw new LegacySocialAuthorityError(); authority.assertCurrent(lease,actor,"manage"); }
  const operation = Object.freeze({ actor, async admit() { lease = await authority.requireCurrent(actor,"manage"); assertCurrent(); }, assertCurrent });
  contexts.set(operation,{actor,assertCurrent}); return operation;
}
export function assertLegacySocialOperation(operation: LegacySocialOperation, tenantId: string) {
  const found = operation && contexts.get(operation); if (!found || found.actor.tenantId !== tenantId) throw new LegacySocialAuthorityError();
  found.assertCurrent();
}
export function legacySocialAuthorizedFetcher(operation: LegacySocialOperation, fetcher: typeof fetch): typeof fetch {
  return async (input, init) => { await operation.admit(); assertLegacySocialOperation(operation,operation.actor.tenantId);
    const response = await fetcher(input,init);
    try { await operation.admit(); assertLegacySocialOperation(operation,operation.actor.tenantId); return response; }
    catch(error) { try { void response.body?.cancel().catch(()=>undefined); } catch {} throw error; } };
}
