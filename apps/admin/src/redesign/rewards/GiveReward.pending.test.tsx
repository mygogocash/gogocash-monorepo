// @vitest-environment happy-dom
/**
 * Page 4, Give a reward: a reward waiting for an answer (#5377).
 *
 * - Item 1: a compensation the classic form left waiting gets a replay-only
 *   Retry on this page. It resends exactly the stored reward with its stored
 *   key, and this page never stages a new key for a compensation.
 * - Item 2: the card's own same-reference read says when it is checking, and
 *   when it could not check.
 * - Item 5: the waiting card follows other tabs, and a send of a waiting
 *   reward is refused inside the browser-wide lock unless that very command
 *   is still the pending one, so a stale tab never mints a second key for a
 *   reward that may be paid. The guard follows the classic form's (#5383).
 */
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

import type { AdminV2MemberLookupHit } from "@gogocash/contracts";

import {
  REWARD_GRANT_COMMAND_STORAGE_KEY,
  stageDurableRewardGrantCommand,
  type RewardGrantPayload,
} from "@/lib/rewardGrantCommand";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

import GiveReward from "./GiveReward";
import { MEMBER_A, lookupHit } from "./rewardsFixtures";

const mocks = vi.hoisted(() => ({
  createConversionReward: vi.fn(),
  getRewardHistory: vi.fn(),
  lookupMember: vi.fn(),
  onGiven: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  default: { createConversionReward: mocks.createConversionReward },
}));

vi.mock("@/lib/api/adminModulesApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/adminModulesApi")>()),
  getRewardHistory: mocks.getRewardHistory,
}));

vi.mock("@/lib/api/adminV2SharedApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/adminV2SharedApi")>()),
  lookupMember: mocks.lookupMember,
}));

type User = ReturnType<typeof userEvent.setup>;

const REASON = "LINE OA birthday giveaway winner";
const REFERENCE = "Campaign LINE-1014";
const EMPTY_LIST = {
  data: [],
  meta: { total: 0, page: 1, limit: 100, totalPages: 0 },
};
const ANSWERED_ELSEWHERE =
  "This reward was answered in another tab. Check Given rewards: if it was not paid, review it and give it again.";
const ANSWERED_ELSEWHERE_COMPENSATION =
  "This reward was answered in another tab. Check Given rewards to see whether it was paid.";
const DONE_GIVEAWAY =
  "Given. 1 reward (30.00 THB) is in the member's wallet now. Logged as given by admin.ad.";
const OLD_ELSEWHERE_WORDS = /page where it was started/;
const COMPENSATION_REFUSED =
  "Compensation must name its order. Give it from the member's page with Add extra cashback, type Compensation. Nothing was credited.";

/** A reward page 4 itself stages: its reason names it. */
const GIVEAWAY: RewardGrantPayload = {
  reward_type: REASON,
  reward_amount: 30,
  reward_currency: "THB",
  user: MEMBER_A,
  reward_kind: "giveaway",
  reason: REASON,
  reference: REFERENCE,
};

/** A compensation as the classic Create Reward form stages it. */
const COMPENSATION: RewardGrantPayload = {
  reward_type: "Order not tracked",
  reward_amount: 75,
  reward_currency: "THB",
  user: MEMBER_A,
  reward_kind: "compensation",
  reason: "Order not tracked",
  reference: "Ticket 4855",
};

/** An intent from before #3483: no type, reason or reference. */
const UNTYPED: RewardGrantPayload = {
  reward_type: "Manual quest grant",
  reward_amount: 75,
  reward_currency: "THB",
  user: MEMBER_A,
};

/** The reward record the API answers with for exactly this body and key. */
function recordAnswer(payload: RewardGrantPayload, key: string) {
  return {
    record: "wallet_adjustment",
    _id: "665f0c0ffee0d00000000001",
    idempotency_key: key,
    admin_id: "admin-1",
    type: "credit",
    amount: payload.reward_amount,
    currency: payload.reward_currency,
    user_id: payload.user,
    reward_kind: payload.reward_kind,
    reason: payload.reason,
    reference: payload.reference ?? "",
  };
}

function refused(words: string, status: number, code?: string) {
  return Object.assign(new Error(words), code ? { status, code } : { status });
}

