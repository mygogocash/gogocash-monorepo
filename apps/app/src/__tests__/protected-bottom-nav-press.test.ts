import { afterEach, describe, expect, it, vi } from "vitest";

const gate = { signsInInPlace: false };
vi.mock("@mobile/navigation/profileTabSignIn", () => ({
  profileTabSignsInInPlace: () => gate.signsInInPlace,
}));

import {
  isProtectedBottomNavHref,
  queueProtectedBottomNavWhileSessionHydrates,
} from "../auth/protectedBottomNavPress";

describe("queueProtectedBottomNavWhileSessionHydrates", () => {
  afterEach(() => {
    gate.signsInInPlace = false;
  });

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

  it("given the new sign-in design > when a logged-out member taps Profile > then the Profile tab opens, so sign-in keeps the tab bar", () => {
    // Owner, 2026-10-19: the tab menu should also show when Profile is tapped.
    // (tabs)/profile.tsx renders sign-in in place; /login sits outside (tabs).
    gate.signsInInPlace = true;
    expect(
      queueProtectedBottomNavWhileSessionHydrates("/profile", { isAuthed: false, ready: true }),
    ).toBe("/profile");
    // Wallet keeps its login redirect.
    expect(
      queueProtectedBottomNavWhileSessionHydrates("/wallet", { isAuthed: false, ready: true }),
    ).toBe("/login?callbackUrl=%2Fwallet");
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
  });
});
