/** Internal native-registry permits. No serialized value is authority. Forward
 * leases are journaled before issuance; cleanup claims are irreversible exact-
 * incarnation deletion authority and deliberately operate outside project gates. */
import { createHash } from "node:crypto";
import { resolve, isAbsolute } from "node:path";
import { z } from "zod";
import { GoogleGrantBindingSchema, GoogleGrantIdentitySchema, googleGrantBindingId, type GoogleGrantBinding } from "./google-grant-vault.js";
import { issueGoogleGrantCapability, assertGoogleGrantCapability, type GoogleProjectGate } from "./google-grant-lifecycle-gate.js";

const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), digest = z.string().regex(/^[a-f0-9]{64}$/u);
const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), tenant = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u);
const path = z.string().min(1).max(4096).refine(value => isAbsolute(value) && !/[\u0000-\u001f\u007f]/u.test(value));
const mailbox = z.object({ tenantId: tenant, connectionId: z.string().regex(/^ggb_[a-f0-9]{40}$/u), principalId: GoogleGrantIdentitySchema.shape.principal.shape.subject,
  mailboxEmail: z.string().max(254).regex(/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/u),
  revision: z.string().min(1).max(180).regex(/^[^\s\u0000-\u001f\u007f]+$/u) }).strict();
export const NativeGmailRegistryProviderFieldsSchema = z.discriminatedUnion("component", [
  z.object({ component: z.literal("active"), binding: GoogleGrantBindingSchema, mailbox }).strict(),
  z.object({ component: z.literal("attempt"), expectedPrincipal: GoogleGrantIdentitySchema.shape.principal.nullable(), authorizationId: opaque.optional(),
    candidate: z.object({ binding: GoogleGrantBindingSchema, mailbox }).strict().nullable() }).strict(),
]);
export type NativeGmailRegistryProviderFields = z.infer<typeof NativeGmailRegistryProviderFieldsSchema>;
const youtubeBinding = z.object({ tenantId: tenant, connectionId: z.string().regex(/^ggb_[a-f0-9]{40}$/u), principalId: GoogleGrantIdentitySchema.shape.principal.shape.subject,
  channelId: z.string().regex(/^UC[A-Za-z0-9_-]{22}$/u), revision: z.string().min(1).max(180).regex(/^[^\s\u0000-\u001f\u007f]+$/u) }).strict();
export const NativeYouTubeRegistryProviderFieldsSchema = z.discriminatedUnion("component", [
  z.object({ component: z.literal("active"), binding: GoogleGrantBindingSchema, youtube: youtubeBinding }).strict(),
  z.object({ component: z.literal("attempt"), expectedPrincipal: GoogleGrantIdentitySchema.shape.principal.nullable(), expectedChannelId: youtubeBinding.shape.channelId.nullable(), authorizationId: opaque.optional(),
    candidate: z.object({ binding: GoogleGrantBindingSchema, youtube: youtubeBinding }).strict().nullable() }).strict(),
]);
export type NativeYouTubeRegistryProviderFields = z.infer<typeof NativeYouTubeRegistryProviderFieldsSchema>;
export const NativeGoogleRegistryProviderFieldsSchema = z.union([NativeGmailRegistryProviderFieldsSchema, NativeYouTubeRegistryProviderFieldsSchema]);
export type NativeGoogleRegistryProviderFields = z.infer<typeof NativeGoogleRegistryProviderFieldsSchema>;
const instanceBase = z.object({ projectId: GoogleGrantIdentitySchema.shape.projectId,
  tenantId: tenant, slotDigest: digest, component: z.enum(["active", "attempt"]), instanceId: opaque, payloadDigest: digest, bindingFingerprint: digest });
// Omission is the original single-mailbox locator, not an alias for a record.
// Migrating the coordination journal must not relabel an already issued permit.
export const NativeGoogleRegistryInstanceSchema = z.discriminatedUnion("kind", [instanceBase.extend({ kind: z.literal("gmail"), recordId: opaque.optional() }).strict(),
  instanceBase.extend({ kind: z.literal("youtube"), recordId: opaque }).strict()]);
