import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

import {
  groupSpendTxsByDay,
  isSpendAmountEditable,
  spendCategoryLook,
  spendCategoryLookFor,
  slipAmountToInput,
  spendPanelGradient,
  SPEND_BANKS,
  spendRowSubtitleParts,
  monthOverMonthPercent,
  spendSourceLabel,
  STARTER_EXPENSE_CATEGORIES,
  STARTER_INCOME_CATEGORIES,
} from "@mobile/spend/spendFrontPage";
import type { SpendTxRow } from "@mobile/spend/spendResource";

function tx(partial: Partial<SpendTxRow> & { id: string }): SpendTxRow {
  return {
    occurred_on: "2026-08-30",
    type: "expense",
    amount_minor: 10000,
    category: "Food",
    source: "manual",
    ...partial,
  };
}

/**
 * The front page prints "▼ 14% vs July" beside this month's spend. The number is
 * computed in the app from two `/spend/summary` calls — there is no API for it —
 * so the arithmetic and its undefined cases live here rather than in a screen.
 */
describe("monthOverMonthPercent", () => {
  it("given this month is lower > then returns a negative whole percent", () => {
    expect(monthOverMonthPercent(1824000, 2110000)).toBe(-14);
  });

  it("given this month is higher > then returns a positive whole percent", () => {
    expect(monthOverMonthPercent(2110000, 1824000)).toBe(16);
  });

  it("given last month had nothing > then there is no comparison to make", () => {
    expect(monthOverMonthPercent(1824000, 0)).toBeNull();
  });

  it("given nothing spent this month > then returns -100", () => {
    expect(monthOverMonthPercent(0, 100000)).toBe(-100);
  });
});

/**
 * "View all" is the diary: the owner's day-by-day view lives inside that list
 * rather than on the front page (decision 2026-08-30).
 */
describe("groupSpendTxsByDay", () => {
  it("given rows across days > then groups them newest day first", () => {
    const groups = groupSpendTxsByDay([
      tx({ id: "a", occurred_on: "2026-08-28" }),
      tx({ id: "b", occurred_on: "2026-08-30" }),
      tx({ id: "c", occurred_on: "2026-08-29" }),
    ]);
    expect(groups.map((group) => group.date)).toEqual([
      "2026-08-30",
      "2026-08-29",
      "2026-08-28",
    ]);
  });

  it("given a day with money out and in > then totals them separately", () => {
    const [group] = groupSpendTxsByDay([
      tx({ id: "a", amount_minor: 6500, type: "expense" }),
      tx({ id: "b", amount_minor: 2400, type: "income" }),
      tx({ id: "c", amount_minor: 11000, type: "expense" }),
    ]);
    expect(group.out_minor).toBe(17500);
    expect(group.in_minor).toBe(2400);
  });

  it("given a transfer between wallets > then it counts as neither out nor in", () => {
    const [group] = groupSpendTxsByDay([
      tx({ id: "a", amount_minor: 6500, type: "expense" }),
      tx({ id: "b", amount_minor: 50000, type: "transfer" }),
    ]);
    expect(group.out_minor).toBe(6500);
    expect(group.in_minor).toBe(0);
    expect(group.rows).toHaveLength(2);
  });

  it("given no rows > then returns no groups", () => {
    expect(groupSpendTxsByDay([])).toEqual([]);
  });
});

/**
 * The owner asked for one list holding their own records AND GoGoCash cashback,
 * with every row labelled so the two books are never confused.
 */
describe("spendSourceLabel", () => {
  it("given a cashback row > then it says the money came from GoGoCash", () => {
    expect(spendSourceLabel("autolog")).toBe("from GoGoCash");
  });

  it("given either slip reader > then both say the same thing", () => {
    expect(spendSourceLabel("slip_qr")).toBe("from a slip photo");
    expect(spendSourceLabel("slip_ocr")).toBe("from a slip photo");
  });

  it("given an imported row > then it names the app it came from", () => {
    expect(spendSourceLabel("spendee")).toBe("from Spendee");
    expect(spendSourceLabel("meowjot")).toBe("from MeowJot");
    expect(spendSourceLabel("moneylover")).toBe("from Money Lover");
  });

  it("given a bank row > then it says the bank filled it in", () => {
    expect(spendSourceLabel("saltedge")).toBe("from your bank");
  });

  it("given a row typed by hand > then there is nothing to explain", () => {
    expect(spendSourceLabel("manual")).toBe("");
  });

  it("given an unknown source > then it stays silent rather than guessing", () => {
    expect(spendSourceLabel("something-new")).toBe("");
  });
});

