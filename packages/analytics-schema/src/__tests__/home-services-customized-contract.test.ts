import { describe, expect, it } from "vitest";

import {
  EVENT_METADATA,
  EVENT_ROUTING_POLICY,
  HOME_SERVICES_CUSTOMIZE_ACTIONS,
  projectEventPayload,
  type EventPayloadMap,
} from "../index";

/**
 * `home_services_customized` — "Your services" edit mode on All services
 * (apps/app/src/screens/v2/services). Props are an enum, a fixed registry
 * service id and a small count: never a label, a URL or anything about the
 * member.
 */
const SAMPLES = [
  { action: "add", service_id: "gototrack", count: 7 },
  { action: "remove", service_id: "travel", count: 5 },
  { action: "move", service_id: "shop", count: 6 },
  { action: "reset", count: 6 },
] satisfies EventPayloadMap["home_services_customized"][];

describe("home_services_customized", () => {
  it("is an active, client-owned, PostHog-only product event without PII", () => {
    expect(EVENT_ROUTING_POLICY.home_services_customized).toEqual(["PH"]);
    expect(EVENT_METADATA.home_services_customized).toMatchObject({
      source: "client",
      destinations: ["PH"],
      pii: "none",
      lifecycle: "active",
      consent_purpose: "product_analytics",
      owner: "product",
    });
  });

  it("names every action the client can send", () => {
    expect(HOME_SERVICES_CUSTOMIZE_ACTIONS).toEqual([
      "add",
      "remove",
      "move",
      "reset",
    ]);
    expect(SAMPLES.map((sample) => sample.action)).toEqual([
      ...HOME_SERVICES_CUSTOMIZE_ACTIONS,
    ]);
  });

  it.each(SAMPLES)(
    "projects only action, service_id and count (%o)",
    (sample) => {
      const projected = projectEventPayload(
        "home_services_customized",
        {
          ...sample,
          label: "Travel",
          href: "/category/Travel",
          email: "member@example.com",
          user_id: "65f0000000000000000000aa",
        },
        { side: "client" },
      );
      expect(projected).toEqual(sample);
    },
  );
});