function stored(): { key?: string; status?: string; intent?: string } | null {
  const raw = window.localStorage.getItem(REWARD_GRANT_COMMAND_STORAGE_KEY);
  return raw
    ? (JSON.parse(raw) as { key?: string; status?: string; intent?: string })
    : null;
}

function stage(payload: RewardGrantPayload, ownerId = "admin-1") {
  return stageDurableRewardGrantCommand(window.localStorage, ownerId, payload);
}

/** `navigator.locks` that runs `before` (another tab's write) and then the task. */
function locksRunning(before: () => void = () => {}) {
  Object.defineProperty(window.navigator, "locks", {
    configurable: true,
    value: {
      request: vi.fn(
        async (
          _name: string,
          _options: LockOptions,
          task: () => Promise<unknown>,
        ) => {
          before();
          return task();
        },
      ),
    },
  });
}

/** Another tab answers and acknowledges the stored reward; this tab hears it. */
function answeredElsewhereHeard() {
  act(() => {
    window.localStorage.removeItem(REWARD_GRANT_COMMAND_STORAGE_KEY);
    window.dispatchEvent(
      new StorageEvent("storage", { key: REWARD_GRANT_COMMAND_STORAGE_KEY }),
    );
  });
}

function renderGive(ownerId = "admin-1") {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <GiveReward
        ownerId={ownerId}
        adminName="admin.ad"
        onGiven={mocks.onGiven}
      />
    </QueryClientProvider>,
  );
}

const waitingRegion = () =>
  screen.getByRole("region", { name: "Waiting for an answer" });
const queryWaiting = () =>
  screen.queryByRole("region", { name: "Waiting for an answer" });
const form = () => screen.getByRole("region", { name: "Member and reward" });
const card = () => screen.getByRole("region", { name: "Ready to give" });
const queryCard = () => screen.queryByRole("region", { name: "Ready to give" });

async function retryWaiting(user: User) {
  await user.click(
    within(waitingRegion()).getByRole("button", {
      name: "Retry that exact reward",
    }),
  );
}

async function tickAndGive(user: User) {
  await user.click(
    within(card()).getByRole("checkbox", { name: /I checked the member/ }),
  );
  await user.click(
    within(card()).getByRole("button", { name: "Give 1 reward" }),
  );
}

/** The giveaway typed into the form by hand, reviewed, ticked and given. */
async function typeGiveawayAndGive(user: User) {
  await user.type(
    within(form()).getByRole("textbox", { name: "Member ID" }),
    MEMBER_A,
  );
  await within(form()).findByText("Member found by member ID.");
  await user.selectOptions(
    within(form()).getByRole("combobox", { name: "Type" }),
    "giveaway",
  );
  // Review keeps every setting but the member ID, so each is typed afresh.
  for (const [name, text] of [
    ["Reference (optional)", REFERENCE],
    ["Amount", "30"],
    ["Reason", REASON],
  ] as const) {
    const box = within(form()).getByRole("textbox", { name });
    await user.clear(box);
    await user.type(box, text);
  }
  const review = within(form()).getByRole("button", { name: "Review reward" });
  await waitFor(() => expect(review).toBeEnabled());
  await user.click(review);
  await tickAndGive(user);
}

beforeEach(() => {
  mocks.createConversionReward.mockReset();
  mocks.getRewardHistory.mockReset();
  mocks.getRewardHistory.mockImplementation(async () => EMPTY_LIST);
  mocks.lookupMember.mockReset();
  mocks.lookupMember.mockImplementation(async (q: string) => {
    const member: AdminV2MemberLookupHit | null =
      q.trim().toLowerCase() === MEMBER_A
        ? lookupHit(MEMBER_A, "somchai.k")
        : null;
    return { member, ambiguous: false };
  });
  mocks.onGiven.mockReset();
  mocks.onGiven.mockResolvedValue(undefined);
  window.localStorage.clear();
  locksRunning();
});

afterEach(() => {
  cleanup();
});

