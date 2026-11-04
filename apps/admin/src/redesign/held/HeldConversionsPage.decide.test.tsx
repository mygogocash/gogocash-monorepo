// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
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

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { HeldConversionRow } from "@/lib/api/moneyOperationsApi";
import type { Permission } from "@/lib/rbac";
import { ROLE_PERMISSIONS } from "@/lib/rbac/permissions";

const h = vi.hoisted(() => ({
  useHeldConversions: vi.fn(),
  listHeldConversions: vi.fn(),
  previewHeldConversion: vi.fn(),
  decideHeldConversion: vi.fn(),
  perms: {
    role: "admin",
    apiRole: "approver" as string | undefined,
    isHq: true,
  },
}));

vi.mock("./useHeldConversions", () => ({
  useHeldConversions: h.useHeldConversions,
}));
vi.mock("@/lib/api/moneyOperationsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/moneyOperationsApi")>()),
  listHeldConversions: h.listHeldConversions,
  previewHeldConversion: h.previewHeldConversion,
  decideHeldConversion: h.decideHeldConversion,
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    role: h.perms.role,
    apiRole: h.perms.apiRole,
    isHq: h.perms.isHq,
    can: (permission: Permission) =>
      (
        ROLE_PERMISSIONS[h.perms.role as keyof typeof ROLE_PERMISSIONS] ?? []
      ).includes(permission),
  }),
}));

import { formatDateTimeLine } from "../format";
import HeldConversionsPage from "./HeldConversionsPage";
import {
  BOARD_ROWS,
  boardList,
  emptyList,
  heldPreview,
  heldRow,
} from "./heldFixtures";

const REASON = "Matched the order in the partner export";
const TICK = "I read the click proof above";
const STALE =
  "This record changed after you previewed it. Nothing was written. Preview it again.";

function board(id: string): HeldConversionRow {
  const row = BOARD_ROWS.find((candidate) => candidate.conversion_id === id);
  if (!row) throw new Error(`no board row ${id}`);
  return row;
}

/** The list hook answers the board; returns its refetch (the shared key's re-read). */
function answerBoard() {
  const refetch = vi.fn().mockResolvedValue(undefined);
  h.useHeldConversions.mockReturnValue({
    data: boardList,
    isPending: false,
    isError: false,
    error: null,
    refetch,
  });
  return refetch;
}

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <HeldConversionsPage />
    </QueryClientProvider>,
  );
}

function signedInAs(role: string, apiRole: string | undefined) {
  h.perms.role = role;
  h.perms.apiRole = apiRole;
}

/** The text of the KeyValueList row whose label is `label`. */
function factLine(panel: HTMLElement, label: string): string {
  return within(panel).getByText(label).closest("div")?.textContent ?? "";
}

