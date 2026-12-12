// @vitest-environment happy-dom
/**
 * Credit score, redesign page 25 (#4211): one render test per drawn board
 * (1A to 1F), the role rules for Edit and Change the score, the server's
 * words for a refusal, accessible names, and Escape.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kitActions } from "@/redesign/testing/errorKit";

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

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { stackedCard } from "@/redesign/testing/stackedCards";
import { address, lagAddress, startAt } from "../testing/addressHistory";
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

function serverError(
  status: number,
  message?: string,
  headers?: Record<string, string>,
) {
  return {
    status,
    data: message ? { statusCode: status, message } : {},
    headers,
  };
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
  startAt("/credit-score");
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
    expect(refusal).toHaveTextContent(
      "Not done: the server did not accept what was sent.",
    );
    expect(refusal).toHaveTextContent("tier names must be unique");
    expect(refusal).not.toHaveTextContent("Not saved.");
    // The kit takes focus only when it has left an enabled control. A settled
    // save turns Save weights back on, so focus stays off the page body.
    expect(document.activeElement).not.toBe(document.body);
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
    expect(refusal).toHaveTextContent("Forbidden resource");
    expect(refusal).not.toHaveTextContent("Not changed.");
    expect(refusal).toHaveClass("text-ggc-ink-muted");
    expect(
      within(change).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    // The kit leaves focus on an enabled control and never parks it on body.
    expect(document.activeElement).not.toBe(document.body);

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
    const section = screen.getByRole("region", { name: "Members by score" });
    const alert = await within(section).findByRole("alert");
    expect(
      within(alert).getByText("Could not load the credit scores."),
    ).toBeInTheDocument();
    expect(
      within(alert).getByText("Could not load. No answer came back."),
    ).toBeInTheDocument();
    expect(
      within(alert).queryByText(
        "The server did not answer. Try again in a moment.",
      ),
    ).toBeNull();
    serveList();
    await user.click(
      within(alert.parentElement!.parentElement!).getByRole("button", {
        name: "Try again",
      }),
    );
    expect(await membersTable()).toBeInTheDocument();
  });

  // Review L2 on #5252: an API without the counts route answers 400 (the
  // :userId route takes "summary"), not 404, so no status reads as waiting.
  it("a refused counts read shows the server's reason and Try again, never 0", async () => {
    h.getCreditScoresSummary.mockRejectedValue(serverError(404, "Cannot GET"));
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText("Could not load the tier counts."),
    ).toBeInTheDocument();
    expect(
      within(alert).getByText("It was moved or removed."),
    ).toBeInTheDocument();
    expect(within(alert).getByText("Cannot GET")).toBeInTheDocument();
    expect(
      within(alert.parentElement!.parentElement!).getByRole("link", {
        name: "Back to the list",
      }),
    ).toHaveAttribute("href", "/credit-score");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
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
    await screen.findByText("Could not load how a score is worked out.");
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
    // The frames show loading as soon as the new filter renders, but React
    // Query asks for that filter's counts from an effect that React runs in a
    // later task, so findByText can return first. Wait for the request rather
    // than reading the last call at once (#9186).
    await waitFor(() =>
      expect(h.getCreditScoresSummary).toHaveBeenLastCalledWith({
        search: "nattaya",
      }),
    );

    counts.resolve({
      summary: { ...SUMMARY.summary, counts: { Platinum: 1 } },
    });
    const platinum = await screen.findByRole("button", { name: /^Platinum/ });
    expect(within(platinum).getByText("1")).toBeInTheDocument();
    expect(within(platinum).getByText("member")).toBeInTheDocument();
    expect(screen.queryByText("Loading the tier counts")).toBeNull();
    // No request after the first filtered one drops the filter. Every call
    // now gets the same promise, so the frames would look the same if one
    // did; only the list of calls shows it.
    const queries = h.getCreditScoresSummary.mock.calls.map(([query]) => query);
    const first = queries.findIndex((query) => query?.search === "nattaya");
    expect(first).not.toBe(-1);
    const fromFirst = queries.slice(first);
    expect(fromFirst).toEqual(fromFirst.map(() => ({ search: "nattaya" })));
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

const REF_ID = "11111111-1111-4111-8111-111111111111";
const LIST_HREF = "/credit-score";

/** The kit's buttons sit beside the alert, not inside it. */
describe("Credit score error kit (#5710 E5)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function membersSection() {
    return screen.findByRole("region", { name: "Members by score" });
  }

  it.each([
    [403, "Scores are closed to you.", "Scores are closed to you."],
    [401, "jwt expired", "Your session ended."],
    [404, "That list is gone", "It was moved or removed."],
    [409, "Score list changed", "Someone changed it since you opened it."],
    [
      422,
      "page must be a number",
      "Could not load. The server did not accept the request.",
    ],
  ] as const)(
    "the member list draws a %s with the kit",
    async (status, message, title) => {
      h.getCreditScorePage.mockRejectedValue(serverError(status, message));
      const user = userEvent.setup();
      renderPage();
      const section = await membersSection();
      const alert = await within(section).findByRole("alert");
      expect(alert).toHaveTextContent("Could not load the credit scores.");
      expect(alert).toHaveTextContent(title);
      expect(document.activeElement).not.toBe(document.body);
      if (status === 403) {
        expect(alert).toHaveClass("text-ggc-ink-muted");
        expect(alert).not.toHaveTextContent("jwt expired");
        expect(
          within(section).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
      if (status === 401) {
        expect(alert).toHaveTextContent("Sign in again.");
        expect(alert).not.toHaveTextContent("jwt expired");
        expect(
          kitActions(alert).getByRole("link", { name: /Sign in/ }),
        ).toBeInTheDocument();
        expect(
          kitActions(alert).getByRole("button", { name: "Try again" }),
        ).toBeInTheDocument();
      }
      if (status === 404) {
        expect(
          kitActions(alert).getByRole("link", { name: "Back to the list" }),
        ).toHaveAttribute("href", LIST_HREF);
        expect(
          within(section).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
      if (status === 409) {
        const calls = h.getCreditScorePage.mock.calls.length;
        serveList();
        await user.click(
          kitActions(alert).getByRole("button", { name: "Reload" }),
        );
        await waitFor(() =>
          expect(h.getCreditScorePage.mock.calls.length).toBeGreaterThan(calls),
        );
        expect(
          within(section).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
      if (status === 422) {
        expect(alert).toHaveTextContent("page must be a number");
        expect(
          within(section).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
    },
  );

  it("a 5xx on the member list shows the server's words and the Ref outside the alert", async () => {
    h.getCreditScorePage.mockRejectedValue(
      serverError(500, "Database is busy", { "x-request-id": REF_ID }),
    );
    renderPage();
    const section = await membersSection();
    const alert = await within(section).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Database is busy");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(section.textContent).toContain(`Ref: ${REF_ID}`);
    expect(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    ).toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("an offline member list says you are offline and is not an alert", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    h.getCreditScorePage.mockRejectedValue(new Error("offline"));
    renderPage();
    const section = await membersSection();
    expect(
      await within(section).findByText("You are offline."),
    ).toBeInTheDocument();
    expect(within(section).queryByRole("alert")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a 429 on the member list keeps the wait in the status region that was already there", async () => {
    let rejectList: (error: unknown) => void = () => {};
    h.getCreditScorePage.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectList = reject;
      }),
    );
    renderPage();
    const section = await membersSection();
    await within(section).findByText("Loading members");
    const status = within(section)
      .getAllByRole("status")
      .find((node) => node.textContent?.trim() === "");
    expect(status).toBeTruthy();
    const search = within(section).getByRole("searchbox", {
      name: "Search members",
    });
    search.focus();
    rejectList(serverError(429, "Slow down", { "retry-after": "3" }));
    await waitFor(() =>
      expect(status).toHaveTextContent("Too many requests right now."),
    );
    expect(status?.isConnected).toBe(true);
    expect(search).toHaveFocus();
    expect(
      within(section).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a refused member list leaves the tier counts up", async () => {
    h.getCreditScorePage.mockRejectedValue(
      serverError(403, "Scores are closed to you."),
    );
    renderPage();
    const bronze = await screen.findByRole("button", { name: /^Bronze/ });
    expect(within(bronze).getByText("9,812")).toBeInTheDocument();
    const section = await membersSection();
    const alert = await within(section).findByRole("alert");
    expect(alert).toHaveClass("text-ggc-ink-muted");
    expect(within(section).queryByRole("table")).toBeNull();
  });

  it("a refused scoring set-up leaves the member list up", async () => {
    h.getScoringConfig.mockRejectedValue(
      serverError(403, "Weights are closed to you."),
    );
    renderPage();
    expect(await membersTable()).toBeInTheDocument();
    const scoring = screen.getByRole("region", {
      name: "How a score is worked out",
    });
    const alert = await within(scoring).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load how a score is worked out.",
    );
    expect(alert).toHaveTextContent("Weights are closed to you.");
    expect(alert).toHaveClass("text-ggc-ink-muted");
    expect(
      within(scoring).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 5xx on the scoring set-up shows the Ref outside the alert", async () => {
    h.getScoringConfig.mockRejectedValue(
      serverError(503, "Weights store is down", { "x-request-id": REF_ID }),
    );
    renderPage();
    const scoring = screen.getByRole("region", {
      name: "How a score is worked out",
    });
    const alert = await within(scoring).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Weights store is down");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(scoring.textContent).toContain(`Ref: ${REF_ID}`);
  });

  it("a 429 on the scoring set-up stays in the status region", async () => {
    let rejectConfig: (error: unknown) => void = () => {};
    h.getScoringConfig.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectConfig = reject;
      }),
    );
    renderPage();
    const scoring = screen.getByRole("region", {
      name: "How a score is worked out",
    });
    await within(scoring).findByText("Loading how a score is worked out");
    const status = within(scoring)
      .getAllByRole("status")
      .find((node) => node.textContent?.trim() === "");
    const search = screen.getByRole("searchbox", { name: "Search members" });
    search.focus();
    rejectConfig(serverError(429, "Slow down", { "retry-after": "2" }));
    await waitFor(() =>
      expect(status).toHaveTextContent("Too many requests right now."),
    );
    expect(status?.isConnected).toBe(true);
    expect(search).toHaveFocus();
  });

  async function editWeights(user: ReturnType<typeof userEvent.setup>) {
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
    return scoring;
  }

  it("a refused save keeps the draft and offers no Try again", async () => {
    const user = userEvent.setup();
    const scoring = await editWeights(user);
    h.saveScoringConfig.mockRejectedValue(
      serverError(403, "Only head office can save weights."),
    );
    await user.click(
      within(scoring).getByRole("button", { name: "Save weights" }),
    );
    const alert = await within(scoring).findByRole("alert");
    expect(alert).toHaveTextContent("Only head office can save weights.");
    expect(alert).toHaveClass("text-ggc-ink-muted");
    expect(
      within(scoring).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(within(scoring).getByLabelText("Bronze up to")).toHaveValue(250);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a 401 on save says the session ended and keeps the draft", async () => {
    const user = userEvent.setup();
    const scoring = await editWeights(user);
    h.saveScoringConfig.mockRejectedValue(serverError(401, "jwt expired"));
    await user.click(
      within(scoring).getByRole("button", { name: "Save weights" }),
    );
    const alert = await within(scoring).findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended.");
    expect(alert).toHaveTextContent(
      "Sign in again. Your draft stays on this page.",
    );
    expect(alert).not.toHaveTextContent("jwt expired");
    expect(
      kitActions(alert).getByRole("link", { name: /Sign in/ }),
    ).toBeInTheDocument();
    expect(within(scoring).getByLabelText("Bronze up to")).toHaveValue(250);
  });

  it("a 409 on save reloads by sending the same draft again", async () => {
    const user = userEvent.setup();
    const scoring = await editWeights(user);
    h.saveScoringConfig.mockRejectedValue(serverError(409, "Weights changed"));
    await user.click(
      within(scoring).getByRole("button", { name: "Save weights" }),
    );
    const alert = await within(scoring).findByRole("alert");
    expect(alert).toHaveTextContent("Someone changed it since you opened it.");
    await user.click(kitActions(alert).getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(h.saveScoringConfig).toHaveBeenCalledTimes(2));
    expect(within(scoring).getByLabelText("Bronze up to")).toHaveValue(250);
  });

  it("a 422 on save focuses the weight the server named", async () => {
    const user = userEvent.setup();
    const scoring = await editWeights(user);
    h.saveScoringConfig.mockRejectedValue(
      serverError(422, "conversion_count must be a number"),
    );
    await user.click(
      within(scoring).getByRole("button", { name: "Save weights" }),
    );
    const alert = await within(scoring).findByRole("alert");
    expect(alert).toHaveTextContent("Not done: Transactions (%) needs a fix.");
    expect(alert).toHaveTextContent("conversion_count must be a number");
    expect(within(scoring).getByLabelText("Transactions (%)")).toHaveFocus();
    expect(
      within(scoring).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 5xx on save says it may have been saved and shows the Ref", async () => {
    const user = userEvent.setup();
    const scoring = await editWeights(user);
    h.saveScoringConfig.mockRejectedValue(
      serverError(500, "Weights store is down", { "x-request-id": REF_ID }),
    );
    await user.click(
      within(scoring).getByRole("button", { name: "Save weights" }),
    );
    const alert = await within(scoring).findByRole("alert");
    expect(alert).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    expect(alert.textContent).not.toContain(REF_ID);
    expect(scoring.textContent).toContain(`Ref: ${REF_ID}`);
    expect(within(scoring).getByLabelText("Bronze up to")).toHaveValue(250);
    h.getScoringConfig.mockClear();
    await user.click(
      kitActions(alert).getByRole("button", { name: "Check if it was saved" }),
    );
    await waitFor(() => expect(h.getScoringConfig).toHaveBeenCalled());
  });

  it("an offline save says you are offline and keeps the draft", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const user = userEvent.setup();
    const scoring = await editWeights(user);
    h.saveScoringConfig.mockRejectedValue(new Error("offline"));
    await user.click(
      within(scoring).getByRole("button", { name: "Save weights" }),
    );
    expect(
      await within(scoring).findByText("You are offline."),
    ).toBeInTheDocument();
    expect(within(scoring).queryByRole("alert")).toBeNull();
    expect(within(scoring).getByLabelText("Bronze up to")).toHaveValue(250);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a 429 on save shows the wait and does not leave focus on the body", async () => {
    let rejectSave: (error: unknown) => void = () => {};
    h.saveScoringConfig.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectSave = reject;
      }),
    );
    const user = userEvent.setup();
    const scoring = await editWeights(user);
    await user.click(
      within(scoring).getByRole("button", { name: "Save weights" }),
    );
    rejectSave(serverError(429, "Slow down", { "retry-after": "4" }));
    expect(
      await within(scoring).findByText("Too many requests right now."),
    ).toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(
      within(scoring).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a missing score keeps History and offers Back to the list", async () => {
    h.getScoreDetail.mockRejectedValue(serverError(404, "No score for them"));
    const user = userEvent.setup();
    renderPage();
    const panel = await openMember(user, "jaruwat.t");
    const made = within(panel).getByRole("region", {
      name: "What the score is made of",
    });
    const alert = await within(made).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load what the score is made of.",
    );
    expect(alert).toHaveTextContent("It was moved or removed.");
    expect(
      kitActions(alert).getByRole("link", { name: "Back to the list" }),
    ).toHaveAttribute("href", LIST_HREF);
    expect(
      await within(panel).findByText("690 · worked out again"),
    ).toBeInTheDocument();
    expect(within(made).queryByText("Transactions · 40%")).toBeNull();
  });

  it("a failed history keeps what the score is made of", async () => {
    h.getCreditScoreAudit.mockRejectedValue(
      serverError(500, "Audit store is down", { "x-request-id": REF_ID }),
    );
    const user = userEvent.setup();
    renderPage();
    const panel = await openMember(user, "jaruwat.t");
    const history = within(panel).getByRole("region", { name: "History" });
    const alert = await within(history).findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the history.");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert.textContent).not.toContain(REF_ID);
    expect(history.textContent).toContain(`Ref: ${REF_ID}`);
    expect(within(history).queryByText("No changes yet.")).toBeNull();
    expect(
      await within(panel).findByText("Transactions · 40%"),
    ).toBeInTheDocument();
  });

  it("a 429 while the score loads stays in that part's status region", async () => {
    let rejectDetail: (error: unknown) => void = () => {};
    h.getScoreDetail.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectDetail = reject;
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const panel = await openMember(user, "jaruwat.t");
    const made = within(panel).getByRole("region", {
      name: "What the score is made of",
    });
    await within(made).findByText("Loading what the score is made of");
    const status = within(made)
      .getAllByRole("status")
      .find((node) => node.textContent?.trim() === "");
    const close = within(panel).getByRole("button", { name: "Close member" });
    close.focus();
    rejectDetail(serverError(429, "Slow down", { "retry-after": "3" }));
    await waitFor(() =>
      expect(status).toHaveTextContent("Too many requests right now."),
    );
    expect(status?.isConnected).toBe(true);
    expect(close).toHaveFocus();
  });

  async function readyChange(user: ReturnType<typeof userEvent.setup>) {
    renderPage();
    const panel = await openMember(user, "jaruwat.t");
    const change = within(panel).getByRole("region", {
      name: "Change the score",
    });
    await user.type(within(change).getByLabelText("New score"), "100");
    await user.selectOptions(
      within(change).getByLabelText("Reason"),
      "Goodwill",
    );
    return { panel, change };
  }

  it("a 401 on Change score keeps the typed score and reason", async () => {
    const user = userEvent.setup();
    const { change } = await readyChange(user);
    h.putCreditScoreOverride.mockRejectedValue(serverError(401, "jwt expired"));
    await user.click(
      within(change).getByRole("button", { name: "Change score" }),
    );
    const alert = await within(change).findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended.");
    expect(alert).toHaveTextContent(
      "Sign in again. Your draft stays on this page.",
    );
    expect(within(change).getByLabelText("New score")).toHaveValue(100);
    expect(within(change).getByLabelText("Reason")).toHaveValue("Goodwill");
    expect(
      kitActions(alert).getByRole("link", { name: /Sign in/ }),
    ).toBeInTheDocument();
  });

  it("a 409 on Change score reloads by sending the same change", async () => {
    const user = userEvent.setup();
    const { change } = await readyChange(user);
    h.putCreditScoreOverride.mockRejectedValue(
      serverError(409, "Score was changed"),
    );
    await user.click(
      within(change).getByRole("button", { name: "Change score" }),
    );
    const alert = await within(change).findByRole("alert");
    expect(alert).toHaveTextContent("Someone changed it since you opened it.");
    await user.click(kitActions(alert).getByRole("button", { name: "Reload" }));
    await waitFor(() =>
      expect(h.putCreditScoreOverride).toHaveBeenCalledTimes(2),
    );
    expect(within(change).getByLabelText("New score")).toHaveValue(100);
  });

  it("a 422 on Change score focuses New score", async () => {
    const user = userEvent.setup();
    const { change } = await readyChange(user);
    h.putCreditScoreOverride.mockRejectedValue(
      serverError(422, "newScore must be an integer"),
    );
    await user.click(
      within(change).getByRole("button", { name: "Change score" }),
    );
    const alert = await within(change).findByRole("alert");
    expect(alert).toHaveTextContent("Not done: New score needs a fix.");
    expect(within(change).getByLabelText("New score")).toHaveFocus();
    expect(
      within(change).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 5xx on Change score shows the Ref and keeps the typed score", async () => {
    const user = userEvent.setup();
    const { change } = await readyChange(user);
    h.putCreditScoreOverride.mockRejectedValue(
      serverError(500, "Override store is down", { "x-request-id": REF_ID }),
    );
    await user.click(
      within(change).getByRole("button", { name: "Change score" }),
    );
    const alert = await within(change).findByRole("alert");
    expect(alert).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    expect(alert.textContent).not.toContain(REF_ID);
    expect(change.textContent).toContain(`Ref: ${REF_ID}`);
    expect(within(change).getByLabelText("New score")).toHaveValue(100);
  });

  it("an offline Change score says you are offline and keeps the draft", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const user = userEvent.setup();
    const { change } = await readyChange(user);
    h.putCreditScoreOverride.mockRejectedValue(new Error("offline"));
    await user.click(
      within(change).getByRole("button", { name: "Change score" }),
    );
    expect(
      await within(change).findByText("You are offline."),
    ).toBeInTheDocument();
    expect(within(change).queryByRole("alert")).toBeNull();
    expect(within(change).getByLabelText("New score")).toHaveValue(100);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a 429 on Change score shows the wait and does not leave focus on the body", async () => {
    let rejectChange: (error: unknown) => void = () => {};
    h.putCreditScoreOverride.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectChange = reject;
      }),
    );
    const user = userEvent.setup();
    const { change } = await readyChange(user);
    await user.click(
      within(change).getByRole("button", { name: "Change score" }),
    );
    rejectChange(serverError(429, "Slow down", { "retry-after": "3" }));
    expect(
      await within(change).findByText("Too many requests right now."),
    ).toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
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

describe("the credit score view in the address (#5707 S13)", () => {
  function manyRows() {
    h.getCreditScorePage.mockImplementation(async () => ({
      rows: ROWS,
      total: 80,
      updatedSent: false,
    }));
  }

  it("a deep link opens that page, size and member, with no tier", async () => {
    startAt(`/credit-score?page=2&size=50&open=${JARUWAT.userId}`);
    h.getCreditScorePage.mockResolvedValue({
      rows: [JARUWAT],
      total: 60,
      updatedSent: false,
    });
    renderPage();
    expect(
      await screen.findByRole("dialog", { name: "jaruwat.t" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: /^Gold/ }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByLabelText("Show")).toHaveValue("50");
    expect(screen.getByLabelText("Score from")).toHaveValue(null);
    expect(lastListQuery()).toEqual({ page: 2, limit: 50 });
    expect(address()).toBe(
      `/credit-score?page=2&size=50&open=${JARUWAT.userId}`,
    );
  });

  it("an old link's tier is removed from the address and does not filter the list", async () => {
    startAt(`/credit-score?tier=Gold&page=2&size=50&open=${JARUWAT.userId}`);
    h.getCreditScorePage.mockResolvedValue({
      rows: [JARUWAT],
      total: 60,
      updatedSent: false,
    });
    renderPage();
    await waitFor(() =>
      expect(address()).toBe(
        `/credit-score?page=2&size=50&open=${JARUWAT.userId}`,
      ),
    );
    expect(
      await screen.findByRole("button", { name: /^Gold/ }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(lastListQuery()).toEqual({ page: 2, limit: 50 });
    expect(
      screen.getByRole("dialog", { name: "jaruwat.t" }),
    ).toBeInTheDocument();
  });

  it("a tier press filters the list and never reaches the address or history", async () => {
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    const before = window.history.length;
    const gold = await screen.findByRole("button", { name: /^Gold/ });
    await user.click(gold);
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ tier: "Gold" }),
    );
    expect(screen.getByRole("button", { name: /^Gold/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(address()).toBe("/credit-score");
    expect(address()).not.toContain("tier");
    expect(window.history.length).toBe(before);
  });

  it("View adds one entry, and Back closes the panel and keeps the tier in page state", async () => {
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    await user.click(await screen.findByRole("button", { name: /^Gold/ }));
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ tier: "Gold" }),
    );
    expect(address()).toBe("/credit-score");
    const before = window.history.length;
    await user.click(screen.getByRole("button", { name: "View jaruwat.t" }));
    expect(address()).toBe(`/credit-score?open=${JARUWAT.userId}`);
    expect(window.history.length).toBe(before + 1);
    expect(
      screen.getByRole("dialog", { name: "jaruwat.t" }),
    ).toBeInTheDocument();
    act(() => window.history.back());
    expect(address()).toBe("/credit-score");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: /^Gold/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("a tier that still lists the member keeps the panel, and one that does not drops it", async () => {
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    await user.click(screen.getByRole("button", { name: "View jaruwat.t" }));
    const before = window.history.length;
    await user.click(await screen.findByRole("button", { name: /^Gold/ }));
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ tier: "Gold" }),
    );
    expect(address()).toBe(`/credit-score?open=${JARUWAT.userId}`);
    expect(window.history.length).toBe(before);
    expect(
      screen.getByRole("dialog", { name: "jaruwat.t" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Bronze/ }));
    await waitFor(() => expect(address()).toBe("/credit-score"));
    expect(lastListQuery()).toMatchObject({ tier: "Bronze" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.history.length).toBe(before);
  });

  it("a tier press goes back to page 1", async () => {
    manyRows();
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    fireEvent.click(
      within(pagerNav("Members by score pages")).getByRole("button", {
        name: "Next",
      }),
    );
    await waitFor(() => expect(address()).toBe("/credit-score?page=2"));
    await user.click(await screen.findByRole("button", { name: /^Gold/ }));
    await waitFor(() => expect(address()).toBe("/credit-score"));
    await waitFor(() =>
      expect(lastListQuery()).toEqual({ page: 1, limit: 25, tier: "Gold" }),
    );
  });

  it("a tier press while the address lags never asks for page 2 of that tier", async () => {
    manyRows();
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    fireEvent.click(
      within(pagerNav("Members by score pages")).getByRole("button", {
        name: "Next",
      }),
    );
    await waitFor(() => expect(address()).toBe("/credit-score?page=2"));
    lagAddress();
    await user.click(await screen.findByRole("button", { name: /^Gold/ }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await waitFor(() =>
      expect(lastListQuery()).toEqual({ page: 1, limit: 25, tier: "Gold" }),
    );
    expect(address()).toBe("/credit-score");
    for (const [query] of h.getCreditScorePage.mock.calls) {
      expect(query, "page 2 of the new tier was asked for").not.toEqual({
        page: 2,
        limit: 25,
        tier: "Gold",
      });
    }
  });

  it("Next and Show rewrite this entry, Show 25 is never written, and Show 50 survives a remount", async () => {
    manyRows();
    renderPage();
    await membersTable();
    const before = window.history.length;
    fireEvent.click(
      within(pagerNav("Members by score pages")).getByRole("button", {
        name: "Next",
      }),
    );
    await waitFor(() => expect(address()).toBe("/credit-score?page=2"));
    expect(window.history.length).toBe(before);
    chooseShow(pagerNav("Members by score pages"), 50);
    await waitFor(() => expect(address()).toBe("/credit-score?size=50"));
    chooseShow(pagerNav("Members by score pages"), 25);
    await waitFor(() => expect(address()).toBe("/credit-score"));
    expect(window.history.length).toBe(before);
    chooseShow(pagerNav("Members by score pages"), 50);
    await waitFor(() => expect(address()).toBe("/credit-score?size=50"));
    cleanup();
    renderPage();
    await waitFor(() =>
      expect(lastListQuery()).toEqual({ page: 1, limit: 50 }),
    );
    expect(address()).toBe("/credit-score?size=50");
  });

  it("a score range stays out of the address and the page goes back to 1", async () => {
    manyRows();
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    const before = window.history.length;
    fireEvent.click(
      within(pagerNav("Members by score pages")).getByRole("button", {
        name: "Next",
      }),
    );
    await waitFor(() => expect(address()).toBe("/credit-score?page=2"));
    await user.type(screen.getByLabelText("Score from"), "100");
    await user.type(screen.getByLabelText("Score to"), "400");
    await waitFor(() => expect(address()).toBe("/credit-score"));
    expect(address()).not.toContain("from");
    expect(address()).not.toContain("to");
    expect(window.history.length).toBe(before);
    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 25,
        minScore: 100,
        maxScore: 400,
      }),
    );
  });

  it("a name or email stays out of the address", async () => {
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    await user.type(
      screen.getByRole("searchbox", { name: "Search members" }),
      "nattaya@example.com",
    );
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ search: "nattaya@example.com" }),
    );
    expect(address()).toBe("/credit-score");
    expect(address()).not.toContain("nattaya");
  });

  it("strips a tier, size, bound, page and id this page would not write", async () => {
    startAt(
      "/credit-score?tier=nattaya%40example.com&size=15&open=not%20an%20id&page=0",
    );
    renderPage();
    await waitFor(() => expect(address()).toBe("/credit-score"));
    await waitFor(() =>
      expect(lastListQuery()).toEqual({ page: 1, limit: 25 }),
    );
  });

  it("keeps an open id until the list answers, then drops one the rows do not have", async () => {
    const pending = deferred<{
      rows: CreditRow[];
      total: number;
      updatedSent: boolean;
    }>();
    h.getCreditScorePage.mockReturnValue(pending.promise);
    startAt(`/credit-score?open=${JARUWAT.userId}`);
    renderPage();
    expect(address()).toBe(`/credit-score?open=${JARUWAT.userId}`);
    expect(screen.queryByRole("dialog")).toBeNull();
    pending.resolve({ rows: [JARUWAT], total: 1, updatedSent: false });
    expect(
      await screen.findByRole("dialog", { name: "jaruwat.t" }),
    ).toBeInTheDocument();

    cleanup();
    startAt("/credit-score?open=not-a-member");
    serveList();
    renderPage();
    await waitFor(() => expect(address()).toBe("/credit-score"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
