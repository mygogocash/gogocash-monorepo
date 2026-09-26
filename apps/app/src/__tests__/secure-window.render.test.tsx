import { createElement, useEffect, type EffectCallback } from "react";
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  enable: vi.fn(async () => undefined),
  disable: vi.fn(async () => undefined),
  loaded: vi.fn(),
}));
const platform = vi.hoisted(() => ({ OS: "android" }));

// The render harness stubs useFocusEffect as a no-op; model focus/blur as
// mount/unmount so the hook's enable/disable pairing is observable.
vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useFocusEffect: (effect: EffectCallback) => useEffect(effect, [effect]),
  };
});

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, Platform: platform };
});

// The hook resolves the bridge through a lazy require (kept out of web/iOS
// module evaluation), which vi.mock cannot intercept. Keep the real reference
// counting and substitute only the native bridge it loads.
vi.mock("../../modules/secure-window/secureWindowFocus", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../modules/secure-window/secureWindowFocus")>();
  const controller = actual.createSecureWindowController();
  return {
    ...actual,
    secureWindowController: {
      engage: (deps: Parameters<typeof controller.engage>[0]) =>
        controller.engage({
          ...deps,
          loadModule: () => {
            native.loaded();
            return { enable: native.enable, disable: native.disable };
          },
        }),
    },
  };
});

import {
  resolveSecureWindowHook,
  useSecureWindow,
} from "../../modules/secure-window/useSecureWindow";

function ProtectedScreen() {
  useSecureWindow();
  return null;
}

describe("useSecureWindow", () => {
  beforeEach(() => {
    native.enable.mockClear();
    native.disable.mockClear();
    native.loaded.mockClear();
  });

  it("protects the window while the screen is focused and restores it on blur", async () => {
    const view = render(createElement(ProtectedScreen));
    expect(native.enable).toHaveBeenCalledTimes(1);
    expect(native.disable).not.toHaveBeenCalled();

    view.unmount();
    await Promise.resolve();
    expect(native.disable).toHaveBeenCalledTimes(1);
  });

  it("does nothing on iOS or web", () => {
    // Off Android the hook never reaches expo-router or the native registry.
    for (const platformOS of ["ios", "web"]) {
      const useHook = resolveSecureWindowHook(platformOS);
      function OtherPlatformScreen() {
        useHook();
        return null;
      }
      render(createElement(OtherPlatformScreen)).unmount();
    }
    expect(native.loaded).not.toHaveBeenCalled();
    expect(native.enable).not.toHaveBeenCalled();
  });
});
