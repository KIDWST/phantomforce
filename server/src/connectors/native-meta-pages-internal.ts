/** Internal custody bridge. Never export this bridge from a service instance or
 * an HTTP adapter. The only writer is the encrypted app document's live gate. */
import type { NativeMetaActor, NativeMetaApplication, NativeMetaDocument, NativeMetaFeature, NativeMetaInstagramSourcePurpose, ConsumedNativeMetaAuthorization, VerifiedNativeMetaAuthorization, VerifiedNativeMetaSelection } from "./native-meta-foundation.js";
import type { NativeMetaAppGate } from "./native-meta-app-gate.js";
import type { NativeMetaTransportOptions } from "./native-meta-transport.js";
type BaseAttempt = NativeMetaDocument["attempts"][number];
export type NativeMetaPrivateAsset = { kind: "facebook_page" | "instagram_professional"; id: string; parentPageId: string | null; name: string;
  accessToken: string; capabilities: NativeMetaFeature[]; tasks?: string[]; expiresAt: number | null; dataAccessExpiresAt: number | null };
export type NativeMetaAuthorizationEvidence = { app: NativeMetaApplication; attempt: BaseAttempt; verified: { sourceAccessToken: string; sourceExpiresAt: number | null; sourcePurpose?: NativeMetaInstagramSourcePurpose;
  sourceDataAccessExpiresAt: number | null; principal: { kind: "facebook_user"; appScopedUserId: string } | { kind: "business_integration_system_user"; systemUserId: string; clientBusinessId: string };
  scopes: string[]; assets: NativeMetaPrivateAsset[]; verifiedAt: number }; selectionDigest?: string };
export type NativeMetaBaseAuthorization = {
  startAuthorization(actor: NativeMetaActor, features: NativeMetaFeature[], input?: { receiveUpdates?: boolean; receivePostReactions?: boolean; namespace?: "instagram" }): Promise<{ attemptId: string; attemptVersion: number; authorizationUrl: string; expiresAt: number; appEpoch: number; configRevision: number }>;
  consumeAuthorization(actor: NativeMetaActor, state: string): Promise<ConsumedNativeMetaAuthorization>;
  exchangeAuthorization(actor: NativeMetaActor, reference: ConsumedNativeMetaAuthorization, code: string, options?: NativeMetaTransportOptions): Promise<{ authorization: VerifiedNativeMetaAuthorization }>;
  verifySelection(actor: NativeMetaActor, reference: VerifiedNativeMetaAuthorization, selected: Array<{ kind: "facebook_page" | "instagram_professional"; id: string }>, options?: NativeMetaTransportOptions): Promise<VerifiedNativeMetaSelection>;
};
export type NativeMetaPagesStorage = { root: string; appId: string; path: string; now: () => number;
  read: () => Promise<NativeMetaDocument | null>;
  locked: <T>(mutating: boolean, work: (gate: NativeMetaAppGate, document: NativeMetaDocument) => Promise<T>) => Promise<T>;
  save: (gate: NativeMetaAppGate, document: NativeMetaDocument, admit: () => Promise<void>) => Promise<void>;
  actor: (input: unknown) => NativeMetaActor;
  authority: (actor: NativeMetaActor, action: "read" | "manage" | "owner") => Promise<void>;
  mayManage: (actor: NativeMetaActor) => Promise<boolean>;
  authorizationEvidence: (reference: VerifiedNativeMetaAuthorization, actor: NativeMetaActor) => NativeMetaAuthorizationEvidence;
  selectionEvidence: (reference: VerifiedNativeMetaSelection, actor: NativeMetaActor) => NativeMetaAuthorizationEvidence;
  assertSelection: (reference: VerifiedNativeMetaSelection, actor: NativeMetaActor, document: NativeMetaDocument) => void;
  invalidatePrivateEvidence: () => void;
  revalidateAuthorization: (actor: NativeMetaActor, attemptId: string, options?: NativeMetaTransportOptions, namespace?: "facebook_pages" | "instagram") => Promise<VerifiedNativeMetaAuthorization>;
  inspectStartup: (input: { quiescent: true }) => Promise<import("./native-meta-contracts.js").NativeMetaAppInspection | null>;
};
