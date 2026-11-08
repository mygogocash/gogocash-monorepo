// @vitest-environment happy-dom
/**
 * The agent-contract sweep (#5708, S19): every built admin redesign page,
 * rendered as the mock admin serves it with every piece on, keeps the agent
 * contract (exactly one h1, one main landmark, every control named, no
 * positive tabindex) and passes axe-core.
 *
 * A page is judged on its loaded state: every read answers as the signed-in
 * Super Admin, and a read the mock refuses or fails fails the page unless the
 * page's width-harness entry declares it in `mockGaps` (a read the mock has
 * no endpoint for) and the mock answers it 404.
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
import { BUILT_PAGES, drawnHeading, type BuiltPage } from "./builtPages";
import { titleFindings } from "./pageTitles";
import { renderBuiltPage } from "./renderBuiltPage";
import {
  SWEEP_SESSION_ROLE,
  sweepMockAnswers,
  sweepMockOverride,
} from "./sweepMocks";

/**
 * The status the mock answers a read it has no endpoint for. A declared mock
 * gap (`mockGaps` in e2e/width-harness/routes.ts) excuses only that answer: a
 * listed read that turns into a 403 or a 500 fails, since its reason no
 * longer holds (#5728 review round 2, L1).
 */
const MOCK_GAP_STATUS = 404;

/** `address request` for each declared gap the sweep saw fail as declared. */
const gapsSeenFailing = new Set<string>();

/**
 * The page did not reach its loaded state: a read the mock refused or failed
 * that the page's declared mock gaps do not explain, or an answer given for
 * any role but the signed-in Super Admin's (a viewer's answer draws "You
 * don't have permission" in place of the page).
 */
