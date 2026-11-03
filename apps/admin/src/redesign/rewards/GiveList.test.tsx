// @vitest-environment happy-dom
/**
 * Page 4, Rewards (#4373 slice 2a): the list of several rewards in one
 * confirmation, drawn while the server reports `reward_list` on, and its
 * money guards: one key per reward kept until the server proves its answer,
 * a refusal of the whole list keeping every key, a replayed reward shown as
 * done and not paid again, one request per press, and done only after a
 * proven answer and the re-read of Given rewards.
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

import { adminV2RewardPayAtMs } from "@gogocash/contracts";
import type {
  AdminV2MemberLookupHit,
  AdminV2RewardGiveRow,
} from "@gogocash/contracts";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

import RewardsPage from "./RewardsPage";
import {
  MEMBER_A,
  MEMBER_B,
  REWARDS_SUMMARY,
  historyRow,
  lookupHit,
} from "./rewardsFixtures";

const mocks = vi.hoisted(() => ({
  createConversionReward: vi.fn(),
  giveRewardList: vi.fn(),
  getRewardHistory: vi.fn(),
  getRewardGivers: vi.fn(),
  getRewardsSummary: vi.fn(),
  lookupMember: vi.fn(),
}));

const state = vi.hoisted(() => ({
  list: "on" as "on" | "off" | "error",
  schedule: "off" as "on" | "off",
  role: "super_admin",
  apiRole: "superadmin",
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: { user: { id: "admin-1", name: "admin.ad" } },
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    role: state.role,
    apiRole: state.apiRole,
    isHq: true,
  }),
}));

vi.mock("@/lib/api", () => ({
  default: { createConversionReward: mocks.createConversionReward },
}));

vi.mock("@/lib/api/adminV2RewardsApi", () => ({
  giveRewardList: mocks.giveRewardList,
}));

vi.mock("@/lib/api/featureStatusApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/featureStatusApi")>()),
  useFeatureStatus: () =>
    state.list === "error"
      ? { data: undefined, isPending: false, isError: true }
      : {
          data: [
            {
              key: "reward_list",
              label: "Give a list of rewards",
              enabled: state.list === "on",
              whenOff: "",
            },
            {
              key: "reward_schedule",
              label: "Pay a reward later",
              enabled: state.schedule === "on",
              whenOff: "",
            },
          ],
          isPending: false,
          isError: false,
        },
}));

vi.mock("@/lib/api/adminModulesApi", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/adminModulesApi")>();
  return {
    ...actual,
    getRewardHistory: mocks.getRewardHistory,
    getRewardGivers: mocks.getRewardGivers,
  };
});

vi.mock("@/lib/api/adminV2SharedApi", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/adminV2SharedApi")>();
  return {
    ...actual,
    getRewardsSummary: mocks.getRewardsSummary,
    lookupMember: mocks.lookupMember,
  };
});

type User = ReturnType<typeof userEvent.setup>;

const REASON = "LINE OA birthday giveaway winner";
const REFERENCE = "Campaign LINE-1014";
const SINGLE_KEY = "gogocash.admin.pendingRewardGrant.v1";
const NO_ANSWER =
  "Couldn't reach the server. Check your connection and try again.";
const LIST_OFF = "Giving a list of rewards is switched off. Nothing was given.";
const DONE_TWO =
  "Given. 2 rewards (60.00 THB) are in the members' wallets now. Logged as given by admin.ad.";
const EMPTY_LIST = {
  data: [],
  meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
};

const LOOKUPS: Record<string, AdminV2MemberLookupHit> = {
  [MEMBER_A]: lookupHit(MEMBER_A, "somchai.k"),
  [MEMBER_B]: lookupHit(MEMBER_B, "twin.a"),
};

/** A refusal of the whole list as the axios client rejects it: the response. */
function refusedList(words: string, status: number, code?: string) {
  return {
    status,
    data: { statusCode: status, message: words, ...(code ? { code } : {}) },
  };
}

