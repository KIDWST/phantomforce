/** The public, typed service is the only Page runtime custody boundary. */
import { createNativeMetaFoundation } from "./native-meta-foundation.js";
import type { NativeFacebookPagesServiceOptions, NativeFacebookPagesService } from "./native-meta-contracts.js";
export function createNativeFacebookPagesService(options: NativeFacebookPagesServiceOptions): NativeFacebookPagesService {
  const foundation = createNativeMetaFoundation({ root: options.root, appId: options.appId, encryption: { ...options.encryption }, now: options.now,
    authorizePlatformOwner: options.authorizePlatformOwner, authorizeWorkspace: options.authorizeWorkspace, runtime: options });
  if (!foundation.pages) throw new Error("Private Facebook Page service is unavailable.");
  return foundation.pages;
}
