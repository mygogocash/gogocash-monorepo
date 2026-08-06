import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const pathnameState = vi.hoisted(() => ({ pathname: "/" }));
const sessionState = vi.hoisted(() => ({
  session: null as { avatar_url?: string; username?: string } | null,
}));
/*
 * Owner call 2026-08-06 — the Profile slot now has four states, so "a signed-in
 * member" has to be stated rather than implied. These tests previously mocked
 * only the session snapshot; the component did not consult auth at all, so they
 * passed while describing a member who was never actually signed in.
 */
const authState = vi.hoisted(() => ({ isAuthed: true, ready: true }));

vi.mock("expo-router", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    navigate: vi.fn(),
  }),
  usePathname: () => pathnameState.pathname,
  useLocalSearchParams: () => ({}),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => sessionState.session,
}));

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => authState,
}));

import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";

/*
 * #1409 — the member's photo vanished from the nav as soon as they left Profile.
 *
 * `BottomNavIcon` gated the avatar on `name === "profile" && active`, so every
 * other tab fell through to the generic person icon. Both halves of that
 * condition looked reasonable in isolation; together they meant the avatar was
 * only ever visible on the one screen where the member least needs telling who
 * they are signed in as. On Home, GoGoLink, Wallet and Quest it read as having
 * been signed out.
 *
 * The avatar was never screen-scoped data — `avatarUrl` is passed on EVERY tab
 * from the shared session snapshot, and `ProfileAvatarImage` already falls back
 * to the bundled asset when there is no photo. Only the render gate was wrong.
 */
describe("bottom nav profile avatar (#1409)", () => {
  beforeEach(() => {
    pathnameState.pathname = "/";
    sessionState.session = { avatar_url: "https://cdn.example/me.png" };
    authState.isAuthed = true;
    authState.ready = true;
  });

  it("#1409 > given a signed-in member on Home > then the nav still shows their photo", () => {
    pathnameState.pathname = "/";
    render(createElement(CustomerMobileBottomNav));

    expect(screen.getByLabelText("Profile avatar")).toBeTruthy();
  });

  it("#1409 > given the member is on Profile > then the photo is shown there too", () => {
    pathnameState.pathname = "/profile";
    render(createElement(CustomerMobileBottomNav));

    expect(screen.getByLabelText("Profile avatar")).toBeTruthy();
  });

  it("#1409 > given the member is on Wallet > then the photo does not fall back to the generic icon", () => {
    pathnameState.pathname = "/wallet";
    render(createElement(CustomerMobileBottomNav));

    expect(screen.getByLabelText("Profile avatar")).toBeTruthy();
  });

  /*
   * A session with no photo must still render the avatar component, not the
   * generic icon — ProfileAvatarImage owns the bundled fallback, and routing
   * around it is what made the nav inconsistent in the first place.
   */
  it("#1409 > given a signed-in member with no photo > then the avatar component still owns the slot", () => {
    // No username either, so resolveProfileInitials returns null rather than
    // initials cut from a masked phone — the bundled portrait stays the fallback.
    sessionState.session = {};
    render(createElement(CustomerMobileBottomNav));

    expect(screen.getByLabelText("Profile avatar")).toBeTruthy();
  });
});

describe("bottom nav profile — the other three states", () => {
  beforeEach(() => {
    pathnameState.pathname = "/";
    authState.isAuthed = true;
    authState.ready = true;
  });

  it("signed out > given no account > then no profile photo is rendered", () => {
    authState.isAuthed = false;
    sessionState.session = null;
    render(createElement(CustomerMobileBottomNav));

    // The generic outline replaces it; a photo here reads as being signed in.
    expect(screen.queryByLabelText("Profile avatar")).toBeNull();
    expect(screen.queryByLabelText("Profile initials")).toBeNull();
  });

  it("signed in with a username but no photo > then initials own the slot", () => {
    sessionState.session = { username: "Kunanon Jarat" };
    render(createElement(CustomerMobileBottomNav));

    expect(screen.getByLabelText("Profile initials")).toBeTruthy();
    expect(screen.queryByLabelText("Profile avatar")).toBeNull();
  });

  it("auth not resolved > given a pending session > then neither state is guessed", () => {
    authState.ready = false;
    authState.isAuthed = false;
    sessionState.session = null;
    render(createElement(CustomerMobileBottomNav));

    expect(screen.queryByLabelText("Profile avatar")).toBeNull();
    expect(screen.queryByLabelText("Profile initials")).toBeNull();
  });
});
