// @vitest-environment happy-dom
/**
 * Credit score, redesign page 25 (#4211): one render test per drawn board
 * (1A to 1F), the role rules for Edit and Change the score, the server's
 * words for a refusal, accessible names, and Escape.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  getCreditScorePage: vi.fn(),
  getScoringConfig: vi.fn(),
  saveScoringConfig: vi.fn(),
  getScoreDetail: vi.fn(),
  getCreditScoresSummary: vi.fn(),
  getCreditScoreAudit: vi.fn(),
  putCreditScoreOverride: vi.fn(),
  downloadCsv: vi.fn(),
  perms: { apiRole: "superadmin" as string | undefined },
}));

vi.mock("./creditScoreApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./creditScoreApi")>()),
  getCreditScorePage: h.getCreditScorePage,
  getScoringConfig: h.getScoringConfig,
  saveScoringConfig: h.saveScoringConfig,
  getScoreDetail: h.getScoreDetail,
}));

vi.mock("@/lib/api/adminV2SharedApi", () => ({
  getCreditScoresSummary: h.getCreditScoresSummary,
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getCreditScoreAudit: h.getCreditScoreAudit,
  putCreditScoreOverride: h.putCreditScoreOverride,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: h.perms.apiRole }),
}));

vi.mock("@/lib/csvExport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/csvExport")>()),
  downloadCsv: h.downloadCsv,
}));

import CreditScorePage from "./CreditScorePage";
import {
  scoringConfigFromApi,
  type CreditRow,
  type ScoreAuditRow,
  type ScoringConfig,
} from "./creditScoreModel";

const API_CONFIG = scoringConfigFromApi({
  tiers: [
    { name: "Bronze", min_score: 0, max_score: 200, color: "#CD7F32" },
    { name: "Silver", min_score: 201, max_score: 500, color: "#C0C0C0" },
    { name: "Gold", min_score: 501, max_score: 800, color: "#FFD700" },
    { name: "Platinum", min_score: 801, max_score: 1000, color: "#E5E4E2" },
  ],
  weights: {
    conversion_count: 0.4,
    total_spend: 0.1,
    referral_count: 0.3,
    account_age_days: 0.2,
  },
  max_score: 1000,
}) as ScoringConfig;

const SUMMARY = {
  summary: {
    counts: { Bronze: 9812, Silver: 6204, Gold: 1930, Platinum: 294, none: 37 },
    totals: {},
    items: {},
    asOf: "2026-11-02T03:00:00.000Z",
  },
};

function row(extra: Partial<CreditRow> & Pick<CreditRow, "userId">): CreditRow {
  return {
    username: null,
    email: "",
    score: 0,
    tier: "Bronze",
    updatedAt: null,
    ...extra,
  };
}

const NATTAYA = row({
  userId: "64f2a1c9e3b07d5a1c2e9f40",
  username: "nattaya.s",
  email: "nattaya@example.com",
  score: 912,
  tier: "Platinum",
});
const JARUWAT = row({
  userId: "64a8d27f1b9c03e5d6a7f812",
  username: "jaruwat.t",
  email: "jaruwat@example.com",
  score: 690,
  tier: "Gold",
});
const NO_NAME = row({
  userId: "6531e4b0c9a27f6d18e5b3a4",
  email: "suda.r@example.com",
  score: 60,
  tier: "none",
});

const ROWS = [NATTAYA, JARUWAT, NO_NAME];

const BREAKDOWN = {
  conversion_count: 41,
  total_spend: 1200,
  referral_count: 9,
  account_age_days: 200,
  weighted_conversion: 0.33,
  weighted_spend: 0.05,
  weighted_referral: 0.21,
  weighted_age: 0.1,
  raw_total: 0.69,
  final_score: 690,
};

const AUDIT: ScoreAuditRow[] = [
  {
    adminId: "",
    adminLabel: "",
    adminRole: "",
    fromScore: 640,
    toScore: 690,
    reason: "auto_recompute_on_read",
    timestamp: "2025-12-31T01:00:00.000Z",
  },
  {
    adminId: "66f0c0ffee0000000000a001",
    adminLabel: "ploy.k",
    adminRole: "approver",
    fromScore: 602,
    toScore: 640,
    reason: "Support adjustment",
    timestamp: "2025-12-15T03:00:00.000Z",
  },
];

type ListQuery = Record<string, string | number>;

/** GET /admin/credit-scores: rows that pass the tier and score filters, highest first. */
function serveList(rows: CreditRow[] = ROWS) {
  h.getCreditScorePage.mockImplementation(async (query: ListQuery) => {
    const picked = rows.filter(
      (item) =>
        (query.tier === undefined || item.tier === query.tier) &&
        (query.minScore === undefined ||
          item.score >= Number(query.minScore)) &&
        (query.maxScore === undefined || item.score <= Number(query.maxScore)),
    );
    return { rows: picked, total: picked.length };
  });
}

