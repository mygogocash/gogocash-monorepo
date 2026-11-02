import { createElement, type ComponentProps } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ShopRedirectOverlay } from "@mobile/components/ShopRedirectOverlay";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

function renderOverlay(
  props: Partial<ComponentProps<typeof ShopRedirectOverlay>> = {},
) {
  return render(
    createElement(
      ThemeProvider,
      {},
      createElement(ShopRedirectOverlay, {
        brand: "Shopee",
        ...props,
      }),
    ),
  );
}

describe("ShopRedirectOverlay failed mint disclosure (#1082)", () => {
  it("ShopRedirectOverlay > given mint still in progress > then shows the keep-open copy and no cashback bypass", () => {
    renderOverlay({ failed: false });

    expect(screen.getByLabelText("Moving to Shopee")).toBeTruthy();
    expect(
      screen.getByText(
        "Securing your cashback tracking link. Please keep this page open.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Continue without cashback")).toBeNull();
    expect(screen.queryByText("Stay on GoGoCash")).toBeNull();
  });

  it("ShopRedirectOverlay > given mint failed > then offers no untracked cashback bypass", () => {
    const onCancel = vi.fn();

    renderOverlay({
      failed: true,
      onCancel,
    });

    expect(
      screen.getByLabelText("Cashback tracking unavailable for Shopee"),
    ).toBeTruthy();
    expect(screen.getByText("Cashback tracking unavailable")).toBeTruthy();
    expect(
      screen.getByText(
        "Cashback tracking could not be activated. Stay on GoGoCash and try again later.",
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByText("Stay on GoGoCash"));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Continue without cashback")).toBeNull();
    expect(screen.queryByText("Search on Google")).toBeNull();
  });

  it("ShopRedirectOverlay > given no safe continue URL > then only offers Stay on GoGoCash", () => {
    renderOverlay({
      failed: true,
      onCancel: vi.fn(),
    });

    expect(screen.getByText("Stay on GoGoCash")).toBeTruthy();
    expect(screen.queryByText("Continue without cashback")).toBeNull();
    expect(screen.queryByText("Search on Google")).toBeNull();
  });
});

const TIMEOUT_COPY = /did not activate in time/i;
const PROVIDER_COPY = /temporarily unavailable for this shop/i;
const UNRECOVERABLE_COPY = /could not be activated/i;

describe("ShopRedirectOverlay failure copy is keyed on the failure, not the callback", () => {
  it("says 'did not activate in time' only for a transient failure", () => {
    renderOverlay({
      failed: true,
      failureKind: "transient",
      onRetry: () => {},
    });

    expect(screen.getByText(TIMEOUT_COPY)).toBeTruthy();
    expect(screen.queryByText(PROVIDER_COPY)).toBeNull();
  });

  it("names a provider outage as temporary, and still offers a retry", () => {
    renderOverlay({
      failed: true,
      failureKind: "provider",
      onRetry: () => {},
    });

    expect(screen.getByText(PROVIDER_COPY)).toBeTruthy();
    expect(screen.queryByText(TIMEOUT_COPY)).toBeNull();
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
  });

  /*
   * The defect. Previously the copy came from `onRetry ? ... : ...`, so an
   * unrecoverable failure that had been misclassified as retryable told the
   * member "trying again usually works" above a button that could not work.
   * The copy must follow the failure even if a caller passes onRetry.
   */
  it("never promises a retry works for an unrecoverable failure, even if onRetry is passed", () => {
    renderOverlay({
      failed: true,
      failureKind: "unrecoverable",
      onRetry: () => {},
    });

    expect(screen.getByText(UNRECOVERABLE_COPY)).toBeTruthy();
    expect(screen.queryByText(TIMEOUT_COPY)).toBeNull();
    expect(screen.queryByText(PROVIDER_COPY)).toBeNull();
  });

  it("defaults to the unrecoverable copy when no kind is supplied", () => {
    renderOverlay({ failed: true });

    expect(screen.getByText(UNRECOVERABLE_COPY)).toBeTruthy();
  });
});

/*
 * #1398. A 428 `TERMS_REACCEPTANCE_REQUIRED` used to classify as
 * `unrecoverable`, so the wall read "Stay on GoGoCash and try again later" —
 * false for a gate the member clears themselves by accepting the Terms, and a
 * dead end for anyone who had already dismissed the non-blocking reminder.
 *
 * The consent kind exists to carry a different sentence and a third button. It
 * must NOT bring back the retry: #1359's verdict is that retrying a 428
 * reproduces it exactly.
 */
describe("ShopRedirectOverlay consent gate (#1398)", () => {
  const CONSENT_COPY = /updated Terms of Service/;
  const GIVE_UP_COPY = /try again later/i;

  it("names the Terms as the cause and offers a way to review them, not a retry", () => {
    const onReviewTerms = vi.fn();

    renderOverlay({
      failed: true,
      failureKind: "consent",
      onCancel: vi.fn(),
      onReviewTerms,
    });

    expect(screen.queryByText(GIVE_UP_COPY)).toBeNull();
    expect(screen.getByText(CONSENT_COPY)).toBeTruthy();
    expect(screen.getByText("Accept the updated Terms")).toBeTruthy();
    expect(
      screen.getByLabelText("Accept the updated Terms to shop Shopee"),
    ).toBeTruthy();

    const cta = screen.getByRole("button", { name: /review terms now/i });
    expect(cta).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

    fireEvent.click(cta);
    expect(onReviewTerms).toHaveBeenCalledTimes(1);
    // The member must still be able to walk away without forfeiting anything.
    expect(screen.getByText("Stay on GoGoCash")).toBeTruthy();
  });

  // Same decoupling #1251 pinned for the other kinds: the sentence follows the
  // failure, never which callbacks a caller happened to pass.
  it("keeps the consent copy even if a caller also passes onRetry", () => {
    renderOverlay({
      failed: true,
      failureKind: "consent",
      onRetry: vi.fn(),
      onReviewTerms: vi.fn(),
    });

    expect(screen.getByText(CONSENT_COPY)).toBeTruthy();
    expect(screen.queryByText(TIMEOUT_COPY)).toBeNull();
    expect(screen.queryByText(PROVIDER_COPY)).toBeNull();
    expect(screen.queryByText(UNRECOVERABLE_COPY)).toBeNull();
    expect(
      screen.getByRole("button", { name: /review terms now/i }),
    ).toBeTruthy();
  });

  // The callback alone must not conjure the CTA: a screen that passes it on
  // every mount would otherwise offer "Review Terms now" for a 503.
  it("shows no consent CTA for a failure that is not a consent gate", () => {
    renderOverlay({
      failed: true,
      failureKind: "unrecoverable",
      onReviewTerms: vi.fn(),
    });

    expect(
      screen.queryByRole("button", { name: /review terms now/i }),
    ).toBeNull();
    expect(screen.getByText(UNRECOVERABLE_COPY)).toBeTruthy();
    expect(
      screen.getByLabelText("Cashback tracking unavailable for Shopee"),
    ).toBeTruthy();
  });
});

describe("ShopRedirectOverlay pending escape (#1405)", () => {
  it("keeps the escape hidden while a redirect is still within its normal bound", () => {
    renderOverlay({
      failed: false,
      onCancelPending: vi.fn(),
      pendingEscapeAfterMs: 10_000,
    });

    expect(
      screen.queryByRole("button", { name: "Stay on GoGoCash" }),
    ).toBeNull();
  });

  it("reveals a working escape after a redirect has stalled", async () => {
    const onCancelPending = vi.fn();
    renderOverlay({
      failed: false,
      onCancelPending,
      pendingEscapeAfterMs: 10,
    });

    const escape = await screen.findByRole("button", {
      name: "Stay on GoGoCash",
    });
    fireEvent.click(escape);

    expect(onCancelPending).toHaveBeenCalledTimes(1);
  });

  it("does not add a second escape to an existing failure wall", async () => {
    renderOverlay({
      failed: true,
      failureKind: "unrecoverable",
      onCancel: vi.fn(),
      onCancelPending: vi.fn(),
      pendingEscapeAfterMs: 10,
    });

    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(
      screen.getAllByRole("button", { name: "Stay on GoGoCash" }),
    ).toHaveLength(1);
  });
});

/*
 * #5242: after the automatic retry the wall can say "The cashback
 * link did not open. Try again, or go back." That sentence promises a Try
 * again button, so like every sentence here it follows the failure kind: only
 * a kind a retry can help gets it. Every other wall keeps its own disclosure
 * and "Stay on GoGoCash".
 */
describe("ShopRedirectOverlay after the automatic retry (#5242)", () => {
  const EXHAUSTED_COPY =
    "The cashback link did not open. Try again, or go back.";

  it.each(["transient", "provider"] as const)(
    "a %s failure says the link did not open and offers Try again or Go back",
    (failureKind) => {
      renderOverlay({
        failed: true,
        failureKind,
        onCancel: vi.fn(),
        onRetry: vi.fn(),
        retryExhausted: true,
      });

      expect(screen.getByText(EXHAUSTED_COPY)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Go back" })).toBeTruthy();
      expect(screen.queryByText("Stay on GoGoCash")).toBeNull();
    },
  );

  it.each([
    ["unrecoverable", UNRECOVERABLE_COPY],
    ["quota", /cashback-link budget for new shops is used up/],
    ["consent", /updated Terms of Service/],
  ] as const)(
    "a %s failure keeps its own disclosure and Stay on GoGoCash",
    (failureKind, disclosure) => {
      renderOverlay({
        failed: true,
        failureKind,
        onCancel: vi.fn(),
        onReviewTerms: vi.fn(),
        retryExhausted: true,
      });

      expect(screen.getByText(disclosure)).toBeTruthy();
      expect(screen.queryByText(EXHAUSTED_COPY)).toBeNull();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Go back" })).toBeNull();
      expect(
        screen.getByRole("button", { name: "Stay on GoGoCash" }),
      ).toBeTruthy();
    },
  );
});
