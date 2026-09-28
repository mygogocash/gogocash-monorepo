import {
  isSafeGoGoPassManagementUrl,
  resolveGoGoPassPlanChangeScope,
  type GoGoPassSubscriptionStatusResponse,
} from "@gogocash/contracts";

/**
 * Where a "manage your subscription" pointer may go when it cannot use the
 * in-app manage view (the account deletion warning while the GoGoPass build
 * flag is off; brief section 6 asks for a direct link to store subscriptions).
 *
 * - Web: the server-verified management URL, whichever store sold it. No store
 *   payment policy applies to a browser.
 * - iOS / Android: only this platform's own store page. A Web Billing or
 *   other-store subscription gets an unlinked note instead: the native app
 *   never links out to another way to pay or manage (App Store 3.1.1, Play
 *   Payments policy; brief section 4, TH is IAP / Play Billing only). With no
 *   known store it shows nothing rather than guess.
 */
export type GoGoPassManageLink =
  | { readonly kind: "link"; readonly url: string }
  | { readonly kind: "elsewhere" }
  | { readonly kind: "none" };

export function resolveGoGoPassManageLink(
  status: Pick<GoGoPassSubscriptionStatusResponse, "managementUrl" | "store">,
  os: string,
): GoGoPassManageLink {
  const url = isSafeGoGoPassManagementUrl(status.managementUrl)
    ? status.managementUrl.trim()
    : null;
  if (os !== "ios" && os !== "android") return url ? { kind: "link", url } : { kind: "none" };
  const scope = resolveGoGoPassPlanChangeScope(status.store, os);
  if (scope === "this_store") return url ? { kind: "link", url } : { kind: "none" };
  return scope === "web" || scope === "other_store" ? { kind: "elsewhere" } : { kind: "none" };
}
