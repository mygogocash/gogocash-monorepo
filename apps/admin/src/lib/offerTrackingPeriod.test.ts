import { describe, expect, it } from "vitest";

import {
  formatTrackingDays,
  resolveManualTrackingPeriodDays,
  resolveTrackingPeriodPreview,
} from "./offerTrackingPeriod";

// Default flow/subtitle shape every legacy resolution must now carry.
const DEFAULT_FLOW_FIELDS = {
  flow_type: "three_step",
  tracking_subtitle: "from the following month",
  confirm_subtitle: "after validation",
} as const;

describe("offer tracking period (admin preview)", () => {
  it("resolveManualTrackingPeriodDays > given two_step > then uses the combined confirm value and preserves a valid hidden tracking value", () => {
    expect(
      resolveManualTrackingPeriodDays({
        flow_type: "two_step",
        tracking_days: 7,
        confirm_days: 45,
      }),
    ).toEqual({ tracking_days: 7, confirm_days: 45 });
  });

  it("resolveManualTrackingPeriodDays > given a new two_step row without hidden tracking data > then mirrors the combined value for API compatibility", () => {
    expect(
      resolveManualTrackingPeriodDays({
        flow_type: "two_step",
        tracking_days: null,
        confirm_days: 30,
      }),
    ).toEqual({ tracking_days: 30, confirm_days: 30 });
  });

  it("resolveManualTrackingPeriodDays > given three_step or an invalid combined value > then validates every visible window", () => {
    expect(
      resolveManualTrackingPeriodDays({
        flow_type: "three_step",
        tracking_days: 7,
        confirm_days: 45,
      }),
    ).toEqual({ tracking_days: 7, confirm_days: 45 });
    expect(
      resolveManualTrackingPeriodDays({
        flow_type: "three_step",
        tracking_days: null,
        confirm_days: 45,
      }),
    ).toBeNull();
    expect(
      resolveManualTrackingPeriodDays({
        flow_type: "two_step",
        tracking_days: 7,
        confirm_days: 0,
      }),
    ).toBeNull();
  });

  it("resolveTrackingPeriodPreview > given auto mode > then each window mirrors its own partner field", () => {
    // Must match apps/api tracking-period.util.spec.ts for the same input:
    // tracking <- validation_terms, confirm <- payment_terms.
    expect(
      resolveTrackingPeriodPreview({
        tracking_period_mode: "auto",
        validation_terms: 15,
        payment_terms: 60,
      }),
    ).toEqual({
      tracking_days: 15,
      confirm_days: 60,
      source: "partner",
      tracking_source: "partner",
      confirm_source: "partner",
      ...DEFAULT_FLOW_FIELDS,
    });
  });

  it("resolveTrackingPeriodPreview > given per-window modes > then only the pinned window is manual", () => {
    expect(
      resolveTrackingPeriodPreview({
        tracking_mode: "manual",
        confirm_mode: "auto",
        tracking_days: 7,
        validation_terms: 15,
        payment_terms: 60,
      }),
    ).toMatchObject({
      tracking_days: 7,
      confirm_days: 60,
      tracking_source: "manual",
      confirm_source: "partner",
      source: "manual",
    });
  });

  it("resolveTrackingPeriodPreview > given manual mode > then preview shows stored day counts", () => {
    expect(
      resolveTrackingPeriodPreview({
        tracking_period_mode: "manual",
        tracking_days: 7,
        confirm_days: 45,
        validation_terms: 60,
      }),
    ).toEqual({
      tracking_days: 7,
      confirm_days: 45,
      source: "manual",
      tracking_source: "manual",
      confirm_source: "manual",
      ...DEFAULT_FLOW_FIELDS,
    });
  });

  it("resolveTrackingPeriodPreview > given no partner terms in auto mode (0/missing) > then 30/30 defaults match the API constants", () => {
    for (const unusable of [0, undefined]) {
      expect(
        resolveTrackingPeriodPreview({
          validation_terms: unusable,
          payment_terms: unusable,
        }),
      ).toEqual({
        tracking_days: 30,
        confirm_days: 30,
        source: "default",
        tracking_source: "default",
        confirm_source: "default",
        ...DEFAULT_FLOW_FIELDS,
      });
    }
  });

  it("resolveTrackingPeriodPreview > given stripped validation_terms but a derived partner fallback > then the auto preview shows the partner window", () => {
    // The /brands/[id] route only has the public detail payload: raw
    // validation_terms is stripped, but the derived tracking_period survives.
    expect(
      resolveTrackingPeriodPreview(
        {
          tracking_period_mode: "auto",
          validation_terms: null,
          payment_terms: null,
        },
        { tracking_days: 15, confirm_days: 60, source: "partner" },
      ),
    ).toEqual({
      tracking_days: 15,
      confirm_days: 60,
      source: "partner",
      tracking_source: "partner",
      confirm_source: "partner",
      ...DEFAULT_FLOW_FIELDS,
    });
    // A default-source fallback must NOT masquerade as partner data.
    expect(
      resolveTrackingPeriodPreview(
        {
          tracking_period_mode: "auto",
          validation_terms: null,
          payment_terms: null,
        },
        { tracking_days: 30, confirm_days: 30, source: "default" },
      ),
    ).toEqual({
      tracking_days: 30,
      confirm_days: 30,
      source: "default",
      tracking_source: "default",
      confirm_source: "default",
      ...DEFAULT_FLOW_FIELDS,
    });
  });

  it("formatTrackingDays > mirrors the customer copy exactly", () => {
    // "within 30 day" is the web-parity string the app renders — the admin
    // preview must read identically.
    expect(formatTrackingDays(30)).toBe("within 30 day");
    expect(formatTrackingDays(7)).toBe("within 7 day");
  });

  it("resolveTrackingPeriodPreview > given no flow/subtitle fields > then defaults mirror the API resolver", () => {
    const preview = resolveTrackingPeriodPreview({ validation_terms: 60 });
    expect(preview.flow_type).toBe("three_step");
    expect(preview.tracking_subtitle).toBe("from the following month");
    expect(preview.confirm_subtitle).toBe("after validation");
  });

  it("resolveTrackingPeriodPreview > given a stored two_step flow with custom subtitles > then the preview carries them trimmed", () => {
    const preview = resolveTrackingPeriodPreview({
      tracking_period_mode: "manual",
      tracking_days: 7,
      confirm_days: 45,
      flow_type: "two_step",
      tracking_subtitle: " after the return window closes ",
      confirm_subtitle: "once the store approves",
    });
    expect(preview.flow_type).toBe("two_step");
    expect(preview.tracking_subtitle).toBe("after the return window closes");
    expect(preview.confirm_subtitle).toBe("once the store approves");
  });

  it("resolveTrackingPeriodPreview > given blank subtitles or an invalid flow_type > then defaults apply", () => {
    const preview = resolveTrackingPeriodPreview({
      flow_type: "weekly",
      tracking_subtitle: "   ",
      confirm_subtitle: "",
    });
    expect(preview.flow_type).toBe("three_step");
    expect(preview.tracking_subtitle).toBe("from the following month");
    expect(preview.confirm_subtitle).toBe("after validation");
  });
});
