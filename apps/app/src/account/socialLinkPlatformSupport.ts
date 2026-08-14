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
    // iOS surfaces no third-party identity at all — not at sign-in, not as a
    // Profile link — while App Review Guideline 4.8 is unanswered (rejection
    // 2026-08-13). A reviewer who finds "Link Google account" inside the app
    // can argue it still uses a third-party login service, which would undo the
    // sign-in change in api/backendIntegrationScope.ts. Restored alongside Sign
    // in with Apple, when `googleIosClientId` matters here again.
    if (context.platform === "ios") {
      return false;
    }
    return Boolean(context.googleWebClientId.trim());
  }
  if (provider === "facebook") {
    return context.platform === "android" && context.nativeFacebookConfigured;
  }
  return false;
}
