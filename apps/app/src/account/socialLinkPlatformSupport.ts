import type { AccountDataSource } from "@mobile/auth/routeGuard";
import type { SocialLinkProvider } from "@mobile/auth/socialLinkClient";

export type SocialLinkPlatform =
  "android" | "ios" | "macos" | "web" | "windows";

export type SocialLinkSupportContext = {
  accountDataSource: AccountDataSource;
  googleIosClientId: string;
  googleWebClientId: string;
  nativeFacebookConfigured: boolean;
  platform: SocialLinkPlatform;
};

export function resolveSocialLinkProviderSupport(
  provider: SocialLinkProvider,
  context: SocialLinkSupportContext,
): boolean {
  if (context.accountDataSource !== "backend") {
    return false;
  }
  if (context.platform === "web") {
    return true;
  }
  if (provider === "google") {
    // Google linking is available on iOS again now that Sign in with Apple ships
    // alongside it (see api/backendIntegrationScope.ts). It was withdrawn between
    // 2026-08-13 and this change because the app offered Google with no equivalent
    // option, and a reviewer finding "Link Google account" could argue Guideline
    // 4.8 still applied. With Apple present the rule is satisfied, so the iOS
    // client id matters here once more.
    return Boolean(
      context.googleWebClientId.trim() &&
      (context.platform !== "ios" || context.googleIosClientId.trim()),
    );
  }
  if (provider === "facebook") {
    // Same native path as sign-in: the Android SDK, and Limited Login on iOS
    // since 2026-10-19 (nativeFacebookConfigured already probes the iOS SDK).
    return (
      (context.platform === "android" || context.platform === "ios") &&
      context.nativeFacebookConfigured
    );
  }
  return false;
}
