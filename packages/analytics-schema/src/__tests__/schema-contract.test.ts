import { describe, expect, it } from "vitest";
import {
  CONSENT_PURPOSES,
  EVENT_METADATA,
  EVENT_ROUTING_POLICY,
  LEGITIMATE_INTEREST_EVENTS,
  type EventName,
} from "../index";

/**
 * Reviewed map of events that currently have a server producer. Drift scanners
 * and coverage audits treat this as the allowlist — add an entry when a new
 * server emit lands, remove when one is retired.
 */
export const SERVER_EMITTER_COVERAGE: Readonly<
  Partial<Record<EventName, string>>
> = {
  user_login: "apps/api/src/auth/auth.controller.ts",
  complete_registration: "apps/api/src/auth/auth.controller.ts",
  withdraw_requested: "apps/api/src/withdraw/withdraw-telemetry.service.ts",
  withdraw_blocked: "apps/api/src/withdraw/withdraw-telemetry.service.ts",
  cashback_withdraw_success: "apps/api/src/withdraw/withdraw-telemetry.service.ts",
  withdraw_failed: "apps/api/src/withdraw/withdraw-telemetry.service.ts",
  points_granted: "apps/api/src/point/point.service.ts",
  points_clawed_back: "apps/api/src/point/point.service.ts",
  quest_task_completed:
    "apps/api/src/quest-task-engine/quest-outbox-consumer.service.ts",
  quest_completed:
    "apps/api/src/quest-task-engine/quest-outbox-consumer.service.ts",
  referral_signup_attributed:
    "apps/api/src/analytics/referral-analytics.hooks.ts",
  referral_signup_attached:
    "apps/api/src/analytics/referral-analytics.hooks.ts",
  conversion_recorded: "apps/api/src/involve/conversion-ingest.service.ts",
  conversion_status_changed:
    "apps/api/src/quest-task-engine/conversion-lifecycle.service.ts",
  conversion_rejected:
    "apps/api/src/quest-task-engine/conversion-lifecycle.service.ts",
  conversion_orphaned: "apps/api/src/involve/conversion-ingest.service.ts",
  affiliate_deeplink_generated: "apps/api/src/involve/involve.controller.ts",
  involve_xtra_sync: "apps/api/src/involve-xtra/commissions-xtra-sync.service.ts",
  gototrack_merchant_detected: "apps/api/src/gototrack/gototrack.service.ts",
  gototrack_activation_completed:
    "apps/api/src/gototrack/gototrack.service.ts",
  gototrack_agent_merchant_matched:
    "apps/api/src/gototrack/gototrack-agent.service.ts",
  missing_conversion_reported: "apps/api/src/offer/offer.service.ts",
  spend_import_started: "apps/api/src/spend/spend-import.service.ts",
  spend_import_completed: "apps/api/src/spend/spend-import.service.ts",
  spend_import_failed: "apps/api/src/spend/spend-import.service.ts",
  spend_tx_added: "apps/api/src/spend/spend.service.ts",
  consent_banner_shown: "apps/api/src/pdpa/pdpa-consent.service.ts",
  consent_granted: "apps/api/src/pdpa/pdpa-consent.service.ts",
  consent_denied: "apps/api/src/pdpa/pdpa-consent.service.ts",
  consent_revoked: "apps/api/src/pdpa/pdpa-consent.service.ts",
  data_export_requested: "apps/api/src/pdpa/pdpa-export.service.ts",
  data_deletion_requested: "apps/api/src/user/user.service.ts",
  // v2 Daily Rewards claim (S11). points_granted from the claim is emitted
  // there too, but that key already names point.service.ts above.
  streak_continued: "apps/api/src/daily-checkin/daily-checkin.service.ts",
  streak_broken: "apps/api/src/daily-checkin/daily-checkin.service.ts",
  withdraw_fee_coupon_issued:
    "apps/api/src/daily-checkin/daily-checkin.service.ts",
};

