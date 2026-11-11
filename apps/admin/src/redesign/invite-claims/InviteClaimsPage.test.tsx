// @vitest-environment happy-dom
/**
 * Invite claims, redesign page 47 (#4236): one render test per drawn board,
 * 1A to 1G, the role rule for Approve and Reject, the server's words for a
 * refusal, accessible names, and Escape.
 */
import { QueryClientProvider } from "@tanstack/react-query";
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
import {
  expectOnCardFace,
  stubViewport,
} from "@/redesign/testing/stackedCards";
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

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

import { makeQueryClient } from "@/lib/query/queryClient";

import { EMPTY_VALUE } from "../format";
import { address, lagAddress, startAt } from "../testing/addressHistory";
import InviteClaimsPage from "./InviteClaimsPage";
import { CLAIMS_QUERY_ROOT } from "./inviteClaimsModel";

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

/**
 * The page on the app's own query client (makeQueryClient: no read on mount or
 * focus, a 2-minute staleTime, a 30-minute cache), handed back so a test can
 * read the list again (#5226).
 */
function renderOnAppClient() {
  const client = makeQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <InviteClaimsPage />
    </QueryClientProvider>,
  );
  return { client, ...view };
}

async function openClaim(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await user.click(await screen.findByRole("button", { name }));
  return screen.getByRole("dialog", { name: /^Claim from / });
}

beforeEach(() => {
  startAt("/invite-claims");
  h.getReferralClaims.mockReset();
  h.decideReferralClaim.mockReset();
  h.lookupMember.mockReset();
  h.perms.apiRole = "superadmin";
});

afterEach(() => {
  cleanup();
});

