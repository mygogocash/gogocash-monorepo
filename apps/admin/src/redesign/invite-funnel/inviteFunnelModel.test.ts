import { describe, expect, it } from "vitest";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import {
  BOARD_NEXT_DELETION,
  boardFunnel,
  quietFunnel,
} from "./inviteFunnelFixtures";
import {
  DRAWN_STEPS,
  FUNNEL_RANGE_PARAM,
  FUNNEL_RANGES,
  deviceLabel,
  formatCount,
  formatPercent,
  funnelBars,
  isQuietPeriod,
  keepWords,
} from "./inviteFunnelModel";

describe("the periods (#4235)", () => {
  it("7D, 30D and 90D in order, sent as the API's 7d, 30d and 90d", () => {
    expect([...FUNNEL_RANGES]).toEqual(["7D", "30D", "90D"]);
    expect(FUNNEL_RANGES.map((range) => FUNNEL_RANGE_PARAM[range])).toEqual([
      "7d",
      "30d",
      "90d",
    ]);
  });
});

describe("funnelBars (board 1A)", () => {
  it("draws the six board steps in the API's order: never consent_declined, never the steps after an account exists", () => {
    const bars = funnelBars(boardFunnel());
    expect(bars.map((bar) => bar.step)).toEqual([...DRAWN_STEPS]);
    expect(bars.map((bar) => bar.label)).toEqual([
      "Opened the link",
      "Link worked",
      "Saw the cookie banner",
      "Accepted",
      "Started signing up",
      "Created an account",
    ]);
  });

  it("each bar: its count, its share of everyone who opened, and its length", () => {
    const bars = funnelBars(boardFunnel());
    expect(bars.map((bar) => bar.reached)).toEqual([
      1284, 1097, 1041, 612, 548, 431,
    ]);
    expect(bars.map((bar) => bar.sharePercent)).toEqual([
      100, 85, 81, 48, 43, 34,
    ]);
    expect(bars.map((bar) => bar.width)).toEqual([100, 85, 81, 48, 43, 34]);
  });

  it("where the API measures the same pair of steps, the loss is the API's own", () => {
    const funnel = boardFunnel();
    const bars = funnelBars(funnel);
    for (const step of [
      "inviter_shown",
      "consent_shown",
      "signup_started",
      "signup_completed",
    ]) {
      const bar = bars.find((row) => row.step === step);
      const api = funnel.steps.find((row) => row.step === step);
      expect([bar?.lost, bar?.lostPercent]).toEqual([
        api?.lost,
        api?.lostPercent,
      ]);
    }
    expect(bars[0]).toMatchObject({
      lost: null,
      lostPercent: null,
      saidNo: null,
    });
  });

  it("decision 1: Accepted's loss leaves out the friends who said no to cookies, who show apart", () => {
    const bars = funnelBars(boardFunnel());
    // Saw the banner 1,041; said no 318; accepted 612: 111 left without choosing.
    expect(bars[3]).toMatchObject({
      step: "consent_accepted",
      lost: 111,
      lostPercent: 11,
      saidNo: { count: 318, percent: 31 },
    });
    expect(bars.filter((bar) => bar.saidNo !== null)).toHaveLength(1);
  });

  it("decision 1, a late row: when Said no plus Accepted out-count Saw the cookie banner, Accepted's loss floors at 0", () => {
    const funnel = boardFunnel();
    // Saw the banner 1,041; said no 500; accepted 612: 71 more than saw it.
    funnel.steps = funnel.steps.map((row) =>
      row.step === "consent_declined" ? { ...row, reached: 500 } : row,
    );
    expect(funnelBars(funnel)[3]).toMatchObject({
      step: "consent_accepted",
      lost: 0,
      lostPercent: 0,
      saidNo: { count: 500, percent: 48 },
    });
  });

  it("nobody opened: no share and no length (not measured, never 0%), and losses of 0 with no percent", () => {
    const bars = funnelBars(quietFunnel());
    expect(bars.map((bar) => bar.sharePercent)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(bars.map((bar) => bar.width)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(bars.slice(1).map((bar) => [bar.lost, bar.lostPercent])).toEqual([
      [0, null],
      [0, null],
      [0, null],
      [0, null],
      [0, null],
    ]);
    expect(bars[3].saidNo).toEqual({ count: 0, percent: null });
  });

  it("a later step that out-counts an earlier one (a late row): the loss floors at 0 and the length stops at 100", () => {
    const funnel = boardFunnel();
    funnel.steps = funnel.steps.map((row) =>
      row.step === "inviter_shown" ? { ...row, reached: 1300 } : row,
    );
    expect(funnelBars(funnel)[1]).toMatchObject({
      lost: 0,
      lostPercent: 0,
      width: 100,
      sharePercent: 101,
    });
  });
});

describe("isQuietPeriod (board 1C)", () => {
  it("true when every step, every device and every dead link of the period is 0 or none", () => {
    expect(isQuietPeriod(quietFunnel())).toBe(true);
  });

  it("records held are not a count of the period: they alone never end 1C", () => {
    expect(
      isQuietPeriod({
        ...quietFunnel(),
        holding: { visitors: 2431, nextDeletion: BOARD_NEXT_DELETION },
      }),
    ).toBe(true);
  });

  it("false as soon as any visitor step was reached (Said no included), any device counted, or any code went nowhere", () => {
    const quiet = quietFunnel();
    expect(isQuietPeriod(boardFunnel())).toBe(false);
    // The API's visitor steps: the first seven of REFERRAL_VISIT_STEPS.
    for (const step of [
      "link_opened",
      "inviter_shown",
      "consent_shown",
      "consent_declined",
      "consent_accepted",
      "signup_started",
      "signup_completed",
    ]) {
      expect(
        isQuietPeriod({
          ...quiet,
          steps: quiet.steps.map((row) =>
            row.step === step ? { ...row, reached: 1 } : row,
          ),
        }),
        step,
      ).toBe(false);
    }
    expect(
      isQuietPeriod({
        ...quiet,
        devices: [
          { device: "iphone", opened: 0, joined: 1, joinPercent: null },
        ],
      }),
    ).toBe(false);
    expect(
      isQuietPeriod({
        ...quiet,
        deadLinks: [
          { referralCode: "K7M2QX", opened: 3, shown: 0, deadPercent: 100 },
        ],
      }),
    ).toBe(false);
  });

  it("the steps after an account exists never end 1C: a late phone check, first activation or first approved purchase is not a visit", () => {
    const quiet = quietFunnel();
    for (const step of [
      "phone_verified",
      "first_activation",
      "first_conversion_approved",
    ]) {
      expect(
        isQuietPeriod({
          ...quiet,
          steps: quiet.steps.map((row) =>
            row.step === step ? { ...row, reached: 1 } : row,
          ),
        }),
        step,
      ).toBe(true);
    }
  });
});

describe("words and numbers", () => {
  it("counts with thousands commas; whole percents, and the placeholder when not measured", () => {
    expect(formatCount(1284)).toBe("1,284");
    expect(formatCount(0)).toBe("0");
    expect(formatPercent(15)).toBe("15%");
    expect(formatPercent(0)).toBe("0%");
    expect(formatPercent(null)).toBe(EMPTY_VALUE);
  });

  it("devices in the classic page's words; an unknown key shows as sent", () => {
    expect(deviceLabel("iphone")).toBe("iPhone");
    expect(deviceLabel("android")).toBe("Other Android");
    expect(deviceLabel("smart-tv")).toBe("smart-tv");
  });

  it("What we keep: records held, the next deletion as dd/mm/yyyy · hh:mm, and the 90-day rule", () => {
    expect(
      keepWords({ visitors: 2431, nextDeletion: BOARD_NEXT_DELETION }),
    ).toBe(
      `2,431 visitor records held. Next deletion ${formatDateTimeLine(BOARD_NEXT_DELETION)}. A record deletes 90 days after the friend's last click.`,
    );
    expect(keepWords({ visitors: 1, nextDeletion: null })).toBe(
      `1 visitor record held. Next deletion ${EMPTY_VALUE}. A record deletes 90 days after the friend's last click.`,
    );
  });
});
