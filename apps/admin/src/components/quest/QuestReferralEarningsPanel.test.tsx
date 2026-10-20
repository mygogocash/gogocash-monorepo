// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { QuestReferralEarningsResponse } from "@/types/quest";

import { QuestReferralEarningsView } from "./QuestReferralEarningsPanel";
import {
  DEFAULT_MAX_REFERRALS_PER_USER,
  makeTaskConfigDraft,
  withDefaultReferralCap,
} from "./QuestTable";

afterEach(cleanup);

function response(
  overrides: Partial<QuestReferralEarningsResponse> = {},
  rules: Partial<QuestReferralEarningsResponse["rules"]> = {},
): QuestReferralEarningsResponse {
  return {
    quest_id: "q1",
    has_referral_task: true,
    rules: {
      referral_v2_enabled: true,
      referral_v2_started_at: "2026-09-30T17:00:00.000Z",
      completion_rule: "first_earning_conversion",
      points: 100,
      joined_points: 50,
      purchased_points: 50,
      max_referrals_per_user: 10,
      ...rules,
    },
    totals: {
      inviters: 1,
      friends_counted: 1,
      points_active: 50,
      friends_awaiting_phone: 2,
    },
    inviters: [
      {
        inviter_id: "i1",
        inviter_name: "ann",
        friends_counted: 1,
        points_active: 50,
        friends: [
          {
            friend_id: "f1",
            friend_name: "bo",
            joined: { state: "paid", points: 50 },
            purchased: { state: "reversed", points: 0 },
          },
        ],
      },
    ],
    truncated: false,
    ...overrides,
  };
}

describe("QuestReferralEarningsView (#2586)", () => {
  it("given REFERRAL_V2_ENABLED is off > renders nothing", () => {
    const { container } = render(
      <QuestReferralEarningsView
        data={response({}, { referral_v2_enabled: false })}
        loading={false}
        error={null}
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it("given the quest has no referral task > renders nothing", () => {
    const { container } = render(
      <QuestReferralEarningsView
        data={response({ has_referral_task: false })}
        loading={false}
        error={null}
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it("states the approved rules with the quest's own numbers", () => {
    render(
      <QuestReferralEarningsView
        data={response()}
        loading={false}
        error={null}
      />,
    );

    const rules = screen.getByTestId("quest-referral-rules");
    expect(rules).toHaveTextContent("once per friend");
    expect(rules).toHaveTextContent(
      "50 points when the friend joins and verifies their phone, 50 more at their first approved cashback.",
    );
    expect(rules).toHaveTextContent("Up to 10 friends per inviter");
    expect(rules).toHaveTextContent("the friend keeps their slot");
    // 17:00Z is midnight in Bangkok, on a 24-hour clock.
    expect(rules).toHaveTextContent("1 Oct 2026, 00:00");
    // Points only — never a cash promise.
    expect(rules).not.toHaveTextContent(/฿|THB|cash bonus/i);
  });

  it("shows who earned what, one line per friend with both halves", () => {
    render(
      <QuestReferralEarningsView
        data={response()}
        loading={false}
        error={null}
      />,
    );

    const panel = screen.getByTestId("quest-referral-earnings");
    expect(panel).toHaveTextContent("ann");
    expect(panel).toHaveTextContent("bo");
    expect(panel).toHaveTextContent("Paid(50)");
    expect(panel).toHaveTextContent("Reversed");
    expect(panel).toHaveTextContent("Waiting on a verified phone 2");
  });

  it("given an account-only task > has no purchase column", () => {
    render(
      <QuestReferralEarningsView
        data={response(
          {},
          { completion_rule: "account_created", purchased_points: 0 },
        )}
        loading={false}
        error={null}
      />,
    );

    expect(screen.queryByText("Purchase half")).not.toBeInTheDocument();
  });

  it("given the read failed > surfaces the API reason", () => {
    render(
      <QuestReferralEarningsView
        data={undefined}
        loading={false}
        error={{ response: { data: { message: "Quest not found." } } }}
      />,
    );

    expect(
      screen.getByTestId("quest-referral-earnings-error"),
    ).toHaveTextContent("Quest not found.");
  });
});

describe("the default referral cap (#2586 rule 6)", () => {
  it("fills 10 when a task becomes a friend referral and the cap is empty", () => {
    expect(DEFAULT_MAX_REFERRALS_PER_USER).toBe(10);
    expect(
      withDefaultReferralCap(makeTaskConfigDraft(null), "friend_referral")
        .maxReferralsPerUser,
    ).toBe("10");
  });

  it("never replaces a cap the operator typed", () => {
    const draft = { ...makeTaskConfigDraft(null), maxReferralsPerUser: "3" };
    expect(withDefaultReferralCap(draft, "friend_referral")).toBe(draft);
  });

  it("leaves other task types alone", () => {
    const draft = makeTaskConfigDraft(null);
    expect(withDefaultReferralCap(draft, "brand_purchase")).toBe(draft);
  });
});
