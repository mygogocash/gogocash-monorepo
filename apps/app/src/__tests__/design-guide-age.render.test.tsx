import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * Age check, design B (owner picked 2026-10-09, canvas "การยืนยันอายุ"
 * B1–B3 + the two shared states): a short page with one birth-date box; the
 * box opens a sheet with a day / month / year wheel and OK. Words and rules
 * are today's: 20 or older, and a confirmed date is never asked again.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import {
  AgeGuide,
  type AgeGuideProps,
} from "@mobile/screens/guide/age/AgeGuide";

const HINT =
  "Use your real birth date. Access is available only for users who are at least 20 years old.";

function renderGuide(overrides: Partial<AgeGuideProps> = {}) {
  const value: AgeGuideProps = {
    busy: false,
    disabled: false,
    isError: false,
    message: HINT,
    onBack: vi.fn(),
    onChange: vi.fn(),
    onVerify: vi.fn(),
    value: "",
    verifiedDate: null,
    ...overrides,
  };
  const view = render(createElement(AgeGuide, value));
  return { value, view };
}

function isDisabled(element: HTMLElement): boolean {
  return element.getAttribute("aria-disabled") === "true";
}

describe("Age check · design B", () => {
  it("page > given nothing picked > shows the section, the page name, today's words and a grey Verify", () => {
    renderGuide();

    expect(screen.getByText("Account")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Age Verification" })).toBeTruthy();
    expect(screen.getByText(/To meet PDPA requirements/)).toBeTruthy();
    expect(screen.getByText("PDPA protected")).toBeTruthy();
    expect(screen.getByTestId("age-date-box").textContent).toContain("Day / Month / Year");
    expect(screen.getByText(HINT)).toBeTruthy();
    expect(isDisabled(screen.getByTestId("age-verify"))).toBe(true);
  });

  it("date box > given a tap > opens the wheel on 1 January 2000 with OK", () => {
    renderGuide();

    fireEvent.click(screen.getByTestId("age-date-box"));

    expect(screen.getByTestId("age-wheel-sheet")).toBeTruthy();
    for (const head of ["Day", "Month", "Year"]) expect(screen.getByText(head)).toBeTruthy();
    for (const picked of ["age-wheel-day-1", "age-wheel-month-0", "age-wheel-year-2000"]) {
      expect(screen.getByTestId(picked).getAttribute("aria-selected")).toBe("true");
    }
    expect(screen.getByRole("button", { name: "OK" })).toBeTruthy();
  });

  it("wheel > given 18 February 1995 picked and OK > hands today's DD-MM-YYYY to the page and closes", () => {
    const { value } = renderGuide();

    fireEvent.click(screen.getByTestId("age-date-box"));
    fireEvent.click(screen.getByTestId("age-wheel-year-1995"));
    fireEvent.click(screen.getByTestId("age-wheel-month-1"));
    fireEvent.click(screen.getByTestId("age-wheel-day-18"));
    fireEvent.click(screen.getByRole("button", { name: "OK" }));

    expect(value.onChange).toHaveBeenCalledWith("18-02-1995");
    expect(screen.queryByTestId("age-wheel-sheet")).toBeNull();
  });

  it("wheel > given the 31st then February > drops the day to the month's last day", () => {
    const { value } = renderGuide({ value: "31-01-1995" });

    fireEvent.click(screen.getByTestId("age-date-box"));
    fireEvent.click(screen.getByTestId("age-wheel-month-1"));

    expect(screen.queryByTestId("age-wheel-day-31")).toBeNull();
    expect(screen.getByTestId("age-wheel-day-28").getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(value.onChange).toHaveBeenCalledWith("28-02-1995");
  });

  it("wheel > given the close button > keeps the date as it was", () => {
    const { value } = renderGuide();

    fireEvent.click(screen.getByTestId("age-date-box"));
    fireEvent.click(screen.getByTestId("age-wheel-year-1995"));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(value.onChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("age-wheel-sheet")).toBeNull();
  });

  it("page > given a picked date of 20 or older > shows it in words and Verify is ready", () => {
    const { value } = renderGuide({ value: "18-02-1995" });

    expect(screen.getByTestId("age-date-box").textContent).toContain("18 February 1995");
    const verify = screen.getByTestId("age-verify");
    expect(isDisabled(verify)).toBe(false);
    fireEvent.click(verify);
    expect(value.onVerify).toHaveBeenCalledTimes(1);
  });

  it("page > given a date under 20 > says today's under-20 line in red and Verify stays grey", () => {
    renderGuide({ value: "03-03-2009" });

    expect(screen.getByRole("alert").textContent).toBe(
      "You must be at least 20 years old to continue.",
    );
    expect(isDisabled(screen.getByTestId("age-verify"))).toBe(true);
  });

  it("page > given a failed save > shows the page's message as an alert", () => {
    renderGuide({
      isError: true,
      message: "We could not save your verification. Please try again.",
      value: "18-02-1995",
    });

    expect(screen.getByRole("alert").textContent).toBe(
      "We could not save your verification. Please try again.",
    );
  });

  it("page > given saving > the Verify button waits", () => {
    renderGuide({ busy: true, value: "18-02-1995" });

    expect(isDisabled(screen.getByTestId("age-verify"))).toBe(true);
  });

  it("done > given a verified date > shows the message and the locked date, with no box to change and no button", () => {
    renderGuide({
      message: "Your age is already verified. You will not be asked again.",
      verifiedDate: "18-02-1995",
    });

    expect(
      screen.getByText("Your age is already verified. You will not be asked again."),
    ).toBeTruthy();
    expect(screen.getByText("Verified birth date")).toBeTruthy();
    expect(screen.getByTestId("age-done-date").textContent).toContain("18 February 1995");
    expect(screen.queryByTestId("age-date-box")).toBeNull();
    expect(screen.queryByTestId("age-verify")).toBeNull();
  });

  it("back > given a tap > leaves the page", () => {
    const { value } = renderGuide();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(value.onBack).toHaveBeenCalledTimes(1);
  });
});
