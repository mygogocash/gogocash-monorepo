import { describe, expect, it, vi } from "vitest";

import {
  EVENT_METADATA,
  EVENT_ROUTING_POLICY,
  GOGOPASS_CLIENT_EVENTS,
  GOGOPASS_ENTRY_SURFACES,
  GOGOPASS_PLANNED_EVENTS,
  type EventName,
} from "../index";
import { projectEventPayload } from "../project";

/*
 * GoGoPass subscribe and upgrade, slice B5 (brief section 8): the event map.
 * Client events are PostHog-only product analytics with no PII and no money
 * amounts; the server events stay catalogued-but-planned until the
 * projection and redemption paths (slices A2/A4) wire a producer, so a stray
 * emit fails loudly instead of landing half-built in PostHog.
 */

const CLIENT: readonly EventName[] = [
  "gogopass_entry_viewed",
  "gogopass_entry_tapped",
  "gogopass_paywall_viewed",
  "gogopass_period_toggled",
  "gogopass_purchase_started",
  "gogopass_purchase_result",
  "gogopass_restore_result",
  "gogopass_manage_opened",
  "gogopass_plan_change_result",
  "gogopass_upsell_dismissed",
];

const PLANNED: readonly EventName[] = [
  "gogopass_precancel_choice",
  "gogopass_state_changed",
  "gogopass_benefit_redeemed",
];

describe("GoGoPass event map (slice B5)", () => {
  it("exports exactly the brief's client and planned events", () => {
    expect([...GOGOPASS_CLIENT_EVENTS].sort()).toEqual([...CLIENT].sort());
    expect([...GOGOPASS_PLANNED_EVENTS].sort()).toEqual([...PLANNED].sort());
    expect(GOGOPASS_ENTRY_SURFACES).toEqual([
      "more_tile",
      "me_card",
      "withdraw_fee",
      "quest_award",
    ]);
  });

  it.each(CLIENT)("%s is an active, PostHog-only client event with no PII", (event) => {
    const meta = EVENT_METADATA[event];
    expect(meta.source).toBe("client");
    expect(meta.lifecycle).toBe("active");
    expect(meta.pii).toBe("none");
    expect(meta.consent_purpose).toBe("product_analytics");
    expect(EVENT_ROUTING_POLICY[event]).toEqual(["PH"]);
  });

  it.each(PLANNED)("%s is catalogued but planned until its producer lands", (event) => {
    expect(EVENT_METADATA[event].lifecycle).toBe("planned");
    expect(EVENT_ROUTING_POLICY[event]).toEqual(["PH"]);
  });

  it("marks the revenue and benefit events as server-sourced", () => {
    expect(EVENT_METADATA.gogopass_state_changed.source).toBe("server");
    expect(EVENT_METADATA.gogopass_benefit_redeemed.source).toBe("server");
    expect(EVENT_METADATA.gogopass_precancel_choice.source).toBe("client");
  });

  it("projects a paywall view down to its declared keys, never a price, product or receipt", () => {
    const projected = projectEventPayload(
      "gogopass_paywall_viewed",
      {
        surface: "me_card",
        trial_eligible: true,
        value_card_shown: false,
        platform: "ios",
        price: "฿49.00",
        product_id: "gogopass_monthly_thb_v2",
        app_user_id: "57f417c0-61a5-4d02-b699-8d17512c1c45",
        receipt: "MIIT...",
        email: "member@example.com",
      },
      { side: "client" },
    );
    expect(projected).toEqual({
      surface: "me_card",
      trial_eligible: true,
      value_card_shown: false,
      platform: "ios",
    });
  });

  it("projects each client event's own keys", () => {
    const cases: Array<[EventName, Record<string, unknown>]> = [
      ["gogopass_entry_viewed", { surface: "withdraw_fee" }],
      ["gogopass_entry_tapped", { surface: "more_tile" }],
      ["gogopass_period_toggled", { period: "annual" }],
      ["gogopass_purchase_started", { period: "monthly", trial: true }],
      ["gogopass_purchase_result", { outcome: "pending", error_code: "payment_pending" }],
      ["gogopass_restore_result", { outcome: "not_found", error_code: "entitlement_pending" }],
      ["gogopass_manage_opened", { store: "play_store" }],
      [
        "gogopass_plan_change_result",
        { from: "monthly", to: "annual", outcome: "changed" },
      ],
      ["gogopass_upsell_dismissed", { surface: "quest_award" }],
    ];
    for (const [event, props] of cases) {
      expect(
        projectEventPayload(event, { ...props, amount_satang: 4900 }, { side: "client" }),
        event,
      ).toEqual(props);
    }
  });

  it("refuses a client-side emit of a planned event", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(
      projectEventPayload("gogopass_precancel_choice", { choice: "keep" }, { side: "client" }),
    ).toBeNull();
    warn.mockRestore();
  });
});
