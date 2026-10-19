import { isNativeAuthCallbackUrl } from "@mobile/auth/nativeAuthCallbackUrl";

/**
 * Native URLs on their way into the router. Everything passes through unchanged
 * except a sign-in SDK's own return (LINE, Firebase Auth, Facebook), which the SDK has
 * already handled. Returning null tells Expo Router to ignore the URL.
 */
export function redirectSystemPath({ path }: { initial: boolean; path: string }): string | null {
  if (isNativeAuthCallbackUrl(path)) return null;
  return path;
}
