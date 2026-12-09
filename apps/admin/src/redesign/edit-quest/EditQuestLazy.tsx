"use client";

import dynamic from "next/dynamic";
import { Component, type ReactNode } from "react";

/**
 * The redesigned Edit quest page, loaded on its own chunk. The route is a
 * Server Component, and a client component it imports ships on the route's
 * first load even when the piece is off, as it is in production and in the
 * Perf budgets admin check (`NEXT_PUBLIC_ADMIN_DESIGN_MIX` empty). Loaded
 * through `next/dynamic` here, the classic page's first load stays as it was
 * (#7485; the pattern of #7483 and `app/(admin)/layout.tsx`, #5841).
 * `EditQuestLazy.test.tsx` pins the split.
 *
 * Nothing here imports the kit: the fallback and the failure line are plain
 * markup, so they add nothing to the first load.
 */
const EditQuestPage = dynamic(() => import("./EditQuestPage"), {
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
        Loading the quest editor…
      </div>
    ),
});

/** A chunk that failed to load: said, with a reload, never a blank page. */
function ChunkFailed() {
  return (
    <div role="alert" className="text-ggc-body text-ggc-ink px-5 py-6">
      <p className="m-0">
        Could not load the quest editor. Reload to try again.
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
 * says so, with a reload, instead of leaving a blank page.
 */
export class ChunkFailure extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  render() {
    return this.state.failed ? <ChunkFailed /> : this.props.children;
  }
}

export default function EditQuestLazy({ questId }: { questId: string }) {
  return (
    <ChunkFailure>
      <EditQuestPage questId={questId} />
    </ChunkFailure>
  );
}
