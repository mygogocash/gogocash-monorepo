import { describe, expect, it } from "vitest";
import {
  assertApplyConfirmed,
  assertPlanDigestConfirmed,
  loadPostHogCredentials,
  resolveAlertSubscriberIds,
} from "../env.ts";

describe("loadPostHogCredentials", () => {
  it("given both required vars set > then returns them plus the optional host", () => {
    const creds = loadPostHogCredentials({
      POSTHOG_PERSONAL_API_KEY: "secret-value",
      POSTHOG_PROJECT_ID: "214303",
      POSTHOG_HOST: "https://us.i.posthog.com",
    });

    expect(creds).toEqual({
      apiKey: "secret-value",
      projectId: "214303",
      host: "https://us.i.posthog.com",
    });
  });

  it("given POSTHOG_HOST is unset > then host is undefined (caller applies its own default)", () => {
    const creds = loadPostHogCredentials({
      POSTHOG_PERSONAL_API_KEY: "k",
      POSTHOG_PROJECT_ID: "1",
    });
    expect(creds.host).toBeUndefined();
  });

  it("given POSTHOG_PERSONAL_API_KEY is missing > then throws a message naming the var, never a key value", () => {
    expect(() =>
      loadPostHogCredentials({ POSTHOG_PROJECT_ID: "1" }),
    ).toThrow(/POSTHOG_PERSONAL_API_KEY/);
  });

  it("given POSTHOG_PROJECT_ID is missing > then throws a message naming the var", () => {
    expect(() =>
      loadPostHogCredentials({ POSTHOG_PERSONAL_API_KEY: "k" }),
    ).toThrow(/POSTHOG_PROJECT_ID/);
  });

  it("given both vars are missing > then the error never echoes any environment values", () => {
    let message = "";
    try {
      loadPostHogCredentials({ SOME_OTHER_SECRET: "do-not-leak-me" });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toContain("do-not-leak-me");
  });
});

describe("assertApplyConfirmed", () => {
  it("given both apply and exact project confirmations > then does not throw", () => {
    expect(() =>
      assertApplyConfirmed({
        CONFIRM_POSTHOG_APPLY: "1",
        POSTHOG_PROJECT_ID: "214303",
        CONFIRM_POSTHOG_PROJECT_ID: "214303",
      }),
    ).not.toThrow();
  });

  it("given CONFIRM_POSTHOG_APPLY is unset > then throws", () => {
    expect(() => assertApplyConfirmed({})).toThrow(/CONFIRM_POSTHOG_APPLY/);
  });

  it("given CONFIRM_POSTHOG_APPLY is any value other than the literal '1' > then throws", () => {
    expect(() => assertApplyConfirmed({ CONFIRM_POSTHOG_APPLY: "true" })).toThrow(/CONFIRM_POSTHOG_APPLY/);
    expect(() => assertApplyConfirmed({ CONFIRM_POSTHOG_APPLY: "yes" })).toThrow(/CONFIRM_POSTHOG_APPLY/);
  });

  it("rejects an absent or mismatched project confirmation", () => {
    expect(() =>
      assertApplyConfirmed({
        CONFIRM_POSTHOG_APPLY: "1",
        POSTHOG_PROJECT_ID: "214303",
      }),
    ).toThrow(/CONFIRM_POSTHOG_PROJECT_ID/);
    expect(() =>
      assertApplyConfirmed({
        CONFIRM_POSTHOG_APPLY: "1",
        POSTHOG_PROJECT_ID: "214303",
        CONFIRM_POSTHOG_PROJECT_ID: "999999",
      }),
    ).toThrow(/CONFIRM_POSTHOG_PROJECT_ID/);
  });
});

describe("resolveAlertSubscriberIds", () => {
  it("given labels and a matching map > then resolves each to its numeric id", () => {
    expect(
      resolveAlertSubscriberIds(
        { POSTHOG_ALERT_SUBSCRIBER_IDS: "founder=12345, oncall=7" },
        ["founder", "oncall"],
      ),
    ).toEqual(new Map([["founder", 12345], ["oncall", 7]]));
  });

  it("given no labels > then returns an empty map without reading the variable", () => {
    // A manifest with no posthog-synced alerts must not require the var at all.
    expect(resolveAlertSubscriberIds({}, [])).toEqual(new Map());
  });

  it("given a repeated label > then resolves it once", () => {
    expect(
      resolveAlertSubscriberIds({ POSTHOG_ALERT_SUBSCRIBER_IDS: "founder=1" }, [
        "founder",
        "founder",
      ]),
    ).toEqual(new Map([["founder", 1]]));
  });

  it("given labels but no variable > then names the variable and the labels", () => {
    expect(() => resolveAlertSubscriberIds({}, ["founder"])).toThrow(
      /POSTHOG_ALERT_SUBSCRIBER_IDS.*founder/s,
    );
  });

  it("given a label with no entry > then throws rather than creating an alert with no recipients", () => {
    expect(() =>
      resolveAlertSubscriberIds({ POSTHOG_ALERT_SUBSCRIBER_IDS: "founder=1" }, ["oncall"]),
    ).toThrow(/missing an id for alert subscriber label\(s\): oncall/);
  });

  it("given a non-integer id > then rejects it instead of resolving to NaN", () => {
    // A NaN id would serialize to null and silently produce the exact
    // no-recipient alert this field exists to prevent (#1501).
    expect(() =>
      resolveAlertSubscriberIds({ POSTHOG_ALERT_SUBSCRIBER_IDS: "founder=abc" }, ["founder"]),
    ).toThrow(/malformed entries for: founder/);
  });

  it("never echoes an id back in an error message", () => {
    try {
      resolveAlertSubscriberIds({ POSTHOG_ALERT_SUBSCRIBER_IDS: "other=99999" }, ["founder"]);
      throw new Error("expected a throw");
    } catch (error) {
      expect((error as Error).message).not.toContain("99999");
    }
  });
});

describe("assertPlanDigestConfirmed", () => {
  it("given the operator's digest exactly matches the plan just computed > then does not throw", () => {
    expect(() =>
      assertPlanDigestConfirmed({ CONFIRM_POSTHOG_PLAN_DIGEST: "a1b2c3d4e5f60718" }, "a1b2c3d4e5f60718"),
    ).not.toThrow();
  });

  it("given the live plan drifted since the operator read it > then throws naming the var", () => {
    expect(() =>
      assertPlanDigestConfirmed({ CONFIRM_POSTHOG_PLAN_DIGEST: "a1b2c3d4e5f60718" }, "0000000000000000"),
    ).toThrow(/CONFIRM_POSTHOG_PLAN_DIGEST/);
  });

  it("given a mismatch > then the message carries the digest to re-dispatch with", () => {
    expect(() =>
      assertPlanDigestConfirmed({ CONFIRM_POSTHOG_PLAN_DIGEST: "a1b2c3d4e5f60718" }, "0000000000000000"),
    ).toThrow(/0000000000000000/);
  });

  it("given CONFIRM_POSTHOG_PLAN_DIGEST is unset > then throws instead of applying an unread plan", () => {
    expect(() => assertPlanDigestConfirmed({}, "0000000000000000")).toThrow(
      /CONFIRM_POSTHOG_PLAN_DIGEST/,
    );
  });

  it("given a digest pasted with surrounding whitespace and uppercase > then still matches", () => {
    expect(() =>
      assertPlanDigestConfirmed({ CONFIRM_POSTHOG_PLAN_DIGEST: "  A1B2C3D4E5F60718 " }, "a1b2c3d4e5f60718"),
    ).not.toThrow();
  });
});
