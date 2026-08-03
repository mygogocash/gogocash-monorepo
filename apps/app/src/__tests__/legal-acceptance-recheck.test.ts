import { describe, expect, it, vi } from "vitest";

import {
  requestLegalAcceptancePrompt,
  requestLegalAcceptanceRecheck,
  subscribeLegalAcceptancePrompt,
  subscribeLegalAcceptanceRecheck,
} from "@mobile/legal/legalAcceptanceRecheck";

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
