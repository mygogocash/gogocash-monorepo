// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import QuestWinnerPayoutCell from "./QuestWinnerPayoutCell";
import type { QuestLeaderboardRow } from "@/types/quest";

const distributeQuestRank = vi.hoisted(() => vi.fn());

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "admin-1" } },
    status: "authenticated",
  }),
}));

vi.mock("@/lib/query/questQueries", () => ({
  distributeQuestRank: (...args: unknown[]) => distributeQuestRank(...args),
}));

const unpaid: QuestLeaderboardRow = {
  rank: 1,
  user_id: "6955f0f7e1e210338c1d2bd3",
  username: "Winner",
  email: "winner@example.com",
  point: 52224,
  extra_point_received: 50,
  extra_point_referral: 0,
  point_social_reward: 0,
  bonus_over_300_received: 0,
  reward: 1200,
  currency: "THB",
  payout_status: "unpaid",
  payout_conversion_id: null,
};

describe("QuestWinnerPayoutCell", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  beforeEach(() => {
    distributeQuestRank.mockResolvedValue({ conversion_status: "approved" });
  });

  it("given an unpaid funded rank > then Credit wallet asks for a reason and sends it trimmed (#4368)", async () => {
    const user = userEvent.setup();
    const onPaid = vi.fn();
    render(
      <QuestWinnerPayoutCell
        questId="quest-aug"
        row={unpaid}
        canPay
        onPaid={onPaid}
      />,
    );

    expect(screen.getByText("Unpaid")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Distribute" }));
    expect(
      screen.getByText(/Pay 1,200 THB to Winner \(rank 1\)/i),
    ).toBeInTheDocument();
    expect(screen.getByText("Saved to Platform activity.")).toBeInTheDocument();
    const credit = screen.getByRole("button", { name: "Credit wallet" });
    expect(credit).toBeDisabled();
    await user.type(
      screen.getByLabelText(/Reason/),
      "  Paid by hand after the board fix  ",
    );
    expect(credit).toBeEnabled();
    await user.click(credit);

    await waitFor(() => expect(distributeQuestRank).toHaveBeenCalledTimes(1));
    expect(distributeQuestRank).toHaveBeenCalledWith(
      {
        quest_id: "quest-aug",
        rank: 1,
        user: unpaid.user_id,
        expected_amount: 1200,
        expected_currency: "THB",
        reason: "Paid by hand after the board fix",
      },
      `legacy:quest:quest-aug:rank:1:user:${unpaid.user_id}`,
      "admin-1",
    );
    await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1));
  });

  it("given a reason of only spaces > then Credit wallet stays off and nothing is sent (#4368)", async () => {
    const user = userEvent.setup();
    render(
      <QuestWinnerPayoutCell
        questId="quest-aug"
        row={unpaid}
        canPay
        onPaid={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Distribute" }));
    await user.type(screen.getByLabelText(/Reason/), "   ");
    const credit = screen.getByRole("button", { name: "Credit wallet" });
    expect(credit).toBeDisabled();
    await user.click(credit);
    expect(distributeQuestRank).not.toHaveBeenCalled();
  });

  it("given a pasted reason past 500 UTF-16 code units > then the box keeps the first 500, the API's count, and an emoji-heavy reason at the limit is sent whole (#4368)", async () => {
    const user = userEvent.setup();
    render(
      <QuestWinnerPayoutCell
        questId="quest-aug"
        row={unpaid}
        canPay
        onPaid={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Distribute" }));
    const box = screen.getByLabelText(/Reason/) as HTMLTextAreaElement;
    expect(box.maxLength).toBe(500);
    await user.click(box);
    await user.paste("\u{1F600}".repeat(251));
    expect(box.value).toBe("\u{1F600}".repeat(250));
    await user.click(screen.getByRole("button", { name: "Credit wallet" }));

    await waitFor(() => expect(distributeQuestRank).toHaveBeenCalledTimes(1));
    expect(distributeQuestRank.mock.calls[0][0]).toMatchObject({
      reason: "\u{1F600}".repeat(250),
    });
  });

  it("given canPay is false > then Distribute stays hidden", () => {
    render(
      <QuestWinnerPayoutCell
        questId="quest-aug"
        row={unpaid}
        canPay={false}
        onPaid={() => undefined}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Distribute" }),
    ).not.toBeInTheDocument();
  });

  it("given a paid rank > then it shows Paid and no Distribute button", () => {
    render(
      <QuestWinnerPayoutCell
        questId="quest-aug"
        row={{ ...unpaid, payout_status: "paid" }}
        canPay
        onPaid={() => undefined}
      />,
    );
    expect(screen.getByText("Paid")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Distribute" }),
    ).not.toBeInTheDocument();
  });

  it("given a paid rank with a conversion number > then Check transaction opens that conversion", () => {
    render(
      <QuestWinnerPayoutCell
        questId="quest-aug"
        row={{
          ...unpaid,
          payout_status: "paid",
          payout_conversion_id: "abc123",
          payout_conversion_number: -4815162342,
        }}
        canPay
        onPaid={() => undefined}
      />,
    );
    const link = screen.getByRole("link", { name: "Check transaction" });
    expect(link).toHaveAttribute(
      "href",
      "/conversion?key=conversion_id&search=-4815162342",
    );
  });
});
