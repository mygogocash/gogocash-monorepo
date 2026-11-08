// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { HEADING_OVERRIDES, titleFindings } from "./pageTitles";

/** A page with this tab title and this h1 inside its main landmark. */
function page(title: string, heading: string | null): Document {
  const doc = document.implementation.createHTMLDocument();
  doc.title = title;
  if (heading !== null) {
    const main = doc.createElement("main");
    const h1 = doc.createElement("h1");
    h1.textContent = heading;
    main.append(h1);
    doc.body.append(main);
  }
  return doc;
}

/**
 * The checker the agent-contract sweep runs on every built page (#5705 P1-8,
 * P2-12). Each rule it enforces fails here when broken, so a checker that
 * stopped looking would not pass the sweep silently (#5705 review round 1, L3).
 */
describe("titleFindings", () => {
  it("given the title is the heading > then nothing to report", () => {
    expect(
      titleFindings(
        "/withdraw",
        page("Withdraw requests | GoGoCash Admin", "Withdraw requests"),
      ),
    ).toEqual([]);
  });

  it("given the title adds a record after the heading > then nothing to report", () => {
    expect(
      titleFindings(
        "/withdraw?view=pending",
        page("Pending · Withdraw requests | GoGoCash Admin", "Pending"),
      ),
    ).toEqual([]);
  });

  it("given a title that names another page > then it says so", () => {
    expect(
      titleFindings(
        "/withdraw?view=pending",
        page("Withdraw requests | GoGoCash Admin", "Pending"),
      ),
    ).toEqual([
      'title "Withdraw requests | GoGoCash Admin" does not start with the heading "Pending"',
    ]);
  });

  it("given a title that only shares the heading's first word > then it says so", () => {
    expect(
      titleFindings(
        "/withdraw?view=pending",
        page("Pending items | GoGoCash Admin", "Pending"),
      ),
    ).toEqual([
      'title "Pending items | GoGoCash Admin" does not start with the heading "Pending"',
    ]);
  });

  it("given a title without the admin's name > then it says so", () => {
    expect(
      titleFindings("/withdraw?view=pending", page("Pending", "Pending")),
    ).toEqual(
      expect.arrayContaining([
        'title "Pending" does not end with " | GoGoCash Admin"',
      ]),
    );
  });

  it("given a menu page headed in other words than its menu label > then it names the label", () => {
    expect(
      titleFindings(
        "/withdraw",
        page("Withdrawal requests | GoGoCash Admin", "Withdrawal requests"),
      ),
    ).toEqual([
      'heading "Withdrawal requests" differs from the menu label "Withdraw requests"',
    ]);
  });

  it("given a page the board names in longer words > then its override is the label", () => {
    expect(HEADING_OVERRIDES["/reward"]).toBe("Rewards and compensation");
    expect(
      titleFindings(
        "/reward",
        page(
          "Rewards and compensation | GoGoCash Admin",
          "Rewards and compensation",
        ),
      ),
    ).toEqual([]);
    expect(
      titleFindings("/reward", page("Rewards | GoGoCash Admin", "Rewards")),
    ).toEqual([
      'heading "Rewards" differs from the menu label "Rewards and compensation"',
    ]);
  });

  it("given a page with no h1 > then it cannot judge the title", () => {
    expect(
      titleFindings(
        "/withdraw",
        page("Withdraw requests | GoGoCash Admin", null),
      ),
    ).toEqual(["no heading to judge the title against"]);
  });
});
