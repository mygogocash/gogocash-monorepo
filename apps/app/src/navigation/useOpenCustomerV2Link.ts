import { usePathname, useRouter } from "expo-router";
import { useCallback } from "react";

import { resolveCustomerV2LinkAction } from "@mobile/navigation/customerV2Navigation";

/**
 * Opens an in-page link from a v2 screen. A (tabs) destination such as /shops
 * or /quest, opened from a root-stack screen (More, Deals, Activity), returns
 * to the existing tab navigator instead of pushing a second one. Callers apply
 * their own sign-in redirect first; a /login href is pushed like any page.
 *
 * usePathname re-renders its caller on every navigation, so call this from the
 * smallest component that owns the link rather than from a whole screen.
 */
export function useOpenCustomerV2Link(): (href: string) => void {
  const router = useRouter();
  const pathname = usePathname();
  return useCallback(
    (href: string) => {
      router[resolveCustomerV2LinkAction(pathname, href)](href as never);
    },
    [pathname, router],
  );
}
