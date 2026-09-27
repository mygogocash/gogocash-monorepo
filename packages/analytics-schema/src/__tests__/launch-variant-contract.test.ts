import { describe, expect, it } from "vitest";

import { LEGITIMATE_INTEREST_EVENTS } from "../consent";
import {
  EVENT_METADATA,
  EVENT_ROUTING_POLICY,
  LAUNCH_INTRO_PHASES,
  LAUNCH_MOTIONS,
  LAUNCH_REASONS,
  LAUNCH_VARIANT_NAMES,
  projectEventPayload,
  type LaunchVariantCompletedProps,
  type LaunchVariantShownProps,
  type LaunchVariantSkippedProps,
} from "../index";

/*
 * Launch V2 (splash brief §12). Three client events, PostHog only, no PII and
 * no URLs. All three are consent-gated like any product event: brand-new users
 * see the intro before the consent prompt, so its events are mostly dropped —
 * owner decision 6 accepts that and forbids a legitimate-interest carve-out.
 */
const LAUNCH_EVENTS = [
  "launch_variant_shown",
  "launch_variant_skipped",
  "launch_variant_completed",
] as const;

describe("launch_variant_* contract", () => {
  it("pins the closed enums", () => {
    expect(LAUNCH_VARIANT_NAMES).toEqual(["intro", "minimal"]);
    expect(LAUNCH_REASONS).toEqual([
      "first_run",
      "signed_in",
      "signed_out_returning",
      "deep_link",
      "slow_decision",
    ]);
    expect(LAUNCH_MOTIONS).toEqual(["full", "reduced", "lite"]);
    expect(LAUNCH_INTRO_PHASES).toEqual([
      "inhale",
      "squeeze",
      "flip",
      "burst",
      "zoom",
      "hold",
    ]);
  });

  it("types each payload as the brief's closed shape", () => {
    const shown: LaunchVariantShownProps = {
      variant: "intro",
      reason: "first_run",
      motion: "full",
      decision_ms: 180,
    };
    const skipped: LaunchVariantSkippedProps = {
      variant: "intro",
      phase: "burst",
      at_ms: 760,
    };
    const completed: LaunchVariantCompletedProps = {
      variant: "minimal",
      reason: "signed_in",
      motion: "reduced",
      duration_ms: 1900,
      wait_ms: 1600,
      capped: false,
      skipped: false,
    };
    const badShown: LaunchVariantShownProps = {
      // @ts-expect-error — `shown` is intro-only; the minimal launch never sends it.
      variant: "minimal",
      reason: "signed_in",
      motion: "full",
      decision_ms: 1,
    };
    expect([shown, skipped, completed, badShown]).toHaveLength(4);
  });

  it("routes to PostHog only and is an active, PII-free client event", () => {
    for (const name of LAUNCH_EVENTS) {
      expect(EVENT_ROUTING_POLICY[name]).toEqual(["PH"]);
      expect(EVENT_METADATA[name]).toMatchObject({
        source: "client",
        lifecycle: "active",
        pii: "none",
        consent_purpose: "product_analytics",
      });
    }
  });

  it("is never a legitimate-interest event (no pre-consent capture)", () => {
    for (const name of LAUNCH_EVENTS) {
      expect(LEGITIMATE_INTEREST_EVENTS.has(name)).toBe(false);
    }
  });

  it("projects only the named keys — a URL or a user id cannot ride along", () => {
    expect(
      projectEventPayload(
        "launch_variant_completed",
        {
          variant: "intro",
          reason: "first_run",
          motion: "lite",
          duration_ms: 1340,
          wait_ms: 0,
          capped: false,
          skipped: true,
          href: "gogocash://wallet",
          user_id: "u1",
        },
        { side: "client" },
      ),
    ).toEqual({
      variant: "intro",
      reason: "first_run",
      motion: "lite",
      duration_ms: 1340,
      wait_ms: 0,
      capped: false,
      skipped: true,
    });
    expect(
      projectEventPayload(
        "launch_variant_skipped",
        { variant: "intro", phase: "zoom", at_ms: 990, deeplink: "x" },
        { side: "client" },
      ),
    ).toEqual({ variant: "intro", phase: "zoom", at_ms: 990 });
    expect(
      projectEventPayload(
        "launch_variant_shown",
        {
          variant: "intro",
          reason: "first_run",
          motion: "full",
          decision_ms: 212,
          destination_url: "https://x",
        },
        { side: "client" },
      ),
    ).toEqual({
      variant: "intro",
      reason: "first_run",
      motion: "full",
      decision_ms: 212,
    });
  });
});