describe("GiveReward: a classic-form compensation waiting for an answer (#5377 item 1)", () => {
  it("shows a Retry that resends exactly the stored compensation with its original key", async () => {
    const pending = stage(COMPENSATION);
    mocks.createConversionReward.mockImplementation(
      async (payload: RewardGrantPayload, key: string) =>
        recordAnswer(payload, key),
    );
    const user = userEvent.setup();
    renderGive();

    expect(waitingRegion()).toHaveTextContent("Compensation · Ticket 4855");
    expect(waitingRegion().textContent ?? "").not.toMatch(OLD_ELSEWHERE_WORDS);
    await retryWaiting(user);
    expect(
      within(card()).getByText("Compensation · Ticket 4855"),
    ).toBeInTheDocument();
    expect(within(card()).getAllByText("75.00 THB").length).toBeGreaterThan(0);
    await tickAndGive(user);

    expect(
      await screen.findByText(
        "Given. 1 reward (75.00 THB) is in the member's wallet now. Logged as given by admin.ad.",
      ),
    ).toBeInTheDocument();
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(1);
    const [body, key, owner] = mocks.createConversionReward.mock.calls[0];
    expect(body).toEqual(COMPENSATION);
    expect(key).toBe(pending.key);
    expect(owner).toBe("admin-1");
    expect(stored()).toMatchObject({ key: pending.key, status: "confirmed" });
    expect(queryWaiting()).toBeNull();
  });

  it("a replay the server refuses with a 400 releases the key, keeps the server's words and clears the block", async () => {
    stage(COMPENSATION);
    mocks.createConversionReward.mockRejectedValueOnce(
      refused(COMPENSATION_REFUSED, 400, "COMPENSATION_FROM_MEMBER_WALLET"),
    );
    const user = userEvent.setup();
    renderGive();
    await retryWaiting(user);
    await tickAndGive(user);

    expect(await screen.findByText(COMPENSATION_REFUSED)).toHaveAttribute(
      "role",
      "alert",
    );
    expect(stored()).toBeNull();
    expect(queryWaiting()).toBeNull();
    expect(queryCard()).toBeNull();
  });

  it("a replay with no clear answer keeps the key and the card", async () => {
    const pending = stage(COMPENSATION);
    mocks.createConversionReward.mockRejectedValueOnce(
      refused(
        "Couldn't reach the server. Check your connection and try again.",
        0,
      ),
    );
    const user = userEvent.setup();
    renderGive();
    await retryWaiting(user);
    await tickAndGive(user);

    expect(await within(card()).findByRole("alert")).toHaveTextContent(
      "It may have been given.",
    );
    expect(stored()).toMatchObject({ key: pending.key, status: "pending" });
  });

  it("never stages a new key for a compensation: answered in another tab before Give, nothing is sent and nothing is staged", async () => {
    stage(COMPENSATION);
    const user = userEvent.setup();
    renderGive();
    await retryWaiting(user);
    // Another tab answers and acknowledges it; this tab heard no event.
    window.localStorage.removeItem(REWARD_GRANT_COMMAND_STORAGE_KEY);
    await tickAndGive(user);

    // Its own words: this page cannot give a compensation, so they never say
    // to give it again here.
    expect(
      await screen.findByText(ANSWERED_ELSEWHERE_COMPENSATION),
    ).toHaveAttribute("role", "alert");
    expect(screen.queryByText(ANSWERED_ELSEWHERE)).toBeNull();
    expect(mocks.createConversionReward).not.toHaveBeenCalled();
    expect(stored()).toBeNull();
    expect(queryCard()).toBeNull();
  });

  it("a reward this page cannot rebuild says so truthfully, with no Retry", () => {
    stage(UNTYPED);
    renderGive();
    expect(waitingRegion()).toHaveTextContent("No type");
    expect(
      within(waitingRegion()).queryByRole("button", {
        name: "Retry that exact reward",
      }),
    ).toBeNull();
    expect(waitingRegion().textContent ?? "").not.toMatch(OLD_ELSEWHERE_WORDS);
    expect(waitingRegion()).toHaveTextContent(/Do not clear site data/);
  });
});