export type NativeGoogleRegistryInstance = z.infer<typeof NativeGoogleRegistryInstanceSchema>;
export type NativeGmailRegistryInstance = Extract<NativeGoogleRegistryInstance, { kind: "gmail" }>;
export type NativeYouTubeRegistryInstance = Extract<NativeGoogleRegistryInstance, { kind: "youtube" }>;
export const NATIVE_REGISTRY_FORWARD_TTL_MS = 5000;
export const NATIVE_REGISTRY_CLEANUP_TTL_MS = 5000;
export const NATIVE_REGISTRY_RETENTION_MS = 86400_000;
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value !== null && typeof value === "object"
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])])) : value;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
function denied(): never { throw Object.assign(new Error("A current exact native Google registry permit is required."), { code: "GOOGLE_NATIVE_REGISTRY_PERMIT", statusCode: 409 }); }
function checked<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> { const result = schema.safeParse(input); if (!result.success) denied(); return result.data; }
export const nativeGoogleSlotDigest = (tenantId: string) => hash(["native-gmail-slot-tenant-v1", checked(tenant, tenantId)]);
export const nativeYouTubeSlotDigest = (tenantId: string) => hash(["native-youtube-slot-tenant-v1", checked(tenant, tenantId)]);
export function nativeGoogleRegistryComponentKey(input: NativeGoogleRegistryInstance) { const instance = checked(NativeGoogleRegistryInstanceSchema, input); return JSON.stringify([instance.kind, instance.tenantId, instance.recordId ?? null, instance.component]); }
const slotDigestFor = (instance: NativeGoogleRegistryInstance) => instance.kind === "gmail" ? nativeGoogleSlotDigest(instance.tenantId) : nativeYouTubeSlotDigest(instance.tenantId);
export const nativeGoogleBindingFingerprint = (binding: GoogleGrantBinding) => hash(checked(GoogleGrantBindingSchema, binding));
/** Exact immutable provider projections. Ordinary phase/status/job changes are
 * excluded, while all Google-derived principal/mailbox/binding fields are bound. */
export function nativeGmailRegistryActiveFields(value: { binding: GoogleGrantBinding; mailbox: z.infer<typeof mailbox> }): NativeGmailRegistryProviderFields {
  return checked(NativeGmailRegistryProviderFieldsSchema, { component: "active", binding: value.binding, mailbox: value.mailbox });
}
export function nativeGmailRegistryAttemptFields(value: { expectedPrincipal: z.infer<typeof GoogleGrantIdentitySchema.shape.principal> | null; authorizationId?: string; candidate: { binding: GoogleGrantBinding; mailbox: z.infer<typeof mailbox> } | null }): NativeGmailRegistryProviderFields {
  return checked(NativeGmailRegistryProviderFieldsSchema, { component: "attempt", expectedPrincipal: value.expectedPrincipal,
    ...(value.authorizationId === undefined ? {} : { authorizationId: value.authorizationId }), candidate: value.candidate ? { binding: value.candidate.binding, mailbox: value.candidate.mailbox } : null });
}
export const nativeGoogleRegistryPayloadDigest = (fields: NativeGoogleRegistryProviderFields) => hash(checked(NativeGoogleRegistryProviderFieldsSchema, fields));
export const nativeGmailRegistryBindingFingerprint = (fields: NativeGmailRegistryProviderFields, binding: GoogleGrantBinding | null) => binding
  ? nativeGoogleBindingFingerprint(binding) : hash(["unbound-native-gmail-registry", checked(NativeGmailRegistryProviderFieldsSchema, fields)]);
export function assertNativeGmailRegistryProviderBinding(bindingInput: GoogleGrantBinding, raw: NativeGmailRegistryProviderFields) {
  const binding = checked(GoogleGrantBindingSchema, bindingInput), fields = checked(NativeGmailRegistryProviderFieldsSchema, raw);
  if (binding.resourceType !== "gmail_mailbox") denied();
  const selected = fields.component === "active" ? fields : fields.candidate;
  if (selected && (nativeGoogleBindingFingerprint(selected.binding) !== nativeGoogleBindingFingerprint(binding) || selected.mailbox.tenantId !== binding.tenantId
    || selected.mailbox.principalId !== binding.identity.principal.subject || selected.mailbox.connectionId !== googleGrantBindingId(binding))) denied();
  if (fields.component === "attempt" && (fields.expectedPrincipal && hash(fields.expectedPrincipal) !== hash(binding.identity.principal)
    || fields.authorizationId !== (binding.identity.authorizationContext?.kind === "gmail_mailbox" ? binding.identity.authorizationContext.authorizationId : undefined)
    || !fields.expectedPrincipal && !fields.candidate)) denied();
  return fields;
}
export function nativeYouTubeRegistryActiveFields(value: { binding: GoogleGrantBinding; youtube: z.infer<typeof youtubeBinding> }): NativeYouTubeRegistryProviderFields {
  return checked(NativeYouTubeRegistryProviderFieldsSchema, { component: "active", binding: value.binding, youtube: value.youtube });
}
export function nativeYouTubeRegistryAttemptFields(value: { expectedPrincipal: z.infer<typeof GoogleGrantIdentitySchema.shape.principal> | null; expectedChannelId: string | null; authorizationId?: string; candidate: { binding: GoogleGrantBinding; youtube: z.infer<typeof youtubeBinding> } | null }): NativeYouTubeRegistryProviderFields {
  return checked(NativeYouTubeRegistryProviderFieldsSchema, { component: "attempt", expectedPrincipal: value.expectedPrincipal, expectedChannelId: value.expectedChannelId,
    ...(value.authorizationId === undefined ? {} : { authorizationId: value.authorizationId }), candidate: value.candidate ? { binding: value.candidate.binding, youtube: value.candidate.youtube } : null });
}
export const nativeYouTubeRegistryBindingFingerprint = (fields: NativeYouTubeRegistryProviderFields, binding: GoogleGrantBinding | null) => binding
  ? nativeGoogleBindingFingerprint(binding) : hash(["unbound-native-youtube-registry", checked(NativeYouTubeRegistryProviderFieldsSchema, fields)]);
