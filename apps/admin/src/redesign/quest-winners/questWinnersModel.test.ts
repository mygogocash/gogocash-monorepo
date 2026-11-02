import { describe, expect, it } from "vitest";

import { formatDateTimeLine } from "../format";
import {
  FIXTURE_DELAY3_LOCKS_AT,
  FIXTURE_DELAY3_QUEST,
  FIXTURE_FINAL_FIXED_AT,
  FIXTURE_FINAL_QUEST,
  FIXTURE_NOW_MS,
  FIXTURE_ROWS,
  FIXTURE_RUNNING_QUEST,
  FIXTURE_SCHEDULED_AT,
  FIXTURE_SCHEDULED_QUEST,
  FIXTURE_SETTLING_LOCKS_AT,
  FIXTURE_SETTLING_QUEST,
} from "./questWinnersFixtures";
import {
  bonusLine,
  canPayQuestPrize,
  defaultQuestId,
  listReadAfterLock,
  orderedQuests,
  paidWords,
  prizeCurrency,
  prizeWords,
  questOptionLabel,
  questPrizeKey,
  questPrizeRequest,
  staleListLine,
  winnerEmails,
  winnersGate,
  winnersOrderFixedAt,
} from "./questWinnersModel";

describe("winnersGate (#4251)", () => {
  it("given a settled round > then final, the green line and the time the order was fixed", () => {
    const gate = winnersGate(FIXTURE_FINAL_QUEST, FIXTURE_NOW_MS);
    expect(gate.final).toBe(true);
    expect(gate.line).toEqual({
      tone: "confirmation",
      text: `Final: safe to announce. The order was fixed on ${formatDateTimeLine(FIXTURE_FINAL_FIXED_AT)}.`,
    });
  });

  it("given a settled round with an account + purchase referral > then the late-referral caveat", () => {
    const gate = winnersGate(
      {
        ...FIXTURE_FINAL_QUEST,
        tasks: [
          {
            task_key: "t_ref",
            task_type: "friend_referral",
            completion_rule: "first_earning_conversion",
            points: 100,
            sort_order: 0,
            enabled: true,
          },
        ],
      },
      FIXTURE_NOW_MS,
    );
    expect(gate.final).toBe(true);
    expect(gate.line.text).toContain(
      "A referral second half can still land and move the order.",
    );
  });

  it("given a round still settling > then not final, amber, and when the order locks (1B)", () => {
    const gate = winnersGate(FIXTURE_SETTLING_QUEST, FIXTURE_NOW_MS);
    expect(gate.final).toBe(false);
    expect(gate.line).toEqual({
      tone: "rule",
      text: `Not final yet: the order locks on ${formatDateTimeLine(FIXTURE_SETTLING_LOCKS_AT)}. Emails stay hidden until then.`,
    });
  });

  it("given a running round > then not final with the end and the lock", () => {
    const gate = winnersGate(FIXTURE_RUNNING_QUEST, FIXTURE_NOW_MS);
    expect(gate.final).toBe(false);
    expect(gate.line.tone).toBe("rule");
    expect(gate.line.text).toContain("Not final yet: the round runs until");
  });

  it("given prizes sent > then final, the record line and the time the order was fixed", () => {
    const gate = winnersGate(
      { ...FIXTURE_SETTLING_QUEST, reward_status: true },
      FIXTURE_NOW_MS,
    );
    expect(gate.final).toBe(true);
    expect(gate.line).toEqual({
      tone: "confirmation",
      text: `Prizes sent: this is the record of who was paid. The order was fixed on ${formatDateTimeLine(FIXTURE_SETTLING_LOCKS_AT)}.`,
    });
  });

  it("given unreadable dates > then shut (fails closed)", () => {
    const gate = winnersGate(
      { ...FIXTURE_FINAL_QUEST, end_date: "not a date" },
      FIXTURE_NOW_MS,
    );
    expect(gate.final).toBe(false);
    expect(gate.line.text).toBe(
      "This round's dates can't be read, so emails stay hidden.",
    );
  });

  it("given a delay of 0 > then the order was fixed at the end itself", () => {
    expect(
      winnersOrderFixedAt({
        ...FIXTURE_FINAL_QUEST,
        reward_distribution_delay_days: 0,
      })?.getTime(),
    ).toBe(Date.parse(FIXTURE_FINAL_QUEST.end_date as string));
  });
});

