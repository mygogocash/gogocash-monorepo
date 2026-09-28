import { describe, expect, it } from "vitest";

import {
  isProtectedBottomNavHref,
  queueProtectedBottomNavWhileSessionHydrates,
} from "../auth/protectedBottomNavPress";

describe("queueProtectedBottomNavWhileSessionHydrates", () => {
  it("queueProtectedBottomNavWhileSessionHydrates > given session not ready and Wallet tap > then navigates to /wallet for route self-guard", () => {
    expect(
      queueProtectedBottomNavWhileSessionHydrates("/wallet", { isAuthed: false, ready: false }),
    ).toBe("/wallet");
  });

  it("queueProtectedBottomNavWhileSessionHydrates > given ready logged-out Profile tap > then redirects to login callback", () => {
    expect(
      queueProtectedBottomNavWhileSessionHydrates("/profile", { isAuthed: false, ready: true }),
    ).toBe("/login?callbackUrl=%2Fprofile");
  });

  it("queueProtectedBottomNavWhileSessionHydrates > given ready authed Wallet tap > then keeps /wallet", () => {
    expect(
      queueProtectedBottomNavWhileSessionHydrates("/wallet", { isAuthed: true, ready: true }),
    ).toBe("/wallet");
  });

  it("queueProtectedBottomNavWhileSessionHydrates > given public Home href > then returns null (caller keeps default nav)", () => {
    expect(
      queueProtectedBottomNavWhileSessionHydrates("/", { isAuthed: false, ready: false }),
    ).toBeNull();
    expect(isProtectedBottomNavHref("/")).toBe(false);
    expect(isProtectedBottomNavHref("/quest")).toBe(false);
    expect(isProtectedBottomNavHref("/wallet")).toBe(true);
    expect(isProtectedBottomNavHref("/favorite")).toBe(true);
    expect(isProtectedBottomNavHref("/coupons")).toBe(false);
  });

  it("queueProtectedBottomNavWhileSessionHydrates > given the v2 Message tab's /wallet?tab=… landing > then it is guarded like /wallet and keeps the tab", () => {
    expect(isProtectedBottomNavHref("/wallet?tab=messages")).toBe(true);
    expect(isProtectedBottomNavHref("/wallet?tab=promos")).toBe(true);
    expect(
      queueProtectedBottomNavWhileSessionHydrates("/wallet?tab=messages", {
        isAuthed: false,
        ready: true,
      }),
    ).toBe("/login?callbackUrl=%2Fwallet%3Ftab%3Dmessages");
    expect(
      queueProtectedBottomNavWhileSessionHydrates("/wallet?tab=messages", {
        isAuthed: false,
        ready: false,
      }),
    ).toBe("/wallet?tab=messages");
    expect(
      queueProtectedBottomNavWhileSessionHydrates("/wallet?tab=messages", {
        isAuthed: true,
        ready: true,
      }),
    ).toBe("/wallet?tab=messages");
    // The bar's real landing carries its entry point through sign-in.
    expect(
      queueProtectedBottomNavWhileSessionHydrates("/wallet?tab=messages&src=activity_tab", {
        isAuthed: false,
        ready: true,
      }),
    ).toBe("/login?callbackUrl=%2Fwallet%3Ftab%3Dmessages%26src%3Dactivity_tab");
  });
});
