import { describe, expect, it, vi } from "vitest";

type Listener = (event: unknown) => void;

const native = vi.hoisted(() => ({
  module: null as null | {
    getFoldingFeature: () => Promise<unknown>;
    addListener: (name: string, listener: Listener) => { remove: () => void };
  },
}));

vi.mock("expo", () => ({
  requireOptionalNativeModule: () => native.module,
}));

import { subscribeFoldingFeature } from "../../modules/folding-feature";

describe("subscribeFoldingFeature", () => {
  it("given the first fold read fails > then the failure is handled and later fold events still arrive", async () => {
    let emit: Listener = () => {};
    let removed = false;
    native.module = {
      addListener: (_name, listener) => {
        emit = listener;
        return {
          remove: () => {
            removed = true;
          },
        };
      },
      getFoldingFeature: () => Promise.reject(new Error("no activity yet")),
    };
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const seen: unknown[] = [];
      const stop = subscribeFoldingFeature((snapshot) => {
        seen.push(snapshot);
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      const flat = {
        bounds: null,
        isSeparating: false,
        orientation: "VERTICAL",
        state: "FLAT",
      };
      emit(flat);
      expect(unhandled).toEqual([]);
      expect(seen).toEqual([flat]);
      stop();
      expect(removed).toBe(true);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