export function assertNativeYouTubeRegistryProviderBinding(bindingInput: GoogleGrantBinding, raw: NativeYouTubeRegistryProviderFields) {
  const binding = checked(GoogleGrantBindingSchema, bindingInput), fields = checked(NativeYouTubeRegistryProviderFieldsSchema, raw);
  if (binding.resourceType !== "youtube_channel" || binding.identity.authorizationContext?.kind !== "youtube_channel" || binding.resourceId !== binding.identity.authorizationContext.channelId) denied();
  const selected = fields.component === "active" ? fields : fields.candidate;
  if (selected && (nativeGoogleBindingFingerprint(selected.binding) !== nativeGoogleBindingFingerprint(binding) || selected.youtube.tenantId !== binding.tenantId
    || selected.youtube.principalId !== binding.identity.principal.subject || selected.youtube.channelId !== binding.resourceId || selected.youtube.connectionId !== googleGrantBindingId(binding))) denied();
  if (fields.component === "attempt" && (fields.expectedPrincipal && hash(fields.expectedPrincipal) !== hash(binding.identity.principal)
    || fields.expectedChannelId !== null && fields.expectedChannelId !== binding.resourceId || fields.authorizationId !== binding.identity.authorizationContext.authorizationId
    || !fields.expectedPrincipal && !fields.candidate)) denied();
  return fields;
}

export const NativeYouTubePublicationSnapshotSchema = z.object({ acceptanceId: opaque, recordId: opaque, authorizationAttemptVersion: integer.positive(), credentialRevision: integer.positive(), bindingRevision: integer.positive(),
  groupEpoch: integer, actorId: GoogleGrantIdentitySchema.shape.projectId, sessionHash: digest, verifiedAt: integer, preparedAt: integer, accessExpiresAt: integer, leaseExpiresAt: integer }).strict();
export const NativeGoogleRegistryForwardScopeSchema = z.object({ projectId: GoogleGrantIdentitySchema.shape.projectId, gateRoot: path, storageRoot: path,
  groupId: z.string().regex(/^ggr_[a-f0-9]{64}$/u), groupEpoch: integer, registryEpoch: integer,
  leaseId: opaque, writeLeaseExpiresAt: integer, expectedSlotRevision: integer, instance: NativeGoogleRegistryInstanceSchema, purpose: z.enum(["write", "adopt"]).default("write"), youtubePublication: NativeYouTubePublicationSnapshotSchema.nullable().optional() }).strict();
