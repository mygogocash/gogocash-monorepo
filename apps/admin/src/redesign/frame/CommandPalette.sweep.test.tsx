// @vitest-environment happy-dom
/**
 * The command palette (#5796) open over a real built page, as the mock admin
 * serves it with every piece on: it keeps the agent contract (one h1, one
 * main, every control named, no positive tabindex) and passes axe-core, the
 * same judge the page sweep uses (`testing/agentContract.sweep.test.tsx`).
 */
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "next/navigation",
  async () => (await import("../testing/sweepMocks")).navigationMock,
);
vi.mock(
  "next-auth/react",
  async () => (await import("../testing/sweepMocks")).nextAuthMock,
);
vi.mock("@/lib/inProcessMockApi", async (importOriginal) =>
  (await import("../testing/sweepMocks")).inProcessMockApiAsSession(
    importOriginal,
  ),
);

import {
  agentContractFindings,
  axeViolations,
  type AxeViolation,
} from "../testing/agentContract";
import type { BuiltPage } from "../testing/builtPages";
import { renderBuiltPage } from "../testing/renderBuiltPage";

const REWARD: BuiltPage = {
  file: "(admin)/(others-pages)/reward/page.tsx",
  address: "/reward",
  mockGaps: [],
  opensPanel: false,
  heading: "Rewards and compensation",
  outsideFrame: false,
};

/**
 * The frame's one known gap, listed in the page sweep's KNOWN_GAPS: three
 * `<nav aria-label="Sections">` (desktop rail, tablet rail, phone dock), only
 * one drawn at any width, which a DOM without a stylesheet cannot see.
 */
function withoutFrameGap(violations: readonly AxeViolation[]): string[] {
  return violations.flatMap(({ rule, nodes }) =>
    nodes
      .filter(
        (node) =>
          !(
            rule === "landmark-unique" && node.includes('aria-label="Sections"')
          ),
      )
      .map((node) => `axe ${rule}: ${node.slice(0, 200)}`),
  );
}

async function openPalette(): Promise<HTMLElement> {
  await renderBuiltPage(REWARD);
  act(() => {
    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
  });
  return screen.getByRole("dialog", { name: "Find a page or record" });
}

afterEach(() => {
  cleanup();
});

afterAll(() => {
  vi.unstubAllEnvs();
});

describe("the command palette keeps the agent contract", () => {
  it("open with every page listed, then narrowed with Find linked records last, it keeps the contract and passes axe", async () => {
    const dialog = await openPalette();
    const box = within(dialog).getByRole("combobox");
    expect(within(dialog).getAllByRole("option").length).toBeGreaterThan(40);
    expect(agentContractFindings(document.body)).toEqual([]);
    expect(withoutFrameGap(await axeViolations(document))).toEqual([]);

    act(() => {
      fireEvent.change(box, { target: { value: "fee" } });
    });
    expect(
      within(dialog).getByRole("option", {
        name: "Find linked records for “fee”",
      }),
    ).toBeTruthy();
    expect(agentContractFindings(document.body)).toEqual([]);
    expect(withoutFrameGap(await axeViolations(document))).toEqual([]);
  });

  it("with no page matching (an ID), only Find linked records left, it keeps the contract and passes axe", async () => {
    const dialog = await openPalette();
    const box = within(dialog).getByRole("combobox");
    // The Super Admin can find records, so words no page holds leave the
    // record search as the one option.
    act(() => {
      fireEvent.change(box, { target: { value: "zzzz" } });
    });
    expect(within(dialog).getAllByRole("option")).toHaveLength(1);
    expect(agentContractFindings(document.body)).toEqual([]);
    expect(withoutFrameGap(await axeViolations(document))).toEqual([]);
  });

  it("a planted broken active option fails axe, so the check reads the palette", async () => {
    const dialog = await openPalette();
    const box = within(dialog).getByRole("combobox");
    box.setAttribute("aria-activedescendant", "no-such-option");
    box.setAttribute("aria-controls", "no-such-list");
    expect(withoutFrameGap(await axeViolations(document))).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^axe aria-valid-attr-value: /),
      ]),
    );
  });
});
