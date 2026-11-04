// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const adminModulesApi = vi.hoisted(() => ({
  getCreditScoreAudit: vi.fn(),
  getCreditScoreDetail: vi.fn(),
  putCreditScoreOverride: vi.fn(),
}));

const scoreHistoryApi = vi.hoisted(() => ({
  getScoreHistory: vi.fn(),
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getCreditScoreAudit: adminModulesApi.getCreditScoreAudit,
  getCreditScoreDetail: adminModulesApi.getCreditScoreDetail,
  putCreditScoreOverride: adminModulesApi.putCreditScoreOverride,
}));

vi.mock("@/lib/api/adminV2MembersQuestApi", () => ({
  getScoreHistory: scoreHistoryApi.getScoreHistory,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    role: "super_admin",
    can: () => true,
  }),
}));

vi.mock("react-hot-toast", () => ({
  default: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock("recharts", () => ({
  CartesianGrid: () => <g data-testid="cartesian-grid" />,
  Line: () => <g data-testid="line" />,
  LineChart: ({
    children,
    data,
  }: {
    children: React.ReactNode;
    data?: unknown[];
  }) => (
    <div data-testid="line-chart" data-points={data?.length ?? 0}>
      {children}
    </div>
  ),
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="responsive-container">{children}</div>
  ),
  Tooltip: () => <div data-testid="tooltip" />,
  XAxis: () => <div data-testid="x-axis" />,
  YAxis: () => <div data-testid="y-axis" />,
}));

import UserScoringPanel from "./UserScoringPanel";

function renderPanel(userId = "unknown-user") {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <UserScoringPanel userId={userId} />
    </QueryClientProvider>,
  );
}

const DETAIL = {
  userId: "u1",
  userName: "Somchai",
  email: "",
  currentScore: 700,
  tier: "silver" as const,
  lastUpdated: "2026-08-02T07:10:00.000Z",
};

afterEach(cleanup);

describe("UserScoringPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    adminModulesApi.getCreditScoreAudit.mockResolvedValue([]);
    scoreHistoryApi.getScoreHistory.mockResolvedValue({
      userId: "u1",
      from: "2026-06",
      to: "2026-11",
      accountOpenedMonth: "2026-02",
      points: [
        { month: "2026-06", score: 650, tier: "Silver", recorded: true },
        { month: "2026-07", score: 670, tier: "Silver", recorded: false },
        { month: "2026-08", score: 700, tier: "Silver", recorded: true },
      ],
    });
  });

  it("UserScoringPanel__given_partial_credit_score_detail__then_renders_without_factor_crash", async () => {
    adminModulesApi.getCreditScoreDetail.mockResolvedValue({
      userId: "unknown-user",
      userName: "Quest Winner",
      email: "",
      currentScore: 0,
      tier: "bronze",
      lastUpdated: "2026-06-17T00:00:00.000Z",
    });

    renderPanel();

    expect(await screen.findByText("Credit score")).toBeInTheDocument();
    expect(screen.getByText("0")).toBeInTheDocument();
    expect(
      screen.getByText("No score factors recorded for this user."),
    ).toBeInTheDocument();
  });

  it("UserScoringPanel__given_null_credit_score_detail__then_renders_empty_state", async () => {
    adminModulesApi.getCreditScoreDetail.mockResolvedValue(null);

    renderPanel();

    expect(
      await screen.findByText("No score data for this user."),
    ).toBeInTheDocument();
  });
});

