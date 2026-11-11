// @vitest-environment happy-dom
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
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

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import { MotionReadyProbe, waitForMotion } from "@/redesign/testing/motion";
import MotionRoot from "@/redesign/ui/MotionRoot";
import type { HeldConversionRow } from "@/lib/api/moneyOperationsApi";
import type { Permission } from "@/lib/rbac";
import { ROLE_PERMISSIONS } from "@/lib/rbac/permissions";

const h = vi.hoisted(() => ({
  useHeldConversions: vi.fn(),
  listHeldConversions: vi.fn(),
  previewHeldConversion: vi.fn(),
  decideHeldConversion: vi.fn(),
  /** The run inside a loaded MotionRoot (#5709 M2, review round 3 of PR #5748). */
  motion: false,
  perms: {
    role: "admin",
    apiRole: "approver" as string | undefined,
    isHq: true,
  },
}));

vi.mock("./useHeldConversions", () => ({
  useHeldConversions: h.useHeldConversions,
}));
vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);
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
import { startAt } from "../testing/addressHistory";
import HeldConversionsPage from "./HeldConversionsPage";
import {
  BOARD_ROWS,
  boardList,
  emptyList,
  heldPreview,
  heldRow,
} from "./heldFixtures";
import { HELD_KEEP_NOTE_EFFECT } from "@/lib/mockHeldConversions";

import { DECISION_UNKNOWN, DECISION_UNKNOWN_CLOSED } from "./heldModel";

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

/**
 * The page in its provider: in the motion run, inside the frame's MotionRoot,
 * where a closed panel slides out with its body still mounted. A new element
 * each time, so `rerender(pageTree(client))` renders the page again.
 */
function pageTree(client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      {h.motion ? (
        <MotionRoot>
          <MotionReadyProbe />
          <HeldConversionsPage />
        </MotionRoot>
      ) : (
        <HeldConversionsPage />
      )}
    </QueryClientProvider>
  );
}

/** Renders the page; in the motion run, once the kit's motion has loaded. */
async function renderPage(client: QueryClient = makeTestQueryClient()) {
  const view = render(pageTree(client));
  if (h.motion) await waitForMotion();
  return view;
}

function signedInAs(role: string, apiRole: string | undefined) {
  h.perms.role = role;
  h.perms.apiRole = apiRole;
}

/** The decide request bodies, in order. */
function sentBodies(): Record<string, unknown>[] {
  return h.decideHeldConversion.mock.calls.map(
    ([body]) => body as Record<string, unknown>,
  );
}

/** The list hook answers the board without `id`: the re-read after it left. */
function answerBoardWithout(id: string, refetch: ReturnType<typeof vi.fn>) {
  h.useHeldConversions.mockReturnValue({
    data: {
      ...boardList,
      rows: BOARD_ROWS.filter((row) => row.conversion_id !== id),
    },
    isPending: false,
    isError: false,
    error: null,
    refetch,
  });
}

/** Reason, tick and the named button, inside `panel`. */
async function decideIn(
  user: ReturnType<typeof userEvent.setup>,
  panel: HTMLElement,
  button: string,
) {
  await user.type(
    await within(panel).findByRole("textbox", { name: "Reason" }),
    REASON,
  );
  await user.click(within(panel).getByRole("checkbox", { name: TICK }));
  await user.click(within(panel).getByRole("button", { name: button }));
}

/** The preview of a row the server says is already kept (#5218): Keep is off. */
function keptPreview(row: HeldConversionRow, note: string | null = REASON) {
  const preview = heldPreview(row);
  return {
    ...preview,
    summary: {
      ...preview.summary,
      keep: {
        possible: true,
        effect: HELD_KEEP_NOTE_EFFECT,
        refusal: null,
        note_only: true,
        current_note: note,
      },
    },
  };
}

const AGODA = "Agoda · 141.00 THB";
const SHOPEE = "Shopee TH · 1,290.00 THB";
const KEPT_90452 =
  "You kept conversion 90452 on hold. Saved in Platform activity.";
