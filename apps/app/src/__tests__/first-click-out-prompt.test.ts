import { describe, expect, it, vi } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  EMPTY_FIRST_CLICK_OUT_PROMPT_RECORD,
  FIRST_CLICK_OUT_PROMPT_CONTEXT,
  PUSH_PRE_PROMPT_COPY,
  PUSH_PRE_PROMPT_MAX_OFFERS,
  PUSH_PRE_PROMPT_REASK_AFTER_MS,
  decidePushPrePromptOnReturn,
  noteCashbackClickOut,
  parseFirstClickOutPromptRecord,
  recordAppColdStart,
  readLatestCashbackClickOut,
  recordCashbackClickOut,
  recordPushPrePromptAnswer,
  serializeFirstClickOutPromptRecord,
  subscribeCashbackClickOuts,
  type FirstClickOutPromptRecord,
  type PushPrePromptReturnInput,
} from "@mobile/push/firstClickOutPrompt";

/*
 * Welcome & Get started D7 (owner 2026-09-27): one push pre-prompt when the
 * member comes back from their first cashback click-out, about *confirmed*
 * cashback only (cashback.tracked is email-only). "Not now" earns exactly one
 * more ask, on a click-out at least 7 days later; after that, Settings only.
 * The OS dialog is reached only through "Turn on".
 */

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 8, 27, 3, 0, 0);

function input(
  overrides: Partial<PushPrePromptReturnInput> = {},
): PushPrePromptReturnInput {
  return {
    platform: "ios",
    welcomeV2Live: true,
    signedIn: true,
    osPermission: "undetermined",
    consentDecided: true,
    consentAlertShownThisSession: false,
    overlayOnScreen: false,
    now: T0 + 60_000,
    record: recordCashbackClickOut(EMPTY_FIRST_CLICK_OUT_PROMPT_RECORD, T0),
    ...overrides,
  };
}

describe("first click-out push pre-prompt policy", () => {
  it("offers on the first return after the first click-out", () => {
    const decision = decidePushPrePromptOnReturn(input());
    expect(decision.offer).toBe(true);
    expect(decision.isReprompt).toBe(false);
    expect(decision.record).toMatchObject({
      pendingClickOutAt: null,
      offers: 1,
      lastOfferAt: T0 + 60_000,
      done: false,
    });
  });

  it("never offers before any click-out", () => {
    const decision = decidePushPrePromptOnReturn(
      input({ record: EMPTY_FIRST_CLICK_OUT_PROMPT_RECORD }),
    );
    expect(decision.offer).toBe(false);
    expect(decision.record).toEqual(EMPTY_FIRST_CLICK_OUT_PROMPT_RECORD);
  });

  it.each<[string, Partial<PushPrePromptReturnInput>]>([
    ["web", { platform: "web" }],
    ["Welcome 2.0 off for the market", { welcomeV2Live: false }],
    ["signed out", { signedIn: false }],
    ["OS permission already granted", { osPermission: "granted" }],
    ["OS permission denied (only Settings can help)", { osPermission: "denied" }],
    ["push disabled in this build", { osPermission: "disabled" }],
    ["push unsupported", { osPermission: "unsupported" }],
    ["analytics consent not answered yet", { consentDecided: false }],
    ["the consent alert already ran this session", { consentAlertShownThisSession: true }],
    ["another overlay is on screen", { overlayOnScreen: true }],
  ])("does not offer when %s, and spends that click-out", (_label, overrides) => {
    const decision = decidePushPrePromptOnReturn(input(overrides));
    expect(decision.offer).toBe(false);
    // One return is one chance: the ask belongs to the click-out moment, so a
    // later unrelated foreground cannot raise it out of context.
    expect(decision.record.pendingClickOutAt).toBeNull();
    expect(decision.record.offers).toBe(0);
  });

  it("asks at most once more, only on a click-out at least 7 days after the first ask", () => {
    const first = decidePushPrePromptOnReturn(input());
    const afterNotNow = recordPushPrePromptAnswer(first.record, "not_now");
    expect(afterNotNow.done).toBe(false);

    // A click-out 3 days later: too soon.
    const early = decidePushPrePromptOnReturn(
      input({
        now: T0 + 3 * DAY + 60_000,
        record: recordCashbackClickOut(afterNotNow, T0 + 3 * DAY),
      }),
    );
    expect(early.offer).toBe(false);

    // A foreground on day 8 without a new click-out: nothing pending.
    const noClickOut = decidePushPrePromptOnReturn(
      input({ now: T0 + 8 * DAY, record: early.record }),
    );
    expect(noClickOut.offer).toBe(false);

    // A click-out on day 8: the one re-ask.
    const reask = decidePushPrePromptOnReturn(
      input({
        now: T0 + 8 * DAY + 60_000,
        record: recordCashbackClickOut(noClickOut.record, T0 + 8 * DAY),
      }),
    );
    expect(reask.offer).toBe(true);
    expect(reask.isReprompt).toBe(true);
    expect(reask.record.offers).toBe(PUSH_PRE_PROMPT_MAX_OFFERS);

    // Declined again: never from the pre-prompt again.
    const declined = recordPushPrePromptAnswer(reask.record, "not_now");
    const later = decidePushPrePromptOnReturn(
      input({
        now: T0 + 60 * DAY + 60_000,
        record: recordCashbackClickOut(declined, T0 + 60 * DAY),
      }),
    );
    expect(later.offer).toBe(false);
  });

  it("re-asks exactly at the 7-day boundary", () => {
    const first = recordPushPrePromptAnswer(
      decidePushPrePromptOnReturn(input()).record,
      "not_now",
    );
    const firstOfferAt = first.lastOfferAt ?? 0;
    const atBoundary = decidePushPrePromptOnReturn(
      input({
        now: firstOfferAt + PUSH_PRE_PROMPT_REASK_AFTER_MS + 1,
        record: recordCashbackClickOut(
          first,
          firstOfferAt + PUSH_PRE_PROMPT_REASK_AFTER_MS,
        ),
      }),
    );
    expect(atBoundary.offer).toBe(true);
    expect(PUSH_PRE_PROMPT_REASK_AFTER_MS).toBe(7 * DAY);
  });

  it("stops for good once the member taps Turn on, whatever the OS answers", () => {
    const shown = decidePushPrePromptOnReturn(input()).record;
    const turnedOn = recordPushPrePromptAnswer(shown, "turn_on");
    expect(turnedOn.done).toBe(true);
    expect(recordCashbackClickOut(turnedOn, T0 + 30 * DAY)).toEqual(turnedOn);
    expect(
      decidePushPrePromptOnReturn(
        input({ now: T0 + 30 * DAY, record: turnedOn }),
      ).offer,
    ).toBe(false);
  });

  it("a cold start spends a click-out stored by an earlier session and keeps the rest", () => {
    const stored: FirstClickOutPromptRecord = {
      pendingClickOutAt: T0,
      offers: 1,
      lastOfferAt: T0 - DAY,
      done: false,
    };
    expect(recordAppColdStart(stored)).toEqual({ ...stored, pendingClickOutAt: null });
    // Nothing pending: the same record back, so the host writes nothing.
    expect(recordAppColdStart(EMPTY_FIRST_CLICK_OUT_PROMPT_RECORD)).toBe(
      EMPTY_FIRST_CLICK_OUT_PROMPT_RECORD,
    );
  });

  it("reports the brief's prompt context", () => {
    expect(FIRST_CLICK_OUT_PROMPT_CONTEXT).toBe("first_click_out");
  });
});

