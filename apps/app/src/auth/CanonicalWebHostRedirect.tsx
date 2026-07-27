import { usePathname } from "expo-router";
import { useEffect } from "react";

import { redirectWebAliasToCanonicalHost } from "@mobile/auth/canonicalWebOrigin";

/**
 * Cold loads already canonicalize via the module-level call in `app/_layout.tsx`.
 * Expo web SPA navigations (apex home → Sign in) stay on the alias origin unless
 * we re-run on pathname changes — Firebase phone OTP / LINE / Telegram only work
 * on the registered app host.
 */
export function CanonicalWebHostRedirect() {
  const pathname = usePathname();

  useEffect(() => {
    redirectWebAliasToCanonicalHost();
  }, [pathname]);

  return null;
}