const MAYBE_90452 = `Conversion 90452. ${DECISION_UNKNOWN_CLOSED}`;

/** The text of the KeyValueList row whose label is `label`. */
function factLine(panel: HTMLElement, label: string): string {
  return within(panel).getByText(label).closest("div")?.textContent ?? "";
}

/** Every side panel in the DOM, one sliding out (inert, aria-hidden) included. */
function panelsInDom(): number {
  return document.querySelectorAll('[role="dialog"]').length;
}

/**
 * Esc with no frame of motion after it. In the motion run the closed panel is
 * then still on the page, sliding out, as it is when an answer lands within
 * its exit in a browser.
 */
function escapeNow() {
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(panelsInDom()).toBe(h.motion ? 1 : 0);
}

beforeEach(() => {
  signedInAs("admin", "approver");
  h.perms.isHq = true;
  startAt("/conversion/held");
  h.previewHeldConversion.mockImplementation((id: string) =>
    Promise.resolve(heldPreview(board(id))),
  );
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

/**
 * Every decision test runs twice (#5709 M2, review round 3 of PR #5748, M1):
 * as before, where a closed panel leaves the page at once, and inside a
 * loaded MotionRoot, where its body lives on through the slide out. Held's
 * outcome rules (#5218) hold in both.
 */
describe.each([
  { mode: "without motion", motion: false },
  { mode: "in a loaded motion root", motion: true },
])(
  "Held conversions, page 17 decisions (#4202 slice 2), $mode",
  ({ motion }) => {
    beforeEach(() => {
      h.motion = motion;
    });
    decisionTests();
  },
);

function decisionTests() {
  it("an editor holds conversion:manage but ranks below the API's approver floor, so it gets View, as the API would refuse it", async () => {
    signedInAs("editor", "support");
    answerBoard();
    await renderPage();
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
    await renderPage();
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
    await renderPage(client);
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
    await renderPage();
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
    await renderPage();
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
    await renderPage();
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
    await renderPage();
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
    await renderPage();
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
    await renderPage();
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
    await renderPage(client);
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
    await renderPage();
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
  it("a Release whose re-read drops its row: focus goes to the outcome line, never to the page body (#5218)", async () => {
    const refetch = answerBoard();
    h.decideHeldConversion.mockResolvedValue({
      released: true,
      conversion_id: "90401",
      restored_status: "approved",
      operation_status: "completed",
      idempotency_key: "server-echo-0000013",
      replayed: false,
    });
    const client = makeTestQueryClient();
    const user = userEvent.setup();
    const view = await renderPage(client);
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90401" }),
    );
    const panel = screen.getByRole("dialog", { name: SHOPEE });
    await user.click(
      await within(panel).findByRole("radio", { name: "Release" }),
    );
    await decideIn(user, panel, "Release to Approved");
    const done = await screen.findByText(
      "You released conversion 90401. It now shows the partner's status: Approved. Saved in Platform activity.",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(refetch).toHaveBeenCalledTimes(1);
    // The re-read answers later, without the released row and its Review.
    answerBoardWithout("90401", refetch);
    view.rerender(pageTree(client));
    expect(
      screen.queryByRole("button", { name: "Review held conversion 90401" }),
    ).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(done.closest('[tabindex="-1"]')).toHaveFocus();
  });

  it("a panel reopened mid-decision stays locked after no answer, reads the preview again, and decides on the fresh one (#5218)", async () => {
    answerBoard();
    const row = board("90452");
    let failed = false;
    let fresh: (value: unknown) => void = () => {};
    const freshPreview = new Promise((resolve) => {
      fresh = resolve;
    });
    h.previewHeldConversion.mockImplementation(() =>
      failed
        ? freshPreview
        : Promise.resolve(heldPreview(row, "tok-90452-before-0000")),
    );
    let fail: (error: unknown) => void = () => {};
    h.decideHeldConversion
      .mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
      )
      .mockResolvedValueOnce({
        kept: true,
        conversion_id: "90452",
        operation_status: "completed",
        idempotency_key: "server-echo-0000014",
        replayed: false,
      });
    const user = userEvent.setup();
    await renderPage();
    const review = screen.getByRole("button", {
      name: "Review held conversion 90452",
    });
    await user.click(review);
    await decideIn(
      user,
      screen.getByRole("dialog", { name: AGODA }),
      "Keep on hold",
    );
    await user.keyboard("{Escape}");
    await user.click(review);
    const again = screen.getByRole("dialog", { name: AGODA });
    expect(
      await within(again).findByRole("textbox", { name: "Reason" }),
    ).toBeDisabled();
    const previews = h.previewHeldConversion.mock.calls.length;
    failed = true;
    await act(async () => {
      fail({ status: 502, data: "<html>502 Bad Gateway</html>" });
    });
    // The preview it shows was read while the decision ran: read it again.
    expect(h.previewHeldConversion).toHaveBeenCalledTimes(previews + 1);
    expect(
      within(again).queryByRole("radio", { name: "Keep on hold" }),
    ).toBeNull();
    expect(within(again).getByText("Loading the decision")).toBeInTheDocument();
    // The reopened panel does not carry the line, so the page shows it
    // (#5218 r2, R4).
    expect(screen.getByText(MAYBE_90452)).toHaveAttribute("role", "alert");
    await act(async () => {
      fresh(heldPreview(row, "tok-90452-fresh-00000"));
    });
    // A fresh preview of a row still open does not settle it.
    expect(screen.getByText(MAYBE_90452)).toBeInTheDocument();
    await decideIn(user, again, "Keep on hold");
    await waitFor(() =>
      expect(h.decideHeldConversion).toHaveBeenCalledTimes(2),
    );
    const [sent, next] = sentBodies();
    expect(sent.preview_token).toBe("tok-90452-before-0000");
    expect(next.preview_token).toBe("tok-90452-fresh-00000");
    expect(next.idempotency_key).not.toBe(sent.idempotency_key);
  });

  it("after no answer, opening another row keeps the may-have-been-saved line on the page until that row's decision is answered (#5218)", async () => {
    answerBoard();
    h.decideHeldConversion
      .mockRejectedValueOnce({
        status: 504,
        data: "<html>504 Gateway Time-out</html>",
      })
      .mockResolvedValueOnce({
        kept: true,
        conversion_id: "90452",
        operation_status: "completed",
        idempotency_key: "server-echo-0000015",
        replayed: false,
      });
    const user = userEvent.setup();
    await renderPage();
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90452" }),
    );
    const first = screen.getByRole("dialog", { name: AGODA });
    await decideIn(user, first, "Keep on hold");
    expect(await within(first).findByRole("alert")).toHaveTextContent(
      DECISION_UNKNOWN,
    );
    // The panel says it, so the page does not say it twice.
    expect(screen.queryByText(MAYBE_90452)).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90401" }),
    );
    expect(screen.getByText(MAYBE_90452)).toHaveAttribute("role", "alert");
    await user.keyboard("{Escape}");
    expect(screen.getByText(MAYBE_90452)).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90452" }),
    );
    // A fresh panel starts over without the line, so the page keeps it.
    const again = screen.getByRole("dialog", { name: AGODA });
    expect(screen.getByText(MAYBE_90452)).toBeInTheDocument();
    await decideIn(user, again, "Keep on hold");
    expect(await screen.findByText(KEPT_90452)).toBeInTheDocument();
    expect(screen.queryByText(MAYBE_90452)).toBeNull();
  });

  it("after no answer, closing the panel and opening the same row again keeps the may-have-been-saved line on the page (#5218)", async () => {
    answerBoard();
    h.decideHeldConversion.mockRejectedValueOnce({ status: 502, data: "" });
    const user = userEvent.setup();
    await renderPage();
    const review = screen.getByRole("button", {
      name: "Review held conversion 90452",
    });
    await user.click(review);
    const first = screen.getByRole("dialog", { name: AGODA });
    await decideIn(user, first, "Keep on hold");
    expect(await within(first).findByRole("alert")).toHaveTextContent(
      DECISION_UNKNOWN,
    );
    expect(screen.queryByText(MAYBE_90452)).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.getByText(MAYBE_90452)).toHaveAttribute("role", "alert");
    await user.click(review);
    // The new panel starts over without its own line: the page keeps it.
    const again = screen.getByRole("dialog", { name: AGODA });
    expect(within(again).queryByText(DECISION_UNKNOWN)).toBeNull();
    expect(screen.getByText(MAYBE_90452)).toBeInTheDocument();
  });

  it("no answer that lands just after Esc, while the panel slides out: the page says it may have been saved, and still does once the row is opened again on a fresh preview (#5709 M2, review round 3 of PR #5748, M1)", async () => {
    answerBoard();
    let fail: (error: unknown) => void = () => {};
    h.decideHeldConversion.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    const user = userEvent.setup();
    await renderPage();
    const review = screen.getByRole("button", {
      name: "Review held conversion 90452",
    });
    await user.click(review);
    const panel = screen.getByRole("dialog", { name: AGODA });
    await decideIn(user, panel, "Keep on hold");
    escapeNow();
    await act(async () => {
      fail({ status: 502, data: "<html>502 Bad Gateway</html>" });
    });
    expect(screen.getByText(MAYBE_90452)).toHaveAttribute("role", "alert");
    // The closed panel, redrawn by the answer, still draws what it showed.
    expect(within(panel).queryByText("Loading the decision")).toBeNull();
    expect(
      within(panel).getAllByRole("radio", {
        name: "Keep on hold",
        hidden: true,
      }),
    ).toHaveLength(1);
    await waitFor(() => expect(panelsInDom()).toBe(0), { timeout: 5000 });
    expect(screen.getByText(MAYBE_90452)).toHaveAttribute("role", "alert");
    const previews = h.previewHeldConversion.mock.calls.length;
    await user.click(review);
    const again = screen.getByRole("dialog", { name: AGODA });
    await within(again).findByRole("radio", { name: "Keep on hold" });
    // The new panel starts over, so the page keeps saying it.
    expect(within(again).queryByText(DECISION_UNKNOWN)).toBeNull();
    expect(screen.getByText(MAYBE_90452)).toHaveAttribute("role", "alert");
    expect(h.previewHeldConversion).toHaveBeenCalledTimes(previews + 1);
  });

  it("the row opened again while its panel still slides out reads a preview of its own, never the closing panel's, and closing drops the preview at once (#5709 M2, review round 3 of PR #5748, M1)", async () => {
    answerBoard();
    const row = board("90452");
    let reads = 0;
    // The server keeps the row between the two openings: the second read
    // offers Update note where the first offered Keep on hold.
    h.previewHeldConversion.mockImplementation(() => {
      reads += 1;
      return Promise.resolve(reads === 1 ? heldPreview(row) : keptPreview(row));
    });
    const client = makeTestQueryClient();
    const user = userEvent.setup();
    await renderPage(client);
    const review = screen.getByRole("button", {
      name: "Review held conversion 90452",
    });
    await user.click(review);
    const first = screen.getByRole("dialog", { name: AGODA });
    await within(first).findByRole("radio", { name: "Keep on hold" });
    const key = ["held-decision-preview", "90452"];
    escapeNow();
    expect(client.getQueryCache().find({ queryKey: key })).toBeUndefined();
    // The closed panel still draws what it showed, never a loading block.
    expect(
      within(first).getAllByRole("radio", {
        name: "Keep on hold",
        hidden: true,
      }),
    ).toHaveLength(1);
    expect(within(first).queryByText("Loading the decision")).toBeNull();
    fireEvent.click(review);
    expect(panelsInDom()).toBe(h.motion ? 2 : 1);
    const again = screen.getByRole("dialog", { name: AGODA });
    expect(again).not.toBe(first);
    expect(
      await within(again).findByRole("radio", { name: "Update note" }),
    ).not.toBeChecked();
    expect(
      within(again).queryByRole("radio", { name: "Keep on hold" }),
    ).toBeNull();
    expect(h.previewHeldConversion).toHaveBeenCalledTimes(2);
    // Once the closed panel has gone, the open one still has its preview.
    await waitFor(() => expect(panelsInDom()).toBe(1), { timeout: 5000 });
    expect(client.getQueryCache().find({ queryKey: key })).toBeDefined();
    expect(
      within(again).getByRole("radio", { name: "Update note" }),
    ).toBeInTheDocument();
    expect(h.previewHeldConversion).toHaveBeenCalledTimes(2);
  });

  it("after no answer on one row, the next row's panel is its own: an empty reason, cards on, and its own request with a new key (#5218)", async () => {
    answerBoard();
    h.decideHeldConversion
      .mockRejectedValueOnce({ status: 502, data: "" })
      .mockResolvedValueOnce({
        released: true,
        conversion_id: "90401",
        restored_status: "approved",
        operation_status: "completed",
        idempotency_key: "server-echo-0000016",
        replayed: false,
      });
    const user = userEvent.setup();
    await renderPage();
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90452" }),
    );
    const first = screen.getByRole("dialog", { name: AGODA });
    await decideIn(user, first, "Keep on hold");
    expect(
      await within(first).findByRole("textbox", { name: "Reason" }),
    ).toBeDisabled();
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90401" }),
    );
    const other = screen.getByRole("dialog", { name: SHOPEE });
    const reason = await within(other).findByRole("textbox", {
      name: "Reason",
    });
    expect(reason).toHaveValue("");
    expect(reason).toBeEnabled();
    expect(within(other).queryByRole("alert")).toBeNull();
    const release = within(other).getByRole("radio", { name: "Release" });
    expect(release).toBeEnabled();
    await user.click(release);
    await decideIn(user, other, "Release to Approved");
    await waitFor(() =>
      expect(h.decideHeldConversion).toHaveBeenCalledTimes(2),
    );
    const [sent, next] = sentBodies();
    expect(next).toMatchObject({
      conversion_id: "90401",
      decision: "release",
      preview_token: "tok-90401-aaaaaaaa",
    });
    expect(next.idempotency_key).not.toBe(sent.idempotency_key);
  });

  it.each([
    [
      "a Keep that went through",
      {
        kept: true,
        conversion_id: "90452",
        operation_status: "completed",
        idempotency_key: "server-echo-0000017",
        replayed: false,
      },
      KEPT_90452,
      "status",
    ],
    [
      "a refusal",
      {
        kept: false,
        reason: "not_an_open_hold",
        operation_status: "refused",
        idempotency_key: "server-echo-0000018",
        replayed: false,
      },
      "Conversion 90452. Not done: It is no longer an open hold.",
      "alert",
    ],
  ] as const)(
    "a late answer for one row never closes another row's panel: %s lands on the page, not in that panel (#5218)",
    async (_label, result, words, role) => {
      answerBoard();
      let answer: (value: unknown) => void = () => {};
      h.decideHeldConversion.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      const user = userEvent.setup();
      await renderPage();
      await user.click(
        screen.getByRole("button", { name: "Review held conversion 90452" }),
      );
      await decideIn(
        user,
        screen.getByRole("dialog", { name: AGODA }),
        "Keep on hold",
      );
      await user.click(
        screen.getByRole("button", { name: "Review held conversion 90401" }),
      );
      const other = screen.getByRole("dialog", { name: SHOPEE });
      await act(async () => {
        answer(result);
      });
      expect(await screen.findByText(words)).toHaveAttribute("role", role);
      expect(screen.getByRole("dialog", { name: SHOPEE })).toBe(other);
      expect(within(other).queryByRole("alert")).toBeNull();
      expect(
        await within(other).findByRole("textbox", { name: "Reason" }),
      ).toBeEnabled();
      expect(h.decideHeldConversion).toHaveBeenCalledTimes(1);
    },
  );
  it("a decision whose re-read fails: focus goes to the outcome line, not the page body, when the error block replaces the list (#5218 r2, L1)", async () => {
    const refetch = answerBoard();
    h.decideHeldConversion.mockResolvedValue({
      released: true,
      conversion_id: "90401",
      restored_status: "approved",
      operation_status: "completed",
      idempotency_key: "server-echo-0000021",
      replayed: false,
    });
    const client = makeTestQueryClient();
    const user = userEvent.setup();
    const view = await renderPage(client);
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90401" }),
    );
    const panel = screen.getByRole("dialog", { name: SHOPEE });
    await user.click(
      await within(panel).findByRole("radio", { name: "Release" }),
    );
    await decideIn(user, panel, "Release to Approved");
    const done = await screen.findByText(
      "You released conversion 90401. It now shows the partner's status: Approved. Saved in Platform activity.",
    );
    // The re-read fails later: TanStack keeps the old data and sets isError.
    h.useHeldConversions.mockReturnValue({
      data: boardList,
      isPending: false,
      isError: true,
      error: { status: 500, data: "" },
      refetch,
    });
    view.rerender(pageTree(client));
    expect(
      screen.queryByRole("button", { name: "Review held conversion 90401" }),
    ).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    // The E1 error line that replaces the list takes the lost focus itself
    // (#5710 UX 17), and the outcome line stays on the page above it.
    expect(screen.getByRole("alert")).toHaveFocus();
    expect(done).toBeInTheDocument();
  });

  it("after no answer to a Keep, opening the row again on a preview that shows it kept with the note sent settles the line, and nothing is chosen (#5218 r2 L2, round 3)", async () => {
    answerBoard();
    const row = board("90452");
    let kept = false;
    h.previewHeldConversion.mockImplementation(() =>
      Promise.resolve(kept ? keptPreview(row) : heldPreview(row)),
    );
    h.decideHeldConversion.mockImplementationOnce(() => {
      kept = true;
      return Promise.reject({ status: 502, data: "" });
    });
    const user = userEvent.setup();
    await renderPage();
    const review = screen.getByRole("button", {
      name: "Review held conversion 90452",
    });
    await user.click(review);
    await decideIn(
      user,
      screen.getByRole("dialog", { name: AGODA }),
      "Keep on hold",
    );
    await user.keyboard("{Escape}");
    expect(screen.getByText(MAYBE_90452)).toBeInTheDocument();
    await user.click(review);
    const again = screen.getByRole("dialog", { name: AGODA });
    const keep = await within(again).findByRole("radio", {
      name: "Update note",
    });
    expect(keep).not.toBeChecked();
    expect(
      within(again).getByRole("radio", { name: "Release" }),
    ).not.toBeChecked();
    await waitFor(() => expect(screen.queryByText(MAYBE_90452)).toBeNull());
  });

  it.each([
    [
      "a Release, on a preview that says the row is kept but Release is still open, keeps the line",
      "release",
      true,
    ],
    [
      "a Release, on a preview where nothing is open any more, settles the line",
      "closed",
      false,
    ],
  ] as const)(
    "after no answer to %s (#5218 r2, L2)",
    async (_label, after, stays) => {
      answerBoard();
      const row = board("90401");
      let answered = false;
      const closed = heldPreview(
        heldRow({
          ...row,
          open_hold: false,
          release: {
            possible: false,
            restores_to: null,
            refusal: "already_released",
          },
        }),
      );
      h.previewHeldConversion.mockImplementation(() =>
        Promise.resolve(
          !answered
            ? heldPreview(row)
            : after === "release"
              ? keptPreview(row)
              : closed,
        ),
      );
      h.decideHeldConversion.mockImplementationOnce(() => {
        answered = true;
        return Promise.reject({ status: 504, data: "" });
      });
      const user = userEvent.setup();
      await renderPage();
      const review = screen.getByRole("button", {
        name: "Review held conversion 90401",
      });
      await user.click(review);
      const panel = screen.getByRole("dialog", { name: SHOPEE });
      await user.click(
        await within(panel).findByRole("radio", { name: "Release" }),
      );
      await decideIn(user, panel, "Release to Approved");
      await user.keyboard("{Escape}");
      const line = `Conversion 90401. ${DECISION_UNKNOWN_CLOSED}`;
      expect(screen.getByText(line)).toBeInTheDocument();
      await user.click(review);
      const again = screen.getByRole("dialog", { name: SHOPEE });
      await within(again).findByRole("radio", { name: "Release" });
      if (stays) {
        expect(screen.getByText(line)).toBeInTheDocument();
      } else {
        await waitFor(() => expect(screen.queryByText(line)).toBeNull());
      }
    },
  );

  it("after no answer on two rows, a re-read that drops one settles only that row's line; the row still listed keeps its line (#5218 r2 delta, Low 1)", async () => {
    const refetch = answerBoard();
    h.decideHeldConversion
      .mockRejectedValueOnce({ status: 502, data: "" })
      .mockRejectedValueOnce({ status: 504, data: "" });
    const client = makeTestQueryClient();
    const user = userEvent.setup();
    const view = await renderPage(client);
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90452" }),
    );
    const first = screen.getByRole("dialog", { name: AGODA });
    await decideIn(user, first, "Keep on hold");
    expect(await within(first).findByRole("alert")).toHaveTextContent(
      DECISION_UNKNOWN,
    );
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90401" }),
    );
    const other = screen.getByRole("dialog", { name: SHOPEE });
    await decideIn(user, other, "Keep on hold");
    expect(await within(other).findByRole("alert")).toHaveTextContent(
      DECISION_UNKNOWN,
    );
    await user.keyboard("{Escape}");
    const maybe90401 = `Conversion 90401. ${DECISION_UNKNOWN_CLOSED}`;
    expect(screen.getByText(MAYBE_90452)).toBeInTheDocument();
    expect(screen.getByText(maybe90401)).toBeInTheDocument();
    // A later re-read still lists 90452 and no longer lists 90401.
    answerBoardWithout("90401", refetch);
    view.rerender(pageTree(client));
    expect(
      screen.queryByRole("button", { name: "Review held conversion 90401" }),
    ).toBeNull();
    expect(screen.queryByText(maybe90401)).toBeNull();
    expect(screen.getByText(MAYBE_90452)).toHaveAttribute("role", "alert");
  });

  it("after no answer, a re-read that no longer lists the row settles its line (#5218 r2, L2)", async () => {
    const refetch = answerBoard();
    h.decideHeldConversion.mockRejectedValueOnce({ status: 502, data: "" });
    const client = makeTestQueryClient();
    const user = userEvent.setup();
    const view = await renderPage(client);
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90452" }),
    );
    await decideIn(
      user,
      screen.getByRole("dialog", { name: AGODA }),
      "Keep on hold",
    );
    await user.keyboard("{Escape}");
    expect(screen.getByText(MAYBE_90452)).toBeInTheDocument();
    // Another decision's re-read answers without the row.
    answerBoardWithout("90452", refetch);
    view.rerender(pageTree(client));
    expect(screen.queryByText(MAYBE_90452)).toBeNull();
  });

  it("a refusal and then no answer in one panel: after it closes, only the may-have-been-saved line shows (#5218 r2, R1)", async () => {
    answerBoard();
    h.decideHeldConversion
      .mockRejectedValueOnce({
        status: 409,
        data: { statusCode: 409, message: STALE },
      })
      .mockRejectedValueOnce({ status: 502, data: "" });
    const user = userEvent.setup();
    await renderPage();
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90452" }),
    );
    const panel = screen.getByRole("dialog", { name: AGODA });
    await decideIn(user, panel, "Keep on hold");
    expect(await within(panel).findByRole("alert")).toHaveTextContent(STALE);
    await user.click(
      await within(panel).findByRole("checkbox", { name: TICK }),
    );
    await user.click(
      within(panel).getByRole("button", { name: "Keep on hold" }),
    );
    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      DECISION_UNKNOWN,
    );
    await user.keyboard("{Escape}");
    expect(screen.getByText(MAYBE_90452)).toBeInTheDocument();
    expect(screen.queryByText(`Conversion 90452. ${STALE}`)).toBeNull();
  });

  it("no answer and then an answered refusal in one panel: after it closes, only the refusal shows (#5218 r2, R2)", async () => {
    answerBoard();
    h.decideHeldConversion
      .mockRejectedValueOnce({ status: 502, data: "" })
      .mockRejectedValueOnce({
        status: 409,
        data: { statusCode: 409, message: STALE },
      });
    const user = userEvent.setup();
    await renderPage();
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90452" }),
    );
    const panel = screen.getByRole("dialog", { name: AGODA });
    await decideIn(user, panel, "Keep on hold");
    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      DECISION_UNKNOWN,
    );
    await user.click(within(panel).getByRole("checkbox", { name: TICK }));
    await user.click(
      within(panel).getByRole("button", { name: "Keep on hold" }),
    );
    expect(await within(panel).findByRole("alert")).toHaveTextContent(STALE);
    await user.keyboard("{Escape}");
    expect(screen.getByText(`Conversion 90452. ${STALE}`)).toBeInTheDocument();
    expect(screen.queryByText(MAYBE_90452)).toBeNull();
  });
  it("after no answer to a note change, a preview that shows another note keeps the line (#5218 round 3)", async () => {
    answerBoard();
    const row = board("90455");
    h.previewHeldConversion.mockImplementation(() =>
      Promise.resolve(
        keptPreview(row, "Asked the partner for the order export"),
      ),
    );
    h.decideHeldConversion.mockRejectedValueOnce({ status: 502, data: "" });
    const user = userEvent.setup();
    await renderPage();
    const review = screen.getByRole("button", {
      name: "Review held conversion 90455",
    });
    await user.click(review);
    const panel = screen.getByRole("dialog", { name: "Lazada TH · 64.00 THB" });
    await user.click(
      await within(panel).findByRole("radio", { name: "Update note" }),
    );
    await user.type(
      within(panel).getByRole("textbox", { name: "Note" }),
      "Partner called back, the export arrives on Monday",
    );
    await user.click(within(panel).getByRole("checkbox", { name: TICK }));
    await user.click(
      within(panel).getByRole("button", { name: "Update note" }),
    );
    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      DECISION_UNKNOWN,
    );
    await user.keyboard("{Escape}");
    const line = `Conversion 90455. ${DECISION_UNKNOWN_CLOSED}`;
    expect(screen.getByText(line)).toBeInTheDocument();
    await user.click(review);
    await within(
      screen.getByRole("dialog", { name: "Lazada TH · 64.00 THB" }),
    ).findByRole("radio", { name: "Update note" });
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it("a note change on a kept row: the page says the note was updated, never that it was kept again, and the panel closes (#5218 round 3)", async () => {
    const refetch = answerBoard();
    h.previewHeldConversion.mockResolvedValue(
      keptPreview(board("90455"), "Asked the partner for the order export"),
    );
    h.decideHeldConversion.mockResolvedValue({
      kept: true,
      note_updated: true,
      conversion_id: "90455",
      operation_status: "completed",
      idempotency_key: "server-echo-0000023",
      replayed: false,
    });
    const user = userEvent.setup();
    await renderPage();
    await user.click(
      screen.getByRole("button", { name: "Review held conversion 90455" }),
    );
    const panel = screen.getByRole("dialog", { name: "Lazada TH · 64.00 THB" });
    await user.click(
      await within(panel).findByRole("radio", { name: "Update note" }),
    );
    await user.type(
      within(panel).getByRole("textbox", { name: "Note" }),
      "Partner called back, the export arrives on Monday",
    );
    await user.click(within(panel).getByRole("checkbox", { name: TICK }));
    await user.click(
      within(panel).getByRole("button", { name: "Update note" }),
    );
    expect(
      await screen.findByText(
        "You updated the note on conversion 90455. It stays on hold, and nothing else changed. Saved in Platform activity.",
      ),
    ).toHaveAttribute("role", "status");
    expect(screen.queryByText(/You kept conversion 90455/)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(refetch).toHaveBeenCalledTimes(1);
  });
}