describe("@gogocash/analytics-schema contract rules", () => {
  it("every catalogued event has metadata with owner, PII classification, and source", () => {
    const eventNames = Object.keys(EVENT_ROUTING_POLICY) as EventName[];

    expect(eventNames.length).toBeGreaterThan(50);

    for (const name of eventNames) {
      const meta = EVENT_METADATA[name];
      expect(meta).toBeDefined();
      expect(meta.owner).toBeTruthy();
      expect(["none", "pseudonymous", "gated_pii"]).toContain(meta.pii);
      expect(["client", "server", "both"]).toContain(meta.source);
    }
  });

  it("every catalogued event has at least one valid destination in routing policy", () => {
    const eventNames = Object.keys(EVENT_ROUTING_POLICY) as EventName[];

    for (const name of eventNames) {
      const dests = EVENT_ROUTING_POLICY[name];
      expect(dests).toBeDefined();
      expect(dests.length).toBeGreaterThan(0);
      for (const dest of dests) {
        expect(["PH", "GA", "Ads"]).toContain(dest);
      }
    }
  });

  it("routing policy keys and metadata keys are the same set", () => {
    const routingKeys = Object.keys(EVENT_ROUTING_POLICY).sort();
    const metadataKeys = Object.keys(EVENT_METADATA).sort();

    expect(routingKeys).toEqual(metadataKeys);
  });

  it("LEGITIMATE_INTEREST_EVENTS are PH-only with pii: none", () => {
    for (const name of LEGITIMATE_INTEREST_EVENTS) {
      expect(EVENT_ROUTING_POLICY[name as EventName]).toBeDefined();
      const dests = EVENT_ROUTING_POLICY[name as EventName];
      expect(dests).toEqual(["PH"]);
      expect(EVENT_METADATA[name as EventName].pii).toBe("none");
    }
  });

  it("SERVER_EMITTER_COVERAGE only lists catalogued events", () => {
    for (const name of Object.keys(SERVER_EMITTER_COVERAGE) as EventName[]) {
      expect(EVENT_ROUTING_POLICY[name]).toBeDefined();
      expect(SERVER_EMITTER_COVERAGE[name]).toMatch(/^apps\/api\//);
    }
  });

  // PH-1.1: EVENT_METADATA is enrichEventMetadata(EVENT_METADATA_RAW) — every
  // catalogued event must carry the full enriched contract, not just the
  // original 5 hand-authored fields.
  describe("PH-1.1 enriched metadata contract", () => {
    const eventNames = Object.keys(EVENT_ROUTING_POLICY) as EventName[];
    const validConsentPurposes = new Set<string>([
      ...CONSENT_PURPOSES,
      "legitimate_interest",
    ]);

    it("every event has a valid lifecycle, business_question, consent_purpose, volume_band, retention_class, and idempotency", () => {
      for (const name of eventNames) {
        const meta = EVENT_METADATA[name];
        expect(["active", "planned", "deprecated"]).toContain(meta.lifecycle);
        expect(meta.business_question).toBeTruthy();
        expect(validConsentPurposes.has(meta.consent_purpose)).toBe(true);
        expect(["low", "medium", "high"]).toContain(meta.volume_band);
        expect(["ephemeral", "product", "financial_audit"]).toContain(
          meta.retention_class,
        );
        expect(["none", "insert_id", "dedupe_key"]).toContain(
          meta.idempotency,
        );
      }
    });

    it("business_question defaults to the raw description", () => {
      for (const name of eventNames) {
        expect(EVENT_METADATA[name].business_question).toBe(
          EVENT_METADATA[name].description,
        );
      }
    });

    it("every SERVER_EMITTER_COVERAGE event is lifecycle=active", () => {
      for (const name of Object.keys(SERVER_EMITTER_COVERAGE) as EventName[]) {
        expect(EVENT_METADATA[name].lifecycle).toBe("active");
      }
    });

    it("money-path events (conversion_*/withdraw_*/points_*) are financial_audit with insert_id idempotency", () => {
      const moneyPathEvents = eventNames.filter(
        (name) =>
          name.startsWith("conversion") ||
          name.startsWith("withdraw") ||
          name.startsWith("points"),
      );
      expect(moneyPathEvents.length).toBeGreaterThan(0);
      for (const name of moneyPathEvents) {
        expect(EVENT_METADATA[name].retention_class).toBe("financial_audit");
        expect(EVENT_METADATA[name].idempotency).toBe("insert_id");
        expect(EVENT_METADATA[name].volume_band).toBe("low");
      }
    });

    it("page_view and api_* events are volume_band=high", () => {
      const highVolumeEvents = eventNames.filter(
        (name) => name === "page_view" || name.startsWith("api_"),
      );
      expect(highVolumeEvents.length).toBeGreaterThan(0);
      for (const name of highVolumeEvents) {
        expect(EVENT_METADATA[name].volume_band).toBe("high");
      }
    });
  });
});
