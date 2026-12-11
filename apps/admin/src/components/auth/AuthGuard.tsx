"use client";

import { useSession } from "next-auth/react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

function AuthPlaceholder({ message }: { message: string }) {
  return (
    <div className="flex min-h-[50vh] items-center justify-center">
      <p
        className="text-sm text-gray-500 dark:text-gray-400"
        suppressHydrationWarning
      >
        {message}
      </p>
    </div>
  );
}

/**
 * Defer session-dependent UI until after mount so SSR and the first client paint match
 * (avoids hydration mismatch: useSession() can disagree with the server on the first pass).
 */
export default function AuthGuard({ children }: { children: React.ReactNode }) {
  const [mounted, setMounted] = useState(false);
  const { status } = useSession();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    // Intentional: first client paint must match SSR (placeholder); then enable session UI.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- defer until after mount for hydration parity
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!mounted || status !== "unauthenticated") return;
    // #2263 — keep the query string. The offers ops-alert links to
    // `/brands?status=pending_review`, and an email recipient is the case most
    // likely to arrive without a session; a callback of the path alone signs
    // them in and drops them on the whole catalogue.
    //
    // Read from `window` rather than `useSearchParams()` on purpose: this
    // component sits in the (admin) layout, and a layout-level
    // `useSearchParams` needs a Suspense boundary and forces the whole admin
    // tree to client-render in the static-export build. This effect already
    // only runs after mount, so `window` is available.
    const search = window.location.search;
    const path = `${pathname || "/dashboard"}${search}`;
    router.replace(`/signin?callbackUrl=${encodeURIComponent(path)}`);
  }, [mounted, status, router, pathname]);

  // When SSR hydrated an authenticated session into `<SessionProvider>`,
  // server and first client paint already agree on `status === "authenticated"`,
  // so render children immediately without a `"Loading…"` flash or waiting on
  // a client `/api/auth/session` round-trip.
  if (status === "authenticated") {
    return <>{children}</>;
  }

  if (!mounted || status === "loading") {
    return <AuthPlaceholder message="Loading…" />;
  }

  if (status === "unauthenticated") {
    return <AuthPlaceholder message="Redirecting to sign in…" />;
  }

  return <>{children}</>;
}
