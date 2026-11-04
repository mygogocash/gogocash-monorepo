import { createElement } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The reset-link page's own rules (owner picked A, 2026-10-09): it checks the
 * link's code, saves the new password with it, and hands the address to the
 * sign-in page. A dead link asks for the address and a new link instead.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const routerReplace = vi.fn();
let params: Record<string, string | undefined> = {};
vi.mock("expo-router", () => ({
  Redirect: ({ href }: { href: string }) =>
    createElement("div", { "data-testid": "redirect", "data-href": href }),
  useRouter: () => ({ replace: routerReplace, push: vi.fn(), back: vi.fn() }),
  useLocalSearchParams: () => params,
}));

const checkPasswordResetCode = vi.fn();
const setPasswordFromResetCode = vi.fn();
vi.mock("@mobile/auth/emailPasswordAuth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/auth/emailPasswordAuth")>()),
  checkPasswordResetCode: (...args: unknown[]) =>
    checkPasswordResetCode(...args),
  setPasswordFromResetCode: (...args: unknown[]) =>
    setPasswordFromResetCode(...args),
}));

import { ResetLinkRoute } from "@mobile/screens/guide/resetLink/ResetLinkRoute";
import {
  peekSignInHandoff,
  spendSignInHandoff,
} from "@mobile/screens/guide/resetLink/signInHandoff";

const LIVE = { mode: "resetPassword", oobCode: "CODE-1" };

function goLive() {
  vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
  vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");
}

async function openPage() {
  render(createElement(ResetLinkRoute));
  // The route loads the auth module with a dynamic import; wait for it to settle.
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

function typePassword(value: string) {
  fireEvent.change(screen.getByLabelText("Your new password"), {
    target: { value },
  });
}

function deadHeading() {
  return screen.queryByRole("heading", {
    name: "This link has expired or was already used",
  });
}

// Load the (mocked) auth module once up front: its first load pulls in the
// Firebase SDK behind the mock and outlasts a single render tick.
beforeAll(async () => {
  await import("@mobile/auth/emailPasswordAuth");
});

beforeEach(() => {
  params = { ...LIVE };
  routerReplace.mockReset();
  checkPasswordResetCode.mockReset().mockResolvedValue("malee@example.com");
  setPasswordFromResetCode.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  spendSignInHandoff();
});

describe("Reset link page · rules", () => {
  it("live > given a live link > checks its code and shows that member's address", async () => {
    goLive();
    await openPage();

    expect(checkPasswordResetCode).toHaveBeenCalledWith("CODE-1");
    expect(screen.getByTestId("reset-link-for").textContent).toBe(
      "For malee@example.com",
    );
  });

  it("live > given 6 characters and Save > saves with the link's code, then says Password updated", async () => {
    goLive();
    await openPage();

    typePassword("NewPass2026");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save new password" }));
      await vi.dynamicImportSettled();
    });

    expect(setPasswordFromResetCode).toHaveBeenCalledWith(
      "CODE-1",
      "NewPass2026",
    );
    expect(
      screen.getByRole("heading", { name: "Password updated" }),
    ).toBeTruthy();
  });

  it("done > given Sign in > hands the address to email sign-in and opens it", async () => {
    goLive();
    await openPage();
    typePassword("NewPass2026");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save new password" }));
      await vi.dynamicImportSettled();
    });

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(peekSignInHandoff()).toEqual({
      email: "malee@example.com",
      then: "signIn",
    });
    expect(routerReplace).toHaveBeenCalledWith("/login");
  });

  it("live > given an old or used link > the old-link page", async () => {
    goLive();
    checkPasswordResetCode.mockRejectedValue(
      Object.assign(new Error("expired"), { code: "auth/expired-action-code" }),
    );
    await openPage();

    expect(deadHeading()).toBeTruthy();
  });

  it("live > given the link dies while saving > the old-link page", async () => {
    goLive();
    setPasswordFromResetCode.mockRejectedValue(
      Object.assign(new Error("used"), { code: "auth/invalid-action-code" }),
    );
    await openPage();
    typePassword("NewPass2026");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save new password" }));
      await vi.dynamicImportSettled();
    });

    expect(deadHeading()).toBeTruthy();
  });

  it("live > given the save fails another way > stays and says so", async () => {
    goLive();
    setPasswordFromResetCode.mockRejectedValue(
      Object.assign(new Error("offline"), {
        code: "auth/network-request-failed",
      }),
    );
    await openPage();
    typePassword("NewPass2026");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save new password" }));
      await vi.dynamicImportSettled();
    });

    expect(screen.getByRole("alert").textContent).toBeTruthy();
    expect(screen.getByLabelText("Your new password")).toBeTruthy();
  });

  it("dead > given an address and Request a new link > hands it to Forgot password and opens sign-in", async () => {
    goLive();
    checkPasswordResetCode.mockRejectedValue(
      Object.assign(new Error("expired"), { code: "auth/expired-action-code" }),
    );
    await openPage();

    fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
      target: { value: " malee@example.com " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Request a new link" }));

    expect(peekSignInHandoff()).toEqual({
      email: "malee@example.com",
      then: "newLink",
    });
    expect(routerReplace).toHaveBeenCalledWith("/login");
  });

  it("any build > given another kind of link or no code > the old-link page, nothing checked", async () => {
    goLive();
    params = { mode: "verifyEmail", oobCode: "CODE-1" };
    await openPage();

    expect(deadHeading()).toBeTruthy();
    expect(checkPasswordResetCode).not.toHaveBeenCalled();
  });

  it("local demo build > given a link > opens the form for the demo address without calling Google", async () => {
    await openPage();

    await waitFor(() => {
      expect(screen.getByTestId("reset-link-for").textContent).toBe(
        "For member@example.com",
      );
    });
    expect(checkPasswordResetCode).not.toHaveBeenCalled();
  });

  it("local demo build > given the code expired > the old-link page", async () => {
    params = { mode: "resetPassword", oobCode: "expired" };
    await openPage();

    expect(deadHeading()).toBeTruthy();
  });
});

describe("/auth/action", () => {
  afterEach(() => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
  });

  it("route > given the mix piece is on > shows the reset-link page", async () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "guideResetLink";
    const { default: AuthActionRoute } = await import("../../app/auth/action");

    render(createElement(AuthActionRoute));
    // The route loads the auth module with a dynamic import; wait for it to settle.
  await act(async () => {
    await vi.dynamicImportSettled();
  });

    expect(screen.getByTestId("reset-link-screen")).toBeTruthy();
  });

  it("route > given the mix is off > goes Home", async () => {
    const { default: AuthActionRoute } = await import("../../app/auth/action");

    render(createElement(AuthActionRoute));

    expect(screen.queryByTestId("reset-link-screen")).toBeNull();
    expect(screen.getByTestId("redirect").getAttribute("data-href")).toBe("/");
  });
});
