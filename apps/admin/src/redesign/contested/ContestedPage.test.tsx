// @vitest-environment happy-dom
/**
 * MyCashback contested, redesign page 14 (#4197), slice 1: one render test
 * per board (1A to 1G), the roles and the server's refusal words, the
 * linking switch, Link (the reason and the tick, once, done only after
 * success, the server's words, the previewed member only), the masks and
 * Escape. The list hook is mocked per test so loading and errors really
 * render; the pop-up's hooks run for real against a mocked API module.
 */
import type { AdminV2StrandedAccountsResponse } from "@gogocash/contracts";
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

const h = vi.hoisted(() => ({
  useStrandedAccounts: vi.fn(),
  useFeatureStatus: vi.fn(),
  preview: vi.fn(),
  link: vi.fn(),
  get: vi.fn(),
  apiRole: "superadmin" as string | undefined,
  isHq: true,
  perms: new Set<string>(),
}));

vi.mock("./useContestedData", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./useContestedData")>()),
  useStrandedAccounts: h.useStrandedAccounts,
}));
vi.mock("@/lib/api/featureStatusApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/featureStatusApi")>()),
  useFeatureStatus: h.useFeatureStatus,
}));
vi.mock("@/lib/api/moneyOperationsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/moneyOperationsApi")>()),
  previewMyCashbackAdjudication: h.preview,
  adjudicateMyCashback: h.link,
}));
vi.mock("@/lib/axios/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/axios/client")>()),
  default: { get: h.get },
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: h.apiRole,
    isHq: h.isHq,
    can: (permission: string) => h.perms.has(permission),
  }),
}));
vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

import { makeQueryClient } from "@/lib/query/queryClient";

import { EMPTY_VALUE } from "../format";
import { stubPhoneWidth, unstubPhoneWidth } from "../testing/narrowViewport";
import { cardHeadings, cardNamed, cardParts } from "../testing/stackedCards";
import {
  chooseShow,
  pagerNav,
  pagerRange,
} from "@/redesign/testing/pagerControls";
import { address, lagAddress, startAt } from "../testing/addressHistory";
import ContestedPage from "./ContestedPage";
import {
  A01,
  A02,
  B1,
  B2,
  B3,
  B4,
  BOARD_LIST,
  claimantsPreview,
  memberPreview,
  previewAnswer,
  refusalOf,
  strandedRow,
  warningsOf,
} from "./contestedFixtures";

const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const HQ_ONLY = "Money and attribution decisions are HQ-only.";
const OFF = "Linking is switched off on the server";
const NOT_ALLOWED =
  "Seeing who claims an account and linking it need head-office access and withdrawal approval.";
const REASON = "Checked the MyCashback registration email";

type ListAnswer = {
  data?: AdminV2StrandedAccountsResponse;
  isPending?: boolean;
  isError?: boolean;
  error?: unknown;
};

/** The list hook's answer for this test only, so loading and errors really render. */
function answer(next: ListAnswer) {
  const refetch = vi.fn().mockResolvedValue(undefined);
  h.useStrandedAccounts.mockReturnValue({
    data: undefined,
    isPending: false,
    isError: false,
    error: null,
    refetch,
    ...next,
  });
  return refetch;
}

/** The feature-status read: the linking switch on, off, still reading, or unreadable. */
function linkSwitch(state: "on" | "off" | "reading" | "unreadable") {
  if (state === "reading") {
    h.useFeatureStatus.mockReturnValue({
      data: undefined,
      isPending: true,
      isError: false,
      error: null,
    });
    return;
  }
  if (state === "unreadable") {
    h.useFeatureStatus.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: true,
      error: new Error("down"),
    });
    return;
  }
  h.useFeatureStatus.mockReturnValue({
    data: [
      {
        key: "mycashback_adjudication",
        label: "Link a MyCashback account to its owner",
        enabled: state === "on",
        whenOff:
          "Link owner answers that it is switched off. The contested list still works.",
      },
    ],
    isPending: false,
    isError: false,
    error: null,
  });
}

/** What the shared axios client rejects with: the response, `{ status, data }`. */
function refusal(status: number, message: string, code?: string) {
  return {
    status,
    data: { statusCode: status, message, ...(code ? { code } : {}) },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** The Link request bodies in order (the mutation also passes a context argument). */
function sentBodies(): Record<string, unknown>[] {
  return h.link.mock.calls.map(([body]) => body as Record<string, unknown>);
}

/** The member previews asked for one member, in order. */
function previewsFor(userId: string): unknown[] {
  return h.preview.mock.calls.filter(
    ([params]) => (params as { user_id?: string }).user_id === userId,
  );
}

/** The reads of who claims the account (the preview with no member), in order. */
function claimantReads(): unknown[] {
  return h.preview.mock.calls.filter(
    ([params]) => (params as { user_id?: string }).user_id === undefined,
  );
}

function renderPage() {
  const client = makeQueryClient();
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <ContestedPage />
      </QueryClientProvider>,
    ),
  };
}

/** The page draws again with the list's new answer, as when a re-read lands. */
function redraw(view: ReturnType<typeof renderPage>, next: ListAnswer) {
  answer(next);
  view.rerender(
    <QueryClientProvider client={view.client}>
      <ContestedPage />
    </QueryClientProvider>,
  );
}

type User = ReturnType<typeof userEvent.setup>;

function rowOf(label: string): HTMLElement {
  const row = screen
    .getByRole("button", { name: `See who claims it, account ${label}` })
    .closest('[role="row"]');
  if (!(row instanceof HTMLElement)) throw new Error(`no row for ${label}`);
  return row;
}

async function openAccount(user: User, label: string) {
  await user.click(
    screen.getByRole("button", { name: `See who claims it, account ${label}` }),
  );
  return screen.getByRole("dialog", { name: "Who owns this account" });
}

function linkButton(dialog: HTMLElement, userId: string) {
  return within(dialog).getByRole("button", {
    name: `Link to this member, ${userId}`,
  });
}

/** The card a member's Link sits in. */
function cardOf(dialog: HTMLElement, userId: string): HTMLElement {
  const card = linkButton(dialog, userId).closest("li");
  if (!(card instanceof HTMLElement)) throw new Error(`no card for ${userId}`);
  return card;
}

/** Opens the confirm step for a member once the server's preview allows Link. */
async function openConfirm(user: User, dialog: HTMLElement, userId: string) {
  await waitFor(() => expect(linkButton(dialog, userId)).toBeEnabled());
  await user.click(linkButton(dialog, userId));
  return within(dialog).getByRole("heading", { name: "Confirm link" });
}

