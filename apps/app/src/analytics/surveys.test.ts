import { afterEach, describe, expect, it, vi } from "vitest";

// PH-4.3 — web-only survey trigger stubs. Consent + frequency-cap gated;
// the returned trigger payload is a closed shape (survey_key + an enum
// trigger_reason) so no financial detail or free text can ever ride along.

function makeLocalStorageMock() {
  const store = new Map<string, string>();
  return {
    getItem: vi.fn((key: string) => store.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      store.delete(key);
    }),
    __store: store,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.doUnmock("react-native");
});

async function loadSurveysOnWeb() {
  vi.doMock("react-native", () => ({ Platform: { OS: "web" } }));
  vi.stubGlobal("localStorage", makeLocalStorageMock());
  return import("@mobile/analytics/surveys");
}

describe("surveys > isSurveyEligible", () => {
  it("given product_analytics consent denied > then never eligible, even on web with no prior record", async () => {
    const { isSurveyEligible } = await loadSurveysOnWeb();
    expect(
      isSurveyEligible({
        surveyKey: "activation-friction",
        productAnalyticsConsent: false,
      }),
    ).toBe(false);
  });

  it("given native runtime > then never eligible (web-only stub)", async () => {
    vi.doMock("react-native", () => ({ Platform: { OS: "ios" } }));
    vi.stubGlobal("localStorage", makeLocalStorageMock());
    const { isSurveyEligible } = await import("@mobile/analytics/surveys");
    expect(
      isSurveyEligible({
        surveyKey: "activation-friction",
        productAnalyticsConsent: true,
      }),
    ).toBe(false);
  });

  it("given web + consent + no prior record > then eligible", async () => {
    const { isSurveyEligible } = await loadSurveysOnWeb();
    expect(
      isSurveyEligible({
        surveyKey: "activation-friction",
        productAnalyticsConsent: true,
        now: 1_000_000,
      }),
    ).toBe(true);
  });

  it("given a record inside the frequency cap > then not eligible", async () => {
    const { isSurveyEligible, recordSurveyShown } = await loadSurveysOnWeb();
    const shownAt = 1_000_000;
    recordSurveyShown("activation-friction", shownAt);
    expect(
      isSurveyEligible({
        surveyKey: "activation-friction",
        productAnalyticsConsent: true,
        now: shownAt + 24 * 60 * 60 * 1000, // +1 day, cap is 30 days
      }),
    ).toBe(false);
  });

  it("given a record older than the frequency cap > then eligible again", async () => {
    const { isSurveyEligible, recordSurveyShown } = await loadSurveysOnWeb();
    const shownAt = 1_000_000;
    recordSurveyShown("activation-friction", shownAt);
    expect(
      isSurveyEligible({
        surveyKey: "activation-friction",
        productAnalyticsConsent: true,
        now: shownAt + 31 * 24 * 60 * 60 * 1000, // +31 days, cap is 30 days
      }),
    ).toBe(true);
  });

  it("withdrawal-experience uses a 90-day cap, independent of activation-friction", async () => {
    const { isSurveyEligible, recordSurveyShown } = await loadSurveysOnWeb();
    const shownAt = 1_000_000;
    recordSurveyShown("withdrawal-experience", shownAt);

    expect(
      isSurveyEligible({
        surveyKey: "withdrawal-experience",
        productAnalyticsConsent: true,
        now: shownAt + 60 * 24 * 60 * 60 * 1000, // +60 days — inside 90-day cap
      }),
    ).toBe(false);
    expect(
      isSurveyEligible({
        surveyKey: "withdrawal-experience",
        productAnalyticsConsent: true,
        now: shownAt + 91 * 24 * 60 * 60 * 1000, // +91 days — past 90-day cap
      }),
    ).toBe(true);
    // activation-friction's own cap is untouched by withdrawal-experience's record.
    expect(
      isSurveyEligible({
        surveyKey: "activation-friction",
        productAnalyticsConsent: true,
        now: shownAt + 1000,
      }),
    ).toBe(true);
  });
});

describe("surveys > triggerActivationFrictionSurvey", () => {
  it("given eligible > then returns a closed-shape payload with no financial/free-text fields", async () => {
    const { triggerActivationFrictionSurvey } = await loadSurveysOnWeb();
    const result = triggerActivationFrictionSurvey({
      productAnalyticsConsent: true,
      now: 1_000_000,
    });
    expect(result).toEqual({
      survey_key: "activation-friction",
      trigger_reason: "gototrack_activation_delay",
    });
    expect(Object.keys(result ?? {}).sort()).toEqual(["survey_key", "trigger_reason"]);
  });

  it("given eligible > then records the shown timestamp so a re-check respects the cap", async () => {
    const { triggerActivationFrictionSurvey, isSurveyEligible } = await loadSurveysOnWeb();
    const now = 1_000_000;
    triggerActivationFrictionSurvey({ productAnalyticsConsent: true, now });
    expect(
      isSurveyEligible({
        surveyKey: "activation-friction",
        productAnalyticsConsent: true,
        now: now + 1000,
      }),
    ).toBe(false);
  });

  it("given consent denied > then returns null and does not record a shown timestamp", async () => {
    const { triggerActivationFrictionSurvey, isSurveyEligible } = await loadSurveysOnWeb();
    const now = 1_000_000;
    const result = triggerActivationFrictionSurvey({
      productAnalyticsConsent: false,
      now,
    });
    expect(result).toBeNull();
    expect(
      isSurveyEligible({
        surveyKey: "activation-friction",
        productAnalyticsConsent: true,
        now: now + 1000,
      }),
    ).toBe(true);
  });
});

describe("surveys > triggerWithdrawalExperienceSurvey", () => {
  it("given a successful withdrawal outcome > then trigger_reason is withdraw_completed", async () => {
    const { triggerWithdrawalExperienceSurvey } = await loadSurveysOnWeb();
    const result = triggerWithdrawalExperienceSurvey({
      productAnalyticsConsent: true,
      outcome: "success",
      now: 1_000_000,
    });
    expect(result).toEqual({
      survey_key: "withdrawal-experience",
      trigger_reason: "withdraw_completed",
    });
  });

  it("given a failed withdrawal outcome > then trigger_reason is withdraw_failed", async () => {
    const { triggerWithdrawalExperienceSurvey } = await loadSurveysOnWeb();
    const result = triggerWithdrawalExperienceSurvey({
      productAnalyticsConsent: true,
      outcome: "failure",
      now: 1_000_000,
    });
    expect(result).toEqual({
      survey_key: "withdrawal-experience",
      trigger_reason: "withdraw_failed",
    });
  });

  it("never includes an amount, balance, or other financial-shaped field in the payload", async () => {
    const { triggerWithdrawalExperienceSurvey } = await loadSurveysOnWeb();
    const result = triggerWithdrawalExperienceSurvey({
      productAnalyticsConsent: true,
      outcome: "success",
      now: 1_000_000,
    });
    const keys = Object.keys(result ?? {});
    expect(keys).not.toEqual(
      expect.arrayContaining(["amount", "balance", "value", "note", "comment", "free_text"]),
    );
  });
});
