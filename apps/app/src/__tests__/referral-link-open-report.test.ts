import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  captureReferralFromUrl,
  setReferralLandAnalytics,
  setReferralLandRecorder,
} from "@mobile/auth/pendingReferral";

/**
 * Reporting a real invite-link open to our own database (#2739).
 *
 * The server cannot see this. `GET /user/referrer/:code` is called from an
 * effect fed by PERSISTED referral state, so it re-fires on every auth-screen
 * mount for the life of the attribution window — counting card reads counted
 * mounts. And the route receives only the extracted code, so a LINE arrival was
 * indistinguishable from an ordinary `ref`.
 *
 * This capture step is the true landing moment and the only place all three
 * shapes exist, so it is the honest place to report from.
 */
describe("reporting an invite-link open", () => {
  beforeEach(() => {
    setReferralLandRecorder(undefined);
    setReferralLandAnalytics(undefined);
  });

  it("reports the value and the shape that only the client can know", () => {
    const recorder = vi.fn();
    setReferralLandRecorder(recorder);

    captureReferralFromUrl("https://gogocash.co/?ref=K7M2QX");

    expect(recorder).toHaveBeenCalledWith({
      linkShape: "ref",
      value: "K7M2QX",
    });
  });

  it("reports a LINE arrival as liff_state, which the server could never derive", () => {
    const recorder = vi.fn();
    setReferralLandRecorder(recorder);

    captureReferralFromUrl(
      "https://liff.line.me/1234-abcd?liff.state=" +
        encodeURIComponent("?ref=K7M2QX"),
    );

    expect(recorder).toHaveBeenCalledWith({
      linkShape: "liff_state",
      value: "K7M2QX",
    });
  });

  it("reports the legacy raw-id shape", () => {
    const recorder = vi.fn();
    setReferralLandRecorder(recorder);

    captureReferralFromUrl(
      "https://gogocash.co/?referral_id=507f1f77bcf86cd799439021",
    );

    expect(recorder).toHaveBeenCalledWith({
      linkShape: "referral_id",
      value: "507f1f77bcf86cd799439021",
    });
  });

  it("reports nothing when the url carries no invite at all", () => {
    const recorder = vi.fn();
    setReferralLandRecorder(recorder);

    captureReferralFromUrl("https://gogocash.co/shops");

    expect(recorder).not.toHaveBeenCalled();
  });

  /*
   * The recorder is a funnel beacon on a landing page. Capturing the invite is
   * what the member is actually here for, and must survive a reporter that
   * throws — exactly the guarantee the analytics hook beside it already has.
   */
  it("still captures the invite when reporting throws", () => {
    setReferralLandRecorder(() => {
      throw new Error("network down");
    });

    expect(captureReferralFromUrl("https://gogocash.co/?ref=K7M2QX")).toBe(
      true,
    );
  });

  /*
   * The two hooks are separate on purpose: the analytics event deliberately
   * carries neither the code nor the referrer id (#2248), while the durable row
   * needs the code in order to join a later signup. Merging them would quietly
   * put the code into a third-party, consent-gated payload.
   */
  it("keeps the code out of the analytics hook", () => {
    const analytics = vi.fn();
    setReferralLandAnalytics(analytics);
    setReferralLandRecorder(vi.fn());

    captureReferralFromUrl("https://gogocash.co/?ref=K7M2QX");

    expect(analytics).toHaveBeenCalledWith({ linkShape: "ref" });
    expect(JSON.stringify(analytics.mock.calls)).not.toContain("K7M2QX");
  });
});