describe("winnersGate reads the quest's stored dates (#4251)", () => {
  it("given a stored pay date > then hidden 1 ms before it, even past the 7-day arithmetic, and final at it", () => {
    const before = winnersGate(
      FIXTURE_SCHEDULED_QUEST,
      FIXTURE_SCHEDULED_AT.getTime() - 1,
    );
    expect(before.final).toBe(false);
    expect(before.line).toEqual({
      tone: "rule",
      text: `Not final yet: the order locks on ${formatDateTimeLine(FIXTURE_SCHEDULED_AT)}. Emails stay hidden until then.`,
    });
    // 09:00 on 7 Nov is when the 7-day arithmetic alone would open them.
    expect(
      winnersGate(FIXTURE_SCHEDULED_QUEST, FIXTURE_SETTLING_LOCKS_AT.getTime())
        .final,
    ).toBe(false);

    const at = winnersGate(
      FIXTURE_SCHEDULED_QUEST,
      FIXTURE_SCHEDULED_AT.getTime(),
    );
    expect(at.final).toBe(true);
    expect(at.line.text).toBe(
      `Final: safe to announce. The order was fixed on ${formatDateTimeLine(FIXTURE_SCHEDULED_AT)}.`,
    );
    expect(winnersOrderFixedAt(FIXTURE_SCHEDULED_QUEST)?.getTime()).toBe(
      FIXTURE_SCHEDULED_AT.getTime(),
    );
  });

  it("given a stored delay of 3 days > then hidden 1 ms before 09:00 Bangkok on day 3, and final at it", () => {
    const before = winnersGate(
      FIXTURE_DELAY3_QUEST,
      FIXTURE_DELAY3_LOCKS_AT.getTime() - 1,
    );
    expect(before.final).toBe(false);
    expect(before.line.text).toBe(
      `Not final yet: the order locks on ${formatDateTimeLine(FIXTURE_DELAY3_LOCKS_AT)}. Emails stay hidden until then.`,
    );

    const at = winnersGate(
      FIXTURE_DELAY3_QUEST,
      FIXTURE_DELAY3_LOCKS_AT.getTime(),
    );
    expect(at.final).toBe(true);
    expect(at.line.text).toBe(
      `Final: safe to announce. The order was fixed on ${formatDateTimeLine(FIXTURE_DELAY3_LOCKS_AT)}.`,
    );
  });
});

describe("listReadAfterLock (#4251 review round 3)", () => {
  const fixedMs = FIXTURE_FINAL_FIXED_AT.getTime();

  it("given a list read before the order was fixed > then not current; at or after it > current", () => {
    expect(
      listReadAfterLock(FIXTURE_FINAL_QUEST, fixedMs - 1, FIXTURE_NOW_MS),
    ).toBe(false);
    expect(
      listReadAfterLock(FIXTURE_FINAL_QUEST, fixedMs, FIXTURE_NOW_MS),
    ).toBe(true);
    expect(
      listReadAfterLock(FIXTURE_FINAL_QUEST, FIXTURE_NOW_MS, FIXTURE_NOW_MS),
    ).toBe(true);
  });

  it("given nothing read yet > then not current", () => {
    expect(listReadAfterLock(FIXTURE_FINAL_QUEST, 0, FIXTURE_NOW_MS)).toBe(
      false,
    );
  });

  it("reads the stored pay date as the lock", () => {
    const scheduledMs = FIXTURE_SCHEDULED_AT.getTime();
    const now = scheduledMs + 60_000;
    expect(
      listReadAfterLock(FIXTURE_SCHEDULED_QUEST, scheduledMs - 1, now),
    ).toBe(false);
    expect(listReadAfterLock(FIXTURE_SCHEDULED_QUEST, scheduledMs, now)).toBe(
      true,
    );
  });

  it("given a round paid before its lock > then any read is the record", () => {
    expect(
      listReadAfterLock(
        { ...FIXTURE_SETTLING_QUEST, reward_status: true },
        FIXTURE_NOW_MS - 60_000,
        FIXTURE_NOW_MS,
      ),
    ).toBe(true);
  });

  it("says, in amber, that the list on screen predates the lock", () => {
    expect(staleListLine(FIXTURE_FINAL_QUEST)).toEqual({
      tone: "rule",
      text: `The order was fixed on ${formatDateTimeLine(FIXTURE_FINAL_FIXED_AT)}, after this list was read. Emails stay hidden until the list is read again.`,
    });
  });
});

describe("quest picker", () => {
  it("lists the latest end first and opens on the newest round that has started", () => {
    const quests = [
      FIXTURE_FINAL_QUEST,
      FIXTURE_RUNNING_QUEST,
      FIXTURE_SETTLING_QUEST,
    ];
    expect(orderedQuests(quests).map((quest) => quest._id)).toEqual([
      "q_nov_2026",
      "q_oct_2026",
      "q_sep_2026",
    ]);
    expect(
      defaultQuestId(quests, Date.parse("2026-10-20T12:00:00+07:00")),
    ).toBe("q_oct_2026");
    expect(defaultQuestId([], FIXTURE_NOW_MS)).toBe("");
  });

  it("names a quest without a name by its dates", () => {
    expect(questOptionLabel(FIXTURE_FINAL_QUEST)).toBe("GGQ September 2026");
    // The label reads the viewer's local day (`format.ts`), so the dates are
    // local noons: the same day on a Bangkok laptop and on the UTC CI runner.
    expect(
      questOptionLabel({
        ...FIXTURE_FINAL_QUEST,
        name: " ",
        start_date: new Date(2026, 8, 1, 12).toISOString(),
        end_date: new Date(2026, 8, 30, 12).toISOString(),
      }),
    ).toBe("Quest 01/09/2026 to 30/09/2026");
  });

  it("leaves draft revisions out, as Quest home does, so no draft is ever paid", () => {
    const draft = {
      ...FIXTURE_FINAL_QUEST,
      _id: "q_sep_2026_draft",
      publication_status: "draft" as const,
    };
    const published = {
      ...FIXTURE_SETTLING_QUEST,
      publication_status: "published" as const,
    };
    expect(
      orderedQuests([FIXTURE_FINAL_QUEST, draft, published]).map(
        (quest) => quest._id,
      ),
    ).toEqual(["q_oct_2026", "q_sep_2026"]);
    expect(defaultQuestId([draft], FIXTURE_NOW_MS)).toBe("");
  });
});