/** Writes the reason, ticks the box and presses Link account. */
async function confirmWith(user: User, dialog: HTMLElement) {
  await user.type(
    within(dialog).getByRole("textbox", { name: "Reason" }),
    REASON,
  );
  await user.click(
    within(dialog).getByRole("checkbox", {
      name: "I checked who owns this account",
    }),
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Link account" }),
  );
}

/** WCAG 2.5.3 (label in name): a button's accessible name holds the words it shows. */
function expectLabelInName(button: HTMLElement) {
  const shown = (button.textContent ?? "").trim();
  expect(shown).not.toBe("");
  expect(button.getAttribute("aria-label") ?? shown).toContain(shown);
}

const PATH = "/users/mycashback/contested";

beforeEach(() => {
  h.apiRole = "superadmin";
  h.isHq = true;
  h.perms = new Set();
  startAt(PATH);
  h.get.mockResolvedValue({
    data: { rows: [], total: 0, truncated: false, total_thb: "0" },
  });
  linkSwitch("on");
  h.preview.mockImplementation(previewAnswer);
  h.link.mockImplementation(async (body: Record<string, unknown>) => ({
    linked: true,
    user_id: body.user_id,
    account_id: body.account_id,
    warnings: [],
    operation_status: "completed",
    idempotency_key: body.idempotency_key,
    replayed: false,
  }));
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("MyCashback contested, page 14 (#4197, slice 1)", () => {
  it("1A MyCashback contested: the header, two frames from the server's totals, and the accounts largest balance first, cut to 2 decimals", () => {
    answer({ data: BOARD_LIST });
    renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "MyCashback contested" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Accounts with no owner")).toBeInTheDocument();
    expect(screen.getByText("Money in them")).toBeInTheDocument();
    expect(screen.getByText("1,855.99")).toBeInTheDocument();
    expect(screen.getByText("5 accounts")).toBeInTheDocument();
    expect(screen.getByText("Largest balance first.")).toBeInTheDocument();
    expect(
      screen
        .getAllByRole("button", { name: /^See who claims it, account / })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "See who claims it, account 4410023187",
      "See who claims it, account 4410025512",
      "See who claims it, account 4410023902",
      "See who claims it, account 665f0c0ffee0000000000a03",
      "See who claims it, account 4410024410",
    ]);
    const first = rowOf("4410023187");
    expect(within(first).getByText("1,250.50 THB")).toBeInTheDocument();
    expect(within(first).getByText("***5678")).toBeInTheDocument();
    expect(within(first).getByText("s***@example.com")).toBeInTheDocument();
    expect(
      within(first).getByRole("button", { name: "Copy account 4410023187" }),
    ).toBeInTheDocument();
    expect(
      within(rowOf("665f0c0ffee0000000000a03")).getByText("3.12 THB"),
    ).toBeInTheDocument();
    expect(
      within(rowOf("665f0c0ffee0000000000a03")).getAllByText(EMPTY_VALUE),
    ).toHaveLength(2);
    expect(
      within(rowOf("4410024410")).getByText("0.37 THB"),
    ).toBeInTheDocument();
  });

  it("1A past the cut: more than 200 matches says so, and the frames count every match, never the rows added up", () => {
    answer({
      data: {
        rows: [strandedRow()],
        total: 245,
        truncated: true,
        total_thb: "16843.599",
      },
    });
    renderPage();
    expect(screen.getByText("245")).toBeInTheDocument();
    expect(screen.getByText("16,843.59")).toBeInTheDocument();
    expect(screen.getByText("1 of 245 accounts")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Largest balance first. More than 200 accounts match, so only the first 200 by account ID are listed. The frames count all 245.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("1,250.50")).not.toBeInTheDocument();
  });

  it("1B Who owns it: the account, then each member who could own it side by side, with Link for the members the server allows", async () => {
    const user = userEvent.setup();
    answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await openAccount(user, "4410023187");
    const heading = await within(dialog).findByRole("heading", {
      name: "The account",
    });
    const account = heading.closest("section");
    if (!(account instanceof HTMLElement)) throw new Error("no account facts");
    expect(within(account).getByText(A01)).toBeInTheDocument();
    expect(
      within(account).getByRole("button", {
        name: "Copy MyCashback account ID",
      }),
    ).toBeInTheDocument();
    expect(within(account).getByText("4410023187")).toBeInTheDocument();
    expect(within(account).getByText("***5678")).toBeInTheDocument();
    expect(within(account).getByText("s***@example.com")).toBeInTheDocument();
    expect(within(account).getByText("1,250.50 THB")).toBeInTheDocument();
    expect(
      within(account).getByText("Waiting on the server"),
    ).toBeInTheDocument();
    expect(
      within(account)
        .getByText("dd/mm/yyyy · hh:mm")
        .closest('[aria-hidden="true"]'),
    ).not.toBeNull();
    expect(
      within(dialog).getByRole("heading", { name: "Members who could own it" }),
    ).toBeInTheDocument();
    await waitFor(() => expect(linkButton(dialog, B1)).toBeEnabled());
    expect(linkButton(dialog, B2)).toBeEnabled();
    const card = cardOf(dialog, B1);
    expect(within(card).getByText(B1)).toBeInTheDocument();
    expect(
      within(card).getByRole("button", { name: "Copy user ID" }),
    ).toBeInTheDocument();
    expect(within(card).getByText("Same phone or email")).toBeInTheDocument();
    expect(within(card).getByText("Yes")).toBeInTheDocument();
    expect(
      within(card).getByText("Paid from this account"),
    ).toBeInTheDocument();
    expect(within(card).getByText("None")).toBeInTheDocument();
    expect(within(card).getByText("14/03/2025 · 09:30")).toBeInTheDocument();
    expect(within(card).getByText("Active")).toBeInTheDocument();
    expect(h.preview).toHaveBeenCalledWith({ account_id: A01 });
    expect(h.preview).toHaveBeenCalledWith({ account_id: A01, user_id: B1 });
    expect(h.preview).toHaveBeenCalledWith({ account_id: A01, user_id: B2 });
  });

  it("1C Confirm link: the balance, who gets it and the server's warning; Link account stays off until the reason and the tick", async () => {
    const user = userEvent.setup();
    answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await openAccount(user, "4410023187");
    await openConfirm(user, dialog, B1);
    expect(within(dialog).getByText("1,250.50 THB")).toBeInTheDocument();
    expect(within(dialog).getByText(B1)).toBeInTheDocument();
    expect(
      within(dialog).getByText(warningsOf(A01, B1)[0] ?? "missing warning"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        `Member ${B1} gets this account's balance of 1,250.50 THB. They can then withdraw it; the other members cannot.`,
      ),
    ).toBeInTheDocument();
    const action = within(dialog).getByRole("button", { name: "Link account" });
    const tick = within(dialog).getByRole("checkbox", {
      name: "I checked who owns this account",
    });
    const reason = within(dialog).getByRole("textbox", { name: "Reason" });
    expect(action).toBeDisabled();
    expect(tick).toBeDisabled();
    await user.type(reason, "Too short");
    expect(tick).toBeDisabled();
    await user.type(reason, " for the log");
    expect(action).toBeDisabled();
    await user.click(tick);
    expect(action).toBeEnabled();
    expect(
      within(dialog).getByRole("button", { name: "Back to the members" }),
    ).toBeEnabled();
    expect(h.link).not.toHaveBeenCalled();
  });

  it("1D Cannot link: a member the server refuses has Link off with the server's words; the member it allows keeps Link", async () => {
    const user = userEvent.setup();
    answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await openAccount(user, "4410023902");
    await waitFor(() => expect(linkButton(dialog, B4)).toBeEnabled());
    expect(linkButton(dialog, B3)).toBeDisabled();
    expect(linkButton(dialog, B3)).toHaveAccessibleDescription(
      refusalOf(A02, B3),
    );
    expect(
      within(cardOf(dialog, B3)).getByText(refusalOf(A02, B3)),
    ).toBeInTheDocument();
    expect(
      within(cardOf(dialog, B4)).getByText("2 withdrawals · 120.50 THB"),
    ).toBeInTheDocument();
  });

  it("1E Loading: the frames and the list draw as grey blocks while the list loads", () => {
    answer({ isPending: true });
    renderPage();
    expect(screen.getByText("Loading account counts")).toBeInTheDocument();
    expect(screen.getByText("Loading MyCashback accounts")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("1F Nothing waiting: no account with a balance waits for an owner", () => {
    answer({ data: { rows: [], total: 0, truncated: false, total_thb: "0" } });
    renderPage();
    expect(screen.getByText("Nothing waiting")).toBeInTheDocument();
    expect(
      screen.getByText(
        "No MyCashback account with a balance is waiting for an owner.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Accounts with no owner"),
    ).not.toBeInTheDocument();
  });

  it("1G Could not load: the server's words and Try again", async () => {
    const user = userEvent.setup();
    const refetch = answer({
      isError: true,
      error: refusal(500, "Internal server error"),
    });
    renderPage();
    const alert = screen.getByRole("alert");
    expect(
      within(alert).getByText("Could not load MyCashback accounts"),
    ).toBeInTheDocument();
    expect(
      within(alert).getByText("Internal server error"),
    ).toBeInTheDocument();
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("a viewer, the Accountant and a country admin see the server's refusal on a loaded page, and get no See who claims it or Link even when the list answers", () => {
    const cases = [
      {
        apiRole: "viewer",
        isHq: true,
        perms: [] as string[],
        words: FORBIDDEN,
      },
      {
        apiRole: "accountant",
        isHq: true,
        perms: ["withdraw:approve", "withdraw:manage"],
        words: FORBIDDEN,
      },
      { apiRole: "approver", isHq: false, perms: [], words: HQ_ONLY },
    ];
    for (const role of cases) {
      h.apiRole = role.apiRole;
      h.isHq = role.isHq;
      h.perms = new Set(role.perms);
      answer({ isError: true, error: refusal(403, role.words) });
      renderPage();
      expect(
        screen.getByRole("heading", { level: 1, name: "MyCashback contested" }),
      ).toBeInTheDocument();
      expect(screen.getByText(role.words)).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      cleanup();
      answer({ data: BOARD_LIST });
      renderPage();
      expect(
        screen.getByRole("table", { name: "MyCashback accounts" }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /^See who claims/ }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /^Link/ }),
      ).not.toBeInTheDocument();
      expect(screen.getByText(NOT_ALLOWED)).toBeInTheDocument();
      cleanup();
    }
  });

  it("only a head-office admin with withdrawal approval gets See who claims it: Super Admin, Admin and a custom role holding withdraw:approve", () => {
    const cases = [
      { apiRole: "superadmin", perms: [] as string[], shown: 5 },
      { apiRole: "approver", perms: [], shown: 5 },
      { apiRole: "ops-lead", perms: ["withdraw:approve"], shown: 5 },
      { apiRole: "ops-lead", perms: ["withdraw:manage"], shown: 0 },
      { apiRole: "support", perms: ["withdraw:approve"], shown: 0 },
    ];
    for (const role of cases) {
      h.apiRole = role.apiRole;
      h.isHq = true;
      h.perms = new Set(role.perms);
      answer({ data: BOARD_LIST });
      renderPage();
      expect(
        screen.queryAllByRole("button", {
          name: /^See who claims it, account /,
        }),
      ).toHaveLength(role.shown);
      cleanup();
    }
  });

  it("with the linking switch off on the server, every Link is grey with the reason and no member is previewed", async () => {
    const user = userEvent.setup();
    linkSwitch("off");
    answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await openAccount(user, "4410023187");
    await within(dialog).findByRole("heading", {
      name: "Members who could own it",
    });
    for (const userId of [B1, B2]) {
      expect(linkButton(dialog, userId)).toBeDisabled();
      expect(linkButton(dialog, userId)).toHaveAccessibleDescription(OFF);
    }
    expect(h.preview).toHaveBeenCalledTimes(1);
    expect(h.preview).toHaveBeenCalledWith({ account_id: A01 });
  });

  it("when the switch read fails, the preview's own apply_enabled decides, and false greys every Link with the reason", async () => {
    const user = userEvent.setup();
    linkSwitch("unreadable");
    h.preview.mockImplementation(
      (params: { account_id: string; user_id?: string }) =>
        Promise.resolve(
          params.user_id
            ? memberPreview(params.account_id, params.user_id, false)
            : claimantsPreview(params.account_id, false),
        ),
    );
    answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await openAccount(user, "4410023187");
    await within(dialog).findByRole("heading", {
      name: "Members who could own it",
    });
    for (const userId of [B1, B2]) {
      expect(linkButton(dialog, userId)).toBeDisabled();
      expect(linkButton(dialog, userId)).toHaveAccessibleDescription(OFF);
    }
  });

  it("Link waits while the switch is being read, and while a member is still being checked", async () => {
    const user = userEvent.setup();
    linkSwitch("reading");
    answer({ data: BOARD_LIST });
    renderPage();
    const reading = await openAccount(user, "4410023187");
    await within(reading).findByRole("heading", {
      name: "Members who could own it",
    });
    expect(linkButton(reading, B1)).toBeDisabled();
    expect(linkButton(reading, B1)).toHaveAccessibleDescription(
      "Checking the linking switch",
    );
    cleanup();
    linkSwitch("on");
    h.preview.mockImplementation(
      (params: { account_id: string; user_id?: string }) =>
        params.user_id ? new Promise(() => {}) : previewAnswer(params),
    );
    answer({ data: BOARD_LIST });
    renderPage();
    const checking = await openAccount(user, "4410023187");
    await within(checking).findByRole("heading", {
      name: "Members who could own it",
    });
    expect(linkButton(checking, B1)).toBeDisabled();
    expect(linkButton(checking, B1)).toHaveAccessibleDescription(
      "Checking this member",
    );
  });

  it("Link sends the reason and the tick once, for exactly the member and preview on screen, and shows done only after the server's success", async () => {
    const user = userEvent.setup();
    const answerLink = deferred<Record<string, unknown>>();
    h.link.mockReturnValue(answerLink.promise);
    const refetch = answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await openAccount(user, "4410023187");
    await openConfirm(user, dialog, B2);
    await confirmWith(user, dialog);
    await waitFor(() => expect(h.link).toHaveBeenCalledTimes(1));
    expect(sentBodies()[0]).toEqual({
      account_id: A01,
      user_id: B2,
      reason: REASON,
      confirm: true,
      preview_token: "tok-a01-b2-aaaaaaaaaaaa",
      idempotency_key: expect.any(String),
    });
    expect(screen.queryByText(/^You linked account/)).not.toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Who owns this account" }),
    ).toBeInTheDocument();
    await act(async () => {
      answerLink.resolve({
        linked: true,
        user_id: B2,
        account_id: A01,
        warnings: [],
        operation_status: "completed",
        idempotency_key: "key-0001-aaaaaaaaaaaa",
        replayed: false,
      });
    });
    expect(
      await screen.findByText(
        `You linked account 4410023187 to member ${B2}. Saved in Platform activity.`,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Who owns this account" }),
    ).not.toBeInTheDocument();
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("two presses of Link account before the page re-renders send one request", async () => {
    const user = userEvent.setup();
    answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await openAccount(user, "4410023187");
    await openConfirm(user, dialog, B1);
    await user.type(
      within(dialog).getByRole("textbox", { name: "Reason" }),
      REASON,
    );
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: "I checked who owns this account",
      }),
    );
    const action = within(dialog).getByRole("button", { name: "Link account" });
    // One act: both clicks land before React re-renders the button as off.
    act(() => {
      fireEvent.click(action);
      fireEvent.click(action);
    });
    expect(
      await screen.findByText(
        `You linked account 4410023187 to member ${B1}. Saved in Platform activity.`,
      ),
    ).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(h.link).toHaveBeenCalledTimes(1);
  });

  it("a refusal closes the question and keeps the server's words, then the members are previewed again: a 200 refusal and a 409 stale preview", async () => {
    const user = userEvent.setup();
    h.link
      .mockResolvedValueOnce({
        linked: false,
        refusal: "user_gained_link",
        operation_status: "refused",
        idempotency_key: "key-0001-aaaaaaaaaaaa",
        replayed: false,
      })
      .mockRejectedValueOnce(
        refusal(
          409,
          "This record changed after you previewed it. Nothing was written. Preview it again.",
          "PREVIEW_STALE",
        ),
      );
    const refetch = answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await openAccount(user, "4410023187");
    await openConfirm(user, dialog, B1);
    await confirmWith(user, dialog);
    expect(
      await within(dialog).findByText(
        "Not linked: This member got a MyCashback link while you were deciding. Nothing was written.",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("heading", { name: "Confirm link" }),
    ).not.toBeInTheDocument();
    expect(refetch).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(previewsFor(B1)).toHaveLength(2));
    await openConfirm(user, dialog, B1);
    await confirmWith(user, dialog);
    expect(
      await within(dialog).findByText(
        "This record changed after you previewed it. Nothing was written. Preview it again.",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("heading", { name: "Confirm link" }),
    ).not.toBeInTheDocument();
    expect(sentBodies()[1]?.idempotency_key).not.toBe(
      sentBodies()[0]?.idempotency_key,
    );
    expect(screen.queryByText(/^You linked account/)).not.toBeInTheDocument();
  });

  it("with no answer from the server, the retry sends the same request id and preview, so the server replays rather than links twice", async () => {
    const user = userEvent.setup();
    h.link.mockRejectedValueOnce(
      new Error(
        "Couldn't reach the server. Check your connection and try again.",
      ),
    );
    answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await openAccount(user, "4410023187");
    await openConfirm(user, dialog, B1);
    await confirmWith(user, dialog);
    expect(
      await within(dialog).findByText(
        "Couldn't reach the server. Check your connection and try again.",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("heading", { name: "Confirm link" }),
    ).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: "I checked who owns this account",
      }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Link account" }),
    );
    expect(
      await screen.findByText(
        `You linked account 4410023187 to member ${B1}. Saved in Platform activity.`,
      ),
    ).toBeInTheDocument();
    const [first, second] = sentBodies();
    expect(second).toEqual(first);
  });

  it("a full phone or email from the server is still shown masked", () => {
    answer({
      data: {
        rows: [
          strandedRow({ phone: "+66800000001", email: "member1@example.test" }),
        ],
        total: 1,
        truncated: false,
        total_thb: "1250.5",
      },
    });
    renderPage();
    expect(screen.getByText("***0001")).toBeInTheDocument();
    expect(screen.getByText("m***@example.test")).toBeInTheDocument();
    expect(screen.queryByText("+66800000001")).not.toBeInTheDocument();
    expect(screen.queryByText("member1@example.test")).not.toBeInTheDocument();
  });

  it("Escape closes the pop-up and gives focus back to See who claims it; every control in it has a name", async () => {
    const user = userEvent.setup();
    answer({ data: BOARD_LIST });
    renderPage();
    const opener = screen.getByRole("button", {
      name: "See who claims it, account 4410023187",
    });
    await user.click(opener);
    const dialog = screen.getByRole("dialog", {
      name: "Who owns this account",
    });
    await waitFor(() => expect(linkButton(dialog, B1)).toBeEnabled());
    for (const button of within(dialog).getAllByRole("button")) {
      expect(button).toHaveAccessibleName();
    }
    await openConfirm(user, dialog, B1);
    for (const button of within(dialog).getAllByRole("button")) {
      expect(button).toHaveAccessibleName();
    }
    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("dialog", { name: "Who owns this account" }),
    ).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it("each control's accessible name contains the words it shows (WCAG 2.5.3, label in name)", async () => {
    const user = userEvent.setup();
    answer({ data: BOARD_LIST });
    renderPage();
    const see = screen.getAllByRole("button", {
      name: /^See who claims it, account /,
    });
    expect(see).toHaveLength(5);
    for (const button of see) expectLabelInName(button);
    const dialog = await openAccount(user, "4410023187");
    await waitFor(() => expect(linkButton(dialog, B1)).toBeEnabled());
    const links = within(dialog).getAllByRole("button", {
      name: /^Link to this member, /,
    });
    expect(links).toHaveLength(2);
    for (const button of links) expectLabelInName(button);
  });

  it("a member the server cannot find reads Not found, never Active, and has Link off with the server's words", async () => {
    const user = userEvent.setup();
    h.preview.mockImplementation(
      (params: { account_id: string; user_id?: string }) => {
        if (params.user_id === B2) {
          return Promise.reject(refusal(404, "That user does not exist."));
        }
        if (params.user_id) return previewAnswer(params);
        const base = claimantsPreview(params.account_id);
        return Promise.resolve({
          ...base,
          summary: {
            ...base.summary,
            claimants: base.summary.claimants.map((member) =>
              member.user_id === B2 ? { ...member, exists: false } : member,
            ),
          },
        });
      },
    );
    answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await openAccount(user, "4410023187");
    await waitFor(() =>
      expect(linkButton(dialog, B2)).toHaveAccessibleDescription(
        "That user does not exist.",
      ),
    );
    expect(linkButton(dialog, B2)).toBeDisabled();
    const card = cardOf(dialog, B2);
    expect(within(card).getByText("Not found")).toBeInTheDocument();
    expect(within(card).queryByText("Active")).not.toBeInTheDocument();
    expect(within(cardOf(dialog, B1)).getByText("Active")).toBeInTheDocument();
  });

  it("the pop-up keeps Tab and Shift+Tab inside it and wraps at both ends, even from the step heading", async () => {
    const user = userEvent.setup();
    answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await openAccount(user, "4410023187");
    const heading = await openConfirm(user, dialog, B1);
    expect(heading).toHaveFocus();
    const close = within(dialog).getByRole("button", { name: "Close" });
    const copy = within(dialog).getByRole("button", { name: "Copy user ID" });
    const back = within(dialog).getByRole("button", {
      name: "Back to the members",
    });
    await user.tab({ shift: true });
    expect(close).toHaveFocus();
    await user.tab();
    expect(copy).toHaveFocus();
    await user.tab({ shift: true });
    expect(close).toHaveFocus();
    await user.tab({ shift: true });
    expect(back).toHaveFocus();
  });

  it("a focus move behind the pop-up (Cmd/Ctrl+K to the top bar's search, a script) comes back to the control that had it (#5309 item 1, #5210)", async () => {
    const user = userEvent.setup();
    answer({ data: BOARD_LIST });
    // The frame's top bar sits outside the page, so the page's inert never reaches it.
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <input type="search" aria-label="Search the admin" />
        <ContestedPage />
      </QueryClientProvider>,
    );
    const dialog = await openAccount(user, "4410023187");
    await openConfirm(user, dialog, B1);
    const reason = within(dialog).getByRole("textbox", { name: "Reason" });
    await user.type(reason, "Checked");
    screen.getByRole("searchbox", { name: "Search the admin" }).focus();
    expect(reason).toHaveFocus();
  });

  it("while Link runs, focus stays on the pop-up, and Escape, Close and Back do nothing", async () => {
    const user = userEvent.setup();
    const answerLink = deferred<Record<string, unknown>>();
    h.link.mockReturnValue(answerLink.promise);
    answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await openAccount(user, "4410023187");
    await openConfirm(user, dialog, B1);
    await confirmWith(user, dialog);
    await waitFor(() => expect(h.link).toHaveBeenCalledTimes(1));
    expect(dialog).toHaveFocus();
    await user.tab();
    expect(dialog).toHaveFocus();
    await user.tab({ shift: true });
    expect(dialog).toHaveFocus();
    expect(
      within(dialog).getByRole("button", { name: "Close" }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "Back to the members" }),
    ).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("dialog", { name: "Who owns this account" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("heading", { name: "Confirm link" }),
    ).toBeInTheDocument();
    await act(async () => {
      answerLink.resolve({
        linked: true,
        user_id: B1,
        account_id: A01,
        warnings: [],
        operation_status: "completed",
        idempotency_key: "key-0001-aaaaaaaaaaaa",
        replayed: false,
      });
    });
    expect(
      await screen.findByText(
        `You linked account 4410023187 to member ${B1}. Saved in Platform activity.`,
      ),
    ).toBeInTheDocument();
  });

  it("while the pop-up is open the page behind it is inert, and no other account can replace it", async () => {
    const user = userEvent.setup();
    answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await openAccount(user, "4410023187");
    const other = screen.getByRole("button", {
      name: "See who claims it, account 4410025512",
    });
    expect(other.closest("[inert]")).not.toBeNull();
    fireEvent.click(other);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByText("Account 4410023187")).toBeInTheDocument();
    expect(screen.queryByText("Account 4410025512")).not.toBeInTheDocument();
    expect(h.preview).not.toHaveBeenCalledWith({
      account_id: "665f0c0ffee0000000000a05",
    });
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(other.closest("[inert]")).toBeNull();
  });

  it("after Link ends with no answer, Back to the members previews every member again before Link is offered, and the old token is not sent again", async () => {
    const user = userEvent.setup();
    const reads = new Map<string, number>();
    const fresh = deferred<unknown>();
    h.preview.mockImplementation(
      (params: { account_id: string; user_id?: string }) => {
        if (!params.user_id) return previewAnswer(params);
        const read = (reads.get(params.user_id) ?? 0) + 1;
        reads.set(params.user_id, read);
        if (read > 1 && params.user_id === B1) return fresh.promise;
        return previewAnswer(params);
      },
    );
    h.link.mockRejectedValueOnce(
      new Error(
        "Couldn't reach the server. Check your connection and try again.",
      ),
    );
    answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await openAccount(user, "4410023187");
    await openConfirm(user, dialog, B1);
    await confirmWith(user, dialog);
    expect(
      await within(dialog).findByText(
        "Couldn't reach the server. Check your connection and try again.",
      ),
    ).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "Back to the members" }),
    );
    await waitFor(() => expect(previewsFor(B1)).toHaveLength(2));
    expect(linkButton(dialog, B1)).toBeDisabled();
    expect(linkButton(dialog, B1)).toHaveAccessibleDescription(
      "Checking this member",
    );
    await act(async () => {
      fresh.resolve({
        ...memberPreview(A01, B1),
        preview_token: "tok-fresh-b1-aaaaaaaaaaaa",
      });
    });
    await openConfirm(user, dialog, B1);
    await confirmWith(user, dialog);
    expect(
      await screen.findByText(
        `You linked account 4410023187 to member ${B1}. Saved in Platform activity.`,
      ),
    ).toBeInTheDocument();
    expect(sentBodies()).toHaveLength(2);
    const [lost, renewed] = sentBodies();
    expect(lost?.preview_token).toBe("tok-a01-b1-aaaaaaaaaaaa");
    expect(renewed?.preview_token).toBe("tok-fresh-b1-aaaaaaaaaaaa");
    expect(renewed?.idempotency_key).not.toBe(lost?.idempotency_key);
  });

  it("a full phone or email given to the pop-up is still shown masked there", async () => {
    const user = userEvent.setup();
    h.preview.mockImplementation(
      (params: { account_id: string; user_id?: string }) => {
        if (params.user_id) return previewAnswer(params);
        const base = claimantsPreview(params.account_id);
        return Promise.resolve({
          ...base,
          summary: {
            ...base.summary,
            account: {
              ...base.summary.account,
              phone: "+66800000001",
              email: "member1@example.test",
            },
            claimants: base.summary.claimants.map((member) =>
              member.user_id === B1
                ? {
                    ...member,
                    mobile: "+66800000002",
                    email: "owner2@example.org",
                  }
                : member,
            ),
          },
        });
      },
    );
    answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await openAccount(user, "4410023187");
    const heading = await within(dialog).findByRole("heading", {
      name: "The account",
    });
    const account = heading.closest("section");
    if (!(account instanceof HTMLElement)) throw new Error("no account facts");
    expect(within(account).getByText("***0001")).toBeInTheDocument();
    expect(within(account).getByText("m***@example.test")).toBeInTheDocument();
    const card = cardOf(dialog, B1);
    expect(within(card).getByText("***0002")).toBeInTheDocument();
    expect(within(card).getByText("o***@example.org")).toBeInTheDocument();
    for (const full of [
      "+66800000001",
      "member1@example.test",
      "+66800000002",
      "owner2@example.org",
    ]) {
      expect(within(dialog).queryByText(full)).not.toBeInTheDocument();
    }
  });
});