function serverError(status: number, message?: string) {
  return { status, data: message ? { statusCode: status, message } : {} };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <CreditScorePage />
    </QueryClientProvider>,
  );
}

function lastListQuery(): ListQuery {
  const calls = h.getCreditScorePage.mock.calls;
  return calls[calls.length - 1][0] as ListQuery;
}

async function membersTable() {
  return screen.findByRole("table", { name: "Members by score" });
}

async function openMember(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await user.click(await screen.findByRole("button", { name: `View ${name}` }));
  return screen.getByRole("dialog", { name });
}

beforeEach(() => {
  for (const fn of [
    h.getCreditScorePage,
    h.getScoringConfig,
    h.saveScoringConfig,
    h.getScoreDetail,
    h.getCreditScoresSummary,
    h.getCreditScoreAudit,
    h.putCreditScoreOverride,
    h.downloadCsv,
  ]) {
    fn.mockReset();
  }
  h.perms.apiRole = "superadmin";
  serveList();
  h.getScoringConfig.mockResolvedValue(API_CONFIG);
  h.getCreditScoresSummary.mockResolvedValue(SUMMARY);
  h.getScoreDetail.mockResolvedValue({
    score: 690,
    tier: "Gold",
    breakdown: BREAKDOWN,
  });
  h.getCreditScoreAudit.mockResolvedValue(AUDIT);
});

afterEach(() => {
  cleanup();
});