export type NativeGoogleRegistryForwardScope = z.infer<typeof NativeGoogleRegistryForwardScopeSchema>;
export type NativeGoogleRegistryStoreExpected = Pick<NativeGoogleRegistryForwardScope, "projectId" | "gateRoot" | "storageRoot" | "expectedSlotRevision" | "instance" | "purpose">;
declare const forwardBrand: unique symbol; declare const publicationBrand: unique symbol; declare const writeReceiptBrand: unique symbol;
export type NativeGoogleRegistryForwardPermit = { readonly [forwardBrand]: true };
export type NativeGoogleRegistryPublication = { readonly [publicationBrand]: true };
export type NativeGoogleRegistryWriteReceipt = { readonly [writeReceiptBrand]: true };
type ForwardState = { scope: NativeGoogleRegistryForwardScope; now: () => number; consumed: boolean; active: boolean; monotonicDeadline: number };
const forwards = new WeakMap<object, ForwardState>(), publications = new WeakMap<object, ForwardState>();
const outstandingForwards = new Map<string, ForwardState>();
const forwardKey = (root: string, instanceId: string) => JSON.stringify([resolve(root), instanceId]);
function discardExpiredForwards() { for (const [key, state] of outstandingForwards) if (!state.active || performance.now() >= state.monotonicDeadline) outstandingForwards.delete(key); }
export function assertNativeGoogleRegistryForwardQuiescent(storageRoot: string, instanceId?: string) {
  discardExpiredForwards();
  for (const state of outstandingForwards.values()) if (state.scope.storageRoot === resolve(storageRoot) && (instanceId === undefined || state.scope.instance.instanceId === instanceId)) denied();
}
const writes = new WeakMap<object, { scope: NativeGoogleRegistryForwardScope; slotRevision: number; publishedAt: number }>();
function exactTime(clock: () => number) { const value = clock(); if (!Number.isSafeInteger(value) || value < 1) denied(); return value; }
function forwardScope(input: NativeGoogleRegistryForwardScope) {
  const scope = checked(NativeGoogleRegistryForwardScopeSchema, input);
  scope.gateRoot = resolve(scope.gateRoot); scope.storageRoot = resolve(scope.storageRoot);
  if (scope.instance.projectId !== scope.projectId || slotDigestFor(scope.instance) !== scope.instance.slotDigest) denied(); return scope;
}
function issuedUnderGate(gate: GoogleProjectGate, scope: Pick<NativeGoogleRegistryForwardScope, "groupId" | "groupEpoch" | "instance" | "storageRoot" | "gateRoot" | "projectId">) {
  const cap = issueGoogleGrantCapability(gate, { groupId: scope.groupId, epoch: scope.groupEpoch, operation: "status", resourceId: scope.instance.instanceId, storageRoot: scope.storageRoot });
  assertGoogleGrantCapability(cap, { projectId: scope.projectId, gateRoot: scope.gateRoot, groupId: scope.groupId, epoch: scope.groupEpoch, operation: "status", resourceId: scope.instance.instanceId, storageRoot: scope.storageRoot });
}
export function issueNativeGoogleRegistryForwardPermit(gate: GoogleProjectGate, input: NativeGoogleRegistryForwardScope, clock: () => number = Date.now): NativeGoogleRegistryForwardPermit {
  const scope = forwardScope(input), at = exactTime(clock); issuedUnderGate(gate, scope);
  if (scope.writeLeaseExpiresAt <= at || scope.writeLeaseExpiresAt > at + NATIVE_REGISTRY_FORWARD_TTL_MS) denied();
  const publication = scope.youtubePublication;
  if (publication && (scope.instance.kind !== "youtube" || scope.instance.component !== "active" || publication.recordId !== scope.instance.recordId || publication.groupEpoch !== scope.groupEpoch
    || publication.verifiedAt > publication.preparedAt || publication.preparedAt > at || publication.leaseExpiresAt !== scope.writeLeaseExpiresAt || publication.accessExpiresAt < publication.leaseExpiresAt
    || publication.verifiedAt + 300_000 < publication.leaseExpiresAt)) denied();
  discardExpiredForwards(); if (outstandingForwards.size >= 1024 || outstandingForwards.has(forwardKey(scope.storageRoot, scope.instance.instanceId))) denied();
  const permit = Object.freeze({}) as NativeGoogleRegistryForwardPermit, state = { scope, now: clock, consumed: false, active: true, monotonicDeadline: performance.now() + scope.writeLeaseExpiresAt - at };
  forwards.set(permit, state); outstandingForwards.set(forwardKey(scope.storageRoot, scope.instance.instanceId), state); return permit;
}
function forwardMatches(state: ForwardState | undefined, expected: NativeGoogleRegistryStoreExpected) {
  if (!state?.active || performance.now() >= state.monotonicDeadline || exactTime(state.now) >= state.scope.writeLeaseExpiresAt) denied();
  const publication = state.scope.youtubePublication, at = exactTime(state.now);
  if (publication && (at < publication.preparedAt || at < publication.verifiedAt || at >= publication.leaseExpiresAt || at >= publication.accessExpiresAt || at > publication.verifiedAt + 300_000)) denied();
  const wanted = { ...expected, gateRoot: resolve(expected.gateRoot), storageRoot: resolve(expected.storageRoot) };
  for (const key of ["projectId", "gateRoot", "storageRoot", "expectedSlotRevision", "instance", "purpose"] as const) if (hash(wanted[key]) !== hash(state.scope[key])) denied(); return state;
}
export function consumeNativeGoogleRegistryForwardPermit(permit: unknown, expected: NativeGoogleRegistryStoreExpected): NativeGoogleRegistryPublication {
  const state = forwardMatches(permit && typeof permit === "object" ? forwards.get(permit) : undefined, expected); if (state.consumed) denied(); state.consumed = true;
  const publication = Object.freeze({}) as NativeGoogleRegistryPublication; publications.set(publication, state); return publication;
}
export function assertNativeGoogleRegistryPublication(publication: unknown, expected: NativeGoogleRegistryStoreExpected) {
  forwardMatches(publication && typeof publication === "object" ? publications.get(publication) : undefined, expected);
}
export function closeNativeGoogleRegistryPublication(publication: unknown) { if (publication && typeof publication === "object") { const state = publications.get(publication); if (state) { state.active = false; outstandingForwards.delete(forwardKey(state.scope.storageRoot, state.scope.instance.instanceId)); } } }
export function completeNativeGoogleRegistryPublication(publication: unknown, expected: NativeGoogleRegistryStoreExpected, slotRevision: number): NativeGoogleRegistryWriteReceipt {
  const state = forwardMatches(publication && typeof publication === "object" ? publications.get(publication) : undefined, expected);
  if (slotRevision !== state.scope.expectedSlotRevision + 1) denied(); state.active = false; outstandingForwards.delete(forwardKey(state.scope.storageRoot, state.scope.instance.instanceId));
  const receipt = Object.freeze({}) as NativeGoogleRegistryWriteReceipt; writes.set(receipt, { scope: structuredClone(state.scope), slotRevision, publishedAt: exactTime(state.now) }); return receipt;
}
export function inspectNativeGoogleRegistryWriteReceipt(receipt: unknown) {
  const value = receipt && typeof receipt === "object" ? writes.get(receipt) : undefined; if (!value) denied(); return structuredClone(value);
}

