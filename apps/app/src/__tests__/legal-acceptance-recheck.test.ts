import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  requestLegalAcceptancePrompt,
  requestLegalAcceptanceRecheck,
  subscribeLegalAcceptancePrompt,
  subscribeLegalAcceptanceRecheck,
} from "@mobile/legal/legalAcceptanceRecheck";
import { captureHandledException } from "@mobile/observability/client";

vi.mock("@mobile/observability/client", () => ({
  captureHandledException: vi.fn(),
}));

const captured = vi.mocked(captureHandledException);

beforeEach(() => {
  captured.mockClear();
});

/**
 * #1359 — `LegalReacceptanceGate` re-checks acceptance on a 60s interval and on
 * AppState → active. The API enforces it per request. That leaves a window (up
 * to a minute, and on Expo web effectively the whole session, where AppState
 * transitions do not fire the way they do on native) in which the mint returns
 * 428 `TERMS_REACCEPTANCE_REQUIRED` while the gate still believes the member is
 * current — so the member gets the generic "could not be activated" wall
 * instead of the Terms they need to accept.
 *
 * This channel exists so a 428 can collapse that window immediately rather than
 * waiting out the poll.
 */
describe("legal acceptance recheck channel", () => {
  it("given a subscriber > when a recheck is requested > notifies it", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeLegalAcceptanceRecheck(listener);

    requestLegalAcceptanceRecheck();

    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("given an unsubscribed listener > when a recheck is requested > stays silent", () => {
    const listener = vi.fn();
    subscribeLegalAcceptanceRecheck(listener)();

    requestLegalAcceptanceRecheck();

    expect(listener).not.toHaveBeenCalled();
  });

  it("given several subscribers > notifies every one of them", () => {
    const first = vi.fn();
    const second = vi.fn();
    const unsubFirst = subscribeLegalAcceptanceRecheck(first);
    const unsubSecond = subscribeLegalAcceptanceRecheck(second);

    requestLegalAcceptanceRecheck();

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    unsubFirst();
    unsubSecond();
  });

  // A throwing listener must not stop the others: the gate's re-check is the
  // remedy path, so losing it to an unrelated subscriber's fault would restore
  // the exact dead end this channel removes.
  it("given a listener that throws > still notifies the rest", () => {
    const healthy = vi.fn();
    const unsubBad = subscribeLegalAcceptanceRecheck(() => {
      throw new Error("listener blew up");
    });
    const unsubGood = subscribeLegalAcceptanceRecheck(healthy);

    expect(() => requestLegalAcceptanceRecheck()).not.toThrow();

    expect(healthy).toHaveBeenCalledTimes(1);
    unsubBad();
    unsubGood();
  });

  /*
   * Isolation is not the same as silence. Swallowing the throw keeps the other
   * subscribers running, which is right, but an unreported sink means a
   * subscriber can be dead in production for a whole legal transition and the
   * only symptom is members who never see the Terms.
   */
  it("given a listener that throws > reports it instead of swallowing it", () => {
    const unsubBad = subscribeLegalAcceptanceRecheck(() => {
      throw new Error("recheck listener blew up");
    });

    requestLegalAcceptanceRecheck();

    expect(captured).toHaveBeenCalledTimes(1);
    const [error, context] = captured.mock.calls[0];
    expect((error as Error).message).toBe("recheck listener blew up");
    expect(context).toMatchObject({
      feature: "legal-reacceptance",
      channel: "recheck",
    });
    unsubBad();
  });
});

/**
 * #1398 — a second channel with a different question. The recheck above asks
 * "is acceptance required?"; this one says "the member asked to see the Terms
 * prompt". Only the second may undo a dismissal, and only a member tap may fire
 * it — which is what keeps #1361's non-blocking reminder non-blocking.
 */
describe("legal acceptance prompt channel", () => {
  it("given a subscriber > when a prompt is requested > notifies it", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeLegalAcceptancePrompt(listener);

    requestLegalAcceptancePrompt();

    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("given an unsubscribed listener > when a prompt is requested > stays silent", () => {
    const listener = vi.fn();
    subscribeLegalAcceptancePrompt(listener)();

    requestLegalAcceptancePrompt();

    expect(listener).not.toHaveBeenCalled();
  });

  it("given several subscribers > notifies every one of them", () => {
    const first = vi.fn();
    const second = vi.fn();
    const unsubFirst = subscribeLegalAcceptancePrompt(first);
    const unsubSecond = subscribeLegalAcceptancePrompt(second);

    requestLegalAcceptancePrompt();

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    unsubFirst();
    unsubSecond();
  });

  // Same rationale as the recheck channel: this is the only way out of the 428
  // mint wall, so an unrelated subscriber's fault must not restore the dead end.
  it("given a listener that throws > still notifies the rest", () => {
    const healthy = vi.fn();
    const unsubBad = subscribeLegalAcceptancePrompt(() => {
      throw new Error("listener blew up");
    });
    const unsubGood = subscribeLegalAcceptancePrompt(healthy);

    expect(() => requestLegalAcceptancePrompt()).not.toThrow();

    expect(healthy).toHaveBeenCalledTimes(1);
    unsubBad();
    unsubGood();
  });

  it("given a listener that throws > reports it instead of swallowing it", () => {
    const unsubBad = subscribeLegalAcceptancePrompt(() => {
      throw new Error("prompt listener blew up");
    });

    requestLegalAcceptancePrompt();

    expect(captured).toHaveBeenCalledTimes(1);
    const [error, context] = captured.mock.calls[0];
    expect((error as Error).message).toBe("prompt listener blew up");
    expect(context).toMatchObject({
      feature: "legal-reacceptance",
      channel: "prompt",
    });
    unsubBad();
  });

  /*
   * #1398 — the caller is a member who just tapped a remedy button and whose
   * only other affordance (the mint wall) is about to be torn down. "Nobody is
   * listening" and "the Terms are on their way" have to be distinguishable, or
   * the tap resolves to nothing on screen at all.
   */
  describe("reports how far the request actually reached", () => {
    it("returns 0 when no gate is mounted", () => {
      expect(requestLegalAcceptancePrompt()).toBe(0);
    });

    it("returns the number of subscribers that took it", () => {
      const unsubFirst = subscribeLegalAcceptancePrompt(vi.fn());
      const unsubSecond = subscribeLegalAcceptancePrompt(vi.fn());

      expect(requestLegalAcceptancePrompt()).toBe(2);

      unsubFirst();
      unsubSecond();
    });

    // A subscriber that threw did not take the request, so it must not be
    // counted as reach — otherwise a single broken gate reads as success and
    // the caller tears its wall down for a prompt that will never appear.
    it("does not count a subscriber that threw", () => {
      const unsubBad = subscribeLegalAcceptancePrompt(() => {
        throw new Error("listener blew up");
      });
      const unsubGood = subscribeLegalAcceptancePrompt(vi.fn());

      expect(requestLegalAcceptancePrompt()).toBe(1);

      unsubBad();
      unsubGood();
    });
  });

  /*
   * The isolation test, and the one that keeps #1361 alive. The two channels
   * must not share a listener set: `requestLegalAcceptanceRecheck` fires
   * automatically from the API client on every 428, and if that reached a prompt
   * subscriber it would re-open a dismissed reminder on every guarded request —
   * turning the non-blocking notice into a nag.
   */
  it("keeps the two channels isolated in both directions", () => {
    const recheckListener = vi.fn();
    const promptListener = vi.fn();
    const unsubRecheck = subscribeLegalAcceptanceRecheck(recheckListener);
    const unsubPrompt = subscribeLegalAcceptancePrompt(promptListener);

    requestLegalAcceptanceRecheck();

    expect(recheckListener).toHaveBeenCalledTimes(1);
    expect(promptListener).not.toHaveBeenCalled();

    requestLegalAcceptancePrompt();

    expect(promptListener).toHaveBeenCalledTimes(1);
    expect(recheckListener).toHaveBeenCalledTimes(1);

    unsubRecheck();
    unsubPrompt();
  });
});
