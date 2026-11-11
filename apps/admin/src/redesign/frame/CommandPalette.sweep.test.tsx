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
import { sweepMockOverride } from "../testing/sweepMocks";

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
  sweepMockOverride.answer = undefined;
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

/** The text goes into the combobox, as typing does. */
function typeInto(dialog: HTMLElement, value: string) {
  act(() => {
    fireEvent.change(within(dialog).getByRole("combobox"), {
      target: { value },
    });
  });
}

/** The lookup runs on the real clock here, after its 250 ms rest. */
const LOOKUP_WAIT = { timeout: 8000 };

/** The contract and axe, on the palette as it stands. */
async function expectClean() {
  expect(agentContractFindings(document.body)).toEqual([]);
  expect(withoutFrameGap(await axeViolations(document))).toEqual([]);
}

describe("the palette's member and record lookup keeps the agent contract (#5796, slice 2b)", () => {
  it("while the lookup is out, the loading block keeps the contract and passes axe", async () => {
    const dialog = await openPalette();
    typeInto(dialog, "somchai");
    expect(
      within(dialog).getByText("Searching members and records"),
    ).toBeTruthy();
    expect(within(dialog).getByRole("listbox")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    await expectClean();
  });

  it("with a member row from the mock lookup, it keeps the contract and passes axe", async () => {
    const dialog = await openPalette();
    typeInto(dialog, "somchai");
    const row = await within(dialog).findByRole(
      "option",
      { name: "somchai.k" },
      LOOKUP_WAIT,
    );
    // Masked as the API masks it; never the full email or phone.
    expect(row).toHaveAccessibleDescription(
      "Member · s***@example.com · ***5678 · TH · Active",
    );
    expect(dialog.textContent).not.toContain("somchai@example.com");
    await expectClean();
  });

  it("with record rows from the mock lookup, it keeps the contract and passes axe", async () => {
    const dialog = await openPalette();
    typeInto(dialog, "LZD-555");
    const rows = await within(dialog).findAllByRole(
      "option",
      { name: "LZD-555" },
      LOOKUP_WAIT,
    );
    expect(rows).toHaveLength(2);
    await expectClean();
  });

  it("with nothing found, the empty line keeps the contract and passes axe", async () => {
    const dialog = await openPalette();
    typeInto(dialog, "zzzz");
    await within(dialog).findByText(
      "No member or record matches.",
      {},
      LOOKUP_WAIT,
    );
    await expectClean();
  });

  it.each([
    [
      "a server failure",
      500,
      "Lookup backend unavailable",
      async (dialog: HTMLElement) =>
        within(dialog).findByText(
          /Lookup backend unavailable/,
          {},
          LOOKUP_WAIT,
        ),
    ],
    [
      "a refusal",
      403,
      "Your role cannot look members up",
      async (dialog: HTMLElement) =>
        within(dialog).findByText(
          /Your role cannot look members up/,
          {},
          LOOKUP_WAIT,
        ),
    ],
    [
      "a rate limit",
      429,
      "Too many lookups",
      async (dialog: HTMLElement) =>
        within(dialog).findByText(
          "Too many requests right now.",
          {},
          LOOKUP_WAIT,
        ),
    ],
  ] as const)(
    "with %s, the error kit's line keeps the contract and passes axe",
    async (_name, status, message, seen) => {
      sweepMockOverride.answer = (input) =>
        input.path.join("/") === "admin/lookup"
          ? { status, body: { statusCode: status, message } }
          : undefined;
      const dialog = await openPalette();
      typeInto(dialog, "somchai");
      await seen(dialog);
      await expectClean();
    },
  );

  it("a planted unnamed result row fails the contract, so the check reads the rows", async () => {
    const dialog = await openPalette();
    typeInto(dialog, "somchai");
    const row = await within(dialog).findByRole(
      "option",
      { name: "somchai.k" },
      LOOKUP_WAIT,
    );
    const label = row.querySelector("[data-part='label']");
    expect(label).not.toBeNull();
    (label as HTMLElement).textContent = "";
    expect(agentContractFindings(document.body).join("\n")).toMatch(/option/i);
  });
});
