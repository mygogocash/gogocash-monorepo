"use client";

import dynamic from "next/dynamic";
import { Suspense } from "react";

/**
 * The root `app/not-found.tsx` imports this file, so it loads with every
 * route, and whatever it imports statically goes with it. The admin layout
 * (the whole classic shell) and the page (which draws icons) therefore come in
 * on demand, as `(admin)/layout.tsx` loads AdminFrame. A `dynamic()` in the
 * server file `not-found.tsx` would not do it; it has to sit in this client
 * file. Pinned by `app/rootFirstLoad.bundle.source.test.ts` (#6316, review M1).
 */
const AdminLayout = dynamic(() => import("@/app/(admin)/layout"));
const NotFoundPage = dynamic(() => import("./NotFoundPage"));

/** The admin layout reads its route params with use(); this page has none. */
const NO_PARAMS: Promise<Record<string, never>> = Promise.resolve({});

/**
 * 2A inside the admin (#4334). An unknown address renders `app/not-found.tsx`
 * under the root layout alone, outside the (admin) layout, and so does a page
 * that calls notFound(). So Page not found brings the admin's own layout with
 * it: the frame or the classic shell, as the `frame` piece says, behind the
 * same sign-in guard, so the admin carries on from the rail or the search.
 */
export default function NotFoundRoute() {
  return (
    <Suspense fallback={null}>
      <AdminLayout params={NO_PARAMS}>
        <NotFoundPage />
      </AdminLayout>
    </Suspense>
  );
}
