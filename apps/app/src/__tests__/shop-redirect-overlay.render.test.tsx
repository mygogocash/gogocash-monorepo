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

    expect(
      screen.getByLabelText("Moving to Shopee"),
    ).toBeTruthy();
    expect(
      screen.getByText("Securing your cashback tracking link. Please keep this page open."),
    ).toBeTruthy();
    expect(screen.queryByText("Continue without cashback")).toBeNull();
    expect(screen.queryByText("Stay on GoGoCash")).toBeNull();
  });

  it("ShopRedirectOverlay > given mint failed > then requires an explicit continue-without-cashback acknowledgement", () => {
    const onCancel = vi.fn();
    const onContinueWithoutCashback = vi.fn();

    renderOverlay({
      failed: true,
      onCancel,
      onContinueWithoutCashback,
    });

    expect(
      screen.getByLabelText("Cashback tracking unavailable for Shopee"),
    ).toBeTruthy();
    expect(screen.getByText("Cashback tracking unavailable")).toBeTruthy();
    expect(
      screen.getByText(
        "Cashback tracking could not be activated. If you continue, this purchase will not earn GoGoCash cashback.",
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByText("Stay on GoGoCash"));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onContinueWithoutCashback).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("Continue without cashback"));
    expect(onContinueWithoutCashback).toHaveBeenCalledTimes(1);
  });

  it("ShopRedirectOverlay > given search-only continue > then labels the CTA as Search on Google", () => {
    renderOverlay({
      continueLabel: "Search on Google",
      failed: true,
      onCancel: vi.fn(),
      onContinueWithoutCashback: vi.fn(),
      showContinue: true,
    });

    expect(screen.getByText("Search on Google")).toBeTruthy();
    expect(screen.queryByText("Continue without cashback")).toBeNull();
  });

  it("ShopRedirectOverlay > given no safe continue URL > then only offers Stay on GoGoCash", () => {
    renderOverlay({
      failed: true,
      onCancel: vi.fn(),
      showContinue: false,
    });

    expect(screen.getByText("Stay on GoGoCash")).toBeTruthy();
    expect(screen.queryByText("Continue without cashback")).toBeNull();
    expect(screen.queryByText("Search on Google")).toBeNull();
  });
});

describe("ShopRedirectOverlay failure copy is keyed on the failure, not the callback", () => {
  const TIMEOUT_COPY = /did not activate in time/i;
  const PROVIDER_COPY = /temporarily unavailable for this shop/i;
  const UNRECOVERABLE_COPY = /could not be activated/i;

  it("says 'did not activate in time' only for a transient failure", () => {
    renderOverlay({
      failed: true,
      failureKind: "transient",
      onRetry: () => {},
      onContinueWithoutCashback: () => {},
    });

    expect(screen.getByText(TIMEOUT_COPY)).toBeTruthy();
    expect(screen.queryByText(PROVIDER_COPY)).toBeNull();
  });

  it("names a provider outage as temporary, and still offers a retry", () => {
    renderOverlay({
      failed: true,
      failureKind: "provider",
      onRetry: () => {},
      onContinueWithoutCashback: () => {},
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
      onContinueWithoutCashback: () => {},
    });

    expect(screen.getByText(UNRECOVERABLE_COPY)).toBeTruthy();
    expect(screen.queryByText(TIMEOUT_COPY)).toBeNull();
    expect(screen.queryByText(PROVIDER_COPY)).toBeNull();
  });

  it("defaults to the unrecoverable copy when no kind is supplied", () => {
    renderOverlay({ failed: true, onContinueWithoutCashback: () => {} });

    expect(screen.getByText(UNRECOVERABLE_COPY)).toBeTruthy();
  });
});
