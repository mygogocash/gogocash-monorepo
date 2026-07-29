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