export const NativeGoogleRegistryCleanupScopeSchema = z.object({ projectId: GoogleGrantIdentitySchema.shape.projectId, gateRoot: path, storageRoot: path,
  groupId: z.string().regex(/^ggr_[a-f0-9]{64}$/u), groupEpoch: integer, registryEpoch: integer, claimId: opaque,
  instance: NativeGoogleRegistryInstanceSchema, notBefore: integer, expiresAt: integer }).strict();
export type NativeGoogleRegistryCleanupScope = z.infer<typeof NativeGoogleRegistryCleanupScopeSchema>;
declare const cleanupBrand: unique symbol; declare const cleanupReceiptBrand: unique symbol;
export type NativeGoogleRegistryCleanupCapability = { readonly [cleanupBrand]: true };
export type NativeGoogleRegistryCleanupReceipt = { readonly [cleanupReceiptBrand]: true };
export type NativeGoogleRegistryCleanupClaim = { scope: NativeGoogleRegistryCleanupScope; capability: NativeGoogleRegistryCleanupCapability };
type CleanupState = { scope: NativeGoogleRegistryCleanupScope; now: () => number; active: boolean; monotonicDeadline: number };
const cleanups = new WeakMap<object, CleanupState>(), cleaned = new WeakMap<object, { scope: NativeGoogleRegistryCleanupScope; outcome: "cleared" | "absent"; slotRevision: number; cleanedAt: number }>();
export function issueNativeGoogleRegistryCleanupClaim(gate: GoogleProjectGate, input: NativeGoogleRegistryCleanupScope, clock: () => number = Date.now): NativeGoogleRegistryCleanupClaim {
  const scope = checked(NativeGoogleRegistryCleanupScopeSchema, input), at = exactTime(clock); scope.gateRoot = resolve(scope.gateRoot); scope.storageRoot = resolve(scope.storageRoot); issuedUnderGate(gate, scope);
  if (scope.instance.projectId !== scope.projectId || slotDigestFor(scope.instance) !== scope.instance.slotDigest || scope.expiresAt <= at || scope.expiresAt > at + NATIVE_REGISTRY_CLEANUP_TTL_MS) denied();
  assertNativeGoogleRegistryForwardQuiescent(scope.storageRoot, scope.instance.instanceId);
  const capability = Object.freeze({}) as NativeGoogleRegistryCleanupCapability; cleanups.set(capability, { scope, now: clock, active: true, monotonicDeadline: performance.now() + scope.expiresAt - at }); return { scope: structuredClone(scope), capability };
}
export function assertNativeGoogleRegistryCleanup(capability: unknown, expected: Pick<NativeGoogleRegistryCleanupScope, "projectId" | "gateRoot" | "storageRoot" | "instance" | "claimId" | "registryEpoch">) {
  const state = capability && typeof capability === "object" ? cleanups.get(capability) : undefined;
  if (!state?.active || performance.now() >= state.monotonicDeadline || exactTime(state.now) >= state.scope.expiresAt) denied();
  for (const key of ["projectId", "gateRoot", "storageRoot", "instance", "claimId", "registryEpoch"] as const) {
    const wanted = key === "gateRoot" || key === "storageRoot" ? resolve(expected[key]) : expected[key]; if (hash(wanted) !== hash(state.scope[key])) denied();
  } return structuredClone(state.scope);
}
export function completeNativeGoogleRegistryCleanup(capability: unknown, expected: Parameters<typeof assertNativeGoogleRegistryCleanup>[1], input: { outcome: "cleared" | "absent"; slotRevision: number }): NativeGoogleRegistryCleanupReceipt {
  const scope = assertNativeGoogleRegistryCleanup(capability, expected), state = cleanups.get(capability as object)!, fields = checked(z.object({ outcome: z.enum(["cleared", "absent"]), slotRevision: integer }).strict(), input), at = exactTime(state.now);
  if (fields.outcome === "absent" && at < scope.notBefore) denied(); assertNativeGoogleRegistryForwardQuiescent(scope.storageRoot, scope.instance.instanceId); state.active = false;
  const receipt = Object.freeze({}) as NativeGoogleRegistryCleanupReceipt; cleaned.set(receipt, { scope, ...fields, cleanedAt: at }); return receipt;
}
export function closeNativeGoogleRegistryCleanup(capability: unknown) { if (capability && typeof capability === "object") { const state = cleanups.get(capability); if (state) state.active = false; } }
export function inspectNativeGoogleRegistryCleanupReceipt(receipt: unknown) { const value = receipt && typeof receipt === "object" ? cleaned.get(receipt) : undefined; if (!value) denied(); return structuredClone(value); }