describe("Credit score (#4211)", () => {
  it("1A Credit score: four tier frames with the served counts and ranges, how a score is worked out, and the list highest first", async () => {
    renderPage();

    expect(
      screen.getByRole("heading", { level: 1, name: "Credit score" }),
    ).toBeInTheDocument();

    const bronze = await screen.findByRole("button", { name: /^Bronze/ });
    await waitFor(() =>
      expect(within(bronze).getByText("9,812")).toBeInTheDocument(),
    );
    expect(within(bronze).getByText("members")).toBeInTheDocument();
    expect(within(bronze).getByText("Score 0 to 200")).toBeInTheDocument();
    expect(bronze).toHaveAttribute("aria-pressed", "false");
    const platinum = screen.getByRole("button", { name: /^Platinum/ });
    expect(within(platinum).getByText("294")).toBeInTheDocument();
    expect(
      within(platinum).getByText("Score 801 to 1,000"),
    ).toBeInTheDocument();
    // Members with no tier have no frame.
    expect(screen.queryByRole("button", { name: /^No tier/ })).toBeNull();

    const scoring = screen.getByRole("region", {
      name: "How a score is worked out",
    });
    await waitFor(() =>
      expect(within(scoring).getByText("Transactions")).toBeInTheDocument(),
    );
    expect(within(scoring).getByText("40%")).toBeInTheDocument();
    expect(within(scoring).getByText("Account age")).toBeInTheDocument();
    expect(within(scoring).getByRole("button", { name: "Edit" })).toBeEnabled();

    const table = await membersTable();
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText("nattaya.s")).toBeInTheDocument();
    expect(
      within(rows[0]).getByText("64f2a1c9e3b07d5a1c2e9f40"),
    ).toBeInTheDocument();
    expect(
      within(rows[0]).getByText("nattaya@example.com"),
    ).toBeInTheDocument();
    expect(within(rows[0]).getByText("912")).toBeInTheDocument();
    expect(within(rows[0]).getByText("Platinum")).toBeInTheDocument();
    // No username: the user ID alone; a member with no tier says so.
    expect(
      within(rows[2]).getByText("6531e4b0c9a27f6d18e5b3a4"),
    ).toBeInTheDocument();
    expect(within(rows[2]).getByText("No tier")).toBeInTheDocument();
    expect(
      within(rows[2]).getByRole("button", {
        name: "View 6531e4b0c9a27f6d18e5b3a4",
      }),
    ).toBeInTheDocument();

    expect(screen.getByText("Highest score first.")).toBeInTheDocument();
    expect(h.getCreditScorePage).toHaveBeenLastCalledWith({
      page: 1,
      limit: 20,
    });
    expect(h.getCreditScoresSummary).toHaveBeenLastCalledWith({});
  });

  it("each tier frame filters the list; a second press shows every tier again", async () => {
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    const gold = await screen.findByRole("button", { name: /^Gold/ });
    await user.click(gold);
    expect(gold).toHaveAttribute("aria-pressed", "true");
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ tier: "Gold" }),
    );
    const table = await membersTable();
    await waitFor(() =>
      expect(within(table).getAllByRole("row").slice(1)).toHaveLength(1),
    );
    // The counts never take the tier: each frame keeps its own number.
    expect(h.getCreditScoresSummary).toHaveBeenLastCalledWith({});

    await user.click(gold);
    expect(gold).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(lastListQuery()).not.toHaveProperty("tier"));
  });

  it("1B Weights on edit mode: a running total, the four tier limits, and Save weights off until 100%", async () => {
    const user = userEvent.setup();
    renderPage();
    const scoring = screen.getByRole("region", {
      name: "How a score is worked out",
    });
    await user.click(
      await within(scoring).findByRole("button", { name: "Edit" }),
    );

    expect(
      within(scoring).getByText(
        "Edit mode. Save turns on when the weights add up to 100%.",
      ),
    ).toBeInTheDocument();
    const transactions = within(scoring).getByLabelText("Transactions (%)");
    expect(transactions).toHaveValue(40);
    const age = within(scoring).getByLabelText("Account age (%)");
    expect(within(scoring).getByLabelText("Bronze up to")).toHaveValue(200);
    expect(within(scoring).getByLabelText("Gold up to")).toHaveValue(800);
    const top = within(scoring).getByLabelText("Platinum up to");
    expect(top).toHaveValue(1000);
    expect(top).toHaveAttribute("readonly");
    expect(
      within(scoring).getByText(/New weights apply the next time/),
    ).toBeInTheDocument();

    const save = within(scoring).getByRole("button", { name: "Save weights" });
    expect(save).toBeDisabled();

    await user.clear(age);
    await user.type(age, "15");
    const total = within(scoring).getByText("95% of 100%");
    expect(total).toHaveClass("text-ggc-danger");
    expect(
      within(scoring).getByText("The four must add up to 100%"),
    ).toBeInTheDocument();
    expect(save).toBeDisabled();

    await user.clear(transactions);
    await user.type(transactions, "45");
    expect(within(scoring).getByText("100% of 100%")).not.toHaveClass(
      "text-ggc-danger",
    );
    expect(save).toBeEnabled();

    h.saveScoringConfig.mockResolvedValue(undefined);
    await user.click(save);
    expect(h.saveScoringConfig).toHaveBeenCalledWith({
      weights: {
        conversion_count: 0.45,
        total_spend: 0.1,
        referral_count: 0.3,
        account_age_days: 0.15,
      },
    });
    expect(
      await within(scoring).findByText(/^Weights saved\./),
    ).toBeInTheDocument();
    expect(
      within(scoring).queryByRole("button", { name: "Save weights" }),
    ).toBeNull();
  });

  it("1B: a moved tier limit is sent with every tier, and a server refusal shows its words", async () => {
    const user = userEvent.setup();
    renderPage();
    const scoring = screen.getByRole("region", {
      name: "How a score is worked out",
    });
    await user.click(
      await within(scoring).findByRole("button", { name: "Edit" }),
    );
    const bronze = within(scoring).getByLabelText("Bronze up to");
    await user.clear(bronze);
    await user.type(bronze, "250");

    h.saveScoringConfig.mockRejectedValue(
      serverError(400, "tier names must be unique"),
    );
    await user.click(
      within(scoring).getByRole("button", { name: "Save weights" }),
    );
    expect(h.saveScoringConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        tiers: [
          { name: "Bronze", min_score: 0, max_score: 250, color: "#CD7F32" },
          { name: "Silver", min_score: 251, max_score: 500, color: "#C0C0C0" },
          { name: "Gold", min_score: 501, max_score: 800, color: "#FFD700" },
          {
            name: "Platinum",
            min_score: 801,
            max_score: 1000,
            color: "#E5E4E2",
          },
        ],
      }),
    );
    expect(await within(scoring).findByRole("alert")).toHaveTextContent(
      "Not saved. tier names must be unique",
    );
    // Still on edit mode, with what was typed.
    expect(within(scoring).getByLabelText("Bronze up to")).toHaveValue(250);

    await user.click(within(scoring).getByRole("button", { name: "Cancel" }));
    expect(within(scoring).queryByLabelText("Bronze up to")).toBeNull();
  });

  it("1C One member opened: score and tier, what it is made of, who changed it and why, and Change the score", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openMember(user, "jaruwat.t");

    expect(h.getScoreDetail).toHaveBeenCalledWith(JARUWAT.userId);
    expect(h.getCreditScoreAudit).toHaveBeenCalledWith(JARUWAT.userId);
    expect(
      await within(panel).findByText(
        /^Credit score 690 · Gold · updated 31\/12\/2025/,
      ),
    ).toBeInTheDocument();
    expect(within(panel).getByText("690 of 1,000")).toBeInTheDocument();
    expect(within(panel).getByText("Gold (501 to 800)")).toBeInTheDocument();

    const made = within(panel).getByRole("region", {
      name: "What the score is made of",
    });
    expect(within(made).getByText("Transactions · 40%")).toBeInTheDocument();
    expect(within(made).getByText("330")).toBeInTheDocument();
    expect(within(made).getByText("Account age · 20%")).toBeInTheDocument();

    const history = within(panel).getByRole("region", { name: "History" });
    expect(
      await within(history).findByText("690 · worked out again"),
    ).toBeInTheDocument();
    expect(
      within(history).getByText("640 · Support adjustment by ploy.k"),
    ).toBeInTheDocument();

    const change = within(panel).getByRole("region", {
      name: "Change the score",
    });
    // The note is drawn, greyed: the override stores no note yet (#4209).
    expect(
      within(change).getByText("Waiting on the server"),
    ).toBeInTheDocument();
    const send = within(change).getByRole("button", { name: "Change score" });
    expect(send).toBeDisabled();
    await user.type(within(change).getByLabelText("New score"), "720");
    expect(send).toBeDisabled();
    await user.selectOptions(
      within(change).getByLabelText("Reason"),
      "Support adjustment",
    );
    expect(send).toBeEnabled();

    h.putCreditScoreOverride.mockResolvedValue({});
    await user.click(send);
    expect(h.putCreditScoreOverride).toHaveBeenCalledWith(JARUWAT.userId, {
      newScore: 720,
      reason: "Support adjustment",
    });
    expect(
      await within(panel).findByText("Score changed from 690 to 720."),
    ).toBeInTheDocument();

    expect(
      within(panel).getByRole("link", { name: "Open member" }),
    ).toHaveAttribute("href", expect.stringContaining(JARUWAT.userId));
  });

  it("1C: a refused change shows the server's words; a score past the top is not sent", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openMember(user, "jaruwat.t");
    const change = within(panel).getByRole("region", {
      name: "Change the score",
    });
    const score = within(change).getByLabelText("New score");
    await user.type(score, "1200");
    await user.selectOptions(
      within(change).getByLabelText("Reason"),
      "Goodwill",
    );
    expect(
      within(change).getByText("A whole number from 0 to 1,000."),
    ).toBeInTheDocument();
    expect(
      within(change).getByRole("button", { name: "Change score" }),
    ).toBeDisabled();

    await user.clear(score);
    await user.type(score, "100");
    h.putCreditScoreOverride.mockRejectedValue(
      serverError(403, "Forbidden resource"),
    );
    await user.click(
      within(change).getByRole("button", { name: "Change score" }),
    );
    expect(await within(change).findByRole("alert")).toHaveTextContent(
      "Not changed. Forbidden resource",
    );
  });

  it("1C: two changes in the same minute both show in History", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    h.getCreditScoreAudit.mockResolvedValue([
      { ...AUDIT[1], toScore: 700, timestamp: "2025-12-15T03:00:10.000Z" },
      { ...AUDIT[1], toScore: 650, timestamp: "2025-12-15T03:00:05.000Z" },
    ]);
    const user = userEvent.setup();
    renderPage();
    const panel = await openMember(user, "jaruwat.t");
    const history = within(panel).getByRole("region", { name: "History" });
    expect(
      await within(history).findByText("700 · Support adjustment by ploy.k"),
    ).toBeInTheDocument();
    expect(
      within(history).getByText("650 · Support adjustment by ploy.k"),
    ).toBeInTheDocument();
    const keyWarnings = errors.mock.calls.filter((call) =>
      String(call[0]).includes("same key"),
    );
    errors.mockRestore();
    expect(keyWarnings).toEqual([]);
  });

  it("1C: Escape closes the member and focus goes back to its View button", async () => {
    const user = userEvent.setup();
    renderPage();
    const view = await screen.findByRole("button", { name: "View jaruwat.t" });
    await user.click(view);
    expect(
      screen.getByRole("dialog", { name: "jaruwat.t" }),
    ).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(view).toHaveFocus();
  });

  it("1D No match: a score range nobody is in, and Clear filters", async () => {
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    await user.type(screen.getByLabelText("Score from"), "950");
    await user.type(screen.getByLabelText("Score to"), "1000");
    expect(
      await screen.findByText("No member in this score range"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Nobody scores 950 to 1,000 today."),
    ).toBeInTheDocument();
    expect(lastListQuery()).toMatchObject({ minScore: 950, maxScore: 1000 });
    expect(h.getCreditScoresSummary).toHaveBeenLastCalledWith({
      minScore: 950,
      maxScore: 1000,
    });

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await membersTable()).toBeInTheDocument();
    expect(screen.getByLabelText("Score from")).toHaveValue(null);
    expect(lastListQuery()).toEqual({ page: 1, limit: 20 });
  });

  it("1D: a score range that ends below its start is not read", async () => {
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    await user.type(screen.getByLabelText("Score from"), "800");
    await user.type(screen.getByLabelText("Score to"), "200");
    expect(await screen.findByText("Must be 800 or more.")).toBeInTheDocument();
    await waitFor(() => expect(lastListQuery()).not.toHaveProperty("minScore"));
  });

  it("1E Loading: grey blocks for the frames, the set-up and the list", async () => {
    h.getCreditScorePage.mockReturnValue(new Promise(() => {}));
    h.getCreditScoresSummary.mockReturnValue(new Promise(() => {}));
    h.getScoringConfig.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Loading the tier counts")).toBeInTheDocument();
    expect(
      screen.getByText("Loading how a score is worked out"),
    ).toBeInTheDocument();
    expect(screen.getByText("Loading members")).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("1F Could not load: the server's reason and Try again", async () => {
    const user = userEvent.setup();
    h.getCreditScorePage.mockRejectedValue(serverError(503));
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText("Could not load the credit scores"),
    ).toBeInTheDocument();
    expect(
      within(alert).getByText(
        "The server did not answer. Try again in a moment.",
      ),
    ).toBeInTheDocument();
    serveList();
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await membersTable()).toBeInTheDocument();
  });

  it("the counts route not on this server yet: the frames are drawn greyed, never 0", async () => {
    h.getCreditScoresSummary.mockRejectedValue(serverError(404, "Cannot GET"));
    renderPage();
    expect(
      await screen.findByText("Waiting on the server"),
    ).toBeInTheDocument();
    expect(screen.queryByText("9,812")).toBeNull();
    expect(await membersTable()).toBeInTheDocument();
  });

  it("a viewer (analyst@gogocash.co) sees no Edit and no Change score, and the page still loads", async () => {
    h.perms.apiRole = "viewer";
    const user = userEvent.setup();
    renderPage();
    const scoring = screen.getByRole("region", {
      name: "How a score is worked out",
    });
    await within(scoring).findByText("Transactions");
    expect(within(scoring).queryByRole("button", { name: "Edit" })).toBeNull();

    const panel = await openMember(user, "jaruwat.t");
    expect(await within(panel).findByText("690 of 1,000")).toBeInTheDocument();
    expect(
      within(panel).queryByRole("button", { name: "Change score" }),
    ).toBeNull();
    expect(within(panel).queryByLabelText("New score")).toBeNull();
    expect(
      within(panel).getByText(
        "Only an Admin or a Super Admin can change a score.",
      ),
    ).toBeInTheDocument();
  });

  it("an Admin changes a score but does not edit the weights (Save weights is the Super Admin's)", async () => {
    h.perms.apiRole = "admin";
    const user = userEvent.setup();
    renderPage();
    const scoring = screen.getByRole("region", {
      name: "How a score is worked out",
    });
    await within(scoring).findByText("Transactions");
    expect(within(scoring).queryByRole("button", { name: "Edit" })).toBeNull();
    const panel = await openMember(user, "jaruwat.t");
    expect(
      within(panel).getByRole("button", { name: "Change score" }),
    ).toBeInTheDocument();
  });

  it("Export (CSV) downloads the members on this page", async () => {
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    await user.click(screen.getByRole("button", { name: "Export (CSV)" }));
    expect(h.downloadCsv).toHaveBeenCalledTimes(1);
    const [name, csv] = h.downloadCsv.mock.calls[0] as [string, string];
    expect(name).toBe("credit-scores.csv");
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe("User ID,Username,Email,Score,Tier,Updated");
    expect(lines[1]).toBe(
      "64f2a1c9e3b07d5a1c2e9f40,nattaya.s,nattaya@example.com,912,Platinum,",
    );
    expect(lines).toHaveLength(4);
  });

  it("every button and field has an accessible name", async () => {
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await openMember(user, "jaruwat.t");
    for (const button of screen.getAllByRole("button")) {
      const name =
        button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "";
      expect(name, button.outerHTML).not.toBe("");
    }
    for (const field of [
      ...screen.getAllByRole("spinbutton"),
      ...screen.getAllByRole("combobox"),
      ...screen.getAllByRole("searchbox"),
    ]) {
      const id = field.getAttribute("id");
      const labelled =
        field.getAttribute("aria-label") ??
        (id ? document.querySelector(`label[for="${id}"]`)?.textContent : null);
      expect(labelled, field.outerHTML).toBeTruthy();
    }
  });
});
