import { describe, expect, it } from "vitest";
import {
  EVENT_METADATA,
  EVENT_ROUTING_POLICY,
  type EventName,
} from "../index";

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
});
