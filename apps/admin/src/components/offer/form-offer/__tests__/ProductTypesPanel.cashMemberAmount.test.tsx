// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ProductTypesPanel } from "../ProductTypesPanel";
import type { OfferFormModel } from "../useOfferForm";

/**
 * #3193 — the app shows a cash row's amount to members exactly as saved (no
 * fee cut, #3129), so the cash field must say it takes the member's amount.
 */
function model(payIn: "cash" | "cashback"): OfferFormModel {
  return {
    form: { product_type: [] },
    isLoading: false,
    feePercent: 30,
    productTypeDraft: {
      name: "1-month plan",
      description: "",
      commission_raw: "",
      deeplink: "",
      pay_in: payIn,
      amount: "",
      currency: "USD",
    },
    setProductTypeDraft: vi.fn(),
    insertMode: "product",
    setInsertMode: vi.fn(),
    editingProductIndex: null,
    cancelProductTypeDraft: vi.fn(),
    addProductTypeDraft: vi.fn(),
    editProductTypeRow: vi.fn(),
    deleteProductTypeRow: vi.fn(),
    reorderProductTypeRow: vi.fn(),
    editingCashback: true,
  } as unknown as OfferFormModel;
}

describe("ProductTypesPanel cash amount (#3193)", () => {
  afterEach(cleanup);

  it("given a cash row > then the field asks for the member amount after the fee", () => {
    render(<ProductTypesPanel model={model("cash")} />);

    expect(screen.getByLabelText("Member amount (after 30% fee)")).toBeTruthy();
    expect(
      screen.getByText(/Members see this amount exactly as typed/),
    ).toBeTruthy();
  });

  it("given a cashback % row > then the cash hint is not shown", () => {
    render(<ProductTypesPanel model={model("cashback")} />);

    expect(
      screen.queryByText(/Members see this amount exactly as typed/),
    ).toBeNull();
  });
});
