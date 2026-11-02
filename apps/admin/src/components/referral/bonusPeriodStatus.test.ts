import { describe, expect, it } from "vitest";

import {
  bangkokDayEnd,
  bangkokDayOf,
  bangkokDayStart,
  describeBonusPeriod,
  formatDay,
  fromDateInput,
  toDateInput,
} from "./bonusPeriodStatus";

const FROM = new Date("2026-11-01T00:00:00.000Z");
const TO = new Date("2026-11-30T23:59:59.999Z");

describe("describeBonusPeriod", () => {
  it("given no dates > says Not set, which is how a campaign is switched off", () => {
    expect(
      describeBonusPeriod({ startsAt: null, endsAt: null, now: FROM }),
    ).toMatchObject({ state: "not_set", label: "Not set" });
  });

  it("given only one date > still Not set, because the engine reads half a period as none", () => {
    expect(
      describeBonusPeriod({ startsAt: FROM, endsAt: null, now: FROM }),
    ).toMatchObject({ state: "not_set" });
  });

  it("given dates saved but the window not open > says how long until it starts", () => {
    const status = describeBonusPeriod({
      startsAt: FROM,
      endsAt: TO,
      now: new Date("2026-10-26T00:00:00.000Z"),
    });

    // Without this state a campaign set up in advance is indistinguishable
    // from one already paying, and an operator would believe it had begun.
    expect(status.state).toBe("scheduled");
    expect(status.label).toBe("Starts in 6 days");
  });

  it("given the window open > says how long is left", () => {
    const status = describeBonusPeriod({
      startsAt: FROM,
      endsAt: TO,
      now: new Date("2026-11-20T00:00:00.000Z"),
    });

    expect(status.state).toBe("running");
    expect(status.label).toContain("11 days left");
  });

  it("given a few hours left > rounds up to a day rather than saying none", () => {
    const status = describeBonusPeriod({
      startsAt: FROM,
      endsAt: TO,
      now: new Date("2026-11-30T20:00:00.000Z"),
    });

    expect(status.label).toBe("Running · 1 day left");
  });

  it("given the window closed > names the day it ended", () => {
    const status = describeBonusPeriod({
      startsAt: FROM,
      endsAt: TO,
      now: new Date("2026-12-05T00:00:00.000Z"),
    });

    expect(status.state).toBe("ended");
    expect(status.label).toContain("Ended");
  });
});

describe("toDateInput", () => {
  it("given no date > an empty box", () => {
    expect(toDateInput(null)).toBe("");
  });

  it("given a date > the shape a date box reads", () => {
    expect(toDateInput(new Date(2026, 10, 1))).toBe("2026-11-01");
  });

  it("given a single-digit day > keeps both digits, so the box is not rejected", () => {
    expect(toDateInput(new Date(2026, 0, 5))).toBe("2026-01-05");
  });
});

describe("fromDateInput", () => {
  it("given a stored day > reads it as that day where the reader is, not UTC", () => {
    const parsed = fromDateInput("2026-09-15");
    expect(parsed?.getFullYear()).toBe(2026);
    expect(parsed?.getMonth()).toBe(8);
    // The bug this guards: new Date("2026-09-15") is UTC midnight, which is
    // the 14th for any reader west of Greenwich.
    expect(parsed?.getDate()).toBe(15);
  });

  it("given an empty box > no date, which the screen reads as no campaign", () => {
    expect(fromDateInput("")).toBeNull();
  });

  it("given anything that is not a stored day > no date rather than a wrong one", () => {
    expect(fromDateInput("15/09/2026")).toBeNull();
    expect(fromDateInput("2026-9-5")).toBeNull();
  });

  it("round-trips with toDateInput, so what is saved is what comes back", () => {
    expect(toDateInput(fromDateInput("2026-01-05"))).toBe("2026-01-05");
  });
});

describe("formatDay", () => {
  it("given a date > the way a person reads it, not the way a box stores it", () => {
    expect(formatDay(new Date(2026, 10, 1))).toBe("1 Nov 2026");
  });

  it("given September > spells it the way en-GB does, which is four letters", () => {
    // Locked deliberately. Every other month abbreviates to three letters and
    // September does not, so a tile width tuned to "Nov" has to survive "Sept".
    expect(formatDay(new Date(2026, 8, 15))).toBe("15 Sept 2026");
  });
});

describe("Bangkok days", () => {
  it("given a stored boundary > names its Bangkok day, never the UTC one (#5239)", () => {
    expect(bangkokDayOf("2026-10-31T17:00:00.000Z")).toBe("2026-11-01");
    expect(bangkokDayOf("2026-11-01T00:00:00.000+07:00")).toBe("2026-11-01");
    expect(bangkokDayOf("2026-11-30T16:59:59.999Z")).toBe("2026-11-30");
    expect(bangkokDayOf("2026-11-30T17:00:00.000Z")).toBe("2026-12-01");
    expect(bangkokDayOf(new Date("2026-10-31T17:00:00.000Z"))).toBe(
      "2026-11-01",
    );
  });

  it("PIN: given nothing readable > an empty box (#5239)", () => {
    expect(bangkokDayOf(null)).toBe("");
    expect(bangkokDayOf(undefined)).toBe("");
    expect(bangkokDayOf("not a date")).toBe("");
    expect(bangkokDayOf(20261101)).toBe("");
  });

  it("given a typed day > the instants the API stores for it (#5239)", () => {
    expect(bangkokDayStart("2026-11-01")?.toISOString()).toBe(
      "2026-10-31T17:00:00.000Z",
    );
    expect(bangkokDayEnd("2026-11-30")?.toISOString()).toBe(
      "2026-11-30T16:59:59.999Z",
    );
    expect(bangkokDayStart("")).toBeNull();
    expect(bangkokDayEnd("30/11/2026")).toBeNull();
    expect(bangkokDayStart("2026-02-30")).toBeNull();
  });

  it("given a period that ended > names the Bangkok day it ended on (#5239)", () => {
    // 03:00 on 30 Nov in Bangkok is still 29 Nov in UTC and west of it.
    const status = describeBonusPeriod({
      startsAt: new Date("2026-11-01T00:00:00.000+07:00"),
      endsAt: new Date("2026-11-30T03:00:00.000+07:00"),
      now: new Date("2026-12-05T00:00:00.000+07:00"),
    });

    expect(status.label).toBe("Ended 30 Nov 2026");
  });
});
