// @vitest-environment happy-dom
/**
 * The agent-contract sweep (#5708, S19): every built admin redesign page,
 * rendered as the mock admin serves it with every piece on, keeps the agent
 * contract (exactly one h1, one main landmark, every control named, no
 * positive tabindex) and passes axe-core.
 *
 * axe runs its default rules on every page, less the few a test DOM cannot
 * judge (`AXE_NOT_JUDGED`). A contract rule (`AXE_CONTRACT_RULES`) has no
 * exceptions. Any other rule a page breaks today is a known gap listed below
 * with the element, why it happens and where the fix belongs; a new breach
 * fails, and a gap that no longer happens fails until its line is removed,
 * so the list only shrinks.
 */
import { cleanup, screen } from "@testing-library/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "next/navigation",
  async () => (await import("./sweepMocks")).navigationMock,
);
vi.mock(
  "next-auth/react",
  async () => (await import("./sweepMocks")).nextAuthMock,
);
vi.mock("@/lib/mockApiCore", async (importOriginal) =>
  (await import("./sweepMocks")).mockApiAsSessionRole(importOriginal),
);

import {
  AXE_CONTRACT_RULES,
  agentContractFindings,
  axeViolations,
  type AxeViolation,
} from "./agentContract";
import { BUILT_PAGES, type BuiltPage } from "./builtPages";
import { renderBuiltPage } from "./renderBuiltPage";

type KnownGap = {
  rule: string;
  /** The one page it happens on; unset for every page in the frame. */
  address?: string;
  /** Text of the breaking element's HTML that identifies it. */
  node: string;
  why: string;
};

const KNOWN_GAPS: readonly KnownGap[] = [
  {
    rule: "region",
    node: 'aria-label="GoGoCash admin home"',
    why: 'the frame rail\'s home link sits outside every landmark until #5705 S6 puts the rail inside <nav aria-label="Sections">',
  },
  {
    rule: "landmark-unique",
    address: "/brands",
    node: 'aria-label="Brands pages"',
    why: "the frame's section menu and the kit DataTable's page links both name their nav \"<name> pages\" (frame/FrameSectionMenu.tsx, ui/DataTable.tsx)",
  },
  {
    rule: "landmark-unique",
    address: "/conversion",
    node: 'aria-label="Conversions pages"',
    why: "the frame's section menu and the kit DataTable's page links both name their nav \"<name> pages\" (frame/FrameSectionMenu.tsx, ui/DataTable.tsx)",
  },
  {
    rule: "heading-order",
    address: "/brands/pending/o38",
    node: ">From the partner</h3>",
    why: "the kit KeyValueList titles its card with an h3, and this page has no h2 above it",
  },
  {
    rule: "heading-order",
    address: "/profile",
    node: ">Account</h3>",
    why: "the kit KeyValueList titles its card with an h3, and this page has no h2 above it",
  },
  {
    rule: "empty-table-header",
    address: "/catalog",
    node: '<th role="columnheader" scope="col" class="min-w-0 font-medium text-left"></th>',
    why: "a DataTable column whose header is empty (the row action column)",
  },
  {
    rule: "empty-table-header",
    address: "/legal",
    node: '<th role="columnheader" scope="col" class="min-w-0 font-medium text-left"></th>',
    why: "a DataTable column whose header is empty (the row action column)",
  },
  {
    rule: "definition-list",
    address: "/withdraw/u1",
    node: '<dl class="m-0 flex min-h-0 flex-col gap-0.5">',
    why: "the member hub's card rows hold their Copy button inside the dl's row group, beside dt and dd (member/MemberHub.tsx Rows)",
  },
];

const gapsSeen = new Set<KnownGap>();
let pagesSwept = 0;

afterEach(() => {
  cleanup();
});

afterAll(() => {
  vi.unstubAllEnvs();
});

/** The axe breaches on the page that no known gap explains. */
function unexplained(
  page: BuiltPage,
  violations: readonly AxeViolation[],
): string[] {
  const lines: string[] = [];
  for (const { rule, nodes } of violations) {
    for (const node of nodes) {
      const gap = AXE_CONTRACT_RULES.has(rule)
        ? undefined
        : KNOWN_GAPS.find(
            (known) =>
              known.rule === rule &&
              (known.address === undefined || known.address === page.address) &&
              node.includes(known.node),
          );
      if (gap) gapsSeen.add(gap);
      else lines.push(`axe ${rule}: ${node.slice(0, 200)}`);
    }
  }
  return lines;
}

describe("every built redesign page keeps the agent contract", () => {
  it.each(BUILT_PAGES)("$address", async (page) => {
    await renderBuiltPage(page);
    expect(agentContractFindings(document.body)).toEqual([]);
    expect(unexplained(page, await axeViolations(document))).toEqual([]);
    pagesSwept += 1;
  });

  it("no known gap excuses a contract rule", () => {
    expect(
      KNOWN_GAPS.filter((gap) => AXE_CONTRACT_RULES.has(gap.rule)),
    ).toEqual([]);
  });

  it("every known gap still happens (delete a fixed one from KNOWN_GAPS)", (ctx) => {
    // Only meaningful after the whole sweep ran, not under a `-t` filter.
    if (pagesSwept !== BUILT_PAGES.length) ctx.skip();
    expect(KNOWN_GAPS.filter((gap) => !gapsSeen.has(gap))).toEqual([]);
  });
});

describe("the sweep catches a breach on a real page", () => {
  const reward: BuiltPage = {
    file: "(admin)/(others-pages)/reward/page.tsx",
    address: "/reward",
  };

  it("a planted unnamed button fails the contract and axe", async () => {
    await renderBuiltPage(reward);
    expect(agentContractFindings(document.body)).toEqual([]);

    const planted = document.createElement("button");
    planted.type = "button";
    planted.id = "planted";
    planted.innerHTML = '<svg aria-hidden="true"></svg>';
    screen.getByRole("main").append(planted);

    expect(agentContractFindings(document.body)).toEqual([
      expect.stringMatching(
        /^named-controls: button has no accessible name: <button type="button" id="planted">/,
      ),
    ]);
    expect(unexplained(reward, await axeViolations(document))).toEqual([
      expect.stringMatching(
        /^axe button-name: <button type="button" id="planted">/,
      ),
    ]);
  });

  it("a second h1 and a positive tabindex fail the contract", async () => {
    await renderBuiltPage(reward);
    const main = screen.getByRole("main");
    const heading = document.createElement("h1");
    heading.textContent = "Planted";
    main.append(heading);
    const link = document.createElement("a");
    link.href = "/reward";
    link.tabIndex = 3;
    link.textContent = "Jump";
    main.append(link);

    expect(agentContractFindings(document.body)).toEqual([
      'one-h1: expected exactly one h1, found 2 ("Rewards and compensation", "Planted")',
      expect.stringMatching(/^no-positive-tabindex: tabindex="3"/),
    ]);
  });
});
