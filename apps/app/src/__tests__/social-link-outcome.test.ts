import { describe, expect, it } from "vitest";

import { SocialLinkExternalBrowserRedirectStartedError } from "@mobile/account/socialLinkInAppBrowser";
import { toSocialLinkOutcome } from "@mobile/account/socialLinkOutcome";
import {
  LineLoginNotConfiguredError,
  LineLoginRedirectStartedError,
} from "@mobile/auth/lineLogin";
import { SocialLinkError } from "@mobile/auth/socialLinkClient";

describe("toSocialLinkOutcome", () => {
  // The redirect error carries the same `auth/popup-closed-by-user` code as a
  // closed popup (so sign-in callers stop spinning). Reading it as "cancelled"
  // would be wrong in the opposite direction: work IS in flight.
  it("given the LINE redirect started > then it reports redirecting, not cancelled", () => {
    expect(toSocialLinkOutcome(new LineLoginRedirectStartedError())).toEqual({
      status: "redirecting",
    });
  });

  it("given the Safari breakout started > then it reports redirecting, not a toast", () => {
    expect(
      toSocialLinkOutcome(new SocialLinkExternalBrowserRedirectStartedError()),
    ).toEqual({
      status: "redirecting",
    });
  });

  it("given a closed provider popup > then it reports cancelled", () => {
    expect(
      toSocialLinkOutcome(
        Object.assign(new Error("Popup closed"), {
          code: "auth/popup-closed-by-user",
        }),
      ),
    ).toEqual({ status: "cancelled" });
  });

  it("given a dismissed native provider picker > then it reports cancelled", () => {
    expect(
      toSocialLinkOutcome(
        Object.assign(new Error("Facebook Sign-In was cancelled"), {
          code: "auth/user-cancelled",
        }),
      ),
    ).toEqual({ status: "cancelled" });
  });

  it("given LINE is not configured > then it reports PROVIDER_NOT_CONFIGURED", () => {
    expect(toSocialLinkOutcome(new LineLoginNotConfiguredError())).toEqual({
      status: "failed",
      code: "PROVIDER_NOT_CONFIGURED",
    });
  });

  it("given Firebase is not configured > then it reports PROVIDER_NOT_CONFIGURED", () => {
    expect(
      toSocialLinkOutcome(
        Object.assign(new Error("no config"), {
          code: "gogocash/firebase-not-configured",
        }),
      ),
    ).toEqual({ status: "failed", code: "PROVIDER_NOT_CONFIGURED" });
  });

  it("given an API refusal > then it carries the server's code through", () => {
    expect(
      toSocialLinkOutcome(new SocialLinkError("LAST_METHOD", 409)),
    ).toEqual({
      status: "failed",
      code: "LAST_METHOD",
    });
  });

  it("given an unknown error > then it falls back to LINK_FAILED", () => {
    expect(toSocialLinkOutcome(new Error("boom"))).toEqual({
      status: "failed",
      code: "LINK_FAILED",
    });
  });
});