describe("GiveReward: the card's same-reference read (#5377 item 2)", () => {
  it("says Checking earlier rewards with this reference… while the card's read runs, and stops once it answers", async () => {
    stage(GIVEAWAY);
    const answers: Array<() => void> = [];
    mocks.getRewardHistory.mockImplementation(
      () =>
        new Promise((resolve) => {
          answers.push(() => resolve(EMPTY_LIST));
        }),
    );
    const user = userEvent.setup();
    renderGive();
    await retryWaiting(user);

    expect(
      await within(card()).findByText(
        "Checking earlier rewards with this reference…",
      ),
    ).toBeInTheDocument();
    await act(async () => {
      for (const answer of answers) answer();
    });
    await waitFor(() =>
      expect(
        within(card()).queryByText(
          "Checking earlier rewards with this reference…",
        ),
      ).toBeNull(),
    );
  });

  it("says Could not check earlier rewards with this reference, with the server's words, when the card's read fails", async () => {
    stage(GIVEAWAY);
    mocks.getRewardHistory.mockRejectedValue(
      refused("Internal server error", 500),
    );
    const user = userEvent.setup();
    renderGive();
    await retryWaiting(user);

    expect(
      await within(card()).findByText(
        "Could not check earlier rewards with this reference. Internal server error",
      ),
    ).toBeInTheDocument();
    expect(
      within(card()).queryByText(
        "Checking earlier rewards with this reference…",
      ),
    ).toBeNull();
  });
});