/**
 * Owner call 2026-08-30: the category chips looked like the money-out switch
 * above them and the Save button below, because all three were the same pill.
 * An emoji and a hue of its own is what makes a chip recognisable as a chip —
 * and recognisable at a glance without reading the word.
 *
 * The hue is for the chip's border and fill only, never its label: a pastel
 * that reads on the dark card would fail against the light one, and the label
 * has to stay legible in both.
 */
describe("spendCategoryLook", () => {
  it("given a starter category > then it has both an emoji and a hue", () => {
    const look = spendCategoryLook("Food");
    expect(look.emoji).toBe("🍜");
    expect(look.hue).toMatch(/^#[0-9A-F]{6}$/i);
  });

  it("given every starter category > then none is left without a look", () => {
    for (const name of [
      ...STARTER_EXPENSE_CATEGORIES,
      ...STARTER_INCOME_CATEGORIES,
    ]) {
      const look = spendCategoryLook(name);
      expect(look.emoji, name).not.toBe("");
      expect(look.hue, name).not.toBeNull();
    }
  });

  it("given a category the member invented > then it gets a neutral look, not a wrong one", () => {
    const look = spendCategoryLook("Motorbike repairs");
    expect(look.emoji).toBe("🏷️");
    expect(look.hue).toBeNull();
  });

  it("given a name in another case > then it still matches", () => {
    expect(spendCategoryLook("food").emoji).toBe("🍜");
  });
});

/**
 * Mirrors the API rule, so the screen never offers an edit the server will
 * refuse. The amount of a row GoGoCash or the bank filled in is not the
 * member's to rewrite; the row can still be deleted.
 */
describe("isSpendAmountEditable", () => {
  it("given a row the member typed > then the amount is theirs", () => {
    expect(isSpendAmountEditable("manual")).toBe(true);
  });

  it("given an imported or scanned row > then the amount is still theirs", () => {
    for (const source of [
      "spendee",
      "meowjot",
      "moneylover",
      "slip_qr",
      "slip_ocr",
    ]) {
      expect(isSpendAmountEditable(source), source).toBe(true);
    }
  });

  it("given cashback we logged > then the amount is locked", () => {
    expect(isSpendAmountEditable("autolog")).toBe(false);
  });

  it("given a line the bank sent > then the amount is locked", () => {
    expect(isSpendAmountEditable("saltedge")).toBe(false);
  });

  it("given an unknown source > then it locks rather than guessing", () => {
    expect(isSpendAmountEditable("something-new")).toBe(false);
  });
});

describe("spendRowSubtitleParts", () => {
  it("given the title is already the category > then it does not repeat it", () => {
    expect(
      spendRowSubtitleParts({ title: "Food", category: "Food", origin: "" }),
    ).toEqual([]);
  });

  it("given a merchant title > then the category earns its place", () => {
    expect(
      spendRowSubtitleParts({
        title: "7-Eleven",
        category: "Food",
        origin: "from a slip photo",
      }),
    ).toEqual(["Food", "from a slip photo"]);
  });

  it("given a note > then it comes last", () => {
    expect(
      spendRowSubtitleParts({
        title: "Food",
        category: "Food",
        origin: "from GoGoCash",
        note: "lunch with Kan",
      }),
    ).toEqual(["from GoGoCash", "lunch with Kan"]);
  });

  it("given a blank note > then nothing empty is joined in", () => {
    expect(
      spendRowSubtitleParts({
        title: "Food",
        category: "Food",
        origin: "",
        note: "   ",
      }),
    ).toEqual([]);
  });
});

/**
 * Starter categories are ours as ideas; people add their own by typing a new
 * name, which the API upserts on save.
 */
describe("starter categories", () => {
  it("given the expense set > then no name collides with a nav label", () => {
    // "Home" resolves to the Home tab in Thai; a category must not borrow it.
    expect(STARTER_EXPENSE_CATEGORIES).not.toContain("Home");
    expect(STARTER_EXPENSE_CATEGORIES).not.toContain("Shop");
  });

  it("given the expense set > then it leads with the everyday ones", () => {
    expect(STARTER_EXPENSE_CATEGORIES.slice(0, 3)).toEqual([
      "Food",
      "Travel",
      "Household",
    ]);
  });

  it("given the income set > then Salary comes first", () => {
    expect(STARTER_INCOME_CATEGORIES[0]).toBe("Salary");
  });

  it("given both sets > then no category name is repeated inside a set", () => {
    for (const set of [STARTER_EXPENSE_CATEGORIES, STARTER_INCOME_CATEGORIES]) {
      expect(new Set(set).size).toBe(set.length);
    }
  });
});

/**
 * `tc()` is keyed by the English text itself, so a reworded string silently
 * falls back to English for Thai and Vietnamese members with nothing failing.
 * Every string the rebuilt GoGoSpend pages render is pinned here — see the
 * `gogocash-i18n` skill.
 */
describe("GoGoSpend front-page copy", () => {
  const RENDERED_COPY = [
    // the add bar
    "Money out",
    "Money in",
    // the add panel's own switch says what is being recorded, not which way
    // the money moved (owner call 2026-09-11) — the filters above keep the
    // in/out wording, which is why both pairs are pinned here
    "Expense",
    "Income",
    // where a slip photo comes from
    "Choose from photos",
    "Take a photo",
    "Browse files",
    "Allow photo access to pick a slip.",
    "＋ New",
    "Name your own category",
    "Note (optional)",
    "tap to type",
    // the history banner that replaced the two tiles
    "Get your whole money picture",
    "Bring in past months from your apps and bank. Recording gets easier after that.",
    "Bring it in",
    // this month
    "This month so far",
    "No last month to compare",
    "vs last month",
    "came in",
    "GoGoCash cashback",
    // saving
    "Type an amount first.",
    "Give the category a name.",
    "Saved.",
    "Money in saved.",
    "Could not save that. Try again.",
    // the bank offer — the green button is gone, the bank row replaced it
    "Stop typing every coffee",
    "Link your bank and we fill the day in for you.",
    "Takes about a minute",
    // view all
    "Nothing recorded yet. Add something on the GoGoSpend page.",
    "Nothing here yet. Add your first expense above.",
    "Add expense",
    "from GoGoCash",
    "from a slip photo",
    "from Spendee",
    "from MeowJot",
    "from Money Lover",
    "from your bank",
    // more ways to add
    "More ways to add",
    "Import finished. Your numbers are up to date.",
    "Import queued. Stay on this page while we read it.",
    "Add my earn cashback too",
    "Pull in what you already bought through GoGoCash. We skip anything already here.",
    // editing and deleting
    "Save changes",
    "Delete this",
    "Tap again to delete for good",
    "Changed.",
    "Could not change that. Try again.",
    "Deleted.",
    "Could not delete that. Try again.",
    "We filled this amount in — you can delete it, not change it.",
    // starter categories
    ...STARTER_EXPENSE_CATEGORIES,
    ...STARTER_INCOME_CATEGORIES,
  ];

  it.each(["th", "vi"] as const)(
    "given locale %s > then every rendered string resolves out of English",
    (locale) => {
      const untranslated = RENDERED_COPY.filter(
        (english) => translateCopy(english, locale) === english,
      );
      expect(untranslated).toEqual([]);
    },
  );

  /*
   * Bank names sit outside RENDERED_COPY on purpose. A Thai member reads Thai
   * bank names, so Thai is required — but Vietnamese keeps these as Latin
   * proper nouns, so falling through to English there is the correct render,
   * not a missing translation.
   */
  it("given a bank name > then Thai is translated", () => {
    const untranslated = SPEND_BANKS.map((bank) => bank.name).filter(
      (english) => translateCopy(english, "th") === english,
    );
    expect(untranslated).toEqual([]);
  });

  it("given a bank name > then Vietnamese stays the Latin proper noun", () => {
    for (const bank of SPEND_BANKS) {
      expect(translateCopy(bank.name, "vi")).toBe(bank.name);
    }
  });
});

describe("SPEND_BANKS", () => {
  it("given the row > then it is Thailand's big five", () => {
    expect(SPEND_BANKS.map((bank) => bank.name)).toEqual([
      "Kasikorn",
      "SCB",
      "Krungsri",
      "Bangkok",
      "Krungthai",
    ]);
  });

  it("given a placeholder mark > then white lettering reads on the tile", () => {
    // The tile is filled with the hue and the mark sits on it in white, so the
    // ratio that matters is hue-against-white — the same number as before the
    // tile inverted, because contrast is symmetric. Anything paler than ~0.45
    // luminance fails 4.5:1 for small text, which is how Krungsri's yellow and
    // Krungthai's sky got darkened rather than used at brand strength.
    const tooPale = SPEND_BANKS.filter((bank) => {
      const [r, g, b] = [1, 3, 5].map((at) => {
        const channel = parseInt(bank.hue.slice(at, at + 2), 16) / 255;
        return channel <= 0.03928
          ? channel / 12.92
          : ((channel + 0.055) / 1.055) ** 2.4;
      });
      const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      return 1.05 / (luminance + 0.05) < 4.5;
    });
    expect(tooPale).toEqual([]);
  });

  it("given the placeholder marks > then each is a distinct three letters", () => {
    const codes = SPEND_BANKS.map((bank) => bank.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.every((code) => /^[A-Z]{3}$/.test(code))).toBe(true);
  });
});

describe("slipAmountToInput", () => {
  it("given satang > then it types into the amount field as baht", () => {
    expect(slipAmountToInput(24000)).toBe("240.00");
  });

  it("given a whole baht amount > then the two decimals stay", () => {
    // The field is a plain text input, so "240" and "240.00" both save the same
    // number — but a slip read shows exactly what was on the paper.
    expect(slipAmountToInput(100)).toBe("1.00");
  });

  it("given an amount with odd satang > then nothing is rounded away", () => {
    expect(slipAmountToInput(24099)).toBe("240.99");
  });

  it("given a nonsense amount > then it refuses rather than typing NaN", () => {
    expect(slipAmountToInput(0)).toBeNull();
    expect(slipAmountToInput(-1)).toBeNull();
    expect(slipAmountToInput(Number.NaN)).toBeNull();
  });
});

describe("spendPanelGradient", () => {
  /** Relative luminance, for the "is this ground light or dark" checks below. */
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((at) => {
      const channel = parseInt(hex.slice(at, at + 2), 16) / 255;
      return channel <= 0.03928
        ? channel / 12.92
        : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  it("given the dark theme > then every base stop is a dark ground", () => {
    const { from, mid, to } = spendPanelGradient("dark");
    for (const stop of [from, mid, to]) {
      expect(luminance(stop)).toBeLessThan(0.1);
    }
  });

  it("given the light theme > then every base stop stays light", () => {
    // The panel's labels are `colors.ink`, which is near-black on the light
    // theme. A dark gradient there would paint dark text on a dark ground —
    // the exact failure this pins.
    const { from, mid, to } = spendPanelGradient("light");
    for (const stop of [from, mid, to]) {
      expect(luminance(stop)).toBeGreaterThan(0.6);
    }
  });

  it("given either theme > then the glow is a visible brand green", () => {
    for (const theme of ["light", "dark"] as const) {
      const { glow, glowOpacity } = spendPanelGradient(theme);
      expect(glow).toMatch(/^#[0-9A-F]{6}$/i);
      expect(glowOpacity).toBeGreaterThan(0.1);
      expect(glowOpacity).toBeLessThanOrEqual(0.4);
    }
  });

  it("given the two themes > then they do not share a ground", () => {
    expect(spendPanelGradient("dark").from).not.toBe(
      spendPanelGradient("light").from,
    );
  });
});

/**
 * A member's own categories now come back from the server with the emoji and
 * colour they chose, so the chip has to prefer those over the built-in map —
 * and over the neutral tag that every custom category used to fall back to.
 */
describe("spendCategoryLookFor", () => {
  const own = [
    { name: "Music", type: "expense", emoji: "🎵", hue: "#9B7EDB" },
    { name: "Food", type: "expense", emoji: "🍕", hue: "#A8CC4A" },
    { name: "Plants", type: "expense" },
  ] as const;

  it("given a category the member styled > then it wears their choice", () => {
    expect(spendCategoryLookFor("Music", own)).toEqual({
      emoji: "🎵",
      hue: "#9B7EDB",
    });
  });

  it("given their name for a built-in one > then theirs wins", () => {
    // Someone who restyles Food meant it. The built-in look is a default, not
    // a rule.
    expect(spendCategoryLookFor("Food", own)).toEqual({
      emoji: "🍕",
      hue: "#A8CC4A",
    });
  });

  it("given a match in a different case > then it still finds theirs", () => {
    expect(spendCategoryLookFor("  music  ", own)).toEqual({
      emoji: "🎵",
      hue: "#9B7EDB",
    });
  });

  it("given one they named but never styled > then it falls back to the tag", () => {
    expect(spendCategoryLookFor("Plants", own)).toEqual({
      emoji: "🏷️",
      hue: null,
    });
  });

  it("given a built-in they never touched > then the built-in look stands", () => {
    expect(spendCategoryLookFor("Travel", own)).toEqual(
      spendCategoryLook("Travel"),
    );
  });

  it("given nothing loaded yet > then it behaves exactly as before", () => {
    // The list arrives over the network. Until it does, every chip must look
    // the way it always did rather than flashing the neutral tag.
    expect(spendCategoryLookFor("Food", [])).toEqual(spendCategoryLook("Food"));
  });
});
