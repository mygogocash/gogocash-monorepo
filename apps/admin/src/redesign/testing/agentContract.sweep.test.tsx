// @vitest-environment happy-dom
/**
 * The agent-contract sweep (#5708, S19): every built admin redesign page,
 * rendered as the mock admin serves it with every piece on, keeps the agent
 * contract (exactly one h1, one main landmark, every control named, no
 * positive tabindex) and passes axe-core.
 *
 * A page is judged on its loaded state: every read answers as the signed-in
 * Super Admin, and a read the mock refuses or fails fails the page unless it
 * is listed in `KNOWN_UNSERVED` with its cause.
 *
 * axe runs its default rules on every page, less the few a test DOM cannot
 * judge (`AXE_NOT_JUDGED`). A contract rule (`AXE_CONTRACT_RULES`) has no
 * exceptions, and an element axe cannot settle under one counts as a breach.
 * Any other rule a page breaks today is a known gap listed below with the
 * element, why it happens and where the fix belongs; a new breach fails, and
 * a gap that no longer happens fails until its line is removed, so both lists
 * only shrink.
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
vi.mock("@/lib/inProcessMockApi", async (importOriginal) =>
  (await import("./sweepMocks")).inProcessMockApiAsSession(importOriginal),
);

import {
  AXE_CONTRACT_RULES,
  agentContractFindings,
  axeViolations,
  type AxeViolation,
} from "./agentContract";
import { BUILT_PAGES, type BuiltPage } from "./builtPages";
import { renderBuiltPage } from "./renderBuiltPage";
import {
  SWEEP_SESSION_ROLE,
  sweepMockAnswers,
  sweepMockOverride,
} from "./sweepMocks";

/**
 * A read the admin mock does not serve yet, so its page draws an error block
 * where the loaded part belongs. The sweep cannot judge that part until the
 * mock serves the read; a new failed read fails, and one the mock now serves
 * fails until its line is removed, so the list only shrinks.
 */
type KnownUnserved = {
  address: string;
  /** The method and path with no query, as `GET admin/partner-lists`. */
  request: string;
  status: number;
  why: string;
};

const BRAND_LIST_WHY =
  'the mock serves no canonical brand list (`GET /brand`, BrandController.list), so the page draws "Could not load" where its brands belong';

const KNOWN_UNSERVED: readonly KnownUnserved[] = [
  {
    address: "/brands/o1",
    request: "GET admin/programme-rules/offer/o1",
    status: 404,
    why: "the mock answers only the programme-rules report, not one programme's rules (mockProgrammeRules.ts pins that), so the Rules section draws its error",
  },
  {
    address: "/brands/brand/665f0c0ffee00000000b1001/TH",
    request: "GET brand/665f0c0ffee00000000b1001",
    status: 404,
    why: 'the mock serves no canonical brand read (`GET /brand/:id`), so "Could not check whether Shopee is switched off" shows in place of the switch',
  },
  {
    address: "/brands/grouping",
    request: "GET brand",
    status: 404,
    why: BRAND_LIST_WHY,
  },
  {
    address: "/brands/grouping",
    request: "GET admin/brand-grouping",
    status: 404,
    why: "the mock serves no recent groupings (`GET /admin/brand-grouping`), so that list draws its error",
  },
  {
    address: "/brands/parents",
    request: "GET brand",
    status: 404,
    why: BRAND_LIST_WHY,
  },
  {
    address: "/brands/parent/2001",
    request: "GET brand",
    status: 404,
    why: `${BRAND_LIST_WHY}; the parent link step for brand 2001 is never drawn`,
  },
  {
    address: "/conversion/untagged",
    request: "GET admin/untagged-orders/weekly",
    status: 404,
    why: "the mock serves no weekly untagged-order report (`GET /admin/untagged-orders/weekly`), whose weeks follow the Bangkok calendar from today",
  },
];

const unservedSeen = new Set<KnownUnserved>();

/**
 * The page did not reach its loaded state: a read the mock refused or failed
 * that no known gap explains, or an answer given for any role but the
 * signed-in Super Admin's (a viewer's answer draws "You don't have
 * permission" in place of the page).
 */
