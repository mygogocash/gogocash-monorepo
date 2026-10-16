import { afterEach, describe, expect, it, vi } from "vitest";

import {
  GOTOTRACK_SURVEY_MIN_DELAY_MS,
  GOTOTRACK_SURVEY_PENDING_KEY,
  clearPending,
  consumeDueSurvey,
  readPending,
  setGoGoTrackSurveyStoreForTests,
  shouldArmSurvey,
  writePending,
  type GoGoTrackSurveyPending,
} from "./goGoTrackSurveyPending";

const HOUR = 60 * 60 * 1000;
const pending: GoGoTrackSurveyPending = {
  merchantId: "shopee",
  activationEventId: "act-42",
  completedAt: 1_000_000,
};

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: vi.fn(async (key: string) => data.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      data.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      data.delete(key);
    }),
  };
}

afterEach(() => setGoGoTrackSurveyStoreForTests(null));

describe("shouldArmSurvey", () => {
  it("is false when nothing is pending", () => {
    expect(shouldArmSurvey(null, 1_000_000 + 99 * HOUR)).toBe(false);
  });

  it("is false when the activation is younger than 12h", () => {
    expect(
      shouldArmSurvey(pending, pending.completedAt + 12 * HOUR - 1),
    ).toBe(false);
  });

  it("is true at exactly 12h", () => {
    expect(GOTOTRACK_SURVEY_MIN_DELAY_MS).toBe(12 * HOUR);
    expect(shouldArmSurvey(pending, pending.completedAt + 12 * HOUR)).toBe(
      true,
    );
  });

  it("is true after 12h", () => {
    expect(shouldArmSurvey(pending, pending.completedAt + 30 * HOUR)).toBe(
      true,
    );
  });
});

describe("pending storage", () => {
  it("round-trips a record through the versioned key", async () => {
    const store = memoryStore();
    setGoGoTrackSurveyStoreForTests(store);

    await writePending(pending);

    expect(store.setItem).toHaveBeenCalledWith(
      GOTOTRACK_SURVEY_PENDING_KEY,
      expect.any(String),
    );
    expect(await readPending()).toEqual(pending);
  });

  it("reads null when nothing is stored", async () => {
    setGoGoTrackSurveyStoreForTests(memoryStore());
    expect(await readPending()).toBeNull();
  });

  it.each([
    ["not json", "{nope"],
    ["wrong shape", JSON.stringify({ merchantId: "x" })],
    [
      "non-finite time",
      JSON.stringify({ ...pending, completedAt: "yesterday" }),
    ],
  ])("treats a corrupt record (%s) as absent", async (_label, raw) => {
    setGoGoTrackSurveyStoreForTests(
      memoryStore({ [GOTOTRACK_SURVEY_PENDING_KEY]: raw }),
    );
    expect(await readPending()).toBeNull();
  });

  it("clearPending removes the record", async () => {
    const store = memoryStore();
    setGoGoTrackSurveyStoreForTests(store);
    await writePending(pending);
    await clearPending();
    expect(await readPending()).toBeNull();
  });

  it("never throws when the store rejects", async () => {
    setGoGoTrackSurveyStoreForTests({
      getItem: async () => {
        throw new Error("boom");
      },
      setItem: async () => {
        throw new Error("boom");
      },
      removeItem: async () => {
        throw new Error("boom");
      },
    });
    await expect(writePending(pending)).resolves.toBeUndefined();
    await expect(readPending()).resolves.toBeNull();
    await expect(clearPending()).resolves.toBeUndefined();
  });
});

describe("consumeDueSurvey", () => {
  it("returns null and keeps the record while the delay has not elapsed", async () => {
    const store = memoryStore();
    setGoGoTrackSurveyStoreForTests(store);
    await writePending(pending);

    const result = await consumeDueSurvey(pending.completedAt + 11 * HOUR);

    expect(result).toBeNull();
    expect(await readPending()).toEqual(pending);
  });

  it("returns the ready payload and clears the record once due (at most once)", async () => {
    setGoGoTrackSurveyStoreForTests(memoryStore());
    await writePending(pending);

    const now = pending.completedAt + 13.5 * HOUR;
    expect(await consumeDueSurvey(now)).toEqual({
      merchantId: "shopee",
      activationEventId: "act-42",
      delayHours: 13,
    });
    expect(await readPending()).toBeNull();
    expect(await consumeDueSurvey(now)).toBeNull();
  });

  it("returns null when nothing is pending", async () => {
    setGoGoTrackSurveyStoreForTests(memoryStore());
    expect(await consumeDueSurvey(Date.now())).toBeNull();
  });
});