function unservedReads(page: BuiltPage): string[] {
  const lines: string[] = [];
  for (const answer of sweepMockAnswers) {
    if (answer.role !== SWEEP_SESSION_ROLE) {
      lines.push(`mock answered ${answer.request} as ${String(answer.role)}`);
    }
    if (answer.status < 400) continue;
    if (
      answer.status === MOCK_GAP_STATUS &&
      page.mockGaps.includes(answer.request)
    ) {
      gapsSeenFailing.add(`${page.address} ${answer.request}`);
    } else {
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
    rule: "landmark-unique",
    node: 'aria-label="Sections" data-testid="frame-pane-rail"',
    why: 'the frame draws the desktop rail (lg:flex, #5705 S6), the tablet rail (md:flex lg:hidden) and the phone dock (md:hidden) as three <nav aria-label="Sections">, and its CSS shows only one at any width; a test DOM has no stylesheet, so all three count. The Playwright pass at 390 and 1280 judges it (#5707 dock slice)',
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
    rule: "empty-table-header",
    address: "/conversion/untagged",
    node: '<th role="columnheader" scope="col" class="min-w-0 font-medium text-left"></th>',
    why: "a DataTable column whose header is empty (the greyed Open brand column), drawn since the mock answers the weekly report (#5705)",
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
    // #5705 P1-8 and P2-12: the tab title and the menu's own word.
    expect(titleFindings(page.address, document)).toEqual([]);
    // The width harness waits for this h1; a drifted entry fails every width
    // there, outside CI, so it fails here (#5705 review round 1, M3).
    if (page.heading !== null) {
      expect(drawnHeading(page, document)).toBe(page.heading);
    }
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

  // Whether the mock still refuses each gap is pinned in CI for every entry
  // (adminDesignMix.harnessRoutes.test.ts). This adds that the page still
  // makes the read on load. A page where the harness opens a side panel may
  // declare that panel's read, which the sweep never opens.
  it("every declared mock gap still fails on its page (drop the ones the page no longer reads)", (ctx) => {
    if (pagesSwept !== BUILT_PAGES.length) ctx.skip();
    const stale = BUILT_PAGES.filter((page) => !page.opensPanel).flatMap(
      (page) =>
        page.mockGaps
          .filter((gap) => !gapsSeenFailing.has(`${page.address} ${gap}`))
          .map((gap) => `${page.address}: ${gap}`),
    );
    expect(stale).toEqual([]);
  });
});

describe("the sweep catches a breach on a real page", () => {
  const reward: BuiltPage = {
    file: "(admin)/(others-pages)/reward/page.tsx",
    address: "/reward",
    mockGaps: [],
    opensPanel: false,
    heading: "Rewards and compensation",
    outsideFrame: false,
  };

  it("a harness heading that no longer matches the page's h1 fails (#5705 review round 1, M3)", async () => {
    await renderBuiltPage(reward);
    expect(drawnHeading(reward, document)).toBe(reward.heading);
    expect(drawnHeading({ ...reward, heading: "Rewards" }, document)).not.toBe(
      "Rewards",
    );
  });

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

  // No region gap is listed since #5705 S6 put the frame rail inside its
  // "Sections" nav, and Skip to content is a skip link axe accepts: content
  // outside every landmark fails (#5728 review, L1).
  it("planted text outside every landmark fails axe region", async () => {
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
      mockGaps: [],
      opensPanel: false,
      heading: "Membership",
      outsideFrame: false,
    });
    // The tiers, members and summary go through the axios adapter, the counts
    // through ApiClient; without one door they answered as a viewer.
    const requests = sweepMockAnswers.map((answer) => answer.request);
    expect(requests).toEqual(
      expect.arrayContaining([
        "GET /admin/membership/tiers",
        "GET /admin/membership/users",
        "GET /admin/membership/users/summary",
        "GET /admin/membership/stats",
        "GET /admin/roles",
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
      "mock 404: GET /admin/rewards/summary (Planted: not served)",
    ]);
  });

  // A declared gap excuses only the mock's 404 for it (#5728 review round 2,
  // L1): the same read answered 500 is a failure the gap does not explain.
  it("a declared mock gap that answers 500 fails the page", async () => {
    const page = BUILT_PAGES.find(
      (built) => built.address === "/conversion/untagged",
    );
    if (!page) throw new Error("/conversion/untagged is not swept");
    // The mock answers the weekly report since #5705, so this copy of the
    // page declares it as a gap and the mock's 404 and 500 are planted.
    const untagged: BuiltPage = {
      ...page,
      mockGaps: ["GET /admin/untagged-orders/weekly"],
    };
    const plant = (status: number, message: string) => {
      sweepMockOverride.answer = (input) =>
        input.path.join("/") === "admin/untagged-orders/weekly"
          ? { status, body: { message } }
          : undefined;
    };

    plant(404, "Planted: not served");
    await renderBuiltPage(untagged);
    expect(unservedReads(untagged)).toEqual([]);

    plant(500, "Planted: broken");
    await renderBuiltPage(untagged);
    expect(unservedReads(untagged)).toEqual([
      "mock 500: GET /admin/untagged-orders/weekly (Planted: broken)",
    ]);
  });

  // A gap is declared for one URL: the same 404 on a page that does not
  // declare it still fails.
  it("a read another page declares as a mock gap fails a page that does not declare it", async () => {
    const declared = BUILT_PAGES.flatMap((page) => page.mockGaps)[0];
    expect(declared).toBeDefined();
    expect(reward.mockGaps).toEqual([]);
    await renderBuiltPage(reward);
    // /reward never makes that read; make it as the page would.
    const [method, path] = declared.split(" ");
    const { answerMockApiInProcess } = await import("@/lib/inProcessMockApi");
    await answerMockApiInProcess({
      method,
      path: path.split("/").filter(Boolean),
      searchParams: new URLSearchParams(),
      body: undefined,
    });
    expect(unservedReads(reward)).toEqual([
      expect.stringMatching(new RegExp(`^mock 404: ${declared}( |$)`)),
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
