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
  perms: {
    apiRole: "superadmin" as string | undefined,
    /** The admin's scope: head office, a region lead, or one country. */
    scope: "hq" as "hq" | "region" | "country",
  },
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

/** The 1A note for a Super Admin who is not head office (#5326). */
const HEAD_OFFICE_NOTE =
  "How a score is worked out is set by head office for every country, so it is read only here. You can still change a member's score.";

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: h.perms.apiRole,
    // The Fee structure rule (head office or a region lead), which this page
    // no longer reads (#5326), and the head-office rule it does.
    canMutateGlobal: h.perms.scope !== "country",
    canChangeGlobalSetting: h.perms.scope === "hq",
  }),
}));

vi.mock("@/lib/csvExport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/csvExport")>()),
  downloadCsv: h.downloadCsv,
}));

import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { stackedCard } from "@/redesign/testing/stackedCards";
import { chooseShow, pagerNav } from "@/redesign/testing/pagerControls";

import CreditScorePage from "./CreditScorePage";
import { memberTitle } from "./MemberScorePanel";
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

/** A set-up whose top score is 800: every other fixture tops out at 1,000. */
const CONFIG_800 = scoringConfigFromApi({
  tiers: [
    { name: "Bronze", min_score: 0, max_score: 200, color: "#CD7F32" },
    { name: "Silver", min_score: 201, max_score: 500, color: "#C0C0C0" },
    { name: "Gold", min_score: 501, max_score: 700, color: "#FFD700" },
    { name: "Platinum", min_score: 701, max_score: 800, color: "#E5E4E2" },
  ],
  weights: {
    conversion_count: 0.4,
    total_spend: 0.1,
    referral_count: 0.3,
    account_age_days: 0.2,
  },
  max_score: 800,
}) as ScoringConfig;

/**
 * Noon on that day where the test runs, so the drawn date (the viewer's local
 * day) is that day in every time zone (review L3 on #5252, round 3).
 */
function localNoon(year: number, month: number, day: number): string {
  return new Date(year, month - 1, day, 12).toISOString();
}

/** What "What the score is made of" says under the parts (review M1 on #5252, round 3). */
const PARTS_NOTE =
  "Worked out from the member's activity today, before the GoGoPass bonus: a GoGoPass member's stored score gets 20% on top. So the stored score can differ from these parts.";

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
    timestamp: localNoon(2025, 12, 31),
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

function matches(item: CreditRow, query: ListQuery): boolean {
  const search = String(query.search ?? "").toLowerCase();
  return (
    (query.tier === undefined || item.tier === query.tier) &&
    (query.minScore === undefined || item.score >= Number(query.minScore)) &&
    (query.maxScore === undefined || item.score <= Number(query.maxScore)) &&
    (search === "" ||
      `${item.username ?? ""} ${item.email}`.toLowerCase().includes(search))
  );
}

/**
 * GET /admin/credit-scores: rows that pass the filters, highest first. The
 * live API sends no score-change time (`updatedSent: false`); the mock does.
 */
function serveList(rows: CreditRow[] = ROWS, updatedSent = false) {
  h.getCreditScorePage.mockImplementation(async (query: ListQuery) => {
    const picked = rows.filter((item) => matches(item, query));
    return { rows: picked, total: picked.length, updatedSent };
  });
}