/** The proven answer for the rows sent: paid, unless a member's row says otherwise. */
function answerFor(
  rows: AdminV2RewardGiveRow[],
  outcomes: Record<string, { code?: string; replayed?: boolean }> = {},
) {
  const results = rows.map((row, index) => {
    const wanted = outcomes[row.user];
    return wanted?.code
      ? {
          key: row.key,
          user: row.user,
          outcome: "not_given",
          code: wanted.code,
          replayed: false,
        }
      : {
          key: row.key,
          user: row.user,
          outcome: "paid",
          record_id: `665f0c0ffee0d0000000000${index + 1}`,
          replayed: wanted?.replayed ?? false,
        };
  });
  return {
    results,
    counts: {
      paid: results.filter((result) => result.outcome === "paid").length,
      scheduled: 0,
      not_given: results.filter((result) => result.outcome === "not_given")
        .length,
    },
  };
}

const LIST_KEY = "gogocash.admin.rewardList.v1";
const SINGLE_FIRST_LIST_KEPT =
  "A reward sent from this browser has no clear answer yet. Retry it below. This browser also keeps a list of rewards: it opens here once this reward has an answer.";
const LIST_AFTER_SINGLE =
  "The reward sent before has its answer: see it in Given rewards. This browser's saved list is below.";
const LIST_OFF_UNRESOLVED =
  "Giving a list is switched off on the server. These rewards may have been given, and can be sent again only once it is back on. Until then this browser cannot give rewards.";
const LIST_OFF_ANSWERED =
  "Giving a list of rewards is switched off on the server. Give or clear the saved list below.";
const SCHEDULE_RULES =
  "Rewards go into the member's wallet on the paid date and time you set, and can then be withdrawn. They can't be undone here. Missing orders are not paid here: claim them with the partner on Missing conversions.";
const SCHEDULE_OFF =
  "Paying a reward later is switched off. Nothing in the list was given.";
const NOT_YET = /No clear answer yet, so it may have been given/;
/** The clock the paid-time tests read: 4 Nov 2026, 12:00 in Bangkok. */
const NOW = new Date("2026-11-04T05:00:00.000Z");

/** The answer when rows may pay later: a row with pay_at is kept at that instant, as the server keeps it. */
function laterAnswerFor(rows: AdminV2RewardGiveRow[], replayed = false) {
  const results = rows.map((row, index) =>
    row.pay_at === undefined
      ? {
          key: row.key,
          user: row.user,
          outcome: "paid",
          record_id: `665f0c0ffee0d0000000000${index + 1}`,
          replayed,
        }
      : {
          key: row.key,
          user: row.user,
          outcome: "scheduled",
          scheduled_id: `665f0c0ffee0e0000000000${index + 1}`,
          pay_at: new Date(adminV2RewardPayAtMs(row.pay_at) ?? 0).toISOString(),
          replayed,
        },
  );
  return {
    results,
    counts: {
      paid: results.filter((result) => result.outcome === "paid").length,
      scheduled: results.filter((result) => result.outcome === "scheduled")
        .length,
      not_given: 0,
    },
  };
}

/** The single give's reward record, as slice 1's page tests answer it. */
function recordAnswer(key: string) {
  return {
    record: "wallet_adjustment",
    _id: "665f0c0ffee0d00000000001",
    idempotency_key: key,
    admin_id: "admin-1",
    type: "credit",
    amount: 30,
    currency: "THB",
    user_id: MEMBER_A,
    reward_kind: "giveaway",
    reason: REASON,
    reference: REFERENCE,
  };
}

/** A list another send left in this browser: one reward to member B, in the state given. */
function keepList(kept: {
  key: string | null;
  sent: boolean;
  answer: unknown;
}) {
  window.localStorage.setItem(
    LIST_KEY,
    JSON.stringify({
      version: 1,
      ownerId: "admin-1",
      rows: [
        {
          id: "row-kept-1",
          intent: {
            user: MEMBER_B,
            reward_kind: "giveaway",
            reason: REASON,
            reference: "",
            amount: "30",
            currency: "THB",
            pay_at: null,
          },
          ...kept,
        },
      ],
    }),
  );
}

/** A single reward this browser sent with no clear answer, stored as G12 stores it. */
function keepPendingSingle() {
  window.localStorage.setItem(
    SINGLE_KEY,
    JSON.stringify({
      ownerId: "admin-1",
      intent: JSON.stringify({
        version: 3,
        reward_type: REASON,
        reward_amount: 30,
        reward_currency: "THB",
        user: MEMBER_A,
        reward_kind: "giveaway",
        reason: REASON,
        reference: REFERENCE,
      }),
      key: "admin-reward:pending-one",
      status: "pending",
    }),
  );
}