describe("MyCashback contested, after Link gets no answer (#5309)", () => {
  const NO_ANSWER =
    "Couldn't reach the server. Check your connection and try again.";

  /** Opens 4410023187, pins B1 and sends Link, which gets no answer. */
  async function loseTheAnswer(user: User) {
    h.link.mockRejectedValueOnce(new Error(NO_ANSWER));
    const dialog = await openAccount(user, "4410023187");
    await openConfirm(user, dialog, B1);
    await confirmWith(user, dialog);
    expect(await within(dialog).findByText(NO_ANSWER)).toBeInTheDocument();
    return dialog;
  }

  it("Back to the members reads the page list again once, so a Link that landed is not left on it, and Close then reads nothing more", async () => {
    const user = userEvent.setup();
    const refetch = answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await loseTheAnswer(user);
    expect(refetch).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole("button", { name: "Back to the members" }),
    );
    expect(refetch).toHaveBeenCalledTimes(1);
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(
      screen.queryByRole("dialog", { name: "Who owns this account" }),
    ).not.toBeInTheDocument();
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("Close straight from the confirm step reads the page list again once, and focus goes back to See who claims it", async () => {
    const user = userEvent.setup();
    const refetch = answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await loseTheAnswer(user);
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(
      screen.queryByRole("dialog", { name: "Who owns this account" }),
    ).not.toBeInTheDocument();
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", {
        name: "See who claims it, account 4410023187",
      }),
    ).toHaveFocus();
  });

  it("Escape straight from the confirm step reads the page list again once", async () => {
    const user = userEvent.setup();
    const refetch = answer({ data: BOARD_LIST });
    renderPage();
    await loseTheAnswer(user);
    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("dialog", { name: "Who owns this account" }),
    ).not.toBeInTheDocument();
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("Back to the members reads who claims the account again, the preview with no member", async () => {
    const user = userEvent.setup();
    answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await loseTheAnswer(user);
    expect(claimantReads()).toHaveLength(1);
    await user.click(
      within(dialog).getByRole("button", { name: "Back to the members" }),
    );
    await waitFor(() => expect(claimantReads()).toHaveLength(2));
    expect(claimantReads()[1]).toEqual([{ account_id: A01 }]);
  });

  it("Close from the confirm step with nothing sent does not read the page list again", async () => {
    const user = userEvent.setup();
    const refetch = answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await openAccount(user, "4410023187");
    await openConfirm(user, dialog, B1);
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(
      screen.queryByRole("dialog", { name: "Who owns this account" }),
    ).not.toBeInTheDocument();
    expect(refetch).not.toHaveBeenCalled();
  });
});

