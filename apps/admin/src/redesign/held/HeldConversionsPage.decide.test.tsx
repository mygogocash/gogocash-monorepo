// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HeldConversionRow } from "@/lib/api/moneyOperationsApi";
import type { Permission } from "@/lib/rbac";
import { ROLE_PERMISSIONS } from "@/lib/rbac/permissions";

const h = vi.hoisted(() => ({
  useHeldConversions: vi.fn(),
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
import { BOARD_ROWS, boardList, heldPreview } from "./heldFixtures";

const REASON = "Matched the order in the partner export";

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
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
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
