import { describe, expect, it, vi } from "vitest";

import {
  requestLegalAcceptanceRecheck,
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
