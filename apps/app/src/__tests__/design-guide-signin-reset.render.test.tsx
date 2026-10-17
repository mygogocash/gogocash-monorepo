import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * Forgot password, design A (owner picked 2026-10-09, canvas "ลืมรหัสผ่าน"
 * ResetA1–A2): its own step like the code step. Back arrow, lock, one email
 * box, Send reset link; then the envelope, the neutral "if registered" line,
 * where it went, inbox and spam, Back to sign in and the wait for another link.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// The icon stub drops colour; these probes write each icon's name and colour onto the element.
vi.mock("@mobile/theme/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/icons")>();
  const { View } = await import("react-native");
  const probe = (icon: string) =>
    function IconProbe({ color }: { color?: string }) {
      return createElement(View as never, { dataSet: { color, icon } });
    };
  return { ...actual, Lock: probe("Lock"), Mail: probe("Mail") };
});

import { authEmailNoticeMessages } from "@mobile/i18n/toastMessages";
import {
  SignInResetStep,
  type SignInResetProps,
} from "@mobile/screens/guide/signin/SignInResetStep";

function renderStep(overrides: Partial<SignInResetProps> = {}) {
  const reset: SignInResetProps = {
    value: "malee@example.com",
    onChangeText: vi.fn(),
    disabled: false,
    errorText: null,
    canSubmit: true,
    busy: false,
    onSubmit: vi.fn(),
    sentTo: null,
    waitLabel: null,
    onBack: vi.fn(),
    ...overrides,
  };
  render(createElement(SignInResetStep, { reset, title: "Sign in" }));
  return reset;
}

/** Icons on a soft disc match the Home menu icons (owner, 2026-10-15). */
const HOME_MENU_ICON_GREEN = "#00AA80";

function isDisabled(element: HTMLElement): boolean {
  return element.getAttribute("aria-disabled") === "true";
}

describe("Forgot password · design A", () => {
  it("ask > given the step opens > shows back, the title, the email box with the typed address and Send reset link", () => {
    renderStep();

    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(screen.getByText("Sign in")).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Reset your password" }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Enter the email address for your account and we will send you a link to set a new password.",
      ),
    ).toBeTruthy();
    expect(
      (
        screen.getByRole("textbox", {
          name: "Email address",
        }) as HTMLInputElement
      ).value,
    ).toBe("malee@example.com");
    expect(
      isDisabled(screen.getByRole("button", { name: "Send reset link" })),
    ).toBe(false);
  });

  it("ask > given Send reset link > asks the screen to send", () => {
    const reset = renderStep();

    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));

    expect(reset.onSubmit).toHaveBeenCalledTimes(1);
  });

  it("ask > given an empty box > Send reset link stays off", () => {
    renderStep({ value: "", canSubmit: false });

    expect(
      isDisabled(screen.getByRole("button", { name: "Send reset link" })),
    ).toBe(true);
  });

  it("ask > given a bad address > shows the error under the box", () => {
    renderStep({ errorText: "Enter a valid email address." });

    expect(screen.getByRole("alert").textContent).toBe(
      "Enter a valid email address.",
    );
  });

  it("ask > given Back > returns to sign in", () => {
    const reset = renderStep();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(reset.onBack).toHaveBeenCalledTimes(1);
  });

  it("ask > given the wait is still running > Send stays off and the wait shows", () => {
    renderStep({ canSubmit: false, waitLabel: "03:12" });

    expect(
      isDisabled(screen.getByRole("button", { name: "Send reset link" })),
    ).toBe(true);
    expect(screen.getByTestId("guide-signin-reset-wait").textContent).toBe(
      `${authEmailNoticeMessages.resetEmailCooldownLabel} 03:12`,
    );
  });

  it("sent > given a link went out > shows the neutral line, where it went, inbox and spam, Back to sign in and the wait", () => {
    renderStep({ sentTo: "m***@example.com", waitLabel: "04:59" });

    expect(
      screen.getByRole("heading", {
        name: authEmailNoticeMessages.resetEmailSent,
      }),
    ).toBeTruthy();
    expect(screen.getByTestId("guide-signin-reset-sent").textContent).toBe(
      `${authEmailNoticeMessages.resetEmailSentToLabel} m***@example.com`,
    );
    expect(
      screen.getByText(authEmailNoticeMessages.resetEmailInboxHint),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back to sign in" })).toBeTruthy();
    expect(screen.getByTestId("guide-signin-reset-wait").textContent).toBe(
      `${authEmailNoticeMessages.resetEmailCooldownLabel} 04:59`,
    );
    expect(screen.queryByRole("textbox", { name: "Email address" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Send reset link" })).toBeNull();
  });

  it("sent > given Back to sign in > returns to sign in", () => {
    const reset = renderStep({ sentTo: "m***@example.com", waitLabel: "04:59" });

    fireEvent.click(screen.getByRole("button", { name: "Back to sign in" }));

    expect(reset.onBack).toHaveBeenCalledTimes(1);
  });

  it("sent > given the wait is over > Send reset link comes back as a link", () => {
    const reset = renderStep({ sentTo: "m***@example.com" });

    expect(screen.queryByTestId("guide-signin-reset-wait")).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Send reset link" }));

    expect(reset.onSubmit).toHaveBeenCalledTimes(1);
  });

  it("disc icon > given the ask and the sent step > the lock and the envelope are the Home menu icon green", () => {
    renderStep();
    expect(document.querySelector('[data-icon="Lock"]')?.getAttribute("data-color")).toBe(HOME_MENU_ICON_GREEN);
    cleanup();

    renderStep({ sentTo: "m***@example.com" });
    expect(document.querySelector('[data-icon="Mail"]')?.getAttribute("data-color")).toBe(HOME_MENU_ICON_GREEN);
  });
});
