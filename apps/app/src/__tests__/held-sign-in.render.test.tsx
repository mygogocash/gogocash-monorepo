import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HELD_SIGN_IN_FALLBACK_MS, useHeldSignIn } from "@mobile/screens/guide/signin/useHeldSignIn";

// The sign-in held behind the "Before you sign in" sheet. On iOS the LINE SDK
// presents its Safari page on the top view controller; while the sheet is still
// fading out UIKit refuses it and sign-in hangs. So on iOS the held sign-in waits
// for the sheet's dismissal (with a fallback); elsewhere it runs at once.

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useHeldSignIn", () => {
  it("given iOS > then the held sign-in runs only after the sheet reports it has closed", () => {
    const run = vi.fn();
    const { result } = renderHook(() => useHeldSignIn<string>({ run, waitForDismiss: true }));

    act(() => result.current.hold("line"));
    expect(result.current.open).toBe(true);
    act(() => result.current.accept());

    // The sheet starts closing but stays mounted, and nothing has run yet.
    expect(result.current.open).toBe(false);
    expect(result.current.held).toBe("line");
    expect(run).not.toHaveBeenCalled();

    act(() => result.current.onDismissed());
    expect(run).toHaveBeenCalledExactlyOnceWith("line");
    expect(result.current.held).toBeNull();

    // A late fallback does not run it twice.
    act(() => vi.advanceTimersByTime(HELD_SIGN_IN_FALLBACK_MS + 1));
    expect(run).toHaveBeenCalledOnce();
  });

  it("given iOS and a dismissal that never reports > then the fallback runs it once", () => {
    const run = vi.fn();
    const { result } = renderHook(() => useHeldSignIn<string>({ run, waitForDismiss: true }));

    act(() => result.current.hold("line"));
    act(() => result.current.accept());
    act(() => vi.advanceTimersByTime(HELD_SIGN_IN_FALLBACK_MS + 1));

    expect(run).toHaveBeenCalledExactlyOnceWith("line");
    expect(result.current.held).toBeNull();
  });

  it("given the web or Android > then it runs at once, as before", () => {
    const run = vi.fn();
    const { result } = renderHook(() => useHeldSignIn<string>({ run, waitForDismiss: false }));

    act(() => result.current.hold("phone"));
    act(() => result.current.accept());

    expect(run).toHaveBeenCalledExactlyOnceWith("phone");
    expect(result.current.held).toBeNull();
  });

  it("given the sheet is closed without accepting > then nothing runs", () => {
    const run = vi.fn();
    const { result } = renderHook(() => useHeldSignIn<string>({ run, waitForDismiss: true }));

    act(() => result.current.hold("line"));
    act(() => result.current.close());
    act(() => result.current.onDismissed());
    act(() => vi.advanceTimersByTime(HELD_SIGN_IN_FALLBACK_MS + 1));

    expect(run).not.toHaveBeenCalled();
    expect(result.current.held).toBeNull();
  });
});
