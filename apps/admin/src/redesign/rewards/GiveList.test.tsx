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

import { formatDateTimeLine } from "../format";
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
  /** The switch read: each switch as reported, a failed read, or one still loading. */
  list: "on" as "on" | "off" | "error" | "loading",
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
    state.list === "error" || state.list === "loading"
      ? {
          data: undefined,
          isPending: state.list === "loading",
          isError: state.list === "error",
        }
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
const LIST_OFF_ANSWERED =
  "Giving a list of rewards is switched off on the server. Give or clear the saved list below.";
const SCHEDULE_RULES =
  "Rewards go into the member's wallet on the paid date and time you set, and can then be withdrawn. They can't be undone here. Missing orders are not paid here: claim them with the partner on Missing conversions.";
const SCHEDULE_OFF =
  "Paying a reward later is switched off. Nothing in the list was given.";
const NOT_YET = /No clear answer yet, so it may have been given/;
/** The clock the paid-time tests read: 4 Nov 2026, 12:00 in Bangkok. */
const NOW = new Date("2026-11-04T05:00:00.000Z");
/** #5421: a later reward's paid time an hour before NOW, and exactly 5 minutes before it. */
const LATE = "2026-11-04T11:00:00+07:00";
const LATE_ISO = "2026-11-04T04:00:00.000Z";
const JUST_PAST = "2026-11-04T11:55:00+07:00";
const DONE_ONE_NOW =
  "Given. 1 reward (30.00 THB) is in the member's wallet now. Logged as given by admin.ad.";
/** #5421 review round 1, L5: where Given rewards shows a reward an earlier send holds. */
const FIND_IT =
  "look for it in Given rewards under More filters, with Status set to All statuses";
const DO_NOT_GIVE_AGAIN =
  "Unless it shows Cancelled, Not given or Failed there, do not give it again by hand.";
/** Round 2, M1: a key that holds nothing shows nothing in Given rewards, yet pays once sent. */
const MAY_STILL_PAY = `If it is not there, it has not been given yet, but the key this browser keeps can still pay it. ${DO_NOT_GIVE_AGAIN}`;
/**
 * #5532 round 2 (its fresh review, M2): the sentence every message about a
 * reward an earlier send may have given ends with: where Given rewards shows
 * it, and the guard (#5421 review round 2, M1).
 */
const CHECK_IT = `To see whether an earlier send gave it, ${FIND_IT}. ${MAY_STILL_PAY}`;
const CHECK_EACH =
  "To see whether an earlier send gave one, look for it in Given rewards under More filters, with Status set to All statuses. If one is not there, it has not been given yet, but the key this browser keeps can still pay it. Unless one shows Cancelled, Not given or Failed there, do not give it again by hand.";
const LIST_OFF_UNRESOLVED = `Giving a list is switched off on the server. These rewards may have been given, and can be sent again only once it is back on. Until then this browser cannot give rewards. ${CHECK_EACH}`;
const STILL_UNRESOLVED =
  "Every reward in this list may have been given by an earlier send, so none can be cleared. Send each again with the same key. To see whether one was given, look for it in Given rewards under More filters, with Status set to All statuses. If one is not there, it has not been given yet, but the key this browser keeps can still pay it. Unless one shows Cancelled, Not given or Failed there, do not give it again by hand.";
/** The way forward for a stuck later reward, its paid time shown in the viewer's zone. */
const payNowWay = (when: string) =>
  `Its paid time, ${when}, has passed: press Pay now instead to send it with the same key and no paid time. It never pays twice. ${CHECK_IT}`;
/** A refused list's way forward for a member whose paid time passed. */
const stuckWay = (name: string) =>
  `The paid time for ${name} has passed: press Pay now instead on its card. To see whether an earlier send gave it, ${FIND_IT}. ${MAY_STILL_PAY}`;
const SINGLE_REFUSED =
  "The reward sent before was refused and not given. Check Given rewards before you give it again. This browser's saved list is below.";
const KEPT_EARLIER_DONE = `1 reward was kept earlier by an earlier send and not paid now. It may still be scheduled, waiting to pay: ${FIND_IT}. ${DO_NOT_GIVE_AGAIN}`;
/** #5421 review round 1, L4: a later reward held back while paying later is off. */
const LIST_HELD =
  "Paying later is switched off on the server, so a reward in this list that pays later is held back: it keeps its key and is not sent, and the other rewards can still be given. It is sent with the same key once paying later is back on.";
const LIST_PENDING_HELD = `Rewards in this list were sent from this browser with no clear answer, so they may have been given. Each stays in the list until its answer is clear: Clear list keeps it and clears the rest. ${CHECK_EACH}`;
const HELD_SENT = `Paying later is switched off on the server, so it is held back with its key and not sent: the other rewards can still be given. Once paying later is back on, give the list again: it is sent with the same key and never pays twice. To see whether the earlier send kept it, ${FIND_IT}. ${MAY_STILL_PAY}`;
/** #5421 review round 2, L1: the same hold while this page cannot tell whether paying later is on. */
const LIST_HELD_UNKNOWN =
  "This page cannot tell whether paying later is on, so a reward in this list that pays later is held back: it keeps its key and is not sent, and the other rewards can still be given. It is sent with the same key once this page reads that paying later is on.";
const HELD_SENT_UNKNOWN = `This page cannot tell whether paying later is on, so it is held back with its key and not sent: the other rewards can still be given. Once this page reads that paying later is on, give the list again: it is sent with the same key and never pays twice. To see whether the earlier send kept it, ${FIND_IT}. ${MAY_STILL_PAY}`;
const CLEARED_ONE = `The other rewards were cleared. 1 reward that may have been given by an earlier send stays in the list with its key. ${CHECK_IT}`;
/**
 * #5532 (the #5515 review, round 3, L1): the summary's ending while a reward
 * an earlier send may have given is in the list.
 */
const SUMMARY_MAY_STILL_PAY = `For each reward an earlier send may have given, ${FIND_IT}. ${MAY_STILL_PAY}`;
/**
 * #5532 round 2 (its fresh review, M1): the summary's ending while a reward
 * kept earlier is in the list.
 */
const SUMMARY_KEPT_EARLIER = `Each reward kept earlier is held by an earlier send of its key and may be paid already or still scheduled, waiting to pay: ${FIND_IT}. ${DO_NOT_GIVE_AGAIN}`;
/**
 * #5532 round 3 (the round-2 review, N1): done words for a scheduled reward,
 * whose payout may since have paid, been cancelled, been not given or failed.
 */
const SCHEDULED_GUARD_EACH =
  "To see each scheduled reward's state now, look for it in Given rewards under More filters, with Status set to All statuses. Unless it shows Cancelled, Not given or Failed there, do not give it again by hand.";

type KeptRow = {
  id: string;
  user: string;
  pay_at: string | null;
  key: string | null;
  sent: boolean;
  answer: unknown;
  payNow?: boolean;
};

