import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { MobileSession } from "@mobile/auth/session";
import {
  useAccountTreeKey,
  useAccountTreeKeyForSession,
} from "@mobile/providers/accountTreeKey";

/*
 * AppProviders keys the whole router tree on this value, so every change
 * remounts every mounted screen. Signing in used to change it, which on
 * Android froze the JS thread for seconds right after the first login while
 * the app tore itself down and rebuilt. A signed-out tree holds no account
 * data, so it adopts the first account in place. Switching from one account
 * to another, or signing out, still remounts: that is the isolation the key
 * exists for (#1302).
 */
describe("useAccountTreeKey", () => {
  function renderKey(scope: string | null) {
    return renderHook(({ scope }) => useAccountTreeKey(scope), {
      initialProps: { scope },
    });
  }

  it("given a guest > when they sign in > then the tree is kept", () => {
    const { result, rerender } = renderKey(null);
    const guestKey = result.current;

    rerender({ scope: "member-a" });
    expect(result.current).toBe(guestKey);
  });

  it("given a signed-in member > when the session is refreshed for the same account > then the tree is kept", () => {
    const { result, rerender } = renderKey("member-a");
    const key = result.current;

    rerender({ scope: "member-a" });
    expect(result.current).toBe(key);
  });

  it("given account A > when account B takes over > then the tree remounts", () => {
    const { result, rerender } = renderKey(null);
    rerender({ scope: "member-a" });
    const keyA = result.current;

    rerender({ scope: "member-b" });
    expect(result.current).not.toBe(keyA);
  });

  it("given a session no account id can be read from > when it signs out > then its tree is still dropped", () => {
    // Fixture demo sessions carry an opaque token and no _id. They must not
    // pass for a guest tree, or the next account would inherit their screens.
    const { result, rerender } = renderHook(
      ({ session }) => useAccountTreeKeyForSession(session),
      { initialProps: { session: null as MobileSession | null } },
    );
    const guestKey = result.current;

    rerender({ session: { access_token: "demo-session" } });
    const demoKey = result.current;
    expect(demoKey).toBe(guestKey);

    rerender({ session: null });
    expect(result.current).not.toBe(demoKey);
  });

  it("given account A > when they sign out and B signs in > then A's tree is dropped once and B keeps the guest tree", () => {
    const { result, rerender } = renderKey("member-a");
    const keyA = result.current;

    rerender({ scope: null });
    const guestKey = result.current;
    expect(guestKey).not.toBe(keyA);

    rerender({ scope: "member-b" });
    expect(result.current).toBe(guestKey);
  });
});