beforeEach(() => {
  signedInAs("admin", "approver");
  h.perms.isHq = true;
  h.previewHeldConversion.mockImplementation((id: string) =>
    Promise.resolve(heldPreview(board(id))),
  );
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("Held conversions, page 17 decisions (#4202 slice 2)", () => {
  it("an editor holds conversion:manage but ranks below the API's approver floor, so it gets View, as the API would refuse it", () => {
    signedInAs("editor", "support");
    answerBoard();
    renderPage();
    expect(
      screen.getAllByRole("button", { name: /^View held conversion / }),
    ).toHaveLength(10);
    expect(
      screen.queryByRole("button", { name: /^Review held conversion / }),
    ).toBeNull();
  });

  it("Review, Keep and a reason: the panel closes, the confirmation shows, the list is read again and focus goes back to Review", async () => {
    const refetch = answerBoard();
    h.decideHeldConversion.mockResolvedValue({
      kept: true,
      conversion_id: "90452",
      operation_status: "completed",
      idempotency_key: "server-echo-0000006",
      replayed: false,
    });
    const user = userEvent.setup();
    renderPage();
    const review = screen.getByRole("button", {
      name: "Review held conversion 90452",
    });
    await user.click(review);
    const panel = screen.getByRole("dialog", { name: "Agoda · 141.00 THB" });
    await user.type(
      await within(panel).findByRole("textbox", { name: "Reason" }),
      REASON,
    );
    await user.click(
      within(panel).getByRole("checkbox", {
        name: "I read the click proof above",
      }),
    );
    await user.click(
      within(panel).getByRole("button", { name: "Keep on hold" }),
    );
    expect(
      await screen.findByText(
        "You kept conversion 90452 on hold. Saved in Platform activity.",
      ),
    ).toHaveAttribute("role", "status");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(review);
  });

  it("an answered decision also re-reads the classic panel's held list, which no longer shares page 17's key (#5185)", async () => {
    const refetch = answerBoard();
    h.listHeldConversions.mockResolvedValue(emptyList);
    h.decideHeldConversion.mockResolvedValue({
      kept: true,
      conversion_id: "90452",
      operation_status: "completed",
      idempotency_key: "server-echo-0000010",
      replayed: false,
    });
    const client = makeTestQueryClient();
    // The classic panel read its plain list earlier in this session.
    await client.prefetchQuery({
      queryKey: ["money-operations", "held-conversions"],
      queryFn: h.listHeldConversions,
    });
    expect(h.listHeldConversions).toHaveBeenCalledTimes(1);
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={client}>
        <HeldConversionsPage />
      </QueryClientProvider>,
    );
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90452" }),
    );
    const panel = screen.getByRole("dialog", { name: "Agoda · 141.00 THB" });
    await user.type(
      await within(panel).findByRole("textbox", { name: "Reason" }),
      REASON,
    );
    await user.click(within(panel).getByRole("checkbox", { name: TICK }));
    await user.click(
      within(panel).getByRole("button", { name: "Keep on hold" }),
    );
    expect(
      await screen.findByText(
        "You kept conversion 90452 on hold. Saved in Platform activity.",
      ),
    ).toBeInTheDocument();
    expect(refetch).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(h.listHeldConversions).toHaveBeenCalledTimes(2));
  });

  it("Esc closes a decider's panel and focus goes back to Review", async () => {
    answerBoard();
    const user = userEvent.setup();
    renderPage();
    const review = screen.getByRole("button", {
      name: "Review held conversion 90401",
    });
    await user.click(review);
    await screen.findByRole("radio", { name: "Release" });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(review);
  });

  it("Esc while a Keep runs: its answer still re-reads the list and shows on the page, and focus stays on Review (#5218)", async () => {
    const refetch = answerBoard();
    let answer: (value: unknown) => void = () => {};
    h.decideHeldConversion.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const review = screen.getByRole("button", {
      name: "Review held conversion 90452",
    });
    await user.click(review);
    const panel = screen.getByRole("dialog", { name: "Agoda · 141.00 THB" });
    await user.type(
      await within(panel).findByRole("textbox", { name: "Reason" }),
      REASON,
    );
    await user.click(within(panel).getByRole("checkbox", { name: TICK }));
    await user.click(
      within(panel).getByRole("button", { name: "Keep on hold" }),
    );
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => {
      answer({
        kept: true,
        conversion_id: "90452",
        operation_status: "completed",
        idempotency_key: "server-echo-0000008",
        replayed: false,
      });
    });
    expect(
      await screen.findByText(
        "You kept conversion 90452 on hold. Saved in Platform activity.",
      ),
    ).toHaveAttribute("role", "status");
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(review);
  });

  it("a 409 whose re-read drops the row: the panel closes, and the page keeps the server's words with focus on them (#5218)", async () => {
    const refetch = answerBoard();
    refetch.mockImplementation(() => {
      h.useHeldConversions.mockReturnValue({
        data: {
          ...boardList,
          rows: BOARD_ROWS.filter((row) => row.conversion_id !== "90452"),
        },
        isPending: false,
        isError: false,
        error: null,
        refetch,
      });
      return Promise.resolve(undefined);
    });
    h.decideHeldConversion.mockRejectedValue({
      status: 409,
      data: { statusCode: 409, message: STALE },
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90452" }),
    );
    const panel = screen.getByRole("dialog", { name: "Agoda · 141.00 THB" });
    await user.type(
      await within(panel).findByRole("textbox", { name: "Reason" }),
      REASON,
    );
    await user.click(within(panel).getByRole("checkbox", { name: TICK }));
    await user.click(
      within(panel).getByRole("button", { name: "Keep on hold" }),
    );
    const line = await screen.findByText(`Conversion 90452. ${STALE}`);
    expect(line).toHaveAttribute("role", "alert");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(line.parentElement).toHaveFocus();
  });

  it("reopening a row while its decision runs offers no second decision, and the late answer shows on the page (#5218)", async () => {
    answerBoard();
    let answer: (value: unknown) => void = () => {};
    h.decideHeldConversion.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const review = screen.getByRole("button", {
      name: "Review held conversion 90452",
    });
    await user.click(review);
    const first = screen.getByRole("dialog", { name: "Agoda · 141.00 THB" });
    await user.type(
      await within(first).findByRole("textbox", { name: "Reason" }),
      REASON,
    );
    await user.click(within(first).getByRole("checkbox", { name: TICK }));
    await user.click(
      within(first).getByRole("button", { name: "Keep on hold" }),
    );
    await user.keyboard("{Escape}");
    await user.click(review);
    const again = screen.getByRole("dialog", { name: "Agoda · 141.00 THB" });
    expect(
      await within(again).findByRole("textbox", { name: "Reason" }),
    ).toBeDisabled();
    expect(
      within(again).getByRole("radio", { name: "Keep on hold" }),
    ).toBeDisabled();
    expect(within(again).getByRole("checkbox", { name: TICK })).toBeDisabled();
    await act(async () => {
      answer({
        kept: false,
        reason: "not_an_open_hold",
        operation_status: "refused",
        idempotency_key: "server-echo-0000009",
        replayed: false,
      });
    });
    expect(
      await screen.findByText(
        "Conversion 90452. Not done: It is no longer an open hold.",
      ),
    ).toHaveAttribute("role", "alert");
    expect(h.decideHeldConversion).toHaveBeenCalledTimes(1);
  });

  it("once the preview loads, the facts and the click proof come from it, not the cached list (#5218)", async () => {
    answerBoard();
    h.previewHeldConversion.mockImplementation((id: string) =>
      Promise.resolve(
        heldPreview(heldRow({ ...board(id), evidence: "no_deeplink" })),
      ),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90401" }),
    );
    const panel = screen.getByRole("dialog", {
      name: "Shopee TH · 1,290.00 THB",
    });
    await within(panel).findByRole("radio", { name: "Release" });
    expect(within(panel).getByText("No recorded click")).toBeInTheDocument();
    expect(within(panel).queryByText("Clicked this shop")).toBeNull();
    expect(h.previewHeldConversion).toHaveBeenCalledTimes(1);
  });

  it("once the preview loads, the member, Ordered and the click-proof lines are the preview's, not the cached list row's (#5185)", async () => {
    const listRow = heldRow({
      ...board("90401"),
      source: "optimise",
      user_id: "6650a1b2c3d4e5f6a77c1d03",
      memberName: { displayName: "somchai.p", source: "username" },
      click_proof: {
        window_days: 30,
        this_shop_clicks: 2,
        other_clicks: 1,
        first_link_at: "2026-10-02T03:15:00.000Z",
      },
    });
    const previewRow = heldRow({
      ...listRow,
      ordered_at: "2026-10-11T09:45:00.000Z",
      user_id: "6650a1b2c3d4e5f6a700ab12",
      memberName: { displayName: "somchai.q", source: "username" },
      click_proof: {
        window_days: 30,
        this_shop_clicks: 0,
        other_clicks: 3,
        first_link_at: "2026-10-03T04:00:00.000Z",
      },
    });
    h.useHeldConversions.mockReturnValue({
      data: {
        ...boardList,
        rows: BOARD_ROWS.map((row) =>
          row.conversion_id === "90401" ? listRow : row,
        ),
      },
      isPending: false,
      isError: false,
      error: null,
      refetch: vi.fn().mockResolvedValue(undefined),
    });
    h.previewHeldConversion.mockResolvedValue(heldPreview(previewRow));
    const user = userEvent.setup();
    renderPage();
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90401" }),
    );
    const panel = screen.getByRole("dialog", {
      name: "Shopee TH · 1,290.00 THB",
    });
    await within(panel).findByRole("radio", { name: "Release" });
    expect(factLine(panel, "Member")).toBe(
      "Membersomchai.q6650a1b2c3d4e5f6a700ab12",
    );
    expect(factLine(panel, "Ordered")).toBe(
      `Ordered${formatDateTimeLine("2026-10-11T09:45:00.000Z")}`,
    );
    expect(factLine(panel, "Clicks on this shop")).toBe(
      "Clicks on this shop0 in the 30 days before the order",
    );
    expect(factLine(panel, "Other clicks")).toBe(
      "Other clicks3 on other shops in the same 30 days",
    );
    expect(factLine(panel, "First link")).toBe(
      `First link${formatDateTimeLine("2026-10-03T04:00:00.000Z")}`,
    );
  });

  it("closing a decider's panel drops its preview, with the member's username and user ID, from memory (#5185)", async () => {
    answerBoard();
    h.previewHeldConversion.mockImplementation((id: string) =>
      Promise.resolve(
        heldPreview(
          heldRow({
            ...board(id),
            user_id: "6650a1b2c3d4e5f6a77c1d03",
            memberName: { displayName: "somchai.p", source: "username" },
            click_proof: {
              window_days: 30,
              this_shop_clicks: 2,
              other_clicks: 1,
              first_link_at: "2026-10-02T03:15:00.000Z",
            },
          }),
        ),
      ),
    );
    const client = makeTestQueryClient();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={client}>
        <HeldConversionsPage />
      </QueryClientProvider>,
    );
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90401" }),
    );
    await screen.findByRole("radio", { name: "Release" });
    const key = ["held-decision-preview", "90401"];
    expect(client.getQueryCache().find({ queryKey: key })).toBeDefined();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(client.getQueryCache().find({ queryKey: key })).toBeUndefined(),
    );
  });

  it("Decision so far: a kept row says who kept it, when, and their reason (saved with the Keep)", async () => {
    signedInAs("viewer", "viewer");
    answerBoard();
    const user = userEvent.setup();
    renderPage();
    await user.click(
      screen.getByRole("button", { name: "View held conversion 90455" }),
    );
    const panel = screen.getByRole("dialog", { name: "Lazada TH · 64.00 THB" });
    expect(
      within(panel).getByRole("heading", { name: "Decision so far" }),
    ).toBeInTheDocument();
    expect(factLine(panel, "Kept by")).toContain("ploy.k");
    expect(factLine(panel, "Kept on")).toContain(
      formatDateTimeLine("2026-10-30T04:10:00.000Z"),
    );
    expect(factLine(panel, "Their reason")).toContain(
      "Asked the partner for the order export",
    );
  });
});
