import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  AMOUNT_HIDDEN_COPY,
  areAmountsHidden,
  HIDE_AMOUNTS_STORAGE_NAME,
  hydrateHideAmounts,
  MASKED_AMOUNT,
  maskAmountText,
  parseStoredHideAmounts,
  resetHideAmountsForTests,
  setAmountsHidden,
  setHideAmountsStoreForTests,
} from "@mobile/wallet/hideAmounts";

/*
 * The money card's eye (founder request 9 Nov 2026, wallet show/hide eye,
 * option A): one choice that hides the member's cashback amounts. Shown by
 * default, remembered on this device only, never sent to the server.
 */
describe("hide amounts preference", () => {
  const memory = new Map<string, string>();
  const calls: string[] = [];
  const store = {
    getItem: (key: string) => {
      calls.push(`get ${key}`);
      return memory.get(key) ?? null;
    },
    removeItem: (key: string) => {
      calls.push(`remove ${key}`);
      memory.delete(key);
    },
    setItem: (key: string, value: string) => {
      calls.push(`set ${key}=${value}`);
      memory.set(key, value);
    },
  };

  beforeEach(() => {
    memory.clear();
    calls.length = 0;
    setHideAmountsStoreForTests(store);
    resetHideAmountsForTests();
  });

  afterEach(() => {
    resetHideAmountsForTests();
    setHideAmountsStoreForTests(null);
    vi.unstubAllGlobals();
  });

  it("given nothing stored > then amounts show, before and after the start-up read", async () => {
    expect(areAmountsHidden()).toBe(false);
    await hydrateHideAmounts();
    expect(areAmountsHidden()).toBe(false);
  });

  it("given the member hid amounts > then it applies at once and a cold start reads it back", async () => {
    const pending = setAmountsHidden(true);
    // Synchronous: every figure on screen flips in the same render.
    expect(areAmountsHidden()).toBe(true);
    await pending;
    expect(memory.get(HIDE_AMOUNTS_STORAGE_NAME)).toBe("hidden");

    resetHideAmountsForTests();
    expect(areAmountsHidden()).toBe(false);
    await hydrateHideAmounts();
    expect(areAmountsHidden()).toBe(true);

    await setAmountsHidden(false);
    expect(memory.get(HIDE_AMOUNTS_STORAGE_NAME)).toBe("shown");
  });

  it("given a toggle > then only its own key on this device is read and written, and nothing goes over the network", async () => {
    const network = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", network);
    await hydrateHideAmounts();
    await setAmountsHidden(true);
    await setAmountsHidden(false);
    expect(calls).toEqual([
      `get ${HIDE_AMOUNTS_STORAGE_NAME}`,
      `set ${HIDE_AMOUNTS_STORAGE_NAME}=hidden`,
      `set ${HIDE_AMOUNTS_STORAGE_NAME}=shown`,
    ]);
    expect(network).not.toHaveBeenCalled();
  });

  it("given a start-up read still in flight > then a tap made meanwhile wins", async () => {
    let release: (value: string | null) => void = () => {};
    setHideAmountsStoreForTests({
      ...store,
      getItem: () => new Promise<string | null>((done) => (release = done)),
    });
    const hydration = hydrateHideAmounts();
    await setAmountsHidden(true);
    release("shown");
    await hydration;
    expect(areAmountsHidden()).toBe(true);
  });

  it("given a store that throws > then the default holds, a tap still applies for the session, and nothing escapes", async () => {
    setHideAmountsStoreForTests({
      getItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {},
      setItem: () => {
        throw new Error("blocked");
      },
    });
    await expect(hydrateHideAmounts()).resolves.toBeUndefined();
    expect(areAmountsHidden()).toBe(false);
    await expect(setAmountsHidden(true)).resolves.toBeUndefined();
    expect(areAmountsHidden()).toBe(true);
  });

  it("given members who already hid amounts > then the device key keeps its exact name, so a rename can never show their amounts again", () => {
    expect(HIDE_AMOUNTS_STORAGE_NAME).toBe("gogocash.hideAmounts.v1");
  });

  it("given anything but hidden or shown in the store > then it reads as nothing stored", () => {
    expect(parseStoredHideAmounts("hidden")).toBe(true);
    expect(parseStoredHideAmounts("shown")).toBe(false);
    for (const raw of [null, undefined, "", "true", "1", "HIDDEN", "on"]) {
      expect(parseStoredHideAmounts(raw)).toBeNull();
    }
  });
});

describe("hidden amount text", () => {
  it.each([
    ["฿3,504.60", "฿*****"],
    ["฿0.00", "฿*****"],
    ["-฿6.36", "฿*****"],
    ["+฿15.00", "฿*****"],
    ["633.60 THB", "***** THB"],
    ["12.00 USD", "***** USD"],
    ["633.60", "*****"],
    ["+120.00", "*****"],
    ["-1,000.00", "*****"],
  ])("%s > %s: the unit stays, the figure and its sign go", (shown, hidden) => {
    expect(maskAmountText(shown)).toBe(hidden);
  });

  it("given a small and a large balance > then both hide to the same length", () => {
    expect(maskAmountText("฿1.00")).toBe(maskAmountText("฿1,000,000.00"));
    expect(MASKED_AMOUNT).toBe("*****");
  });

  it("given a figure still loading (—) > then there is nothing to hide", () => {
    expect(maskAmountText("—")).toBe("—");
  });
});

describe("hide amounts copy", () => {
  it.each([
    ["Hide balance", "ซ่อนยอดเงิน", "Ẩn số dư"],
    ["Show balance", "แสดงยอดเงิน", "Hiện số dư"],
    [AMOUNT_HIDDEN_COPY, "ซ่อนยอดเงินแล้ว", "Đã ẩn số tiền"],
  ])("%s > reads in English, Thai and Vietnamese", (english, th, vi) => {
    expect(translateCopy(english, "en")).toBe(english);
    expect(translateCopy(english, "th")).toBe(th);
    expect(translateCopy(english, "vi")).toBe(vi);
  });

  it("the hidden-amount label is the words, never asterisks", () => {
    expect(AMOUNT_HIDDEN_COPY).toBe("Amount hidden");
    for (const locale of ["en", "th", "vi"] as const) {
      expect(translateCopy(AMOUNT_HIDDEN_COPY, locale)).not.toContain("*");
    }
  });
});

/*
 * Rule 5 of the request: the withdraw screen always shows real numbers. No
 * withdraw page may draw a figure through the eye's masking.
 */
describe("withdraw pages never follow the eye", () => {
  const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const filesUnder = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      return statSync(full).isDirectory() ? filesUnder(full) : [full];
    });
  const withdrawSources = [
    ...filesUnder(join(appRoot, "app/withdraw")),
    ...filesUnder(join(appRoot, "src/screens/guide/withdraw")),
    join(appRoot, "src/screens/CustomerMoneyActionScreen.tsx"),
  ].filter((file) => /\.tsx?$/.test(file));

  it("finds the withdraw pages it guards", () => {
    expect(withdrawSources.length).toBeGreaterThanOrEqual(4);
  });

  it.each(withdrawSources.map((file) => [relative(appRoot, file), file]))("%s draws no masked figure", (_name, file) => {
    const source = readFileSync(file, "utf8");
    expect(source).not.toMatch(/wallet\/hideAmounts|useAmountsHidden|maskAmountText|GuideMoneyText|GuideMoneyCard/);
  });
});
