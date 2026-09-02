import { describe, expect, it } from "vitest";

import {
  questRewardLockNotice,
  questScheduleAdvisory,
} from "./questScheduleAdvisory";

describe("questScheduleAdvisory", () => {
  it("given a new quest starting in the future > then it confirms everything stays editable", () => {
    const advisory = questScheduleAdvisory({
      status: "scheduled",
      creatingNew: true,
    });

    expect(advisory?.tone).toBe("success");
    expect(advisory?.title).toMatch(/starts in the future/i);
  });

  it("given a new quest starting in the past > then it says to choose a later start", () => {
    const advisory = questScheduleAdvisory({
      status: "open",
      creatingNew: true,
    });

    expect(advisory?.tone).toBe("warning");
    expect(advisory?.body).toMatch(/choose a later start/i);
  });

  /**
   * The GGQ August 2026 guard. A quest created after its own start instant is
   * born already-running, so the warning has to name that while the operator
   * can still move the date.
   */
  it("given a new quest whose window has already closed > then it still says to choose a later start", () => {
    const advisory = questScheduleAdvisory({
      status: "close",
      creatingNew: true,
    });

    expect(advisory?.body).toMatch(/choose a later start/i);
  });

  it("given an existing quest not yet started > then it confirms everything stays editable", () => {
    const advisory = questScheduleAdvisory({
      status: "scheduled",
      creatingNew: false,
    });

    expect(advisory?.tone).toBe("success");
    expect(advisory?.title).toMatch(/starts in the future/i);
  });

  /**
   * "Choose a later start" is advice a running quest cannot take — its window
   * locked the moment it opened. Saying so instead keeps the amber box worth
   * reading.
   */
  /**
   * The schedule box sits in General, so it speaks for the SCHEDULE. It used
   * to end on a sentence about prizes, which is a prize rule announced in the
   * wrong room — the operator read it beside the date fields and still had to
   * work out where prizes live. That sentence now belongs to the Rewards step.
   */
  it("given a running quest > then the schedule box says nothing about prizes", () => {
    const advisory = questScheduleAdvisory({
      status: "open",
      creatingNew: false,
    });

    expect(`${advisory?.title} ${advisory?.body}`).not.toMatch(/prize/i);
  });

  it("given an existing quest already running > then it reports the locked window rather than a later start", () => {
    const advisory = questScheduleAdvisory({
      status: "open",
      creatingNew: false,
    });

    expect(advisory?.tone).toBe("warning");
    expect(advisory?.title).toMatch(/already running/i);
    expect(advisory?.body).not.toMatch(/choose a later start/i);
  });

  /**
   * Nothing about the schedule of a finished campaign is actionable. An amber
   * box demanding a change that cannot be made is the fastest way to teach an
   * operator to ignore every amber box on the page.
   */
  it("given an existing quest that has ended > then no schedule advice is offered", () => {
    expect(
      questScheduleAdvisory({ status: "close", creatingNew: false }),
    ).toBeNull();
  });
});

/**
 * The prize rule, stated where prizes are edited.
 *
 * A saved prize is locked outright once the quest is running — not "locked
 * behind a confirmation". Entrants are competing for the amounts on the
 * screen, and a prize table that can still move is a promise that can still
 * be broken.
 */
/**
 * ONE notice, not two.
 *
 * The Rewards step used to show a hardcoded green "change these any time
 * before the quest starts" footer AND, on a running quest, an orange lock
 * banner — at the same time, saying opposite things. The green one also still
 * described the confirmation prompt that the lock replaced, so on a live quest
 * the operator was told to expect a dialog that no longer exists.
 *
 * Green now means "nothing is locked", orange means "something is". They are
 * mutually exclusive by construction.
 */
describe("questRewardLockNotice", () => {
  it("given a running quest with saved prizes > then it says they cannot change", () => {
    const notice = questRewardLockNotice({
      status: "open",
      savedRewardCount: 2,
    });

    expect(notice?.tone).toBe("warning");
    expect(notice?.body).toMatch(/cannot/i);
    expect(notice?.body).toMatch(/add/i);
  });

  /**
   * A live quest that has never saved a prize has nothing to lock — the server
   * agrees, because `savedRewardLockViolation` returns null on an empty saved
   * list. Showing the lock here would refuse an edit the operator can make.
   */
  it("given a running quest with no saved prizes > then it warns about the NEXT save, not this one", () => {
    const notice = questRewardLockNotice({
      status: "open",
      savedRewardCount: 0,
    });

    expect(notice?.tone).toBe("warning");
    expect(notice?.body).toMatch(/lock/i);
    expect(notice?.body).not.toMatch(/cannot be changed/i);
  });

  it("given a quest that has not started > then it is green and says everything is editable", () => {
    const notice = questRewardLockNotice({
      status: "scheduled",
      savedRewardCount: 3,
    });

    expect(notice?.tone).toBe("success");
    expect(notice?.title).toMatch(/before the quest starts/i);
  });

  /**
   * The stale sentence. It promised a confirmation prompt that the outright
   * lock replaced, so an operator on a live quest waited for a dialog that
   * never came and met a refusal instead.
   */
  it("given any state > then nothing promises a confirmation prompt", () => {
    for (const status of ["scheduled", "open", "close"] as const) {
      for (const savedRewardCount of [0, 2]) {
        const notice = questRewardLockNotice({ status, savedRewardCount });
        expect(`${notice?.title ?? ""} ${notice?.body ?? ""}`).not.toMatch(
          /confirm/i,
        );
      }
    }
  });

  it("given a finished quest > then it says the prizes are settled", () => {
    const notice = questRewardLockNotice({
      status: "close",
      savedRewardCount: 2,
    });

    expect(notice?.tone).toBe("warning");
    expect(notice?.body).toMatch(/ended|finished|settled|paid/i);
  });

  it("given every state > then there is always exactly one notice", () => {
    // The section renders whatever this returns, in one slot. A null would
    // leave the step silent about a rule the server still enforces.
    for (const status of ["scheduled", "open", "close"] as const) {
      for (const savedRewardCount of [0, 2]) {
        expect(
          questRewardLockNotice({ status, savedRewardCount }),
        ).toBeTruthy();
      }
    }
  });
});
