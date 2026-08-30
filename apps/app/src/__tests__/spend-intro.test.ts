import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  formatIntroBaht,
  introCountValue,
  markSpendIntroSeen,
  readSpendIntroSeen,
  setSpendIntroStoreForTests,
  SPEND_INTRO_COPY,
  SPEND_INTRO_COUNT_MS,
  SPEND_INTRO_DROPS,
  SPEND_INTRO_FRAME,
  SPEND_INTRO_STORAGE_KEY,
  SPEND_INTRO_YEARLY_BAHT,
  type SpendIntroStore,
} from "@mobile/spend/spendIntro";

/** A stand-in for localStorage / AsyncStorage — see `setSpendIntroStoreForTests`. */
function fakeStore(): SpendIntroStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
  };
}

/**
 * Seen-ness lives on the phone (owner call 2026-08-30), so a member who changes
 * device or clears the app meets the intro again. That is the accepted cost of
 * not storing it on their account.
 */
describe("spend intro seen flag", () => {
  beforeEach(() => setSpendIntroStoreForTests(fakeStore()));
  afterEach(() => setSpendIntroStoreForTests(null));

  it("given a member who has never opened it > then it is unseen", async () => {
    await expect(readSpendIntroSeen()).resolves.toBe(false);
  });

  it("given the intro was dismissed > then it stays seen", async () => {
    await markSpendIntroSeen();
    await expect(readSpendIntroSeen()).resolves.toBe(true);
  });

  it("given storage that throws > then it reports unseen rather than crashing", async () => {
    // Private browsing and blocked site data both throw on access. Showing the
    // intro one extra time is a far better failure than a screen that will not
    // render.
    setSpendIntroStoreForTests({
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => undefined,
    });
    await expect(readSpendIntroSeen()).resolves.toBe(false);
  });

  it("given storage that throws on write > then dismissing still resolves", async () => {
    setSpendIntroStoreForTests({
      getItem: () => null,
      setItem: () => {
        throw new Error("blocked");
      },
    });
    await expect(markSpendIntroSeen()).resolves.toBeUndefined();
  });

  it("given the key > then it is namespaced like the app's other flags", () => {
    expect(SPEND_INTRO_STORAGE_KEY).toMatch(/^gogocash\./);
  });
});

describe("the number on the intro", () => {
  it("given one 60 baht coffee a day > then the year is 21,900", () => {
    // The whole page rests on this figure being checkable. 60 x 365.
    expect(SPEND_INTRO_YEARLY_BAHT).toBe(60 * 365);
    expect(SPEND_INTRO_YEARLY_BAHT).toBe(21900);
  });

  it("given the headline figure > then it is grouped and has no decimals", () => {
    // "฿21,900.00" reads like a receipt; the page needs a headline.
    expect(formatIntroBaht(SPEND_INTRO_YEARLY_BAHT)).toBe("฿21,900");
  });

  it.each([
    [0, "฿0"],
    [60, "฿60"],
    [999, "฿999"],
    [1000, "฿1,000"],
    [1234567, "฿1,234,567"],
  ])("given %i > then it groups as %s", (input, expected) => {
    expect(formatIntroBaht(input)).toBe(expected);
  });
});

describe("spend intro copy", () => {
  it.each(["th", "vi"] as const)(
    "given locale %s > then every line is translated",
    (locale) => {
      const untranslated = SPEND_INTRO_COPY.filter(
        (line) => translateCopy(line, locale) === line,
      );
      expect(untranslated).toEqual([]);
    },
  );

  it("given the page > then it offers exactly one way on", () => {
    /*
     * "Skip" and "Let's start!" both marked the page seen and opened
     * GoGoSpend — two labels promising different things and doing the same
     * one. Owner call 2026-08-30: drop Skip rather than invent a difference.
     * The back arrow in the title bar is still the way out.
     */
    expect(SPEND_INTRO_COPY).toContain("Let's start!");
    expect(SPEND_INTRO_COPY).not.toContain("Skip");
  });
});

/**
 * The figure counts up from zero on arrival (owner call 2026-08-30). The maths
 * is split out from the component because the two things that can actually go
 * wrong here are arithmetic, not rendering: landing on 21,899 instead of the
 * real number, and running past the end of the animation.
 */
