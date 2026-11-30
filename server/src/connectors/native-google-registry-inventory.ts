/** Joint typed namespace inventory. A single-format scan cannot attest that all
 * native Google registry copies were covered, including an empty other format. */
import { resolve } from "node:path";
import { inspectNativeGmailRegistryCoverage, observeLegacyNativeGmailRegistry, type NativeGmailSlotStoreOptions } from "./native-gmail-store.js";
import { inspectNativeYouTubeRegistryCoverage, observeLegacyNativeYouTubeRegistry, type NativeYouTubeSlotStoreOptions } from "./native-youtube-store.js";
import { closeNativeGoogleRegistryCoverage, deriveNativeGoogleRegistryCoverageClaim, combineNativeGoogleRegistryCoverageReceipts,
  type NativeGoogleRegistryCoverageClaim } from "./native-google-registry.js";

export type NativeGoogleRegistryInventoryOptions = NativeGmailSlotStoreOptions & NativeYouTubeSlotStoreOptions & { root: string };
function pinnedOptions(input: NativeGoogleRegistryInventoryOptions): NativeGoogleRegistryInventoryOptions {
  return { root: resolve(input.root), env: Object.freeze({ ...(input.env || process.env) }), now: input.now || Date.now,
    registryProjects: input.registryProjects?.map(row => Object.freeze({ projectId: row.projectId, gateRoot: resolve(row.gateRoot) })) };
}
export async function inspectNativeGoogleRegistryCoverage(parent: NativeGoogleRegistryCoverageClaim, input: NativeGoogleRegistryInventoryOptions) {
  let gmail: NativeGoogleRegistryCoverageClaim | undefined, youtube: NativeGoogleRegistryCoverageClaim | undefined;
  try {
    const options = pinnedOptions(input); gmail = deriveNativeGoogleRegistryCoverageClaim(parent, "gmail"); youtube = deriveNativeGoogleRegistryCoverageClaim(parent, "youtube");
    const gmailReceipt = await inspectNativeGmailRegistryCoverage(gmail, options), youtubeReceipt = await inspectNativeYouTubeRegistryCoverage(youtube, options);
    return combineNativeGoogleRegistryCoverageReceipts(parent, { gmail: gmailReceipt, youtube: youtubeReceipt });
  } finally {
    if (gmail) closeNativeGoogleRegistryCoverage(gmail.capability); if (youtube) closeNativeGoogleRegistryCoverage(youtube.capability); closeNativeGoogleRegistryCoverage(parent.capability);
  }
}
export async function observeLegacyNativeGoogleRegistry(parent: NativeGoogleRegistryCoverageClaim, input: NativeGoogleRegistryInventoryOptions) {
  let gmail: NativeGoogleRegistryCoverageClaim | undefined, youtube: NativeGoogleRegistryCoverageClaim | undefined;
  try {
    const options = pinnedOptions(input); gmail = deriveNativeGoogleRegistryCoverageClaim(parent, "gmail"); youtube = deriveNativeGoogleRegistryCoverageClaim(parent, "youtube");
    const gmailObserved = await observeLegacyNativeGmailRegistry(gmail, options), youtubeObserved = await observeLegacyNativeYouTubeRegistry(youtube, options);
    return { observations: [...gmailObserved.observations, ...youtubeObserved.observations], complete: gmailObserved.complete && youtubeObserved.complete,
      unavailable: gmailObserved.unavailable + youtubeObserved.unavailable };
  } finally {
    if (gmail) closeNativeGoogleRegistryCoverage(gmail.capability); if (youtube) closeNativeGoogleRegistryCoverage(youtube.capability); closeNativeGoogleRegistryCoverage(parent.capability);
  }
}
