// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import CouponPreview from "./CouponPreview";
import { COUPON_FORM_DEFAULTS } from "@/lib/couponForm";
import { COUPON_CARD_STYLE, COUPON_CARD_WIDTH } from "@/lib/couponCardStyle";
import type { CouponRequestForm } from "@/types/coupon";

function show(overrides: Partial<CouponRequestForm> = {}, brand = "") {
  return render(
    <CouponPreview
      brandName={brand}
      form={{ ...COUPON_FORM_DEFAULTS, ...overrides } as CouponRequestForm}
    />,
  );
}

afterEach(cleanup);

describe("CouponPreview", () => {
  it("given a brand new coupon > then every unfilled line is marked as a blank", () => {
    show();

    expect(screen.getByTestId("coupon-preview-brand").textContent).toBe(
      "Brand name",
    );
    expect(screen.getByTestId("coupon-preview-name").textContent).toBe(
      "Coupon name",
    );
    expect(screen.getByTestId("coupon-preview-headline").textContent).toBe(
      "Discount",
    );
    expect(screen.getByTestId("coupon-preview-period").textContent).toBe(
      "End date",
    );
  });

  it("given a filled coupon > then it reads exactly as the customer card will", () => {
    show(
      {
        name: "GoTravel2026",
        eligibility: "New Traveloka Users Only",
        discount: 8,
        discount_type: "percent",
        max_cap: "100",
        max_cap_enabled: true,
        max_cap_currency: "THB",
        unlimited_amount_enabled: false,
        available_code_amount: "100",
        end_date: "2026-09-30",
      },
      "Traveloka",
    );

    expect(screen.getByTestId("coupon-preview-brand").textContent).toBe(
      "Traveloka",
    );
    expect(screen.getByTestId("coupon-preview-headline").textContent).toBe(
      "8% off, up to THB 100",
    );
    expect(screen.getByTestId("coupon-preview-conditions").textContent).toBe(
      "New Traveloka Users Only · One use per person · No minimum spend",
    );
    expect(screen.getByTestId("coupon-preview-quantity").textContent).toBe(
      "Limited for first 100 persons only!",
    );
    expect(screen.getByTestId("coupon-preview-period").textContent).toBe(
      "Now to 30 Sep 2026",
    );
    expect(screen.getByTestId("coupon-preview-action").textContent).toBe(
      "Get code now!",
    );
  });

  it("given a coupon code > then the button shows it, as the card does", () => {
    show({ code_enabled: true, code: "GOTRAVEL2026" }, "Traveloka");

    expect(screen.getByTestId("coupon-preview-action").textContent).toBe(
      "Get code GOTRAVEL2026",
    );
  });

  it("given the description field > then it never reaches the preview", () => {
    // Owner, 2026-09-05: the description moved behind the terms panel. A preview that
    // still printed it would teach operators the old, duplicated habit.
    show({ description: "Discount 8% | Min spend 0 THB" }, "Traveloka");

    expect(screen.queryByText(/Min spend 0 THB/)).toBeNull();
  });
});

describe("CouponPreview fidelity", () => {
  it("given the card > then it is drawn at the phone's own width, not squeezed", () => {
    show({}, "Traveloka");

    const phone = screen.getByTestId("coupon-preview-phone");
    expect(phone.style.width).toBe(`${COUPON_CARD_STYLE.page.width}px`);

    const card = screen.getByTestId("coupon-preview-brand").parentElement;
    expect(card?.style.width).toBe(`${COUPON_CARD_WIDTH}px`);
  });

  it("given the card > then it carries the phone's own type, not admin's", () => {
    show({}, "Traveloka");

    expect(
      screen.getByTestId("coupon-preview-brand").style.fontFamily,
    ).toContain("--font-customer-app");
  });

  it("given the tear line > then both notches are bitten out of the edges", () => {
    show({}, "Traveloka");

    const tear = screen.getByTestId("coupon-preview-perforation");
    const notches = tear.querySelectorAll("span");
    expect(notches).toHaveLength(2);
    expect(notches[0].style.left).toBe(`-${COUPON_CARD_STYLE.notch.offset}px`);
    expect(notches[1].style.right).toBe(`-${COUPON_CARD_STYLE.notch.offset}px`);
    // The notches are painted the app's page colour, which is what makes them
    // read as bites out of the card rather than dots on it.
    expect(notches[0].style.background.toUpperCase()).toContain(
      COUPON_CARD_STYLE.notch.background,
    );
  });

  it("given the headline band > then it tilts the way the phone tilts it", () => {
    show({ discount: 8, discount_type: "percent" }, "Traveloka");

    const headline = screen.getByTestId("coupon-preview-headline");
    expect(headline.style.transform).toBe(
      `rotate(${COUPON_CARD_STYLE.headline.rotate}deg)`,
    );
    expect(headline.parentElement?.style.transform).toBe(
      `rotate(${COUPON_CARD_STYLE.band.rotate}deg)`,
    );
  });

  it("given the action pill > then it is the phone's height and inset", () => {
    show({}, "Traveloka");

    const pill = screen.getByTestId("coupon-preview-action").parentElement;
    expect(pill?.style.minHeight).toBe(`${COUPON_CARD_STYLE.pill.minHeight}px`);
    expect(pill?.style.paddingLeft).toBe(
      `${COUPON_CARD_STYLE.pill.paddingLeft}px`,
    );
    expect(pill?.style.gap).toBe(`${COUPON_CARD_STYLE.pill.gap}px`);
  });

  it("given the arrow > then it is the real icon, not a typed character", () => {
    show({}, "Traveloka");

    const pill = screen.getByTestId("coupon-preview-action").parentElement;
    expect(pill?.querySelector("svg")).not.toBeNull();
    expect(pill?.textContent).toBe("Get code now!");
  });

  it("given a pointer over the card > then it returns to full size", async () => {
    show({}, "Traveloka");
    const phone = screen.getByTestId("coupon-preview-phone");

    fireEvent.mouseEnter(phone);
    expect(phone.getAttribute("data-preview-scale")).toBe("1.000");

    fireEvent.mouseLeave(phone);
    expect(phone.style.transform).toContain("scale(");
  });
});

describe("CouponPreview zoom direction", () => {
  it("given the card grows > then it expands leftwards, into the form", () => {
    // Anchored left it grew past the right edge of the window and was clipped.
    show({}, "Traveloka");

    const phone = screen.getByTestId("coupon-preview-phone");
    expect(phone.style.transformOrigin).toBe("top right");
    expect(phone.style.right).toBe("0px");
    expect(phone.style.left).toBe("");
  });
});

describe("CouponPreview line height", () => {
  it("given every line > then spacing is the font's own, as on the phone", () => {
    // Admin's global stylesheet sets 1.5 on body text; the phone leaves it at
    // the font metric. Left alone the preview stood taller than the real card.
    show({ discount: 8, discount_type: "percent" }, "Traveloka");

    for (const id of ["brand", "name", "headline", "quantity", "period"]) {
      expect(screen.getByTestId(`coupon-preview-${id}`).style.lineHeight).toBe(
        "normal",
      );
    }
    // The conditions line is the one the card pins explicitly.
    expect(
      screen.getByTestId("coupon-preview-conditions").style.lineHeight,
    ).toBe(`${COUPON_CARD_STYLE.conditions.lineHeight}px`);
  });
});
