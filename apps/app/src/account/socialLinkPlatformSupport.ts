import type { AccountDataSource } from "@mobile/auth/routeGuard";
import type { SocialLinkProvider } from "@mobile/auth/socialLinkClient";

export type SocialLinkPlatform =
  "android" | "ios" | "macos" | "web" | "windows";

export type SocialLinkSupportContext = {
  accountDataSource: AccountDataSource;
  googleWebClientId: string;
  nativeOAuthProviders: string;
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
    return Boolean(context.googleWebClientId.trim());
  }
  if (provider === "facebook") {
    return context.nativeOAuthProviders
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .includes("facebook");
  }
  return false;
}
