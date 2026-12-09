"use client";

import dynamic from "next/dynamic";
import { Component, type ReactNode } from "react";

/**
 * The redesigned Coupon insight page, loaded on its own chunk. The route is a
 * Server Component, and a client component it imports ships on the route's
 * first load even when the piece is off, as it is in production and in the
 * Perf budgets admin check (`NEXT_PUBLIC_ADMIN_DESIGN_MIX` empty). Loaded
 * through `next/dynamic` here, the classic page's first load stays as it was
 * (#7483; the pattern of `app/(admin)/layout.tsx`, #5841).
 * `CouponInsightLazy.test.tsx` pins the split.
 *
 * Nothing here imports the kit: the fallback and the failure line are plain
 * markup, so they add nothing to the first load.
 */
const CouponInsightPage = dynamic(() => import("./CouponInsightPage"), {
  // The app's `next/dynamic` throws a failed load to the boundary below; the
  // other build of it hands the error to this fallback instead. Both say so.
  loading: ({ error }) =>
    error ? (
      <ChunkFailed />
    ) : (
      <div
        role="status"
        aria-live="polite"
        className="text-ggc-body text-ggc-ink-muted px-5 py-6"
      >
        Loading coupon insight…
      </div>
    ),
});

/** A chunk that failed to load: said, with a reload, never a blank page. */
function ChunkFailed() {
  return (
    <div role="alert" className="text-ggc-body text-ggc-ink px-5 py-6">
      <p className="m-0">
        Could not load the coupon insight page. Reload to try again.
      </p>
      <button
        type="button"
        className="rounded-ggc-md border-ggc-line text-ggc-ink mt-3 h-9 border px-4"
        onClick={() => window.location.reload()}
      >
        Reload
      </button>
    </div>
  );
}

/**
 * What a failed chunk load throws, and nothing else. Webpack and Turbopack
 * both name the error `ChunkLoadError` (webpack: "Loading chunk 12 failed." or
 * "Loading css chunk 12 failed."; Turbopack: "Failed to load chunk … from
 * module …"). A bare `import()` that fails says so in each browser's words:
 * Chromium "Failed to fetch dynamically imported module", Firefox "error
 * loading dynamically imported module", Safari "Importing a module script
 * failed.".
 */
const CHUNK_LOAD_MESSAGE =
  /Loading (CSS )?chunk .* failed|Failed to load chunk|Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i;

export function isChunkLoadError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  return (
    name === "ChunkLoadError" ||
    (typeof message === "string" && CHUNK_LOAD_MESSAGE.test(message))
  );
}

/**
 * A chunk that fails to load (a deploy replaced it, or the network dropped)
 * says so, with a reload, instead of leaving a blank page. Any other crash is
 * thrown on, so the route's own error handling sees it as the crash it is
 * instead of a misleading "could not load" line.
 */
export class ChunkFailure extends Component<
  { children: ReactNode },
  { caught: boolean; error: unknown }
> {
  state = { caught: false, error: undefined as unknown };

  static getDerivedStateFromError(error: unknown): {
    caught: boolean;
    error: unknown;
  } {
    return { caught: true, error };
  }

  render() {
    if (!this.state.caught) return this.props.children;
    if (isChunkLoadError(this.state.error)) return <ChunkFailed />;
    throw this.state.error;
  }
}

export default function CouponInsightLazy({ couponId }: { couponId: string }) {
  return (
    <ChunkFailure>
      <CouponInsightPage couponId={couponId} />
    </ChunkFailure>
  );
}
