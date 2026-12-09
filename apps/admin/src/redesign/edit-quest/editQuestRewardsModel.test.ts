import { describe, expect, it } from "vitest";

import type { ResponseQuestDate } from "@/types/quest";

import {
  canAddRank,
  draftPoolWords,
  draftPrizes,
  lockedRankProblem,
  payoutWhen,
  rewardsChanged,
  rewardsFromQuest,
  rewardsLocks,
  rewardsOutcome,
  rewardsProblems,
  withNewRank,
  withSavedRanksRestored,
  withoutRow,
} from "./editQuestRewardsModel";

function quest(over: Partial<ResponseQuestDate> = {}): ResponseQuestDate {
  return {
    _id: "q1",
    campaign_revision: 1,
    config_revision: 4,
    start_date: "2030-01-31T17:00:00.000Z",
    end_date: "2030-02-28T16:59:00.000Z",
    reward_distribution_mode: "after_days",
    reward_distribution_delay_days: 7,
    reward_distribution_scheduled_at: "2030-03-07T16:59:00.000Z",
    rewards: [
      { rank: 2, reward: 300, currency: "thb" },
      { rank: 1, reward: 500.129, currency: "" },
    ],
    ...over,
  } as ResponseQuestDate;
}

describe("editQuestRewardsModel", () => {
  it("offers Add rank up to rank 99, and not once rank 100 is on the list (#7489 review)", () => {
    const ladder = (last: number) =>
      rewardsFromQuest(
        quest({
          rewards: Array.from({ length: last }, (_, index) => ({
            rank: index + 1,
            reward: 1,
            currency: "THB",
          })),
        }),
      );
    expect(canAddRank(ladder(99))).toBe(true);
    expect(canAddRank(ladder(100))).toBe(false);
    // A gap below 100 does not matter: rank 100 alone is the last.
    expect(
      canAddRank(
        rewardsFromQuest(
          quest({ rewards: [{ rank: 100, reward: 1, currency: "THB" }] }),
        ),
      ),
    ).toBe(false);
    expect(canAddRank(rewardsFromQuest(quest({ rewards: [] })))).toBe(true);
  });

  it("reads the prizes in rank order, currency as the server stores it", () => {
    const draft = rewardsFromQuest(quest());
    expect(draft.rows).toEqual([
      { rank: 1, text: "500.129", currency: "THB", stored: 500.129 },
      { rank: 2, text: "300", currency: "THB", stored: 300 },
    ]);
    expect(draft.delayText).toBe("7");
  });

  it("the same amount typed another way is no change; a new amount is", () => {
    const base = quest();
    const draft = rewardsFromQuest(base);
    const same = {
      ...draft,
      rows: draft.rows.map((row) =>
        row.rank === 2 ? { ...row, text: "300.00" } : row,
      ),
    };
    expect(rewardsChanged(same, base)).toBe(false);
    const other = {
      ...draft,
      rows: draft.rows.map((row) =>
        row.rank === 2 ? { ...row, text: "301" } : row,
      ),
    };
    expect(rewardsChanged(other, base)).toBe(true);
  });

  it("a new rank goes last and empty; removing one moves the rest up", () => {
    const draft = withNewRank(rewardsFromQuest(quest()));
    expect(draft.rows.map((row) => row.rank)).toEqual([1, 2, 3]);
    expect(rewardsProblems(draft)).toEqual([
      { field: "rank-3", message: "Type the prize in THB." },
    ]);
    expect(
      withoutRow(draft, 1).rows.map((row) => [row.rank, row.text]),
    ).toEqual([
      [1, "300"],
      [2, ""],
    ]);
  });

  it("the pool is cut per prize and kept per currency", () => {
    const draft = rewardsFromQuest(
      quest({
        rewards: [
          { rank: 1, reward: 0.105, currency: "USD" },
          { rank: 2, reward: 0.105, currency: "USD" },
          { rank: 3, reward: 10, currency: "THB" },
        ],
      }),
    );
    expect(draftPoolWords(draft)).toBe("0.20 USD + 10.00 THB");
  });

  it("the payout on the Bangkok clock; by hand has none", () => {
    const base = quest();
    expect(payoutWhen(base, rewardsFromQuest(base))).toEqual({
      date: "07/03/2030",
      time: "23:59",
    });
    // A changed number of days is counted from the end, at its time of day.
    expect(
      payoutWhen(base, { ...rewardsFromQuest(base), delayText: "1" }),
    ).toEqual({ date: "01/03/2030", time: "23:59" });
    expect(
      payoutWhen(base, { ...rewardsFromQuest(base), mode: "manual" }),
    ).toEqual({ date: "—", time: "—" });
  });

  it("a locked rank changed or dropped under the edit stops the save", () => {
    const base = quest();
    const draft = rewardsFromQuest(base);
    expect(lockedRankProblem(draft, base, new Set([1, 2]))).toBeNull();
    const changed = {
      ...draft,
      rows: draft.rows.map((row) =>
        row.rank === 1 ? { ...row, text: "600" } : row,
      ),
    };
    expect(lockedRankProblem(changed, base, new Set([1, 2]))?.message).toMatch(
      /Rank 1 differs/,
    );
    expect(
      lockedRankProblem(withoutRow(draft, 1), base, new Set([1, 2]))?.message,
    ).toMatch(/Rank 1 differs/);
  });

  it("a locked rank emptied or left as text that is no prize is never the saved prize (#7489 review)", () => {
    const base = quest();
    const draft = rewardsFromQuest(base);
    const withText = (text: string) => ({
      ...draft,
      rows: draft.rows.map((row) => (row.rank === 1 ? { ...row, text } : row)),
    });
    expect(
      lockedRankProblem(withText(""), base, new Set([1, 2]))?.message,
    ).toMatch(/Rank 1 differs/);
    expect(
      lockedRankProblem(withText("abc"), base, new Set([1, 2]))?.message,
    ).toMatch(/Rank 1 differs/);
  });

  it("given days typed with a leading zero > judges the save by the number sent", () => {
    const base = quest();
    const sent = {
      base,
      draft: { ...rewardsFromQuest(base), delayText: "010" },
    };
    expect(
      rewardsOutcome(
        sent,
        quest({ config_revision: 5, reward_distribution_delay_days: 10 }),
      ),
    ).toBe("saved");
  });

  it("judges an unclear save by what a later read holds", () => {
    const base = quest();
    const draft = {
      ...rewardsFromQuest(base),
      rows: rewardsFromQuest(base).rows.map((row) =>
        row.rank === 2 ? { ...row, text: "350" } : row,
      ),
    };
    const sent = { base, draft };
    // Only another step moved the revisions: not saved.
    expect(rewardsOutcome(sent, quest({ campaign_revision: 2 }))).toBe(
      "notSaved",
    );
    expect(
      rewardsOutcome(
        sent,
        quest({
          config_revision: 5,
          rewards: [
            { rank: 1, reward: 500.129, currency: "THB" },
            { rank: 2, reward: 350, currency: "THB" },
          ],
        }),
      ),
    ).toBe("saved");
    expect(
      rewardsOutcome(
        sent,
        quest({
          config_revision: 5,
          rewards: [{ rank: 1, reward: 1, currency: "THB" }],
        }),
      ),
    ).toBe("other");
  });

  it("with no lock read, nothing may change", () => {
    const base = quest();
    const now = Date.parse("2026-12-03T00:00:00.000Z");
    expect(rewardsLocks(base, undefined, now).all).toBe(true);
    expect(
      rewardsLocks(
        base,
        {
          can_edit_rewards: true,
          can_edit_rewards_live: false,
        } as Parameters<typeof rewardsLocks>[1],
        now,
      ),
    ).toMatchObject({ stage: "before", all: false });
  });
  it("given the stored amount typed another way > it travels exactly as stored, never cut (#7489 R8)", () => {
    const draft = rewardsFromQuest(quest());
    const retyped = {
      ...draft,
      rows: draft.rows.map((row) =>
        row.rank === 1 ? { ...row, text: "500.1290" } : row,
      ),
    };
    expect(draftPrizes(retyped)?.[0]).toMatchObject({ reward: 500.129 });
    expect(rewardsChanged(retyped, quest())).toBe(false);
    const leading = {
      ...draft,
      rows: draft.rows.map((row) =>
        row.rank === 1 ? { ...row, text: "0500.129" } : row,
      ),
    };
    expect(draftPrizes(leading)?.[0]).toMatchObject({ reward: 500.129 });
    // A new amount is cut, as any typed prize is.
    const other = {
      ...draft,
      rows: draft.rows.map((row) =>
        row.rank === 1 ? { ...row, text: "500.139" } : row,
      ),
    };
    expect(draftPrizes(other)?.[0]).toMatchObject({ reward: 500.13 });
  });

  it("removing a rank moves only the ranks after it; a gap before it stays (#7489 R18)", () => {
    const draft = rewardsFromQuest(
      quest({
        rewards: [
          { rank: 1, reward: 500, currency: "THB" },
          { rank: 3, reward: 300, currency: "THB" },
          { rank: 4, reward: 200, currency: "THB" },
          { rank: 5, reward: 100, currency: "THB" },
        ],
      }),
    );
    expect(
      withoutRow(draft, 4).rows.map((row) => [row.rank, row.text]),
    ).toEqual([
      [1, "500"],
      [3, "300"],
      [4, "100"],
    ]);
  });

  it("given a stored prize in exponent form > it travels as stored and blocks nothing (#7489 review)", () => {
    const base = quest({
      rewards: [{ rank: 1, reward: 0.0000001, currency: "THB" }],
    });
    const draft = { ...rewardsFromQuest(base), mode: "manual" as const };
    expect(draft.rows[0]?.text).toBe("1e-7");
    expect(rewardsProblems(draft)).toEqual([]);
    expect(draftPrizes(draft)?.[0]).toMatchObject({ reward: 0.0000001 });
    expect(rewardsChanged(draft, base)).toBe(true);
  });

  it("a locked rank compares its currency too; an unchanged mixed ladder passes (#7489 review)", () => {
    const base = quest({
      rewards: [
        { rank: 1, reward: 500, currency: "THB" },
        { rank: 2, reward: 500, currency: "USD" },
      ],
    });
    const locked = new Set([1, 2]);
    const draft = rewardsFromQuest(base);
    expect(lockedRankProblem(draft, base, locked)).toBeNull();
    const swapped = {
      ...draft,
      rows: draft.rows.map((row) => ({
        ...row,
        currency: row.currency === "THB" ? "USD" : "THB",
      })),
    };
    expect(lockedRankProblem(swapped, base, locked)?.message).toContain(
      "Rank 1 differs",
    );
  });

  it("putting back the saved prizes keeps new ranks after them and the way of paying", () => {
    const base = quest({
      rewards: [
        { rank: 1, reward: 500, currency: "THB" },
        { rank: 2, reward: 300, currency: "THB" },
      ],
    });
    const edited = withNewRank({
      ...withoutRow(rewardsFromQuest(base), 1),
      mode: "manual",
    });
    const typed = {
      ...edited,
      rows: edited.rows.map((row) =>
        row.stored === null ? { ...row, text: "50" } : row,
      ),
    };
    const restored = withSavedRanksRestored(typed, base, new Set([1, 2]));
    expect(restored.mode).toBe("manual");
    expect(restored.rows.map((row) => [row.rank, row.text])).toEqual([
      [1, "500"],
      [2, "300"],
      [3, "50"],
    ]);
    expect(lockedRankProblem(restored, base, new Set([1, 2]))).toBeNull();
  });

  it("given a stored 1e-7 retyped as 0.0000001 > it travels as stored, never cut to 0 (#7489 review)", () => {
    const base = quest({
      rewards: [{ rank: 1, reward: 0.0000001, currency: "THB" }],
    });
    const draft = rewardsFromQuest(base);
    const retyped = {
      ...draft,
      rows: draft.rows.map((row) => ({ ...row, text: "0.0000001" })),
    };
    expect(draftPrizes(retyped)?.[0]).toMatchObject({ reward: 0.0000001 });
    expect(rewardsChanged(retyped, base)).toBe(false);
  });

  it("given a huge exponent typed over a saved prize > says it is not a prize, never throws (#7489 review)", () => {
    const base = quest({
      rewards: [{ rank: 1, reward: 0.0000001, currency: "THB" }],
    });
    const draft = rewardsFromQuest(base);
    for (const text of ["1e999999999999", "1e-999999999999", "1e325"]) {
      const typed = {
        ...draft,
        rows: draft.rows.map((row) => ({ ...row, text })),
      };
      expect(() => draftPrizes(typed)).not.toThrow();
      expect(draftPrizes(typed)).toBeNull();
      expect(rewardsProblems(typed).length).toBeGreaterThan(0);
    }
  });

  it("putting back saved prizes past the last rank > says so on that rank (#7489 review)", () => {
    const base = quest({
      rewards: [
        { rank: 1, reward: 500, currency: "THB" },
        { rank: 100, reward: 1, currency: "THB" },
      ],
    });
    const edited = withNewRank(withoutRow(rewardsFromQuest(base), 1));
    const typed = {
      ...edited,
      rows: edited.rows.map((row) =>
        row.stored === null ? { ...row, text: "5" } : row,
      ),
    };
    const restored = withSavedRanksRestored(typed, base, new Set([1, 100]));
    expect(restored.rows.map((row) => row.rank)).toEqual([1, 100, 101]);
    expect(rewardsProblems(restored)).toEqual([
      {
        field: "rank-101",
        message: "Rank 101 is past the last rank (100). Remove it to save.",
      },
    ]);
    expect(rewardsProblems(withoutRow(restored, 101))).toEqual([]);
  });
});
