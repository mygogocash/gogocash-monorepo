import { describe, expect, it } from "vitest";

import {
  DEFAULT_REWARD_DELAY_DAYS,
  questWinnerGate,
  type QuestWinnerGateInput,
} from "./questWinnerGate";

/**
 * The winner list is the one screen in the quest editor that can be read as a
 * promise. Announcing from it before late conversions have settled names the
 * wrong person, and no amount of correcting afterwards unnames them.
 *
 * These cases are the real August 2026 round: it ran 01/08 - 31/08 Bangkok and
 * its seven settling days ran to 07/09. The dates below are the stored UTC
 * instants for that round.
 */
const AUGUST: QuestWinnerGateInput = {
  startDate: "2026-07-31T17:01:00.000Z",
  endDate: "2026-08-31T16:59:00.000Z",
  rewardDistributionDelayDays: 7,
};

const at = (iso: string) => new Date(iso);

describe("questWinnerGate", () => {
  it("given the round has not started > then the gate is shut", () => {
    const gate = questWinnerGate({
      ...AUGUST,
      now: at("2026-07-01T00:00:00Z"),
    });

    expect(gate.state).toBe("not_started");
    expect(gate.open).toBe(false);
  });

  it("given the round is running > then it is a peek, not an answer", () => {
    // Standings exist and are worth looking at; they are not a winner list.
    const gate = questWinnerGate({
      ...AUGUST,
      now: at("2026-08-15T00:00:00Z"),
    });

    expect(gate.state).toBe("running");
    expect(gate.open).toBe(false);
  });

  it("given the round ended but the settling days have not > then the gate stays shut", () => {
    const gate = questWinnerGate({
      ...AUGUST,
      now: at("2026-09-03T00:00:00Z"),
    });

    expect(gate.state).toBe("settling");
    expect(gate.open).toBe(false);
  });

  it("given the round ended > then the gate opens at 09:00 Bangkok time on end_date + the delay (#3370)", () => {
    const gate = questWinnerGate({
      ...AUGUST,
      now: at("2026-09-03T00:00:00Z"),
    });

    expect(gate.opensAt?.toISOString()).toBe("2026-09-07T02:00:00.000Z");
  });

  it("given 09:00 Bangkok time on the 7th > then the gate is open (#3370)", () => {
    const gate = questWinnerGate({
      ...AUGUST,
      now: at("2026-09-07T02:00:00.000Z"),
    });

    expect(gate.state).toBe("final");
    expect(gate.open).toBe(true);
    expect(gate.opensAt).toBeNull();
  });

  it("given the settling days have passed > then the gate is open", () => {
    const gate = questWinnerGate({
      ...AUGUST,
      now: at("2026-09-08T00:00:00Z"),
    });

    expect(gate.state).toBe("final");
    expect(gate.open).toBe(true);
    expect(gate.opensAt).toBeNull();
  });

  it("given prizes are already distributed > then the list stays open as a record", () => {
    // Reward status is the server saying the money moved. Whatever the clock
    // says, re-shutting the list would hide the evidence of what was paid.
    const gate = questWinnerGate({
      ...AUGUST,
      rewardStatus: true,
      now: at("2026-08-15T00:00:00Z"),
    });

    expect(gate.state).toBe("paid");
    expect(gate.open).toBe(true);
  });

  it("given the server scheduled a distribution instant > then that instant wins over the arithmetic", () => {
    // The server owns when it will pay. If it says a different moment than
    // end + delay, the screen must not promise the operator an earlier one.
    const gate = questWinnerGate({
      ...AUGUST,
      rewardDistributionScheduledAt: "2026-09-10T00:00:00.000Z",
      now: at("2026-09-08T00:00:00Z"),
    });

    expect(gate.state).toBe("settling");
    expect(gate.opensAt?.toISOString()).toBe("2026-09-10T00:00:00.000Z");
  });

  it("given no delay is stored > then it falls back to the editor's own default", () => {
    const gate = questWinnerGate({
      startDate: AUGUST.startDate,
      endDate: AUGUST.endDate,
      now: at("2026-09-03T00:00:00Z"),
    });

    expect(DEFAULT_REWARD_DELAY_DAYS).toBe(7);
    expect(gate.state).toBe("settling");
  });

  it("given a zero delay > then the round is final the moment it ends", () => {
    // An operator who set campaign_end distribution asked for exactly this.
    const gate = questWinnerGate({
      ...AUGUST,
      rewardDistributionDelayDays: 0,
      now: at("2026-09-01T00:00:00Z"),
    });

    expect(gate.state).toBe("final");
    expect(gate.open).toBe(true);
  });

  it("given an unreadable end date > then the gate stays shut rather than guessing", () => {
    // Failing open here would show real addresses on a round we cannot date.
    const gate = questWinnerGate({
      startDate: AUGUST.startDate,
      endDate: "not-a-date",
      now: at("2026-09-08T00:00:00Z"),
    });

    expect(gate.open).toBe(false);
  });

  it("given any state > then it carries wording the operator can act on", () => {
    for (const now of [
      "2026-07-01T00:00:00Z",
      "2026-08-15T00:00:00Z",
      "2026-09-03T00:00:00Z",
      "2026-09-08T00:00:00Z",
    ]) {
      const gate = questWinnerGate({ ...AUGUST, now: at(now) });
      expect(gate.title.length).toBeGreaterThan(0);
      expect(gate.body.length).toBeGreaterThan(0);
    }
  });
});
