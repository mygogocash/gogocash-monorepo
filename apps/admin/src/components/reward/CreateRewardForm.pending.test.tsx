// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import CreateRewardForm from "./CreateRewardForm";

import {
  REWARD_GRANT_COMMAND_STORAGE_KEY,
  stageDurableRewardGrantCommand,
} from "@/lib/rewardGrantCommand";

/**
 * #5383 (founder, 4 Nov 2026): follow-ups from the money review of PR #5382.
 * The classic Create Reward form shows a reward left waiting for an answer so
 * a retry never depends on memory, pins that the retry read happens inside the
 * browser-wide lock, and derives `retry` from the staged command.
 */
const mocks = vi.hoisted(() => ({
  createConversionReward: vi.fn(),
  sessionId: "admin-1",
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: { user: { id: mocks.sessionId } },
  }),
}));
vi.mock("@/lib/api", () => ({
  default: { createConversionReward: mocks.createConversionReward },
}));
vi.mock("@/components/reward/RewardHistoryTable", () => ({
  RewardHistoryTable: () => null,
}));

const MEMBER_ID = "507f1f77bcf86cd799439011";
const PAYLOAD = {
  reward_type: "Manual quest grant",
  reward_amount: 75,
  reward_currency: "THB",
  user: MEMBER_ID,
  reward_kind: "prize" as const,
  reason: "Manual quest grant",
};

function stored(): { key?: string; status?: string } | null {
  const raw = window.localStorage.getItem(REWARD_GRANT_COMMAND_STORAGE_KEY);
  return raw ? (JSON.parse(raw) as { key?: string; status?: string }) : null;
}

function refusal(status: number): Error {
  return Object.assign(new Error(`Refused ${status}`), { status });
}

async function fillAndSend(user: ReturnType<typeof userEvent.setup>) {
  await user.selectOptions(screen.getByLabelText(/^Type/), "prize");
  await user.type(
    screen.getByPlaceholderText(/Quest \(202602\)/i),
    "Manual quest grant",
  );
  await user.type(screen.getByPlaceholderText("0"), "75");
  await user.type(
    screen.getByPlaceholderText(/24-character member ID/i),
    MEMBER_ID,
  );
  await user.click(
    screen.getByRole("checkbox", { name: /reviewed this reward/i }),
  );
  await user.click(screen.getByRole("button", { name: /give reward/i }));
}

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

beforeEach(() => {
  mocks.createConversionReward.mockReset();
  mocks.sessionId = "admin-1";
  window.localStorage.clear();
  locksRunning();
});
afterEach(() => {
  cleanup();
});

