/** Narrow internal boundary. Shares the Page reader's exact source/operation
 * WeakMap proof; a caller-supplied DTO or checkpoint is never a proof. */
import { assertNativeFacebookPageProof, type NativeFacebookPageProof, type NativeFacebookPageSource } from "./native-facebook-pages-reader.js";
export { readNativeFacebookPostReactions, type NativeFacebookPostReactionsRead } from "./native-facebook-pages-reader.js";
export type NativeFacebookPostReactionsProof = NativeFacebookPageProof;
export function assertNativeFacebookPostReactionsProof(proof: NativeFacebookPostReactionsProof, source: NativeFacebookPageSource, now?: () => number) {
  return assertNativeFacebookPageProof(proof, source, "post_reactions", now);
}
