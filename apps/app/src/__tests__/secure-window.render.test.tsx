import { createElement, useEffect, type EffectCallback } from "react";
import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    enable: vi.fn(async () => undefined),
    disable: vi.fn(async () => undefined),
    loaded: vi.fn(),
    listeners,
    addListener: vi.fn((_eventName: "onObscuredTouch", listener: () => void) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    }),
  };
});
const platform = vi.hoisted(() => ({ OS: "android" }));
// Drives the controller's throttle clock so the 3 s window is deterministic.
const clock = vi.hoisted(() => ({ now: 0 }));

// The render harness stubs useCopy to an English passthrough. Render in Thai
// through the real catalogue so the notice is proven localized, not just shown.
vi.mock("@mobile/i18n/useCopy", async () => {
  const { translateCopy } = await import("@mobile/i18n/messages");
  return {
    useCopy: () => (english: string) => translateCopy(english, "th"),
  };
});

// Same as toast.render.test: a deterministic reduced-motion flag so the toast
// host mounts without AccessibilityInfo plumbing.
vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => true,
}));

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
  const controller = actual.createSecureWindowController({ now: () => clock.now });
  return {
    ...actual,
    secureWindowController: {
      engage: (deps: Parameters<typeof controller.engage>[0]) =>
        controller.engage({
          ...deps,
          loadModule: () => {
            native.loaded();
            return {
              enable: native.enable,
              disable: native.disable,
              addListener: native.addListener,
            };
          },
        }),
    },
  };
});

import { ToastProvider } from "@mobile/components/Toast";
import { ToastContext } from "@mobile/hooks/useToast";
import {
  resolveSecureWindowHook,
  useSecureWindow,
} from "../../modules/secure-window/useSecureWindow";

const NOTICE_TH = "ปิดแอปกรองแสงหน้าจอหรือแอปที่แสดงทับแอปอื่นเพื่อดำเนินการต่อ";

/** What the native bridge does when the window drops an obscured touch. */
function emitObscuredTouch() {
  act(() => {
    for (const listener of [...native.listeners]) listener();
  });
}

function ProtectedScreen() {
  useSecureWindow();
  return null;
}

describe("useSecureWindow", () => {
  beforeEach(() => {
    native.enable.mockClear();
    native.disable.mockClear();
    native.loaded.mockClear();
    native.addListener.mockClear();
    native.listeners.clear();
    clock.now = 0;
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

  it("explains a dropped touch once per throttle window while focused, and says nothing after blur", async () => {
    const show = vi.fn();
    const view = render(
      createElement(ToastContext.Provider, { value: { show } }, createElement(ProtectedScreen)),
    );
    expect(native.addListener).toHaveBeenCalledTimes(1);

    emitObscuredTouch();
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith(NOTICE_TH, { variant: "error" });

    clock.now = 2_999;
    emitObscuredTouch();
    expect(show).toHaveBeenCalledTimes(1);

    clock.now = 3_000;
    emitObscuredTouch();
    expect(show).toHaveBeenCalledTimes(2);

    view.unmount();
    await Promise.resolve();
    expect(native.listeners.size).toBe(0);
    clock.now = 60_000;
    emitObscuredTouch();
    expect(show).toHaveBeenCalledTimes(2);
  });

  it("shows the localized notice through the app toast", () => {
    render(createElement(ToastProvider, {}, createElement(ProtectedScreen)));
    expect(screen.queryByText(NOTICE_TH)).toBeNull();
    emitObscuredTouch();
    expect(screen.getByText(NOTICE_TH)).toBeTruthy();
  });

  it("stays a silent protection when no toast host is mounted", () => {
    render(createElement(ProtectedScreen));
    expect(() => emitObscuredTouch()).not.toThrow();
    expect(native.enable).toHaveBeenCalledTimes(1);
  });
});
