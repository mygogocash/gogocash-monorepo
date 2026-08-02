import { describe, expect, it } from "vitest";
import { assertApplyConfirmed, loadPostHogCredentials } from "../env.ts";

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