describe("Invite claims: a decision's answer and the list after it (#5226)", () => {
  const SETTLED_LINE =
    "Claim from somchai.j: Approved. The inviter earns from this friend's next approved purchase.";
  const REFUSED_LINE =
    "Claim from somchai.j: Not approved. This friend gained an inviter while the claim waited. Nothing was changed.";
  const REFUSED_WORDS =
    "Not approved. This friend gained an inviter while the claim waited. Nothing was changed.";
  const UNKNOWN_START =
    "We could not confirm the result, so the decision may have been saved.";
  const UNKNOWN_IN_PANEL = `${UNKNOWN_START} The list is read again before this claim can be decided again.`;
  const UNKNOWN_LINE =
    "Claim from somchai.j: We could not confirm the result, so the decision may have been saved. Open the claim again from the list to see where it stands.";
  const EDGE_502 = { status: 502, data: "<html>502 Bad Gateway</html>" };
  const UNKNOWN_READ_IN_PANEL =
    "We could not confirm the result of the last decision. A list read since still shows this claim waiting, so it can be decided again.";
  const LEFT_LINE =
    "Claim from somchai.j is no longer on this page of the list, so its panel closed.";
  const APPROVED_WORDS =
    "Approved. The inviter earns from this friend's next approved purchase.";
  const KEPT_REGION = "Answers that came while you were away";
  const ANSWERS_REGION = "Answers to your decisions";
  const LEFT_REGION = "Changes to the open claim";

  afterEach(() => {
    vi.useRealTimers();
  });

  /** A polite status region: role status, and no aria-live but polite. */
  function expectPolite(region: HTMLElement) {
    expect(region).toHaveAttribute("role", "status");
    expect(region.getAttribute("aria-live") ?? "polite").toBe("polite");
  }

  /**
   * The region reads the line: the nearest element around the line with a
   * role or aria-live is the region, and the region is polite. In Chromium
   * any aria-live on an element, "off" included, makes it a live region of
   * its own, and an "off" one is never read (#5226 review round 1, H1).
   */
  function expectReadBy(line: HTMLElement, region: HTMLElement) {
    expect(line.closest("[role],[aria-live]")).toBe(region);
    expectPolite(region);
  }

  /**
   * The line takes focus and is read by that alone: no live region holds
   * it, so a screen reader never reads it twice (#5226 review round 1, L2).
   */
  function expectReadByFocusOnly(line: HTMLElement) {
    expect(line).toHaveFocus();
    expect(line.closest("[role],[aria-live]")).toBeNull();
  }

  /**
   * Counts the nodes put into a polite region from now on, one moved out
   * again in the same task included. A line decided to take focus as its
   * answer or read lands goes straight to its focus slot, never through the
   * region (#5226 review round 3); the check after the commit only catches
   * focus that update took away.
   */
  function watchRegion(region: HTMLElement) {
    let added = 0;
    const count = (records: MutationRecord[]) => {
      for (const record of records) added += record.addedNodes.length;
    };
    const observer = new MutationObserver(count);
    observer.observe(region, { childList: true, subtree: true });
    return () => {
      count(observer.takeRecords());
      observer.disconnect();
      return added;
    };
  }

  /** Presses Approve on a claim and holds its answer until the test gives it. */
  async function approveAndHold(
    user: ReturnType<typeof userEvent.setup>,
    name: string,
  ) {
    let answer: (value: unknown) => void = () => undefined;
    let fail: (error: unknown) => void = () => undefined;
    h.decideReferralClaim.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          answer = resolve;
          fail = reject;
        }),
    );
    const dialog = await openClaim(user, `Review claim from ${name}`);
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.decideReferralClaim).toHaveBeenCalledTimes(1));
    return {
      answer: (value: unknown) => answer(value),
      fail: (error: unknown) => fail(error),
    };
  }

  function pager() {
    return within(
      screen.getByRole("navigation", { name: "Invite claims pages" }),
    );
  }

  function firstRow() {
    const table = screen.getByRole("table", { name: "Invite claims" });
    return within(within(table).getAllByRole("row")[1]);
  }

  /** Waiting claims; a decision takes its claim off the list, as the server does. */
  function serveDecided(claims: ReferralClaim[]) {
    const server = { waiting: claims };
    h.decideReferralClaim.mockImplementation(async (claimId: string) => {
      server.waiting = server.waiting.filter((row) => row.id !== claimId);
      return { settled: true, status: "approved" };
    });
    return server;
  }

  /**
   * Waiting holds `rows`, read when a request is sent, as the server does; the
   * test can hold the reads sent meanwhile at a gate, and fail them.
   */
  function heldReads(rows: ReferralClaim[]) {
    const reads = {
      rows,
      fail: false,
      gate: null as Promise<void> | null,
      release: () => {},
      hold: () => {},
    };
    reads.hold = () => {
      reads.gate = new Promise((resolve) => {
        reads.release = () => {
          reads.gate = null;
          resolve();
        };
      });
    };
    h.getReferralClaims.mockImplementation(async (params: Params) => {
      const sent = params.status === "pending" ? [...reads.rows] : [];
      if (reads.gate) await reads.gate;
      if (reads.fail) throw serverError(500, "Internal server error");
      return pageOf(sent, params);
    });
    return reads;
  }

  /** The list reads sent so far, the frames' counts left out. */
  function listReads() {
    return h.getReferralClaims.mock.calls.filter(
      ([params]) => (params as Params).limit !== "1",
    ).length;
  }

  /*
   * The five focus bodies below run twice: here on the table, and in "on a
   * phone" at the end of this block, where each claim is a stacked card below
   * 768px with no `role="row"` (#5707 review round 1, M1). One body per case,
   * so the two runs cannot drift apart.
   */
  async function approvalAfterEscapeTakesFocus() {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    held.answer({ settled: true, status: "approved" });
    const line = await screen.findByText(SETTLED_LINE);
    // Focus was still on the claim's own button: the line takes it and stays
    // out of the polite region, which stays empty, so it is read once.
    expectReadByFocusOnly(line);
    expect(
      screen.getByRole("status", { name: ANSWERS_REGION }),
    ).toBeEmptyDOMElement();
    expect(screen.queryByText(UNKNOWN_LINE)).toBeNull();
  }

  it(
    "an approval answered after Escape shows on the page, naming the inviter, and takes focus",
    approvalAfterEscapeTakesFocus,
  );

  async function refusalAfterEscapeTakesFocus() {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    await user.keyboard("{Escape}");
    held.answer({ settled: false, status: "already_referred" });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(REFUSED_LINE);
    expect(alert).toHaveFocus();
    // Opening a claim starts afresh: the line goes.
    await openClaim(user, "Review claim from niran.k");
    expect(screen.queryByText(REFUSED_LINE)).toBeNull();
  }

  it(
    "a refusal answered after Escape shows on the page in words, naming the inviter, and takes focus until a claim is opened",
    refusalAfterEscapeTakesFocus,
  );

  async function approvalFromOwnRowCopyTakesFocus() {
    const reads = heldReads([...WAITING]);
    const user = userEvent.setup();
    renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    // Focus moved to the same row's Copy user ID, not the Review button.
    const copy = screen.getByRole("button", { name: "Copy user ID of mali.t" });
    act(() => copy.focus());
    expect(copy).toHaveFocus();
    // The server's list after the decision no longer lists the claim, so the
    // answer's read takes the row, and the button with it.
    reads.rows = reads.rows.filter((row) => row.id !== OLDEST.id);
    held.answer({ settled: true, status: "approved" });
    const line = await screen.findByText(SETTLED_LINE);
    await waitFor(() => expect(line).toHaveFocus());
    await settleFocus();
    expectReadByFocusOnly(line);
    expect(copy).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(
      screen.getByRole("status", { name: ANSWERS_REGION }),
    ).toBeEmptyDOMElement();
  }

  it(
    "an approval answered after Escape, with focus on the claim's own row's Copy user ID, takes focus on its line when the answer's read drops that row (#5226 L1)",
    approvalFromOwnRowCopyTakesFocus,
  );

  it("a 500 in the API's own shape, answered after Escape, says the decision may have been saved, naming the inviter", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    await user.keyboard("{Escape}");
    // What the admin client rejects with: the response, in the API's own shape.
    held.fail({
      status: 500,
      data: { statusCode: 500, message: "Internal server error" },
    });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Claim from somchai.j: We could not confirm the result, so the decision may have been saved. Open the claim again from the list to see where it stands.",
    );
    expect(alert).not.toHaveTextContent("Not saved");
    expect(alert).toHaveFocus();
  });

  it("an approval answered while another claim's panel is open leaves that panel open, with its focus", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    const other = await openClaim(user, "Review claim from niran.k");
    held.answer({ settled: true, status: "approved" });
    const line = await screen.findByText(SETTLED_LINE);
    expect(line).not.toHaveFocus();
    // The line takes no focus, so the polite region reads it.
    expectReadBy(line, screen.getByRole("status", { name: ANSWERS_REGION }));
    expect(screen.getByRole("dialog", { name: "Claim from niran.k" })).toBe(
      other,
    );
    expect(other).toContainElement(document.activeElement as HTMLElement);
  });

  it("a refusal answered while another claim's panel is open stays out of that panel and leaves its focus", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    const other = await openClaim(user, "Review claim from niran.k");
    held.answer({ settled: false, status: "already_referred" });
    expect(await screen.findByRole("alert")).toHaveTextContent(REFUSED_LINE);
    expect(within(other).queryByRole("alert")).toBeNull();
    expect(other).toContainElement(document.activeElement as HTMLElement);
  });

  it("a refused Approve, then a 403, move focus to the words in the panel", async () => {
    serve({ pending: WAITING });
    h.decideReferralClaim
      .mockResolvedValueOnce({ settled: false, status: "already_referred" })
      .mockRejectedValueOnce(serverError(403, FORBIDDEN));
    const user = userEvent.setup();
    renderOnAppClient();
    const dialog = await openClaim(user, "Review claim from somchai.j");
    const approve = within(dialog).getByRole("button", { name: "Approve" });
    await user.click(approve);
    const refused = await within(dialog).findByRole("alert");
    expect(refused).toHaveTextContent(
      "Not approved. This friend gained an inviter while the claim waited. Nothing was changed.",
    );
    expect(refused).toHaveFocus();
    await waitFor(() => expect(approve).toBeEnabled());
    await user.click(approve);
    await waitFor(() =>
      expect(within(dialog).getByRole("alert")).toHaveTextContent(
        `Not saved. ${FORBIDDEN}`,
      ),
    );
    expect(within(dialog).getByRole("alert")).toHaveFocus();
  });

  it("a 502 page from the edge in the open panel says the decision may have been saved and takes focus, and a failed read of the list keeps Approve, Reject and Why off", async () => {
    serve({ pending: WAITING });
    h.decideReferralClaim.mockRejectedValue(EDGE_502);
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    const dialog = await openClaim(user, "Review claim from somchai.j");
    // Every list read after this one fails.
    h.getReferralClaims.mockRejectedValue(
      serverError(500, "Internal server error"),
    );
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(UNKNOWN_IN_PANEL);
    expect(alert).toHaveFocus();
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(
      await screen.findByText("Could not load invite claims"),
    ).toBeInTheDocument();
    for (const name of ["Approve", "Reject"]) {
      expect(within(dialog).getByRole("button", { name })).toBeDisabled();
    }
    expect(
      within(dialog).getByRole("textbox", { name: "Why (optional)" }),
    ).toBeDisabled();
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      UNKNOWN_IN_PANEL,
    );
  });

  it("after no answer, a reopened panel keeps the warning and stays off until a read of the list lands, then decides again", async () => {
    let reads: Promise<void> | null = null;
    h.getReferralClaims.mockImplementation(async (params: Params) => {
      if (reads) await reads;
      return pageOf(WAITING, params);
    });
    h.decideReferralClaim.mockRejectedValue(
      new Error(
        "Couldn't reach the server. Check your connection and try again.",
      ),
    );
    const user = userEvent.setup();
    renderOnAppClient();
    const first = await openClaim(user, "Review claim from somchai.j");
    let release: () => void = () => undefined;
    reads = new Promise((resolve) => {
      release = resolve;
    });
    await user.click(within(first).getByRole("button", { name: "Approve" }));
    expect(await within(first).findByRole("alert")).toHaveTextContent(
      "We could not confirm the result, so the decision may have been saved.",
    );
    await user.keyboard("{Escape}");
    // The decide call has no idempotency key: no new decision before the read.
    const again = await openClaim(user, "Review claim from somchai.j");
    expect(within(again).getByRole("alert")).toHaveTextContent(
      UNKNOWN_IN_PANEL,
    );
    const approve = within(again).getByRole("button", { name: "Approve" });
    expect(approve).toBeDisabled();
    expect(
      within(again).getByRole("button", { name: "Reject" }),
    ).toBeDisabled();
    // The read was sent after the answer, and still lists the claim.
    release();
    await waitFor(() => expect(approve).toBeEnabled());
    expect(within(again).getByRole("alert")).toHaveTextContent(
      UNKNOWN_READ_IN_PANEL,
    );
  });

  it("ages follow the latest list read: 71 h 59 min turns amber after a read 2 minutes later, in the table and the panel, and paging keeps it", async () => {
    const start = Date.now();
    const aging = claim({
      id: "66f1c2a9e4b07d3a1c5e9b01",
      claimantId: "66f1c2a9e4b07d3a1c5e7b01",
      claimantName: "dao.r",
      inviterId: "66f1c2a9e4b07d3a1c5e8b01",
      inviterName: "aging.k",
      namedBy: "user_id",
      evidence: "route",
      filedAt: new Date(start - 72 * HOUR + 60_000).toISOString(),
    });
    let holdPageTwo = false;
    h.getReferralClaims.mockImplementation((params: Params) =>
      holdPageTwo && params.page === "2" && params.limit === "25"
        ? new Promise(() => undefined)
        : Promise.resolve(pageOf([aging, ...manyWaiting(25)], params)),
    );
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    const dialog = await openClaim(user, "Review claim from aging.k");
    expect(firstRow().getByText("2 days")).toHaveClass("text-ggc-ink-muted");
    expect(within(dialog).getByText("Waiting 2 days")).toHaveClass(
      "text-ggc-ink-muted",
    );

    // Two minutes later the list is read again: the claim is past 3 days.
    vi.setSystemTime(start + 2 * 60_000);
    void client.invalidateQueries({ queryKey: CLAIMS_QUERY_ROOT });
    await waitFor(() =>
      expect(within(dialog).getByText("Waiting 3 days")).toHaveClass(
        "text-ggc-warning",
      ),
    );
    expect(firstRow().getByText("3 days")).toHaveClass("text-ggc-warning");

    // Next shows these rows until page 2 answers, and they keep their age.
    await user.keyboard("{Escape}");
    holdPageTwo = true;
    await user.click(pager().getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(h.getReferralClaims).toHaveBeenCalledWith({
        status: "pending",
        page: "2",
        limit: "25",
      }),
    );
    expect(firstRow().getByText("3 days")).toHaveClass("text-ggc-warning");
  });

  it("after a decision moved the list back to page 1, a fuller count lets Next land on page 2", async () => {
    const server = serveDecided(manyWaiting(26));
    let pageTwo: Promise<void> | null = null;
    h.getReferralClaims.mockImplementation(async (params: Params) => {
      if (params.page === "2" && pageTwo) await pageTwo;
      return pageOf(server.waiting, params);
    });
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    await screen.findByText("invite.25");
    await user.click(pager().getByRole("button", { name: "Next" }));
    const dialog = await openClaim(user, "Review claim from invite.26");
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    expect(await screen.findByText("25 of 25")).toBeInTheDocument();

    // Two claims arrive, and the list is read again: 27 wait.
    server.waiting = [
      ...server.waiting,
      claim({ id: "66f1c2a9e4b07d3a1c5e9c01", inviterName: "late.1" }),
      claim({ id: "66f1c2a9e4b07d3a1c5e9c02", inviterName: "late.2" }),
    ];
    let release: () => void = () => undefined;
    pageTwo = new Promise((resolve) => {
      release = resolve;
    });
    void client.invalidateQueries({ queryKey: CLAIMS_QUERY_ROOT });
    expect(await screen.findByText("25 of 27")).toBeInTheDocument();
    await user.click(pager().getByRole("button", { name: "Next" }));
    // Page 2 is read again before it is trusted: no move back to page 1,
    // and the loading block while it loads, not the emptied page.
    expect(screen.queryByText("invite.1")).toBeNull();
    expect(screen.getByText("Loading invite claims")).toBeInTheDocument();
    release();
    expect(await screen.findByText("2 of 27")).toBeInTheDocument();
    expect(screen.getByText("late.1")).toBeInTheDocument();
  });

  it("the loading block, not an empty table, while page 1 loads after a decision moved the list back to it", async () => {
    const server = serveDecided(manyWaiting(26));
    let holdPageOne = false;
    h.getReferralClaims.mockImplementation((params: Params) =>
      holdPageOne && params.page === "1" && params.limit === "25"
        ? new Promise(() => undefined)
        : Promise.resolve(pageOf(server.waiting, params)),
    );
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    await screen.findByText("invite.25");
    await user.click(pager().getByRole("button", { name: "Next" }));
    const dialog = await openClaim(user, "Review claim from invite.26");
    // Page 1 has left the cache (its 30 minutes ran out), and its next read is slow.
    client.removeQueries({
      queryKey: [...CLAIMS_QUERY_ROOT, "list", "pending", 1],
    });
    holdPageOne = true;
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    expect(
      await screen.findByText("Loading invite claims"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("the lookup box is off in a reopened panel while its decision runs", async () => {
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
    h.decideReferralClaim.mockImplementation(
      () => new Promise(() => undefined),
    );
    const user = userEvent.setup();
    renderOnAppClient();
    const first = await openClaim(user, "Review claim from wanida.c");
    await user.type(
      within(first).getByRole("textbox", { name: "Friend's account" }),
      "somchai@example.com",
    );
    await within(first).findByText("Member found by email.", undefined, {
      timeout: 3000,
    });
    const approve = within(first).getByRole("button", { name: "Approve" });
    await waitFor(() => expect(approve).toBeEnabled());
    await user.click(approve);
    await waitFor(() => expect(h.decideReferralClaim).toHaveBeenCalledTimes(1));
    await user.keyboard("{Escape}");
    const again = await openClaim(user, "Review claim from wanida.c");
    expect(
      within(again).getByRole("textbox", { name: "Friend's account" }),
    ).toBeDisabled();
  });

  it("after no answer, a panel reopened while the list is read again keeps the warning and stays off, and closes once the read shows the claim has left Waiting", async () => {
    const reads = heldReads([...WAITING]);
    h.decideReferralClaim.mockImplementation(async (claimId: string) => {
      // The API saves the approval, then the edge answers 502.
      reads.rows = reads.rows.filter((row) => row.id !== claimId);
      throw EDGE_502;
    });
    const user = userEvent.setup();
    renderOnAppClient();
    const first = await openClaim(user, "Review claim from somchai.j");
    reads.hold();
    await user.click(within(first).getByRole("button", { name: "Approve" }));
    expect(await within(first).findByRole("alert")).toHaveTextContent(
      UNKNOWN_START,
    );
    await user.keyboard("{Escape}");
    expect(screen.getByText(UNKNOWN_LINE)).toBeInTheDocument();
    const again = await openClaim(user, "Review claim from somchai.j");
    expect(within(again).getByRole("alert")).toHaveTextContent(UNKNOWN_START);
    expect(
      within(again).getByRole("button", { name: "Approve" }),
    ).toBeDisabled();
    reads.release();
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Review claim from somchai.j" }),
      ).toBeNull(),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText(UNKNOWN_LINE)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(LEFT_LINE)).toHaveFocus());
    expect(h.decideReferralClaim).toHaveBeenCalledTimes(1);
  });

  it("after no answer, a panel reopened while the list is read again stays off, with its warning, when that read fails", async () => {
    const reads = heldReads([...WAITING]);
    h.decideReferralClaim.mockRejectedValue(EDGE_502);
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    const first = await openClaim(user, "Review claim from somchai.j");
    reads.hold();
    await user.click(within(first).getByRole("button", { name: "Approve" }));
    expect(await within(first).findByRole("alert")).toHaveTextContent(
      UNKNOWN_START,
    );
    await user.keyboard("{Escape}");
    const again = await openClaim(user, "Review claim from somchai.j");
    reads.fail = true;
    reads.release();
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(
      await screen.findByText("Could not load invite claims"),
    ).toBeInTheDocument();
    expect(
      within(again).getByRole("button", { name: "Approve" }),
    ).toBeDisabled();
    expect(within(again).getByRole("alert")).toHaveTextContent(UNKNOWN_START);
    // The page asks once more for a read sent after the answer, and only once.
    await waitFor(() => expect(listReads()).toBe(3));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(listReads()).toBe(3);
    expect(
      within(again).getByRole("button", { name: "Approve" }),
    ).toBeDisabled();
  });

  it("after no answer on the reject step, a failed read of the list keeps Reject claim and Back off, with the warning", async () => {
    const reads = heldReads([...WAITING]);
    h.decideReferralClaim.mockRejectedValue(EDGE_502);
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    const dialog = await openClaim(user, "Review claim from somchai.j");
    await user.click(within(dialog).getByRole("button", { name: "Reject" }));
    await user.type(
      within(dialog).getByRole("textbox", { name: "Why" }),
      "No sign of an invitation.",
    );
    reads.fail = true;
    await user.click(
      within(dialog).getByRole("button", { name: "Reject claim" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      UNKNOWN_START,
    );
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(
      within(dialog).getByRole("button", { name: "Reject claim" }),
    ).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Back" })).toBeDisabled();
    expect(h.decideReferralClaim).toHaveBeenCalledTimes(1);
  });

  it("after a settled answer, a panel reopened while the list is read again stays off and closes when the read lands", async () => {
    const reads = heldReads([...WAITING]);
    let answer: (value: unknown) => void = () => undefined;
    h.decideReferralClaim.mockImplementation(
      (claimId: string) =>
        new Promise((resolve) => {
          answer = (value) => {
            reads.rows = reads.rows.filter((row) => row.id !== claimId);
            resolve(value);
          };
        }),
    );
    const user = userEvent.setup();
    renderOnAppClient();
    const first = await openClaim(user, "Review claim from somchai.j");
    await user.click(within(first).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.decideReferralClaim).toHaveBeenCalledTimes(1));
    await user.keyboard("{Escape}");
    reads.hold();
    answer({ settled: true, status: "approved" });
    expect(await screen.findByText(SETTLED_LINE)).toBeInTheDocument();
    const again = await openClaim(user, "Review claim from somchai.j");
    expect(
      within(again).getByRole("button", { name: "Approve" }),
    ).toBeDisabled();
    reads.release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(h.decideReferralClaim).toHaveBeenCalledTimes(1);
  });

  it("the open panel shows its claim as the latest list read has it", async () => {
    const reads = heldReads([...WAITING]);
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    const dialog = await openClaim(user, "Review claim from wanida.c");
    expect(within(dialog).getByText("No account found")).toBeInTheDocument();
    // The friend's account was matched while the panel was open.
    reads.rows = reads.rows.map((row) =>
      row.id === NO_ACCOUNT.id
        ? {
            ...row,
            status: "pending",
            claimantId: "66f1c2a9e4b07d3a1c5e8f2b",
            claimantName: "noknok.c",
          }
        : row,
    );
    void client.invalidateQueries({ queryKey: CLAIMS_QUERY_ROOT });
    expect(await within(dialog).findByText("noknok.c")).toBeInTheDocument();
    expect(within(dialog).queryByText("No account found")).toBeNull();
  });

  it("a 200 the page cannot read says the decision may have been saved", async () => {
    const reads = heldReads([...WAITING]);
    // What the client makes of a 200 with no `settled`, such as an HTML page.
    h.decideReferralClaim.mockResolvedValue({ settled: false, status: "" });
    const user = userEvent.setup();
    renderOnAppClient();
    const dialog = await openClaim(user, "Review claim from somchai.j");
    reads.hold();
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(UNKNOWN_IN_PANEL);
    expect(alert).not.toHaveTextContent("Nothing was changed");
  });

  it("a 400 says Not saved in the server's words, and a 4xx with no words says it for its status", async () => {
    serve({ pending: WAITING });
    h.decideReferralClaim
      .mockRejectedValueOnce({
        status: 400,
        data: {
          statusCode: 400,
          message: "reason must be shorter than or equal to 500 characters",
        },
      })
      .mockRejectedValueOnce({
        status: 403,
        data: "<html>403 Forbidden</html>",
      });
    const user = userEvent.setup();
    renderOnAppClient();
    const dialog = await openClaim(user, "Review claim from somchai.j");
    const approve = within(dialog).getByRole("button", { name: "Approve" });
    await user.click(approve);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Not saved. reason must be shorter than or equal to 500 characters",
    );
    await waitFor(() => expect(approve).toBeEnabled());
    await user.click(approve);
    await waitFor(() =>
      expect(within(dialog).getByRole("alert")).toHaveTextContent(
        "Not saved. You don't have permission to do that. Ask an administrator if you need access.",
      ),
    );
  });

  it("a bare 409 or 400 with no words > says it for its status, never the generic line (#5710 round 2)", async () => {
    serve({ pending: WAITING });
    h.decideReferralClaim
      .mockRejectedValueOnce({ status: 409, data: "" })
      .mockRejectedValueOnce({ status: 400, data: "" });
    const user = userEvent.setup();
    renderOnAppClient();
    const dialog = await openClaim(user, "Review claim from somchai.j");
    const approve = within(dialog).getByRole("button", { name: "Approve" });
    await user.click(approve);
    const first = await within(dialog).findByRole("alert");
    expect(first).toHaveTextContent(
      "Not saved. The claim changed since you opened it. Read it again, then decide.",
    );
    expect(first).not.toHaveTextContent(/something went wrong/i);
    await waitFor(() => expect(approve).toBeEnabled());
    await user.click(approve);
    await waitFor(() =>
      expect(within(dialog).getByRole("alert")).toHaveTextContent(
        "Not saved. The server did not accept this decision. Nothing was changed.",
      ),
    );
    expect(within(dialog).getByRole("alert")).not.toHaveTextContent(
      /something went wrong/i,
    );
  });

  it("a step change or a new press hides the last words", async () => {
    serve({ pending: WAITING });
    h.decideReferralClaim
      .mockResolvedValueOnce({ settled: false, status: "already_referred" })
      .mockResolvedValueOnce({ settled: false, status: "already_referred" })
      .mockImplementationOnce(() => new Promise(() => undefined));
    const user = userEvent.setup();
    renderOnAppClient();
    const dialog = await openClaim(user, "Review claim from somchai.j");
    const approve = within(dialog).getByRole("button", { name: "Approve" });
    await user.click(approve);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      REFUSED_WORDS,
    );
    await waitFor(() => expect(approve).toBeEnabled());
    await user.click(within(dialog).getByRole("button", { name: "Reject" }));
    expect(within(dialog).queryByRole("alert")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Back" }));
    const again = within(dialog).getByRole("button", { name: "Approve" });
    await user.click(again);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      REFUSED_WORDS,
    );
    await waitFor(() => expect(again).toBeEnabled());
    await user.click(again);
    await waitFor(() => expect(h.decideReferralClaim).toHaveBeenCalledTimes(3));
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  /** Decide saves the claim, then the edge answers 502, when the test says. */
  function savedThenNoAnswer(reads: ReturnType<typeof heldReads>) {
    let fail: (error: unknown) => void = () => undefined;
    h.decideReferralClaim.mockImplementation(
      (claimId: string) =>
        new Promise((_, reject) => {
          fail = (error) => {
            reads.rows = reads.rows.filter((row) => row.id !== claimId);
            reject(error);
          };
        }),
    );
    return { answer: () => fail(EDGE_502) };
  }

  it("after no answer, a Waiting read sent before the answer that lands after it, with Approved shown, keeps the claim off, and the page asks for a read sent after the answer", async () => {
    const reads = heldReads([...WAITING]);
    const decision = savedThenNoAnswer(reads);
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    const first = await openClaim(user, "Review claim from somchai.j");
    await user.click(within(first).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.decideReferralClaim).toHaveBeenCalledTimes(1));
    await user.keyboard("{Escape}");
    // A slow read of Waiting starts (another decision's read, or Try again):
    // it reads the rows before the approval is written.
    reads.hold();
    void client.invalidateQueries({ queryKey: CLAIMS_QUERY_ROOT });
    await user.click(screen.getByRole("button", { name: /^Approved/ }));
    decision.answer();
    expect(await screen.findByText(UNKNOWN_LINE)).toBeInTheDocument();
    // That read lands after the answer; the next read waits.
    reads.release();
    reads.hold();
    await waitFor(() => expect(client.isMutating()).toBe(0));
    await user.click(screen.getByRole("button", { name: /^Waiting/ }));
    const again = await openClaim(user, "Review claim from somchai.j");
    expect(
      within(again).getByRole("button", { name: "Approve" }),
    ).toBeDisabled();
    expect(within(again).getByRole("alert")).toHaveTextContent(
      UNKNOWN_IN_PANEL,
    );
    // The read the page asked for shows the claim has left Waiting.
    reads.release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(h.decideReferralClaim).toHaveBeenCalledTimes(1);
  });

  it("after no answer, the first read of a new page size, sent before the answer, keeps the claim off until a read sent after it", async () => {
    const reads = heldReads([...WAITING]);
    const decision = savedThenNoAnswer(reads);
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    const dialog = await openClaim(user, "Review claim from somchai.j");
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.decideReferralClaim).toHaveBeenCalledTimes(1));
    // Show 50 while the decision runs: that read is sent now, and is slow.
    reads.hold();
    await user.selectOptions(pager().getByRole("combobox"), "50");
    await waitFor(() =>
      expect(h.getReferralClaims).toHaveBeenCalledWith({
        status: "pending",
        page: "1",
        limit: "50",
      }),
    );
    decision.answer();
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      UNKNOWN_IN_PANEL,
    );
    // The 25-row read lands after the answer; the next read waits.
    reads.release();
    reads.hold();
    await waitFor(() => expect(client.isMutating()).toBe(0));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(
      within(dialog).getByRole("button", { name: "Approve" }),
    ).toBeDisabled();
    reads.release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(h.decideReferralClaim).toHaveBeenCalledTimes(1);
  });

  it("the page mounted again after no answer reads the list, keeps the warning, and keeps the claim off until a read sent after the answer", async () => {
    const reads = heldReads([...WAITING]);
    const decision = savedThenNoAnswer(reads);
    const user = userEvent.setup();
    const { client, unmount } = renderOnAppClient();
    const first = await openClaim(user, "Review claim from somchai.j");
    await user.click(within(first).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.decideReferralClaim).toHaveBeenCalledTimes(1));
    // The admin leaves the page, and the answer lands while it is away.
    unmount();
    decision.answer();
    await waitFor(() => expect(client.isMutating()).toBe(0));
    // A menu return lands on the path. The open entry is a deep link only
    // while the address still names it.
    startAt("/invite-claims");
    // Back on the page, which reads the list on every visit; that read is slow.
    reads.hold();
    const before = listReads();
    render(
      <QueryClientProvider client={client}>
        <InviteClaimsPage />
      </QueryClientProvider>,
    );
    expect(await screen.findByText(UNKNOWN_LINE)).toBeInTheDocument();
    await waitFor(() => expect(listReads()).toBe(before + 1));
    const again = await openClaim(user, "Review claim from somchai.j");
    expect(within(again).getByRole("alert")).toHaveTextContent(
      UNKNOWN_IN_PANEL,
    );
    expect(
      within(again).getByRole("button", { name: "Approve" }),
    ).toBeDisabled();
    reads.release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(h.decideReferralClaim).toHaveBeenCalledTimes(1);
  });

  it("a read that closes the open panel says so and takes focus, never leaving it on the page body", async () => {
    const reads = heldReads([...WAITING]);
    h.decideReferralClaim.mockImplementation(async (claimId: string) => {
      // The API saves the approval, then the edge answers 502.
      reads.rows = reads.rows.filter((row) => row.id !== claimId);
      throw EDGE_502;
    });
    const user = userEvent.setup();
    renderOnAppClient();
    const dialog = await openClaim(user, "Review claim from somchai.j");
    const region = screen.getByRole("status", { name: LEFT_REGION });
    // The focused line's slot is on the page before the read, empty and
    // screen-reader-only, as the region is.
    const slot = region.previousElementSibling;
    expect(slot).toBeEmptyDOMElement();
    expect(slot).toHaveClass("sr-only");
    const touched = watchRegion(region);
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    // The read after the answer no longer lists the claim: its panel closes.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.getByText(LEFT_LINE)).toHaveFocus());
    expect(document.activeElement).not.toBe(document.body);
    // Focus was in the panel: the line takes it and stays out of the polite
    // region, which stays empty and screen-reader-only, so it is read once.
    const line = screen.getByText(LEFT_LINE);
    expectReadByFocusOnly(line);
    expect(line.parentElement).toBe(slot);
    expect(slot).not.toHaveClass("sr-only");
    expect(region).toBeEmptyDOMElement();
    expect(region).toHaveClass("sr-only");
    // Decided as the read lands: the line never passed through the region.
    expect(touched()).toBe(0);
  });

  it("after a settled answer, a panel reopened while the list is read again stays off, saying what was settled, when that read fails", async () => {
    const reads = heldReads([...WAITING]);
    let answer: (value: unknown) => void = () => undefined;
    h.decideReferralClaim.mockImplementation(
      (claimId: string) =>
        new Promise((resolve) => {
          answer = (value) => {
            reads.rows = reads.rows.filter((row) => row.id !== claimId);
            resolve(value);
          };
        }),
    );
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    const first = await openClaim(user, "Review claim from somchai.j");
    await user.click(within(first).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.decideReferralClaim).toHaveBeenCalledTimes(1));
    await user.keyboard("{Escape}");
    reads.hold();
    answer({ settled: true, status: "approved" });
    expect(await screen.findByText(SETTLED_LINE)).toBeInTheDocument();
    const again = await openClaim(user, "Review claim from somchai.j");
    reads.fail = true;
    reads.release();
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(
      await screen.findByText("Could not load invite claims"),
    ).toBeInTheDocument();
    expect(
      within(again).getByRole("button", { name: "Approve" }),
    ).toBeDisabled();
    expect(within(again).getByText(APPROVED_WORDS)).toBeInTheDocument();
  });

  it("after a refusal, a panel reopened while the list is read again stays off until the read lands", async () => {
    const reads = heldReads([...WAITING]);
    const user = userEvent.setup();
    renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    await user.keyboard("{Escape}");
    reads.hold();
    held.answer({ settled: false, status: "already_referred" });
    expect(await screen.findByText(REFUSED_LINE)).toBeInTheDocument();
    const again = await openClaim(user, "Review claim from somchai.j");
    const approve = within(again).getByRole("button", { name: "Approve" });
    expect(approve).toBeDisabled();
    reads.release();
    await waitFor(() => expect(approve).toBeEnabled());
  });

  it("after the lock lifts, a refusal replaces the warning with its words, in the panel and on the page", async () => {
    const reads = heldReads([...WAITING]);
    h.decideReferralClaim
      .mockRejectedValueOnce(EDGE_502)
      .mockResolvedValueOnce({ settled: false, status: "already_referred" });
    const user = userEvent.setup();
    renderOnAppClient();
    const dialog = await openClaim(user, "Review claim from somchai.j");
    const approve = within(dialog).getByRole("button", { name: "Approve" });
    reads.hold();
    await user.click(approve);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      UNKNOWN_IN_PANEL,
    );
    // The warning is in the open panel, not on the page too.
    expect(screen.queryByText(UNKNOWN_LINE)).toBeNull();
    // The read lands a few milliseconds later and still lists the claim: it
    // decides again.
    await new Promise((resolve) => setTimeout(resolve, 5));
    reads.release();
    await waitFor(() => expect(approve).toBeEnabled());
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      UNKNOWN_READ_IN_PANEL,
    );
    await user.click(approve);
    await waitFor(() =>
      expect(within(dialog).getByRole("alert")).toHaveTextContent(
        REFUSED_WORDS,
      ),
    );
    await user.keyboard("{Escape}");
    expect(screen.queryByText(UNKNOWN_LINE)).toBeNull();
  });

  it("after the lock lifts, a settled answer takes the warning line off the page", async () => {
    const reads = heldReads([...WAITING]);
    h.decideReferralClaim
      .mockRejectedValueOnce(EDGE_502)
      .mockResolvedValueOnce({ settled: true, status: "approved" });
    const user = userEvent.setup();
    renderOnAppClient();
    const dialog = await openClaim(user, "Review claim from somchai.j");
    const approve = within(dialog).getByRole("button", { name: "Approve" });
    reads.hold();
    await user.click(approve);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      UNKNOWN_IN_PANEL,
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    reads.release();
    await waitFor(() => expect(approve).toBeEnabled());
    await user.keyboard("{Escape}");
    expect(screen.getByText(UNKNOWN_LINE)).toBeInTheDocument();
    const again = await openClaim(user, "Review claim from somchai.j");
    await user.click(within(again).getByRole("button", { name: "Approve" }));
    expect(await screen.findByText(APPROVED_WORDS)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(UNKNOWN_LINE)).toBeNull());
  });

  /** The page again on the same query client, as when the admin comes back from the menu. */
  function mountAgain(client: ReturnType<typeof makeQueryClient>) {
    startAt("/invite-claims");
    return render(
      <QueryClientProvider client={client}>
        <InviteClaimsPage />
      </QueryClientProvider>,
    );
  }

  it("a settled answer that lands while the page is away shows on the next visit, naming the inviter, and decides nothing again", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    const { client, unmount } = renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    // The admin leaves the page, and the answer lands while it is away.
    unmount();
    held.answer({ settled: true, status: "approved" });
    await waitFor(() => expect(client.isMutating()).toBe(0));
    mountAgain(client);
    // The polite region is on the page, empty, before its words come: a
    // screen reader reads words that change in a region it already has.
    const region = screen.getByRole("status", { name: KEPT_REGION });
    expect(region).toBeEmptyDOMElement();
    expectPolite(region);
    const line = await within(region).findByText(SETTLED_LINE);
    // The line inside has no role or aria-live: the region reads it, once.
    expectReadBy(line, region);
    // A kept line takes no focus: the admin pressed nothing on this visit.
    expect(document.activeElement).toBe(document.body);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(h.decideReferralClaim).toHaveBeenCalledTimes(1);
  });

  it("kept lines stay when the admin leaves again before picking a claim or a tab, and never take focus from where the admin came from", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    const { client, unmount } = renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    unmount();
    held.answer({ settled: true, status: "approved" });
    await waitFor(() => expect(client.isMutating()).toBe(0));
    const back = mountAgain(client);
    expect(await screen.findByText(SETTLED_LINE)).toBeInTheDocument();
    // The admin leaves again, picking nothing, and comes back from the menu.
    back.unmount();
    const menu = document.createElement("button");
    menu.textContent = "Invite claims";
    document.body.append(menu);
    try {
      act(() => menu.focus());
      mountAgain(client);
      expect(await screen.findByText(SETTLED_LINE)).toBeInTheDocument();
      expect(menu).toHaveFocus();
    } finally {
      menu.remove();
    }
  });

  it("a refusal that lands while the page is away shows its words on the next visit, naming the inviter, until a claim is opened, and never again after", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    const { client, unmount } = renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    unmount();
    held.answer({ settled: false, status: "already_referred" });
    await waitFor(() => expect(client.isMutating()).toBe(0));
    const back = mountAgain(client);
    expect(await screen.findByRole("alert")).toHaveTextContent(REFUSED_LINE);
    // A refusal is an alert, read as it appears, and stays out of the polite
    // region, so it is read once.
    expect(screen.queryByRole("status", { name: KEPT_REGION })).toBeNull();
    // Opening a claim starts afresh: the line goes, and a later visit does
    // not bring it back.
    await openClaim(user, "Review claim from niran.k");
    expect(screen.queryByText(REFUSED_LINE)).toBeNull();
    back.unmount();
    mountAgain(client);
    expect(
      await screen.findByRole("table", { name: "Invite claims" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(REFUSED_LINE)).toBeNull();
  });

  it("a 400 that lands while the page is away says Not saved in the server's words on the next visit, naming the inviter, until another tab is picked", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    const { client, unmount } = renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    unmount();
    held.fail({
      status: 400,
      data: {
        statusCode: 400,
        message: "reason must be shorter than or equal to 500 characters",
      },
    });
    await waitFor(() => expect(client.isMutating()).toBe(0));
    mountAgain(client);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Claim from somchai.j: Not saved. reason must be shorter than or equal to 500 characters",
    );
    await user.click(screen.getByRole("button", { name: /^Approved/ }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("answers for two claims that land while the page is away each show on the next visit, naming each inviter", async () => {
    serve({ pending: WAITING });
    const answers = new Map<string, (value: unknown) => void>();
    h.decideReferralClaim.mockImplementation(
      (claimId: string) =>
        new Promise((resolve) => {
          answers.set(claimId, resolve);
        }),
    );
    const user = userEvent.setup();
    const { client, unmount } = renderOnAppClient();
    const first = await openClaim(user, "Review claim from somchai.j");
    await user.click(within(first).getByRole("button", { name: "Approve" }));
    const second = await openClaim(user, "Review claim from niran.k");
    await user.click(within(second).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.decideReferralClaim).toHaveBeenCalledTimes(2));
    unmount();
    answers.get(OLDEST.id)?.({ settled: true, status: "approved" });
    answers.get(NEWEST.id)?.({ settled: false, status: "already_referred" });
    await waitFor(() => expect(client.isMutating()).toBe(0));
    mountAgain(client);
    expect(await screen.findByText(SETTLED_LINE)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Claim from niran.k: Not approved. This friend gained an inviter while the claim waited. Nothing was changed.",
    );
  });

  it("an answer that lands after the page mounted again, with focus moved to another claim's row, shows on the new page and leaves focus on that row", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    const { client, unmount } = renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    unmount();
    mountAgain(client);
    const other = await screen.findByRole("button", {
      name: "Review claim from niran.k",
    });
    act(() => other.focus());
    held.answer({ settled: true, status: "approved" });
    const line = await screen.findByText(SETTLED_LINE);
    expect(line).not.toHaveFocus();
    expectReadBy(line, screen.getByRole("status", { name: ANSWERS_REGION }));
    expect(other).toHaveFocus();
  });

  it.each([
    ["an approval", { settled: true, status: "approved" }, SETTLED_LINE],
    ["a refusal", { settled: false, status: "already_referred" }, REFUSED_LINE],
  ])(
    "%s answered after Escape, with focus moved to another claim's row, shows on the page and leaves focus on that row",
    async (_kind, reply, line) => {
      serve({ pending: WAITING });
      const user = userEvent.setup();
      renderOnAppClient();
      const held = await approveAndHold(user, "somchai.j");
      await user.keyboard("{Escape}");
      const other = screen.getByRole("button", {
        name: "Review claim from niran.k",
      });
      act(() => other.focus());
      held.answer(reply);
      expect(await screen.findByText(line)).not.toHaveFocus();
      expect(other).toHaveFocus();
    },
  );

  it("no clear answer after Escape, with focus moved to another claim's row, shows its warning on the page and leaves focus on that row", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    await user.keyboard("{Escape}");
    const other = screen.getByRole("button", {
      name: "Review claim from niran.k",
    });
    act(() => other.focus());
    held.fail(EDGE_502);
    expect(await screen.findByText(UNKNOWN_LINE)).not.toHaveFocus();
    expect(other).toHaveFocus();
  });

  it("an answer that lands after the page mounted again shows on the new page, naming the inviter, and takes focus", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    const { client, unmount } = renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    // The admin leaves and comes back while the decision still runs.
    unmount();
    mountAgain(client);
    expect(
      await screen.findByRole("table", { name: "Invite claims" }),
    ).toBeInTheDocument();
    held.answer({ settled: true, status: "approved" });
    expectReadByFocusOnly(await screen.findByText(SETTLED_LINE));
    expect(h.decideReferralClaim).toHaveBeenCalledTimes(1);
  });

  it("a read that closes the open panel leaves focus where the admin moved it, and its line takes none", async () => {
    const reads = heldReads([...WAITING]);
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    await openClaim(user, "Review claim from somchai.j");
    // The admin moves on to another row while the panel stays open.
    const other = screen.getByRole("button", {
      name: "Review claim from niran.k",
    });
    act(() => other.focus());
    // Somebody else decided the claim: the next read no longer lists it.
    reads.rows = reads.rows.filter((row) => row.id !== OLDEST.id);
    void client.invalidateQueries({ queryKey: CLAIMS_QUERY_ROOT });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const left = screen.getByText(LEFT_LINE);
    // The line sits in the polite region and is never focusable there.
    expect(left).not.toHaveAttribute("tabindex");
    expect(other).toHaveFocus();
    expect(left).not.toHaveFocus();
  });

  /** Holds every decision's answer, by claim, until the test gives it. */
  function holdEveryAnswer() {
    const answers = new Map<
      string,
      { answer: (value: unknown) => void; fail: (error: unknown) => void }
    >();
    h.decideReferralClaim.mockImplementation(
      (claimId: string) =>
        new Promise((resolve, reject) => {
          answers.set(claimId, { answer: resolve, fail: reject });
        }),
    );
    return answers;
  }

  /**
   * Approves niran.k, then somchai.j, pressing Escape after each, so focus is
   * back on somchai.j's Review button; both answers held.
   */
  async function approveBothAndEscape(
    user: ReturnType<typeof userEvent.setup>,
  ) {
    const answers = holdEveryAnswer();
    for (const name of ["niran.k", "somchai.j"]) {
      const dialog = await openClaim(user, `Review claim from ${name}`);
      await user.click(within(dialog).getByRole("button", { name: "Approve" }));
      await user.keyboard("{Escape}");
    }
    await waitFor(() => expect(h.decideReferralClaim).toHaveBeenCalledTimes(2));
    const niran = answers.get(NEWEST.id);
    const somchai = answers.get(OLDEST.id);
    if (!niran || !somchai) throw new Error("a decision was not sent");
    return { niran, somchai };
  }

  const NIRAN_SETTLED_LINE =
    "Claim from niran.k: Approved. The inviter earns from this friend's next approved purchase.";

  /**
   * Approves somchai.j, then niran.k, each answer held; niran.k's own panel
   * answers first, so its line takes focus. Returns somchai.j's answer and
   * failure, and niran.k's focused line (#5226 review round 2).
   */
  async function secondAnswerAfterFocusedLine(
    user: ReturnType<typeof userEvent.setup>,
  ) {
    const answers = holdEveryAnswer();
    let dialog = await openClaim(user, "Review claim from somchai.j");
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.decideReferralClaim).toHaveBeenCalledTimes(1));
    await user.keyboard("{Escape}");
    dialog = await openClaim(user, "Review claim from niran.k");
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.decideReferralClaim).toHaveBeenCalledTimes(2));
    answers.get(NEWEST.id)?.answer({ settled: true, status: "approved" });
    const first = await screen.findByText(APPROVED_WORDS);
    await waitFor(() => expect(first).toHaveFocus());
    const somchai = answers.get(OLDEST.id);
    if (!somchai) throw new Error("somchai.j's decision was not sent");
    return { ...somchai, first };
  }

  it("a second approval, answered while focus is on the first answer's line, takes focus on its own line, never leaving it on the page body", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderOnAppClient();
    const somchai = await secondAnswerAfterFocusedLine(user);
    const region = screen.getByRole("status", { name: ANSWERS_REGION });
    const touched = watchRegion(region);
    // The page put focus on the first line, not the admin, and this answer
    // replaces that line: its own line takes focus, read by that alone.
    somchai.answer({ settled: true, status: "approved" });
    const line = await screen.findByText(SETTLED_LINE);
    await waitFor(() => expect(line).toHaveFocus());
    expectReadByFocusOnly(line);
    expect(somchai.first).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(region).toBeEmptyDOMElement();
    // Decided as the answer lands: the line never passed through the region.
    expect(touched()).toBe(0);
  });

  it("a refusal, answered while focus is on another answer's line, takes focus on its words, never leaving it on the page body", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderOnAppClient();
    const somchai = await secondAnswerAfterFocusedLine(user);
    somchai.answer({ settled: false, status: "already_referred" });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(REFUSED_LINE);
    await waitFor(() => expect(alert).toHaveFocus());
    expect(somchai.first).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("no clear answer, while focus is on another answer's line, takes focus on its warning", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderOnAppClient();
    const somchai = await secondAnswerAfterFocusedLine(user);
    somchai.fail(EDGE_502);
    const warning = await screen.findByText(UNKNOWN_LINE);
    // The page put focus on the first line, so the newest answer's line takes
    // it, as a settled or refused one does.
    await waitFor(() => expect(warning).toHaveFocus());
    expect(somchai.first).toBeInTheDocument();
  });

  it("an approval, answered while focus is on a refusal's words on the page, takes focus on its own line, never leaving it on the page body", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderOnAppClient();
    const { niran, somchai } = await approveBothAndEscape(user);
    somchai.answer({ settled: false, status: "already_referred" });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(REFUSED_LINE);
    await waitFor(() => expect(alert).toHaveFocus());
    // This answer replaces the refusal's words, where the page put focus.
    niran.answer({ settled: true, status: "approved" });
    const line = await screen.findByText(NIRAN_SETTLED_LINE);
    await waitFor(() => expect(line).toHaveFocus());
    expectReadByFocusOnly(line);
    expect(alert).not.toBeInTheDocument();
  });

  it("an approval, answered while focus is on no clear answer's warning, takes focus on its own line", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderOnAppClient();
    const { niran, somchai } = await approveBothAndEscape(user);
    somchai.fail(EDGE_502);
    const warning = await screen.findByText(UNKNOWN_LINE);
    await waitFor(() => expect(warning).toHaveFocus());
    niran.answer({ settled: true, status: "approved" });
    const line = await screen.findByText(NIRAN_SETTLED_LINE);
    await waitFor(() => expect(line).toHaveFocus());
    expectReadByFocusOnly(line);
    expect(warning).toBeInTheDocument();
  });

  it("an approval, answered while focus is on the line about a read that closed the open panel, takes focus on its own line", async () => {
    const reads = heldReads([...WAITING]);
    const answers = holdEveryAnswer();
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    const first = await openClaim(user, "Review claim from niran.k");
    await user.click(within(first).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.decideReferralClaim).toHaveBeenCalledTimes(1));
    await user.keyboard("{Escape}");
    await openClaim(user, "Review claim from somchai.j");
    reads.rows = reads.rows.filter((row) => row.id !== OLDEST.id);
    void client.invalidateQueries({ queryKey: CLAIMS_QUERY_ROOT });
    const left = await screen.findByText(LEFT_LINE);
    await waitFor(() => expect(left).toHaveFocus());
    answers.get(NEWEST.id)?.answer({ settled: true, status: "approved" });
    const line = await screen.findByText(NIRAN_SETTLED_LINE);
    await waitFor(() => expect(line).toHaveFocus());
    expectReadByFocusOnly(line);
  });

  async function panelClosedFromOwnRowGivesLineFocus() {
    const reads = heldReads([...WAITING]);
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    await openClaim(user, "Review claim from somchai.j");
    // The admin moves back to the claim's own row while its panel stays open.
    const own = screen.getByRole("button", {
      name: "Review claim from somchai.j",
    });
    act(() => own.focus());
    const region = screen.getByRole("status", { name: LEFT_REGION });
    const touched = watchRegion(region);
    reads.rows = reads.rows.filter((row) => row.id !== OLDEST.id);
    void client.invalidateQueries({ queryKey: CLAIMS_QUERY_ROOT });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The read took the row, and the button with it: the line takes focus.
    const line = await screen.findByText(LEFT_LINE);
    await waitFor(() => expect(line).toHaveFocus());
    expectReadByFocusOnly(line);
    expect(own).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(region).toBeEmptyDOMElement();
    expect(touched()).toBe(0);
  }

  it(
    "a read that closes the open panel while focus is on that claim's own row gives focus to the line, never the page body",
    panelClosedFromOwnRowGivesLineFocus,
  );

  const OTHER_ROW_FOCUS: [where: string, name: string][] = [
    ["its Review button", "Review claim from niran.k"],
    ["the friend's Copy user ID button in its row", "Copy user ID of ploy.s"],
  ];

  async function panelClosedDroppingOtherRowGivesLineFocus(
    _where: string,
    name: string,
  ) {
    const reads = heldReads([...WAITING]);
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    await openClaim(user, "Review claim from somchai.j");
    const other = screen.getByRole("button", { name });
    act(() => other.focus());
    expect(other).toHaveFocus();
    const touched = watchRegion(
      screen.getByRole("status", { name: LEFT_REGION }),
    );
    // The read drops the open claim and the row holding focus.
    reads.rows = reads.rows.filter(
      (row) => row.id !== OLDEST.id && row.id !== NEWEST.id,
    );
    void client.invalidateQueries({ queryKey: CLAIMS_QUERY_ROOT });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const line = await screen.findByText(LEFT_LINE);
    await waitFor(() => expect(line).toHaveFocus());
    expectReadByFocusOnly(line);
    expect(other).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(touched()).toBe(0);
  }

  it.each(OTHER_ROW_FOCUS)(
    "a read that closes the open panel and drops another row, with focus on %s, gives focus to the line, never the page body",
    panelClosedDroppingOtherRowGivesLineFocus,
  );

  it("a read that closes the open panel while focus is on the page body gives focus to the line, outside the region", async () => {
    const reads = heldReads([...WAITING]);
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    await openClaim(user, "Review claim from somchai.j");
    // The admin clicked blank page space: focus is on the page body.
    act(() => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(document.body);
    const region = screen.getByRole("status", { name: LEFT_REGION });
    const touched = watchRegion(region);
    reads.rows = reads.rows.filter((row) => row.id !== OLDEST.id);
    void client.invalidateQueries({ queryKey: CLAIMS_QUERY_ROOT });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const line = await screen.findByText(LEFT_LINE);
    await waitFor(() => expect(line).toHaveFocus());
    expectReadByFocusOnly(line);
    expect(region).toBeEmptyDOMElement();
    expect(region).toHaveClass("sr-only");
    expect(touched()).toBe(0);
  });

  it("an approval answered after Escape, with focus on the page body, takes focus on its line without passing through the region", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    await user.keyboard("{Escape}");
    // The admin clicked blank page space: focus is on the page body.
    act(() => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(document.body);
    const region = screen.getByRole("status", { name: ANSWERS_REGION });
    const touched = watchRegion(region);
    held.answer({ settled: true, status: "approved" });
    const line = await screen.findByText(SETTLED_LINE);
    await waitFor(() => expect(line).toHaveFocus());
    expectReadByFocusOnly(line);
    expect(region).toBeEmptyDOMElement();
    expect(touched()).toBe(0);
  });

  it("a settled answer that takes no focus is said in a status region already on the page, empty until then, and the line inside is not a region of its own", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderOnAppClient();
    await screen.findByRole("table", { name: "Invite claims" });
    // On the page before any decision, and empty: a screen reader reads
    // words that change in a region it already has, and may not read a
    // region drawn with its words.
    const region = screen.getByRole("status", { name: ANSWERS_REGION });
    expect(region).toBeEmptyDOMElement();
    expectPolite(region);
    // Empty, it is screen-reader-only and takes no room.
    expect(region).toHaveClass("sr-only");
    const held = await approveAndHold(user, "somchai.j");
    await user.keyboard("{Escape}");
    expect(screen.getByRole("status", { name: ANSWERS_REGION })).toBe(region);
    expect(region).toBeEmptyDOMElement();
    // The admin moved on, so the line takes no focus: only the region reads it.
    const other = screen.getByRole("button", {
      name: "Review claim from niran.k",
    });
    act(() => other.focus());
    held.answer({ settled: true, status: "approved" });
    const line = await within(region).findByText(SETTLED_LINE);
    expect(screen.getByRole("status", { name: ANSWERS_REGION })).toBe(region);
    // The line has no role or aria-live of its own: the region reads it, once.
    expectReadBy(line, region);
    // Holding a line, the region shows it to sighted admins too.
    expect(region).not.toHaveClass("sr-only");
    expect(other).toHaveFocus();
  });

  it("a settled answer in its own panel takes focus on its line, outside the polite region, so it is read once", async () => {
    serve({ pending: WAITING });
    h.decideReferralClaim.mockResolvedValue({
      settled: true,
      status: "approved",
    });
    const user = userEvent.setup();
    renderOnAppClient();
    await screen.findByRole("table", { name: "Invite claims" });
    const region = screen.getByRole("status", { name: ANSWERS_REGION });
    // The focused line's slot is on the page before the answer, empty and
    // screen-reader-only, as the region is: a new box in its place made
    // Chrome scroll the focused line under the sticky top bar.
    const slot = region.previousElementSibling;
    expect(slot).toBeEmptyDOMElement();
    expect(slot).toHaveClass("sr-only");
    const dialog = await openClaim(user, "Review claim from somchai.j");
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    const line = await screen.findByText(APPROVED_WORDS);
    // Read by its focus alone: a focused line inside the polite region would
    // be read twice, once for the focus and once for the region.
    expectReadByFocusOnly(line);
    expect(line.parentElement).toBe(slot);
    expect(slot).not.toHaveClass("sr-only");
    expect(screen.getByRole("status", { name: ANSWERS_REGION })).toBe(region);
    expect(region).toBeEmptyDOMElement();
    expect(region).toHaveClass("sr-only");
  });

  it("the same words for a second claim go into the region again, so a screen reader reads them again", async () => {
    // A second waiting claim from the same inviter: its answer reads word
    // for word like the first one's.
    const TWIN = claim({
      id: "66f1c2a9e4b07d3a1c5e9a04",
      claimantId: "66f1c2a9e4b07d3a1c5e8f28",
      claimantName: "dao.r",
      inviterId: OLDEST.inviterId,
      inviterName: "somchai.j",
      namedBy: "user_id",
      masked: "•••8f28",
      evidence: "route",
      filedAt: new Date(NOW - 2 * DAY).toISOString(),
    });
    serve({ pending: [OLDEST, TWIN, NEWEST] });
    const answers = new Map<string, (value: unknown) => void>();
    h.decideReferralClaim.mockImplementation(
      (claimId: string) =>
        new Promise((resolve) => {
          answers.set(claimId, resolve);
        }),
    );
    const user = userEvent.setup();
    renderOnAppClient();
    const reviews = await screen.findAllByRole("button", {
      name: "Review claim from somchai.j",
    });
    await user.click(reviews[0]);
    let dialog = screen.getByRole("dialog", { name: /^Claim from / });
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await user.click(
      screen.getAllByRole("button", { name: "Review claim from somchai.j" })[1],
    );
    dialog = screen.getByRole("dialog", { name: /^Claim from / });
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.decideReferralClaim).toHaveBeenCalledTimes(2));
    await user.keyboard("{Escape}");
    const other = screen.getByRole("button", {
      name: "Review claim from niran.k",
    });
    act(() => other.focus());
    const region = screen.getByRole("status", { name: ANSWERS_REGION });
    answers.get(OLDEST.id)?.({ settled: true, status: "approved" });
    const first = await within(region).findByText(SETTLED_LINE);
    answers.get(TWIN.id)?.({ settled: true, status: "approved" });
    // The second answer's line is put in afresh, not left as it was.
    await waitFor(() => expect(first).not.toBeInTheDocument());
    expect(within(region).getByText(SETTLED_LINE)).not.toBe(first);
    expect(other).toHaveFocus();
  });

  it("a refusal answered after Escape stays out of the polite region: it is an alert, read once", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    await user.keyboard("{Escape}");
    const region = screen.getByRole("status", { name: ANSWERS_REGION });
    held.answer({ settled: false, status: "already_referred" });
    expect(await screen.findByRole("alert")).toHaveTextContent(REFUSED_LINE);
    expect(region).toBeEmptyDOMElement();
    expect(region).toHaveClass("sr-only");
  });

  it("a read that closes the open panel says so in a status region already on the page, and the line inside is not a region of its own", async () => {
    const reads = heldReads([...WAITING]);
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    await openClaim(user, "Review claim from somchai.j");
    const region = screen.getByRole("status", { name: LEFT_REGION });
    expect(region).toBeEmptyDOMElement();
    expectPolite(region);
    // Empty, it is screen-reader-only and takes no room.
    expect(region).toHaveClass("sr-only");
    const other = screen.getByRole("button", {
      name: "Review claim from niran.k",
    });
    act(() => other.focus());
    // Somebody else decided the claim: the next read no longer lists it.
    reads.rows = reads.rows.filter((row) => row.id !== OLDEST.id);
    void client.invalidateQueries({ queryKey: CLAIMS_QUERY_ROOT });
    const left = await within(region).findByText(LEFT_LINE);
    expect(screen.getByRole("status", { name: LEFT_REGION })).toBe(region);
    // The line has no role or aria-live of its own: the region reads it, once.
    expectReadBy(left, region);
    // Holding a line, the region shows it to sighted admins too.
    expect(region).not.toHaveClass("sr-only");
    expect(other).toHaveFocus();
  });

  /** Lets effects and timers after an update run, before asserting focus did not move. */
  async function settleFocus() {
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  }

  it("a read that closes the open panel and empties the tab, with focus on the pager's Show select, gives focus to the line, never the page body", async () => {
    const reads = heldReads([OLDEST]);
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    await openClaim(user, "Review claim from somchai.j");
    // Shift+Tab from the panel lands on the pager, the page's last control:
    // the frame draws the panel after the page.
    const size = pager().getByRole("combobox");
    act(() => size.focus());
    expect(size).toHaveFocus();
    // Somebody else decided the last waiting claim: the tab empties, and the
    // table and its pager leave in the same update that closes the panel.
    reads.rows = [];
    void client.invalidateQueries({ queryKey: CLAIMS_QUERY_ROOT });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const line = await screen.findByText(LEFT_LINE);
    await waitFor(() => expect(line).toHaveFocus());
    await settleFocus();
    expectReadByFocusOnly(line);
    expect(size).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    const region = screen.getByRole("status", { name: LEFT_REGION });
    expect(region).toBeEmptyDOMElement();
    expect(region).toHaveClass("sr-only");
  });

  it("a page change that closes the open panel and turns off the focused Next gives focus to the line, never the page body", async () => {
    serve({ pending: manyWaiting(26) });
    const user = userEvent.setup();
    renderOnAppClient();
    await openClaim(user, "Review claim from invite.1");
    const next = pager().getByRole("button", { name: "Next" });
    // A line that takes focus never goes through the polite region, not even
    // for a moment: the count holds nodes added and moved out again (#5226 L2).
    const touched = watchRegion(
      screen.getByRole("status", { name: LEFT_REGION }),
    );
    await user.click(next);
    // Page 2 does not list invite.1, so its panel closes; page 2 is the last
    // page, so Next turns off in the same update. Chromium moves focus from a
    // control that turns off to the page body at its next rendering update.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const line = await screen.findByText(
      "Claim from invite.1 is no longer on this page of the list, so its panel closed.",
    );
    await waitFor(() => expect(line).toHaveFocus());
    await settleFocus();
    expectReadByFocusOnly(line);
    expect(next).toBeDisabled();
    expect(
      screen.getByRole("status", { name: LEFT_REGION }),
    ).toBeEmptyDOMElement();
    expect(touched()).toBe(0);
  });

  it("a late answer's read that empties page 2 and closes its open panel, with focus on Previous, gives focus to the line once the list goes back to page 1", async () => {
    const claims = manyWaiting(26);
    const reads = heldReads([...claims]);
    const answers = holdEveryAnswer();
    const user = userEvent.setup();
    renderOnAppClient();
    const first = await openClaim(user, "Review claim from invite.1");
    await user.click(within(first).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.decideReferralClaim).toHaveBeenCalledTimes(1));
    await user.keyboard("{Escape}");
    await user.click(pager().getByRole("button", { name: "Next" }));
    await openClaim(user, "Review claim from invite.26");
    const previous = pager().getByRole("button", { name: "Previous" });
    act(() => previous.focus());
    expect(previous).toHaveFocus();
    // invite.1's answer lands late; the read after it moves invite.26 to page
    // 1, so page 2 empties and the list goes back to page 1, where Previous
    // is off.
    reads.rows = reads.rows.filter((row) => row.id !== claims[0].id);
    answers.get(claims[0].id)?.answer({ settled: true, status: "approved" });
    const line = await screen.findByText(
      "Claim from invite.26 is no longer on this page of the list, so its panel closed.",
    );
    await waitFor(() => expect(line).toHaveFocus());
    await settleFocus();
    expectReadByFocusOnly(line);
    expect(document.activeElement).not.toBe(document.body);
    expect(pager().getByRole("button", { name: "Previous" })).toBeDisabled();
    await waitFor(() => expect(address()).toBe("/invite-claims"));
  });

  it("a read that closes the open panel leaves focus in a modal dialog the frame opened, such as the Admin menu drawer, and its line takes none", async () => {
    const reads = heldReads([...WAITING]);
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    await openClaim(user, "Review claim from somchai.j");
    // AdminFrame's menu drawer on a screen narrower than lg: a modal dialog of
    // its own, outside the page, which takes focus as it opens.
    const menu = document.createElement("div");
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-modal", "true");
    menu.setAttribute("aria-label", "Admin menu");
    const item = document.createElement("a");
    item.setAttribute("href", "#members");
    item.textContent = "Members";
    menu.appendChild(item);
    document.body.appendChild(menu);
    try {
      act(() => item.focus());
      expect(item).toHaveFocus();
      reads.rows = reads.rows.filter((row) => row.id !== OLDEST.id);
      void client.invalidateQueries({ queryKey: CLAIMS_QUERY_ROOT });
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: /^Claim from / }),
        ).toBeNull(),
      );
      const region = screen.getByRole("status", { name: LEFT_REGION });
      const line = await within(region).findByText(LEFT_LINE);
      await settleFocus();
      // Only the region reads the line: focus stays in the drawer.
      expectReadBy(line, region);
      expect(item).toHaveFocus();
    } finally {
      menu.remove();
    }
  });

  it("an approval answered while another claim's panel is open, with focus on the answered claim's own Review button, leaves focus there and that panel open", async () => {
    serve({ pending: WAITING });
    const answers = holdEveryAnswer();
    const user = userEvent.setup();
    renderOnAppClient();
    const first = await openClaim(user, "Review claim from somchai.j");
    await user.click(within(first).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.decideReferralClaim).toHaveBeenCalledTimes(1));
    await user.keyboard("{Escape}");
    const other = await openClaim(user, "Review claim from niran.k");
    // The admin moves to somchai.j's own button while niran.k's panel stays
    // open: the open panel, not the button, decides where the answer goes.
    const own = screen.getByRole("button", {
      name: "Review claim from somchai.j",
    });
    act(() => own.focus());
    answers.get(OLDEST.id)?.answer({ settled: true, status: "approved" });
    const region = screen.getByRole("status", { name: ANSWERS_REGION });
    const line = await within(region).findByText(SETTLED_LINE);
    await settleFocus();
    expectReadBy(line, region);
    expect(own).toHaveFocus();
    expect(screen.getByRole("dialog", { name: "Claim from niran.k" })).toBe(
      other,
    );
  });

  it("an approval answered while another claim's panel is open, with focus on the page body, takes focus on its line, never leaving it there", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    const other = await openClaim(user, "Review claim from niran.k");
    // The admin clicked blank page space: focus is on the page body.
    act(() => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(document.body);
    held.answer({ settled: true, status: "approved" });
    const line = await screen.findByText(SETTLED_LINE);
    await waitFor(() => expect(line).toHaveFocus());
    expectReadByFocusOnly(line);
    expect(screen.getByRole("dialog", { name: "Claim from niran.k" })).toBe(
      other,
    );
    expect(
      screen.getByRole("status", { name: ANSWERS_REGION }),
    ).toBeEmptyDOMElement();
  });

  it("no clear answer while another claim's panel is open, with focus on the page body, takes focus on its warning", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    const other = await openClaim(user, "Review claim from niran.k");
    act(() => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(document.body);
    held.fail(EDGE_502);
    const warning = await screen.findByText(UNKNOWN_LINE);
    await waitFor(() => expect(warning).toHaveFocus());
    expect(screen.getByRole("dialog", { name: "Claim from niran.k" })).toBe(
      other,
    );
  });

  it("no clear answer while another claim's panel is open leaves that panel's focus where it is", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderOnAppClient();
    const held = await approveAndHold(user, "somchai.j");
    const other = await openClaim(user, "Review claim from niran.k");
    held.fail(EDGE_502);
    const warning = await screen.findByText(UNKNOWN_LINE);
    await settleFocus();
    expect(warning).not.toHaveFocus();
    expect(other).toContainElement(document.activeElement as HTMLElement);
  });

  it("each hold asks for its own read: a second answer with no clear result on the same claim, after a failed read, still gets a read sent after it, and the claim decides again", async () => {
    let failures = 0;
    h.getReferralClaims.mockImplementation(async (params: Params) => {
      if (params.limit !== "1" && failures > 0) {
        failures -= 1;
        throw serverError(500, "Internal server error");
      }
      return pageOf(WAITING, params);
    });
    h.decideReferralClaim.mockRejectedValue(EDGE_502);
    const user = userEvent.setup();
    const { client } = renderOnAppClient();
    const dialog = await openClaim(user, "Review claim from somchai.j");
    const approve = within(dialog).getByRole("button", { name: "Approve" });
    // First answer: the read after it and the read the page asks for fail.
    failures = 2;
    await user.click(approve);
    await waitFor(() => expect(client.isMutating()).toBe(0));
    await waitFor(() => expect(failures).toBe(0));
    expect(approve).toBeDisabled();
    // Try again reads the list after the answer; it still lists the claim.
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(approve).toBeEnabled());
    // Second answer: the read after it fails, so the page asks for one more.
    failures = 1;
    const before = listReads();
    await user.click(approve);
    await waitFor(() => expect(h.decideReferralClaim).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(approve).toBeEnabled());
    expect(listReads()).toBe(before + 2);
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      UNKNOWN_READ_IN_PANEL,
    );
  });

  describe("on a phone, where each claim is a stacked card below 768px (#5707 review round 1, M1)", () => {
    beforeEach(() => stubViewport(390));
    afterEach(() => vi.unstubAllGlobals());

    it("the claims are cards with no table and no row role, so the tests below run on the cards", async () => {
      serve({ pending: WAITING });
      renderOnAppClient();
      const list = await screen.findByRole("list", { name: "Invite claims" });
      expect(screen.queryByRole("table")).toBeNull();
      expect(screen.queryAllByRole("row")).toHaveLength(0);
      expect(within(list).getAllByRole("listitem")).toHaveLength(
        WAITING.length,
      );
    });

    it(
      "an approval answered after Escape, with focus back on the card's Review button, takes focus on its line, never the page body",
      approvalAfterEscapeTakesFocus,
    );

    it(
      "a refusal answered after Escape, with focus back on the card's Review button, takes focus on its words",
      refusalAfterEscapeTakesFocus,
    );

    it(
      "an approval answered after Escape, with focus on the card's Copy user ID, takes focus on its line when the answer's read drops that card",
      approvalFromOwnRowCopyTakesFocus,
    );

    it(
      "a read that closes the open panel while focus is on that claim's own card gives focus to the line, never the page body",
      panelClosedFromOwnRowGivesLineFocus,
    );

    it.each(OTHER_ROW_FOCUS)(
      "a read that closes the open panel and drops another card, with focus on %s, gives focus to the line, never the page body",
      panelClosedDroppingOtherRowGivesLineFocus,
    );
  });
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
      limit: "25",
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
      limit: "25",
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

  it("permission: a refused list shows the server's words, with no Try again", async () => {
    h.perms.apiRole = "partner_ops";
    h.getReferralClaims.mockRejectedValue(serverError(403, FORBIDDEN));
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent(FORBIDDEN);
    expect(screen.queryByText("Could not load invite claims")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it.each([
    [
      "the admin client's answer from the edge",
      { status: 403, data: "<html>403 Forbidden</html>" },
    ],
    [
      "a raw axios error",
      Object.assign(new Error(""), { response: { status: 403, data: {} } }),
    ],
  ])(
    "permission: a refused list with no words of its own, as %s, reads the plain no-permission line, with no Try again",
    async (_shape, refusal) => {
      h.perms.apiRole = "partner_ops";
      h.getReferralClaims.mockRejectedValue(refusal);
      renderPage();
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(
        "You don't have permission to do that. Ask an administrator if you need access.",
      );
      expect(alert).not.toHaveTextContent("The server did not answer.");
      expect(screen.queryByText("Could not load invite claims")).toBeNull();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    },
  );

  it("permission: a refused list is one grey line, as page 46 draws it, never the danger colour of Could not load (#5363)", async () => {
    h.perms.apiRole = "partner_ops";
    h.getReferralClaims.mockRejectedValue(serverError(403, FORBIDDEN));
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(FORBIDDEN);
    expect(alert).toHaveClass("text-ggc-ink-muted");
    expect(alert).not.toHaveClass("text-ggc-danger");
    // A refusal on the first read takes no focus: nothing was pressed.
    expect(document.activeElement).toBe(document.body);
  });

  it("permission: a Try again that comes back refused moves focus to the server's words, never the page body, as on page 46 (#5363)", async () => {
    let refuse = false;
    h.getReferralClaims.mockImplementation(async (params: Params) => {
      if (params.limit !== "1") {
        throw refuse
          ? serverError(403, FORBIDDEN)
          : serverError(500, "Internal server error");
      }
      return pageOf(WAITING, params);
    });
    const user = userEvent.setup();
    renderPage();
    const failed = await screen.findByRole("alert");
    expect(
      within(failed).getByText("Could not load invite claims"),
    ).toBeInTheDocument();
    // The next read comes back 403: the refusal takes Try again's place.
    refuse = true;
    await user.click(within(failed).getByRole("button", { name: "Try again" }));
    const refusal = await screen.findByText(FORBIDDEN);
    expect(refusal).toHaveAttribute("role", "alert");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    // A browser focuses a line only when it carries tabindex (happy-dom
    // focuses any element, so the attribute is pinned too).
    expect(refusal).toHaveAttribute("tabindex", "-1");
    expect(document.activeElement).toBe(refusal);
  });

  it("1G: a failed list read with no words says the server did not answer, with Try again", async () => {
    h.getReferralClaims.mockRejectedValue({
      status: 502,
      data: "<html>502 Bad Gateway</html>",
    });
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText("Could not load invite claims"),
    ).toBeInTheDocument();
    expect(
      within(alert).getByText("The server did not answer."),
    ).toBeInTheDocument();
    expect(
      within(alert).getByRole("button", { name: "Try again" }),
    ).toBeInTheDocument();
  });

  it("a decision that empties page 2 moves the list back to page 1, never to Nobody is waiting", async () => {
    let waiting = manyWaiting(26);
    h.getReferralClaims.mockImplementation(async (params: Params) =>
      pageOf(waiting, params),
    );
    h.decideReferralClaim.mockImplementation(async (claimId: string) => {
      waiting = waiting.filter((row) => row.id !== claimId);
      return { settled: true, status: "approved" };
    });
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("invite.25");
    await user.click(
      within(
        screen.getByRole("navigation", { name: "Invite claims pages" }),
      ).getByRole("button", { name: "Next" }),
    );
    const dialog = await openClaim(user, "Review claim from invite.26");
    const before = h.getReferralClaims.mock.calls.length;
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(
        h.getReferralClaims.mock.calls.slice(before).map(([params]) => params),
      ).toContainEqual({ status: "pending", page: "1", limit: "25" }),
    );
    expect(await screen.findByText("invite.1")).toBeInTheDocument();
    expect(await screen.findByText("25 of 25")).toBeInTheDocument();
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
    // Its answer lands in the reopened panel, and the controls come back.
    settle({ settled: false, status: "already_referred" });
    expect(await within(again).findByRole("alert")).toHaveTextContent(
      "Not approved. This friend gained an inviter while the claim waited. Nothing was changed.",
    );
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
    serve({ pending: manyWaiting(26) });
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("invite.25");
    await user.click(
      within(
        screen.getByRole("navigation", { name: "Invite claims pages" }),
      ).getByRole("button", { name: "Next" }),
    );
    await waitFor(() =>
      expect(h.getReferralClaims).toHaveBeenCalledWith({
        status: "pending",
        page: "2",
        limit: "25",
      }),
    );
    expect(await screen.findByText("invite.26")).toBeInTheDocument();
  });

  it("a tab swap mid-load never shows the previous tab's rows", async () => {
    h.getReferralClaims.mockImplementation((params: Params) =>
      params.status === "approved" && params.limit === "25"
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

describe("Invite claims on a phone, below 768px (#5707)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("each claim is a card with the same facts and the same Review action as the table row", async () => {
    stubViewport(390);
    serve({ pending: WAITING, approved: [APPROVED], rejected: [REJECTED] });
    renderPage();
    const list = await screen.findByRole("list", { name: "Invite claims" });
    expect(screen.queryByRole("table")).toBeNull();
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    // The heading names the friend too, so two claims by one inviter read
    // apart (#5707 review round 1, L4); it is an h3 under the h2 "Claims".
    expect(
      within(items[0]).getByRole("heading", {
        level: 3,
        name: "Claim from somchai.j for mali.t",
      }),
    ).toBeInTheDocument();
    expect(
      within(items[1]).getByRole("heading", {
        level: 3,
        name: "Claim from wanida.c for noknok•••, no account found",
      }),
    ).toBeInTheDocument();
    expect(within(items[0]).getByText("By User ID")).toBeInTheDocument();
    expect(within(items[0]).getByText("Strong match")).toBeInTheDocument();
    expect(within(items[0]).getByText("mali.t")).toBeInTheDocument();
    expect(within(items[0]).getByText("5 days")).toHaveClass(
      "text-ggc-warning",
    );
    expect(within(items[1]).getByText("No account found")).toBeInTheDocument();
    // Every fact on the card's face, never under More details (L1).
    expectOnCardFace(items[0], {
      filed: "5 days",
      inviter: "somchai.j",
      named: "By User ID",
      friend: "mali.t",
    });
    expectOnCardFace(items[1], {
      named: "By email",
      friend: "No account found",
    });
    const review = within(items[0]).getByRole("button", {
      name: "Review claim from somchai.j",
    });
    expect(review.closest("details")).toBeNull();
  });

  it("Review on a card opens the same decision panel", async () => {
    stubViewport(390);
    serve({ pending: WAITING, approved: [APPROVED], rejected: [REJECTED] });
    renderPage();
    const user = userEvent.setup();
    const panel = await openClaim(user, "Review claim from somchai.j");
    expect(panel).toBeInTheDocument();
  });

  it("from 768px it is the table", async () => {
    stubViewport(768);
    serve({ pending: WAITING });
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Invite claims" }),
    ).toBeInTheDocument();
  });
});

