// @vitest-environment happy-dom
/**
 * The agent contract's own checks (#5708, S19), on small pages built for each
 * rule: a page that keeps the contract passes, and each breach is caught, by
 * the contract's four rules and by axe-core. The sweep over every built page
 * is `agentContract.sweep.test.tsx`.
 */
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";

import {
  AXE_CONTRACT_RULES,
  AXE_NOT_JUDGED,
  agentContractFindings,
  axeViolations,
} from "./agentContract";

/** A page that keeps the contract: one h1, one main, every control named. */
const CLEAN = `
  <nav aria-label="Sections"><a href="/dashboard">Home</a></nav>
  <main>
    <h1>Rewards</h1>
    <h2>Give a reward</h2>
    <label for="member">Member</label><input id="member" />
    <select aria-label="Type"><option>Prize</option></select>
    <button type="button"><svg aria-hidden="true"></svg>Give</button>
    <button type="button" aria-label="Close"><svg aria-hidden="true"></svg></button>
    <span id="refresh-label">Refresh</span>
    <button type="button" aria-labelledby="refresh-label"></button>
    <div role="switch" aria-checked="false" tabindex="0" aria-label="Paused"></div>
    <a href="/reward?page=2">Next page</a>
    <div tabindex="-1">Notice</div>
    <div tabindex="0" role="region" aria-label="Rewards table">Rows</div>
    <div aria-hidden="true"><button type="button" tabindex="-1"></button></div>
  </main>
`;

function page(html: string): HTMLElement {
  // Every redesigned page titles its tab from its H1 (useDocumentTitle).
  document.title = "Rewards | GoGoCash Admin";
  document.body.innerHTML = html;
  return document.body;
}

afterEach(() => {
  document.body.innerHTML = "";
  document.title = "";
});

describe("agentContractFindings", () => {
  it("given a page that keeps the contract > then finds nothing", () => {
    expect(agentContractFindings(page(CLEAN))).toEqual([]);
  });

  it("given a planted unnamed button > then names it as a breach", () => {
    const body = page(CLEAN);
    const planted = document.createElement("button");
    planted.type = "button";
    planted.innerHTML = '<svg aria-hidden="true"></svg>';
    body.querySelector("main")?.append(planted);
    expect(agentContractFindings(body)).toEqual([
      expect.stringMatching(/^named-controls: button has no accessible name/),
    ]);
  });

  it.each([
    [
      "a link with only an icon",
      '<a href="/x"><svg aria-hidden="true"></svg></a>',
    ],
    ["a text field with no label", '<input type="text" />'],
    ["a picker with no label", "<select><option>Prize</option></select>"],
    ["a checkbox with no label", '<input type="checkbox" />'],
    [
      "a switch with no name",
      '<div role="switch" aria-checked="true" tabindex="0"></div>',
    ],
    [
      "a tab with no name",
      '<div role="tablist" aria-label="Views"><button role="tab"></button></div>',
    ],
    [
      "a label that points nowhere",
      '<button type="button" aria-labelledby="nothing"></button>',
    ],
  ])("given %s > then it is a breach", (_what, html) => {
    const body = page(CLEAN.replace("</main>", `${html}</main>`));
    const findings = agentContractFindings(body);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatch(/^named-controls: /);
  });

  it("given no h1 > then a breach", () => {
    const body = page(CLEAN.replace("<h1>Rewards</h1>", ""));
    expect(agentContractFindings(body)).toEqual([
      "one-h1: expected exactly one h1, found 0",
    ]);
  });

  it("given a second h1 > then a breach that names both", () => {
    const body = page(CLEAN.replace("<h2>Give a reward</h2>", "<h1>Give</h1>"));
    expect(agentContractFindings(body)).toEqual([
      'one-h1: expected exactly one h1, found 2 ("Rewards", "Give")',
    ]);
  });

  it("given an h1 hidden from the accessibility tree > then it does not count", () => {
    const body = page(
      CLEAN.replace("<h1>Rewards</h1>", '<h1 aria-hidden="true">Rewards</h1>'),
    );
    expect(agentContractFindings(body)).toEqual([
      "one-h1: expected exactly one h1, found 0",
    ]);
  });

  it("given no main landmark > then a breach", () => {
    const body = page(
      CLEAN.replace("<main>", "<div>").replace("</main>", "</div>"),
    );
    expect(agentContractFindings(body)).toEqual([
      "one-main: expected exactly one main landmark, found 0",
    ]);
  });

  it("given a second main landmark > then a breach", () => {
    const body = page(`${CLEAN}<div role="main">Other</div>`);
    expect(agentContractFindings(body)).toEqual([
      "one-main: expected exactly one main landmark, found 2",
    ]);
  });

  it("given a positive tabindex > then a breach; 0 and -1 are fine", () => {
    const body = page(
      CLEAN.replace("</main>", '<a href="/y" tabindex="2">Jump</a></main>'),
    );
    expect(agentContractFindings(body)).toEqual([
      expect.stringMatching(/^no-positive-tabindex: tabindex="2" on <a /),
    ]);
  });
});

