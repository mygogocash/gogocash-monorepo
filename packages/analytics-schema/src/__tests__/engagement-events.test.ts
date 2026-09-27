import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BRAND_DETAIL_SOURCE_SECTIONS,
  EVENT_METADATA,
  EVENT_ROUTING_POLICY,
  FORBIDDEN_PII_KEYS,
  POINTS_GRANTED_SOURCES,
  projectEventPayload,
  type EventName,
  type EventPayloadMap,
} from "../index";

/**
 * v2 Home engagement analytics (docs/superpowers/plans/2026-09-27-v2-engagement.md,
 * slice S01): Daily Rewards, More from GoGoCash, Flash Sale, Floating widget.
 *
 * Every prop is an enum, an int, or an opaque server id. Coupon codes, URLs,
 * admin copy (titles, labels, subtitles) and brand names must never survive
 * projection.
 */

type ClientEngagementEvent =
  | "daily_reward_viewed"
  | "daily_reward_claim_tapped"
  | "daily_reward_boost_tapped"
  | "daily_reward_coupon_use_tapped"
  | "home_rail_viewed"
  | "home_feed_item_clicked"
  | "home_feed_end_reached"
  | "flash_sale_viewed"
  | "flash_sale_item_clicked"
  | "floating_widget_viewed"
  | "floating_widget_clicked"
  | "floating_widget_dismissed";

const CLIENT_SAMPLES = {
  daily_reward_viewed: { state: "claimed", cycle_day: 3 },
  daily_reward_claim_tapped: { cycle_day: 3 },
  daily_reward_boost_tapped: { cycle_day: 3 },
  daily_reward_coupon_use_tapped: {},
  home_rail_viewed: {
    rail_id: "more_from_gogocash",
    rail_type: "feed",
    rail_position: 5,
    item_count: 20,
  },
  home_feed_item_clicked: { item_kind: "deal", position: 4, page_index: 0 },
  home_feed_end_reached: { items_seen: 60, pages: 3, reason: "cap" },
  flash_sale_viewed: { campaign_id: "66f5a1b2c3d4e5f6a7b8c9d0", status: "live" },
  flash_sale_item_clicked: {
    campaign_id: "66f5a1b2c3d4e5f6a7b8c9d0",
    item_kind: "coupon",
    position: 2,
  },
  floating_widget_viewed: { widget_id: "widget_01" },
  floating_widget_clicked: {
    widget_id: "widget_01",
    destination_kind: "external",
  },
  floating_widget_dismissed: { widget_id: "widget_01" },
} satisfies { [K in ClientEngagementEvent]: EventPayloadMap[K] };

type ServerEngagementEvent =
  | "withdraw_fee_coupon_issued"
  | "streak_continued"
  | "streak_broken";

const SERVER_SAMPLES = {
  withdraw_fee_coupon_issued: {
    source: "daily_checkin",
    discount_mode: "waive",
  },
  streak_continued: { streak_length: 4, streak_type: "daily_checkin" },
  streak_broken: { streak_length: 6, streak_type: "daily_checkin" },
} satisfies { [K in ServerEngagementEvent]: EventPayloadMap[K] };

/** Values a careless call site might spread in. None may reach a vendor. */
const LEAKS = {
  code: "FREEWD-7K3M9QXZ",
  coupon_code: "FREEWD-7K3M9QXZ",
  url: "https://merchant.example/landing?aff=secret",
  destination_url: "https://merchant.example/landing?aff=secret",
  tracking_link: "https://invl.me/aff_m?secret",
  image_url: "https://media.example/widget.webp",
  title: "Admin-authored campaign title",
  subtitle: "Admin-authored promise",
  label: "Admin-authored widget label",
  brand_name: "Shopee",
  user_id: "65f0000000000000000000aa",
  email: "member@example.com",
};

const clientEvents = Object.keys(CLIENT_SAMPLES) as ClientEngagementEvent[];
const serverEvents = Object.keys(SERVER_SAMPLES) as ServerEngagementEvent[];

afterEach(() => {
  vi.restoreAllMocks();
});