/** Rewards another send left in this browser, each in the state given. */
function keepRows(rows: readonly KeptRow[]) {
  window.localStorage.setItem(
    LIST_KEY,
    JSON.stringify({
      version: 1,
      ownerId: "admin-1",
      rows: rows.map(({ id, user, pay_at, key, sent, answer, payNow }) => ({
        id,
        intent: {
          user,
          reward_kind: "giveaway",
          reason: REASON,
          reference: "",
          amount: "30",
          currency: "THB",
          pay_at,
        },
        key,
        sent,
        ...(payNow === undefined ? {} : { payNow }),
        answer,
      })),
    }),
  );
}

/** Member A's later reward, sent with no clear answer, its paid time an hour past. */
const STUCK: KeptRow = {
  id: "row-late",
  user: MEMBER_A,
  pay_at: LATE,
  key: "admin-reward:kept-late",
  sent: true,
  answer: null,
};

/** What Pay now sends for STUCK: the same key, and no pay_at. */
const STUCK_PAID_NOW = {
  key: "admin-reward:kept-late",
  user: MEMBER_A,
  reward_kind: "giveaway",
  reason: REASON,
  amount: "30",
  currency: "THB",
};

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

function renderPage(client = makeTestQueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <RewardsPage />
    </QueryClientProvider>,
  );
}

/** Member A's later reward, retried before its paid time (an hour after NOW) and answered not given. */
const RETRIED_LATER: KeptRow = {
  id: "row-retried",
  user: MEMBER_A,
  pay_at: "2026-11-04T13:00:00+07:00",
  key: "admin-reward:kept-retried",
  sent: true,
  answer: { outcome: "not_given", code: "wallet_frozen" },
};

const form = () => screen.getByRole("region", { name: "Member and reward" });
const ready = () => screen.getByRole("region", { name: "Ready to give" });
const reviewButton = () =>
  within(form()).getByRole("button", { name: "Review reward" });
const tick = () => within(ready()).getByRole("checkbox", { name: /I checked/ });
const giveButton = (name: string) =>
  within(ready()).getByRole("button", { name });
const sentRows = (call = 0) =>
  (mocks.giveRewardList.mock.calls[call]?.[0] ?? []) as AdminV2RewardGiveRow[];
const payNowButton = (name: string) =>
  within(ready()).getByRole("button", { name: `Pay now instead for ${name}` });
