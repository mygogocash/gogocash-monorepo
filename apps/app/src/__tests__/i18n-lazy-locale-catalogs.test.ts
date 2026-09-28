import { beforeEach, describe, expect, it, vi } from "vitest";

import enCatalog from "@gogocash/i18n/messages/en.json";
import thCatalog from "@gogocash/i18n/messages/th.json";
import viCatalog from "@gogocash/i18n/messages/vi.json";
import overlayEn from "@mobile/messages/mobile-overlay.en.json";
import overlayTh from "@mobile/messages/mobile-overlay.th.json";
import overlayVi from "@mobile/messages/mobile-overlay.vi.json";

type MessagesModule = typeof import("@mobile/i18n/messages");

// Cold start: `messages.ts` used to parse and flatten all six catalogs at
// module load. `en` (the fallback, and the source of the reverse index) still
// loads up front; `th` and `vi` load on first use. These tests pin both halves:
// nothing extra loads early, and what loads resolves exactly as before.

async function freshMessages(): Promise<MessagesModule> {
  vi.resetModules();
  return import("@mobile/i18n/messages");
}

// Independent copy of the eager merge the module used to do, so the lazy maps
// are compared with the old semantics rather than with themselves.
function flatten(catalog: Record<string, unknown>, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(catalog)) {
    const id = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") out[id] = value;
    else if (value && typeof value === "object") {
      Object.assign(out, flatten(value as Record<string, unknown>, id));
    }
  }
  return out;
}

function eagerMerge(base: unknown, overlay: unknown): Record<string, string> {
  return {
    ...flatten(base as Record<string, unknown>),
    ...flatten(overlay as Record<string, unknown>),
  };
}

describe("lazy locale catalogs", () => {
  let messages: MessagesModule;

  beforeEach(async () => {
    messages = await freshMessages();
  });

  it("loads only the English fallback at module load", () => {
    expect(messages.isLocaleMessagesLoaded("en")).toBe(true);
    expect(messages.isLocaleMessagesLoaded("th")).toBe(false);
    expect(messages.isLocaleMessagesLoaded("vi")).toBe(false);
  });

  it("an English lookup does not load any other locale", () => {
    expect(messages.translateCopy("Get started earning cashback", "en")).toBe(
      "Get started earning cashback",
    );
    expect(messages.isLocaleMessagesLoaded("th")).toBe(false);
    expect(messages.isLocaleMessagesLoaded("vi")).toBe(false);
  });

  it("a Thai lookup loads Thai on first use and leaves Vietnamese alone", () => {
    expect(messages.translateCopy("Get started earning cashback", "th")).toBe(
      "เริ่มรับเงินคืนได้เลย",
    );
    expect(messages.isLocaleMessagesLoaded("th")).toBe(true);
    expect(messages.isLocaleMessagesLoaded("vi")).toBe(false);
  });

  it("a Vietnamese lookup loads Vietnamese on first use and leaves Thai alone", () => {
    expect(messages.translateCopy("Get started earning cashback", "vi")).toBe(
      "Bắt đầu nhận hoàn tiền ngay",
    );
    expect(messages.isLocaleMessagesLoaded("vi")).toBe(true);
    expect(messages.isLocaleMessagesLoaded("th")).toBe(false);
  });

  it("reading MESSAGES for one locale loads only that locale", () => {
    const key = messages.EN_VALUE_TO_KEY.get("Get started earning cashback");
    expect(key).toBeDefined();
    expect(messages.MESSAGES.th[key!]).toBe("เริ่มรับเงินคืนได้เลย");
    expect(messages.isLocaleMessagesLoaded("vi")).toBe(false);
  });

  it("falls back to English when the active locale has no entry for the key", () => {
    // Thai has this key and Vietnamese does not, so vi must return the English.
    const english = "Legal documents";
    const key = messages.EN_VALUE_TO_KEY.get(english);
    expect(key).toBeDefined();
    expect(messages.MESSAGES.vi[key!]).toBeUndefined();
    expect(messages.translateCopy(english, "vi")).toBe(english);
    expect(messages.translateCopy(english, "th")).toBe("เอกสารกฎหมาย");
  });

  it("falls back to the input when no catalog has the English at all", () => {
    const orphan = "ZZZ string absent from every catalog ZZZ";
    expect(messages.translateCopy(orphan, "th")).toBe(orphan);
    expect(messages.translateCopy(orphan, "vi")).toBe(orphan);
  });

  it("switching locales back and forth resolves synchronously and consistently", () => {
    const english = "Get started earning cashback";
    const sequence = ["th", "vi", "en", "th", "en", "vi"] as const;
    const expected = {
      en: english,
      th: "เริ่มรับเงินคืนได้เลย",
      vi: "Bắt đầu nhận hoàn tiền ngay",
    };
    for (const locale of sequence) {
      expect(messages.translateCopy(english, locale), locale).toBe(expected[locale]);
    }
  });

  it("caches each locale: repeat reads return the same map", () => {
    const first = messages.getLocaleMessages("th");
    expect(messages.getLocaleMessages("th")).toBe(first);
    expect(messages.MESSAGES.th).toBe(first);
  });

  it("keeps the eager merge exactly: web catalog first, overlay on top", () => {
    expect(messages.MESSAGES.en).toEqual(eagerMerge(enCatalog, overlayEn));
    expect(messages.MESSAGES.th).toEqual(eagerMerge(thCatalog, overlayTh));
    expect(messages.MESSAGES.vi).toEqual(eagerMerge(viCatalog, overlayVi));
  });

  it("keeps the reverse index first-key-wins over the English map", () => {
    const expected = new Map<string, string>();
    for (const [key, value] of Object.entries(eagerMerge(enCatalog, overlayEn))) {
      if (!expected.has(value)) expected.set(value, key);
    }
    expect(new Map(messages.EN_VALUE_TO_KEY)).toEqual(expected);
  });
});
