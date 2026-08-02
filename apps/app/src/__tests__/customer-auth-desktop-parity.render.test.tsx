import { createElement, type ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("expo-router", () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    navigate: vi.fn(),
  }),
  usePathname: () => "/login",
  useLocalSearchParams: () => ({}),
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";

function renderAuth(mode: "login" | "register", withToast = false) {
  const screenEl = createElement(CustomerAuthScreen, { mode });
  if (!withToast) {
    return render(screenEl);
  }
  return render(createElement(ToastProvider, {}, screenEl));
}

describe("CustomerAuthScreen — login/register link and social stubs", () => {
  it("given login mode > then hides the Create new account link (founder: disabled for launch)", () => {
    renderAuth("login");
    expect(screen.queryByText("Create new account")).toBeNull();
  });

  it("given register mode > then still shows the Already have an account link back to login", () => {
    renderAuth("register");
    expect(screen.getByText("Already have an account")).toBeTruthy();
  });

  it("given live Google auth inside ToastProvider > then both consent gates make it actionable", () => {
    renderAuth("login", true);
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "I have read and understand Privacy Notice and Terms of Service",
      }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "I confirm I am at least 20 years of age and have legal capacity to enter into a binding contract under Thai law.",
      }),
    );
    const google = screen.getByRole("button", { name: "Google" });
    expect(google.getAttribute("aria-disabled")).not.toBe("true");
    expect(screen.queryByText("Coming soon")).toBeNull();
  });
});
