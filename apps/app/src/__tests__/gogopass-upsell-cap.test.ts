import { afterEach, describe, expect, it, vi } from "vitest";

import {
  GOGOPASS_UPSELL_CAP_MS,
  goGoPassUpsellCapKey,
  isGoGoPassUpsellCapOpen,
  parseGoGoPassUpsellShownAt,
  readGoGoPassUpsellCap,
  recordGoGoPassUpsellShown,
  setGoGoPassUpsellCapStoreForTests,
  type GoGoPassUpsellCapStore,
} from "@mobile/billing/upsell/gogoPassUpsellCap";

/*
 * Brief section 2: each upsell moment shows at most once a week. The cap is a
 * per-device convenience holding only a timestamp (no account id), and an
 * unreadable store keeps the row hidden: an upsell may be missed, never
 * repeated.
 */

const NOW = Date.parse("2026-09-27T05:00:00.000Z");
const WEEK = 7 * 24 * 60 * 60 * 1000;

function memoryStore(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const store: GoGoPassUpsellCapStore = {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      values.set(key, value);
    }),
  };
  return { store, values };
}

afterEach(() => {
  setGoGoPassUpsellCapStoreForTests(null);
});

describe("weekly cap maths", () => {
  it("is one week", () => {
    expect(GOGOPASS_UPSELL_CAP_MS).toBe(WEEK);
  });

  it("opens when never shown or shown at least a week ago", () => {
    expect(isGoGoPassUpsellCapOpen(null, NOW)).toBe(true);
    expect(isGoGoPassUpsellCapOpen(NOW - WEEK, NOW)).toBe(true);
    expect(isGoGoPassUpsellCapOpen(NOW - WEEK + 1, NOW)).toBe(false);
    expect(isGoGoPassUpsellCapOpen(NOW, NOW)).toBe(false);
  });

  it("stays closed for a timestamp in the future (clock moved back)", () => {
    expect(isGoGoPassUpsellCapOpen(NOW + 60_000, NOW)).toBe(false);
  });

  it("parses only a positive integer timestamp", () => {
    expect(parseGoGoPassUpsellShownAt(String(NOW))).toBe(NOW);
    expect(parseGoGoPassUpsellShownAt(null)).toBeNull();
    expect(parseGoGoPassUpsellShownAt("")).toBeNull();
    expect(parseGoGoPassUpsellShownAt("soon")).toBeNull();
    expect(parseGoGoPassUpsellShownAt("-5")).toBeNull();
    expect(parseGoGoPassUpsellShownAt("12.5")).toBeNull();
  });

  it("keys each surface separately under a versioned, identifier-free key", () => {
    expect(goGoPassUpsellCapKey("withdraw_fee")).toBe(
      "gogocash.gogopass.upsell.v1.withdraw_fee",
    );
    expect(goGoPassUpsellCapKey("quest_award")).toBe(
      "gogocash.gogopass.upsell.v1.quest_award",
    );
  });
});

describe("cap storage", () => {
  it("is open when nothing was recorded and closed right after recording", async () => {
    const { store, values } = memoryStore();
    setGoGoPassUpsellCapStoreForTests(store);

    expect(await readGoGoPassUpsellCap("withdraw_fee", NOW)).toBe("open");
    await recordGoGoPassUpsellShown("withdraw_fee", NOW);
    expect(values.get("gogocash.gogopass.upsell.v1.withdraw_fee")).toBe(String(NOW));
    expect(await readGoGoPassUpsellCap("withdraw_fee", NOW + 1)).toBe("closed");
    // Another surface has its own week.
    expect(await readGoGoPassUpsellCap("quest_award", NOW + 1)).toBe("open");
    // A week later it opens again.
    expect(await readGoGoPassUpsellCap("withdraw_fee", NOW + WEEK)).toBe("open");
  });

  it("treats a corrupt value as never shown", async () => {
    const { store } = memoryStore({
      "gogocash.gogopass.upsell.v1.quest_award": "not-a-time",
    });
    setGoGoPassUpsellCapStoreForTests(store);
    expect(await readGoGoPassUpsellCap("quest_award", NOW)).toBe("open");
  });

  it("fails closed when the store throws on read", async () => {
    setGoGoPassUpsellCapStoreForTests({
      getItem: () => {
        throw new Error("SecurityError: storage blocked");
      },
      setItem: vi.fn(),
    });
    expect(await readGoGoPassUpsellCap("withdraw_fee", NOW)).toBe("closed");
  });

  it("never throws when recording fails", async () => {
    setGoGoPassUpsellCapStoreForTests({
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    });
    await expect(recordGoGoPassUpsellShown("withdraw_fee", NOW)).resolves.toBeUndefined();
  });

  it("supports async stores (AsyncStorage)", async () => {
    const values = new Map<string, string>();
    setGoGoPassUpsellCapStoreForTests({
      getItem: async (key) => values.get(key) ?? null,
      setItem: async (key, value) => {
        values.set(key, value);
      },
    });
    await recordGoGoPassUpsellShown("quest_award", NOW);
    expect(await readGoGoPassUpsellCap("quest_award", NOW + 1)).toBe("closed");
  });
});
