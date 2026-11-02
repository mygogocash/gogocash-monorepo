import { describe, expect, it } from "vitest";

import { FIXTURE_TRACKING_LINKS } from "./trackingLinksFixtures";
import {
  buildTrackingLinkListRow,
  linkedRecordsHref,
} from "./trackingLinksModel";

describe("tracking links model", () => {
  it("builds the list row with partner words and dates", () => {
    const row = buildTrackingLinkListRow(FIXTURE_TRACKING_LINKS[0]!);
    expect(row.email).toBe("alice@example.com");
    expect(row.shop).toBe("Banana IT TH - CPS");
    expect(row.partner).toBe("Involve");
    expect(row.clicks).toBe(12);
    expect(row.madeLine).toMatch(/\d{2}\/\d{2}\/\d{4}/);
    expect(row.lastUsedLine).toMatch(/\d{2}\/\d{2}\/\d{4}/);
  });

  it("says Not used yet when there is no last click", () => {
    const row = buildTrackingLinkListRow(FIXTURE_TRACKING_LINKS[2]!);
    expect(row.lastUsedLine).toBe("Not used yet");
    expect(row.partner).toBe("Involve Xtra (tap)");
  });

  it("builds Find linked records to ops-search with the User ID", () => {
    expect(linkedRecordsHref("68bf99fed9667685c1637608")).toBe(
      "/ops-search?q=68bf99fed9667685c1637608",
    );
  });
});