/** Sets Paid date and Paid time as a browser's pickers do. */
function setPaid(date: string, time: string) {
  fireEvent.change(within(form()).getByLabelText("Paid date"), {
    target: { value: date },
  });
  fireEvent.change(within(form()).getByLabelText("Paid time"), {
    target: { value: time },
  });
}

function renderPage() {
  return render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <RewardsPage />
    </QueryClientProvider>,
  );
}

const form = () => screen.getByRole("region", { name: "Member and reward" });
const ready = () => screen.getByRole("region", { name: "Ready to give" });
const reviewButton = () =>
  within(form()).getByRole("button", { name: "Review reward" });
const tick = () => within(ready()).getByRole("checkbox", { name: /I checked/ });
const giveButton = (name: string) =>
  within(ready()).getByRole("button", { name });
const sentRows = (call = 0) =>
  (mocks.giveRewardList.mock.calls[call]?.[0] ?? []) as AdminV2RewardGiveRow[];

async function fillSettings(user: User, amount = "30") {
  await user.selectOptions(
    within(form()).getByRole("combobox", { name: "Type" }),
    "giveaway",
  );
  await user.type(
    within(form()).getByRole("textbox", { name: "Reference (optional)" }),
    REFERENCE,
  );
  await user.type(
    within(form()).getByRole("textbox", { name: "Amount" }),
    amount,
  );
  await user.type(
    within(form()).getByRole("textbox", { name: "Reason" }),
    REASON,
  );
}

async function typeMember(user: User, id: string) {
  await user.type(
    within(form()).getByRole("textbox", { name: "Member ID" }),
    id,
  );
}

/** The member found, then Review reward: one more card. */
async function addReward(user: User, id: string) {
  await typeMember(user, id);
  await within(form()).findByText("Member found by member ID.");
  await waitFor(() => expect(reviewButton()).toBeEnabled());
  await user.click(reviewButton());
}

/** Members A and B in the list, 30.00 THB each, ticked. */
async function twoReady(user: User) {
  await fillSettings(user);
  await addReward(user, MEMBER_A);
  await addReward(user, MEMBER_B);
  await user.click(tick());
}