describe("introCountValue", () => {
  const TARGET = SPEND_INTRO_YEARLY_BAHT;

  it("given no time has passed > then it starts at zero", () => {
    expect(introCountValue(0, SPEND_INTRO_COUNT_MS, TARGET)).toBe(0);
  });

  it("given the animation has finished > then it lands on the exact figure", () => {
    // Easing that merely approaches the target would leave "฿21,899" on screen
    // for good, which is the whole argument of the page quietly being wrong.
    expect(
      introCountValue(SPEND_INTRO_COUNT_MS, SPEND_INTRO_COUNT_MS, TARGET),
    ).toBe(TARGET);
  });

  it("given a frame arrives late > then it clamps to the figure", () => {
    expect(introCountValue(99_999, SPEND_INTRO_COUNT_MS, TARGET)).toBe(TARGET);
  });

  it("given a clock that jumps backwards > then it clamps to zero", () => {
    expect(introCountValue(-250, SPEND_INTRO_COUNT_MS, TARGET)).toBe(0);
  });

  it("given the halfway point > then it is already past halfway", () => {
    // Ease-out: fast first, slow to settle. A linear count reads mechanical.
    const half = introCountValue(
      SPEND_INTRO_COUNT_MS / 2,
      SPEND_INTRO_COUNT_MS,
      TARGET,
    );
    expect(half).toBeGreaterThan(TARGET / 2);
    expect(half).toBeLessThan(TARGET);
  });

  it("given any moment > then it shows whole baht and never goes backwards", () => {
    let previous = -1;
    for (let at = 0; at <= SPEND_INTRO_COUNT_MS; at += 20) {
      const value = introCountValue(at, SPEND_INTRO_COUNT_MS, TARGET);
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(previous);
      previous = value;
    }
  });

  it("given a zero duration > then it is already done rather than dividing by zero", () => {
    expect(introCountValue(0, 0, TARGET)).toBe(TARGET);
  });
});

/**
 * One block, both themes (owner call 2026-08-30). A pale orange panel measured
 * 1.09:1 against the light-mode page, so the frame stopped reading as a block
 * at all — the dark block is kept in light mode instead, which means ONE set of
 * values has to clear the readability bar on its own, with no themed partner.
 */
describe("spend intro frame colours", () => {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((at) => {
      const channel = parseInt(hex.slice(at, at + 2), 16) / 255;
      return channel <= 0.03928
        ? channel / 12.92
        : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  /** What a drop at `alpha` leaves behind it for the figure to sit on. */
  const under = (ink: string, ground: string, alpha: number) =>
    "#" +
    [1, 3, 5]
      .map((at) => {
        const top = parseInt(ink.slice(at, at + 2), 16);
        const base = parseInt(ground.slice(at, at + 2), 16);
        return Math.round(base + alpha * (top - base))
          .toString(16)
          .padStart(2, "0");
      })
      .join("");

  const stops = [SPEND_INTRO_FRAME.gradientFrom, SPEND_INTRO_FRAME.gradientTo];

  it.each(stops)(
    "given the ground %s > then the figure clears AA",
    (ground) => {
      expect(ratio(SPEND_INTRO_FRAME.figure, ground)).toBeGreaterThanOrEqual(
        4.5,
      );
    },
  );

  it.each(stops)(
    "given the ground %s > then the caption clears AA",
    (ground) => {
      // The two small lines are the ones that fail first — they are the reason
      // the brand green could not be kept here.
      expect(ratio(SPEND_INTRO_FRAME.caption, ground)).toBeGreaterThanOrEqual(
        4.5,
      );
    },
  );

  it("given the figure sits over the heaviest drop > then it still reads", () => {
    const heaviest = Math.max(...SPEND_INTRO_DROPS.map((drop) => drop.opacity));
    for (const ground of stops) {
      const behind = under(SPEND_INTRO_FRAME.figure, ground, heaviest);
      // 3:1 is the bar for text this large; the figure is set well above it.
      expect(ratio(SPEND_INTRO_FRAME.figure, behind)).toBeGreaterThanOrEqual(3);
    }
  });

  it("given the spill > then it is a short splash rather than a long trail", () => {
    // Owner call: three or four drops. More reads as noise behind the figure.
    expect(SPEND_INTRO_DROPS.length).toBeGreaterThanOrEqual(3);
    expect(SPEND_INTRO_DROPS.length).toBeLessThanOrEqual(4);
  });

  it("given the drops > then none is opaque enough to read as a solid shape", () => {
    expect(SPEND_INTRO_DROPS.every((drop) => drop.opacity <= 0.2)).toBe(true);
  });
});
