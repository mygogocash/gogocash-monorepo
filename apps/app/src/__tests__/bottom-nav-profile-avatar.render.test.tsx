import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const pathnameState = vi.hoisted(() => ({ pathname: "/" }));
const sessionState = vi.hoisted(() => ({
  session: null as { avatar_url?: string } | null,
}));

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
    sessionState.session = {};
    render(createElement(CustomerMobileBottomNav));

    expect(screen.getByLabelText("Profile avatar")).toBeTruthy();
  });
});