describe("GiveList (#4373 slice 2a)", () => {
  beforeEach(() => {
    state.list = "on";
    state.schedule = "off";
    state.role = "super_admin";
    state.apiRole = "superadmin";
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.getRewardHistory.mockImplementation(async () => EMPTY_LIST);
    mocks.getRewardGivers.mockResolvedValue([]);
    mocks.getRewardsSummary.mockResolvedValue({ summary: REWARDS_SUMMARY });
    mocks.lookupMember.mockImplementation(async (q: string) => ({
      member: LOOKUPS[q.trim().toLowerCase()] ?? null,
      ambiguous: false,
    }));
    window.localStorage.clear();
    Object.defineProperty(window.navigator, "locks", {
      configurable: true,
      value: {
        request: vi.fn(
          async (
            _name: string,
            _options: LockOptions,
            task: () => Promise<unknown>,
          ) => task(),
        ),
      },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("with reward_list on, Review adds one card per member to Ready to give, and the tick names the count", async () => {
    const user = userEvent.setup();
    renderPage();
    await twoReady(user);
    const list = within(ready());
    expect(list.getByText("2 rewards · 60.00 THB")).toBeInTheDocument();
    expect(list.getByText("somchai.k")).toBeInTheDocument();
    expect(list.getByText("twin.a")).toBeInTheDocument();
    expect(list.getAllByText("Giveaway · Campaign LINE-1014")).toHaveLength(2);
    expect(
      list.getByText(
        "I checked both members, types, amounts and reasons. Each reward goes into its member's wallet now, and this can't be undone here.",
      ),
    ).toBeInTheDocument();
    expect(giveButton("Give 2 rewards")).toBeEnabled();
    expect(within(form()).queryByText("Paid date")).toBeNull();
    expect(mocks.createConversionReward).not.toHaveBeenCalled();
  });

  it.each(["off", "error"] as const)(
    "with reward_list %s, today's single Give stays and no list is drawn",
    async (mode) => {
      state.list = mode;
      const user = userEvent.setup();
      renderPage();
      await fillSettings(user);
      await addReward(user, MEMBER_A);
      expect(giveButton("Give 1 reward")).toBeInTheDocument();
      expect(
        within(ready()).getByText(
          "More members in one list, given with one tick.",
        ),
      ).toBeInTheDocument();
    },
  );

  it("a member already in the list keeps Review off, in the board's words", async () => {
    const user = userEvent.setup();
    renderPage();
    await fillSettings(user);
    await addReward(user, MEMBER_A);
    await typeMember(user, MEMBER_A);
    expect(
      await within(form()).findByText(
        "somchai.k is already in the list below.",
      ),
    ).toBeInTheDocument();
    expect(reviewButton()).toBeDisabled();
  });

  it("keeps Review off above the cap per reward, before any list is sent", async () => {
    const user = userEvent.setup();
    renderPage();
    await fillSettings(user, "10000.01");
    await typeMember(user, MEMBER_A);
    await within(form()).findByText("Member found by member ID.");
    expect(
      within(form()).getByText("A reward can be at most 10,000.00 THB."),
    ).toBeInTheDocument();
    expect(reviewButton()).toBeDisabled();
    expect(mocks.giveRewardList).not.toHaveBeenCalled();
  });

  it("Give sends the pinned cards, a new key each and no pay_at, and says done only after the proven answer and the re-read", async () => {
    const held: Array<() => void> = [];
    let holdList = false;
    mocks.getRewardHistory.mockImplementation((params?: { user?: string }) =>
      holdList && !params?.user
        ? new Promise((resolve) => {
            held.push(() => resolve(EMPTY_LIST));
          })
        : Promise.resolve(EMPTY_LIST),
    );
    mocks.giveRewardList.mockImplementation(
      async (rows: AdminV2RewardGiveRow[]) => answerFor(rows),
    );
    const user = userEvent.setup();
    renderPage();
    await twoReady(user);
    holdList = true;
    await user.click(giveButton("Give 2 rewards"));
    await waitFor(() => expect(mocks.giveRewardList).toHaveBeenCalledTimes(1));
    const rows = sentRows();
    expect(rows[0]).toEqual({
      key: expect.stringMatching(/^admin-reward:/),
      user: MEMBER_A,
      reward_kind: "giveaway",
      reason: REASON,
      reference: REFERENCE,
      amount: "30",
      currency: "THB",
    });
    expect(rows[1]?.user).toBe(MEMBER_B);
    expect(rows[1]?.key).not.toBe(rows[0]?.key);
    expect(mocks.giveRewardList.mock.calls[0]?.[1]).toBe("admin-1");
    expect(screen.queryByText(DONE_TWO)).toBeNull();
    await act(async () => {
      for (const release of held) release();
    });
    expect(await screen.findByText(DONE_TWO)).toBeInTheDocument();
  });

  it("a double press of Give sends one request", async () => {
    mocks.giveRewardList.mockImplementation(
      async (rows: AdminV2RewardGiveRow[]) => answerFor(rows),
    );
    const user = userEvent.setup();
    renderPage();
    await twoReady(user);
    const button = giveButton("Give 2 rewards");
    // One act: both clicks land before React re-renders the button as off,
    // so only the ref set in the click handler can stop the second send.
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(await screen.findByText(DONE_TWO)).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mocks.giveRewardList).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("after a lost answer the list stays in this browser: a reload draws it, nothing can be removed, and Give again sends the same keys", async () => {
    mocks.giveRewardList
      .mockRejectedValueOnce(new Error(NO_ANSWER))
      .mockImplementationOnce(async (rows: AdminV2RewardGiveRow[]) =>
        answerFor(rows),
      );
    const user = userEvent.setup();
    const first = renderPage();
    await twoReady(user);
    await user.click(giveButton("Give 2 rewards"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Some rewards may have been given.",
    );
    first.unmount();
    renderPage();
    const list = await screen.findByRole("region", { name: "Ready to give" });
    expect(
      within(list).getByText(
        /Rewards in this list were sent from this browser with no clear answer/,
      ),
    ).toBeInTheDocument();
    expect(
      within(list).getAllByText(
        /No clear answer yet, so it may have been given/,
      ),
    ).toHaveLength(2);
    expect(within(list).getAllByText(MEMBER_A).length).toBeGreaterThan(0);
    for (const button of within(list).getAllByRole("button", {
      name: /^Remove /,
    })) {
      expect(button).toBeDisabled();
    }
    await user.click(tick());
    await user.click(giveButton("Give 2 rewards"));
    expect(await screen.findByText(DONE_TWO)).toBeInTheDocument();
    expect(sentRows(1).map((row) => row.key)).toEqual(
      sentRows(0).map((row) => row.key),
    );
  });

  it("a refusal of the whole list shows the server's words, keeps every key, and the next Give sends the same keys", async () => {
    mocks.giveRewardList
      .mockRejectedValueOnce(
        refusedList(LIST_OFF, 503, "REWARD_BATCH_DISABLED"),
      )
      .mockImplementationOnce(async (rows: AdminV2RewardGiveRow[]) =>
        answerFor(rows),
      );
    const user = userEvent.setup();
    renderPage();
    await twoReady(user);
    await user.click(giveButton("Give 2 rewards"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(LIST_OFF);
    expect(alert).toHaveTextContent("Every reward keeps its key.");
    await user.click(tick());
    await user.click(giveButton("Give 2 rewards"));
    expect(await screen.findByText(DONE_TWO)).toBeInTheDocument();
    expect(sentRows(1).map((row) => row.key)).toEqual(
      sentRows(0).map((row) => row.key),
    );
  });

  it("a replayed reward is done and not paid again: done says it was given earlier", async () => {
    mocks.giveRewardList.mockImplementationOnce(
      async (rows: AdminV2RewardGiveRow[]) =>
        answerFor(rows, { [MEMBER_B]: { replayed: true } }),
    );
    const user = userEvent.setup();
    renderPage();
    await twoReady(user);
    await user.click(giveButton("Give 2 rewards"));
    expect(
      await screen.findByText(
        "Given. 1 reward (30.00 THB) is in the member's wallet now. 1 reward was already given by an earlier send and not paid again. Logged as given by admin.ad.",
      ),
    ).toBeInTheDocument();
  });

  it("a frozen wallet on a first send releases that reward's key: Give again sends it alone with a new key, and the paid reward is not sent again", async () => {
    mocks.giveRewardList
      .mockImplementationOnce(async (rows: AdminV2RewardGiveRow[]) =>
        answerFor(rows, { [MEMBER_B]: { code: "wallet_frozen" } }),
      )
      .mockImplementationOnce(async (rows: AdminV2RewardGiveRow[]) =>
        answerFor(rows),
      );
    const user = userEvent.setup();
    renderPage();
    await twoReady(user);
    await user.click(giveButton("Give 2 rewards"));
    expect(
      await screen.findByText(
        "1 given, 1 not given. Each reward's answer is on its card below.",
      ),
    ).toBeInTheDocument();
    expect(
      within(ready()).getByText("Given. In the member's wallet now."),
    ).toBeInTheDocument();
    expect(
      within(ready()).getByText(
        "Not given: the member's wallet is frozen. Unfreeze it, then give the list again.",
      ),
    ).toBeInTheDocument();
    await user.click(tick());
    await user.click(giveButton("Give 1 reward"));
    expect(await screen.findByText(DONE_TWO)).toBeInTheDocument();
    expect(sentRows(1).map((row) => row.user)).toEqual([MEMBER_B]);
    expect(sentRows(1)[0]?.key).not.toBe(sentRows(0)[1]?.key);
  });

  it("a card not sent yet can be removed, and the count follows", async () => {
    const user = userEvent.setup();
    renderPage();
    await fillSettings(user);
    await addReward(user, MEMBER_A);
    await addReward(user, MEMBER_B);
    await user.click(
      within(ready()).getByRole("button", {
        name: "Remove twin.a from the list",
      }),
    );
    expect(
      within(ready()).getByText("1 reward · 30.00 THB"),
    ).toBeInTheDocument();
    expect(giveButton("Give 1 reward")).toBeInTheDocument();
  });

  it("a single reward still waiting for an answer comes first: today's single Give shows it, and the list waits", async () => {
    const intent = JSON.stringify({
      version: 3,
      reward_type: REASON,
      reward_amount: 30,
      reward_currency: "THB",
      user: MEMBER_A,
      reward_kind: "giveaway",
      reason: REASON,
      reference: REFERENCE,
    });
    window.localStorage.setItem(
      SINGLE_KEY,
      JSON.stringify({
        ownerId: "admin-1",
        intent,
        key: "admin-reward:pending-one",
        status: "pending",
      }),
    );
    renderPage();
    expect(
      await screen.findByRole("region", { name: "Waiting for an answer" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /A reward sent from this browser has no clear answer yet. Retry it below./,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/I checked both members/)).toBeNull();
  });

  it("a viewer gets no give control with the list on, and the page still loads", async () => {
    state.role = "viewer";
    state.apiRole = "viewer";
    renderPage();
    expect(
      await screen.findByText(
        "Giving a reward needs a head-office Super Admin or the Accountant.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Member and reward" }),
    ).toBeNull();
  });

  it("warns, without blocking Review, when the member already got the same reference", async () => {
    mocks.getRewardHistory.mockImplementation(
      async (params?: { user?: string }) =>
        params?.user
          ? {
              data: [historyRow({ reference: REFERENCE })],
              meta: { total: 1, page: 1, limit: 100, totalPages: 1 },
            }
          : EMPTY_LIST,
    );
    const user = userEvent.setup();
    renderPage();
    await fillSettings(user);
    await typeMember(user, MEMBER_A);
    expect(
      await within(form()).findByText(
        /somchai.k already got Campaign LINE-1014 on/,
      ),
    ).toBeInTheDocument();
    await waitFor(() => expect(reviewButton()).toBeEnabled());
  });

  it("with a single reward and a list both waiting for an answer, the single reward comes first, and its answer brings the list back without a reload", async () => {
    keepPendingSingle();
    keepList({ key: "admin-reward:kept-1", sent: true, answer: null });
    mocks.createConversionReward.mockImplementationOnce(
      async (_payload: unknown, key: string) => recordAnswer(key),
    );
    const user = userEvent.setup();
    renderPage();
    const pending = await screen.findByRole("region", {
      name: "Waiting for an answer",
    });
    expect(screen.getByText(SINGLE_FIRST_LIST_KEPT)).toBeInTheDocument();
    expect(screen.queryByText(NOT_YET)).toBeNull();
    await user.click(
      within(pending).getByRole("button", { name: "Retry that exact reward" }),
    );
    await user.click(tick());
    await user.click(giveButton("Give 1 reward"));
    const notice = await screen.findByText(LIST_AFTER_SINGLE);
    expect(document.activeElement).toBe(notice);
    expect(mocks.createConversionReward.mock.calls[0]?.[1]).toBe(
      "admin-reward:pending-one",
    );
    expect(within(ready()).getAllByText(MEMBER_B).length).toBeGreaterThan(0);
    expect(within(ready()).getByText(NOT_YET)).toBeInTheDocument();
    expect(mocks.giveRewardList).not.toHaveBeenCalled();
  });

  it("with a single reward and a list both waiting, a refused Retry of the single brings the kept list back within a second, with no new single form (2b-1 review, LOW-2)", async () => {
    keepPendingSingle();
    keepList({ key: "admin-reward:kept-1", sent: true, answer: null });
    mocks.createConversionReward.mockRejectedValueOnce(
      Object.assign(new Error("User not found"), { status: 400 }),
    );
    const user = userEvent.setup();
    renderPage();
    const pending = await screen.findByRole("region", {
      name: "Waiting for an answer",
    });
    await user.click(
      within(pending).getByRole("button", { name: "Retry that exact reward" }),
    );
    await user.click(tick());
    await user.click(giveButton("Give 1 reward"));
    const list = await screen.findByRole(
      "region",
      { name: "Ready to give" },
      { timeout: 2500 },
    );
    expect(within(list).getByText(NOT_YET)).toBeInTheDocument();
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("region", { name: "Waiting for an answer" }),
    ).toBeNull();
    expect(mocks.giveRewardList).not.toHaveBeenCalled();
  });

  it("a list saved in another tab is drawn here as soon as that tab saves it, with no reload", async () => {
    state.list = "off";
    renderPage();
    expect(
      await within(form()).findByText("Waiting on the server"),
    ).toBeInTheDocument();
    keepList({ key: "admin-reward:kept-1", sent: true, answer: null });
    act(() => {
      window.dispatchEvent(new Event("storage"));
    });
    const list = await screen.findByRole("region", { name: "Ready to give" });
    expect(within(list).getByText(NOT_YET)).toBeInTheDocument();
  });

  it("with the list switch off and a reward waiting for an answer, the words say this browser cannot give rewards until it is back on", async () => {
    state.list = "off";
    keepList({ key: "admin-reward:kept-1", sent: true, answer: null });
    renderPage();
    expect(await screen.findByText(LIST_OFF_UNRESOLVED)).toBeInTheDocument();
    expect(screen.queryByText(LIST_OFF_ANSWERED)).toBeNull();
  });

  it("with the list switch off, clearing a list whose rewards all have answers brings today's single Give back without a reload", async () => {
    state.list = "off";
    keepList({
      key: null,
      sent: false,
      answer: { outcome: "not_given", code: "wallet_frozen" },
    });
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText(LIST_OFF_ANSWERED)).toBeInTheDocument();
    await user.click(
      within(ready()).getByRole("button", { name: "Clear list" }),
    );
    expect(
      await within(form()).findByText("Waiting on the server"),
    ).toBeInTheDocument();
    expect(window.localStorage.getItem(LIST_KEY)).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 2, name: "Give a reward" }),
    );
  });

  describe("the paid date and time (#4373 slice 2b)", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
      state.schedule = "on";
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("draws Paid date and Paid time while reward_schedule is on: both empty pays now and sends no pay_at; a later time in the viewer's zone is pinned on its card with Scheduled and sent in the contract's form", async () => {
      mocks.giveRewardList.mockImplementation(
        async (rows: AdminV2RewardGiveRow[]) => laterAnswerFor(rows),
      );
      const user = userEvent.setup();
      renderPage();
      await fillSettings(user);
      expect(screen.getByText(SCHEDULE_RULES)).toBeInTheDocument();
      setPaid("2026-11-20", "10:00");
      await addReward(user, MEMBER_A);
      setPaid("", "");
      await addReward(user, MEMBER_B);
      const list = within(ready());
      expect(list.getByText("20/11/2026 · 10:00")).toBeInTheDocument();
      expect(list.getByText("Scheduled")).toBeInTheDocument();
      expect(list.getByText("Now")).toBeInTheDocument();
      expect(
        list.getByText(
          "I checked both members, types, amounts, reasons and paid dates. Each reward goes into its member's wallet on its paid date, and this can't be undone here.",
        ),
      ).toBeInTheDocument();
      await user.click(tick());
      await user.click(giveButton("Give 2 rewards"));
      expect(
        await screen.findByText(
          "Given. 2 rewards (60.00 THB) · 1 in the wallet now, 1 on its paid date. Logged as given by admin.ad.",
        ),
      ).toBeInTheDocument();
      const [later, now] = sentRows();
      expect(later?.user).toBe(MEMBER_A);
      expect(later?.pay_at).toMatch(/^2026-11-20T10:00:00[+-]\d{2}:\d{2}$/);
      expect(adminV2RewardPayAtMs(later?.pay_at ?? "")).toBe(
        new Date(2026, 10, 20, 10, 0).getTime(),
      );
      expect(now?.user).toBe(MEMBER_B);
      expect("pay_at" in (now ?? {})).toBe(false);
    });

    it("keeps Review off, in words, for a paid time not later than now, half set, or more than 90 days ahead", async () => {
      const user = userEvent.setup();
      renderPage();
      await fillSettings(user);
      await typeMember(user, MEMBER_A);
      await within(form()).findByText("Member found by member ID.");
      await waitFor(() => expect(reviewButton()).toBeEnabled());
      setPaid("2026-11-03", "10:00");
      expect(
        within(form()).getByText(
          "Pick a paid time later than now, or leave both empty to pay now.",
        ),
      ).toBeInTheDocument();
      expect(reviewButton()).toBeDisabled();
      setPaid("2026-11-20", "");
      expect(
        within(form()).getByText(
          "Enter both a paid date and a paid time, or leave both empty to pay now.",
        ),
      ).toBeInTheDocument();
      expect(reviewButton()).toBeDisabled();
      setPaid("2027-03-01", "10:00");
      expect(
        within(form()).getByText("A reward can be paid at most 90 days ahead."),
      ).toBeInTheDocument();
      expect(reviewButton()).toBeDisabled();
      setPaid("", "");
      expect(reviewButton()).toBeEnabled();
      expect(mocks.giveRewardList).not.toHaveBeenCalled();
    });

    it("a later reward keeps its key and its pay_at text through a lost answer and a reload: Give again sends both unchanged", async () => {
      mocks.giveRewardList
        .mockRejectedValueOnce(new Error(NO_ANSWER))
        .mockImplementationOnce(async (rows: AdminV2RewardGiveRow[]) =>
          laterAnswerFor(rows),
        );
      const user = userEvent.setup();
      const first = renderPage();
      await fillSettings(user);
      setPaid("2026-11-20", "10:00");
      await addReward(user, MEMBER_A);
      await user.click(tick());
      await user.click(giveButton("Give 1 reward"));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Some rewards may have been given.",
      );
      first.unmount();
      renderPage();
      const list = await screen.findByRole("region", { name: "Ready to give" });
      expect(within(list).getByText("20/11/2026 · 10:00")).toBeInTheDocument();
      await user.click(tick());
      await user.click(giveButton("Give 1 reward"));
      expect(
        await screen.findByText(
          "Given. 1 reward (30.00 THB) is scheduled for 20/11/2026 · 10:00 and goes into the wallet then. Logged as given by admin.ad.",
        ),
      ).toBeInTheDocument();
      expect(sentRows(1)).toEqual(sentRows(0));
      expect(sentRows(0)[0]?.pay_at).toMatch(
        /^2026-11-20T10:00:00[+-]\d{2}:\d{2}$/,
      );
    });

    it.each([
      [
        "503 REWARD_SCHEDULE_DISABLED",
        refusedList(SCHEDULE_OFF, 503, "REWARD_SCHEDULE_DISABLED"),
      ],
      [
        "400 with the row's pay_at problem",
        refusedList(
          "Row 1: pay_at must be now or later. Nothing in the list was given.",
          400,
        ),
      ],
    ])(
      "a list refused %s shows the server's words, keeps every key and pay_at text, and the next Give sends them unchanged",
      async (_name, error) => {
        mocks.giveRewardList
          .mockRejectedValueOnce(error)
          .mockImplementationOnce(async (rows: AdminV2RewardGiveRow[]) =>
            laterAnswerFor(rows),
          );
        const user = userEvent.setup();
        renderPage();
        await fillSettings(user);
        setPaid("2026-11-20", "10:00");
        await addReward(user, MEMBER_A);
        await user.click(tick());
        await user.click(giveButton("Give 1 reward"));
        const alert = await screen.findByRole("alert");
        expect(alert).toHaveTextContent(error.data.message);
        expect(alert).toHaveTextContent("Every reward keeps its key.");
        await user.click(tick());
        await user.click(giveButton("Give 1 reward"));
        expect(
          await screen.findByText(
            "Given. 1 reward (30.00 THB) is scheduled for 20/11/2026 · 10:00 and goes into the wallet then. Logged as given by admin.ad.",
          ),
        ).toBeInTheDocument();
        expect(sentRows(1)).toEqual(sentRows(0));
      },
    );

    it("a later reward an earlier send already scheduled is done and is not scheduled again", async () => {
      mocks.giveRewardList.mockImplementationOnce(
        async (rows: AdminV2RewardGiveRow[]) => laterAnswerFor(rows, true),
      );
      const user = userEvent.setup();
      renderPage();
      await fillSettings(user);
      setPaid("2026-11-20", "10:00");
      await addReward(user, MEMBER_A);
      await user.click(tick());
      await user.click(giveButton("Give 1 reward"));
      expect(
        await screen.findByText(
          "1 reward was already scheduled by an earlier send and not scheduled again. Logged as given by admin.ad.",
        ),
      ).toBeInTheDocument();
    });
  });
});