export const NativeGoogleRegistryCoverageScopeSchema = z.object({ projectId: GoogleGrantIdentitySchema.shape.projectId, gateRoot: path, storageRoot: path,
  registryEpoch: integer, coverageRevision: integer, claimId: opaque, notBefore: integer, expiresAt: integer, namespace: z.enum(["all", "gmail", "youtube"]).default("all") }).strict();
export type NativeGoogleRegistryCoverageScope = z.infer<typeof NativeGoogleRegistryCoverageScopeSchema>;
declare const coverageBrand: unique symbol; declare const coverageReceiptBrand: unique symbol;
export type NativeGoogleRegistryCoverageCapability = { readonly [coverageBrand]: true };
export type NativeGoogleRegistryCoverageReceipt = { readonly [coverageReceiptBrand]: true };
export type NativeGoogleRegistryCoverageClaim = { scope: NativeGoogleRegistryCoverageScope; capability: NativeGoogleRegistryCoverageCapability };
const coverageClaims = new WeakMap<object, { scope: NativeGoogleRegistryCoverageScope; now: () => number; active: boolean; monotonicDeadline: number; parent?: object; children?: Map<string, NativeGoogleRegistryCoverageCapability> }>();
const coverageReceipts = new WeakMap<object, { scope: NativeGoogleRegistryCoverageScope; instances: NativeGoogleRegistryInstance[]; committedMainInstances: NativeGoogleRegistryInstance[]; complete: boolean; unavailable: number; observedAt: number; parent?: object }>();
export function issueNativeGoogleRegistryCoverageClaim(gate: GoogleProjectGate, input: z.input<typeof NativeGoogleRegistryCoverageScopeSchema>, clock: () => number = Date.now): NativeGoogleRegistryCoverageClaim {
  const scope = checked(NativeGoogleRegistryCoverageScopeSchema, input); scope.gateRoot = resolve(scope.gateRoot); scope.storageRoot = resolve(scope.storageRoot); const at = exactTime(clock);
  const cap = issueGoogleGrantCapability(gate, { groupId: "native-registry-coverage", epoch: scope.registryEpoch, operation: "status", resourceId: scope.claimId, storageRoot: scope.storageRoot });
  assertGoogleGrantCapability(cap, { projectId: scope.projectId, gateRoot: scope.gateRoot, groupId: "native-registry-coverage", epoch: scope.registryEpoch, operation: "status", resourceId: scope.claimId, storageRoot: scope.storageRoot });
  if (scope.namespace !== "all" || scope.notBefore > at || scope.expiresAt <= at || scope.expiresAt > at + NATIVE_REGISTRY_CLEANUP_TTL_MS) denied();
  assertNativeGoogleRegistryForwardQuiescent(scope.storageRoot);
  const capability = Object.freeze({}) as NativeGoogleRegistryCoverageCapability; coverageClaims.set(capability, { scope, now: clock, active: true, monotonicDeadline: performance.now() + scope.expiresAt - at }); return { scope: structuredClone(scope), capability };
}
export function assertNativeGoogleRegistryCoverage(capability: unknown, expected: NativeGoogleRegistryCoverageScope) {
  const state = capability && typeof capability === "object" ? coverageClaims.get(capability) : undefined;
  if (!state?.active || state.parent && !coverageClaims.get(state.parent)?.active || performance.now() >= state.monotonicDeadline || exactTime(state.now) >= state.scope.expiresAt || hash(checked(NativeGoogleRegistryCoverageScopeSchema, expected)) !== hash(state.scope)) denied(); return structuredClone(state.scope);
}
export function deriveNativeGoogleRegistryCoverageClaim(parent: NativeGoogleRegistryCoverageClaim, namespace: "gmail" | "youtube"): NativeGoogleRegistryCoverageClaim {
  const scope = assertNativeGoogleRegistryCoverage(parent.capability, parent.scope), state = coverageClaims.get(parent.capability)!;
  if (scope.namespace !== "all" || !["gmail", "youtube"].includes(namespace)) denied(); state.children ||= new Map(); if (state.children.has(namespace)) denied();
  const capability = Object.freeze({}) as NativeGoogleRegistryCoverageCapability, childScope = { ...scope, namespace };
  coverageClaims.set(capability, { ...state, scope: childScope, parent: parent.capability, children: undefined }); state.children.set(namespace, capability);
  return { scope: structuredClone(childScope), capability };
}
export function completeNativeGoogleRegistryCoverage(capability: unknown, expected: NativeGoogleRegistryCoverageScope, input: { instances: NativeGoogleRegistryInstance[]; committedMainInstances?: NativeGoogleRegistryInstance[]; complete: boolean; unavailable: number }): NativeGoogleRegistryCoverageReceipt {
  const scope = assertNativeGoogleRegistryCoverage(capability, expected), state = coverageClaims.get(capability as object)!, fields = checked(z.object({ instances: z.array(NativeGoogleRegistryInstanceSchema).max(1024),
    committedMainInstances: z.array(NativeGoogleRegistryInstanceSchema).max(1024).default([]), complete: z.boolean(), unavailable: integer }).strict(), input);
  if (scope.namespace === "all" || !state.parent || !coverageClaims.get(state.parent)?.active || fields.instances.some(instance => instance.projectId !== scope.projectId || instance.kind !== scope.namespace)
    || fields.committedMainInstances.some(instance => !fields.instances.some(row => hash(row) === hash(instance)))) denied(); state.active = false;
  const receipt = Object.freeze({}) as NativeGoogleRegistryCoverageReceipt; coverageReceipts.set(receipt, { scope, ...fields, observedAt: exactTime(state.now), parent: state.parent }); return receipt;
}
export function combineNativeGoogleRegistryCoverageReceipts(parent: NativeGoogleRegistryCoverageClaim, input: { gmail: NativeGoogleRegistryCoverageReceipt; youtube: NativeGoogleRegistryCoverageReceipt }): NativeGoogleRegistryCoverageReceipt {
  const scope = assertNativeGoogleRegistryCoverage(parent.capability, parent.scope), state = coverageClaims.get(parent.capability)!;
  if (scope.namespace !== "all") denied(); const values = [coverageReceipts.get(input.gmail), coverageReceipts.get(input.youtube)];
  for (const [index, namespace] of ["gmail", "youtube"].entries()) {
    const value = values[index]; if (!value || value.parent !== parent.capability || value.scope.namespace !== namespace || hash({ ...value.scope, namespace: "all" }) !== hash(scope)) denied();
  }
  const instances = values.flatMap(value => value!.instances), committedMainInstances = values.flatMap(value => value!.committedMainInstances);
  if (instances.length > 1024 || new Set(instances.map(row => row.instanceId)).size !== instances.length) denied(); state.active = false;
  const receipt = Object.freeze({}) as NativeGoogleRegistryCoverageReceipt; coverageReceipts.set(receipt, { scope, instances, committedMainInstances,
    complete: values.every(value => value!.complete), unavailable: values.reduce((sum, value) => sum + value!.unavailable, 0), observedAt: exactTime(state.now) }); return receipt;
}
export function inspectNativeGoogleRegistryCoverageReceipt(receipt: unknown) { const value = receipt && typeof receipt === "object" ? coverageReceipts.get(receipt) : undefined; if (!value) denied(); const { parent: _parent, ...visible } = value; return structuredClone(visible); }
const usedCoverageFailures = new WeakSet<object>();
function coverageFailureKey(evidence: unknown): object {
  if (!evidence || typeof evidence !== "object") denied();
  if (coverageReceipts.has(evidence)) return evidence;
  const capability = (evidence as { capability?: unknown }).capability;
  if (capability && typeof capability === "object" && coverageClaims.has(capability)) return capability; return denied();
}
/** Expired/closed evidence can only invalidate the matching old coverage CAS;
 * it can never authorize a read, adoption, deletion or forward publication. */
