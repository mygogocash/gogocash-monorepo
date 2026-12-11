"use client";

import dynamic from "next/dynamic";
import { Component, type ReactNode } from "react";

/**
 * The redesigned member page (MemberRoute and every section page under it),
 * loaded on its own chunk. The route is a Server Component, and a client
 * component it imports ships on the route's first load even when the piece is
 * off, as it is in production and in the Perf budgets admin check
 * (`NEXT_PUBLIC_ADMIN_DESIGN_MIX` empty): the member tree put about 121 KB
 * gzipped on the classic member page and took it over its 560 KB budget
 * (#8970). Loaded through `next/dynamic` here, the classic page's first load
 * drops it (the pattern of #7485 and #7483). `MemberRouteLazy.test.tsx` pins
 * the split.
 *
 * It must stay a client module: without "use client", the `dynamic()` call
 * runs on the server side, and a build kept the whole tree on the first load.
 *
 * Nothing here imports the kit: the fallback and the failure line are plain
 * markup, so they add nothing to the first load.
 */
const MemberRoute = dynamic(() => import("./MemberRoute"), {
  // The app's `next/dynamic` throws a failed load to the boundary below; the
  // other build of it hands the error to this fallback instead. Both say so.
  loading: ({ error }) => {
    if (error && !isChunkLoadError(error)) throw error;
    return error ? (
      <ChunkFailed />
    ) : (
      <div
        role="status"
        aria-live="polite"
        className="text-ggc-body text-ggc-ink-muted px-5 py-6"
      >
        Loading the member page…
      </div>
    );
  },
});

/**
 * A chunk that failed to load, in webpack's words ("Loading chunk 12
 * failed", "Loading CSS chunk 7 failed"), Turbopack's ("Failed to load chunk
 * …") or a browser's own for `import()`: the same detection as the Coupon
 * insight (#7483) and Edit quest (#7485) wrappers. Anything else is a crash in
 * the page, for the route's error boundary.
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

/** A chunk that failed to load: said, with a reload, never a blank page. */
function ChunkFailed() {
  return (
    <div role="alert" className="text-ggc-body text-ggc-ink px-5 py-6">
      <p className="m-0">
        Could not load the member page. Reload to try again.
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
 * A chunk that fails to load (a deploy replaced it, or the network dropped)
 * says so, with a reload, instead of leaving a blank page. Any other error is
 * thrown on, so the route's error boundary still sees a crash in the page.
 */
export class ChunkFailure extends Component<
  { children: ReactNode },
  { error: unknown; failed: boolean }
> {
  state = { error: undefined as unknown, failed: false };

  static getDerivedStateFromError(error: unknown): {
    error: unknown;
    failed: boolean;
  } {
    return { error, failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (!isChunkLoadError(this.state.error)) throw this.state.error;
    return <ChunkFailed />;
  }
}

export default function MemberRouteLazy({
  legacy,
  merge,
}: {
  legacy: ReactNode;
  merge?: boolean;
}) {
  return (
    <ChunkFailure>
      <MemberRoute legacy={legacy} merge={merge} />
    </ChunkFailure>
  );
}
