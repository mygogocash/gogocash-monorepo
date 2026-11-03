// @vitest-environment happy-dom
/**
 * Invite claims, redesign page 47 (#4236): one render test per drawn board,
 * 1A to 1G, the role rule for Approve and Reject, the server's words for a
 * refusal, accessible names, and Escape.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { ReferralClaim } from "@/types/adminModules";

const h = vi.hoisted(() => ({
  getReferralClaims: vi.fn(),
  decideReferralClaim: vi.fn(),
  lookupMember: vi.fn(),
  perms: { apiRole: "superadmin" as string | undefined },
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getReferralClaims: h.getReferralClaims,
  decideReferralClaim: h.decideReferralClaim,
}));

vi.mock("@/lib/api/adminV2SharedApi", () => ({
  lookupMember: h.lookupMember,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: h.perms.apiRole }),
}));

import { EMPTY_VALUE } from "../format";
import InviteClaimsPage from "./InviteClaimsPage";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.now();
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";

function claim(
  extra: Partial<ReferralClaim> & Pick<ReferralClaim, "id">,
): ReferralClaim {
  return {
    claimantId: "",
    claimantName: "",
    inviterId: "",
    inviterName: "",
    namedBy: "",
    masked: "",
    evidence: "",
    referralCode: "",
    status: "pending",
    filedAt: null,
    decidedAt: null,
    decidedBy: null,
    decidedReason: null,
    ...extra,
  };
}

const OLDEST = claim({
  id: "66f1c2a9e4b07d3a1c5e9a01",
  claimantId: "66f1c2a9e4b07d3a1c5e8f21",
  claimantName: "mali.t",
  inviterId: "66f1c2a9e4b07d3a1c5e8f20",
  inviterName: "somchai.j",
  namedBy: "user_id",
  masked: "•••8f21",
  evidence: "route",
  filedAt: new Date(NOW - 5 * DAY - 2 * HOUR).toISOString(),
});

const NO_ACCOUNT = claim({
  id: "66f1c2a9e4b07d3a1c5e9a02",
  inviterId: "66f1c2a9e4b07d3a1c5e8f22",
  inviterName: "wanida.c",
  namedBy: "email",
  masked: "noknok•••",
  evidence: "inviter_reported",
  status: "unmatched",
  filedAt: new Date(NOW - 4 * DAY).toISOString(),
});

const NEWEST = claim({
  id: "66f1c2a9e4b07d3a1c5e9a03",
  claimantId: "66f1c2a9e4b07d3a1c5e8f24",
  claimantName: "ploy.s",
  inviterId: "66f1c2a9e4b07d3a1c5e8f23",
  inviterName: "niran.k",
  namedBy: "phone",
  masked: "081•••5678",
  evidence: "inviter_reported",
  filedAt: new Date(NOW - DAY - 3 * HOUR).toISOString(),
});

const APPROVED = claim({
  id: "66f1c2a9e4b07d3a1c5e9a11",
  claimantId: "66f1c2a9e4b07d3a1c5e8f26",
  claimantName: "kanya.p",
  inviterId: "66f1c2a9e4b07d3a1c5e8f25",
  inviterName: "arthit.s",
  namedBy: "user_id",
  masked: "•••8f26",
  evidence: "route",
  status: "approved",
  filedAt: new Date(NOW - 21 * DAY).toISOString(),
  decidedAt: new Date(NOW - 19 * DAY).toISOString(),
  decidedBy: "auto",
});

const REJECTED = claim({
  id: "66f1c2a9e4b07d3a1c5e9a21",
  claimantId: "66f1c2a9e4b07d3a1c5e8f2a",
  claimantName: "tawan.b",
  inviterId: "66f1c2a9e4b07d3a1c5e8f29",
  inviterName: "chai.w",
  referralCode: "K7M2QX",
  status: "rejected",
  filedAt: new Date(NOW - 30 * DAY).toISOString(),
  decidedAt: new Date(NOW - 28 * DAY).toISOString(),
  decidedBy: "66f1c2a9e4b07d3a1c5e7b01",
  decidedReason: "No sign of an invitation.",
});

const WAITING = [OLDEST, NO_ACCOUNT, NEWEST];

/** Waiting claims, oldest first, for the paging tests: inviters invite.1 to invite.<count>. */
function manyWaiting(count: number): ReferralClaim[] {
  return Array.from({ length: count }, (_, index) => {
    const n = String(index + 1).padStart(3, "0");
    return claim({
      id: `66f1c2a9e4b07d3a1c5e9${n}`,
      claimantId: `66f1c2a9e4b07d3a1c5e7${n}`,
      claimantName: `friend.${index + 1}`,
      inviterId: `66f1c2a9e4b07d3a1c5e8${n}`,
      inviterName: `invite.${index + 1}`,
      namedBy: "user_id",
      evidence: "route",
      filedAt: new Date(NOW - (count - index) * HOUR).toISOString(),
    });
  });
}

