import { describe, expect, it } from "vitest";

import { projectEventPayload } from "../project";

/*
 * A conversion that orphans is a member who shopped and earned nothing, and a
 * commission GoGoCash cannot reconcile. Between 29 July and 3 August 2026, 362
 * accumulated and nobody was told: `conversion_orphaned` fired correctly from
 * day one — 34 times on the first day — into an event with no insight, no
 * dashboard tile and no alert.
 *
 * An alert is necessary but not sufficient. The payload allowlist was
 * `["network", "reason"]`, so a page reading "orphans are elevated" could not
 * say WHICH merchant or HOW MUCH money — the first two questions anyone asks.
 * `projectEventPayload` filters by key, so a property missing from the
 * allowlist is dropped at the wire no matter what the emitter passes.
 *
 * Asserted through the projector rather than the allowlist constant so these
 * pin the emitted payload, not an implementation detail.
 */
describe("conversion_orphaned triage payload", () => {
  const project = (props: Record<string, unknown>) =>
    projectEventPayload("conversion_orphaned", props, { side: "server" });

  const orphan = {
    network: "involve",
    reason: "unresolvable_aff_sub",
    offer_id: 4648,
    merchant_id: 103494,
    amount_band: "500_1000",
  };

  /*
   * offer_id + merchant_id rather than brand_id: the ingest service resolves
   * those two from the postback and never has the catalogue's Mongo _id, so
   * allowing brand_id here would permit a field no emitter can populate.
   */
  it("carries the merchant, so an alert can name who is affected", () => {
    const projected = project(orphan);
    expect(projected?.offer_id).toBe(4648);
    expect(projected?.merchant_id).toBe(103494);
  });

  it("carries the money, so an alert can size the loss", () => {
    expect(project(orphan)?.amount_band).toBe("500_1000");
  });

  it("keeps the fields it already had", () => {
    const projected = project(orphan);
    expect(projected?.network).toBe("involve");
    expect(projected?.reason).toBe("unresolvable_aff_sub");
  });

  /*
   * Orphans are emitted under a shared system distinct id, never the member's —
   * they are unattributable by definition, and binding one to a person would be
   * both a lie and a way to inflate person counts. So the payload must not
   * carry a member identifier, and the amount stays a bucket rather than a
   * exact figure.
   */
  it("drops any member identifier — an orphan is unattributable by definition", () => {
    const projected = project({
      ...orphan,
      user_id: "6946b2a7e1e210338c1d2b28",
      aff_sub1: "user_id:6946b2a7e1e210338c1d2b28",
      email: "member@example.com",
    });

    expect(projected).not.toHaveProperty("user_id");
    expect(projected).not.toHaveProperty("aff_sub1");
    expect(projected).not.toHaveProperty("email");
  });

  it("drops a raw amount, keeping only the band", () => {
    const projected = project({ ...orphan, payout: 812.5, amount: 812.5 });

    expect(projected).not.toHaveProperty("payout");
    expect(projected).not.toHaveProperty("amount");
    expect(projected?.amount_band).toBe("500_1000");
  });
});
