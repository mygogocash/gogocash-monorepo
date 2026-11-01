import { describe, expect, it } from "vitest";

import {
  attachBodyFromPaste,
  buildNoOfferRow,
  defaultLinkCountry,
  foundProgramLines,
  isSuperAdminRole,
  listSubtitle,
  withoutOfferParam,
} from "./noOfferModel";
import { FIXTURE_AISLE, FIXTURE_FOUND_PROGRAM } from "./noOfferFixtures";

describe("noOfferModel", () => {
  it("buildNoOfferRow maps letter tile, country and shop address", () => {
    const row = buildNoOfferRow(FIXTURE_AISLE);
    expect(row).toMatchObject({
      id: "brand-aisle",
      name: "Aisle",
      letter: "A",
      country: "Thailand",
      shopAddress: "/shop/aisle",
      offerCount: 0,
    });
  });

  it("withoutOfferParam only filters No program yet", () => {
    expect(withoutOfferParam("No program yet")).toBe(true);
    expect(withoutOfferParam("All brands")).toBeUndefined();
  });

  it("isSuperAdminRole accepts both api role spellings", () => {
    expect(isSuperAdminRole("superadmin")).toBe(true);
    expect(isSuperAdminRole("super_admin")).toBe(true);
    expect(isSuperAdminRole("approver")).toBe(false);
    expect(isSuperAdminRole(undefined)).toBe(false);
  });

  it("defaultLinkCountry maps ISO and brand defaults", () => {
    expect(defaultLinkCountry("Singapore")).toBe("Singapore");
    expect(defaultLinkCountry(null, ["TH"])).toBe("Thailand");
    expect(defaultLinkCountry(undefined, [])).toBe("Thailand");
  });

  it("foundProgramLines follows the board fields", () => {
    const lines = foundProgramLines(FIXTURE_FOUND_PROGRAM, "involve");
    expect(lines.map((l) => l.label)).toEqual([
      "Name",
      "Partner",
      "Offer ID",
      "Countries",
      "Approved",
      "Max rate",
    ]);
    expect(lines.find((l) => l.label === "Partner")?.value).toBe(
      "Involve Asia",
    );
    expect(lines.find((l) => l.label === "Max rate")?.value).toBe("5%");
  });

  it("attachBodyFromPaste matches classic Impact vs manual paste", () => {
    expect(
      attachBodyFromPaste({
        partner: "impact",
        trackingLink: " https://pxf.io/x ",
        country: "Thailand",
      }),
    ).toMatchObject({
      source: "impact",
      affiliate_network_id: "impact",
      tracking_link: "https://pxf.io/x",
      countries: ["Thailand"],
    });
    expect(
      attachBodyFromPaste({
        partner: "involve",
        trackingLink: "https://invl.me/x",
        country: "Vietnam",
      }),
    ).toMatchObject({
      source: "manual",
      affiliate_network_id: "involve_asia",
      countries: ["Vietnam"],
    });
  });

  it("listSubtitle names the count", () => {
    expect(listSubtitle(0, "No program yet")).toBe(
      "Every brand already has a program.",
    );
    expect(listSubtitle(2, "No program yet")).toBe(
      "2 brands with no program yet",
    );
    expect(listSubtitle(1, "All brands")).toBe("1 brand");
  });
});
