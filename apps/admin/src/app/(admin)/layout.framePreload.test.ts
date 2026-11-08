import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * #5841 review round 1, L-2: AdminFrame loads through `next/dynamic`, so with
 * the frame on its chunk was first requested only after AuthGuard had the
 * session and rendered it: a blank between "Loading…" and the frame on every
 * hard load. The layout module now starts that fetch as it loads, in parallel
 * with the session, and only when the frame piece is on.
 */
const frameModuleLoaded = vi.fn();

async function importLayoutWithMix(mix: string) {
  vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
  vi.resetModules();
  vi.doMock("@/redesign/frame/AdminFrame", () => {
    frameModuleLoaded();
    return { default: () => null };
  });
  await import("@/app/(admin)/layout");
}

afterEach(() => {
  vi.doUnmock("@/redesign/frame/AdminFrame");
  vi.unstubAllEnvs();
  vi.resetModules();
  frameModuleLoaded.mockClear();
});

describe("(admin) layout: the frame's chunk", () => {
  it.each(["frame", "all"])(
    "given %j > then it starts loading with the layout module, before anything renders",
    async (mix) => {
      await importLayoutWithMix(mix);
      await vi.waitFor(() => expect(frameModuleLoaded).toHaveBeenCalledOnce(), {
        timeout: 5_000,
      });
    },
  );

  it.each(["", "withdraw,brands"])(
    "given %j > then the classic layout never asks for it",
    async (mix) => {
      await importLayoutWithMix(mix);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(frameModuleLoaded).not.toHaveBeenCalled();
    },
  );
});
