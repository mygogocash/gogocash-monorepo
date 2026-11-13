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

const NOT_WORKING_A11Y = "Shopee tracking isn't working";
const TEMPORARY_LINE =
  "Cashback tracking is temporarily unavailable for this shop. Please try again shortly.";

describe("ShopRedirectOverlay while the link is being made (#1082)", () => {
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
});

/*
 * Owner decision, 13 Nov 2026: a failed link never opens the shop, and every
 * failure shows one screen — "การติดตามของ [brand] ไม่ทำงาน", the temporary
 * line, and a single "กลับ" button. No Try again, no Review Terms: GoGoCash
 * Terms changes are announced by popup or notification instead.
 */
describe("ShopRedirectOverlay failed link (owner wording, 13 Nov 2026)", () => {
  it("ShopRedirectOverlay > given the link failed > then names the shop's tracking as not working", () => {
    renderOverlay({ failed: true, onCancel: vi.fn() });

    expect(screen.getByLabelText(NOT_WORKING_A11Y)).toBeTruthy();
    expect(screen.getByText(TEMPORARY_LINE)).toBeTruthy();
  });

  it("ShopRedirectOverlay > given the link failed > then Go back is the only button and it returns to GoGoCash", () => {
    const onCancel = vi.fn();
    renderOverlay({ failed: true, onCancel });

    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Go back" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("ShopRedirectOverlay > given the link failed > then offers no way into the shop without our link", () => {
    renderOverlay({ failed: true, onCancel: vi.fn() });

    expect(screen.queryByText("Continue without cashback")).toBeNull();
    expect(screen.queryByText("Search on Google")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Review Terms now" }),
    ).toBeNull();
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

  it("does not add a second button to a failure screen", async () => {
    renderOverlay({
      failed: true,
      onCancel: vi.fn(),
      onCancelPending: vi.fn(),
      pendingEscapeAfterMs: 10,
    });

    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Go back" })).toBeTruthy();
  });
});
