// @vitest-environment happy-dom
/**
 * Page 37 (#4225): one render test per drawn state — 1A Program rules; 1B
 * Nothing in this list; 1C Loading; 1D Could not load — plus the viewer gate.
 */
import type { ComponentProps } from "react";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  expectCardParts,
  expectCards,
  usePhoneWindow,
} from "@/redesign/testing/stackedCards";

import type { ProgrammeRulesReport } from "@/lib/api/programmeRulesApi";

const hook = vi.hoisted(() => ({ useProgrammeRulesReport: vi.fn() }));

vi.mock("@/lib/api/programmeRulesApi", () => hook);

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: ComponentProps<"a"> & { href: string }) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import { address, startAt } from "../testing/addressHistory";
import ProgramRulesPage from "./ProgramRulesPage";

function row(
  patch: Partial<ProgrammeRulesReport["rows"][number]> = {},
): ProgrammeRulesReport["rows"][number] {
  return {
    offer_id: "o_prohibit_1",
    name: "Lazada TH",
    source: "involve",
    programme_id: "4648",
    countries: ["TH"],
    cashback_allowed: false,
    checked_on: "2026-09-12",
    rules_cashback: "prohibited",
    partner_terms_cashback: "prohibited",
    partner_terms_from: "stored_text",
    prohibited_methods: ["cashback"],
    has_rules: true,
    go_live_block: "PROGRAMME_RULES_PROHIBIT_CASHBACK",
    terms_changed_since_check: false,
    recheck_due: false,
    prohibits_cashback: true,
    ...patch,
  };
}

const REPORT: ProgrammeRulesReport = {
  generated_at: "2026-11-01T06:00:00.000Z",
  truncated: false,
  counts: {
    live: 4,
    prohibits_cashback: 1,
    no_rules: 1,
    terms_changed: 1,
    recheck_due: 1,
  },
  rows: [
    row(),
    row({
      offer_id: "o_terms_1",
      name: "Agoda",
      programme_id: "9001",
      rules_cashback: "allowed",
      cashback_allowed: true,
      partner_terms_cashback: "prohibited",
      partner_terms_from: "sync",
      prohibits_cashback: false,
      go_live_block: null,
      terms_changed_since_check: true,
    }),
    row({
      offer_id: "o_norules_1",
      name: "Shopee TH",
      programme_id: "1200",
      has_rules: false,
      rules_cashback: "unknown",
      checked_on: null,
      partner_terms_cashback: null,
      partner_terms_from: null,
      cashback_allowed: null,
      prohibits_cashback: false,
      go_live_block: "PROGRAMME_RULES_MISSING",
    }),
    row({
      offer_id: "o_recheck_1",
      name: "Booking.com",
      source: "impact",
      programme_id: "imp-44",
      rules_cashback: "allowed",
      cashback_allowed: true,
      partner_terms_cashback: "allowed",
      partner_terms_from: "sync",
      prohibits_cashback: false,
      go_live_block: null,
      recheck_due: true,
      checked_on: "2026-01-15",
    }),
  ],
};

