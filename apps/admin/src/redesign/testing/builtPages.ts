/**
 * Every built admin redesign page, as the addresses the agent-contract sweep
 * renders (#5708, S19). A page is "built" when its route file switches to it
 * with `isAdminDesignMixOn("<piece>")`; `builtPages.test.ts` scans
 * `src/app` and fails when a switching route file is missing here, so a new
 * page joins the sweep the day its switch line lands.
 *
 * Keys are route files under `src/app`. Each lists the addresses to render:
 * one per page the file can draw, so a route that holds several redesigned
 * tabs (`/brands`, `/conversion`, `/notifications`) lists each tab. Dynamic
 * segments take ids the admin mock serves (`src/app/api/mock/data.ts`). The
 * sweep fails a page whose reads the mock refuses or fails, unless the read
 * is listed in its shrinking `KNOWN_UNSERVED` with the cause, so a page is
 * judged on its loaded state, not on "not found" or "Could not load".
 */
export const BUILT_PAGE_ADDRESSES: Readonly<Record<string, readonly string[]>> =
  {
    "(admin)/(others-pages)/account-settings/page.tsx": ["/account-settings"],
    "(admin)/(others-pages)/activity/page.tsx": ["/activity"],
    "(admin)/(others-pages)/admin-users/page.tsx": ["/admin-users"],
    "(admin)/(others-pages)/auth-providers/page.tsx": ["/auth-providers"],
    "(admin)/(others-pages)/banner/all-brand-page/page.tsx": [
      "/banner/all-brand-page",
    ],
    "(admin)/(others-pages)/banner/flash-sale/page.tsx": ["/banner/flash-sale"],
    "(admin)/(others-pages)/banner/floating-widget/page.tsx": [
      "/banner/floating-widget",
    ],
    "(admin)/(others-pages)/banner/modal-popups/page.tsx": [
      "/banner/modal-popups",
    ],
    "(admin)/(others-pages)/banner/page.tsx": ["/banner"],
    "(admin)/(others-pages)/banner/popup-history/page.tsx": [
      "/banner/popup-history",
    ],
    "(admin)/(others-pages)/brands/[id]/page.tsx": ["/brands/o1"],
    "(admin)/(others-pages)/brands/brand/[brandId]/[country]/page.tsx": [
      "/brands/brand/665f0c0ffee00000000b1001/TH",
    ],
    "(admin)/(others-pages)/brands/bulk-attach-tracking/page.tsx": [
      "/brands/bulk-attach-tracking",
    ],
    "(admin)/(others-pages)/brands/create-brand/page.tsx": [
      "/brands/create-brand",
    ],
    "(admin)/(others-pages)/brands/grouping/page.tsx": ["/brands/grouping"],
    "(admin)/(others-pages)/brands/page.tsx": [
      "/brands",
      "/brands?tab=top-brands",
      "/brands?tab=landing-rails",
      "/brands?tab=commission",
      "/brands?tab=policy",
      "/brands?tab=deeplink",
    ],
    "(admin)/(others-pages)/brands/parent/[id]/page.tsx": [
      "/brands/parent/2001",
    ],
    "(admin)/(others-pages)/brands/parents/page.tsx": ["/brands/parents"],
    "(admin)/(others-pages)/brands/pending/[id]/page.tsx": [
      "/brands/pending/o38",
    ],
    "(admin)/(others-pages)/brands/programme-rules/page.tsx": [
      "/brands/programme-rules",
    ],
    "(admin)/(others-pages)/brands/tracking-liveness/page.tsx": [
      "/brands/tracking-liveness",
    ],
    "(admin)/(others-pages)/catalog/banners/page.tsx": ["/catalog/banners"],
    "(admin)/(others-pages)/catalog/inventory/page.tsx": ["/catalog/inventory"],
    "(admin)/(others-pages)/catalog/orders/page.tsx": ["/catalog/orders"],
    "(admin)/(others-pages)/catalog/page.tsx": ["/catalog"],
    "(admin)/(others-pages)/catalog/products/page.tsx": ["/catalog/products"],
    "(admin)/(others-pages)/catalog/shops/page.tsx": ["/catalog/shops"],
    "(admin)/(others-pages)/category/page.tsx": ["/category"],
    "(admin)/(others-pages)/conversion/held/page.tsx": ["/conversion/held"],
    "(admin)/(others-pages)/conversion/page.tsx": [
      "/conversion",
      "/conversion?tab=created",
    ],
    "(admin)/(others-pages)/conversion/refresh/page.tsx": [
      "/conversion/refresh",
    ],
    "(admin)/(others-pages)/conversion/rejection-notes/page.tsx": [
      "/conversion/rejection-notes",
    ],
    "(admin)/(others-pages)/conversion/untagged/page.tsx": [
      "/conversion/untagged",
    ],
    "(admin)/(others-pages)/coupon/page.tsx": ["/coupon"],
    "(admin)/(others-pages)/coupon/withdraw-fee/page.tsx": [
      "/coupon/withdraw-fee",
    ],
    "(admin)/(others-pages)/credit-score/page.tsx": ["/credit-score"],
    "(admin)/(others-pages)/customer-inbox/page.tsx": ["/customer-inbox"],
    "(admin)/(others-pages)/executive/page.tsx": ["/executive"],
    "(admin)/(others-pages)/feature-status/page.tsx": ["/feature-status"],
    "(admin)/(others-pages)/fee/page.tsx": ["/fee"],
    "(admin)/(others-pages)/gogopass/page.tsx": ["/gogopass"],
    "(admin)/(others-pages)/invite-claims/page.tsx": ["/invite-claims"],
    "(admin)/(others-pages)/invite-funnel/page.tsx": ["/invite-funnel"],
    "(admin)/(others-pages)/legal/page.tsx": ["/legal"],
    "(admin)/(others-pages)/markets/[iso2]/page.tsx": ["/markets/TH"],
    "(admin)/(others-pages)/markets/page.tsx": ["/markets"],
    "(admin)/(others-pages)/membership/page.tsx": ["/membership"],
    "(admin)/(others-pages)/missing-orders/page.tsx": ["/missing-orders"],
    "(admin)/(others-pages)/notifications/page.tsx": [
      "/notifications",
      "/notifications?tab=ops",
      "/notifications?tab=catalog",
    ],
    "(admin)/(others-pages)/ops-search/page.tsx": ["/ops-search"],
    "(admin)/(others-pages)/partners/[key]/page.tsx": ["/partners/minipay"],
    "(admin)/(others-pages)/partners/page.tsx": ["/partners"],
    "(admin)/(others-pages)/points/page.tsx": ["/points"],
    "(admin)/(others-pages)/product-access/page.tsx": ["/product-access"],
    "(admin)/(others-pages)/profile/page.tsx": ["/profile"],
    "(admin)/(others-pages)/quest/create/page.tsx": ["/quest/create"],
    "(admin)/(others-pages)/quest/home/page.tsx": ["/quest/home"],
    "(admin)/(others-pages)/quest/page.tsx": ["/quest"],
    "(admin)/(others-pages)/quest/rank-prizes/page.tsx": ["/quest/rank-prizes"],
    "(admin)/(others-pages)/quest/tasks/page.tsx": ["/quest/tasks"],
    "(admin)/(others-pages)/quest/winners/page.tsx": ["/quest/winners"],
    "(admin)/(others-pages)/referral-payouts/page.tsx": ["/referral-payouts"],
    "(admin)/(others-pages)/referral-programme/page.tsx": [
      "/referral-programme",
    ],
    "(admin)/(others-pages)/referral/page.tsx": ["/referral"],
    "(admin)/(others-pages)/reward/page.tsx": ["/reward"],
    "(admin)/(others-pages)/roles/page.tsx": ["/roles"],
    "(admin)/(others-pages)/search-config/page.tsx": ["/search-config"],
    "(admin)/(others-pages)/shops/page.tsx": ["/shops"],
    "(admin)/(others-pages)/sponsors/page.tsx": ["/sponsors"],
    "(admin)/(others-pages)/stuck-reservations/page.tsx": [
      "/stuck-reservations",
    ],
    "(admin)/(others-pages)/subscription/page.tsx": ["/subscription"],
    "(admin)/(others-pages)/support/page.tsx": ["/support"],
    "(admin)/(others-pages)/transactions/page.tsx": ["/transactions"],
    "(admin)/(others-pages)/users/mycashback/contested/page.tsx": [
      "/users/mycashback/contested",
    ],
    "(admin)/(others-pages)/users/mycashback/page.tsx": ["/users/mycashback"],
    "(admin)/(others-pages)/withdraw/[id]/page.tsx": ["/withdraw/u1"],
    "(admin)/(others-pages)/withdraw/page.tsx": ["/withdraw"],
    "(admin)/403/page.tsx": ["/403"],
    "(admin)/dashboard/page.tsx": ["/dashboard"],
    "(full-width-pages)/(auth)/accept-invite/page.tsx": ["/accept-invite"],
    "(full-width-pages)/(auth)/forgot-password/page.tsx": ["/forgot-password"],
    "(full-width-pages)/(auth)/reset-password/page.tsx": ["/reset-password"],
    "(full-width-pages)/(auth)/signin/page.tsx": ["/signin"],
    "(full-width-pages)/(error-pages)/error-404/page.tsx": ["/error-404"],
    "not-found.tsx": ["/no-such-page"],
  };

/** One address to render, with the route file that draws it. */
export type BuiltPage = {
  /** The route file under `src/app`. */
  file: string;
  /** The path and query, as the browser's address bar shows it. */
  address: string;
};

export const BUILT_PAGES: readonly BuiltPage[] = Object.entries(
  BUILT_PAGE_ADDRESSES,
).flatMap(([file, addresses]) =>
  addresses.map((address) => ({ file, address })),
);

/**
 * The dynamic segments a route file reads from an address:
 * `brands/brand/[brandId]/[country]/page.tsx` and `/brands/brand/2001/TH`
 * give `{ brandId: "2001", country: "TH" }`. Route groups such as `(admin)`
 * are not part of the address.
 */
export function routeParams(
  file: string,
  address: string,
): Record<string, string> {
  const fileSegments = file
    .split("/")
    .slice(0, -1)
    .filter((segment) => !/^\(.*\)$/.test(segment));
  const pathSegments = address.split("?")[0].split("/").filter(Boolean);
  const params: Record<string, string> = {};
  fileSegments.forEach((segment, index) => {
    const dynamic = /^\[(.+)\]$/.exec(segment);
    if (dynamic) params[dynamic[1]] = pathSegments[index] ?? "";
  });
  return params;
}
