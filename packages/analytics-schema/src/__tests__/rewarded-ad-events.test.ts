import { describe, expect, it } from "vitest";

import {
  EVENT_METADATA,
  EVENT_ROUTING_POLICY,
  projectEventPayload,
  REWARDED_AD_TRACKING_STATUSES,
  type EventPayloadMap,
} from "../index";

/**
 * Rewarded-ad funnel (#4005): Home's Daily Bonus and the Quest tab's Watch ads
 * card report the same steps from one hook. Every prop is an enum or an int:
 * no member id, permit or grant id, ad unit id, token or contact detail may
 * survive projection.
 */

const SAMPLES = {
  rewarded_ad_card_shown: {
    placement: "daily_bonus",
    source_section: "quest_tasks",
    remaining_today: 3,
    daily_cap: 5,
  },
  rewarded_ad_tapped: { placement: "daily_bonus", source_section: "home" },
  rewarded_ad_loaded: { placement: "daily_bonus", source_section: "home" },
  rewarded_ad_finished: {
    placement: "daily_bonus",
    source_section: "home",
    show_outcome: "rewarded",
  },
  rewarded_ad_outcome: {
    placement: "daily_bonus",
    source_section: "quest_tasks",
    outcome: "points_paid",
  },
} satisfies {
  [K in
    | "rewarded_ad_card_shown"
    | "rewarded_ad_tapped"
    | "rewarded_ad_loaded"
    | "rewarded_ad_finished"
    | "rewarded_ad_outcome"]: EventPayloadMap[K];
};

/** Values a careless call site might spread in. None may reach a vendor. */
const LEAKS = {
  user_id: "65f0000000000000000000aa",
  account_id: "65f0000000000000000000aa",
  email: "member@example.com",
  phone: "+66800000000",
  access_token: "eyJhbGciOiJIUzI1NiJ9.fake.fake",
  permit_id: "permit-1",
  grant_id: "grant-1",
  ad_unit_id: "ca-app-pub-3940256099942544/5224354917",
  totally_undeclared_key: "leaked",
};

const events = Object.keys(SAMPLES) as (keyof typeof SAMPLES)[];

describe("Rewarded-ad funnel analytics", () => {
  it.each(events)("%s is an active, client-owned, PostHog-only product event with no PII", (name) => {
    expect(EVENT_ROUTING_POLICY[name]).toEqual(["PH"]);
    expect(EVENT_METADATA[name]).toMatchObject({
      source: "client",
      destinations: ["PH"],
      pii: "none",
      lifecycle: "active",
      consent_purpose: "product_analytics",
      retention_class: "product",
      idempotency: "none",
    });
    expect(EVENT_METADATA[name].owner).toBeTruthy();
    expect(EVENT_METADATA[name].description).toBeTruthy();
  });

  it.each(events)("%s keeps exactly its declared enum and int props and drops ids, tokens and contact details", (name) => {
    const sample = SAMPLES[name] as Record<string, unknown>;
    const projected = projectEventPayload(name, { ...LEAKS, ...sample }, { side: "client" });

    expect(projected).toEqual(sample);
    for (const value of Object.values(projected ?? {})) {
      expect(["number", "string"]).toContain(typeof value);
      if (typeof value === "number") expect(Number.isInteger(value)).toBe(true);
    }
  });

  it.each(events)(
    "%s carrying an undeclared key > then it is stripped, proving the event has an EVENT_PAYLOAD_KEYS entry",
    (name) => {
      // With no entry the allowlist is null, which means UNCONSTRAINED: the junk
      // key would survive. A retention-only assertion cannot see that.
      const projected = projectEventPayload(
        name,
        { placement: "daily_bonus", source_section: "home", totally_undeclared_key: "leaked" },
        { side: "client" },
      );
      expect(projected).not.toBeNull();
      expect(Object.keys(projected!)).not.toContain("totally_undeclared_key");
      expect(projected).toMatchObject({ placement: "daily_bonus", source_section: "home" });
    },
  );
});

/**
 * iOS tracking answer (#4009): the App Tracking Transparency status before and
 * after the Watch-time ask, sent when a Watch tap starts the ads SDK. It
 * measures the opt-in rate; every ad request stays non-personalised whatever
 * it says.
 */
describe("Rewarded-ad tracking answer analytics (#4009)", () => {
  const sample = {
    status_before: "undetermined",
    status_after: "granted",
  } satisfies EventPayloadMap["rewarded_ad_tracking_answer"];

  it("is an active, client-owned, PostHog-only product event with no PII", () => {
    expect(EVENT_ROUTING_POLICY.rewarded_ad_tracking_answer).toEqual(["PH"]);
    expect(EVENT_METADATA.rewarded_ad_tracking_answer).toMatchObject({
      source: "client",
      destinations: ["PH"],
      pii: "none",
      lifecycle: "active",
      consent_purpose: "product_analytics",
      retention_class: "product",
      idempotency: "none",
    });
    expect(EVENT_METADATA.rewarded_ad_tracking_answer.owner).toBeTruthy();
    expect(EVENT_METADATA.rewarded_ad_tracking_answer.description).toBeTruthy();
  });

  it("tells whoever reads the opt-in rate that it is sent at most once per session and only under analytics consent", () => {
    // The founder's personalised-ads decision (#4954) reads the share of
    // status_after = granted. Members who refuse product analytics never send
    // the event, so the rate covers only members who granted that consent.
    const { description } = EVENT_METADATA.rewarded_ad_tracking_answer;
    expect(description).toMatch(/at most once per app session/);
    expect(description).toMatch(/product analytics consent/);
  });

  it("keeps exactly the two statuses and drops ids, tokens, the advertising id and undeclared keys", () => {
    const projected = projectEventPayload(
      "rewarded_ad_tracking_answer",
      { ...LEAKS, idfa: "E9228286-4C4E-4789-9D95-15827DCB291B", ...sample },
      { side: "client" },
    );
    expect(projected).toEqual(sample);
  });

  it("offers granted, denied and undetermined, the statuses expo-tracking-transparency reports", () => {
    // The module reports iOS "restricted" as denied, so there is no fourth value.
    expect([...REWARDED_AD_TRACKING_STATUSES].sort()).toEqual([
      "denied",
      "granted",
      "undetermined",
    ]);
  });
});
