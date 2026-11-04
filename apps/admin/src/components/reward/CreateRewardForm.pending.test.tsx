// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
});
