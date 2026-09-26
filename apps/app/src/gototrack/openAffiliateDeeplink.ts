import { Linking } from "react-native";

import { safeHttpsUrl } from "@mobile/api/safeHttpUrl";

/**
 * Opens an affiliate tracking URL from GoGoTrack activation. Tries the platform
 * handler first; on restrictive canOpenURL checks still attempts openURL so
 * https Involve links work on Android.
 *
 * A web link opens over https (only a plain-http scheme is rewritten; the
 * tracking parameters are untouched) and one carrying credentials is refused.
 * A merchant app scheme opens exactly as minted.
 */
export async function openAffiliateDeeplink(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!trimmed) {
    throw new Error("Missing affiliate link");
  }

  const isWebLink = /^https?:/i.test(trimmed);
  const target = isWebLink ? safeHttpsUrl(trimmed) : trimmed;
  if (!target) {
    throw new Error("Unsafe affiliate link");
  }

  try {
    const canOpen = await Linking.canOpenURL(target);
    if (canOpen) {
      await Linking.openURL(target);
      return;
    }
  } catch {
    // canOpenURL is restrictive on some platforms; fall through to openURL.
  }

  await Linking.openURL(target);
}
