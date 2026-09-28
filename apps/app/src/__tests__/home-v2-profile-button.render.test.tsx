import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  push: vi.fn(),
  authed: false,
  ready: true,
  session: null as Record<string, string> | null,
}));
vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({ push: state.push, navigate: state.push }),
  };
});
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: state.ready, isAuthed: state.authed }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => state.session,
}));

import {
  HomeV2ProfileButton,
  resolveHomeV2ProfileAvatar,
  resolveHomeV2ProfileTarget,
} from "@mobile/screens/home/HomeV2ProfileButton";

const GOGOPASS_FLAG = process.env.EXPO_PUBLIC_ENABLE_GOGOPASS;

beforeEach(() => {
  state.push.mockReset();
  state.authed = false;
  state.ready = true;
  state.session = null;
  // GoGoPass fails closed: only "1" shows member rings (brief section 9).
  process.env.EXPO_PUBLIC_ENABLE_GOGOPASS = "1";
});
afterEach(() => {
  if (GOGOPASS_FLAG === undefined) delete process.env.EXPO_PUBLIC_ENABLE_GOGOPASS;
  else process.env.EXPO_PUBLIC_ENABLE_GOGOPASS = GOGOPASS_FLAG;
});

describe("Home v2 profile button", () => {
  it("gives a guest the person glyph and sends them through login back to Me", () => {
    render(<HomeV2ProfileButton />);
    const button = screen.getByRole("button", { name: "Profile" });
    expect(screen.getByTestId("home-v2-profile-glyph")).toBeTruthy();
    expect(screen.queryByTestId("home-v2-profile-initials")).toBeNull();
    expect(screen.queryByTestId("home-v2-profile-photo")).toBeNull();
    fireEvent.click(button);
    expect(state.push).toHaveBeenCalledWith("/login?callbackUrl=%2Fprofile");
  });

  it("never shows a stale session's initials while signed out or still hydrating", () => {
    state.session = { username: "Ana Lim", access_token: "t" };
    state.ready = false;
    state.authed = true;
    render(<HomeV2ProfileButton />);
    expect(screen.queryByText("AL")).toBeNull();
    expect(screen.getByTestId("home-v2-profile-glyph")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Profile" }));
    expect(state.push).toHaveBeenCalledWith("/login?callbackUrl=%2Fprofile");
  });

  it("shows a member's initials on the disc and opens Me", () => {
    state.authed = true;
    state.session = { username: "Ana Lim", access_token: "t" };
    render(<HomeV2ProfileButton />);
    expect(screen.getByTestId("home-v2-profile-initials").textContent).toBe("AL");
    fireEvent.click(screen.getByRole("button", { name: "Profile" }));
    expect(state.push).toHaveBeenCalledWith("/profile");
  });

  it("prefers the session photo over initials", () => {
    state.authed = true;
    state.session = {
      username: "Ana Lim",
      avatar_url: "https://cdn.test/ana.png",
      access_token: "t",
    };
    render(<HomeV2ProfileButton />);
    expect(screen.getByTestId("home-v2-profile-photo")).toBeTruthy();
    expect(screen.queryByTestId("home-v2-profile-initials")).toBeNull();
    // The avatar is decoration inside one labelled button, not a second stop.
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("falls back to the glyph for a member with neither photo nor name", () => {
    state.authed = true;
    state.session = { access_token: "t" };
    render(<HomeV2ProfileButton />);
    expect(screen.getByTestId("home-v2-profile-glyph")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Profile" }));
    expect(state.push).toHaveBeenCalledWith("/profile");
  });
});

describe("Home v2 profile avatar rules", () => {
  it("rings a GoGoPass subscriber only while GoGoPass is enabled, like the Me card", () => {
    const session = { username: "Ana", membership_tier: "gogopass" };
    expect(resolveHomeV2ProfileAvatar(session, true)).toEqual({
      kind: "initials",
      initials: "A",
      subscriber: true,
    });
    expect(
      resolveHomeV2ProfileAvatar({ ...session, membership_tier: "gogopass-pro" }, true),
    ).toMatchObject({ subscriber: true });
    expect(
      resolveHomeV2ProfileAvatar({ ...session, membership_tier: "free" }, true),
    ).toMatchObject({ subscriber: false });
    process.env.EXPO_PUBLIC_ENABLE_GOGOPASS = "0";
    expect(resolveHomeV2ProfileAvatar(session, true)).toMatchObject({ subscriber: false });
  });

  it("gives guests no member state at all", () => {
    expect(
      resolveHomeV2ProfileAvatar(
        { username: "Ana", avatar_url: "https://cdn.test/a.png", membership_tier: "gogopass" },
        false,
      ),
    ).toEqual({ kind: "guest" });
  });

  it("targets Me for members and the guarded login redirect for guests", () => {
    expect(resolveHomeV2ProfileTarget(true)).toBe("/profile");
    expect(resolveHomeV2ProfileTarget(false)).toBe("/login?callbackUrl=%2Fprofile");
  });
});