describe("CreateRewardForm: a reward waiting for an answer (#5383)", () => {
  it("shows the waiting reward, and Fill in the pending reward sends exactly it with its original key", async () => {
    const pending = stageDurableRewardGrantCommand(
      window.localStorage,
      "admin-1",
      PAYLOAD,
    );
    mocks.createConversionReward.mockRejectedValue(refusal(503));
    const user = userEvent.setup();
    render(<CreateRewardForm />);

    expect(screen.getByText(/A reward is waiting for an answer/i)).toBeTruthy();
    expect(screen.getByText(new RegExp(MEMBER_ID))).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Fill in the pending reward" }),
    );
    expect(
      (
        screen.getByPlaceholderText(
          /24-character member ID/i,
        ) as HTMLInputElement
      ).value,
    ).toBe(MEMBER_ID);
    expect((screen.getByPlaceholderText("0") as HTMLInputElement).value).toBe(
      "75",
    );
    await user.click(
      screen.getByRole("checkbox", { name: /reviewed this reward/i }),
    );
    await user.click(screen.getByRole("button", { name: /give reward/i }));

    await waitFor(() =>
      expect(mocks.createConversionReward).toHaveBeenCalledWith(
        PAYLOAD,
        pending.key,
        "admin-1",
      ),
    );
    expect(stored()?.key).toBe(pending.key);
  });

  it("after a sign-in bounce the form shows the same waiting reward again", () => {
    stageDurableRewardGrantCommand(window.localStorage, "admin-1", PAYLOAD);
    const first = render(<CreateRewardForm />);
    expect(screen.getByText(/A reward is waiting for an answer/i)).toBeTruthy();
    first.unmount();
    render(<CreateRewardForm />);
    expect(screen.getByText(/A reward is waiting for an answer/i)).toBeTruthy();
  });

  it("with no waiting reward there is no notice", () => {
    render(<CreateRewardForm />);
    expect(screen.queryByText(/A reward is waiting for an answer/i)).toBeNull();
  });

  // Mutant M7: moving the `prior`/`retry` reads above withRewardGrantCommandLock
  // would read before another tab stages, call this a first send, and release
  // that tab's key on the 401.
  it("reads the earlier command inside the browser-wide lock: another tab's pending key is sent and kept on a 401", async () => {
    const otherTab = {
      ...stageDurableRewardGrantCommand(
        { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        "admin-1",
        PAYLOAD,
        () => "admin-reward:other-tab",
      ),
    };
    locksRunning(() =>
      window.localStorage.setItem(
        REWARD_GRANT_COMMAND_STORAGE_KEY,
        JSON.stringify(otherTab),
      ),
    );
    mocks.createConversionReward.mockRejectedValue(refusal(401));
    const user = userEvent.setup();
    render(<CreateRewardForm />);

    await fillAndSend(user);

    await waitFor(() =>
      expect(mocks.createConversionReward).toHaveBeenCalledWith(
        PAYLOAD,
        "admin-reward:other-tab",
        "admin-1",
      ),
    );
    expect(stored()).toMatchObject({
      key: "admin-reward:other-tab",
      status: "pending",
    });
  });

  it("derives retry from the staged command: an owner with surrounding spaces still keeps the key on an uncoded 403", async () => {
    const pending = stageDurableRewardGrantCommand(
      window.localStorage,
      "admin-1",
      PAYLOAD,
    );
    mocks.sessionId = " admin-1 ";
    mocks.createConversionReward.mockRejectedValue(refusal(403));
    const user = userEvent.setup();
    render(<CreateRewardForm />);

    await fillAndSend(user);

    await waitFor(() =>
      expect(mocks.createConversionReward).toHaveBeenCalledTimes(1),
    );
    expect(stored()).toMatchObject({ key: pending.key, status: "pending" });
  });

  // Review round 1 (Medium): a second tab must never turn a paid reward into a
  // new key through a stale notice.
  it("a stale tab: after another tab answered the reward, Fill in then Give is refused and nothing is sent", async () => {
    stageDurableRewardGrantCommand(window.localStorage, "admin-1", PAYLOAD);
    const user = userEvent.setup();
    render(<CreateRewardForm />);
    await user.click(
      screen.getByRole("button", { name: "Fill in the pending reward" }),
    );
    // Another tab gets the receipt and acknowledges it: the command is gone,
    // and this tab heard no storage event (a missed or late one).
    window.localStorage.removeItem(REWARD_GRANT_COMMAND_STORAGE_KEY);
    await user.click(
      screen.getByRole("checkbox", { name: /reviewed this reward/i }),
    );
    await user.click(screen.getByRole("button", { name: /give reward/i }));

    expect(await screen.findByText(/answered in another tab/i)).toBeTruthy();
    expect(mocks.createConversionReward).not.toHaveBeenCalled();
    expect(stored()).toBeNull();
  });

  it("the notice goes away when another tab answers the reward", async () => {
    stageDurableRewardGrantCommand(window.localStorage, "admin-1", PAYLOAD);
    render(<CreateRewardForm />);
    expect(screen.getByText(/A reward is waiting for an answer/i)).toBeTruthy();
    act(() => {
      window.localStorage.removeItem(REWARD_GRANT_COMMAND_STORAGE_KEY);
      window.dispatchEvent(
        new StorageEvent("storage", { key: REWARD_GRANT_COMMAND_STORAGE_KEY }),
      );
    });
    await waitFor(() =>
      expect(
        screen.queryByText(/A reward is waiting for an answer/i),
      ).toBeNull(),
    );
  });

  it("never shows another admin's waiting reward", () => {
    stageDurableRewardGrantCommand(window.localStorage, "admin-2", PAYLOAD);
    render(<CreateRewardForm />);
    expect(screen.queryByText(/A reward is waiting for an answer/i)).toBeNull();
    expect(screen.queryByText(new RegExp(MEMBER_ID))).toBeNull();
  });

  it("a reward this form cannot rebuild exactly is shown without Fill in, and says not to clear site data", () => {
    stageDurableRewardGrantCommand(window.localStorage, "admin-1", {
      ...PAYLOAD,
      reward_type: "An older reward name",
    });
    render(<CreateRewardForm />);
    expect(screen.getByText(/A reward is waiting for an answer/i)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Fill in the pending reward" }),
    ).toBeNull();
    expect(screen.getByText(/do not clear site data/i)).toBeTruthy();
  });

  it("a corrupt stored reward never crashes the form", () => {
    window.localStorage.setItem(
      REWARD_GRANT_COMMAND_STORAGE_KEY,
      JSON.stringify({
        version: 3,
        key: "admin-reward:x",
        ownerId: "admin-1",
        status: "pending",
        intent: JSON.stringify({ ...PAYLOAD, user: "not-a-member-id" }),
      }),
    );
    render(<CreateRewardForm />);
    expect(
      screen.getByRole("heading", { name: "Rewards and compensation" }),
    ).toBeTruthy();
  });

  // Review round 2.
  it("the refusal is checked inside the browser-wide lock: answered while the lock was awaited, nothing is sent", async () => {
    stageDurableRewardGrantCommand(window.localStorage, "admin-1", PAYLOAD);
    const user = userEvent.setup();
    render(<CreateRewardForm />);
    await user.click(
      screen.getByRole("button", { name: "Fill in the pending reward" }),
    );
    locksRunning(() =>
      window.localStorage.removeItem(REWARD_GRANT_COMMAND_STORAGE_KEY),
    );
    await user.click(
      screen.getByRole("checkbox", { name: /reviewed this reward/i }),
    );
    await user.click(screen.getByRole("button", { name: /give reward/i }));

    expect(await screen.findByText(/answered in another tab/i)).toBeTruthy();
    expect(mocks.createConversionReward).not.toHaveBeenCalled();
  });

  it("a waiting reward typed by hand after another tab answered it is refused once, then a deliberate second press sends it", async () => {
    stageDurableRewardGrantCommand(window.localStorage, "admin-1", PAYLOAD);
    mocks.createConversionReward.mockRejectedValue(refusal(503));
    const user = userEvent.setup();
    render(<CreateRewardForm />);
    expect(screen.getByText(/A reward is waiting for an answer/i)).toBeTruthy();
    act(() => {
      window.localStorage.removeItem(REWARD_GRANT_COMMAND_STORAGE_KEY);
      window.dispatchEvent(
        new StorageEvent("storage", { key: REWARD_GRANT_COMMAND_STORAGE_KEY }),
      );
    });
    await fillAndSend(user);
    expect(await screen.findByText(/answered in another tab/i)).toBeTruthy();
    expect(mocks.createConversionReward).not.toHaveBeenCalled();

    // Review round 3: the refusal clears the review tick, so only a fresh
    // tick and press sends it: a deliberate choice, never a double press.
    const tick = screen.getByRole("checkbox", {
      name: /reviewed this reward/i,
    });
    expect(tick).not.toBeChecked();
    expect(screen.getByRole("button", { name: /give reward/i })).toBeDisabled();
    await user.click(tick);
    await user.click(screen.getByRole("button", { name: /give reward/i }));
    await waitFor(() =>
      expect(mocks.createConversionReward).toHaveBeenCalledTimes(1),
    );
  });

  describe("a press repeated after the refusal never sends (review round 3)", () => {
    /** A waiting reward filled in and ticked, then answered in another tab unheard. */
    async function filledInAndAnsweredElsewhere(
      user: ReturnType<typeof userEvent.setup>,
    ) {
      stageDurableRewardGrantCommand(window.localStorage, "admin-1", PAYLOAD);
      render(<CreateRewardForm />);
      await user.click(
        screen.getByRole("button", { name: "Fill in the pending reward" }),
      );
      window.localStorage.removeItem(REWARD_GRANT_COMMAND_STORAGE_KEY);
      await user.click(
        screen.getByRole("checkbox", { name: /reviewed this reward/i }),
      );
    }

    async function nothingSentAndStillSaid() {
      expect(await screen.findByText(/answered in another tab/i)).toBeTruthy();
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(mocks.createConversionReward).not.toHaveBeenCalled();
      expect(stored()).toBeNull();
      expect(screen.getByText(/answered in another tab/i)).toBeTruthy();
      expect(
        screen.getByRole("checkbox", { name: /reviewed this reward/i }),
      ).not.toBeChecked();
      // The submit itself refuses without the tick, whatever the button says.
      fireEvent.submit(
        screen
          .getByRole("button", { name: /give reward/i })
          .closest("form") as HTMLFormElement,
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(mocks.createConversionReward).not.toHaveBeenCalled();
    }

    it("a double click on Give reward", async () => {
      const user = userEvent.setup();
      await filledInAndAnsweredElsewhere(user);
      await user.dblClick(screen.getByRole("button", { name: /give reward/i }));
      await nothingSentAndStillSaid();
    });

    it("Enter pressed twice in the form", async () => {
      const user = userEvent.setup();
      await filledInAndAnsweredElsewhere(user);
      await user.type(
        screen.getByPlaceholderText(/24-character member ID/i),
        "{Enter}{Enter}",
      );
      await nothingSentAndStillSaid();
    });

    it("two submits that land before React re-renders", async () => {
      const user = userEvent.setup();
      await filledInAndAnsweredElsewhere(user);
      const form = screen
        .getByRole("button", { name: /give reward/i })
        .closest("form") as HTMLFormElement;
      act(() => {
        fireEvent.submit(form);
        fireEvent.submit(form);
      });
      await nothingSentAndStillSaid();
    });
  });

  // Review round 3: the guard remembers every waiting reward shown, so a
  // different reward shown later never erases an earlier one.
  it("a filled-in waiting reward stays guarded after another tab answers it, sends a different reward and gets its answer: refused, and no new key", async () => {
    stageDurableRewardGrantCommand(window.localStorage, "admin-1", PAYLOAD);
    const user = userEvent.setup();
    render(<CreateRewardForm />);
    await user.click(
      screen.getByRole("button", { name: "Fill in the pending reward" }),
    );
    // Another tab answers and acknowledges it, then sends a different reward,
    // which this tab sees waiting...
    act(() => {
      window.localStorage.removeItem(REWARD_GRANT_COMMAND_STORAGE_KEY);
      stageDurableRewardGrantCommand(window.localStorage, "admin-1", {
        ...PAYLOAD,
        reward_amount: 90,
      });
      window.dispatchEvent(
        new StorageEvent("storage", { key: REWARD_GRANT_COMMAND_STORAGE_KEY }),
      );
    });
    expect(await screen.findByText(/90 THB to member/)).toBeTruthy();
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
    await user.click(
      screen.getByRole("checkbox", { name: /reviewed this reward/i }),
    );
    await user.click(screen.getByRole("button", { name: /give reward/i }));

    expect(await screen.findByText(/answered in another tab/i)).toBeTruthy();
    expect(mocks.createConversionReward).not.toHaveBeenCalled();
    expect(stored()).toMatchObject({ status: "confirmed" });
  });

  it("after this tab's own retry is released, the same reward again is sent, not refused as answered elsewhere", async () => {
    stageDurableRewardGrantCommand(window.localStorage, "admin-1", PAYLOAD);
    mocks.createConversionReward
      .mockRejectedValueOnce(refusal(400))
      .mockImplementationOnce(async (_payload: unknown, key: string) => ({
        _id: "507f1f77bcf86cd799439012",
        provider_conversion_id: `provider:${key}`,
        conversion_status: "approved",
        reward_idempotency_key: key,
        reward_idempotency_actor_id: "admin-1",
        quest_synthetic_reward: true,
        payout: 75,
        currency: "THB",
        adv_sub1: "Manual quest grant",
        adv_sub2: "Manual quest grant",
        user_id: MEMBER_ID,
      }));
    const user = userEvent.setup();
    render(<CreateRewardForm />);
    await user.click(
      screen.getByRole("button", { name: "Fill in the pending reward" }),
    );
    await user.click(
      screen.getByRole("checkbox", { name: /reviewed this reward/i }),
    );
    await user.click(screen.getByRole("button", { name: /give reward/i }));
    expect(await screen.findByText(/Refused 400/)).toBeTruthy();
    expect(stored()).toBeNull();

    await user.click(screen.getByRole("button", { name: /give reward/i }));
    expect(await screen.findByText(/Reward given/i)).toBeTruthy();
    expect(screen.queryByText(/answered in another tab/i)).toBeNull();
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(2);
  });

  it("after this tab's own send is answered, the same reward again is not wrongly refused as answered elsewhere", async () => {
    const pending = stageDurableRewardGrantCommand(
      window.localStorage,
      "admin-1",
      PAYLOAD,
    );
    mocks.createConversionReward.mockResolvedValue({
      _id: "507f1f77bcf86cd799439012",
      provider_conversion_id: `provider:${pending.key}`,
      conversion_status: "approved",
      reward_idempotency_key: pending.key,
      reward_idempotency_actor_id: "admin-1",
      quest_synthetic_reward: true,
      payout: 75,
      currency: "THB",
      adv_sub1: "Manual quest grant",
      adv_sub2: "Manual quest grant",
      user_id: MEMBER_ID,
    });
    const user = userEvent.setup();
    render(<CreateRewardForm />);
    await user.click(
      screen.getByRole("button", { name: "Fill in the pending reward" }),
    );
    await user.click(
      screen.getByRole("checkbox", { name: /reviewed this reward/i }),
    );
    await user.click(screen.getByRole("button", { name: /give reward/i }));
    expect(await screen.findByText(/Reward given/i)).toBeTruthy();

    await user.click(
      screen.getByRole("checkbox", { name: /reviewed this reward/i }),
    );
    await user.click(screen.getByRole("button", { name: /give reward/i }));
    expect(
      await screen.findByText(/already confirmed\. It was not sent again/i),
    ).toBeTruthy();
    expect(screen.queryByText(/answered in another tab/i)).toBeNull();
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(1);
  });
});