describe("axeViolations", () => {
  it("given a page that keeps the contract > then axe finds nothing", async () => {
    page(CLEAN);
    expect(await axeViolations(document)).toEqual([]);
  });

  // #5705 review round 1, L4: pages title themselves now, so axe judges it.
  it("given a page with no tab title > then axe reports document-title", async () => {
    page(CLEAN);
    document.title = "";
    expect(
      (await axeViolations(document)).map((violation) => violation.rule),
    ).toEqual(["document-title"]);
  });

  it("given a planted unnamed button > then axe reports button-name on it", async () => {
    page(
      CLEAN.replace(
        "</main>",
        '<button type="button" id="planted"><svg aria-hidden="true"></svg></button></main>',
      ),
    );
    expect(await axeViolations(document)).toEqual([
      {
        rule: "button-name",
        nodes: [expect.stringContaining('id="planted"')],
      },
    ]);
  });

  it("given a positive tabindex > then axe reports tabindex", async () => {
    page(CLEAN.replace("</main>", '<a href="/y" tabindex="2">Jump</a></main>'));
    expect((await axeViolations(document)).map((v) => v.rule)).toEqual([
      "tabindex",
    ]);
  });

  // axe marks some breaches "incomplete" (needs review) rather than failed. A
  // contract rule has no exceptions, so one it cannot settle is a breach too:
  // an aria-label on a div with no role is never read out, to an agent or a
  // screen reader (#5728 review, L2).
  it("given a contract rule axe cannot settle (aria-label on a role-less div) > then a breach to review", async () => {
    page(
      CLEAN.replace(
        "</main>",
        '<div id="planted" aria-label="0 brands"><span>0 brands</span></div></main>',
      ),
    );
    expect(await axeViolations(document)).toEqual([
      {
        rule: "aria-prohibited-attr",
        nodes: [expect.stringContaining('id="planted"')],
        needsReview: true,
      },
    ]);
  });

  it("given an unsettled rule outside the contract (video captions) > then not a breach", async () => {
    page(CLEAN.replace("</main>", '<video src="clip.mp4"></video></main>'));
    const results = await axe.run(document, { resultTypes: ["incomplete"] });
    expect(results.incomplete.map((result) => result.id)).toContain(
      "video-caption",
    );
    expect(await axeViolations(document)).toEqual([]);
  });

  it("every contract rule and every rule it switches off is a real axe rule", () => {
    const known = new Set(axe.getRules().map((rule) => rule.ruleId));
    const unknown = [
      ...AXE_CONTRACT_RULES,
      ...Object.keys(AXE_NOT_JUDGED),
    ].filter((rule) => !known.has(rule));
    expect(unknown).toEqual([]);
  });

  it("switches off no contract rule", () => {
    expect(
      Object.keys(AXE_NOT_JUDGED).filter((rule) =>
        AXE_CONTRACT_RULES.has(rule),
      ),
    ).toEqual([]);
  });
});
