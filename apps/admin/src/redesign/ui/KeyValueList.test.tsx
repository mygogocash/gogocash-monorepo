// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import KeyValueList from "./KeyValueList";

afterEach(() => {
  cleanup();
});

describe("redesign KeyValueList", () => {
  it("titles the block with an h3 and pairs each label with its value", () => {
    render(
      <KeyValueList
        title="Missing conversion details"
        parts={[
          {
            items: [
              { label: "Advertiser", value: "Agoda" },
              { label: "Purchase date", value: "11/10/2026" },
            ],
          },
        ]}
      />,
    );
    expect(
      screen.getByRole("heading", {
        level: 3,
        name: "Missing conversion details",
      }),
    ).toBeTruthy();
    const term = screen.getByText("Advertiser");
    expect(term.tagName).toBe("DT");
    expect(term.nextElementSibling?.tagName).toBe("DD");
    expect(term.nextElementSibling?.textContent).toBe("Agoda");
  });

  it("sets IDs in id-body mono with a 28px copy button, and leaves plain values alone", () => {
    render(
      <KeyValueList
        parts={[
          {
            items: [
              {
                label: "Order ID",
                value: "AGD-90031275",
                mono: true,
                copy: { text: "AGD-90031275", label: "Copy order ID" },
              },
              {
                label: "Sale amount",
                value: "4,200.00 THB",
                copy: {
                  text: "4,200.00 THB",
                  label: "Copy sale amount 4,200.00 THB",
                },
              },
              { label: "Phone", value: "+66 81 234 5678" },
            ],
          },
        ]}
      />,
    );
    const id = screen.getByText("AGD-90031275");
    expect(id.className).toContain("font-ggc-mono");
    expect(id.className).toContain("text-ggc-id-body");
    const copy = screen.getByRole("button", { name: "Copy order ID" });
    expect(copy.getAttribute("title")).toBe("Copy order ID");
    expect(copy.className).toContain("h-7 w-7");
    expect(
      screen.getByRole("button", { name: "Copy sale amount 4,200.00 THB" }),
    ).toBeTruthy();
    // A phone number is never mono and has no copy button here.
    expect(screen.getByText("+66 81 234 5678").className).not.toContain(
      "font-ggc-mono",
    );
    expect(screen.getAllByRole("button")).toHaveLength(2);
  });

  it("shows a pill-only row, a muted value and an accent value", () => {
    render(
      <KeyValueList
        parts={[
          {
            items: [
              { label: "Partner status", pill: "Approved" },
              {
                label: "Proof of purchase",
                value: "No proof attached",
                tone: "muted",
              },
              { label: "Can withdraw", value: "290.00 THB", tone: "accent" },
            ],
          },
        ]}
      />,
    );
    const status = screen.getByText("Partner status")
      .nextElementSibling as HTMLElement;
    expect(within(status).getByText("Approved").className).toContain(
      "bg-ggc-accent-soft",
    );
    expect(screen.getByText("No proof attached").className).toContain(
      "text-ggc-ink-muted",
    );
    expect(screen.getByText("290.00 THB").className).toContain(
      "text-ggc-accent-strong",
    );
  });

  it("separates groups with a hairline and titles them in body-strong", () => {
    render(
      <KeyValueList
        title="MyCashback profile"
        labelWidth={170}
        parts={[
          {
            title: "Account",
            items: [{ label: "Username", value: "somchai.p" }],
          },
          {
            title: "Payout",
            items: [{ label: "Bank", value: "Kasikornbank" }],
          },
        ]}
      />,
    );
    const account = screen.getByText("Account");
    const payout = screen.getByText("Payout");
    expect(account.className).toContain("font-bold");
    expect(account.parentElement?.className).not.toContain("border-t");
    expect(payout.parentElement?.className).toContain("border-t");
    expect(screen.getByText("Username").parentElement?.className).toContain(
      "grid-cols-[170px_minmax(0,1fr)]",
    );
  });

  it("given a label width below 400px > then the label stacks over the value, and the wide label column starts at 400px", () => {
    for (const [width, column] of [
      [128, "128px"],
      [140, "140px"],
      [170, "170px"],
    ] as const) {
      const { unmount } = render(
        <KeyValueList
          labelWidth={width}
          parts={[{ items: [{ label: "Username", value: "somchai.p" }] }]}
        />,
      );
      const classes = (
        screen.getByText("Username").parentElement?.className ?? ""
      ).split(/\s+/);
      // 360px less the page and card padding left a 170px label about 98px
      // for the value (#5707 S12 L5): one column first, two from 400px.
      expect(classes).toContain("grid-cols-1");
      expect(classes).toContain(
        `min-[400px]:grid-cols-[${column}_minmax(0,1fr)]`,
      );
      expect(classes).not.toContain(`grid-cols-[${column}_minmax(0,1fr)]`);
      unmount();
    }
  });

  it("given a copy button > then its column is 44px on a phone and 28px from 768px", () => {
    render(
      <KeyValueList
        parts={[
          {
            items: [
              {
                label: "Order ID",
                value: "AGD-1",
                copy: { text: "AGD-1", label: "Copy order ID" },
              },
            ],
          },
        ]}
      />,
    );
    const value = screen.getByText("AGD-1").closest("dd");
    expect(value?.className).toContain("grid-cols-[minmax(0,1fr)_28px]");
    expect(value?.className).toContain("max-md:grid-cols-[minmax(0,1fr)_44px]");
  });
});
