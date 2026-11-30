/** Fixed Graph v27 Facebook-Login Instagram reads. User and Page tokens are
 * deliberately not interchangeable. No provider write or arbitrary request is
 * exposed here; Page subscriptions stay untouched while their documented
 * Instagram field/readback contract is unresolved.
 * https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-media/comments
 * https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media/insights */
import { createNativeMetaTransport, type NativeMetaTransportOptions } from "./native-meta-transport.js";
import { NATIVE_META_GRAPH_VERSION } from "./native-meta-contracts.js";

export type NativeInstagramTransportOptions = NativeMetaTransportOptions;
export function createNativeInstagramTransport(app: { appId: string; appSecret: string }, options: NativeInstagramTransportOptions = {}) {
  const transport = createNativeMetaTransport({ ...app, graphVersion: NATIVE_META_GRAPH_VERSION }, options);
  return Object.freeze({ check: transport.check, get requests() { return transport.requests; },
    inspectToken: transport.inspectToken, identity: (userToken: string) => transport.identity(userToken, false),
    pageTasks: transport.instagramPageTasks, linkedInstagram: transport.linkedInstagram,
    accountIdentity: transport.instagramIdentity, media: transport.instagramMedia,
    commentMedia: transport.instagramCommentMedia,
    commentMediaIdentity: transport.instagramCommentMediaIdentity, commentIdentity: transport.instagramCommentIdentity,
    mediaIdentity: transport.instagramMediaIdentity, comments: transport.instagramMediaComments,
    replies: transport.instagramCommentReplies, accountInsights: transport.instagramAccountInsights,
  });
}