describe("GiveReward: a stale tab never pays a waiting reward twice (#5377 item 5)", () => {
  it("the waiting card follows other tabs: it goes when another tab answers, and comes when another tab stages one", async () => {
    stage(GIVEAWAY);
    renderGive();
    expect(waitingRegion()).toBeInTheDocument();
    answeredElsewhereHeard();
    await waitFor(() => expect(queryWaiting()).toBeNull());

    act(() => {
      stage(COMPENSATION);
      window.dispatchEvent(
        new StorageEvent("storage", { key: REWARD_GRANT_COMMAND_STORAGE_KEY }),
      );
    });
    expect(
      await screen.findByRole("region", { name: "Waiting for an answer" }),
    ).toHaveTextContent("Compensation · Ticket 4855");
  });

  it("Retry, then another tab answers before Give: refused, and nothing is sent", async () => {
    stage(GIVEAWAY);
    const user = userEvent.setup();
    renderGive();
    await retryWaiting(user);
    window.localStorage.removeItem(REWARD_GRANT_COMMAND_STORAGE_KEY);
    await tickAndGive(user);

    expect(await screen.findByText(ANSWERED_ELSEWHERE)).toHaveAttribute(
      "role",
      "alert",
    );
    expect(mocks.createConversionReward).not.toHaveBeenCalled();
    expect(stored()).toBeNull();
  });

  it("the check runs inside the browser-wide lock: answered while the lock was awaited, nothing is sent", async () => {
    stage(GIVEAWAY);
    const user = userEvent.setup();
    renderGive();
    await retryWaiting(user);
    locksRunning(() =>
      window.localStorage.removeItem(REWARD_GRANT_COMMAND_STORAGE_KEY),
    );
    await tickAndGive(user);

    expect(await screen.findByText(ANSWERED_ELSEWHERE)).toBeInTheDocument();
    expect(mocks.createConversionReward).not.toHaveBeenCalled();
    expect(stored()).toBeNull();
  });

  it("another tab answered and staged the same reward again under a new key while the lock was awaited: refused, and its command is left alone", async () => {
    stage(GIVEAWAY);
    const otherTab = {
      ...stageDurableRewardGrantCommand(
        { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        "admin-1",
        GIVEAWAY,
        () => "admin-reward:other-tab",
      ),
    };
    const user = userEvent.setup();
    renderGive();
    await retryWaiting(user);
    locksRunning(() =>
      window.localStorage.setItem(
        REWARD_GRANT_COMMAND_STORAGE_KEY,
        JSON.stringify(otherTab),
      ),
    );
    await tickAndGive(user);

    expect(await screen.findByText(ANSWERED_ELSEWHERE)).toBeInTheDocument();
    expect(mocks.createConversionReward).not.toHaveBeenCalled();
    expect(stored()).toMatchObject({
      key: "admin-reward:other-tab",
      status: "pending",
    });
  });

  it("Retry, then another tab answers it, gives a different reward and gets its answer: the first reward is still refused, never given a new key", async () => {
    stage(GIVEAWAY);
    const user = userEvent.setup();
    renderGive();
    await retryWaiting(user);
    // Another tab answers and acknowledges the giveaway, then sends a
    // different reward, which this tab sees waiting...
    act(() => {
      window.localStorage.removeItem(REWARD_GRANT_COMMAND_STORAGE_KEY);
      stage(COMPENSATION);
      window.dispatchEvent(
        new StorageEvent("storage", { key: REWARD_GRANT_COMMAND_STORAGE_KEY }),
      );
    });
    await waitFor(() =>
      expect(
        JSON.parse(
          window.localStorage.getItem(REWARD_GRANT_COMMAND_STORAGE_KEY) ?? "{}",
        ),
      ).toMatchObject({ status: "pending" }),
    );
    // ...and gets its answer (a receipt not yet acknowledged).
    window.localStorage.setItem(
      REWARD_GRANT_COMMAND_STORAGE_KEY,
      JSON.stringify({
        ...stored(),
        status: "confirmed",
        receipt: {
          confirmedAt: "2026-11-04T03:00:00.000Z",
          adjustmentId: "665f0c0ffee0d00000000002",
        },
      }),
    );
    await tickAndGive(user);

    expect(await screen.findByText(ANSWERED_ELSEWHERE)).toBeInTheDocument();
    expect(mocks.createConversionReward).not.toHaveBeenCalled();
    expect(stored()).toMatchObject({ status: "confirmed" });
  });

  it("a waiting reward typed by hand after another tab answered it is refused once, then a deliberate second give sends it", async () => {
    stage(GIVEAWAY);
    mocks.createConversionReward.mockImplementation(
      async (payload: RewardGrantPayload, key: string) =>
        recordAnswer(payload, key),
    );
    const user = userEvent.setup();
    renderGive();
    expect(waitingRegion()).toBeInTheDocument();
    answeredElsewhereHeard();
    await waitFor(() => expect(queryWaiting()).toBeNull());

    await typeGiveawayAndGive(user);
    expect(await screen.findByText(ANSWERED_ELSEWHERE)).toBeInTheDocument();
    expect(mocks.createConversionReward).not.toHaveBeenCalled();

    await typeGiveawayAndGive(user);
    expect(await screen.findByText(DONE_GIVEAWAY)).toBeInTheDocument();
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(1);
  });

  it("after this tab's own Retry is answered, the same reward again is not refused as answered elsewhere", async () => {
    stage(GIVEAWAY);
    mocks.createConversionReward.mockImplementation(
      async (payload: RewardGrantPayload, key: string) =>
        recordAnswer(payload, key),
    );
    const user = userEvent.setup();
    renderGive();
    await retryWaiting(user);
    await tickAndGive(user);
    expect(await screen.findByText(DONE_GIVEAWAY)).toBeInTheDocument();

    await typeGiveawayAndGive(user);
    expect(
      await screen.findByText(
        "This exact reward is already confirmed. It was not sent again.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(ANSWERED_ELSEWHERE)).toBeNull();
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(1);
  });

  it("after this tab's own Retry is released, the same reward typed again is sent, not refused as answered elsewhere", async () => {
    stage(GIVEAWAY);
    mocks.createConversionReward
      .mockRejectedValueOnce(
        refused(
          "A reward can be at most 10,000.00 THB. Nothing was credited.",
          400,
          "REWARD_OVER_CAP",
        ),
      )
      .mockImplementationOnce(
        async (payload: RewardGrantPayload, key: string) =>
          recordAnswer(payload, key),
      );
    const user = userEvent.setup();
    renderGive();
    await retryWaiting(user);
    await tickAndGive(user);
    expect(
      await screen.findByText(
        "A reward can be at most 10,000.00 THB. Nothing was credited.",
      ),
    ).toBeInTheDocument();
    expect(stored()).toBeNull();

    await typeGiveawayAndGive(user);
    expect(await screen.findByText(DONE_GIVEAWAY)).toBeInTheDocument();
    expect(screen.queryByText(ANSWERED_ELSEWHERE)).toBeNull();
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(2);
  });

  it("an owner ID with surrounding spaces still sees its waiting reward and its receipt (the restore trims, as the classic form does)", async () => {
    stage(GIVEAWAY);
    const first = renderGive(" admin-1 ");
    expect(waitingRegion()).toHaveTextContent(MEMBER_A);
    first.unmount();

    window.localStorage.setItem(
      REWARD_GRANT_COMMAND_STORAGE_KEY,
      JSON.stringify({
        ...stored(),
        status: "confirmed",
        receipt: {
          confirmedAt: "2026-11-04T03:00:00.000Z",
          adjustmentId: "665f0c0ffee0d00000000001",
        },
      }),
    );
    renderGive(" admin-1 ");
    expect(screen.getByText("Confirmed server receipt")).toBeInTheDocument();
  });
});