type Tab = "pending" | "approved" | "rejected";
type Params = { status?: string; page?: string; limit?: string };

function pageOf(rows: ReferralClaim[], params: Params) {
  const limit = Number(params.limit ?? "20");
  const at = Number(params.page ?? "1");
  return {
    items: rows.slice((at - 1) * limit, at * limit),
    total: rows.length,
  };
}

/** Each tab answers its own rows and total, as GET /admin/referral-claims does. */
function serve(lists: Partial<Record<Tab, ReferralClaim[]>>) {
  h.getReferralClaims.mockImplementation(async (params: Params) =>
    pageOf(lists[(params.status ?? "pending") as Tab] ?? [], params),
  );
}

function serverError(status: number, message: string) {
  return Object.assign(new Error(message), {
    response: { status, data: { statusCode: status, message } },
  });
}

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <InviteClaimsPage />
    </QueryClientProvider>,
  );
}

async function openClaim(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await user.click(await screen.findByRole("button", { name }));
  return screen.getByRole("dialog", { name: /^Claim from / });
}

beforeEach(() => {
  h.getReferralClaims.mockReset();
  h.decideReferralClaim.mockReset();
  h.lookupMember.mockReset();
  h.perms.apiRole = "superadmin";
});

afterEach(() => {
  cleanup();
});

