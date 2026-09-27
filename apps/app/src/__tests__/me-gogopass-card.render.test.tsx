import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { MeGoGoPassCard, resetMeGoGoPassSheen } from "@mobile/screens/v2/me/MeGoGoPassCard";
import type { MeGoGoPassView } from "@mobile/screens/v2/me/meV2Model";

/*
 * Brief section 2: the Me card's six states render the facts the status gave
 * them, one pressable each, with no price and no trial promise.
 */

const FUTURE = "2026-10-27T05:00:00.000Z";
const PAST = "2026-08-30T05:00:00.000Z";
const WAIVER = {
  template: "Up to ฿{cap} off {count} withdrawals each membership month",
  values: { cap: "20", count: "2" },
};

let onOpen = vi.fn();
let onRetry = vi.fn();

beforeEach(() => {
  onOpen = vi.fn();
  onRetry = vi.fn();
  resetMeGoGoPassSheen();
});

afterEach(() => {
  cleanup();
});

function mount(view: MeGoGoPassView) {
  return render(<MeGoGoPassCard onOpen={onOpen} onRetry={onRetry} view={view} />);
}

function pressOnly(testId: string) {
  fireEvent.click(screen.getByTestId(testId));
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(onRetry).not.toHaveBeenCalled();
}

/** No hard-coded price, currency amount or trial promise on any card. */
function expectNoPriceOrTrialPromise(container: HTMLElement) {
  const text = container.textContent ?? "";
  expect(text).not.toMatch(/฿\s?\d+\s?\/|\/\s?(month|year)|49|490|free month|start free/i);
}

describe("MeGoGoPassCard states", () => {
  it("active: Active pill, benefit line and renew date", () => {
    const { container } = mount({
      kind: "active",
      benefits: [WAIVER],
      renewsIso: FUTURE,
      pendingChangeIso: null,
    });
    expect(screen.getByText("Active")).toBeTruthy();
    expect(screen.getByText("Up to ฿20 off 2 withdrawals each membership month")).toBeTruthy();
    expect(screen.getByText("Renews on 27 Oct 2026")).toBeTruthy();
    expectNoPriceOrTrialPromise(container);
    pressOnly("me-v2-gogopass-active");
  });

  it("active with a deferred plan change: shows the change date instead of the renew date", () => {
    mount({
      kind: "active",
      benefits: [],
      renewsIso: FUTURE,
      pendingChangeIso: FUTURE,
    });
    expect(screen.getByText("Your plan changes on 27 Oct 2026")).toBeTruthy();
    expect(screen.queryByText("Renews on 27 Oct 2026")).toBeNull();
  });

  it("trial: Free trial pill and end date, no benefit lines", () => {
    const { container } = mount({ kind: "trial", endsIso: FUTURE });
    expect(screen.getByText("Free trial")).toBeTruthy();
    expect(screen.getByText("Free trial ends on 27 Oct 2026")).toBeTruthy();
    expect(screen.queryByText(/withdrawals each membership month/)).toBeNull();
    expectNoPriceOrTrialPromise(container);
    pressOnly("me-v2-gogopass-trial");
  });

  it("billing issue: names the store and asks to fix payment there", () => {
    mount({ kind: "billingIssue", store: "play_store", manageUrl: null });
    expect(screen.getByText("Payment issue")).toBeTruthy();
    expect(
      screen.getByText("We couldn't renew your membership. Update your payment to keep your benefits."),
    ).toBeTruthy();
    expect(screen.getByText("Fix payment in Google Play")).toBeTruthy();
    expect(screen.getByTestId("me-v2-gogopass-billing-issue").getAttribute("role")).toBe("button");
    pressOnly("me-v2-gogopass-billing-issue");
  });

  it("billing issue with a direct store page is announced as a link", () => {
    mount({
      kind: "billingIssue",
      store: "app_store",
      manageUrl: "https://apps.apple.com/account/subscriptions",
    });
    expect(screen.getByText("Fix payment in App Store")).toBeTruthy();
    expect(screen.getByTestId("me-v2-gogopass-billing-issue").getAttribute("role")).toBe("link");
  });

  it("billing issue on the web or an unknown store: a generic payment action", () => {
    mount({ kind: "billingIssue", store: null, manageUrl: null });
    expect(screen.getByText("Update payment method")).toBeTruthy();
  });

  it("cancelled-still-active: benefits continue until the date, with Resubscribe", () => {
    const { container } = mount({ kind: "cancelled", endsIso: FUTURE });
    expect(screen.getByText("Benefits continue until 27 Oct 2026")).toBeTruthy();
    expect(screen.getByText("Resubscribe")).toBeTruthy();
    expectNoPriceOrTrialPromise(container);
    pressOnly("me-v2-gogopass-cancelled");
  });

  it("cancelled without a usable date still says auto-renew is off", () => {
    mount({ kind: "cancelled", endsIso: null });
    expect(screen.getByText("Auto-renew is off")).toBeTruthy();
  });

  it("win-back: the end date and Rejoin, never a trial", () => {
    const { container } = mount({ kind: "winback", endedIso: PAST, benefits: [WAIVER] });
    expect(screen.getByText("Your GoGoPass ended on 30 Aug 2026")).toBeTruthy();
    expect(screen.getByText("Rejoin")).toBeTruthy();
    expect(container.textContent ?? "").not.toMatch(/trial|free/i);
    expectNoPriceOrTrialPromise(container);
    pressOnly("me-v2-gogopass-winback");
  });

  it("promo: one benefit line and See benefits, no price", () => {
    const { container } = mount({ kind: "promo", benefits: [WAIVER] });
    expect(screen.getByText("See benefits")).toBeTruthy();
    expectNoPriceOrTrialPromise(container);
    pressOnly("me-v2-gogopass-promo");
  });

  it("hidden renders nothing; error offers a retry only", () => {
    const { container } = mount({ kind: "hidden" });
    expect(container.textContent).toBe("");
    cleanup();
    mount({ kind: "error" });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("each pressable card reads its whole state in one accessibility label", () => {
    mount({ kind: "cancelled", endsIso: FUTURE });
    const label = screen.getByTestId("me-v2-gogopass-cancelled").getAttribute("aria-label") ?? "";
    expect(label).toContain("GoGoPass");
    expect(label).toContain("Benefits continue until 27 Oct 2026");
    expect(label).toContain("Resubscribe");
  });
});
