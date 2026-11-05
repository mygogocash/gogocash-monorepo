// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import MemberBenefitCard from "./MemberBenefitCard";
import { membershipCard } from "./memberBenefits";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

afterEach(() => {
  cleanup();
});

/**
 * #5469 (founder, 4 Nov 2026: A): the API has membership routes only for tier
 * and cancel, and cancel needs a reason. So the membership card offers Cancel
 * alone, with a required reason; the subscription card, whose route serves all
 * four actions, keeps them and sends no reason.
 */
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

type CardProps = ComponentProps<typeof MemberBenefitCard>;

/** A stand-in for the action call, answering at once. */
const fakeAct = () => vi.fn<CardProps["act"]>(async () => ({}));

function renderCard(props: {
  noun: CardProps["noun"];
  act: CardProps["act"];
  actions?: CardProps["actions"];
  cancelReason?: boolean;
}) {
  return render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <MemberBenefitCard
        card={MEMBERSHIP}
        actionId="u1"
        refreshKey={["test"]}
        {...props}
      />
    </QueryClientProvider>,
  );
}

const optionsOf = () =>
  within(screen.getByLabelText("Actions"))
    .getAllByRole("option")
    .map((option) => option.textContent);

describe("MemberBenefitCard: offers only the actions its API serves (#5469)", () => {
  it("the membership card offers Cancel alone", () => {
    renderCard({
      noun: "Membership",
      act: fakeAct(),
      actions: ["cancel"],
      cancelReason: true,
    });
    expect(optionsOf()).toEqual(["Choose…", "Cancel"]);
  });

  it("the subscription card keeps Pause, Resume, Add days and Cancel", () => {
    renderCard({ noun: "Subscription", act: vi.fn() });
    expect(optionsOf()).toEqual([
      "Choose…",
      "Pause",
      "Resume",
      "Add days",
      "Cancel",
    ]);
  });

  it("membership Cancel asks for a reason and sends it, trimmed", async () => {
    const user = userEvent.setup();
    const act = fakeAct();
    renderCard({
      noun: "Membership",
      act,
      actions: ["cancel"],
      cancelReason: true,
    });
    fireEvent.change(screen.getByLabelText("Actions"), {
      target: { value: "cancel" },
    });
    const dialog = screen.getByRole("dialog", {
      name: "Cancel this membership?",
    });
    const confirm = within(dialog).getByRole("button", {
      name: "Cancel membership",
    });
    expect(confirm).toBeDisabled();
    await user.type(
      within(dialog).getByRole("textbox", { name: "Reason" }),
      "  Member asked by email, ticket 4410  ",
    );
    await user.click(confirm);
    await waitFor(() =>
      expect(act).toHaveBeenCalledWith("u1", "cancel", {
        reason: "Member asked by email, ticket 4410",
      }),
    );
  });

  it("subscription Cancel sends no reason, since its route refuses unknown fields", async () => {
    const act = fakeAct();
    renderCard({ noun: "Subscription", act });
    fireEvent.change(screen.getByLabelText("Actions"), {
      target: { value: "cancel" },
    });
    const dialog = screen.getByRole("dialog", {
      name: "Cancel this subscription?",
    });
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Cancel subscription" }),
    );
    await waitFor(() =>
      expect(act).toHaveBeenCalledWith("u1", "cancel", undefined),
    );
  });

  it("the Benefits page gives the membership card Cancel alone with a reason, and the subscription card its defaults", () => {
    const page = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "MemberBenefitsPage.tsx",
      ),
      "utf8",
    );
    const membership = page.slice(
      page.indexOf("act={putMembershipUserAction}"),
      page.indexOf('noun="Membership"'),
    );
    expect(membership).toContain('actions={["cancel"]}');
    expect(membership).toContain("cancelReason");
    const subscription = page.slice(
      page.indexOf("act={putSubscriptionAction}"),
      page.indexOf('noun="Subscription"'),
    );
    expect(subscription).not.toContain("actions=");
    expect(subscription).not.toContain("cancelReason");
  });
});
