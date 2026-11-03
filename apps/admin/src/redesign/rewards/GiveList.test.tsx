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
});