/** A read that answers only when the test says so. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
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
  h.perms.scope = "hq";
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
  vi.unstubAllEnvs();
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
    // Review L4 on #5252 (round 3): tiers are plain words, no metal colours,
    // so every frame has the one neutral swatch.
    for (const name of ["Bronze", "Silver", "Gold", "Platinum"]) {
      const frame = screen.getByRole("button", {
        name: new RegExp(`^${name}`),
      });
      const swatch = frame.querySelector('[aria-hidden="true"]');
      expect(swatch, name).toHaveClass("bg-ggc-chart-grey");
      expect(swatch?.className, name).not.toMatch(
        /chart-(gold|green|blue|mint|red|violet)/,
      );
    }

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
      limit: 25,
    });
    expect(h.getCreditScoresSummary).toHaveBeenLastCalledWith({});
    // No member is open, so no member read goes out.
    expect(h.getScoreDetail).not.toHaveBeenCalled();
    expect(h.getCreditScoreAudit).not.toHaveBeenCalled();
  });

  // Review M1 on #5252: the live list sends no score-change time.
  it("1A on the live API: the Updated column is drawn greyed with Waiting on the server, never a column of dashes", async () => {
    renderPage();
    const table = await membersTable();
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    for (const line of rows) {
      const updated = within(line).getAllByRole("cell")[4];
      expect(
        within(updated).getByText("Waiting on the server"),
      ).toBeInTheDocument();
    }
  });

  it("1A on a server that sends the score-change time (the mock): Updated is the date, with no waiting words", async () => {
    serveList([{ ...NATTAYA, updatedAt: localNoon(2026, 10, 24) }], true);
    renderPage();
    const table = await membersTable();
    const updated = within(within(table).getAllByRole("row")[1]).getAllByRole(
      "cell",
    )[4];
    expect(within(updated).getByText("24/10/2026")).toBeInTheDocument();
    expect(within(table).queryByText("Waiting on the server")).toBeNull();
  });

  // Review L6 on #5252.
  it("the subtitle names the stored top score, not a fixed 1,000", async () => {
    h.getScoringConfig.mockResolvedValue({ ...API_CONFIG, maxScore: 500 });
    renderPage();
    expect(
      await screen.findByText(/^Each member's score from 0 to 500 and/),
    ).toBeInTheDocument();
  });

  it("each tier frame filters the list; a second press shows every tier again", async () => {
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    const gold = await screen.findByRole("button", { name: /^Gold/ });
    // The title says what the next press does.
    expect(gold).toHaveAttribute("title", "Show only Gold members");
    await user.click(gold);
    expect(gold).toHaveAttribute("aria-pressed", "true");
    expect(gold).toHaveAttribute("title", "Show every tier");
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
    // Review L2 on #5252 (round 3): tier limits wait for each member's next
    // score too, and a score an admin changed keeps its tier.
    expect(
      within(scoring).getByText(
        "New weights and tier limits apply the next time each member's score is worked out, which happens when they open their rating in the app. Until then each member keeps the score and tier they hold now, and the tier counts above count them there. A score an admin changed keeps its score and tier until an admin changes it again.",
      ),
    ).toBeInTheDocument();

    const save = within(scoring).getByRole("button", { name: "Save weights" });
    expect(save).toBeDisabled();

    await user.clear(age);
    await user.type(age, "15");
    const total = within(scoring).getByText("95% of 100%");
    expect(total).toHaveClass("text-ggc-danger");
    // Review L4 on #5252 (round 3): the running total is read out as it moves.
    expect(total.closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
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
    // The server's set-up after the save: the line must show it, not the old one.
    h.getScoringConfig.mockResolvedValue({
      ...API_CONFIG,
      weights: API_CONFIG.weights.map((weight) =>
        weight.key === "conversion_count"
          ? { ...weight, percent: 45 }
          : weight.key === "account_age_days"
            ? { ...weight, percent: 15 }
            : weight,
      ),
    });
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
      await within(scoring).findByText(
        "Weights saved. They apply the next time each member's score is worked out.",
      ),
    ).toBeInTheDocument();
    expect(
      within(scoring).queryByRole("button", { name: "Save weights" }),
    ).toBeNull();
    // Review M2 on #5252: the set-up is read again and the line shows it.
    expect(await within(scoring).findByText("45%")).toBeInTheDocument();
    expect(within(scoring).getByText("15%")).toBeInTheDocument();
    expect(within(scoring).queryByText("40%")).toBeNull();
    // Review L3 on #5252: focus goes back to Edit.
    expect(within(scoring).getByRole("button", { name: "Edit" })).toHaveFocus();

    // Review L4 on #5252 (round 3): a new edit puts the last confirmation
    // away, and Cancel does not bring it back.
    await user.click(within(scoring).getByRole("button", { name: "Edit" }));
    await user.click(within(scoring).getByRole("button", { name: "Cancel" }));
    expect(within(scoring).queryByText(/^Weights saved\./)).toBeNull();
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
    // Untouched weights are not sent (review L4 on #5252).
    expect(h.saveScoringConfig.mock.calls[0][0]).not.toHaveProperty("weights");
    const refusal = await within(scoring).findByRole("alert");
    expect(refusal).toHaveTextContent("Not saved. tier names must be unique");
    // Review L4 on #5252 (round 2): Save weights turned off while it ran, so
    // the refusal takes focus rather than the page body.
    expect(refusal).toHaveFocus();
    // Still on edit mode, with what was typed.
    expect(within(scoring).getByLabelText("Bronze up to")).toHaveValue(250);

    await user.click(within(scoring).getByRole("button", { name: "Cancel" }));
    expect(within(scoring).queryByLabelText("Bronze up to")).toBeNull();
    // Review L3 on #5252: focus goes back to Edit, not the page body.
    expect(within(scoring).getByRole("button", { name: "Edit" })).toHaveFocus();
  });

  it("1C One member opened: score and tier, what it is made of, who changed it and why, and Change the score", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openMember(user, "jaruwat.t");
    // Review L4 on #5252 (round 3): the open member's row is marked.
    const listed = within(await membersTable()).getAllByRole("row");
    expect(listed[2]).toHaveAttribute("aria-current", "true");
    expect(listed[1]).not.toHaveAttribute("aria-current");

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
    expect(within(made).getByText(PARTS_NOTE)).toBeInTheDocument();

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
    // The note is drawn, greyed: the override stores no note yet (#5293).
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
    h.getCreditScoreAudit.mockResolvedValue([
      {
        ...AUDIT[1],
        fromScore: 690,
        toScore: 720,
        timestamp: "2026-01-02T03:00:00.000Z",
      },
      ...AUDIT,
    ]);
    await user.click(send);
    expect(h.putCreditScoreOverride).toHaveBeenCalledWith(JARUWAT.userId, {
      newScore: 720,
      reason: "Support adjustment",
    });
    const done = await within(panel).findByText(
      "Score changed from 690 to 720.",
    );
    // Review L3 on #5252: the button turns off, so focus moves to the words.
    expect(done).toHaveFocus();
    // Review M2 on #5252: History is read again and shows the change.
    expect(
      await within(history).findByText("720 · Support adjustment by ploy.k"),
    ).toBeInTheDocument();
    expect(within(change).getByLabelText("New score")).toHaveValue(null);
    expect(within(change).getByLabelText("Reason")).toHaveValue("");
    // The next change starts fresh: typing puts the confirmation away.
    await user.type(within(change).getByLabelText("New score"), "7");
    expect(
      within(panel).queryByText("Score changed from 690 to 720."),
    ).toBeNull();

    expect(
      within(panel).getByRole("link", { name: "Open member" }),
    ).toHaveAttribute("href", expect.stringContaining(JARUWAT.userId));
  });

  // Review M1 on #5252 (round 3): the API stores a GoGoPass member's score
  // with a 20% bonus on top (applyGoGoPassRatingBoost), and the detail read
  // sends the four parts only (#5294). The bonus is drawn, greyed, and both
  // notes say so, so nobody "corrects" the score down to the parts.
  it("1C for a GoGoPass member: the bonus is drawn greyed as waiting on the server, and the notes say the parts leave it out", async () => {
    h.getScoreDetail.mockResolvedValue({
      // 600 from the parts, plus the 120 bonus the read does not send.
      score: 720,
      tier: "Gold",
      breakdown: {
        ...BREAKDOWN,
        weighted_conversion: 0.24,
        weighted_spend: 0.06,
        weighted_referral: 0.18,
        weighted_age: 0.12,
        raw_total: 0.6,
        final_score: 600,
      },
    });
    const user = userEvent.setup();
    renderPage();
    const scoring = screen.getByRole("region", {
      name: "How a score is worked out",
    });
    expect(
      await within(scoring).findByText(
        "A GoGoPass member's score gets 20% on top, up to 1,000.",
      ),
    ).toBeInTheDocument();

    const panel = await openMember(user, "jaruwat.t");
    expect(await within(panel).findByText("720 of 1,000")).toBeInTheDocument();
    const made = within(panel).getByRole("region", {
      name: "What the score is made of",
    });
    for (const points of ["240", "60", "180", "120"]) {
      expect(within(made).getByText(points)).toBeInTheDocument();
    }
    const bonus = within(made).getByText("GoGoPass bonus · +20%");
    // Greyed: inside the waiting block, out of reach, with its words under it.
    expect(bonus.closest("[inert]")).not.toBeNull();
    expect(within(made).getByText("Waiting on the server")).toBeInTheDocument();
    expect(within(made).getByText(PARTS_NOTE)).toBeInTheDocument();
    // The API stores a changed score as typed and holds it (#4070 OD1), so
    // Change the score says no bonus is added on top.
    const change = within(panel).getByRole("region", {
      name: "Change the score",
    });
    expect(
      within(change).getByText(
        "The new score is stored as typed, with no GoGoPass bonus added, and it stays until an admin changes it again.",
      ),
    ).toBeInTheDocument();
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
    const refusal = await within(change).findByRole("alert");
    expect(refusal).toHaveTextContent("Not changed. Forbidden resource");
    // Review L4 on #5252 (round 2): Change score turned off while it ran, so
    // the refusal takes focus rather than the page body.
    expect(refusal).toHaveFocus();

    // A second try that goes through puts the refusal away.
    h.putCreditScoreOverride.mockResolvedValue({});
    await user.click(
      within(change).getByRole("button", { name: "Change score" }),
    );
    expect(
      await within(change).findByText("Score changed from 690 to 100."),
    ).toBeInTheDocument();
    expect(within(change).queryByRole("alert")).toBeNull();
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
    // Nothing to export.
    expect(screen.getByRole("button", { name: "Export (CSV)" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await membersTable()).toBeInTheDocument();
    expect(screen.getByLabelText("Score from")).toHaveValue(null);
    expect(lastListQuery()).toEqual({ page: 1, limit: 25 });
  });

  it("1D: a score range that ends below its start is not read", async () => {
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    await user.type(screen.getByLabelText("Score from"), "800");
    // The start alone settles first, so the read below is the one after it
    // (review M2 on #5252: the first, unfiltered read proved nothing).
    await waitFor(() =>
      expect(h.getCreditScorePage).toHaveBeenLastCalledWith({
        page: 1,
        limit: 25,
        minScore: 800,
      }),
    );
    await user.type(screen.getByLabelText("Score to"), "200");
    expect(await screen.findByText("Must be 800 or more.")).toBeInTheDocument();
    await waitFor(() =>
      expect(h.getCreditScorePage).toHaveBeenLastCalledWith({
        page: 1,
        limit: 25,
      }),
    );
    for (const [query] of h.getCreditScorePage.mock.calls) {
      expect(query).not.toHaveProperty("maxScore");
    }
  });

  it("Show on page 1 reads page 1 again at the size picked (#5707)", async () => {
    renderPage();
    await membersTable();
    expect(lastListQuery()).toEqual({ page: 1, limit: 25 });
    chooseShow(pagerNav("Members by score pages"), 10);
    await waitFor(() =>
      expect(lastListQuery()).toEqual({ page: 1, limit: 10 }),
    );
  });

  it("Show from page 2 reads page 1 at the size picked, never a page past the end (#5812 review r3, L6)", async () => {
    h.getCreditScorePage.mockImplementation(async () => ({
      rows: ROWS,
      total: 80,
      updatedSent: false,
    }));
    renderPage();
    await membersTable();
    fireEvent.click(
      within(pagerNav("Members by score pages")).getByRole("button", {
        name: "Next",
      }),
    );
    await waitFor(() =>
      expect(lastListQuery()).toEqual({ page: 2, limit: 25 }),
    );
    chooseShow(pagerNav("Members by score pages"), 50);
    await waitFor(() =>
      expect(lastListQuery()).toEqual({ page: 1, limit: 50 }),
    );
    expect(h.getCreditScorePage).not.toHaveBeenCalledWith({
      page: 2,
      limit: 50,
    });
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

  // Review L2 on #5252: an API without the counts route answers 400 (the
  // :userId route takes "summary"), not 404, so no status reads as waiting.
  it("a refused counts read shows the server's reason and Try again, never 0", async () => {
    h.getCreditScoresSummary.mockRejectedValue(serverError(404, "Cannot GET"));
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText("Could not load the tier counts"),
    ).toBeInTheDocument();
    expect(within(alert).getByText("Cannot GET")).toBeInTheDocument();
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
      "64f2a1c9e3b07d5a1c2e9f40,nattaya.s,nattaya@example.com,912,Platinum,Waiting on the server",
    );
    // Review L4 on #5252 (round 3): no username is an empty cell, never
    // "null", and the tier is in words, as on screen.
    expect(lines[3]).toBe(
      "6531e4b0c9a27f6d18e5b3a4,,suda.r@example.com,60,No tier,Waiting on the server",
    );
    expect(lines).toHaveLength(4);
  });

  // Review L4 on #5252 (round 3): the admin mock is marked as sample data.
  it("Sample data shows on the admin mock (no API address) and not on a real API", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");
    const mock = renderPage();
    expect(screen.getByText("Sample data")).toBeInTheDocument();
    await membersTable();
    mock.unmount();

    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    renderPage();
    await membersTable();
    expect(screen.queryByText("Sample data")).toBeNull();
  });

  // Review L4 on #5252 (round 3): a frame without its range is not drawn.
  it("the tier frames wait for the scoring set-up as well as the counts", async () => {
    const setUp = deferred<ScoringConfig>();
    h.getScoringConfig.mockReturnValue(setUp.promise);
    renderPage();
    await membersTable();
    await waitFor(() =>
      expect(h.getCreditScoresSummary).toHaveBeenCalledTimes(1),
    );
    expect(screen.getByText("Loading the tier counts")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Bronze/ })).toBeNull();

    setUp.resolve(API_CONFIG);
    const bronze = await screen.findByRole("button", { name: /^Bronze/ });
    expect(within(bronze).getByText("Score 0 to 200")).toBeInTheDocument();
    expect(within(bronze).getByText("9,812")).toBeInTheDocument();
  });

  // Review L4 on #5252 (round 3): the range clears with the rest, so no
  // read goes out with the old range after Clear filters.
  it("Clear filters clears the score range at once, with the search", async () => {
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    await user.type(screen.getByLabelText("Score from"), "950");
    await user.type(
      screen.getByRole("searchbox", { name: "Search members" }),
      "nattaya",
    );
    expect(
      await screen.findByText("No member matches these filters"),
    ).toBeInTheDocument();
    expect(lastListQuery()).toMatchObject({ minScore: 950, search: "nattaya" });
    const before = h.getCreditScorePage.mock.calls.length;

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await membersTable()).toBeInTheDocument();
    await waitFor(() =>
      expect(lastListQuery()).toEqual({ page: 1, limit: 25 }),
    );
    for (const [query] of h.getCreditScorePage.mock.calls.slice(before)) {
      expect(query).not.toHaveProperty("minScore");
    }
  });

  // Review M2 on #5252: the board behaviours a mutant could drop unseen.
  it("a new filter starts the list at page 1", async () => {
    const many = Array.from({ length: 45 }, (_, index) =>
      row({
        userId: `65000000000000000000${String(index).padStart(4, "0")}`,
        username: `member.${index}`,
        score: 1000 - index * 10,
        tier: index % 2 === 0 ? "Gold" : "Silver",
      }),
    );
    h.getCreditScorePage.mockImplementation(async (query: ListQuery) => {
      const picked = many.filter((item) => matches(item, query));
      const start = (Number(query.page) - 1) * 25;
      return {
        rows: picked.slice(start, start + 25),
        total: picked.length,
        updatedSent: false,
      };
    });
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastListQuery()).toMatchObject({ page: 2 }));

    await user.click(await screen.findByRole("button", { name: /^Gold/ }));
    await waitFor(() =>
      expect(h.getCreditScorePage).toHaveBeenLastCalledWith({
        page: 1,
        limit: 25,
        tier: "Gold",
      }),
    );
    for (const [query] of h.getCreditScorePage.mock.calls) {
      expect(query, "page 2 of the new filter was asked for").not.toEqual({
        page: 2,
        limit: 25,
        tier: "Gold",
      });
    }
  });

  it("Clear filters clears the pressed tier and the search too", async () => {
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    const gold = await screen.findByRole("button", { name: /^Gold/ });
    await user.click(gold);
    // Review L4 on #5252 (round 3): the search is sent trimmed.
    await user.type(
      screen.getByRole("searchbox", { name: "Search members" }),
      "  nattaya  ",
    );
    expect(
      await screen.findByText("No member matches these filters"),
    ).toBeInTheDocument();
    expect(lastListQuery()).toMatchObject({ tier: "Gold", search: "nattaya" });

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await membersTable()).toBeInTheDocument();
    // The search moved the counts, so the frames were drawn again.
    expect(
      await screen.findByRole("button", { name: /^Gold/ }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByRole("searchbox", { name: "Search members" }),
    ).toHaveValue("");
    await waitFor(() =>
      expect(h.getCreditScorePage).toHaveBeenLastCalledWith({
        page: 1,
        limit: 25,
      }),
    );
  });

  it("Change score sends once on a double press", async () => {
    const answer = deferred<unknown>();
    h.putCreditScoreOverride.mockReturnValue(answer.promise);
    const user = userEvent.setup();
    renderPage();
    const panel = await openMember(user, "jaruwat.t");
    const change = within(panel).getByRole("region", {
      name: "Change the score",
    });
    await user.type(within(change).getByLabelText("New score"), "720");
    await user.selectOptions(within(change).getByLabelText("Reason"), "Other");
    const send = within(change).getByRole("button", { name: "Change score" });
    await user.click(send);
    await user.click(send);
    expect(h.putCreditScoreOverride).toHaveBeenCalledTimes(1);
    // Review L4 on #5252 (round 3): the score and reason cannot move while
    // the change runs, so the confirmation names what was sent.
    expect(within(change).getByLabelText("New score")).toBeDisabled();
    expect(within(change).getByLabelText("Reason")).toBeDisabled();
    answer.resolve({});
    expect(
      await within(panel).findByText("Score changed from 690 to 720."),
    ).toBeInTheDocument();
    expect(h.putCreditScoreOverride).toHaveBeenCalledTimes(1);
  });

  it("Save weights sends once on a double press", async () => {
    const answer = deferred<void>();
    h.saveScoringConfig.mockReturnValue(answer.promise);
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
    const save = within(scoring).getByRole("button", { name: "Save weights" });
    await user.click(save);
    await user.click(save);
    expect(h.saveScoringConfig).toHaveBeenCalledTimes(1);
    // Review L4 on #5252 (round 3): nothing can be typed or cancelled while
    // the save runs, so what is saved is what is on screen.
    expect(
      within(scoring).getByRole("button", { name: "Cancel" }),
    ).toBeDisabled();
    expect(within(scoring).getByLabelText("Transactions (%)")).toBeDisabled();
    expect(within(scoring).getByLabelText("Account age (%)")).toBeDisabled();
    expect(bronze).toBeDisabled();
    expect(within(scoring).getByLabelText("Gold up to")).toBeDisabled();
    answer.resolve();
    // Review L2 on #5252 (round 3): only a tier limit moved, so the
    // confirmation names the tier limits, not the weights.
    expect(
      await within(scoring).findByText(
        "Tier limits saved. They apply the next time each member's score is worked out; until then each member keeps the tier they hold now.",
      ),
    ).toBeInTheDocument();
    expect(within(scoring).queryByText(/^Weights saved/)).toBeNull();
    expect(h.saveScoringConfig).toHaveBeenCalledTimes(1);
  });

  // Review L1 on #5252: the previous filter's answer stays on screen while
  // the new one loads, but it is never exported or described as the new one.
  it("while a new filter loads, Export is off and the list is busy; then it exports the new answer", async () => {
    const user = userEvent.setup();
    renderPage();
    const table = await membersTable();
    const gold = deferred<{
      rows: CreditRow[];
      total: number;
      updatedSent: boolean;
    }>();
    h.getCreditScorePage.mockReturnValue(gold.promise);
    await user.click(await screen.findByRole("button", { name: /^Gold/ }));
    const exportButton = screen.getByRole("button", { name: "Export (CSV)" });
    await waitFor(() => expect(exportButton).toBeDisabled());
    expect(table.closest("[aria-busy]")).toHaveAttribute("aria-busy", "true");
    await user.click(exportButton);
    expect(h.downloadCsv).not.toHaveBeenCalled();

    gold.resolve({ rows: [JARUWAT], total: 1, updatedSent: false });
    await waitFor(() => expect(exportButton).toBeEnabled());
    expect((await membersTable()).closest("[aria-busy]")).toHaveAttribute(
      "aria-busy",
      "false",
    );
    await user.click(exportButton);
    const [, csv] = h.downloadCsv.mock.calls[0] as [string, string];
    expect(csv.split("\r\n")).toHaveLength(2);
    expect(csv).toContain("jaruwat.t");
    expect(csv).not.toContain("nattaya");
  });

  it("while a new filter loads, the last filter's No match words are not shown for it", async () => {
    const user = userEvent.setup();
    serveList([NATTAYA]);
    renderPage();
    await membersTable();
    await user.click(await screen.findByRole("button", { name: /^Gold/ }));
    expect(
      await screen.findByText("Nobody is in Gold today."),
    ).toBeInTheDocument();

    const silver = deferred<{
      rows: CreditRow[];
      total: number;
      updatedSent: boolean;
    }>();
    h.getCreditScorePage.mockReturnValue(silver.promise);
    await user.click(screen.getByRole("button", { name: /^Silver/ }));
    await waitFor(() =>
      expect(screen.getByText("Loading members")).toBeInTheDocument(),
    );
    expect(screen.queryByText(/^Nobody is in/)).toBeNull();
    expect(screen.queryByText("No member in this tier")).toBeNull();

    silver.resolve({ rows: [], total: 0, updatedSent: false });
    expect(
      await screen.findByText("Nobody is in Silver today."),
    ).toBeInTheDocument();
  });

  it("an answer with no rows on its page shows the loading rows while the next read is on its way, not an empty table", async () => {
    h.getCreditScorePage.mockResolvedValue({
      rows: [],
      total: 25,
      updatedSent: false,
    });
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    const next = deferred<{
      rows: CreditRow[];
      total: number;
      updatedSent: boolean;
    }>();
    h.getCreditScorePage.mockReturnValue(next.promise);
    await user.click(await screen.findByRole("button", { name: /^Gold/ }));
    expect(await screen.findByText("Loading members")).toBeInTheDocument();
    expect(
      screen.queryByRole("table", { name: "Members by score" }),
    ).toBeNull();
    next.resolve({ rows: [JARUWAT], total: 1, updatedSent: false });
    expect(await screen.findByText("jaruwat.t")).toBeInTheDocument();
  });

  // Review L4 on #5252: 1/3 each is valid on the API (within its 0.001).
  it("1B: stored weights that read 99.99% do not block a tier-only save, and are not sent", async () => {
    h.getScoringConfig.mockResolvedValue({
      ...API_CONFIG,
      weights: API_CONFIG.weights.map((weight) => ({
        ...weight,
        percent: weight.key === "account_age_days" ? 0 : 33.33,
      })),
    });
    h.saveScoringConfig.mockResolvedValue(undefined);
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
    expect(within(scoring).getByText("99.99% of 100%")).not.toHaveClass(
      "text-ggc-danger",
    );
    const save = within(scoring).getByRole("button", { name: "Save weights" });
    expect(save).toBeEnabled();
    await user.click(save);
    expect(h.saveScoringConfig).toHaveBeenCalledTimes(1);
    expect(h.saveScoringConfig.mock.calls[0][0]).not.toHaveProperty("weights");

    // Touching a weight brings the 100% rule back.
    await user.click(
      await within(scoring).findByRole("button", { name: "Edit" }),
    );
    const age = within(scoring).getByLabelText("Account age (%)");
    await user.clear(age);
    await user.type(age, "0.02");
    expect(within(scoring).getByText("100.01% of 100%")).toHaveClass(
      "text-ggc-danger",
    );
    expect(
      within(scoring).getByRole("button", { name: "Save weights" }),
    ).toBeDisabled();
  });

  // Review L5 on #5252, then #5326 (founder decision, 2 Nov 2026): one global
  // set-up scores every market, so Edit is head office's. A region lead and a
  // country admin see it read only, with the note; Change score stays.
  it.each<[string, "region" | "country"]>([
    ["a region lead", "region"],
    ["a Super Admin scoped to one country", "country"],
  ])(
    "%s sees no Edit and the head-office note; Change score stays",
    async (_label, scope) => {
      h.perms.scope = scope;
      const user = userEvent.setup();
      renderPage();
      const scoring = screen.getByRole("region", {
        name: "How a score is worked out",
      });
      await within(scoring).findByText("Transactions");
      expect(
        within(scoring).queryByRole("button", { name: "Edit" }),
      ).toBeNull();
      expect(within(scoring).getByText(HEAD_OFFICE_NOTE)).toBeInTheDocument();
      const panel = await openMember(user, "jaruwat.t");
      expect(
        within(panel).getByRole("button", { name: "Change score" }),
      ).toBeInTheDocument();
    },
  );

  it("head office sees Edit and no head-office note", async () => {
    renderPage();
    const scoring = screen.getByRole("region", {
      name: "How a score is worked out",
    });
    await within(scoring).findByText("Transactions");
    expect(
      within(scoring).getByRole("button", { name: "Edit" }),
    ).toBeInTheDocument();
    expect(within(scoring).queryByText(HEAD_OFFICE_NOTE)).toBeNull();
  });

  it("a viewer in a region > no Edit and no head-office note, as the role is the reason", async () => {
    h.perms.apiRole = "viewer";
    h.perms.scope = "region";
    renderPage();
    const scoring = screen.getByRole("region", {
      name: "How a score is worked out",
    });
    await within(scoring).findByText("Transactions");
    expect(within(scoring).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(within(scoring).queryByText(HEAD_OFFICE_NOTE)).toBeNull();
  });

  // Review M1 on #5252 (round 2): the guards around Change the score.
  it("1C: opening another member starts Change the score empty, so one press never changes the wrong member", async () => {
    const user = userEvent.setup();
    renderPage();
    let panel = await openMember(user, "jaruwat.t");
    let change = within(panel).getByRole("region", {
      name: "Change the score",
    });
    await user.type(within(change).getByLabelText("New score"), "100");
    await user.selectOptions(within(change).getByLabelText("Reason"), "Other");
    h.putCreditScoreOverride.mockRejectedValue(
      serverError(400, "reason should not be empty"),
    );
    await user.click(
      within(change).getByRole("button", { name: "Change score" }),
    );
    expect(await within(change).findByRole("alert")).toBeInTheDocument();
    await user.clear(within(change).getByLabelText("New score"));
    await user.type(within(change).getByLabelText("New score"), "720");
    await user.selectOptions(
      within(change).getByLabelText("Reason"),
      "Goodwill",
    );

    panel = await openMember(user, "nattaya.s");
    change = within(panel).getByRole("region", { name: "Change the score" });
    expect(within(change).getByLabelText("New score")).toHaveValue(null);
    expect(within(change).getByLabelText("Reason")).toHaveValue("");
    expect(within(change).queryByRole("alert")).toBeNull();
    expect(
      within(change).getByRole("button", { name: "Change score" }),
    ).toBeDisabled();
    expect(h.putCreditScoreOverride).toHaveBeenCalledTimes(1);
    expect(h.putCreditScoreOverride).not.toHaveBeenCalledWith(
      NATTAYA.userId,
      expect.anything(),
    );
  });

  it("1C on a set-up whose top score is 800: the score, New score and the points are out of 800", async () => {
    h.getScoringConfig.mockResolvedValue(CONFIG_800);
    const user = userEvent.setup();
    renderPage();
    const panel = await openMember(user, "jaruwat.t");
    expect(await within(panel).findByText("690 of 800")).toBeInTheDocument();
    expect(within(panel).getByText("Gold (501 to 700)")).toBeInTheDocument();
    const made = within(panel).getByRole("region", {
      name: "What the score is made of",
    });
    // 0.33, 0.05, 0.21 and 0.1 of 800.
    for (const points of ["264", "40", "168", "80"]) {
      expect(within(made).getByText(points)).toBeInTheDocument();
    }

    const change = within(panel).getByRole("region", {
      name: "Change the score",
    });
    const score = within(change).getByLabelText("New score");
    expect(within(change).getByText("From 0 to 800.")).toBeInTheDocument();
    await user.type(score, "801");
    await user.selectOptions(within(change).getByLabelText("Reason"), "Other");
    expect(
      within(change).getByText("A whole number from 0 to 800."),
    ).toBeInTheDocument();
    const send = within(change).getByRole("button", { name: "Change score" });
    expect(send).toBeDisabled();

    await user.clear(score);
    await user.type(score, "800");
    expect(send).toBeEnabled();
    h.putCreditScoreOverride.mockResolvedValue({});
    await user.click(send);
    expect(h.putCreditScoreOverride).toHaveBeenCalledWith(JARUWAT.userId, {
      newScore: 800,
      reason: "Other",
    });
  });

  it("on a set-up whose top score is 800: Score to and the top tier stop at 800", async () => {
    h.getScoringConfig.mockResolvedValue(CONFIG_800);
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    const scoring = screen.getByRole("region", {
      name: "How a score is worked out",
    });
    // Review M1 on #5252 (round 3): the bonus is capped at the stored top.
    expect(
      await within(scoring).findByText(
        "A GoGoPass member's score gets 20% on top, up to 800.",
      ),
    ).toBeInTheDocument();
    // Review L4 on #5252 (round 3): each score bar is measured against the
    // stored top score: 690 of 800 is 86.25% full, and 912 fills it.
    const listed = within(await membersTable()).getAllByRole("row");
    const bar = (line: HTMLElement) =>
      within(line)
        .getAllByRole("cell")[2]
        .querySelector<HTMLElement>('[aria-hidden="true"] > span');
    expect(bar(listed[2])?.style.width).toBe("86.25%");
    expect(bar(listed[1])?.style.width).toBe("100%");
    await user.click(
      await within(scoring).findByRole("button", { name: "Edit" }),
    );
    expect(within(scoring).getByLabelText("Platinum up to")).toHaveValue(800);

    await user.type(screen.getByLabelText("Score to"), "900");
    expect(
      await screen.findByText("A whole number from 0 to 800."),
    ).toBeInTheDocument();
    // The search settles after the range, so its read shows what the range
    // settled to: no bound past the top score.
    await user.type(
      screen.getByRole("searchbox", { name: "Search members" }),
      "a",
    );
    await waitFor(() => expect(lastListQuery()).toMatchObject({ search: "a" }));
    expect(lastListQuery()).not.toHaveProperty("maxScore");

    await user.clear(screen.getByLabelText("Score to"));
    await user.type(screen.getByLabelText("Score to"), "800");
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ maxScore: 800 }),
    );
  });

  it("1C: after a change, the panel's score and the list show the new score", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openMember(user, "jaruwat.t");
    expect(
      await within(panel).findByText(/^Credit score 690 · Gold/),
    ).toBeInTheDocument();
    const change = within(panel).getByRole("region", {
      name: "Change the score",
    });
    await user.type(within(change).getByLabelText("New score"), "720");
    await user.selectOptions(
      within(change).getByLabelText("Reason"),
      "Goodwill",
    );

    // The server after the change.
    h.putCreditScoreOverride.mockResolvedValue({});
    h.getScoreDetail.mockResolvedValue({
      score: 720,
      tier: "Gold",
      breakdown: BREAKDOWN,
    });
    serveList([NATTAYA, { ...JARUWAT, score: 720 }, NO_NAME]);
    await user.click(
      within(change).getByRole("button", { name: "Change score" }),
    );
    expect(
      await within(panel).findByText(/^Credit score 720 · Gold/),
    ).toBeInTheDocument();
    expect(within(panel).getByText("720 of 1,000")).toBeInTheDocument();
    expect(within(panel).queryByText("690 of 1,000")).toBeNull();
    const table = await membersTable();
    await waitFor(() =>
      expect(
        within(within(table).getAllByRole("row")[2]).getByText("720"),
      ).toBeInTheDocument(),
    );
  });

  // Review L3 on #5252 (round 2): the API has no upper bound on a new score,
  // so the page must not check one against a top score it has not read.
  it("1C: while the scoring set-up loads or failed, Change the score stays off", async () => {
    const setUp = deferred<ScoringConfig>();
    h.getScoringConfig.mockReturnValue(setUp.promise);
    const user = userEvent.setup();
    renderPage();
    const panel = await openMember(user, "jaruwat.t");
    const change = within(panel).getByRole("region", {
      name: "Change the score",
    });
    const score = within(change).getByLabelText("New score");
    expect(score).toBeDisabled();
    expect(within(change).getByLabelText("Reason")).toBeDisabled();
    expect(
      within(change).getByRole("button", { name: "Change score" }),
    ).toBeDisabled();
    expect(
      within(change).getByText("Turns on once the scoring set-up loads."),
    ).toBeInTheDocument();
    // No top score is claimed before it is read.
    expect(await within(panel).findByText("690")).toBeInTheDocument();
    expect(within(panel).queryByText(/ of 1,000$/)).toBeNull();

    setUp.resolve(CONFIG_800);
    await waitFor(() => expect(score).toBeEnabled());
    expect(within(change).getByText("From 0 to 800.")).toBeInTheDocument();
    expect(within(panel).getByText("690 of 800")).toBeInTheDocument();
  });

  it("1C: when the scoring set-up could not load, Change the score stays off", async () => {
    h.getScoringConfig.mockRejectedValue(serverError(503));
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Could not load how a score is worked out");
    const panel = await openMember(user, "jaruwat.t");
    const change = within(panel).getByRole("region", {
      name: "Change the score",
    });
    expect(within(change).getByLabelText("New score")).toBeDisabled();
    expect(
      within(change).getByRole("button", { name: "Change score" }),
    ).toBeDisabled();
    expect(
      within(change).getByText("Turns on once the scoring set-up loads."),
    ).toBeInTheDocument();
  });

  // Review L1 on #5252 (round 2): the last filter's counts are not this
  // filter's, so the frames load while the list does.
  it("while a new filter's counts load, the frames show loading, not the last filter's counts", async () => {
    const user = userEvent.setup();
    renderPage();
    const bronze = await screen.findByRole("button", { name: /^Bronze/ });
    await waitFor(() =>
      expect(within(bronze).getByText("9,812")).toBeInTheDocument(),
    );

    const counts = deferred<{
      summary: Omit<typeof SUMMARY.summary, "counts"> & {
        counts: Record<string, number>;
      };
    }>();
    h.getCreditScoresSummary.mockReturnValue(counts.promise);
    await user.type(
      screen.getByRole("searchbox", { name: "Search members" }),
      "nattaya",
    );
    expect(
      await screen.findByText("Loading the tier counts"),
    ).toBeInTheDocument();
    expect(screen.queryByText("9,812")).toBeNull();
    expect(h.getCreditScoresSummary).toHaveBeenLastCalledWith({
      search: "nattaya",
    });

    counts.resolve({
      summary: { ...SUMMARY.summary, counts: { Platinum: 1 } },
    });
    const platinum = await screen.findByRole("button", { name: /^Platinum/ });
    expect(within(platinum).getByText("1")).toBeInTheDocument();
    expect(within(platinum).getByText("member")).toBeInTheDocument();
    expect(screen.queryByText("Loading the tier counts")).toBeNull();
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

describe("D3 (#3667): a member is named by username, else the user ID", () => {
  it("a member with no username: the Member cell is the kit's user ID alone with Copy user ID, never the email or a placeholder", async () => {
    renderPage();
    const rows = within(await membersTable())
      .getAllByRole("row")
      .slice(1);
    const cell = within(rows[2]).getAllByRole("cell")[0];
    // The ID once, with the kit's own words on its one copy button.
    expect(within(cell).getAllByText(NO_NAME.userId)).toHaveLength(1);
    expect(within(cell).getAllByRole("button")).toHaveLength(1);
    expect(
      within(cell).getByRole("button", { name: "Copy user ID" }),
    ).toBeInTheDocument();
    // No bold name line: no placeholder, no email, and the ID never stands
    // in for the name.
    expect(cell.querySelector(".font-bold")).toBeNull();
    expect(cell.textContent).toBe(NO_NAME.userId);
    // A member with a username keeps it, in bold over the ID.
    const named = within(rows[0]).getAllByRole("cell")[0];
    expect(within(named).getByText("nattaya.s")).toHaveClass("font-bold");
    expect(
      within(named).getByRole("button", { name: "Copy user ID of nattaya.s" }),
    ).toBeInTheDocument();
  });

  it("the panel of a member with no username is titled by the user ID, and its copy button says Copy user ID", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openMember(user, NO_NAME.userId);
    expect(
      within(panel).getByRole("heading", { level: 2, name: NO_NAME.userId }),
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("button", { name: "Copy user ID" }),
    ).toBeInTheDocument();
    expect(
      within(panel).queryByRole("button", { name: /^Copy user ID of / }),
    ).toBeNull();
    expect(panel.textContent).not.toContain(NO_NAME.email);
    expect(panel.textContent).not.toMatch(/username|unknown member/i);
  });

  it("the panel of a member with a username names it on the title and the copy button", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openMember(user, "jaruwat.t");
    expect(
      within(panel).getByRole("heading", { level: 2, name: "jaruwat.t" }),
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("button", { name: "Copy user ID of jaruwat.t" }),
    ).toBeInTheDocument();
    expect(panel.textContent).not.toContain(JARUWAT.email);
  });

  it("the View button and the panel title use the shared words: the username, else the user ID, else 'the member'", () => {
    expect(memberTitle(JARUWAT)).toBe("jaruwat.t");
    expect(memberTitle(NO_NAME)).toBe(NO_NAME.userId);
    // An answer row with no ID is never named by an empty string or its email.
    expect(memberTitle(row({ userId: "", email: "suda.r@example.com" }))).toBe(
      "the member",
    );
  });
});

describe("Credit score below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("draws one card per member with the email, score and tier, and View in its action group", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();

    const list = await screen.findByRole("list", { name: "Members by score" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(ROWS.length);

    const card = stackedCard(list, "Score of nattaya.s");
    expect(card.fact("email").textContent).toContain("nattaya@example.com");
    expect(card.fact("score").textContent).toContain("912");
    expect(card.fact("tier").textContent).toContain("Platinum");
    expect(
      within(card.actions()).getByRole("button", { name: "View nattaya.s" }),
    ).toBeInTheDocument();
  });

  it("opens the member's panel from the card's View", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const user = userEvent.setup();
    const list = await screen.findByRole("list", { name: "Members by score" });
    await user.click(
      within(stackedCard(list, "Score of jaruwat.t").actions()).getByRole(
        "button",
        { name: "View jaruwat.t" },
      ),
    );
    expect(
      screen.getByRole("dialog", { name: "jaruwat.t" }),
    ).toBeInTheDocument();
  });

  it("keeps the table from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    expect(await membersTable()).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Members by score" })).toBeNull();
  });
});