describe("Invite claims: the view in the address (#5707 S13)", () => {
  function claimPages() {
    return within(
      screen.getByRole("navigation", { name: "Invite claims pages" }),
    );
  }

  it("a deep link opens that list, Show size and claim", async () => {
    serve({ pending: WAITING, approved: [APPROVED], rejected: [REJECTED] });
    startAt(`/invite-claims?tab=approved&page=1&size=50&open=${APPROVED.id}`);
    renderPage();
    expect(
      await screen.findByRole("dialog", { name: "Claim from arthit.s" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Approved/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await waitFor(() =>
      expect(h.getReferralClaims).toHaveBeenCalledWith({
        status: "approved",
        page: "1",
        limit: "50",
      }),
    );
    await waitFor(() =>
      expect(address()).toBe(
        `/invite-claims?tab=approved&size=50&open=${APPROVED.id}`,
      ),
    );
  });

  it("Approved rewrites this entry, and an open claim closes without the left-the-list line", async () => {
    serve({ pending: WAITING, approved: [APPROVED] });
    const user = userEvent.setup();
    renderPage();
    await openClaim(user, "Review claim from somchai.j");
    const before = window.history.length;
    await user.click(screen.getByRole("button", { name: /^Approved/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(/no longer on this page/)).toBeNull();
    expect(address()).toBe("/invite-claims?tab=approved");
    expect(window.history.length).toBe(before);
  });

  it("Approved hides the open claim before the address catches the click", async () => {
    serve({ pending: WAITING, approved: [APPROVED] });
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Review claim from somchai.j",
      }),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(address()).toBe(`/invite-claims?open=${OLDEST.id}`);
    lagAddress();
    fireEvent.click(screen.getByRole("button", { name: /^Approved/ }));
    // The address the page reads is still Waiting. The panel is already gone.
    expect(screen.getByRole("button", { name: /^Waiting/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(/no longer on this page/)).toBeNull();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(address()).toBe("/invite-claims?tab=approved");
    expect(screen.getByRole("button", { name: /^Approved/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Next and Show rewrite this entry, and 25 is never written", async () => {
    serve({ pending: manyWaiting(26) });
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("button", { name: "Review claim from invite.1" });
    const before = window.history.length;
    await user.click(claimPages().getByRole("button", { name: "Next" }));
    expect(address()).toBe("/invite-claims?page=2");
    expect(window.history.length).toBe(before);
    await user.selectOptions(claimPages().getByRole("combobox"), "50");
    expect(address()).toBe("/invite-claims?size=50");
    expect(window.history.length).toBe(before);
    await user.selectOptions(claimPages().getByRole("combobox"), "25");
    expect(address()).toBe("/invite-claims");
    expect(window.history.length).toBe(before);
  });

  it("opening a claim adds one entry, and Back closes it", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("button", { name: "Review claim from somchai.j" });
    const before = window.history.length;
    await openClaim(user, "Review claim from somchai.j");
    expect(address()).toBe(`/invite-claims?open=${OLDEST.id}`);
    expect(window.history.length).toBe(before + 1);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(address()).toBe("/invite-claims");
    // history.back() keeps the entry for Forward. Length staying put is not proof.
    act(() => window.history.forward());
    expect(address()).toBe(`/invite-claims?open=${OLDEST.id}`);
    expect(
      screen.getByRole("dialog", { name: "Claim from somchai.j" }),
    ).toBeInTheDocument();
  });

  it("the panel is open on the render before the address catches the click", async () => {
    serve({ pending: WAITING });
    lagAddress();
    renderPage();
    const review = await screen.findByRole("button", {
      name: "Review claim from somchai.j",
    });
    fireEvent.click(review);
    expect(
      screen.getByRole("dialog", { name: "Claim from somchai.j" }),
    ).toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(address()).toBe(`/invite-claims?open=${OLDEST.id}`);
    expect(
      screen.getByRole("dialog", { name: "Claim from somchai.j" }),
    ).toBeInTheDocument();
  });

  it("switching claims shows the new one before the address catches the click", async () => {
    serve({ pending: WAITING });
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Review claim from somchai.j",
      }),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    lagAddress();
    fireEvent.click(
      screen.getByRole("button", { name: "Review claim from niran.k" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Claim from niran.k" }),
    ).toBeInTheDocument();
  });

  it("approving a deep-linked claim closes it in the address", async () => {
    serve({ pending: WAITING });
    h.decideReferralClaim.mockResolvedValue({
      settled: true,
      status: "approved",
    });
    startAt(`/invite-claims?open=${OLDEST.id}`);
    const user = userEvent.setup();
    renderPage();
    const dialog = await screen.findByRole("dialog", {
      name: "Claim from somchai.j",
    });
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(address()).toBe("/invite-claims"));
  });

  it("a bad tab, Show size, page and claim id read as the defaults and leave the address", async () => {
    serve({ pending: WAITING });
    startAt("/invite-claims?tab=Approved&size=15&open=rsv_longest&page=0");
    renderPage();
    expect(await screen.findByText("somchai.j")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(address()).toBe("/invite-claims"));
    expect(h.getReferralClaims).toHaveBeenCalledWith({
      status: "pending",
      page: "1",
      limit: "25",
    });
  });

  it("a claim id that is not on the settled page drops out, with no left-the-list line", async () => {
    serve({ pending: WAITING });
    startAt(`/invite-claims?open=${APPROVED.id}`);
    renderPage();
    await screen.findByText("somchai.j");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(/no longer on this page/)).toBeNull();
    await waitFor(() => expect(address()).toBe("/invite-claims"));
  });

  it("a slow list keeps a deep-linked claim until its row arrives", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.getReferralClaims.mockImplementation(async (params: Params) => {
      if (params.limit !== "1") await gate;
      return pageOf(params.status === "pending" ? WAITING : [], params);
    });
    startAt(`/invite-claims?open=${OLDEST.id}`);
    renderPage();
    await waitFor(() => expect(h.getReferralClaims).toHaveBeenCalled());
    expect(address()).toBe(`/invite-claims?open=${OLDEST.id}`);
    expect(screen.queryByRole("dialog")).toBeNull();
    release();
    expect(
      await screen.findByRole("dialog", { name: "Claim from somchai.j" }),
    ).toBeInTheDocument();
    expect(address()).toBe(`/invite-claims?open=${OLDEST.id}`);
  });

  it("a cached list keeps a deep-linked claim until the fresh read arrives", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let listCalls = 0;
    h.getReferralClaims.mockImplementation(async (params: Params) => {
      if (params.limit === "1") return pageOf(WAITING, params);
      listCalls += 1;
      if (listCalls > 1) await gate;
      const rows =
        listCalls === 1
          ? WAITING.filter((row) => row.id !== OLDEST.id)
          : WAITING;
      return pageOf(rows, params);
    });
    const { client, unmount } = renderOnAppClient();
    await screen.findByText("niran.k");
    expect(screen.queryByText("somchai.j")).toBeNull();
    unmount();
    startAt(`/invite-claims?open=${OLDEST.id}`);
    render(
      <QueryClientProvider client={client}>
        <InviteClaimsPage />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(listCalls).toBe(2));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(address()).toBe(`/invite-claims?open=${OLDEST.id}`);
    expect(screen.queryByRole("dialog")).toBeNull();
    release();
    expect(
      await screen.findByRole("dialog", { name: "Claim from somchai.j" }),
    ).toBeInTheDocument();
    expect(address()).toBe(`/invite-claims?open=${OLDEST.id}`);
  });

  it("Show 10 while a claim is open keeps the claim in this entry", async () => {
    serve({ pending: WAITING });
    const user = userEvent.setup();
    renderPage();
    await openClaim(user, "Review claim from somchai.j");
    const before = window.history.length;
    await user.selectOptions(claimPages().getByRole("combobox"), "10");
    expect(address()).toBe(`/invite-claims?open=${OLDEST.id}&size=10`);
    expect(window.history.length).toBe(before);
    expect(
      screen.getByRole("dialog", { name: "Claim from somchai.j" }),
    ).toBeInTheDocument();
  });
});