describe("stored pre-prompt record", () => {
  it("round-trips", () => {
    const record: FirstClickOutPromptRecord = {
      pendingClickOutAt: T0,
      offers: 1,
      lastOfferAt: T0 - DAY,
      done: false,
    };
    expect(
      parseFirstClickOutPromptRecord(serializeFirstClickOutPromptRecord(record)),
    ).toEqual(record);
  });

  it.each([
    null,
    "",
    "{",
    "[]",
    JSON.stringify({ offers: "1" }),
    JSON.stringify({ offers: -1, done: false, pendingClickOutAt: null, lastOfferAt: null }),
    JSON.stringify({ offers: 1.5, done: false, pendingClickOutAt: null, lastOfferAt: null }),
    JSON.stringify({ offers: 0, done: "yes", pendingClickOutAt: null, lastOfferAt: null }),
    JSON.stringify({ offers: 0, done: false, pendingClickOutAt: "soon", lastOfferAt: null }),
  ])("reads a damaged record (%s) as a fresh one", (raw) => {
    expect(parseFirstClickOutPromptRecord(raw)).toEqual(
      EMPTY_FIRST_CLICK_OUT_PROMPT_RECORD,
    );
  });

  it("clamps an out-of-range offer count to the cap", () => {
    expect(
      parseFirstClickOutPromptRecord(
        JSON.stringify({ offers: 9, done: false, pendingClickOutAt: null, lastOfferAt: T0 }),
      ).offers,
    ).toBe(PUSH_PRE_PROMPT_MAX_OFFERS);
  });
});

describe("click-out signal", () => {
  it("notifies subscribers and remembers the latest click-out", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeCashbackClickOuts(listener);
    noteCashbackClickOut(T0);
    expect(listener).toHaveBeenCalledWith(T0);
    expect(readLatestCashbackClickOut()).toBe(T0);
    unsubscribe();
    noteCashbackClickOut(T0 + 1);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("never throws into the click-out money path, even when a listener does", () => {
    const unsubscribe = subscribeCashbackClickOuts(() => {
      throw new Error("listener bug");
    });
    expect(() => noteCashbackClickOut(T0)).not.toThrow();
    unsubscribe();
  });
});

describe("pre-prompt copy", () => {
  const strings = Object.values(PUSH_PRE_PROMPT_COPY);

  it("promises only confirmed cashback, never tracked", () => {
    expect(PUSH_PRE_PROMPT_COPY.title).toBe(
      "Get told when your cashback is confirmed",
    );
    for (const text of strings) {
      expect(text.toLowerCase()).not.toMatch(/track/);
    }
  });

  it("invents no amount, ETA or reward", () => {
    for (const text of strings) {
      expect(text).not.toMatch(/[฿$₫₱]|\d/);
      expect(text.toLowerCase()).not.toMatch(/bonus|reward|within|minutes|hours|instantly/);
    }
  });

  it.each(strings.map((text) => [text]))(
    "has Thai and Vietnamese for %s",
    (text) => {
      expect(translateCopy(text, "th")).not.toBe(text);
      expect(translateCopy(text, "vi")).not.toBe(text);
    },
  );
});