describe("v2 Home engagement analytics (S01)", () => {
  describe("client events", () => {
    it.each(clientEvents)(
      "%s is an active, client-owned, PostHog-only product event",
      (name) => {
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
      },
    );

    it.each(clientEvents)(
      "%s projects only its declared enum/int/id props and drops codes, URLs and admin copy",
      (name) => {
        const sample = CLIENT_SAMPLES[name] as Record<string, unknown>;
        const projected = projectEventPayload(
          name,
          { ...LEAKS, ...sample },
          { side: "client" },
        );

        expect(projected).toEqual(sample);
        for (const value of Object.values(projected ?? {})) {
          expect(["number", "string"]).toContain(typeof value);
          if (typeof value === "number") {
            expect(Number.isInteger(value)).toBe(true);
          }
        }
      },
    );

    it("daily_reward_coupon_use_tapped carries no props at all, so the coupon code cannot ride it", () => {
      expect(
        projectEventPayload(
          "daily_reward_coupon_use_tapped",
          { code: "FREEWD-7K3M9QXZ", coupon_code: "FREEWD-7K3M9QXZ" },
          { side: "client" },
        ),
      ).toEqual({});
    });

    it("daily_reward_viewed accepts a guest view without a cycle day", () => {
      const guest = {
        state: "guest",
      } satisfies EventPayloadMap["daily_reward_viewed"];

      expect(
        projectEventPayload("daily_reward_viewed", guest, { side: "client" }),
      ).toEqual({ state: "guest" });
    });
  });

  describe("server events", () => {
    it.each(serverEvents)(
      "%s is an active, server-owned, PostHog-only event",
      (name) => {
        expect(EVENT_ROUTING_POLICY[name]).toEqual(["PH"]);
        expect(EVENT_METADATA[name]).toMatchObject({
          source: "server",
          destinations: ["PH"],
          pii: "none",
          lifecycle: "active",
          consent_purpose: "product_analytics",
        });
      },
    );

    it.each(serverEvents)(
      "%s projects only its declared props on the server",
      (name) => {
        const sample = SERVER_SAMPLES[name] as Record<string, unknown>;
        expect(
          projectEventPayload(name, { ...LEAKS, ...sample }, { side: "server" }),
        ).toEqual(sample);
      },
    );

    it.each(serverEvents)("%s refuses a client-side emit", (name) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      expect(
        projectEventPayload(
          name,
          SERVER_SAMPLES[name] as Record<string, unknown>,
          { side: "client" },
        ),
      ).toBeNull();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('source="server"'),
      );
    });

    it("withdraw_fee_coupon_issued is a money-path event (financial audit retention, insert_id dedupe)", () => {
      expect(EVENT_METADATA.withdraw_fee_coupon_issued).toMatchObject({
        retention_class: "financial_audit",
        idempotency: "insert_id",
        volume_band: "low",
      });
    });

    it("points_granted.source gains daily_checkin without dropping the existing producers' labels", () => {
      expect(POINTS_GRANTED_SOURCES).toContain("daily_checkin");
      expect(POINTS_GRANTED_SOURCES).toContain("conversion_approval");
      expect(POINTS_GRANTED_SOURCES).toContain("admin_grant");

      const boost = {
        points: 15,
        reason: "daily_checkin_boost",
        source: "daily_checkin",
      } satisfies EventPayloadMap["points_granted"];
      expect(
        projectEventPayload("points_granted", boost, { side: "server" }),
      ).toEqual(boost);
    });
  });

  describe("shared vocabulary", () => {
    it("BRAND_DETAIL_SOURCE_SECTIONS gains home_feed and flash_sale, expand-only", () => {
      expect(BRAND_DETAIL_SOURCE_SECTIONS).toEqual([
        "home",
        "explore",
        "search",
        "favorites",
        "xtra",
        "home_feed",
        "flash_sale",
      ]);
      expect(
        projectEventPayload(
          "brand_detail_opened",
          { brand_id: "offer-1", source_section: "flash_sale", journey_id: "j_1" },
          { side: "client" },
        ),
      ).toEqual({
        brand_id: "offer-1",
        source_section: "flash_sale",
        journey_id: "j_1",
      });
    });

    it("the projector strips coupon codes even if a future schema declares the key", () => {
      expect(FORBIDDEN_PII_KEYS.has("code")).toBe(true);
      expect(FORBIDDEN_PII_KEYS.has("coupon_code")).toBe(true);
    });

    it("rejects free text, unknown enum values and code props at compile time", () => {
      const rejected: Array<Partial<Record<EventName, unknown>>> = [
        {
          // @ts-expect-error the coupon code must never ride this event
          daily_reward_coupon_use_tapped: { code: "FREEWD-7K3M9QXZ" } satisfies EventPayloadMap["daily_reward_coupon_use_tapped"],
        },
        {
          // @ts-expect-error guests have no server cycle, so no cycle day
          daily_reward_viewed: { state: "guest", cycle_day: 1 } satisfies EventPayloadMap["daily_reward_viewed"],
        },
        {
          // @ts-expect-error a signed-in view must name the server cycle day
          daily_reward_viewed: { state: "unclaimed" } satisfies EventPayloadMap["daily_reward_viewed"],
        },
        {
          // @ts-expect-error not a feed item kind
          home_feed_item_clicked: { item_kind: "banner", position: 1, page_index: 0 } satisfies EventPayloadMap["home_feed_item_clicked"],
        },
        {
          // @ts-expect-error not an end reason
          home_feed_end_reached: { items_seen: 20, pages: 1, reason: "error" } satisfies EventPayloadMap["home_feed_end_reached"],
        },
        {
          // @ts-expect-error `none` is never viewed
          flash_sale_viewed: { campaign_id: "c1", status: "none" } satisfies EventPayloadMap["flash_sale_viewed"],
        },
        {
          // @ts-expect-error the destination is a kind, never a URL
          floating_widget_clicked: { widget_id: "w1", destination_kind: "https://x.example" } satisfies EventPayloadMap["floating_widget_clicked"],
        },
        {
          // @ts-expect-error admin copy is free text
          floating_widget_viewed: { widget_id: "w1", label: "Admin label" } satisfies EventPayloadMap["floating_widget_viewed"],
        },
        {
          // @ts-expect-error not a streak type
          streak_continued: { streak_length: 2, streak_type: "login" } satisfies EventPayloadMap["streak_continued"],
        },
        {
          // @ts-expect-error not a points source
          points_granted: { points: 5, source: "free_text" } satisfies EventPayloadMap["points_granted"],
        },
        {
          // @ts-expect-error not a coupon source
          withdraw_fee_coupon_issued: { source: "admin", discount_mode: "waive" } satisfies EventPayloadMap["withdraw_fee_coupon_issued"],
        },
      ];

      expect(rejected).toHaveLength(11);
    });
  });
});
