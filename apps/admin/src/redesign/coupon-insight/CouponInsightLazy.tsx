"use client";

import dynamic from "next/dynamic";

/**
 * The redesigned Coupon insight page, loaded on its own chunk. The route is a
 * Server Component, and a client component it imports ships on the route's
 * first load even when the piece is off, as it is in production and in the
 * Perf budgets admin check (`NEXT_PUBLIC_ADMIN_DESIGN_MIX` empty). Loaded
 * through `next/dynamic` here, the classic page's first load stays as it was
 * (#7483; the pattern of `app/(admin)/layout.tsx`, #5841).
 */
const CouponInsightLazy = dynamic(() => import("./CouponInsightPage"));

export default CouponInsightLazy;