describe("MyCashback contested: stacked cards below 768px (#5707 S12)", () => {
  afterEach(unstubPhoneWidth);

  it("at 390px > each account is a card headed by its account, largest balance first, with phone, email and balance as its facts, and See who claims it in its action group, and no table", async () => {
    stubPhoneWidth(390);
    answer({ data: BOARD_LIST });
    const { container } = renderPage();
    await screen.findByRole("list", { name: "MyCashback accounts" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(cardHeadings(container, "MyCashback accounts")).toEqual([
      "MyCashback account 4410023187",
      "MyCashback account 4410025512",
      "MyCashback account 4410023902",
      "MyCashback account 665f0c0ffee0000000000a03",
      "MyCashback account 4410024410",
    ]);
    const card = cardParts(
      cardNamed(
        container,
        "MyCashback accounts",
        "MyCashback account 4410023187",
      ),
    );
    // Under the "Accounts" h2.
    expect(card.level).toBe(3);
    expect(card.status).toBeNull();
    expect(card.facts).toEqual(["Phone", "Email", "Balance"]);
    expect(card.fact("Balance").textContent).toBe("1,250.50 THB");
    expect(card.fact("Phone").textContent).toBe("***5678");
    // The account ID with its Copy button sits under More details.
    expect(card.more).toEqual(["Account"]);
    expect(
      card.action("See who claims it, account 4410023187"),
    ).toBeInTheDocument();
  });

  it("at 390px > the card's See who claims it opens the pop-up for that account", async () => {
    stubPhoneWidth(390);
    answer({ data: BOARD_LIST });
    const user = userEvent.setup();
    const { container } = renderPage();
    await screen.findByRole("list", { name: "MyCashback accounts" });
    const card = cardParts(
      cardNamed(
        container,
        "MyCashback accounts",
        "MyCashback account 4410025512",
      ),
    );
    await user.click(card.action("See who claims it, account 4410025512"));
    expect(
      await screen.findByRole("dialog", { name: "Who owns this account" }),
    ).toBeInTheDocument();
    expect(claimantReads()).toHaveLength(1);
  });

  it("at 390px > an admin who may not link sees the same cards with no action group", async () => {
    stubPhoneWidth(390);
    h.apiRole = "support";
    answer({ data: BOARD_LIST });
    const { container } = renderPage();
    const list = await screen.findByRole("list", {
      name: "MyCashback accounts",
    });
    expect(within(list).getAllByRole("listitem")).toHaveLength(5);
    expect(
      within(list).queryByRole("button", { name: /^See who claims it/ }),
    ).toBeNull();
    const card = cardParts(
      cardNamed(
        container,
        "MyCashback accounts",
        "MyCashback account 4410023187",
      ),
    );
    expect(card.facts).toEqual(["Phone", "Email", "Balance"]);
    expect(card.actions).toBeNull();
  });

  it("at 390px > two accounts with one buyer ID get headings no other card has", async () => {
    stubPhoneWidth(390);
    const [first, second] = BOARD_LIST.rows;
    answer({
      data: {
        ...BOARD_LIST,
        rows: [first!, { ...second!, buyer_id: first!.buyer_id }],
        total: 2,
      },
    });
    const { container } = renderPage();
    await screen.findByRole("list", { name: "MyCashback accounts" });
    expect(cardHeadings(container, "MyCashback accounts")).toEqual([
      `MyCashback account 4410023187, ID ${first!.account_id}`,
      `MyCashback account 4410023187, ID ${second!.account_id}`,
    ]);
  });

  it("at 1280px > the table, not cards", async () => {
    stubPhoneWidth(1280);
    answer({ data: BOARD_LIST });
    renderPage();
    expect(
      await screen.findByRole("table", { name: "MyCashback accounts" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("list", { name: "MyCashback accounts" }),
    ).toBeNull();
  });
});

// The list is paged on the page: Show must change how many rows are drawn
// (#5812 review r3, L5).
describe("MyCashback contested: the kit pager (#5812 review r3, L5)", () => {
  it("Show on page 1, where the list opens, draws as many accounts as picked", async () => {
    const rows = Array.from({ length: 30 }, (_, index) =>
      strandedRow({
        account_id: `66000000000000000000${String(index).padStart(4, "0")}`,
        buyer_id: `55${String(index).padStart(8, "0")}`,
        balance_thb: String(100 + index),
      }),
    );
    answer({
      data: { rows, total: 30, truncated: false, total_thb: "3435" },
    });
    renderPage();
    const accounts = () =>
      screen.getAllByRole("button", { name: /^See who claims it, account / });
    expect(accounts()).toHaveLength(25);
    expect(pagerRange(pagerNav("MyCashback accounts pages"))).toBe(
      "Showing 1 to 25 of 30 results",
    );
    chooseShow(pagerNav("MyCashback accounts pages"), 10);
    await waitFor(() => expect(accounts()).toHaveLength(10));
    expect(pagerRange(pagerNav("MyCashback accounts pages"))).toBe(
      "Showing 1 to 10 of 30 results",
    );
  });
});

/**
 * The queue's page, Show size and open account live in the address (#5707
 * S13). Search words stay in the page: a search is a logged personal-data
 * read and is never written to the address.
 */
describe("MyCashback contested keeps its view in the address (#5707)", () => {
  /** Thirty accounts, larger balance later, so page 2 is a real slice. */
  function thirty() {
    const rows = Array.from({ length: 30 }, (_, index) =>
      strandedRow({
        account_id: `66000000000000000000${String(index).padStart(4, "0")}`,
        buyer_id: `55${String(index).padStart(8, "0")}`,
        balance_thb: String(100 + index),
      }),
    );
    return { rows, total: 30, truncated: false, total_thb: "3435" };
  }

  /** Largest balance first: index 29 is row 1, so index 19 is the first of page 2 at Show 10. */
  const pageTwoId = "660000000000000000000019";

  it("a deep link restores the page, the size and the open account", () => {
    startAt(`${PATH}?page=2&size=10&open=${pageTwoId}&kept=1`);
    answer({ data: thirty() });
    renderPage();
    const nav = pagerNav("MyCashback accounts pages");
    expect(within(nav).getByLabelText("Show")).toHaveValue("10");
    expect(pagerRange(nav)).toBe("Showing 11 to 20 of 30 results");
    expect(
      screen.getByRole("dialog", { name: "Who owns this account" }),
    ).toBeInTheDocument();
    expect(address()).toBe(`${PATH}?page=2&size=10&open=${pageTwoId}&kept=1`);
  });

  it("See who claims it adds one entry, and Back closes it and keeps the page", () => {
    answer({ data: thirty() });
    renderPage();
    const before = window.history.length;
    fireEvent.click(
      within(pagerNav("MyCashback accounts pages")).getByRole("button", {
        name: "Next",
      }),
    );
    expect(address()).toBe(`${PATH}?page=2`);
    expect(window.history.length).toBe(before);
    fireEvent.click(
      screen.getAllByRole("button", {
        name: /^See who claims it, account /,
      })[0]!,
    );
    expect(address()).toBe(`${PATH}?page=2&open=660000000000000000000004`);
    expect(window.history.length).toBe(before + 1);
    expect(
      screen.getByRole("dialog", { name: "Who owns this account" }),
    ).toBeInTheDocument();
    act(() => window.history.back());
    expect(address()).toBe(`${PATH}?page=2`);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Next and Show rewrite this entry, Show 25 is omitted, and Show 50 survives a remount", () => {
    answer({ data: thirty() });
    renderPage();
    const before = window.history.length;
    fireEvent.click(
      within(pagerNav("MyCashback accounts pages")).getByRole("button", {
        name: "Next",
      }),
    );
    expect(address()).toBe(`${PATH}?page=2`);
    chooseShow(pagerNav("MyCashback accounts pages"), 50);
    expect(address()).toBe(`${PATH}?size=50`);
    chooseShow(pagerNav("MyCashback accounts pages"), 25);
    expect(address()).toBe(PATH);
    expect(window.history.length).toBe(before);
    chooseShow(pagerNav("MyCashback accounts pages"), 50);
    expect(address()).toBe(`${PATH}?size=50`);
    cleanup();
    renderPage();
    expect(
      within(pagerNav("MyCashback accounts pages")).getByLabelText("Show"),
    ).toHaveValue("50");
    expect(address()).toBe(`${PATH}?size=50`);
  });

  it("strips a bad open and keeps the page, the size and any other key", () => {
    startAt(
      `${PATH}?size=10&page=2&open=${encodeURIComponent("alice@example.com")}&search=4410023187&kept=1`,
    );
    answer({ data: thirty() });
    renderPage();
    expect(address()).toBe(`${PATH}?size=10&page=2&kept=1`);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pagerRange(pagerNav("MyCashback accounts pages"))).toBe(
      "Showing 11 to 20 of 30 results",
    );
  });

  it("keeps a well-formed open until the list answers, then drops one the rows do not have", () => {
    const missing = "665f0c0ffee0000000000999";
    startAt(`${PATH}?size=10&open=${missing}&kept=1`);
    answer({ isPending: true });
    const view = renderPage();
    expect(address()).toBe(`${PATH}?size=10&open=${missing}&kept=1`);
    expect(screen.queryByRole("dialog")).toBeNull();
    redraw(view, { data: BOARD_LIST });
    expect(address()).toBe(`${PATH}?size=10&kept=1`);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a page past the end steps back to the last page, keeping Show and any other key", () => {
    startAt(`${PATH}?page=9&size=10&kept=1`);
    answer({ data: thirty() });
    renderPage();
    expect(address()).toBe(`${PATH}?page=3&size=10&kept=1`);
    expect(pagerRange(pagerNav("MyCashback accounts pages"))).toBe(
      "Showing 21 to 30 of 30 results",
    );
  });

  it("a deep link to a page keeps its address while the list loads, then draws that page", () => {
    startAt(`${PATH}?page=3&size=10&kept=1`);
    answer({ isPending: true });
    const view = renderPage();
    // No rows yet means one page: the step back must wait for the answer.
    expect(address()).toBe(`${PATH}?page=3&size=10&kept=1`);
    redraw(view, { data: thirty() });
    expect(address()).toBe(`${PATH}?page=3&size=10&kept=1`);
    expect(pagerRange(pagerNav("MyCashback accounts pages"))).toBe(
      "Showing 21 to 30 of 30 results",
    );
  });

  /** The list as a re-read returns it once the account has been linked away. */
  const without = (accountId: string): AdminV2StrandedAccountsResponse => ({
    ...BOARD_LIST,
    rows: BOARD_LIST.rows.filter((row) => row.account_id !== accountId),
  });
  const popUp = () =>
    screen.getByRole("dialog", { name: "Who owns this account" });
  const REFUSED =
    "Not linked: This member got a MyCashback link while you were deciding. Nothing was written.";

  it.each([
    ["clicked", PATH],
    ["deep-linked", `${PATH}?open=${A01}`],
  ])(
    "a re-read that drops the account keeps its %s pop-up and the server's words",
    async (how, start) => {
      startAt(start);
      const user = userEvent.setup();
      h.link.mockResolvedValueOnce({
        linked: false,
        refusal: "user_gained_link",
        operation_status: "refused",
        idempotency_key: "key-0001-aaaaaaaaaaaa",
        replayed: false,
      });
      const refetch = answer({ data: BOARD_LIST });
      const view = renderPage();
      const dialog =
        how === "clicked" ? await openAccount(user, "4410023187") : popUp();
      await openConfirm(user, dialog, B1);
      await confirmWith(user, dialog);
      expect(await within(dialog).findByText(REFUSED)).toBeInTheDocument();
      expect(refetch).toHaveBeenCalledTimes(1);
      redraw(view, { data: without(A01) });
      expect(popUp()).toBeInTheDocument();
      expect(within(dialog).getByText(REFUSED)).toBeInTheDocument();
      expect(address()).toBe(`${PATH}?open=${A01}`);
    },
  );

  it("a row picked while the address is still landing stays open when the list drops it", async () => {
    lagAddress();
    answer({ data: BOARD_LIST });
    const view = renderPage();
    // fireEvent, not user.click: that would flush the router's lag first.
    fireEvent.click(
      screen.getByRole("button", {
        name: "See who claims it, account 4410023187",
      }),
    );
    expect(popUp()).toBeInTheDocument();
    redraw(view, { data: without(A01) });
    expect(popUp()).toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(popUp()).toBeInTheDocument();
    expect(address()).toBe(`${PATH}?open=${A01}`);
  });

  /** Opens the first account, sends Link (still running) and presses the browser's Back. */
  async function backWhileLinkRuns(user: User) {
    const answerLink = deferred<Record<string, unknown>>();
    h.link.mockReturnValue(answerLink.promise);
    const refetch = answer({ data: BOARD_LIST });
    renderPage();
    const dialog = await openAccount(user, "4410023187");
    await openConfirm(user, dialog, B1);
    await confirmWith(user, dialog);
    await waitFor(() => expect(h.link).toHaveBeenCalledTimes(1));
    act(() => window.history.back());
    expect(address()).toBe(PATH);
    expect(popUp()).toBeInTheDocument();
    return { answerLink, dialog, refetch };
  }

  it("Back while Link runs keeps the pop-up, and the answer still says what was linked and reads the list again", async () => {
    const { answerLink, refetch } = await backWhileLinkRuns(userEvent.setup());
    await act(async () => {
      answerLink.resolve({
        linked: true,
        user_id: B1,
        account_id: A01,
        warnings: [],
        operation_status: "completed",
        idempotency_key: "key-0001-aaaaaaaaaaaa",
        replayed: false,
      });
    });
    expect(
      await screen.findByText(
        `You linked account 4410023187 to member ${B1}. Saved in Platform activity.`,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("Back while Link runs, then a refusal: the pop-up keeps the server's words, and Close closes it for good", async () => {
    const user = userEvent.setup();
    const { answerLink, dialog } = await backWhileLinkRuns(user);
    await act(async () => {
      answerLink.resolve({
        linked: false,
        refusal: "user_gained_link",
        operation_status: "refused",
        idempotency_key: "key-0001-aaaaaaaaaaaa",
        replayed: false,
      });
    });
    expect(await within(dialog).findByText(REFUSED)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(address()).toBe(PATH);
  });

  it("a search stays out of the address, and never reaches history even for a moment", () => {
    answer({ data: BOARD_LIST });
    renderPage();
    // The page strips an inbound `search` in an effect, which would hide a
    // write of it, so the history writes themselves are read.
    const writes = [
      vi.spyOn(window.history, "replaceState"),
      vi.spyOn(window.history, "pushState"),
    ];
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search MyCashback accounts" }),
      { target: { value: "alice@example.com" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    const urls = writes.flatMap((spy) =>
      spy.mock.calls.map(([, , url]) => String(url)),
    );
    writes.forEach((spy) => spy.mockRestore());
    expect(urls.filter((url) => /search|alice/.test(url))).toEqual([]);
    expect(address()).toBe(PATH);
    expect(address()).not.toContain("alice");
  });
});