const savedList = (): unknown =>
  JSON.parse(window.localStorage.getItem(LIST_KEY) ?? "null");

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
        "1 given now, 1 not given. Each reward's answer is on its card below.",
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

  it("a retried reward answered not given has no Remove and no Clear, and the next Give sends it again under the same key (#5421, the #5410 review LOW-2)", async () => {
    keepList({
      key: "admin-reward:kept-1",
      sent: true,
      answer: { outcome: "not_given", code: "wallet_frozen" },
    });
    mocks.giveRewardList.mockImplementationOnce(
      async (rows: AdminV2RewardGiveRow[]) => answerFor(rows),
    );
    const user = userEvent.setup();
    renderPage();
    const list = await screen.findByRole("region", { name: "Ready to give" });
    expect(
      within(list).getByRole("button", {
        name: `Remove ${MEMBER_B} from the list`,
      }),
    ).toBeDisabled();
    await user.click(within(list).getByRole("button", { name: "Clear list" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      STILL_UNRESOLVED,
    );
    expect(savedList()).toMatchObject({
      rows: [{ key: "admin-reward:kept-1" }],
    });
    await user.click(tick());
    await user.click(giveButton("Give 1 reward"));
    expect(await screen.findByText(DONE_ONE_NOW)).toBeInTheDocument();
    expect(sentRows().map((row) => row.key)).toEqual(["admin-reward:kept-1"]);
  });

  it("removing the last reward closes the kept list and brings today's single Give back without a reload (#5421 pin, the 2b-1 review INFO-1)", async () => {
    state.list = "off";
    keepList({
      key: null,
      sent: false,
      answer: { outcome: "not_given", code: "wallet_frozen" },
    });
    const user = userEvent.setup();
    renderPage();
    const list = await screen.findByRole("region", { name: "Ready to give" });
    await user.click(
      within(list).getByRole("button", {
        name: `Remove ${MEMBER_B} from the list`,
      }),
    );
    expect(
      await within(form()).findByText("Waiting on the server"),
    ).toBeInTheDocument();
    expect(window.localStorage.getItem(LIST_KEY)).toBeNull();
  });

  it("with a single reward and a list both waiting, a refused Retry of the single says it was refused and not given, and that notice takes focus (#5421, the 2b-1 review round 2)", async () => {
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
    const notice = await screen.findByText(
      SINGLE_REFUSED,
      {},
      { timeout: 2500 },
    );
    await waitFor(() => expect(document.activeElement).toBe(notice));
    expect(within(ready()).getByText(NOT_YET)).toBeInTheDocument();
    expect(screen.queryByText(LIST_AFTER_SINGLE)).toBeNull();
  });

  it("after an earlier single had its answer, a later refused single takes back the line that said so (#5421, the 2b-1 review round 2)", async () => {
    keepPendingSingle();
    keepList({ key: "admin-reward:kept-1", sent: true, answer: null });
    mocks.createConversionReward
      .mockImplementationOnce(async (_payload: unknown, key: string) =>
        recordAnswer(key),
      )
      .mockRejectedValueOnce(
        Object.assign(new Error("User not found"), { status: 400 }),
      );
    const user = userEvent.setup();
    renderPage();
    const first = await screen.findByRole("region", {
      name: "Waiting for an answer",
    });
    await user.click(
      within(first).getByRole("button", { name: "Retry that exact reward" }),
    );
    await user.click(tick());
    await user.click(giveButton("Give 1 reward"));
    expect(await screen.findByText(LIST_AFTER_SINGLE)).toBeInTheDocument();
    // Another tab sends a single reward that gets no clear answer.
    keepPendingSingle();
    act(() => {
      window.dispatchEvent(new Event("storage"));
    });
    const second = await screen.findByRole("region", {
      name: "Waiting for an answer",
    });
    await user.click(
      within(second).getByRole("button", { name: "Retry that exact reward" }),
    );
    await user.click(tick());
    await user.click(giveButton("Give 1 reward"));
    expect(
      await screen.findByText(SINGLE_REFUSED, {}, { timeout: 2500 }),
    ).toBeInTheDocument();
    expect(screen.queryByText(LIST_AFTER_SINGLE)).toBeNull();
  });

  it("the refused-single notice goes once the kept list closes (#5421 review round 1, L6)", async () => {
    keepPendingSingle();
    keepList({
      key: null,
      sent: false,
      answer: { outcome: "not_given", code: "wallet_frozen" },
    });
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
    expect(
      await screen.findByText(SINGLE_REFUSED, {}, { timeout: 2500 }),
    ).toBeInTheDocument();
    await user.click(
      within(ready()).getByRole("button", { name: "Clear list" }),
    );
    await waitFor(() =>
      expect(window.localStorage.getItem(LIST_KEY)).toBeNull(),
    );
    await waitFor(() => expect(screen.queryByText(SINGLE_REFUSED)).toBeNull());
    expect(form()).toBeInTheDocument();
  });

  it("the refused-single notice goes once a later single has its proven answer (#5421 review round 1, L6)", async () => {
    keepPendingSingle();
    keepList({ key: "admin-reward:kept-1", sent: true, answer: null });
    mocks.createConversionReward
      .mockRejectedValueOnce(
        Object.assign(new Error("User not found"), { status: 400 }),
      )
      .mockImplementationOnce(async (_payload: unknown, key: string) =>
        recordAnswer(key),
      );
    const user = userEvent.setup();
    renderPage();
    const first = await screen.findByRole("region", {
      name: "Waiting for an answer",
    });
    await user.click(
      within(first).getByRole("button", { name: "Retry that exact reward" }),
    );
    await user.click(tick());
    await user.click(giveButton("Give 1 reward"));
    expect(
      await screen.findByText(SINGLE_REFUSED, {}, { timeout: 2500 }),
    ).toBeInTheDocument();
    // Another tab sends a single reward that gets no clear answer.
    keepPendingSingle();
    act(() => {
      window.dispatchEvent(new Event("storage"));
    });
    const second = await screen.findByRole("region", {
      name: "Waiting for an answer",
    });
    await user.click(
      within(second).getByRole("button", { name: "Retry that exact reward" }),
    );
    await user.click(tick());
    await user.click(giveButton("Give 1 reward"));
    expect(await screen.findByText(LIST_AFTER_SINGLE)).toBeInTheDocument();
    expect(screen.queryByText(SINGLE_REFUSED)).toBeNull();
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
          `Given. 2 rewards (60.00 THB) · 1 in the wallet now, 1 on its paid date. Logged as given by admin.ad. ${SCHEDULED_GUARD_EACH}`,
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
          `Given. 1 reward (30.00 THB) is scheduled for 20/11/2026 · 10:00 and goes into the wallet then. Logged as given by admin.ad. ${SCHEDULED_GUARD_EACH}`,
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
        SCHEDULE_OFF,
      ],
      [
        "400 with the row's pay_at problem",
        refusedList(
          "Row 1: pay_at must be now or later. Nothing in the list was given.",
          400,
        ),
        // #5421 review round 1, L2: the server's Row 1 named as its member.
        "Nothing in the list was given. The paid time for somchai.k has passed.",
      ],
    ])(
      "a list refused %s shows the server's words, keeps every key and pay_at text, and the next Give sends them unchanged",
      async (_name, error, words) => {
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
        expect(alert).toHaveTextContent(words);
        expect(alert).toHaveTextContent("Every reward keeps its key.");
        await user.click(tick());
        await user.click(giveButton("Give 1 reward"));
        expect(
          await screen.findByText(
            `Given. 1 reward (30.00 THB) is scheduled for 20/11/2026 · 10:00 and goes into the wallet then. Logged as given by admin.ad. ${SCHEDULED_GUARD_EACH}`,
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
          `1 reward was already scheduled by an earlier send and not scheduled again. Logged as given by admin.ad. ${SCHEDULED_GUARD_EACH}`,
        ),
      ).toBeInTheDocument();
    });

    it("a later reward the server paid shows Now, not Scheduled, and the summary counts given now and not given apart (#5421, the 2b-1 review INFO-2)", async () => {
      mocks.giveRewardList.mockImplementationOnce(
        async (rows: AdminV2RewardGiveRow[]) =>
          answerFor(rows, { [MEMBER_B]: { code: "wallet_frozen" } }),
      );
      const user = userEvent.setup();
      renderPage();
      await fillSettings(user);
      setPaid("2026-11-20", "10:00");
      await addReward(user, MEMBER_A);
      setPaid("", "");
      await addReward(user, MEMBER_B);
      expect(within(ready()).getByText("Scheduled")).toBeInTheDocument();
      await user.click(tick());
      await user.click(giveButton("Give 2 rewards"));
      expect(
        await screen.findByText(
          "1 given now, 1 not given. Each reward's answer is on its card below.",
        ),
      ).toBeInTheDocument();
      const list = within(ready());
      expect(list.queryByText("Scheduled")).toBeNull();
      expect(list.queryByText("20/11/2026 · 10:00")).toBeNull();
      expect(list.getAllByText("Now")).toHaveLength(2);
    });
  });

  describe("Pay now instead (#5421)", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("a later reward sent with no clear answer, its paid time more than 5 minutes past, says so with its time; Pay now instead sends that reward alone under the same key with no pay_at, saved as pay now before the request leaves, and done follows the proven answer", async () => {
      keepRows([STUCK]);
      const seen: { list: unknown } = { list: null };
      mocks.giveRewardList.mockImplementationOnce(
        async (rows: AdminV2RewardGiveRow[]) => {
          seen.list = savedList();
          return answerFor(rows);
        },
      );
      const user = userEvent.setup();
      renderPage();
      const list = await screen.findByRole("region", { name: "Ready to give" });
      expect(
        within(list).getByText(
          `No clear answer yet, so it may have been given. ${payNowWay(formatDateTimeLine(LATE_ISO))}`,
        ),
      ).toBeInTheDocument();
      await user.click(payNowButton(MEMBER_A));
      expect(await screen.findByText(DONE_ONE_NOW)).toBeInTheDocument();
      expect(mocks.giveRewardList).toHaveBeenCalledTimes(1);
      expect(sentRows()).toEqual([STUCK_PAID_NOW]);
      expect(mocks.giveRewardList.mock.calls[0]?.[1]).toBe("admin-1");
      expect(seen.list).toMatchObject({
        rows: [
          {
            id: "row-late",
            key: "admin-reward:kept-late",
            sent: true,
            payNow: true,
            answer: null,
          },
        ],
      });
    });

    it("shows Pay now instead only once the paid time is more than 5 minutes past by this browser's clock, and never for a reward that pays now", async () => {
      keepRows([
        {
          ...STUCK,
          id: "row-just",
          pay_at: JUST_PAST,
          key: "admin-reward:kept-just",
        },
        {
          id: "row-now",
          user: MEMBER_B,
          pay_at: null,
          key: "admin-reward:kept-now",
          sent: true,
          answer: null,
        },
      ]);
      const first = renderPage();
      await screen.findByRole("region", { name: "Ready to give" });
      expect(
        within(ready()).queryByRole("button", {
          name: /^Pay now instead for /,
        }),
      ).toBeNull();
      first.unmount();
      vi.setSystemTime(new Date(NOW.getTime() + 1));
      renderPage();
      await screen.findByRole("region", { name: "Ready to give" });
      expect(payNowButton(MEMBER_A)).toBeEnabled();
      expect(
        within(ready()).queryByRole("button", {
          name: `Pay now instead for ${MEMBER_B}`,
        }),
      ).toBeNull();
    });

    it("a double press of Pay now instead sends one request", async () => {
      keepRows([STUCK]);
      mocks.giveRewardList.mockImplementation(
        async (rows: AdminV2RewardGiveRow[]) => answerFor(rows),
      );
      renderPage();
      await screen.findByRole("region", { name: "Ready to give" });
      const button = payNowButton(MEMBER_A);
      // One act: both clicks land before React re-renders the button as off,
      // so only the ref set in the click handler can stop the second send.
      act(() => {
        fireEvent.click(button);
        fireEvent.click(button);
      });
      expect(await screen.findByText(DONE_ONE_NOW)).toBeInTheDocument();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(mocks.giveRewardList).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("two tabs pressing Pay now instead send one request: the second is told the list changed", async () => {
      // One task at a time, as the browser-wide Web Lock runs them.
      let chain: Promise<unknown> = Promise.resolve();
      Object.defineProperty(window.navigator, "locks", {
        configurable: true,
        value: {
          request: (
            _name: string,
            _options: unknown,
            task: () => Promise<unknown>,
          ) => {
            const run = chain.then(task);
            chain = run.catch(() => undefined);
            return run;
          },
        },
      });
      keepRows([STUCK]);
      mocks.giveRewardList.mockImplementation(
        async (rows: AdminV2RewardGiveRow[]) => answerFor(rows),
      );
      const user = userEvent.setup();
      const one = within(renderPage().container);
      const two = within(renderPage().container);
      const name = `Pay now instead for ${MEMBER_A}`;
      await user.click(await one.findByRole("button", { name }));
      expect(await one.findByText(DONE_ONE_NOW)).toBeInTheDocument();
      await user.click(await two.findByRole("button", { name }));
      expect(await two.findByRole("alert")).toHaveTextContent(
        "This list changed in another tab. Check it below, then press Give again.",
      );
      // #5421 review round 1, L6: the second tab reads the list again, so it
      // shows the first tab's answer and no stale Pay now instead.
      expect(await two.findByText(DONE_ONE_NOW)).toBeInTheDocument();
      expect(two.queryByRole("button", { name })).toBeNull();
      expect(mocks.giveRewardList).toHaveBeenCalledTimes(1);
    });

    it("key_conflict on Pay now instead is kept earlier: done, its key kept, nothing can send it again, and a new list can start", async () => {
      keepRows([STUCK]);
      mocks.giveRewardList.mockImplementationOnce(
        async (rows: AdminV2RewardGiveRow[]) =>
          answerFor(rows, { [MEMBER_A]: { code: "key_conflict" } }),
      );
      const user = userEvent.setup();
      renderPage();
      await user.click(
        await screen.findByRole("button", {
          name: `Pay now instead for ${MEMBER_A}`,
        }),
      );
      expect(await screen.findByText(KEPT_EARLIER_DONE)).toBeInTheDocument();
      expect(savedList()).toMatchObject({
        rows: [
          {
            key: "admin-reward:kept-late",
            sent: true,
            payNow: true,
            answer: { outcome: "not_given", code: "key_conflict" },
          },
        ],
      });
      expect(
        screen.queryByRole("button", { name: /^Pay now instead for / }),
      ).toBeNull();
      expect(
        screen.queryByRole("region", { name: "Ready to give" }),
      ).toBeNull();
      await user.click(
        screen.getByRole("button", { name: "Start a new list" }),
      );
      await waitFor(() =>
        expect(window.localStorage.getItem(LIST_KEY)).toBeNull(),
      );
      expect(mocks.giveRewardList).toHaveBeenCalledTimes(1);
    });

    it("a refused list names each member Pay now instead can pay, instead of the server's Row N, and points at Pay now instead or Given rewards (the 2b-1 review, LOW-3)", async () => {
      state.schedule = "on";
      const due = new Date(NOW.getTime() + 10 * 60_000);
      const pad = (value: number) => String(value).padStart(2, "0");
      mocks.giveRewardList
        .mockRejectedValueOnce(new Error(NO_ANSWER))
        .mockRejectedValueOnce(
          refusedList(
            "Row 1: pay_at must be now or later. Nothing in the list was given.",
            400,
          ),
        )
        .mockImplementationOnce(async (rows: AdminV2RewardGiveRow[]) =>
          answerFor(rows),
        );
      const user = userEvent.setup();
      renderPage();
      await fillSettings(user);
      setPaid(
        `${due.getFullYear()}-${pad(due.getMonth() + 1)}-${pad(due.getDate())}`,
        `${pad(due.getHours())}:${pad(due.getMinutes())}`,
      );
      await addReward(user, MEMBER_A);
      await user.click(tick());
      await user.click(giveButton("Give 1 reward"));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Some rewards may have been given.",
      );
      // 16 minutes on, its paid time is 6 minutes past: the server refuses it again.
      vi.setSystemTime(new Date(NOW.getTime() + 16 * 60_000));
      await user.click(tick());
      await user.click(giveButton("Give 1 reward"));
      await waitFor(() =>
        expect(screen.getByRole("alert")).toHaveTextContent(
          `Nothing in the list was given. Every reward keeps its key. ${stuckWay("somchai.k")}`,
        ),
      );
      expect(screen.getByRole("alert")).not.toHaveTextContent("Row 1");
      expect(
        within(ready()).getByText(
          `No clear answer yet, so it may have been given. ${payNowWay(formatDateTimeLine(due))}`,
        ),
      ).toBeInTheDocument();
      await user.click(payNowButton("somchai.k"));
      expect(await screen.findByText(DONE_ONE_NOW)).toBeInTheDocument();
      const [first, second, third] = [0, 1, 2].map((call) => sentRows(call)[0]);
      expect(first?.pay_at).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00[+-]\d{2}:\d{2}$/,
      );
      expect(second).toEqual(first);
      expect(third?.key).toBe(first?.key);
      expect("pay_at" in (third ?? {})).toBe(false);
    });

    it("a Pay now instead refused before any write changes nothing: the alert says this press paid nothing and never to give it by hand, and the key and the button stay (#5421 review round 2, M1)", async () => {
      keepRows([STUCK]);
      mocks.giveRewardList.mockRejectedValueOnce(
        refusedList(LIST_OFF, 503, "REWARD_BATCH_DISABLED"),
      );
      const user = userEvent.setup();
      const client = makeTestQueryClient();
      const invalidate = vi.spyOn(client, "invalidateQueries");
      renderPage(client);
      await user.click(
        await screen.findByRole("button", {
          name: `Pay now instead for ${MEMBER_A}`,
        }),
      );
      // The review's path to paying twice: the key held nothing, so Given
      // rewards shows nothing, yet the next Pay now pays it. The words say
      // so, and never that nothing was paid.
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(
        `${LIST_OFF} This press paid nothing, and the reward keeps its key. Press Pay now instead again once the cause is fixed. To see whether an earlier send gave it, ${FIND_IT}. ${MAY_STILL_PAY}`,
      );
      expect(alert).not.toHaveTextContent("Nothing was paid");
      expect(savedList()).toMatchObject({
        rows: [
          {
            key: "admin-reward:kept-late",
            sent: true,
            payNow: false,
            answer: null,
          },
        ],
      });
      expect(payNowButton(MEMBER_A)).toBeEnabled();
      // A switch refusal reads the switches again (#5421 review round 1, L4).
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: ["admin", "feature-status"],
      });
    });

    it("a lost Pay now instead answer keeps the key and the mark: the card and the tick say it pays now, and the next Give sends the same key with no pay_at", async () => {
      keepRows([STUCK]);
      mocks.giveRewardList
        .mockRejectedValueOnce(new Error(NO_ANSWER))
        .mockImplementationOnce(async (rows: AdminV2RewardGiveRow[]) =>
          answerFor(rows),
        );
      const user = userEvent.setup();
      renderPage();
      await user.click(
        await screen.findByRole("button", {
          name: `Pay now instead for ${MEMBER_A}`,
        }),
      );
      expect(await screen.findByRole("alert")).toHaveTextContent(
        `${NO_ANSWER} It may have been paid. Press Pay now instead again: it is sent with the same key and no paid time, and never pays twice. ${CHECK_IT}`,
      );
      const list = within(ready());
      expect(
        list.getByText(
          `Sent to pay now with no clear answer yet, so it may have been given. Give the list again or press Pay now instead: it is sent with the same key and no paid time, and never pays twice. ${CHECK_IT}`,
        ),
      ).toBeInTheDocument();
      // #5421 review round 1, L3: sent to pay now, so its Paid date is Now.
      expect(list.getByText("Now")).toBeInTheDocument();
      expect(list.queryByText("Scheduled")).toBeNull();
      expect(list.queryByText(formatDateTimeLine(LATE_ISO))).toBeNull();
      expect(
        list.getByText(
          "I checked the member, the type, the amount and the reason. It goes into the member's wallet now, and this can't be undone here.",
        ),
      ).toBeInTheDocument();
      await user.click(tick());
      await user.click(giveButton("Give 1 reward"));
      expect(await screen.findByText(DONE_ONE_NOW)).toBeInTheDocument();
      expect(sentRows(0)).toEqual([STUCK_PAID_NOW]);
      expect(sentRows(1)).toEqual([STUCK_PAID_NOW]);
    });

    it("Pay now instead sends only its reward: a card not sent yet stays, and the next Give sends it (#5421 review round 1, L6)", async () => {
      keepRows([STUCK]);
      mocks.giveRewardList.mockImplementation(
        async (rows: AdminV2RewardGiveRow[]) => answerFor(rows),
      );
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole("region", { name: "Ready to give" });
      await fillSettings(user);
      await addReward(user, MEMBER_B);
      await user.click(payNowButton(MEMBER_A));
      expect(await screen.findByText(DONE_ONE_NOW)).toBeInTheDocument();
      expect(sentRows(0)).toEqual([STUCK_PAID_NOW]);
      expect(
        within(ready()).getByRole("button", {
          name: "Remove twin.a from the list",
        }),
      ).toBeEnabled();
      await user.click(tick());
      await user.click(giveButton("Give 1 reward"));
      await waitFor(() =>
        expect(mocks.giveRewardList).toHaveBeenCalledTimes(2),
      );
      expect(sentRows(1).map((row) => row.user)).toEqual([MEMBER_B]);
      expect(sentRows(1)[0]?.key).not.toBe(STUCK_PAID_NOW.key);
    });

    it("a card kept earlier keeps its paid time with no pill, and says where Given rewards shows it, by the filter on this page (#5421 review round 1, L3 and L5)", async () => {
      keepRows([
        {
          ...STUCK,
          payNow: true,
          answer: { outcome: "not_given", code: "key_conflict" },
        },
        {
          id: "row-b",
          user: MEMBER_B,
          pay_at: null,
          key: "admin-reward:kept-b",
          sent: true,
          answer: null,
        },
      ]);
      const user = userEvent.setup();
      renderPage();
      const list = within(
        await screen.findByRole("region", { name: "Ready to give" }),
      );
      expect(
        list.getByText(
          `Kept earlier: an earlier send already holds this reward under its key, so it was not paid now and is never sent again. It may still be scheduled, waiting to pay: ${FIND_IT}. ${DO_NOT_GIVE_AGAIN}`,
        ),
      ).toBeInTheDocument();
      expect(list.getByText(formatDateTimeLine(LATE_ISO))).toBeInTheDocument();
      expect(list.queryByText("Scheduled")).toBeNull();
      expect(list.getAllByText("Now")).toHaveLength(1);
      // The words name controls this page draws: More filters, then Status,
      // whose All statuses lists every reward and payout.
      const given = screen.getByRole("region", { name: "Given rewards" });
      await user.click(
        within(given).getByRole("button", { name: "More filters" }),
      );
      const status = within(given).getByRole("combobox", { name: "Status" });
      expect(
        within(status).getByRole("option", { name: "All statuses" }),
      ).toBeInTheDocument();
      expect(
        within(status).getByRole("option", { name: "Scheduled" }),
      ).toBeInTheDocument();
    });
  });

  describe("a reward that may have paid never stops this browser giving (#5421 review round 1)", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("with paying later off, a later reward sent again and answered not given before its paid time is held back: Give sends the other rewards, and it keeps its key (L4)", async () => {
      keepRows([RETRIED_LATER]);
      mocks.giveRewardList.mockImplementation(
        async (rows: AdminV2RewardGiveRow[]) => answerFor(rows),
      );
      const user = userEvent.setup();
      renderPage();
      const list = within(
        await screen.findByRole("region", { name: "Ready to give" }),
      );
      expect(list.getByText(LIST_PENDING_HELD)).toBeInTheDocument();
      expect(list.getByText(LIST_HELD)).toBeInTheDocument();
      expect(
        list.getByText(
          `Not given: the member's wallet is frozen. An earlier send had no clear answer, so it may have been given. ${HELD_SENT}`,
        ),
      ).toBeInTheDocument();
      expect(
        list.getByRole("button", { name: `Remove ${MEMBER_A} from the list` }),
      ).toBeDisabled();
      // Nothing to tick or give while it is the only reward; Clear list stays.
      expect(list.queryByRole("checkbox")).toBeNull();
      expect(list.queryByRole("button", { name: /^Give / })).toBeNull();
      expect(list.getByRole("button", { name: "Clear list" })).toBeEnabled();
      await fillSettings(user);
      await addReward(user, MEMBER_B);
      await user.click(tick());
      await user.click(giveButton("Give 1 reward"));
      expect(
        await screen.findByText(
          `1 given now, 1 held back while paying later is off. Each reward's answer is on its card below. ${SUMMARY_MAY_STILL_PAY}`,
        ),
      ).toBeInTheDocument();
      expect(mocks.giveRewardList).toHaveBeenCalledTimes(1);
      expect(sentRows().map((row) => row.user)).toEqual([MEMBER_B]);
      expect(savedList()).toMatchObject({
        rows: [
          {
            id: "row-retried",
            key: "admin-reward:kept-retried",
            sent: true,
            payNow: false,
            answer: { outcome: "not_given", code: "wallet_frozen" },
          },
          { intent: { user: MEMBER_B }, answer: { outcome: "paid" } },
        ],
      });
    });

    it("Clear list keeps the held reward with its key and clears the rest; once paying later is back on, Give sends it with the same key and its paid time (L4)", async () => {
      keepRows([
        RETRIED_LATER,
        {
          id: "row-paid",
          user: MEMBER_B,
          pay_at: null,
          key: "admin-reward:kept-paid",
          sent: true,
          answer: {
            outcome: "paid",
            record_id: "665f0c0ffee0d00000000009",
            replayed: false,
          },
        },
      ]);
      mocks.giveRewardList.mockImplementation(
        async (rows: AdminV2RewardGiveRow[]) => laterAnswerFor(rows),
      );
      const user = userEvent.setup();
      const first = renderPage();
      const list = await screen.findByRole("region", { name: "Ready to give" });
      await user.click(
        within(list).getByRole("button", { name: "Clear list" }),
      );
      const notice = await screen.findByText(CLEARED_ONE);
      await waitFor(() => expect(document.activeElement).toBe(notice));
      expect(savedList()).toMatchObject({
        rows: [{ id: "row-retried", key: "admin-reward:kept-retried" }],
      });
      expect((savedList() as { rows: unknown[] } | null)?.rows).toHaveLength(1);
      expect(mocks.giveRewardList).not.toHaveBeenCalled();
      first.unmount();
      state.schedule = "on";
      renderPage();
      await screen.findByRole("region", { name: "Ready to give" });
      await user.click(tick());
      await user.click(giveButton("Give 1 reward"));
      expect(
        await screen.findByText(
          `Given. 1 reward (30.00 THB) is scheduled for ${formatDateTimeLine("2026-11-04T06:00:00.000Z")} and goes into the wallet then. Logged as given by admin.ad. ${SCHEDULED_GUARD_EACH}`,
        ),
      ).toBeInTheDocument();
      expect(sentRows()).toEqual([
        {
          key: "admin-reward:kept-retried",
          user: MEMBER_A,
          reward_kind: "giveaway",
          reason: REASON,
          amount: "30",
          currency: "THB",
          pay_at: "2026-11-04T13:00:00+07:00",
        },
      ]);
    });

    it("a list refused because paying later is off reads the switches again, and says the later rewards are held back while the others can be given (L4)", async () => {
      state.schedule = "on";
      keepRows([RETRIED_LATER]);
      mocks.giveRewardList.mockRejectedValueOnce(
        refusedList(SCHEDULE_OFF, 503, "REWARD_SCHEDULE_DISABLED"),
      );
      const user = userEvent.setup();
      const client = makeTestQueryClient();
      const invalidate = vi.spyOn(client, "invalidateQueries");
      renderPage(client);
      await screen.findByRole("region", { name: "Ready to give" });
      await fillSettings(user);
      await addReward(user, MEMBER_B);
      await user.click(tick());
      await user.click(giveButton("Give 2 rewards"));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        `${SCHEDULE_OFF} Every reward keeps its key. While paying later is off, a reward that pays later is held back in the list with its key, and the other rewards can still be given: give the list again.`,
      );
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: ["admin", "feature-status"],
      });
    });

    it("a refusal about another reward keeps Fix the cause or remove rewards, names the server's Row N, and still points at Pay now instead (probe B, L2)", async () => {
      state.schedule = "on";
      keepRows([
        STUCK,
        {
          id: "row-b",
          user: MEMBER_B,
          pay_at: null,
          key: "admin-reward:kept-b",
          sent: false,
          answer: null,
        },
      ]);
      mocks.giveRewardList.mockRejectedValueOnce(
        refusedList(
          "Row 2: A reward is at most 10,000.00 THB or 300.00 USD. Nothing in the list was given.",
          400,
          "REWARD_OVER_CAP",
        ),
      );
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole("region", { name: "Ready to give" });
      await user.click(tick());
      await user.click(giveButton("Give 2 rewards"));
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(
        `${MEMBER_B}: A reward is at most 10,000.00 THB or 300.00 USD. Nothing in the list was given. Every reward keeps its key. Fix the cause or remove rewards, then give the list again. ${stuckWay(MEMBER_A)}`,
      );
      expect(alert).not.toHaveTextContent("Row 2");
    });

    it("a list refused because giving a list is off never points at Pay now instead, which that switch refuses too (L2)", async () => {
      keepRows([STUCK]);
      mocks.giveRewardList.mockRejectedValueOnce(
        refusedList(LIST_OFF, 503, "REWARD_BATCH_DISABLED"),
      );
      state.schedule = "on";
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole("region", { name: "Ready to give" });
      await user.click(tick());
      await user.click(giveButton("Give 1 reward"));
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(
        `${LIST_OFF} Every reward keeps its key. Fix the cause, then give the list again.`,
      );
      expect(alert).not.toHaveTextContent("Pay now instead");
    });
  });

  describe("#5421 review round 2", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** Member B's reward that pays now, sent with no clear answer: Give can send it. */
    const WAITING_NOW: KeptRow = {
      id: "row-now",
      user: MEMBER_B,
      pay_at: null,
      key: "admin-reward:kept-now",
      sent: true,
      answer: null,
    };
    const RETRIED_HELD_UNKNOWN = `Not given: the member's wallet is frozen. An earlier send had no clear answer, so it may have been given. ${HELD_SENT_UNKNOWN}`;

    it("while the switch read has failed, a later reward is still held, the words say this page cannot tell rather than that the server switched it off, and the other rewards are given (L1)", async () => {
      state.list = "error";
      keepRows([RETRIED_LATER, WAITING_NOW]);
      mocks.giveRewardList.mockImplementation(
        async (rows: AdminV2RewardGiveRow[]) => answerFor(rows),
      );
      const user = userEvent.setup();
      renderPage();
      const list = within(
        await screen.findByRole("region", { name: "Ready to give" }),
      );
      expect(list.getByText(LIST_HELD_UNKNOWN)).toBeInTheDocument();
      expect(list.getByText(RETRIED_HELD_UNKNOWN)).toBeInTheDocument();
      expect(list.queryByText(LIST_HELD)).toBeNull();
      expect(
        screen.queryByText(/Paying later is switched off on the server/),
      ).toBeNull();
      await user.click(tick());
      await user.click(giveButton("Give 1 reward"));
      expect(
        await screen.findByText(
          `1 given now, 1 held back while this page cannot tell whether paying later is on. Each reward's answer is on its card below. ${SUMMARY_MAY_STILL_PAY}`,
        ),
      ).toBeInTheDocument();
      expect(sentRows().map((row) => row.user)).toEqual([MEMBER_B]);
      expect(savedList()).toMatchObject({
        rows: [
          {
            id: "row-retried",
            key: "admin-reward:kept-retried",
            sent: true,
            answer: { outcome: "not_given", code: "wallet_frozen" },
          },
          { id: "row-now", answer: { outcome: "paid" } },
        ],
      });
    });

    it("while the switch read is still loading, a later reward is held with the same words, and nothing can send it (L1)", async () => {
      state.list = "loading";
      keepRows([RETRIED_LATER]);
      renderPage();
      const list = within(
        await screen.findByRole("region", { name: "Ready to give" }),
      );
      expect(list.getByText(LIST_HELD_UNKNOWN)).toBeInTheDocument();
      expect(list.getByText(RETRIED_HELD_UNKNOWN)).toBeInTheDocument();
      expect(list.queryByText(LIST_HELD)).toBeNull();
      expect(
        screen.queryByText(/Paying later is switched off on the server/),
      ).toBeNull();
      expect(list.queryByRole("checkbox")).toBeNull();
      expect(list.getByRole("button", { name: "Clear list" })).toBeEnabled();
      expect(mocks.giveRewardList).not.toHaveBeenCalled();
    });

    it("a tick for the rewards Give sends is cleared when the switch read changes which rewards those are, so one press never sends a reward that was not ticked (L2)", async () => {
      keepRows([RETRIED_LATER]);
      mocks.giveRewardList.mockImplementation(
        async (rows: AdminV2RewardGiveRow[]) => laterAnswerFor(rows),
      );
      const user = userEvent.setup();
      const client = makeTestQueryClient();
      const view = renderPage(client);
      await screen.findByRole("region", { name: "Ready to give" });
      await fillSettings(user);
      await addReward(user, MEMBER_B);
      await user.click(tick());
      expect(giveButton("Give 1 reward")).toBeEnabled();
      // The switch read settles on paying later: the held reward is sent too.
      state.schedule = "on";
      view.rerender(
        <QueryClientProvider client={client}>
          <RewardsPage />
        </QueryClientProvider>,
      );
      expect(giveButton("Give 2 rewards")).toBeDisabled();
      expect(tick()).not.toBeChecked();
      expect(
        within(ready()).getByText(
          "I checked both members, types, amounts, reasons and paid dates. Each reward goes into its member's wallet on its paid date, and this can't be undone here.",
        ),
      ).toBeInTheDocument();
      expect(mocks.giveRewardList).not.toHaveBeenCalled();
      // Ticked for both, one press sends both: the held reward with its key
      // and its paid time.
      await user.click(tick());
      await user.click(giveButton("Give 2 rewards"));
      await waitFor(() =>
        expect(mocks.giveRewardList).toHaveBeenCalledTimes(1),
      );
      expect(
        sentRows().map((row) => [row.user, row.key, row.pay_at ?? null]),
      ).toEqual([
        [MEMBER_A, "admin-reward:kept-retried", "2026-11-04T13:00:00+07:00"],
        [MEMBER_B, expect.stringMatching(/^admin-reward:/), null],
      ]);
    });
  });

  describe("#5532 (the #5515 review, round 3)", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /**
     * Member A's later reward sent with no clear answer, its paid time 4
     * minutes before this browser's clock: 6 minutes before the server's,
     * which is 2 minutes ahead.
     */
    const SLOW_STUCK: KeptRow = {
      ...STUCK,
      id: "row-slow",
      pay_at: "2026-11-04T11:56:00+07:00",
      key: "admin-reward:kept-slow",
    };

    it("with this browser's clock 2 minutes behind the server, a refused Give names the stuck reward and shows its Pay now instead; once it is paid, Give sends the other rewards (L2)", async () => {
      state.schedule = "on";
      keepRows([SLOW_STUCK]);
      mocks.giveRewardList
        .mockRejectedValueOnce(
          refusedList(
            "Row 1: pay_at must be now or later. Nothing in the list was given.",
            400,
          ),
        )
        .mockImplementation(async (rows: AdminV2RewardGiveRow[]) =>
          answerFor(rows),
        );
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole("region", { name: "Ready to give" });
      // By this browser's clock the paid time passed only 4 minutes ago.
      expect(
        within(ready()).queryByRole("button", {
          name: /^Pay now instead for /,
        }),
      ).toBeNull();
      await fillSettings(user);
      await addReward(user, MEMBER_B);
      await user.click(tick());
      await user.click(giveButton("Give 2 rewards"));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(
        `Nothing in the list was given. Every reward keeps its key. ${stuckWay(MEMBER_A)}`,
      );
      expect(
        within(ready()).getByText(
          `No clear answer yet, so it may have been given. ${payNowWay(formatDateTimeLine("2026-11-04T04:56:00.000Z"))}`,
        ),
      ).toBeInTheDocument();
      // The server's refusal showed it, not this browser's clock.
      expect(Date.now()).toBe(NOW.getTime());
      await user.click(payNowButton(MEMBER_A));
      expect(
        await screen.findByText(
          "1 given now, 1 not sent yet. Each reward's answer is on its card below.",
        ),
      ).toBeInTheDocument();
      expect(sentRows(1)).toEqual([
        { ...STUCK_PAID_NOW, key: "admin-reward:kept-slow" },
      ]);
      await user.click(tick());
      await user.click(giveButton("Give 1 reward"));
      expect(await screen.findByText(DONE_TWO)).toBeInTheDocument();
      expect(mocks.giveRewardList).toHaveBeenCalledTimes(3);
      expect(sentRows(2).map((row) => row.user)).toEqual([MEMBER_B]);
      expect(sentRows(2)[0]?.key).toBe(sentRows(0)[1]?.key);
    });

    it("a Give refused while the list keeps a reward an earlier send may have given says this press gave nothing, names that reward, where Given rewards shows it, and not to give it again by hand (L1)", async () => {
      state.schedule = "on";
      keepRows([RETRIED_LATER]);
      mocks.giveRewardList.mockRejectedValueOnce(
        refusedList(LIST_OFF, 503, "REWARD_BATCH_DISABLED"),
      );
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole("region", { name: "Ready to give" });
      await fillSettings(user);
      await addReward(user, MEMBER_B);
      await user.click(tick());
      await user.click(giveButton("Give 2 rewards"));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(
        `${LIST_OFF} Every reward keeps its key. Fix the cause or remove rewards, then give the list again. This press gave nothing, but the reward for ${MEMBER_A} may have been given by an earlier send that had no clear answer. To see whether it was given, ${FIND_IT}. ${MAY_STILL_PAY}`,
      );
      await waitFor(() => expect(document.activeElement).toBe(alert));
    });

    it("after a Pay now answered not given, the summary counts that reward as not given this time but maybe given by an earlier send, and ends with where Given rewards shows it and the guard (L1)", async () => {
      keepRows([STUCK]);
      mocks.giveRewardList.mockImplementationOnce(
        async (rows: AdminV2RewardGiveRow[]) =>
          answerFor(rows, { [MEMBER_A]: { code: "wallet_frozen" } }),
      );
      const user = userEvent.setup();
      renderPage();
      await user.click(
        await screen.findByRole("button", {
          name: `Pay now instead for ${MEMBER_A}`,
        }),
      );
      const summary = await screen.findByText(
        `1 not given this time but maybe given by an earlier send. Each reward's answer is on its card below. ${SUMMARY_MAY_STILL_PAY}`,
      );
      await waitFor(() => expect(document.activeElement).toBe(summary));
      expect(screen.queryByText(/^1 not given\./)).toBeNull();
    });

    it("a lost Pay now on a retry answered not given says it was sent to pay now with no clear answer, never the earlier not given, and it stays unresolved (P41)", async () => {
      keepRows([
        { ...STUCK, answer: { outcome: "not_given", code: "wallet_frozen" } },
      ]);
      mocks.giveRewardList.mockRejectedValueOnce(new Error(NO_ANSWER));
      const user = userEvent.setup();
      renderPage();
      await user.click(
        await screen.findByRole("button", {
          name: `Pay now instead for ${MEMBER_A}`,
        }),
      );
      expect(await screen.findByRole("alert")).toHaveTextContent(
        `${NO_ANSWER} It may have been paid.`,
      );
      const list = within(ready());
      expect(
        list.getByText(
          `Sent to pay now with no clear answer yet, so it may have been given. Give the list again or press Pay now instead: it is sent with the same key and no paid time, and never pays twice. ${CHECK_IT}`,
        ),
      ).toBeInTheDocument();
      expect(
        list.queryByText(/^Not given: the member's wallet is frozen/),
      ).toBeNull();
      expect(
        list.getByRole("button", { name: `Remove ${MEMBER_A} from the list` }),
      ).toBeDisabled();
      expect(savedList()).toMatchObject({
        rows: [
          {
            key: "admin-reward:kept-late",
            sent: true,
            payNow: true,
            answer: null,
          },
        ],
      });
    });

    /** Later, sent with no clear answer, 4 minutes past by this browser's clock (6 by the server's). */
    const SLOW_KEPT: KeptRow = {
      id: "row-slow",
      user: MEMBER_A,
      pay_at: "2026-11-04T11:56:00+07:00",
      key: "admin-reward:kept-slow",
      sent: true,
      answer: null,
    };
    const PAST_ROW1 =
      "Row 1: pay_at must be now or later. Nothing in the list was given.";
    /** A refused Give's words for one reward an earlier send may have given. */
    const unsureOne = (name: string) =>
      `This press gave nothing, but the reward for ${name} may have been given by an earlier send that had no clear answer. To see whether it was given, ${FIND_IT}. ${MAY_STILL_PAY}`;

    it("Row N counts only the rows sent: a reward done earlier and listed first never takes the proof (round 2, L2)", async () => {
      state.schedule = "on";
      keepRows([
        {
          id: "row-done",
          user: MEMBER_B,
          pay_at: LATE,
          key: "admin-reward:kept-done",
          sent: true,
          payNow: true,
          answer: {
            outcome: "paid",
            record_id: "665f0c0ffee0d00000000009",
            replayed: false,
          },
        },
        SLOW_KEPT,
      ]);
      mocks.giveRewardList.mockRejectedValueOnce(refusedList(PAST_ROW1, 400));
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole("region", { name: "Ready to give" });
      expect(
        within(ready()).queryByRole("button", {
          name: `Pay now instead for ${MEMBER_A}`,
        }),
      ).toBeNull();
      await user.click(tick());
      await user.click(giveButton("Give 1 reward"));
      const alert = await screen.findByRole("alert");
      expect(sentRows(0).map((row) => row.user)).toEqual([MEMBER_A]);
      expect(alert.textContent).toBe(
        `Nothing in the list was given. Every reward keeps its key. ${stuckWay(MEMBER_A)}`,
      );
      expect(payNowButton(MEMBER_A)).toBeEnabled();
    });

    it("the proof is for the refused reward alone: a later reward whose time has not passed gets no Pay now and is not called past (round 2, L1)", async () => {
      state.schedule = "on";
      keepRows([
        SLOW_KEPT,
        {
          id: "row-future",
          user: MEMBER_B,
          pay_at: "2026-11-04T13:00:00+07:00",
          key: "admin-reward:kept-future",
          sent: true,
          answer: null,
        },
      ]);
      mocks.giveRewardList.mockRejectedValueOnce(refusedList(PAST_ROW1, 400));
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole("region", { name: "Ready to give" });
      await user.click(tick());
      await user.click(giveButton("Give 2 rewards"));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(
        `Nothing in the list was given. Every reward keeps its key. ${stuckWay(MEMBER_A)} ${unsureOne(MEMBER_B)}`,
      );
      expect(payNowButton(MEMBER_A)).toBeEnabled();
      expect(
        within(ready()).queryByRole("button", {
          name: `Pay now instead for ${MEMBER_B}`,
        }),
      ).toBeNull();
      // Only the refused reward's card says its paid time has passed.
      expect(
        within(ready()).getAllByText(/has passed: press Pay now instead/),
      ).toHaveLength(1);
    });

    it("a refused Give names a held reward an earlier send may have given, though this press did not send it (round 2, L3)", async () => {
      keepRows([
        {
          id: "row-held",
          user: MEMBER_A,
          pay_at: "2026-11-04T13:00:00+07:00",
          key: "admin-reward:kept-held",
          sent: true,
          answer: null,
        },
      ]);
      mocks.giveRewardList.mockRejectedValueOnce(
        refusedList(LIST_OFF, 503, "REWARD_BATCH_DISABLED"),
      );
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole("region", { name: "Ready to give" });
      await fillSettings(user);
      await addReward(user, MEMBER_B);
      await user.click(tick());
      await user.click(giveButton("Give 1 reward"));
      const alert = await screen.findByRole("alert");
      expect(sentRows(0).map((row) => row.user)).toEqual([MEMBER_B]);
      expect(alert.textContent).toBe(
        `${LIST_OFF} Every reward keeps its key. Fix the cause or remove rewards, then give the list again. ${unsureOne(MEMBER_A)}`,
      );
    });

    it("after a Pay now answered key_conflict, the summary says where Given rewards shows the reward kept earlier and not to give it again by hand (round 2, M1)", async () => {
      keepRows([
        STUCK,
        {
          id: "row-not-sent",
          user: MEMBER_B,
          pay_at: null,
          key: "admin-reward:kept-not-sent",
          sent: false,
          answer: null,
        },
      ]);
      mocks.giveRewardList.mockImplementationOnce(
        async (rows: AdminV2RewardGiveRow[]) =>
          answerFor(rows, { [MEMBER_A]: { code: "key_conflict" } }),
      );
      const user = userEvent.setup();
      renderPage();
      await user.click(
        await screen.findByRole("button", {
          name: `Pay now instead for ${MEMBER_A}`,
        }),
      );
      const summary = await screen.findByText(
        `1 kept earlier, 1 not sent yet. Each reward's answer is on its card below. ${SUMMARY_KEPT_EARLIER}`,
      );
      await waitFor(() => expect(document.activeElement).toBe(summary));
    });
  });
});