export function inspectNativeGoogleRegistryCoverageFailureEvidence(evidence: unknown) {
  const key = coverageFailureKey(evidence); if (usedCoverageFailures.has(key)) denied();
  return structuredClone(coverageReceipts.get(key)?.scope || coverageClaims.get(key)!.scope);
}
export function consumeNativeGoogleRegistryCoverageFailureEvidence(evidence: unknown) { const key = coverageFailureKey(evidence); if (usedCoverageFailures.has(key)) denied(); usedCoverageFailures.add(key); }
export function closeNativeGoogleRegistryCoverage(capability: unknown) { if (capability && typeof capability === "object") { const state = coverageClaims.get(capability); if (state) state.active = false; } }

declare const observationBrand: unique symbol;
export type NativeGoogleRegistryLegacyObservation = { readonly [observationBrand]: true };
const legacyObservationSchema = z.object({ tenantId: tenant, recordId: opaque.optional(), slotRevision: integer, providerFields: NativeGmailRegistryProviderFieldsSchema, binding: GoogleGrantBindingSchema.nullable() }).strict();
const legacyObservations = new WeakMap<object, { scope: NativeGoogleRegistryCoverageScope; value: z.infer<typeof legacyObservationSchema>; now: () => number; monotonicDeadline: number }>();
/** Called only by the typed store after committed-main authentication. Pending
 * bytes and filename-only guesses can never mint this observation. */
