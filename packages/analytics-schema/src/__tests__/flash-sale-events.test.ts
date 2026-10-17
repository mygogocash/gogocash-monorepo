import { describe, expect, it } from "vitest";

import {
  EVENT_METADATA,
  EVENT_ROUTING_POLICY,
  projectEventPayload,
  type EventPayloadMap,
} from "../index";

/**
 * Flash Sale analytics for the design mix's Home bar and `/flash-sale` page
 * (ported from gogocash-v2's engagement-events contract). Every prop is an
 * enum, an int, or an opaque server id: coupon codes, URLs, admin copy and
 * brand names must never survive projection.
 */

const SAMPLES = {
  flash_sale_viewed: { campaign_id: "66f5a1b2c3d4e5f6a7b8c9d0", status: "live" },
  flash_sale_item_clicked: {
    campaign_id: "66f5a1b2c3d4e5f6a7b8c9d0",
    item_kind: "coupon",
    position: 2,
  },
} satisfies {
  [K in "flash_sale_viewed" | "flash_sale_item_clicked"]: EventPayloadMap[K];
};

/** Values a careless call site might spread in. None may reach a vendor. */
const LEAKS = {
  code: "FLASH-7K3M9QXZ",
  coupon_code: "FLASH-7K3M9QXZ",
  url: "https://merchant.example/landing?aff=secret",
  destination_url: "https://merchant.example/landing?aff=secret",
  tracking_link: "https://invl.me/aff_m?secret",
  image_url: "https://media.example/banner.webp",
  title: "Admin-authored campaign title",
  brand_name: "Shopee",
  user_id: "65f0000000000000000000aa",
  email: "member@example.com",
};

const events = Object.keys(SAMPLES) as (keyof typeof SAMPLES)[];

describe("Flash Sale analytics", () => {
  it.each(events)("%s is an active, client-owned, PostHog-only product event", (name) => {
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

  it.each(events)(
    "%s projects only its declared enum/int/id props and drops codes, URLs and admin copy",
    (name) => {
      const sample = SAMPLES[name] as Record<string, unknown>;
      const projected = projectEventPayload(name, { ...LEAKS, ...sample }, { side: "client" });

      expect(projected).toEqual(sample);
      for (const value of Object.values(projected ?? {})) {
        expect(["number", "string"]).toContain(typeof value);
        if (typeof value === "number") expect(Number.isInteger(value)).toBe(true);
      }
    },
  );
});
