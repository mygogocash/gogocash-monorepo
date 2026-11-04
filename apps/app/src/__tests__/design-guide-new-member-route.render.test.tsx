import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * /welcome in the local design mix: the new-member page (design A) instead of
 * the team's "You're in". Dev builds only. It wires the page to the real
 * photo upload, the real profile save and the real add-payout page.
 */
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const h = vi.hoisted(() => ({
  guard: { isAuthed: true, ready: true },
  session: {
    _id: "customer-1",
    access_token: "backend-access-token",
    username: "",
  } as Record<string, unknown> | null,
  pickAndUpload: vi.fn(),
  persist: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("expo-router", async () => ({
  Redirect: ({ href }: { href: string }) =>
    createElement("div", { "data-href": href, "data-testid": "redirect" }),
  useFocusEffect: (await import("@mobile/test-support/routeFocusStub"))
    .useFocusEffectStub,
  useRouter: () => ({ back: vi.fn(), push: h.push, replace: h.replace }),
  usePathname: () => "/welcome",
}));

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => h.guard,
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => h.session,
}));

vi.mock("@mobile/hooks/useProfileAvatarUpload", () => ({
  useProfileAvatarUpload: () => ({
    avatarUrl: null,
    pickAndUpload: h.pickAndUpload,
    uploading: false,
  }),
}));

vi.mock("@mobile/account/persistProfileUpdate", () => ({
  persistProfileUpdate: h.persist,
}));

import WelcomeRoute from "../../app/welcome";
import { resetYoureInLatchForTests } from "@mobile/screens/v2/auth/youreInLatch";

function renderRoute() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(WelcomeRoute),
    ),
  );
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideNewMember";
  resetYoureInLatchForTests();
  h.guard = { isAuthed: true, ready: true };
  h.session = {
    _id: "customer-1",
    access_token: "backend-access-token",
    username: "",
  };
  h.pickAndUpload.mockReset();
  h.persist.mockReset();
  h.persist.mockResolvedValue({ _id: "customer-1", username: "มะลิ" });
  h.push.mockReset();
  h.replace.mockReset();
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("/welcome · new member page in the design mix", () => {
  it("route > given a signed-in member > shows the new-member page", () => {
    renderRoute();

    expect(screen.getByText("Set up your profile")).toBeTruthy();
  });

  it("route > given a signed-out visitor > goes to Home", () => {
    h.guard = { isAuthed: false, ready: true };
    renderRoute();

    expect(screen.getByTestId("redirect").getAttribute("data-href")).toBe("/");
  });

  it("photo > given a tap > uses the real photo upload", () => {
    renderRoute();

    fireEvent.click(screen.getByRole("button", { name: "Add profile photo" }));

    expect(h.pickAndUpload).toHaveBeenCalledTimes(1);
  });

  it("username > given a new name > saves it to the profile for this account", async () => {
    renderRoute();
    const field = screen.getByRole("textbox", { name: "Username" });

    fireEvent.change(field, { target: { value: "มะลิ" } });
    await act(async () => {
      fireEvent.blur(field);
    });

    expect(h.persist).toHaveBeenCalledTimes(1);
    const [, payload, identity] = h.persist.mock.calls[0];
    expect(payload).toEqual({ username: "มะลิ" });
    expect(identity).toBeTruthy();
  });

  it("payout row > opens the real add-payout page, marked as coming from here", async () => {
    renderRoute();

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: /Add a payout method/ }),
      );
    });

    expect(h.push).toHaveBeenCalledWith("/method/create?from=new-member");
  });

  it("start > replaces the page with Home", async () => {
    renderRoute();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start shopping" }));
    });

    expect(h.replace).toHaveBeenCalledWith("/");
  });

  it("mix off > keeps today's /welcome (no fresh sign-up, so Home)", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    renderRoute();

    expect(screen.queryByText("Set up your profile")).toBeNull();
    expect(screen.getByTestId("redirect").getAttribute("data-href")).toBe("/");
  });
});