export function issueNativeGoogleRegistryLegacyObservation(capability: unknown, expected: NativeGoogleRegistryCoverageScope, input: z.infer<typeof legacyObservationSchema>): NativeGoogleRegistryLegacyObservation {
  const scope = assertNativeGoogleRegistryCoverage(capability, expected), state = coverageClaims.get(capability as object)!, value = checked(legacyObservationSchema, input);
  if (scope.namespace !== "gmail" || !state.parent || !coverageClaims.get(state.parent)?.active || value.binding && (value.binding.tenantId !== value.tenantId || value.binding.identity.projectId !== scope.projectId)) denied();
  const observation = Object.freeze({}) as NativeGoogleRegistryLegacyObservation;
  legacyObservations.set(observation, { scope, value, now: state.now, monotonicDeadline: state.monotonicDeadline }); return observation;
}
export function inspectNativeGoogleRegistryLegacyObservation(observation: unknown) {
  const current = observation && typeof observation === "object" ? legacyObservations.get(observation) : undefined;
  if (!current || performance.now() >= current.monotonicDeadline || exactTime(current.now) >= current.scope.expiresAt) denied(); return structuredClone({ scope: current.scope, value: current.value });
}
const youtubeLegacyObservationSchema = z.object({ tenantId: tenant, recordId: opaque, slotRevision: integer, providerFields: NativeYouTubeRegistryProviderFieldsSchema, binding: GoogleGrantBindingSchema.nullable() }).strict();
export type NativeYouTubeRegistryLegacyObservation = { readonly [observationBrand]: true };
const youtubeLegacyObservations = new WeakMap<object, { scope: NativeGoogleRegistryCoverageScope; value: z.infer<typeof youtubeLegacyObservationSchema>; now: () => number; monotonicDeadline: number }>();
export function issueNativeYouTubeRegistryLegacyObservation(capability: unknown, expected: NativeGoogleRegistryCoverageScope, input: z.infer<typeof youtubeLegacyObservationSchema>): NativeYouTubeRegistryLegacyObservation {
  const scope = assertNativeGoogleRegistryCoverage(capability, expected), state = coverageClaims.get(capability as object)!, value = checked(youtubeLegacyObservationSchema, input);
  if (scope.namespace !== "youtube" || !state.parent || !coverageClaims.get(state.parent)?.active || value.binding && (value.binding.resourceType !== "youtube_channel" || value.binding.tenantId !== value.tenantId || value.binding.identity.projectId !== scope.projectId)) denied();
  const observation = Object.freeze({}) as NativeYouTubeRegistryLegacyObservation; youtubeLegacyObservations.set(observation, { scope, value, now: state.now, monotonicDeadline: state.monotonicDeadline }); return observation;
}
export function inspectNativeYouTubeRegistryLegacyObservation(observation: unknown) {
  const current = observation && typeof observation === "object" ? youtubeLegacyObservations.get(observation) : undefined;
  if (!current || performance.now() >= current.monotonicDeadline || exactTime(current.now) >= current.scope.expiresAt) denied(); return structuredClone({ scope: current.scope, value: current.value });
}
export function nativeGoogleRegistryObservationKind(observation: unknown): "gmail" | "youtube" { if (!observation || typeof observation !== "object") denied(); if (legacyObservations.has(observation)) return "gmail"; if (youtubeLegacyObservations.has(observation)) return "youtube"; return denied(); }
