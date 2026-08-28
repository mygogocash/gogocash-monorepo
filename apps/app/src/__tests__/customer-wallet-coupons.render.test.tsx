import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { router } from "expo-router";
import { CustomerWalletCouponsScreen } from "@mobile/screens/CustomerWalletCouponsScreen";

describe("CustomerWalletCouponsScreen", () => {
  beforeEach(() => {
    vi.spyOn(router, "push").mockImplementation(() => undefined);
  });

  it("checks a fixture coupon without spending a use and continues to withdraw", () => {
    render(createElement(CustomerWalletCouponsScreen));

    fireEvent.change(screen.getByTestId("wallet-coupon-input"), {
      target: { value: "freewd12" },
    });
    fireEvent.click(screen.getByTestId("wallet-coupon-check"));

    expect(screen.getByTestId("wallet-coupon-result")).toBeTruthy();
    expect(screen.getByText("12 free withdrawals left")).toBeTruthy();
    fireEvent.click(screen.getByTestId("wallet-coupon-use-on-withdraw"));
    expect(router.push).toHaveBeenCalledWith("/withdraw?coupon=FREEWD12");
  });
});
