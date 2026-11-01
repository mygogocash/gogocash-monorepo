"use client";

import { Suspense } from "react";

import AdminLayout from "@/app/(admin)/layout";

import NotFoundPage from "./NotFoundPage";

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
