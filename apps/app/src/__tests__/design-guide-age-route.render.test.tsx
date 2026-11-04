import { createElement } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Age check, design B wired to the real page (owner picked 2026-10-09): the
 * same age rule, the same save and the same "never ask again" as today,
 * through the new box + wheel page. Phone width only; the mix piece is
 * "guideAge".
 */
const nav = vi.hoisted(() => ({ back: vi.fn(), canGoBack: true, navigate: vi.fn(), replace: vi.fn() }));
const seams = vi.hoisted(() => ({
  env: { accountDataSource: "backend", apiUrl: "https://api.test" } as {
    accountDataSource: string;
    apiUrl: string;
  },
  stored: { isLoading: false, verifiedBirthdate: null as string | null },
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: 390 }),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({ back: nav.back, canGoBack: () => nav.canGoBack, navigate: nav.navigate, push: vi.fn(), replace: nav.replace }),
  };
});

vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return { ...actual, getMobileEnv: () => ({ ...actual.getMobileEnv(), ...seams.env }) };
});

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({ _id: "age-user", access_token: "age-user-token" }),
}));

vi.mock("@mobile/account/useStoredAgeVerification", () => ({
  useStoredAgeVerification: () => seams.stored,
}));

vi.mock("@mobile/account/ageVerificationResource", () => ({
  persistVerifiedBirthdate: vi.fn().mockResolvedValue(undefined),
}));

import { persistVerifiedBirthdate } from "@mobile/account/ageVerificationResource";
import { CustomerAgeVerificationScreen } from "@mobile/screens/CustomerAgeVerificationScreen";

function pick(year: number, month: number, day: number) {
  fireEvent.click(screen.getByTestId("age-date-box"));
  fireEvent.click(screen.getByTestId(`age-wheel-year-${year}`));
  fireEvent.click(screen.getByTestId(`age-wheel-month-${month}`));
  fireEvent.click(screen.getByTestId(`age-wheel-day-${day}`));
  fireEvent.click(screen.getByRole("button", { name: "OK" }));
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideAge";
  seams.env = { accountDataSource: "backend", apiUrl: "https://api.test" };
  seams.stored = { isLoading: false, verifiedBirthdate: null };
  nav.navigate.mockReset();
  nav.back.mockReset();
  nav.replace.mockReset();
  nav.canGoBack = true;
  vi.mocked(persistVerifiedBirthdate).mockClear();
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("Age check · design B on the real page", () => {
  it("mix on > given a phone > shows the new page instead of today's card", () => {
    render(createElement(CustomerAgeVerificationScreen));

    expect(screen.getByTestId("age-guide-screen")).toBeTruthy();
  });

  it("mix off > given a phone > keeps today's page", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    render(createElement(CustomerAgeVerificationScreen));

    expect(screen.queryByTestId("age-guide-screen")).toBeNull();
  });

  it("verify > given a date of 20 or older > saves it as today's ISO date and shows done", async () => {
    render(createElement(CustomerAgeVerificationScreen));

    pick(1995, 1, 18);
    await act(async () => {
      fireEvent.click(screen.getByTestId("age-verify"));
    });

    expect(persistVerifiedBirthdate).toHaveBeenCalledWith(
      "https://api.test",
      "1995-02-18",
      expect.objectContaining({ accountId: "age-user" }),
    );
    await waitFor(() => expect(screen.getByTestId("age-done-date").textContent).toContain("18 February 1995"));
    expect(screen.getByText("Verification complete")).toBeTruthy();
  });

  it("verify > given a date under 20 > never saves and says why", () => {
    render(createElement(CustomerAgeVerificationScreen));

    pick(2009, 2, 3);

    expect(screen.getByRole("alert").textContent).toBe("You must be at least 20 years old to continue.");
    fireEvent.click(screen.getByTestId("age-verify"));
    expect(persistVerifiedBirthdate).not.toHaveBeenCalled();
  });

  it("verify > given a save that fails > tells the member and keeps the date", async () => {
    vi.mocked(persistVerifiedBirthdate).mockRejectedValueOnce(new Error("offline"));
    render(createElement(CustomerAgeVerificationScreen));

    pick(1995, 1, 18);
    await act(async () => {
      fireEvent.click(screen.getByTestId("age-verify"));
    });

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "We could not save your verification. Please try again.",
      ),
    );
    expect(screen.getByTestId("age-date-box").textContent).toContain("18 February 1995");
  });

  it("done > given a stored verified date > shows it locked and never asks again", () => {
    seams.stored = { isLoading: false, verifiedBirthdate: "18-02-1995" };
    render(createElement(CustomerAgeVerificationScreen));

    expect(screen.getByText("Your age is already verified. You will not be asked again.")).toBeTruthy();
    expect(screen.getByTestId("age-done-date").textContent).toContain("18 February 1995");
    expect(screen.queryByTestId("age-date-box")).toBeNull();
  });

  it("back > given a page behind > goes back the phone's way, as Personal information does (owner, 2026-10-18)", () => {
    render(createElement(CustomerAgeVerificationScreen));

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(nav.back).toHaveBeenCalledTimes(1);
    expect(nav.navigate).not.toHaveBeenCalled();
  });

  it("back > given nothing behind (a link opened the page) > Profile takes its place", () => {
    nav.canGoBack = false;
    render(createElement(CustomerAgeVerificationScreen));

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(nav.replace).toHaveBeenCalledWith("/profile");
    expect(nav.back).not.toHaveBeenCalled();
  });
});