function readyReport() {
  hook.useProgrammeRulesReport.mockReturnValue({
    isLoading: false,
    isError: false,
    data: REPORT,
    refetch: vi.fn(),
  });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

beforeEach(() => {
  startAt("/brands/programme-rules");
});

describe("ProgramRulesPage: drawn states (#4225)", () => {
  it("1A Program rules — four frames, first pressed, list with Open program and bold No", () => {
    hook.useProgrammeRulesReport.mockReturnValue({
      isLoading: false,
      isError: false,
      data: REPORT,
      refetch: vi.fn(),
    });
    render(<ProgramRulesPage />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Program rules" }),
    ).toBeTruthy();
    expect(screen.getByText("Live programs")).toBeTruthy();
    expect(screen.getByText("4")).toBeTruthy();

    const prohibit = screen.getByRole("button", {
      name: /Prohibit cashback/i,
    });
    expect(prohibit.getAttribute("aria-pressed")).toBe("true");
    expect(
      screen
        .getByRole("button", { name: /Terms changed/i })
        .getAttribute("aria-pressed"),
    ).toBe("false");

    expect(screen.getByText("Lazada TH")).toBeTruthy();
    expect(screen.getByText("involve:4648")).toBeTruthy();
    expect(screen.queryByText("Agoda")).toBeNull();

    const nos = screen.getAllByText("No");
    expect(nos.length).toBeGreaterThanOrEqual(1);
    expect(nos[0]?.className).toMatch(/font-bold/);
    expect(nos[0]?.className).not.toMatch(/danger|red/);

    const open = screen.getByRole("link", {
      name: "Open program Lazada TH",
    });
    expect(open.getAttribute("href")).toBe("/brands/o_prohibit_1");
    // Read only: no edit / decision controls beyond frame toggles, search, Open.
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("1B Nothing in this list — empty copy for the pressed frame", () => {
    hook.useProgrammeRulesReport.mockReturnValue({
      isLoading: false,
      isError: false,
      data: {
        ...REPORT,
        counts: {
          live: 3,
          prohibits_cashback: 0,
          no_rules: 1,
          terms_changed: 1,
          recheck_due: 1,
        },
        rows: REPORT.rows.filter((entry) => !entry.prohibits_cashback),
      },
      refetch: vi.fn(),
    });
    render(<ProgramRulesPage />);

    expect(screen.getByText("No live program prohibits cashback")).toBeTruthy();
    expect(
      screen.getByText(/Pick another frame, or open a program from Brands/),
    ).toBeTruthy();
  });

  it("1C Loading — frame and row skeletons", () => {
    hook.useProgrammeRulesReport.mockReturnValue({
      isLoading: true,
      isError: false,
      data: undefined,
      refetch: vi.fn(),
    });
    render(<ProgramRulesPage />);

    expect(screen.getByText("Loading program rules")).toBeTruthy();
    expect(screen.getByText("Loading programs")).toBeTruthy();
  });

  it("1D Could not load — dashed error with the server's words and Try again", () => {
    const refetch = vi.fn();
    hook.useProgrammeRulesReport.mockReturnValue({
      isLoading: false,
      isError: true,
      error: {
        message:
          "You don't have permission for this action. Ask an administrator if you need access.",
      },
      data: undefined,
      refetch,
    });
    render(<ProgramRulesPage />);

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("Could not load program rules")).toBeTruthy();
    expect(
      screen.getByText(
        "You don't have permission for this action. Ask an administrator if you need access.",
      ),
    ).toBeTruthy();
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.click();
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("a viewer sees no edit or decision control; switching frames still works", async () => {
    const user = userEvent.setup();
    hook.useProgrammeRulesReport.mockReturnValue({
      isLoading: false,
      isError: false,
      data: REPORT,
      refetch: vi.fn(),
    });
    render(<ProgramRulesPage />);

    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();

    await user.click(screen.getByRole("button", { name: /No rules yet/i }));
    expect(
      screen
        .getByRole("button", { name: /No rules yet/i })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByText("Shopee TH")).toBeTruthy();
    expect(screen.queryByText("Lazada TH")).toBeNull();

    const table = screen.getByRole("table", { name: "No rules yet" });
    expect(within(table).getByText("None yet")).toBeTruthy();
  });

  it("shows the truncated notice when the server truncated the list", () => {
    hook.useProgrammeRulesReport.mockReturnValue({
      isLoading: false,
      isError: false,
      data: { ...REPORT, truncated: true },
      refetch: vi.fn(),
    });
    render(<ProgramRulesPage />);
    expect(
      screen.getByText("Only the first 2,000 live programs are listed."),
    ).toBeTruthy();
  });
});

describe("ProgramRulesPage keeps its frame in the address (#5707 S13)", () => {
  it("a copied link to Terms changed presses that frame and lists Agoda", () => {
    readyReport();
    startAt("/brands/programme-rules?frame=terms-changed");
    render(<ProgramRulesPage />);

    expect(
      screen
        .getByRole("button", { name: /Terms changed/i })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByText("Agoda")).toBeTruthy();
    expect(screen.queryByText("Lazada TH")).toBeNull();
  });

  it("choosing a frame adds one history entry, and Back returns to the frame before it", async () => {
    const user = userEvent.setup();
    readyReport();
    render(<ProgramRulesPage />);
    const before = window.history.length;

    await user.click(screen.getByRole("button", { name: /Terms changed/i }));

    expect(window.history.length).toBe(before + 1);
    expect(address()).toBe("/brands/programme-rules?frame=terms-changed");
    expect(screen.getByText("Agoda")).toBeTruthy();

    act(() => {
      window.history.back();
    });

    expect(address()).toBe("/brands/programme-rules");
    expect(
      screen
        .getByRole("button", { name: /Prohibit cashback/i })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByText("Lazada TH")).toBeTruthy();
    expect(screen.queryByText("Agoda")).toBeNull();
  });

  it("a default or unknown frame leaves the address and the other keys stay", async () => {
    readyReport();
    startAt("/brands/programme-rules?frame=prohibit-cashback&kept=1");
    render(<ProgramRulesPage />);

    await waitFor(() => {
      expect(address()).toBe("/brands/programme-rules?kept=1");
    });
    expect(
      screen
        .getByRole("button", { name: /Prohibit cashback/i })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    cleanup();
    startAt("/brands/programme-rules?frame=not-a-frame&kept=1");
    render(<ProgramRulesPage />);

    await waitFor(() => {
      expect(address()).toBe("/brands/programme-rules?kept=1");
    });
    expect(
      screen
        .getByRole("button", { name: /Prohibit cashback/i })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByText("Lazada TH")).toBeTruthy();
  });

  it("a frame written in another case is unknown, so it leaves and the default shows", async () => {
    readyReport();
    startAt("/brands/programme-rules?frame=Terms-changed&kept=1");
    render(<ProgramRulesPage />);

    await waitFor(() => {
      expect(address()).toBe("/brands/programme-rules?kept=1");
    });
    expect(
      screen
        .getByRole("button", { name: /Prohibit cashback/i })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.queryByText("Agoda")).toBeNull();
  });

  it("a bad open is left to the address kit, and the frame stays", async () => {
    readyReport();
    startAt(
      "/brands/programme-rules?frame=terms-changed&open=ada%40example.com",
    );
    render(<ProgramRulesPage />);

    await waitFor(() => {
      expect(address()).toBe("/brands/programme-rules?frame=terms-changed");
    });
    expect(
      screen
        .getByRole("button", { name: /Terms changed/i })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByText("Agoda")).toBeTruthy();
  });

  it("typing a program name stays out of the address", async () => {
    const user = userEvent.setup();
    readyReport();
    render(<ProgramRulesPage />);

    await user.type(
      screen.getByRole("searchbox", { name: "Search programs" }),
      "Agoda",
    );

    expect(address()).toBe("/brands/programme-rules");
    expect(screen.queryByText("Lazada TH")).toBeNull();
  });
});

describe("ProgramRulesPage below 768px (#5707 S12)", () => {
  usePhoneWindow();

  it("draws each program as an h2 card with its rules and the Open program link", () => {
    hook.useProgrammeRulesReport.mockReturnValue({
      isLoading: false,
      isError: false,
      data: REPORT,
      refetch: vi.fn(),
    });
    render(<ProgramRulesPage />);
    const cards = expectCards("Prohibit cashback", "Lazada TH", 2);
    expectCardParts(cards[0], {
      facts: ["Countries", "Our recorded rule", "Partner's terms"],
      folded: ["Program"],
      action: "Open program Lazada TH",
    });
    expect(within(cards[0]).getByText("involve:4648")).toBeTruthy();
    expect(
      within(cards[0])
        .getByRole("link", { name: "Open program Lazada TH" })
        .getAttribute("href"),
    ).toBe("/brands/o_prohibit_1");
  });

  it("given a program with no name > then its card and its action are named for its offer ID, as its table row is", () => {
    hook.useProgrammeRulesReport.mockReturnValue({
      isLoading: false,
      isError: false,
      data: { ...REPORT, rows: [row({ offer_id: "o_noname_1", name: "" })] },
      refetch: vi.fn(),
    });
    render(<ProgramRulesPage />);
    const [card] = expectCards("Prohibit cashback", "o_noname_1", 2);
    expectCardParts(card, { action: "Open program o_noname_1" });
  });

  it("given two programs with one name > then each card adds its partner and program ID", () => {
    hook.useProgrammeRulesReport.mockReturnValue({
      isLoading: false,
      isError: false,
      data: {
        ...REPORT,
        rows: [
          row(),
          row({
            offer_id: "o_prohibit_2",
            source: "accesstrade",
            programme_id: "77",
          }),
        ],
      },
      refetch: vi.fn(),
    });
    render(<ProgramRulesPage />);
    const cards = expectCards(
      "Prohibit cashback",
      "Lazada TH, involve:4648",
      2,
    );
    expect(within(cards[1]).getByRole("heading").textContent).toBe(
      "Lazada TH, accesstrade:77",
    );
  });
});
