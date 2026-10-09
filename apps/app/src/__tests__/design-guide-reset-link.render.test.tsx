import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * The page a reset email's button opens, design A (owner picked 2026-10-09,
 * canvas "ลิงก์ตั้งรหัสผ่านใหม่ · แบบใหม่" A1–A2 and the old-link page): logo,
 * lock, title, who it is for, one password box with the 6-character rule,
 * Save; then the check, "Password updated" and Sign in.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import {
  ResetLinkGuide,
  type ResetLinkView,
} from "@mobile/screens/guide/resetLink/ResetLinkGuide";

const RULE = "Password must be at least 6 characters.";

function renderView(view: ResetLinkView) {
  render(createElement(ResetLinkGuide, { view }));
}

function formView(
  overrides: Partial<Extract<ResetLinkView, { state: "form" }>> = {},
) {
  const view: Extract<ResetLinkView, { state: "form" }> = {
    state: "form",
    email: "malee@example.com",
    password: "",
    onPasswordChange: vi.fn(),
    errorText: null,
    busy: false,
    onSubmit: vi.fn(),
    ...overrides,
  };
  renderView(view);
  return view;
}

function isDisabled(element: HTMLElement): boolean {
  return element.getAttribute("aria-disabled") === "true";
}

function rule(): HTMLElement {
  return screen.getByTestId("reset-link-rule");
}

describe("Reset link page · design A", () => {
  it("form > given a live link > shows the logo, title, the address, one password box, the rule and Save", () => {
    formView();

    expect(screen.getByLabelText("GoGoCash")).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Reset your password" }),
    ).toBeTruthy();
    expect(screen.getByTestId("reset-link-for").textContent).toBe(
      "For malee@example.com",
    );
    expect(screen.getByLabelText("Your new password")).toBeTruthy();
    expect(rule().textContent).toBe(RULE);
    expect(
      screen.getByRole("button", { name: "Save new password" }),
    ).toBeTruthy();
  });

  it("form > given under 6 characters > the rule stays grey and Save stays off", () => {
    formView({ password: "12345" });

    expect(rule().getAttribute("data-met")).toBe("false");
    expect(
      isDisabled(screen.getByRole("button", { name: "Save new password" })),
    ).toBe(true);
  });

  it("form > given 6 characters > the rule turns green and Save saves", () => {
    const view = formView({ password: "123456" });

    expect(rule().getAttribute("data-met")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Save new password" }));
    expect(view.onSubmit).toHaveBeenCalledTimes(1);
  });

  it("form > given typing > hands each change to the page", () => {
    const view = formView();

    fireEvent.change(screen.getByLabelText("Your new password"), {
      target: { value: "abc" },
    });

    expect(view.onPasswordChange).toHaveBeenCalledWith("abc");
  });

  it("form > given the eye > shows what was typed", () => {
    formView({ password: "123456" });
    const box = screen.getByLabelText("Your new password");
    expect(box.getAttribute("type")).toBe("password");

    fireEvent.click(screen.getByRole("button", { name: "Show password" }));

    expect(box.getAttribute("type")).not.toBe("password");
  });

  it("form > given a failed save > says so under the rule", () => {
    formView({
      password: "123456",
      errorText: "Something went wrong. Please try again.",
    });

    expect(screen.getByRole("alert").textContent).toBe(
      "Something went wrong. Please try again.",
    );
  });

  it("done > given the new password is saved > shows Password updated and Sign in", () => {
    const onSignIn = vi.fn();
    renderView({ state: "done", onSignIn });

    expect(
      screen.getByRole("heading", { name: "Password updated" }),
    ).toBeTruthy();
    expect(screen.getByText("Use it next time you sign in.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onSignIn).toHaveBeenCalledTimes(1);
  });

  it("dead > given an old or used link > says so and asks for the address to send a new one", () => {
    const onAskAgain = vi.fn();
    renderView({
      state: "dead",
      email: "malee@example.com",
      onEmailChange: vi.fn(),
      onAskAgain,
    });

    expect(
      screen.getByRole("heading", {
        name: "This link has expired or was already used",
      }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Enter the email address for your account and we will send you a link to set a new password.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Request a new link" }));
    expect(onAskAgain).toHaveBeenCalledTimes(1);
  });

  it("dead > given an empty box > Request a new link stays off", () => {
    renderView({
      state: "dead",
      email: " ",
      onEmailChange: vi.fn(),
      onAskAgain: vi.fn(),
    });

    expect(
      isDisabled(screen.getByRole("button", { name: "Request a new link" })),
    ).toBe(true);
  });

  it("checking > given the link is being checked > shows only the logo and a spinner", () => {
    renderView({ state: "checking" });

    expect(screen.getByTestId("reset-link-checking")).toBeTruthy();
    expect(screen.queryByRole("heading")).toBeNull();
  });
});
