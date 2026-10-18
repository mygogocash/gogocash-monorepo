import { describe, expect, it } from "vitest";

import {
  COUNT_UP_MAX_MS,
  COUNT_UP_MIN_MS,
  countUpDurationMs,
  countUpGain,
  countUpValueAt,
  formatCountUp,
} from "@mobile/design/guide/countUpModel";
import { guideGradientTopEdge } from "@mobile/design/guide/guideGradientEdge";
import { GUIDE_BAND_STOPS } from "@mobile/design/guide/guideTokens";
import { QUEST_URGENT_DAYS, questCountKey, questTimelineMood, questTimelinePulseMs } from "@mobile/screens/guide/quest/questGuideModel";
import { motion } from "@mobile/theme/motion";

/*
 * Owner asks, 2026-10-18 (iOS screenshots): the round line should move "to
 * drive dopamine that time is ending and continuing", and points should
 * animate when they change. The tween itself cannot be timed here; these pin
 * the numbers the tween walks through and when the line hurries.
 */
describe("count-up (points figures move to their new value)", () => {
  it("value > given the start of the count > then it shows where it came from", () => {
    expect(countUpValueAt(0, 1250, 0, 800)).toBe(0);
  });

  it("value > given the count is over > then it lands exactly on the new value", () => {
    expect(countUpValueAt(0, 1250, 800, 800)).toBe(1250);
    expect(countUpValueAt(0, 1250, 5000, 800)).toBe(1250);
  });

  it("value > given half the time gone > then it is well past half way (ease-out: fast, then settles)", () => {
    const half = countUpValueAt(0, 1250, 400, 800);
    expect(half).toBeGreaterThan(625);
    expect(half).toBeLessThan(1250);
  });

  it("value > given whole points > then every step is a whole number, rising and never past the target", () => {
    const steps = Array.from({ length: 17 }, (_, frame) => countUpValueAt(1200, 1250, frame * 50, 800));
    expect(steps.every(Number.isInteger)).toBe(true);
    expect(steps.every((value, index) => index === 0 || value >= steps[index - 1])).toBe(true);
    expect(Math.max(...steps)).toBe(1250);
  });

  it("value > given points went down > then it counts down to the new value", () => {
    expect(countUpValueAt(2100, 1250, 0, 800)).toBe(2100);
    const mid = countUpValueAt(2100, 1250, 300, 800);
    expect(mid).toBeLessThan(2100);
    expect(mid).toBeGreaterThan(1250);
    expect(countUpValueAt(2100, 1250, 800, 800)).toBe(1250);
  });

  it("duration > given no change > then nothing animates", () => {
    expect(countUpDurationMs(1250, 1250)).toBe(0);
  });

  it("duration > given a small or a big change > then 600–900 ms, the big one longer", () => {
    const small = countUpDurationMs(1240, 1250);
    const big = countUpDurationMs(0, 1250);
    expect(small).toBeGreaterThanOrEqual(COUNT_UP_MIN_MS);
    expect(big).toBeLessThanOrEqual(COUNT_UP_MAX_MS);
    expect(big).toBeGreaterThan(small);
    expect([COUNT_UP_MIN_MS, COUNT_UP_MAX_MS]).toEqual([600, 900]);
  });

  it("format > given a step of the count > then it reads with thousands separators like every points figure", () => {
    expect(formatCountUp(1250)).toBe("1,250");
    expect(formatCountUp(987)).toBe("987");
    expect(formatCountUp(1234567)).toBe("1,234,567");
  });

  it("gain > given points rose from a figure the member already saw > then a +N worth showing", () => {
    expect(countUpGain(1200, 1250)).toBe(50);
  });

  it("gain > given the first sight of the figure, or a drop > then no +N", () => {
    expect(countUpGain(null, 1250)).toBeNull();
    expect(countUpGain(1250, 1250)).toBeNull();
    expect(countUpGain(1300, 1250)).toBeNull();
  });
});

describe("count memory (a tab switch does not recount)", () => {
  it("key > given two accounts on one phone > then each remembers its own figures, so the next never counts from the last one's points", () => {
    expect(questCountKey("acct-a", "q1")).not.toBe(questCountKey("acct-b", "q1"));
    expect(questCountKey("acct-a", "q1")).not.toBe(questCountKey(null, "q1"));
  });

  it("key > given one account > then each quest keeps its own, and the open quest has one too", () => {
    expect(questCountKey("acct-a", "q1")).not.toBe(questCountKey("acct-a", "q2"));
    expect(questCountKey("acct-a", null)).toBe(questCountKey("acct-a", null));
  });
});

describe("round line urgency (time is ending)", () => {
  it("mood > given plenty of days left > then the line simply runs", () => {
    expect(questTimelineMood(23)).toBe("running");
    expect(questTimelineMood(QUEST_URGENT_DAYS + 1)).toBe("running");
  });

  it("mood > given the last three days, the last day included > then the line hurries", () => {
    expect(QUEST_URGENT_DAYS).toBe(3);
    expect([3, 2, 1, 0].map(questTimelineMood)).toEqual(["urgent", "urgent", "urgent", "urgent"]);
  });

  it("mood > given the round is over > then time has stopped", () => {
    expect(questTimelineMood(-1)).toBe("ended");
  });

  it("pulse > given each mood > then the shell's status pulse, faster when urgent, none once over", () => {
    expect(questTimelinePulseMs("running")).toBe(motion.duration.statusPulse);
    expect(questTimelinePulseMs("urgent")).toBe(motion.duration.scorePulse);
    expect(questTimelinePulseMs("urgent")).toBeLessThan(questTimelinePulseMs("running") ?? 0);
    expect(questTimelinePulseMs("ended")).toBeNull();
  });
});

describe("band overscroll (pull to refresh shows the band, not a white gap)", () => {
  it("top edge > given the band's 135° gradient on a square > then dark green at the left, the 0.48 stop near the right", () => {
    expect(guideGradientTopEdge(GUIDE_BAND_STOPS, 135, 300, 300)).toEqual([
      [0, "rgb(0, 107, 82)"],
      [0.96, "#009D78"],
      [1, "rgb(1, 159, 122)"],
    ]);
  });

  it("top edge > given a tall band (the leaderboard) > then the right end stops short of the middle stop", () => {
    const edge = guideGradientTopEdge(GUIDE_BAND_STOPS, 135, 375, 900);
    expect(edge).toHaveLength(2);
    expect(edge[0]).toEqual([0, "rgb(0, 107, 82)"]);
    expect(edge[1][0]).toBe(1);
  });

  it("top edge > given no size yet > then the gradient's first colour across", () => {
    expect(guideGradientTopEdge(GUIDE_BAND_STOPS, 135, 0, 0)).toEqual([
      [0, "rgb(0, 107, 82)"],
      [1, "rgb(0, 107, 82)"],
    ]);
  });
});
