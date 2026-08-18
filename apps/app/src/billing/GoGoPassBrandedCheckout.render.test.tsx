import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { GoGoPassBrandedCheckout } from "./GoGoPassBrandedCheckout";

function renderCheckout(
  overrides: Partial<Parameters<typeof GoGoPassBrandedCheckout>[0]> = {},
) {
  const onDismiss = vi.fn();
  const onPurchase = vi.fn();
  const onSelectAnnual = vi.fn();
  const onSelectMonthly = vi.fn();
  const view = render(
    createElement(GoGoPassBrandedCheckout, {
      annualSelected: true,
      onDismiss,
      onPurchase,
      onSelectAnnual,
      onSelectMonthly,
      ...overrides,
    }),
  );
  return { onDismiss, onPurchase, onSelectAnnual, onSelectMonthly, view };
}

describe("GoGoPassBrandedCheckout", () => {
  it("shows both periods, the annual default disclosure, and the priced annual CTA", () => {
    renderCheckout();

    expect(screen.getByText("Monthly")).toBeTruthy();
    expect(screen.getByText("Annual")).toBeTruthy();
    expect(screen.getByText("฿49/mo")).toBeTruthy();
    expect(screen.getByText("฿490/yr")).toBeTruthy();
    expect(screen.getByText("Best value")).toBeTruthy();
    expect(
      screen.getByText(
        "Annual is pre-selected — lowest effective monthly price with the same full membership.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Get ฿490/year")).toBeTruthy();
  });

  it("given monthly is selected > then the CTA names the monthly price and period", () => {
    renderCheckout({ annualSelected: false });

    expect(screen.getByText("Start for ฿49/month")).toBeTruthy();
    expect(screen.queryByText("Get ฿490/year")).toBeNull();
  });

  it("tapping a period card reports the selection without purchasing", () => {
    const { onPurchase, onSelectMonthly } = renderCheckout();

    fireEvent.click(screen.getByText("Monthly"));

    expect(onSelectMonthly).toHaveBeenCalledOnce();
    expect(onPurchase).not.toHaveBeenCalled();
  });

  it("the priced CTA starts checkout for the selected period", () => {
    const { onPurchase } = renderCheckout();

    fireEvent.click(screen.getByText("Get ฿490/year"));

    expect(onPurchase).toHaveBeenCalledOnce();
  });

  it("dismiss is one obvious tap when a dismiss handler is supplied", () => {
    const { onDismiss } = renderCheckout();

    fireEvent.click(screen.getByLabelText("Close"));

    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("given no dismiss handler > then the close control is absent", () => {
    renderCheckout({ onDismiss: undefined });

    expect(screen.queryByLabelText("Close")).toBeNull();
  });

  it("given checkout is busy > then the CTA, period cards, and close are disabled", () => {
    const { onDismiss, onPurchase, onSelectMonthly } = renderCheckout({
      purchaseBusy: true,
    });

    expect(screen.getByText("Starting secure checkout…")).toBeTruthy();
    fireEvent.click(screen.getByText("Starting secure checkout…"));
    fireEvent.click(screen.getByText("Monthly"));
    fireEvent.click(screen.getByLabelText("Close"));
    expect(onPurchase).not.toHaveBeenCalled();
    expect(onSelectMonthly).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("given a slow purchase > then a second tap does not start another purchase", () => {
    let resolvePurchase: (() => void) | undefined;
    const onPurchase = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolvePurchase = resolve;
        }),
    );
    renderCheckout({ onPurchase, onDismiss: undefined });

    fireEvent.click(screen.getByText("Get ฿490/year"));
    fireEvent.click(screen.getByText("Get ฿490/year"));
    expect(onPurchase).toHaveBeenCalledOnce();
    resolvePurchase?.();
  });

  it("given checkout is unavailable > then the priced CTA is hidden", () => {
    renderCheckout({ showPurchaseAction: false });

    expect(screen.queryByText("Get ฿490/year")).toBeNull();
    expect(screen.getByText("Annual")).toBeTruthy();
  });

  it("does not advertise a free trial", () => {
    renderCheckout();

    expect(screen.queryByText(/trial/i)).toBeNull();
    expect(screen.queryByText(/free/i)).toBeNull();
  });

  it("restore is on the paywall when a restore handler is supplied", () => {
    const onRestore = vi.fn();
    const { onPurchase } = renderCheckout({ onRestore });

    fireEvent.click(screen.getByText("Restore purchases"));

    expect(onRestore).toHaveBeenCalledOnce();
    expect(onPurchase).not.toHaveBeenCalled();
  });

  it("given no restore handler > then restore is absent", () => {
    renderCheckout();

    expect(screen.queryByText("Restore purchases")).toBeNull();
  });
});
