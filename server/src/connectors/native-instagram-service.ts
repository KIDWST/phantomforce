/** Public Instagram boundary. The encrypted storage bridge is never exposed. */
import { createNativeMetaFoundation } from "./native-meta-foundation.js";
import type { NativeInstagramService, NativeInstagramServiceOptions } from "./native-instagram-contracts.js";
export function createNativeInstagramService(options: NativeInstagramServiceOptions): NativeInstagramService {
  const foundation = createNativeMetaFoundation({ root: options.root, appId: options.appId, encryption: { ...options.encryption }, now: options.now,
    authorizePlatformOwner: options.authorizePlatformOwner, authorizeWorkspace: options.authorizeWorkspace, instagramRuntime: options });
  if (!foundation.instagram) throw new Error("Private Instagram service is unavailable.");
  return foundation.instagram;
}
