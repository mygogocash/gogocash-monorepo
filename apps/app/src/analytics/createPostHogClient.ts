// TypeScript + Metro fallback — platform files override on web (.web.ts) and
// native (.native.ts). Default export path is web so tsc / node vitest never
// pull posthog-react-native into a web-shaped graph (blanked beta 2026-07-19).
export {
  createPostHogClient,
  noOpPostHogClient,
  posthogAnalytics,
  _getPostHogRouteForTesting,
  type CreatePostHogClientOptions,
  type PostHogClientConfig,
  type PostHogClientSurface,
} from "./createPostHogClient.web";