describe("UserScoringPanel score history (#3480)", () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    adminModulesApi.getCreditScoreDetail.mockResolvedValue(DETAIL);
    adminModulesApi.getCreditScoreAudit.mockResolvedValue([]);
    scoreHistoryApi.getScoreHistory.mockResolvedValue({
      userId: "u1",
      from: "2026-06",
      to: "2026-11",
      accountOpenedMonth: "2026-02",
      points: [
        { month: "2026-06", score: 650, tier: "Silver", recorded: true },
        { month: "2026-07", score: 670, tier: "Silver", recorded: false },
        { month: "2026-08", score: 700, tier: "Silver", recorded: true },
      ],
    });
  });

  it("loads 6M by default and draws the history API points", async () => {
    renderPanel("u1");
    expect(await screen.findByTestId("line-chart")).toBeInTheDocument();
    await waitFor(() => {
      expect(scoreHistoryApi.getScoreHistory).toHaveBeenCalled();
    });
    const [, query] = scoreHistoryApi.getScoreHistory.mock.calls[0]!;
    expect(query).toMatchObject({
      from: expect.any(String),
      to: expect.any(String),
    });
    expect(query).not.toHaveProperty("All");
    expect(screen.getByTestId("line-chart").getAttribute("data-points")).toBe(
      "3",
    );
  });

  it.each([
    ["3M", 2],
    ["1Y", 11],
    ["All", undefined],
  ] as const)(
    "range %s fetches the matching from/to (All leaves from out)",
    async (label, _delta) => {
      const user = userEvent.setup();
      renderPanel("u1");
      await screen.findByTestId("line-chart");
      scoreHistoryApi.getScoreHistory.mockClear();
      scoreHistoryApi.getScoreHistory.mockResolvedValue({
        userId: "u1",
        from: "2026-01",
        to: "2026-11",
        accountOpenedMonth: "2026-01",
        points: [
          { month: "2026-01", score: 600, tier: "Silver", recorded: true },
          { month: "2026-02", score: 610, tier: "Silver", recorded: true },
        ],
      });

      await user.click(screen.getByRole("radio", { name: label }));
      await waitFor(() => {
        expect(scoreHistoryApi.getScoreHistory).toHaveBeenCalled();
      });
      const [, query] = scoreHistoryApi.getScoreHistory.mock.calls.at(-1)!;
      if (label === "All") {
        expect(query).toEqual({});
      } else {
        expect(query).toEqual(
          expect.objectContaining({
            from: expect.stringMatching(/^\d{4}-\d{2}$/),
            to: expect.stringMatching(/^\d{4}-\d{2}$/),
          }),
        );
        expect(Object.keys(query as object).sort()).toEqual(["from", "to"]);
      }
    },
  );

  it("shows the API's words when the history request is refused", async () => {
    scoreHistoryApi.getScoreHistory.mockRejectedValue({
      message: "This record is outside your assigned markets.",
    });
    renderPanel("u1");
    expect(
      await screen.findByText("This record is outside your assigned markets."),
    ).toBeInTheDocument();
  });
});

describe("UserScoringPanel audit (#4070)", () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    adminModulesApi.getCreditScoreDetail.mockResolvedValue(DETAIL);
    scoreHistoryApi.getScoreHistory.mockResolvedValue({
      userId: "u1",
      from: "2026-06",
      to: "2026-11",
      accountOpenedMonth: "2026-02",
      points: [],
    });
  });

  it("names the admin who made the change, with that admin's role and stored id, not the viewer's", async () => {
    adminModulesApi.getCreditScoreAudit.mockResolvedValue([
      {
        adminId: "admin-7",
        adminLabel: "nok.s",
        adminRole: "approver",
        fromScore: 690,
        toScore: 700,
        reason: "goodwill",
        timestamp: "2026-08-02T07:10:00.000Z",
      },
    ]);

    renderPanel("u1");

    expect(await screen.findByText("nok.s")).toBeInTheDocument();
    expect(screen.getByText("Admin")).toBeInTheDocument();
    expect(screen.queryByText("Super Admin")).toBeNull();
    // #4070: the stored id stays beside the name; an admin can rename.
    expect(screen.getByText("admin-7")).toBeInTheDocument();
  });

  it("an older row keeps its stored admin id and shows no role badge", async () => {
    adminModulesApi.getCreditScoreAudit.mockResolvedValue([
      {
        adminId: "admin-7",
        adminLabel: "",
        adminRole: "",
        fromScore: 690,
        toScore: 700,
        reason: "goodwill",
        timestamp: "2026-08-02T07:10:00.000Z",
      },
    ]);

    renderPanel("u1");

    expect(await screen.findByText("admin-7")).toBeInTheDocument();
    // The id is already the name here, so it is not shown twice.
    expect(screen.getAllByText("admin-7")).toHaveLength(1);
    expect(screen.queryByText("Super Admin")).toBeNull();
  });
});
