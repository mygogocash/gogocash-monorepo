import {
  ACTIVITY_HUB_MESSAGES_TAB,
  ACTIVITY_HUB_TAB_PARAM,
} from "@mobile/screens/v2/activity/messages/activityMessagesModel";

const WALLET_CHILD_PREFIX = "/wallet/";

/** Where an older push or link for a `/wallet/*` screen this build lacks lands. */
const UNKNOWN_WALLET_PATH_FALLBACK = `/wallet?${ACTIVITY_HUB_TAB_PARAM}=${ACTIVITY_HUB_MESSAGES_TAB}`;

/**
 * The redirect for a path no route matched (in-app support chat plan §9
 * rollout note). A push can name a `/wallet/*` chat screen before the build
 * that opens it has the route (for example `/wallet/support` before S12
 * ships); instead of expo-router's "Unmatched Route" dead end it opens the
 * Activity tab's Messages segment. Every other unknown path keeps today's
 * screen (null). With the chat hub off, `/wallet` ignores `?tab=messages` and
 * shows the Activity screen, which is still better than a dead end.
 */
export function resolveUnmatchedRouteRedirect(pathname: unknown): string | null {
  if (typeof pathname !== "string") return null;
  const path = pathname.split(/[?#]/, 1)[0] ?? "";
  if (!path.startsWith(WALLET_CHILD_PREFIX)) return null;
  const rest = path.slice(WALLET_CHILD_PREFIX.length).replace(/\/+$/, "");
  return rest.length > 0 ? UNKNOWN_WALLET_PATH_FALLBACK : null;
}
