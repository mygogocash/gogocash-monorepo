import { describe, expect, it } from "vitest";
import {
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
  withdraw_requested: "apps/api/src/withdraw/withdraw.service.ts",
  withdraw_blocked: "apps/api/src/withdraw/withdraw.service.ts",
  cashback_withdraw_success: "apps/api/src/withdraw/withdraw.service.ts",
  withdraw_failed: "apps/api/src/withdraw/withdraw.service.ts",
  points_granted: "apps/api/src/point/point.service.ts",
  points_clawed_back: "apps/api/src/point/point.service.ts",
  quest_task_completed:
    "apps/api/src/quest-task-engine/quest-outbox-consumer.service.ts",
  quest_completed:
    "apps/api/src/quest-task-engine/quest-outbox-consumer.service.ts",
  referral_signup_attributed:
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
  consent_banner_shown: "apps/api/src/pdpa/pdpa-consent.service.ts",
  consent_granted: "apps/api/src/pdpa/pdpa-consent.service.ts",
  consent_denied: "apps/api/src/pdpa/pdpa-consent.service.ts",
  consent_revoked: "apps/api/src/pdpa/pdpa-consent.service.ts",
  data_export_requested: "apps/api/src/pdpa/pdpa-export.service.ts",
  data_deletion_requested: "apps/api/src/user/user.service.ts",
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
});