function unservedReads(page: BuiltPage): string[] {
  const lines: string[] = [];
  for (const answer of sweepMockAnswers) {
    if (answer.role !== SWEEP_SESSION_ROLE) {
      lines.push(`mock answered ${answer.request} as ${String(answer.role)}`);
    }
    if (answer.status < 400) continue;
    const known = KNOWN_UNSERVED.find(
      (gap) =>
        gap.address === page.address &&
        gap.request === answer.request &&
        gap.status === answer.status,
    );
    if (known) unservedSeen.add(known);
    else {
      lines.push(
        `mock ${answer.status}: ${answer.request}${
          answer.message ? ` (${answer.message})` : ""
        }`,
      );
    }
  }
  return lines;
}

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
    node: 'aria-label="Sections" data-testid="frame-rail"',
    why: 'the frame draws the tablet rail (md:flex lg:hidden) and the phone dock (md:hidden) as two <nav aria-label="Sections">, and its CSS shows only one at any width; a test DOM has no stylesheet, so both count. The Playwright pass at 390 and 1280 judges it (#5707 dock slice)',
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
  sweepMockOverride.answer = undefined;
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
  for (const { rule, nodes, needsReview } of violations) {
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
      else {
        lines.push(
          `axe ${rule}${needsReview ? " (needs review)" : ""}: ${node.slice(0, 200)}`,
        );
      }
    }
  }
  return lines;
}

describe("every built redesign page keeps the agent contract", () => {
  it.each(BUILT_PAGES)("$address", async (page) => {
    await renderBuiltPage(page);
    // Judged on its loaded state, never on an error block or a refusal.
    expect(unservedReads(page)).toEqual([]);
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

  it("every known unserved read still fails (delete one the mock now serves)", (ctx) => {
    if (pagesSwept !== BUILT_PAGES.length) ctx.skip();
    expect(KNOWN_UNSERVED.filter((gap) => !unservedSeen.has(gap))).toEqual([]);
  });

  it("every known unserved read names a swept address", () => {
    const addresses = new Set(BUILT_PAGES.map((page) => page.address));
    expect(KNOWN_UNSERVED.filter((gap) => !addresses.has(gap.address))).toEqual(
      [],
    );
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

  // The frame rail's region gap is excused by its node, not by the rule: other
  // content outside every landmark still fails (#5728 review, L1).
  it("planted text outside every landmark fails axe region, though the rail's region gap is listed", async () => {
    await renderBuiltPage(reward);
    expect(unexplained(reward, await axeViolations(document))).toEqual([]);

    const outside = document.createElement("p");
    outside.id = "outside";
    outside.textContent = "Loose text outside every landmark";
    document.body.append(outside);

    expect(unexplained(reward, await axeViolations(document))).toEqual([
      expect.stringMatching(/^axe region: <p id="outside">/),
    ]);
  });

  it("every read answers as the signed-in Super Admin, on every in-process path", async () => {
    await renderBuiltPage({
      file: "(admin)/(others-pages)/membership/page.tsx",
      address: "/membership",
    });
    // The tiers, members and summary go through the axios adapter, the counts
    // through ApiClient; without one door they answered as a viewer.
    const requests = sweepMockAnswers.map((answer) => answer.request);
    expect(requests).toEqual(
      expect.arrayContaining([
        "GET admin/membership/tiers",
        "GET admin/membership/users",
        "GET admin/membership/users/summary",
        "GET admin/membership/stats",
        "GET admin/roles",
      ]),
    );
    expect(
      sweepMockAnswers.filter(
        (answer) => answer.role !== SWEEP_SESSION_ROLE || answer.status >= 400,
      ),
    ).toEqual([]);
    expect(screen.queryByText(/don't have permission/i)).toBeNull();
  });

  it("a planted refused read fails the page as not loaded", async () => {
    sweepMockOverride.answer = (input) =>
      input.path.join("/") === "admin/rewards/summary"
        ? { status: 404, body: { message: "Planted: not served" } }
        : undefined;
    await renderBuiltPage(reward);

    expect(unservedReads(reward)).toEqual([
      "mock 404: GET admin/rewards/summary (Planted: not served)",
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
