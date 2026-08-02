import { describe, expect, it, vi } from "vitest";

import {
  requestLegalAcceptanceRecheck,
  resetGuardedTermsRejection,
  sawGuardedTermsRejection,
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
 * #1359 follow-up — the gate is all-or-nothing: it either blocks a path
 * completely or steps aside completely (`isLegalReacceptanceAllowedPath`). The
 * allowlist itself is sound and undocumented-but-coherent — it keeps legal
 * documents, account deletion, and the member's money reachable while
 * re-acceptance is pending, so nobody is trapped or locked out of their
 * balance.
 *
 * What it also does, unintentionally, is hide the requirement. A member on
 * /withdraw who taps through to a guarded action gets a 428, the client fires a
 * re-check, the gate confirms acceptance is required — and then renders nothing,
 * because the path is allowlisted. The remedy exists and is invisible.
 *
 * The distinction that fixes it without touching the allowlist policy: browsing
 * an allowlisted path stays unblocked, but having *attempted a guarded action*
 * there is a different fact, and it is exactly what a 428 reports.
 */
describe("guarded rejection latch", () => {
  it("given no guarded rejection yet > reports none", () => {
    resetGuardedTermsRejection();
    expect(sawGuardedTermsRejection()).toBe(false);
  });

  it("given a recheck request > records that a guarded action was refused", () => {
    resetGuardedTermsRejection();
    requestLegalAcceptanceRecheck();
    expect(sawGuardedTermsRejection()).toBe(true);
  });

  // Cleared once the member accepts, so a later visit to /wallet is browsing
  // again rather than a permanently-latched block.
  it("given the latch is reset > goes quiet again", () => {
    requestLegalAcceptanceRecheck();
    resetGuardedTermsRejection();
    expect(sawGuardedTermsRejection()).toBe(false);
  });
});