describe("Invite claims (#4236)", () => {
  it("1A Invite claims: three frames with each tab's total, Waiting picked, the list oldest first", async () => {
    serve({ pending: WAITING, approved: [APPROVED], rejected: [REJECTED] });
    renderPage();
    const table = await screen.findByRole("table", { name: "Invite claims" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText("somchai.j")).toBeInTheDocument();
    expect(within(rows[1]).getByText("wanida.c")).toBeInTheDocument();
    expect(within(rows[2]).getByText("niran.k")).toBeInTheDocument();

    // How they named the friend, with how much to trust it.
    expect(within(rows[0]).getByText("By User ID")).toBeInTheDocument();
    expect(within(rows[0]).getByText("Strong match")).toBeInTheDocument();
    expect(within(rows[2]).getByText("By phone number")).toBeInTheDocument();
    expect(within(rows[2]).getByText("May be a guess")).toBeInTheDocument();
    expect(
      within(rows[2]).getByText("Detail given: 081•••5678"),
    ).toBeInTheDocument();

    // The friend's account, or No account found in amber.
    expect(within(rows[0]).getByText("mali.t")).toBeInTheDocument();
    expect(within(rows[1]).getByText("No account found")).toHaveClass(
      "text-ggc-warning",
    );

    // A claim's age turns amber after 3 days.
    expect(within(rows[0]).getByText("5 days")).toHaveClass("text-ggc-warning");
    expect(within(rows[1]).getByText("4 days")).toHaveClass("text-ggc-warning");
    expect(within(rows[2]).getByText("1 day")).toHaveClass(
      "text-ggc-ink-muted",
    );

    expect(
      within(rows[0]).getByRole("button", {
        name: "Review claim from somchai.j",
      }),
    ).toBeInTheDocument();

    const waiting = screen.getByRole("button", { name: /^Waiting/ });
    expect(waiting).toHaveAttribute("aria-pressed", "true");
    await waitFor(() =>
      expect(within(waiting).getByText("3")).toBeInTheDocument(),
    );
    const approved = screen.getByRole("button", { name: /^Approved/ });
    expect(approved).toHaveAttribute("aria-pressed", "false");
    await waitFor(() =>
      expect(within(approved).getByText("1")).toBeInTheDocument(),
    );
    expect(
      within(screen.getByRole("button", { name: /^Rejected/ })).getByText("1"),
    ).toBeInTheDocument();

    expect(h.getReferralClaims).toHaveBeenCalledWith({
      status: "pending",
      page: "1",
      limit: "10",
    });
    for (const status of ["pending", "approved", "rejected"]) {
      expect(h.getReferralClaims).toHaveBeenCalledWith({
        status,
        page: "1",
        limit: "1",
      });
    }
  });

  it("1A: a frame picks its tab, and a settled claim opens with View", async () => {
    serve({ pending: WAITING, approved: [APPROVED], rejected: [REJECTED] });
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("table", { name: "Invite claims" });
    await user.click(screen.getByRole("button", { name: /^Approved/ }));
    expect(screen.getByRole("button", { name: /^Approved/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const table = await screen.findByRole("table", { name: "Invite claims" });
    await waitFor(() =>
      expect(within(table).getByText("arthit.s")).toBeInTheDocument(),
    );
    expect(within(table).queryByText("somchai.j")).toBeNull();
    expect(h.getReferralClaims).toHaveBeenCalledWith({
      status: "approved",
      page: "1",
      limit: "10",
    });

    const dialog = await openClaim(user, "View claim from arthit.s");
    expect(
      within(dialog).getByText("Automatically, by the app"),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("No reason given")).toBeInTheDocument();
    expect(within(dialog).queryByText(/^Waiting /)).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: "Approve" }),
    ).toBeNull();
  });

  it("1B Review: the claim, the account found, the greyed Platform activity note and what approving does; Approve sends the reason", async () => {
    serve({ pending: WAITING });
    h.decideReferralClaim.mockResolvedValue({
      settled: true,
      status: "approved",
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openClaim(user, "Review claim from niran.k");
    expect(dialog).toHaveAccessibleName("Claim from niran.k");
    expect(within(dialog).getByText("Waiting 1 day")).toBeInTheDocument();
    expect(
      within(dialog).getByText("By phone number · may be a guess"),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("081•••5678")).toBeInTheDocument();
    expect(
      within(dialog).getByText("Only the inviter's word."),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("ploy.s")).toBeInTheDocument();
    expect(
      within(dialog).getByText("Saved in Platform activity"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText("Waiting on the server"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(/^Approving pays nothing now\./),
    ).toBeInTheDocument();

    await user.type(
      within(dialog).getByRole("textbox", { name: "Why (optional)" }),
      "  The friend confirmed it.  ",
    );
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(h.decideReferralClaim).toHaveBeenCalledWith(
        "66f1c2a9e4b07d3a1c5e9a03",
        { approve: true, reason: "The friend confirmed it." },
      ),
    );
    const done = await screen.findByText(
      "Approved. The inviter earns from this friend's next approved purchase.",
    );
    expect(done).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("1B Review, no account found: Approve waits for the account found with the member lookup, then sends its User ID", async () => {
    serve({ pending: WAITING });
    h.lookupMember.mockResolvedValue({
      member: {
        userId: "665f0c0ffee00000000000a1",
        name: { displayName: "somchai.k", source: "username" },
        status: "active",
        walletFrozen: false,
        walletFrozenAt: null,
        matchedBy: "email",
      },
      ambiguous: false,
    });
    h.decideReferralClaim.mockResolvedValue({
      settled: true,
      status: "approved",
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openClaim(user, "Review claim from wanida.c");
    expect(within(dialog).getByText("No account found")).toBeInTheDocument();
    const approve = within(dialog).getByRole("button", { name: "Approve" });
    expect(approve).toBeDisabled();
    await user.type(
      within(dialog).getByRole("textbox", { name: "Friend's account" }),
      "somchai@example.com",
    );
    expect(
      await within(dialog).findByText("Member found by email.", undefined, {
        timeout: 3000,
      }),
    ).toBeInTheDocument();
    expect(h.lookupMember).toHaveBeenCalledWith("somchai@example.com");
    await waitFor(() => expect(approve).toBeEnabled());
    await user.click(approve);
    await waitFor(() =>
      expect(h.decideReferralClaim).toHaveBeenCalledWith(
        "66f1c2a9e4b07d3a1c5e9a02",
        { approve: true, friend_id: "665f0c0ffee00000000000a1" },
      ),
    );
  });

  it("1C Reject with a reason: Reject asks why, Reject claim waits for words, then sends them", async () => {
    serve({ pending: WAITING });
    h.decideReferralClaim.mockResolvedValue({
      settled: true,
      status: "rejected",
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openClaim(user, "Review claim from niran.k");
    await user.click(within(dialog).getByRole("button", { name: "Reject" }));
    expect(
      within(dialog).getByRole("heading", { name: "Reject with a reason" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "Rejecting changes nothing on either account. The inviter reads Not found in the app.",
      ),
    ).toBeInTheDocument();
    const why = within(dialog).getByRole("textbox", { name: "Why" });
    expect(why).toHaveFocus();
    const confirm = within(dialog).getByRole("button", {
      name: "Reject claim",
    });
    expect(confirm).toBeDisabled();
    await user.type(why, "   ");
    expect(confirm).toBeDisabled();
    await user.type(why, "No sign of an invitation.");
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() =>
      expect(h.decideReferralClaim).toHaveBeenCalledWith(
        "66f1c2a9e4b07d3a1c5e9a03",
        { approve: false, reason: "No sign of an invitation." },
      ),
    );
    expect(
      await screen.findByText(
        "Rejected. The inviter reads Not found in the app.",
      ),
    ).toHaveFocus();
  });

  it("1C: Back returns to the review, keeps the words and moves focus to them", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openClaim(user, "Review claim from niran.k");
    await user.click(within(dialog).getByRole("button", { name: "Reject" }));
    await user.type(
      within(dialog).getByRole("textbox", { name: "Why" }),
      "Draft",
    );
    await user.click(within(dialog).getByRole("button", { name: "Back" }));
    expect(
      within(dialog).getByRole("heading", { name: "Decision" }),
    ).toBeInTheDocument();
    const why = within(dialog).getByRole("textbox", { name: "Why (optional)" });
    expect(why).toHaveValue("Draft");
    expect(why).toHaveFocus();
    expect(h.decideReferralClaim).not.toHaveBeenCalled();
  });

  it("1D Refused: the friend gained an inviter while the claim waited, said in words, and the panel stays", async () => {
    serve({ pending: WAITING });
    h.decideReferralClaim.mockResolvedValue({
      settled: false,
      status: "already_referred",
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openClaim(user, "Review claim from somchai.j");
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Not approved. This friend gained an inviter while the claim waited. Nothing was changed.",
    );
    expect(h.decideReferralClaim).toHaveBeenCalledWith(
      "66f1c2a9e4b07d3a1c5e9a01",
      { approve: true },
    );
    expect(
      screen.getByRole("dialog", { name: "Claim from somchai.j" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Approved\./)).toBeNull();
  });

  it("1D: a refused request shows the server's words", async () => {
    serve({ pending: WAITING });
    h.decideReferralClaim.mockRejectedValue(serverError(403, FORBIDDEN));
    const user = userEvent.setup();
    renderPage();
    const dialog = await openClaim(user, "Review claim from somchai.j");
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      `Not saved. ${FORBIDDEN}`,
    );
  });

  it("1E Nothing waiting: the empty words and a 0 in each frame", async () => {
    serve({});
    renderPage();
    expect(await screen.findByText("Nobody is waiting")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Claims appear here when a member says an invitation of theirs was not counted.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
    await waitFor(() =>
      expect(
        within(screen.getByRole("button", { name: /^Waiting/ })).getByText("0"),
      ).toBeInTheDocument(),
    );
  });

  it("1F Loading: grey rows read as Loading invite claims, and a dash in each frame", async () => {
    h.getReferralClaims.mockImplementation(() => new Promise(() => {}));
    renderPage();
    expect(
      await screen.findByText("Loading invite claims"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
    expect(
      within(screen.getByRole("button", { name: /^Waiting/ })).getByText(
        EMPTY_VALUE,
      ),
    ).toBeInTheDocument();
  });

  it("1G Could not load: the server's words with Try again, which loads the list", async () => {
    let failList = true;
    h.getReferralClaims.mockImplementation(async (params: Params) => {
      if (params.limit !== "1" && failList) {
        throw serverError(500, "Internal server error");
      }
      return pageOf(WAITING, params);
    });
    const user = userEvent.setup();
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText("Could not load invite claims"),
    ).toBeInTheDocument();
    expect(
      within(alert).getByText("Internal server error"),
    ).toBeInTheDocument();
    failList = false;
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("table", { name: "Invite claims" }),
    ).toBeInTheDocument();
  });

  it("permission: a viewer reads every claim but sees no Review, Approve, Reject, Why box or lookup", async () => {
    h.perms.apiRole = "viewer";
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("table", { name: "Invite claims" });
    expect(screen.queryAllByRole("button", { name: /^Review / })).toHaveLength(
      0,
    );
    for (const name of ["somchai.j", "wanida.c", "niran.k"]) {
      expect(
        screen.getByRole("button", { name: `View claim from ${name}` }),
      ).toBeInTheDocument();
    }
    const dialog = await openClaim(user, "View claim from wanida.c");
    expect(
      within(dialog).queryAllByRole("button", { name: "Approve" }),
    ).toHaveLength(0);
    expect(
      within(dialog).queryAllByRole("button", { name: "Reject" }),
    ).toHaveLength(0);
    expect(within(dialog).queryAllByRole("textbox")).toHaveLength(0);
    expect(
      within(dialog).getByText(
        "Approving or rejecting a claim needs the Admin role.",
      ),
    ).toBeInTheDocument();
    expect(h.decideReferralClaim).not.toHaveBeenCalled();
  });

  it("permission: an Admin (the approver rank) gets Approve and Reject, as the API allows", async () => {
    h.perms.apiRole = "admin";
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openClaim(user, "Review claim from somchai.j");
    expect(
      within(dialog).getByRole("button", { name: "Approve" }),
    ).toBeEnabled();
    expect(
      within(dialog).getByRole("button", { name: "Reject" }),
    ).toBeEnabled();
  });

  it("permission: a refused list shows the server's words", async () => {
    h.perms.apiRole = "partner_ops";
    h.getReferralClaims.mockRejectedValue(serverError(403, FORBIDDEN));
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText("Could not load invite claims"),
    ).toBeInTheDocument();
    expect(within(alert).getByText(FORBIDDEN)).toBeInTheDocument();
  });

  it("a decision that empties page 2 moves the list back to page 1, never to Nobody is waiting", async () => {
    let waiting = manyWaiting(11);
    h.getReferralClaims.mockImplementation(async (params: Params) =>
      pageOf(waiting, params),
    );
    h.decideReferralClaim.mockImplementation(async (claimId: string) => {
      waiting = waiting.filter((row) => row.id !== claimId);
      return { settled: true, status: "approved" };
    });
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("invite.10");
    await user.click(
      within(
        screen.getByRole("navigation", { name: "Invite claims pages" }),
      ).getByRole("button", { name: "Next" }),
    );
    const dialog = await openClaim(user, "Review claim from invite.11");
    const before = h.getReferralClaims.mock.calls.length;
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(
        h.getReferralClaims.mock.calls.slice(before).map(([params]) => params),
      ).toContainEqual({ status: "pending", page: "1", limit: "10" }),
    );
    expect(await screen.findByText("invite.1")).toBeInTheDocument();
    expect(await screen.findByText("10 of 10")).toBeInTheDocument();
    expect(screen.queryByText("Nobody is waiting")).toBeNull();
  });

  it("says Nobody is waiting only when the server counts no claims", async () => {
    h.getReferralClaims.mockResolvedValue({ items: [], total: 3 });
    renderPage();
    expect(await screen.findByText("0 of 3")).toBeInTheDocument();
    expect(screen.queryByText("Nobody is waiting")).toBeNull();
  });

  it("a reopened panel cannot decide a claim whose decision is still running", async () => {
    serve({ pending: WAITING });
    let settle: (answer: unknown) => void = () => undefined;
    h.decideReferralClaim.mockImplementation(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    const user = userEvent.setup();
    renderPage();
    const first = await openClaim(user, "Review claim from somchai.j");
    await user.click(within(first).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.decideReferralClaim).toHaveBeenCalledTimes(1));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    const again = await openClaim(user, "Review claim from somchai.j");
    expect(
      within(again).getByRole("button", { name: "Approve" }),
    ).toBeDisabled();
    expect(
      within(again).getByRole("button", { name: "Reject" }),
    ).toBeDisabled();
    expect(
      within(again).getByRole("textbox", { name: "Why (optional)" }),
    ).toBeDisabled();
    settle({ settled: true, status: "approved" });
    await waitFor(() =>
      expect(
        within(again).getByRole("button", { name: "Approve" }),
      ).toBeEnabled(),
    );
  });

  it("a frozen wallet found by the lookup cannot be approved, and the words under the field say why", async () => {
    serve({ pending: WAITING });
    h.lookupMember.mockResolvedValue({
      member: {
        userId: "665f0c0ffee00000000000a1",
        name: { displayName: "somchai.k", source: "username" },
        status: "active",
        walletFrozen: true,
        walletFrozenAt: null,
        matchedBy: "email",
      },
      ambiguous: false,
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openClaim(user, "Review claim from wanida.c");
    await user.type(
      within(dialog).getByRole("textbox", { name: "Friend's account" }),
      "somchai@example.com",
    );
    expect(
      await within(dialog).findByText(/Wallet frozen\./, undefined, {
        timeout: 3000,
      }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(/Approve is off until the wallet is unfrozen\./),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Approve" }),
    ).toBeDisabled();
  });

  it("a disabled account found by the lookup cannot be approved", async () => {
    serve({ pending: WAITING });
    h.lookupMember.mockResolvedValue({
      member: {
        userId: "665f0c0ffee00000000000a1",
        name: { displayName: "somchai.k", source: "username" },
        status: "disabled",
        walletFrozen: false,
        walletFrozenAt: null,
        matchedBy: "email",
      },
      ambiguous: false,
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openClaim(user, "Review claim from wanida.c");
    await user.type(
      within(dialog).getByRole("textbox", { name: "Friend's account" }),
      "somchai@example.com",
    );
    expect(
      await within(dialog).findByText(/This account is disabled\./, undefined, {
        timeout: 3000,
      }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Approve" }),
    ).toBeDisabled();
  });

  it("refetches the lists and totals after a settled answer", async () => {
    serve({ pending: WAITING });
    h.decideReferralClaim.mockResolvedValue({
      settled: true,
      status: "approved",
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openClaim(user, "Review claim from niran.k");
    const before = h.getReferralClaims.mock.calls.length;
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(h.getReferralClaims.mock.calls.length).toBeGreaterThan(before),
    );
  });

  it("refetches the lists and totals after a refused answer", async () => {
    serve({ pending: WAITING });
    h.decideReferralClaim.mockResolvedValue({
      settled: false,
      status: "already_referred",
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openClaim(user, "Review claim from niran.k");
    const before = h.getReferralClaims.mock.calls.length;
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(h.getReferralClaims.mock.calls.length).toBeGreaterThan(before),
    );
  });

  it("refetches the lists and totals after a failed request", async () => {
    serve({ pending: WAITING });
    h.decideReferralClaim.mockRejectedValue(serverError(403, FORBIDDEN));
    const user = userEvent.setup();
    renderPage();
    const dialog = await openClaim(user, "Review claim from niran.k");
    const before = h.getReferralClaims.mock.calls.length;
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(h.getReferralClaims.mock.calls.length).toBeGreaterThan(before),
    );
  });

  it("Approve is disabled while its own decision is pending", async () => {
    serve({ pending: WAITING });
    h.decideReferralClaim.mockImplementation(
      () => new Promise(() => undefined),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await openClaim(user, "Review claim from niran.k");
    const approve = within(dialog).getByRole("button", { name: "Approve" });
    await user.click(approve);
    await waitFor(() => expect(approve).toBeDisabled());
  });

  it("page 2 asks the server for page 2", async () => {
    serve({ pending: manyWaiting(11) });
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("invite.10");
    await user.click(
      within(
        screen.getByRole("navigation", { name: "Invite claims pages" }),
      ).getByRole("button", { name: "Next" }),
    );
    await waitFor(() =>
      expect(h.getReferralClaims).toHaveBeenCalledWith({
        status: "pending",
        page: "2",
        limit: "10",
      }),
    );
    expect(await screen.findByText("invite.11")).toBeInTheDocument();
  });

  it("a tab swap mid-load never shows the previous tab's rows", async () => {
    h.getReferralClaims.mockImplementation((params: Params) =>
      params.status === "approved" && params.limit === "10"
        ? new Promise(() => undefined)
        : Promise.resolve(
            pageOf(params.status === "approved" ? [APPROVED] : WAITING, params),
          ),
    );
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("somchai.j");
    await user.click(screen.getByRole("button", { name: /^Approved/ }));
    expect(
      await screen.findByText("Loading invite claims"),
    ).toBeInTheDocument();
    expect(screen.queryByText("somchai.j")).toBeNull();
  });

  it("a11y: every control has an accessible name; Escape closes the panel and focus returns to the opener", async () => {
    serve({ pending: WAITING, approved: [APPROVED], rejected: [REJECTED] });
    const user = userEvent.setup();
    renderPage();
    const opener = await screen.findByRole("button", {
      name: "Review claim from wanida.c",
    });
    await user.click(opener);
    expect(
      screen.getByRole("dialog", { name: "Claim from wanida.c" }),
    ).toBeInTheDocument();
    for (const control of [
      ...screen.getAllByRole("button"),
      ...screen.getAllByRole("textbox"),
      ...screen.getAllByRole("combobox"),
    ]) {
      expect(control).toHaveAccessibleName();
    }
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveFocus();
  });
});

describe("Invite claims: members without a username (D3, #3667)", () => {
  const NAMELESS = claim({
    id: "66f1c2a9e4b07d3a1c5e9a31",
    claimantId: "66f1c2a9e4b07d3a1c5e8f32",
    claimantName: "",
    inviterId: "66f1c2a9e4b07d3a1c5e8f31",
    inviterName: "   ",
    namedBy: "user_id",
    masked: "•••8f32",
    evidence: "route",
    filedAt: new Date(NOW - 2 * HOUR).toISOString(),
  });

  it("the list shows the inviter's and the friend's user ID once each, alone, with Copy user ID, and names the claim by the inviter's ID", async () => {
    serve({ pending: [NAMELESS] });
    renderPage();
    const table = await screen.findByRole("table", { name: "Invite claims" });
    const [row] = within(table).getAllByRole("row").slice(1);
    const cells = within(row).getAllByRole("cell");
    // The Inviter column, then the Friend's account column.
    for (const [cell, id] of [
      [cells[1], NAMELESS.inviterId],
      [cells[3], NAMELESS.claimantId],
    ] as const) {
      expect(within(cell).getAllByText(id)).toHaveLength(1);
      expect(
        within(cell).getByRole("button", { name: "Copy user ID" }),
      ).toBeInTheDocument();
      // No bold name line: no placeholder, and the ID never stands in for it.
      expect(cell.querySelector(".font-bold")).toBeNull();
      expect(within(cell).queryByText(/username|unknown member/i)).toBeNull();
    }
    expect(
      within(row).getByRole("button", {
        name: `Review claim from ${NAMELESS.inviterId}`,
      }),
    ).toBeInTheDocument();
  });

  it("the panel is titled by the inviter's user ID and shows each user ID once, alone", async () => {
    serve({ pending: [NAMELESS] });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openClaim(
      user,
      `Review claim from ${NAMELESS.inviterId}`,
    );
    expect(dialog).toHaveAccessibleName(`Claim from ${NAMELESS.inviterId}`);
    expect(within(dialog).getAllByText(NAMELESS.inviterId)).toHaveLength(1);
    expect(within(dialog).getAllByText(NAMELESS.claimantId)).toHaveLength(1);
    expect(
      within(dialog).getAllByRole("button", { name: "Copy user ID" }),
    ).toHaveLength(2);
    expect(within(dialog).queryByText(/username|unknown member/i)).toBeNull();
  });
});
