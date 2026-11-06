// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import MemberBenefitCard from "./MemberBenefitCard";
import { membershipCard, type BenefitCardModel } from "./memberBenefits";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import { contrastRatio, drawnColour } from "@/redesign/testing/themeColours";

afterEach(cleanup);

const MEMBERSHIP = membershipCard({
  userId: "u1",
  userName: "Somchai",
  email: "s@example.com",
  tierId: "t-plus",
  tierName: "GoGoPass Plus",
  startDate: "2026-10-01",
  expiryDate: "2026-10-31",
  autoRenew: true,
  status: "active",
});

function frameOf(frame: BenefitCardModel["frame"]): Element {
  const { container } = render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <MemberBenefitCard
        card={{ ...MEMBERSHIP, frame }}
        actionId="u1"
        refreshKey={["test"]}
        noun="Membership"
        act={vi.fn()}
      />
    </QueryClientProvider>,
  );
  return container.querySelector("[data-benefit-card]") as Element;
}

describe("MemberBenefitCard > the plan's 2px frame (#5705)", () => {
  it.each([
    ["plus", "#a3195b"],
    ["info", "#2457c5"],
    ["violet", "#5b3fa8"],
  ] as const)(
    "given the %s frame > then light keeps the board's %s, and dark draws it at least 3:1 on the card",
    (frame, light) => {
      const card = frameOf(frame);
      expect(card.className).toContain("border-2");
      expect(drawnColour(card, "border", "light")).toBe(light);
      expect(
        contrastRatio(
          drawnColour(card, "border", "dark"),
          drawnColour(card, "bg", "dark"),
        ),
      ).toBeGreaterThanOrEqual(3);
    },
  );
});