describe("rows", () => {
  it("reads Paid, Unpaid and No prize as the classic payout cell", () => {
    expect(FIXTURE_ROWS.map(paidWords)).toEqual([
      "Paid",
      "Unpaid",
      "Unpaid",
      "Unpaid",
      "Paid",
      "No prize",
    ]);
  });

  it("reads a rank the server marks not_funded as No prize, whatever its amount", () => {
    expect(paidWords({ ...FIXTURE_ROWS[1], payout_status: "not_funded" })).toBe(
      "No prize",
    );
  });

  it("keeps bonus points to one small line", () => {
    expect(bonusLine(FIXTURE_ROWS[0])).toBe(
      "Quest 150 · Referral 50 · Social 25",
    );
  });

  it("copies the emails of members holding a prize, rank order, once each", () => {
    expect(winnerEmails([...FIXTURE_ROWS].reverse())).toEqual([
      "ploy@example.com",
      "krit@example.com",
      "nok@example.com",
      "arm@example.com",
      "mew@example.com",
    ]);
  });

  it("given two prize rows with one address > then it is copied once, at its first rank", () => {
    const rows = FIXTURE_ROWS.map((row) =>
      row.rank === 3 ? { ...row, email: " krit@example.com " } : row,
    );
    expect(winnerEmails(rows)).toEqual([
      "ploy@example.com",
      "krit@example.com",
      "arm@example.com",
      "mew@example.com",
    ]);
  });
});

describe("Pay into wallet", () => {
  it("is for a Super Admin or the Accountant only", () => {
    expect(canPayQuestPrize("super_admin", "superadmin")).toBe(true);
    expect(canPayQuestPrize("accountant", "accountant")).toBe(true);
    expect(canPayQuestPrize("admin", "approver")).toBe(false);
    expect(canPayQuestPrize("editor", "support")).toBe(false);
    expect(canPayQuestPrize("viewer", "viewer")).toBe(false);
    expect(canPayQuestPrize(undefined, undefined)).toBe(false);
  });

  it("reads either vocabulary alone, so a session missing one still decides", () => {
    expect(canPayQuestPrize("accountant", undefined)).toBe(true);
    expect(canPayQuestPrize(undefined, "accountant")).toBe(true);
    expect(canPayQuestPrize("super_admin", undefined)).toBe(true);
    expect(canPayQuestPrize(undefined, "superadmin")).toBe(true);
  });

  it("cuts the prize to 2 decimals and never rounds it (#3106)", () => {
    expect(prizeWords({ ...FIXTURE_ROWS[1], reward: 1234.567 })).toBe(
      "1,234.56 THB",
    );
    expect(prizeWords(FIXTURE_ROWS[1])).toBe("800.00 THB");
  });

  it("reads the currency as the server does: upper case, THB when empty", () => {
    expect(prizeCurrency({ ...FIXTURE_ROWS[1], currency: "thb" })).toBe("THB");
    expect(prizeCurrency({ ...FIXTURE_ROWS[1], currency: "usd" })).toBe("USD");
    expect(prizeCurrency({ ...FIXTURE_ROWS[1], currency: "" })).toBe("THB");
    expect(prizeWords({ ...FIXTURE_ROWS[1], currency: "thb" })).toBe(
      "800.00 THB",
    );
  });

  it("sends the exact prize the server holds, not the cut figure", () => {
    expect(
      questPrizeRequest(
        "q_sep_2026",
        { ...FIXTURE_ROWS[1], reward: 1234.567 },
        "THB",
        "",
      ).expected_amount,
    ).toBe(1234.567);
  });

  it("sends the classic page's payout key", () => {
    expect(questPrizeKey("q_sep_2026", 2, "65a000000000000000000002")).toBe(
      "legacy:quest:q_sep_2026:rank:2:user:65a000000000000000000002",
    );
  });

  it("sends the reason, trimmed, now that the server keeps it (#4368)", () => {
    expect(
      questPrizeRequest(
        "q_sep_2026",
        FIXTURE_ROWS[1],
        "THB",
        "  Late payout after the board fix  ",
      ),
    ).toEqual({
      quest_id: "q_sep_2026",
      rank: 2,
      user: FIXTURE_ROWS[1].user_id,
      expected_amount: 800,
      expected_currency: "THB",
      reason: "Late payout after the board fix",
    });
  });
});
