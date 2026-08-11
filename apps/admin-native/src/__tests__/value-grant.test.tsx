// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from "@testing-library/react";
// Themed components need a provider: useThemedStyles throws without one so
// that unstyled UI fails loudly rather than silently.
import { renderWithTheme as render } from "@admin/test-support/renderWithTheme";
import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.fn();
const {
  acknowledgeRewardCommand,
  confirmRewardCommand,
  discardRewardCommand,
  loadRewardCommand,
  stageRewardCommand,
} = vi.hoisted(() => ({
  acknowledgeRewardCommand: vi.fn(),
  confirmRewardCommand: vi.fn(),
  discardRewardCommand: vi.fn(),
  loadRewardCommand: vi.fn(),
  stageRewardCommand: vi.fn(),
}));
let clientGate: Promise<void> | null = null;
vi.mock("@admin/api/sharedClient", () => ({
  getSharedAdminApiClient: async () => {
    if (clientGate) await clientGate;
    return { request };
  },
}));
vi.mock("@admin/api/rewardGrantCommandStore", () => ({
  acknowledgeNativeRewardGrantCommand: acknowledgeRewardCommand,
  confirmNativeRewardGrantCommand: confirmRewardCommand,
  discardNativeRewardGrantCommand: discardRewardCommand,
  loadNativeRewardGrantCommand: loadRewardCommand,
  stageNativeRewardGrantCommand: stageRewardCommand,
}));
let writesEnabled = true;
vi.mock("@admin/auth/AdminSessionProvider", () => ({
  useSharedAdminSession: () => ({
    state: {
      status: "signed-in",
      identity: { _id: "a1", role: "superadmin", writesEnabled },
    },
    signIn: vi.fn(),
    signOut: vi.fn(),
  }),
}));

import { AdminApiError } from "@admin/api/client";
import {
  InvalidGrantError,
  type ValueGrant,
  assertGrantable,
  describeGrant,
  grantValue,
} from "@admin/api/valueGrantApi";
import { ValueGrantScreen } from "@admin/screens/ValueGrantScreen";
import { SCREEN_REGISTRY } from "@admin/migration/screenRegistry";

const client = { request } as never;
const POINTS: ValueGrant = {
  kind: "points",
  label: "Songkran bonus",
  amount: 500,
  user: "ops@example.co",
};
const MEMBER_ID = "507f1f77bcf86cd799439011";
const REWARD: ValueGrant = {
  ...POINTS,
  kind: "reward",
  currency: "THB",
  user: MEMBER_ID,
};
const REWARD_RECEIPT = {
  conversionId: "66b7f9e0a2c3d4e5f6071829",
  providerConversionId:
    "admin-reward:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  memberId: MEMBER_ID,
  status: "approved" as const,
  amount: 500,
  currency: "THB",
};
const REWARD_RESPONSE = {
  _id: REWARD_RECEIPT.conversionId,
  provider_conversion_id: REWARD_RECEIPT.providerConversionId,
  conversion_status: "approved",
  payout: 500,
  currency: "THB",
  reward_idempotency_key: "native-reward:persisted",
  reward_idempotency_actor_id: "a1",
  quest_synthetic_reward: true,
  adv_sub1: "Songkran bonus",
  user_id: MEMBER_ID,
};
const PENDING_COMMAND = {
  environment: "https://api-staging.gogocash.co",
  ownerId: "a1",
  intent: "normalized-reward",
  key: "native-reward:persisted",
  state: "pending" as const,
};
const CONFIRMED_COMMAND = {
  ...PENDING_COMMAND,
  state: "confirmed" as const,
  receipt: REWARD_RECEIPT,
};

beforeEach(() => {
  request.mockReset();
  stageRewardCommand.mockReset();
  stageRewardCommand.mockResolvedValue(PENDING_COMMAND);
  loadRewardCommand.mockReset();
  loadRewardCommand.mockResolvedValue(null);
  confirmRewardCommand.mockReset();
  confirmRewardCommand.mockResolvedValue(CONFIRMED_COMMAND);
  discardRewardCommand.mockReset();
  discardRewardCommand.mockResolvedValue(true);
  acknowledgeRewardCommand.mockReset();
  acknowledgeRewardCommand.mockResolvedValue(true);
  clientGate = null;
});

describe("assertGrantable", () => {
  it("REFUSES a non-positive amount", () => {
    // Zero is a no-op that still writes an audit row; negative is a clawback
    // this screen does not authorise.
    for (const amount of [0, -1, -0.5]) {
      expect(
        () => assertGrantable({ ...POINTS, amount }),
        String(amount),
      ).toThrow(InvalidGrantError);
    }
  });

  it("REFUSES NaN and Infinity before they reach the API", () => {
    // A NaN serialises to null and may be stored as zero. Catching it here
    // means the operator sees why, rather than a silent wrong grant.
    for (const amount of [Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => assertGrantable({ ...POINTS, amount })).toThrow(
        InvalidGrantError,
      );
    }
  });

  it("requires a recipient and a label", () => {
    expect(() => assertGrantable({ ...POINTS, user: "  " })).toThrow();
    expect(() => assertGrantable({ ...POINTS, label: "" })).toThrow();
  });

  it("requires a currency for rewards but not for points", () => {
    expect(() => assertGrantable({ ...REWARD, currency: "" })).toThrow();
    expect(() => assertGrantable(POINTS)).not.toThrow();
  });

  it("requires an immutable 24-hex member ID for rewards only", () => {
    expect(() =>
      assertGrantable({ ...REWARD, user: "ops@example.co" }),
    ).toThrow(/member ID/i);
    expect(() =>
      assertGrantable({ ...REWARD, user: MEMBER_ID.toUpperCase() }),
    ).not.toThrow();
    expect(() => assertGrantable(POINTS)).not.toThrow();
  });
});

describe("grantValue", () => {
  it("posts points to the /point namespace", async () => {
    request.mockResolvedValueOnce({});
    await grantValue(client, POINTS, undefined, "a1");

    // NOT /admin/points — the route name predicts nothing.
    expect(request.mock.calls[0][0]).toBe("/point/admin-create-point");
    expect(request.mock.calls[0][2]).toBe("a1");
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({
      point_name: "Songkran bonus",
      point_amount: 500,
      user: "ops@example.co",
    });
  });

  it("posts rewards under /withdraw, not /reward", async () => {
    request.mockResolvedValueOnce({
      ...REWARD_RESPONSE,
      reward_idempotency_key: "native-reward:intent-123",
    });
    const receipt = await grantValue(
      client,
      REWARD,
      "native-reward:intent-123",
      "a1",
    );

    expect(request.mock.calls[0][0]).toBe("/withdraw/create-conversion-reward");
    expect(request.mock.calls[0][1].headers).toMatchObject({
      "Idempotency-Key": "native-reward:intent-123",
      "X-Expected-Admin-Id": "a1",
    });
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({
      reward_type: "Songkran bonus",
      reward_amount: 500,
      reward_currency: "THB",
      user: MEMBER_ID,
    });
    expect(receipt).toEqual(REWARD_RECEIPT);
  });

  it("refuses to confirm a 2xx response that is not bound to the exact command", async () => {
    request.mockResolvedValueOnce({
      ...REWARD_RESPONSE,
      reward_idempotency_key: "native-reward:different",
    });

    await expect(
      grantValue(client, REWARD, "native-reward:intent-123", "a1"),
    ).rejects.toThrow(/unverified success response/i);
  });

  it("keeps the receipt bounded instead of retaining the full response", async () => {
    request.mockResolvedValueOnce({
      ...REWARD_RESPONSE,
      reward_idempotency_key: "native-reward:intent-123",
      user: { email: "must-not-be-retained@example.co" },
      arbitraryLargeServerDocument: "x".repeat(10_000),
    });

    await expect(
      grantValue(client, REWARD, "native-reward:intent-123", "a1"),
    ).resolves.toEqual(REWARD_RECEIPT);
  });

  it("refuses a reward request without an intent-scoped idempotency key", async () => {
    await expect(grantValue(client, REWARD)).rejects.toThrow(/idempotency/i);
    expect(request).not.toHaveBeenCalled();
  });

  it("refuses a reward command that is not bound to the reviewed admin", async () => {
    await expect(
      grantValue(client, REWARD, "native-reward:intent-123"),
    ).rejects.toThrow(/bound to the signed-in admin/i);
    expect(request).not.toHaveBeenCalled();
  });

  it("sends NOTHING when the grant is invalid", async () => {
    await expect(
      grantValue(client, { ...POINTS, amount: 0 }),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
});

describe("describeGrant", () => {
  it("names the amount, the recipient and the label", () => {
    // The operator checks this string, not the form they just filled in.
    expect(describeGrant(POINTS)).toBe(
      'Credit 500 points to ops@example.co as "Songkran bonus"',
    );
    expect(describeGrant(REWARD)).toBe(
      `Credit 500 THB to ${MEMBER_ID} as "Songkran bonus"`,
    );
  });
});

describe("ValueGrantScreen", () => {
  it("keeps the missing points contract on web while reward remains parity-ready", () => {
    expect(SCREEN_REGISTRY.find((e) => e.route === "/points")?.status).toBe(
      "blocked",
    );
    expect(SCREEN_REGISTRY.find((e) => e.route === "/reward")?.status).toBe(
      "ported",
    );
  });

  // The RN stub renders Pressable as <button> and Text as <span>, so the label
  // is a CHILD of the control. Clicking the label is not clicking the button.
  const press = (label: string) =>
    fireEvent.click(
      screen.getAllByRole("button").find((b) => b.textContent === label)!,
    );

  // fireEvent.change, not a raw input event: React tracks the previous value on
  // the node, and a hand-dispatched event is discarded as a no-op change.
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

  it("does not send on the first press, and shows why when invalid", async () => {
    render(<ValueGrantScreen kind="points" />);
    press("Review grant");

    // Reported in form order: the recipient is the first empty field, not the
    // label, which is the last one the operator would have reached.
    await waitFor(() =>
      expect(screen.getByText(/recipient is required/i)).toBeTruthy(),
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("confirms with the amount and recipient before sending", async () => {
    render(<ValueGrantScreen kind="points" />);
    type("Recipient", "ops@example.co");
    type("Amount", "500");
    type("Label", "Songkran bonus");

    press("Review grant");

    await waitFor(() =>
      expect(
        screen.getByText(
          'Credit 500 points to ops@example.co as "Songkran bonus"',
        ),
      ).toBeTruthy(),
    );
    // Money-path framing, and still nothing sent.
    expect(screen.getByText("Moves money")).toBeTruthy();
    expect(screen.getByText(/can withdraw this balance/)).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  });

  it("sends only after the confirmation is approved", async () => {
    render(<ValueGrantScreen kind="points" />);
    type("Recipient", "ops@example.co");
    type("Amount", "500");
    type("Label", "Songkran bonus");
    press("Review grant");
    await waitFor(() => expect(screen.getByText("Approve")).toBeTruthy());

    request.mockResolvedValueOnce({});
    press("Approve");

    await waitFor(() =>
      expect(request.mock.calls[0][0]).toBe("/point/admin-create-point"),
    );
    // Stated only after the server answered — never optimistically.
    await waitFor(() => expect(screen.getByText("Credited.")).toBeTruthy());
  });

  it("labels and rejects a mutable email target for rewards", async () => {
    render(<ValueGrantScreen kind="reward" />);
    type("Member ID", "ops@example.co");
    type("Amount", "500");
    type("Currency", "THB");
    type("Label", "Songkran bonus");

    press("Review grant");

    await waitFor(() => expect(screen.getByText(/member ID/i)).toBeTruthy());
    expect(stageRewardCommand).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("reuses the SAME reward key when the confirmation is reviewed again", async () => {
    render(<ValueGrantScreen kind="reward" />);
    type("Member ID", MEMBER_ID);
    type("Amount", "500");
    type("Currency", "THB");
    type("Label", "Songkran bonus");
    press("Review grant");
    await waitFor(() => expect(screen.getByText("Approve")).toBeTruthy());

    request
      .mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValueOnce(REWARD_RESPONSE);
    press("Approve");
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        screen.getByText(/may or may not have been applied/i),
      ).toBeTruthy(),
    );

    // Re-opening Review used to mint a new in-memory key even though the first
    // request had an unknown outcome. Staging now resolves the durable command
    // only after approval and therefore restores the original key.
    press("Review grant");
    await waitFor(() => expect(screen.getByText("Approve")).toBeTruthy());
    press("Approve");
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));

    const first = request.mock.calls[0][1].headers["Idempotency-Key"];
    const retry = request.mock.calls[1][1].headers["Idempotency-Key"];
    expect(first).toMatch(/^native-reward:/);
    expect(retry).toBe(first);
    expect(stageRewardCommand).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(confirmRewardCommand).toHaveBeenCalledWith(
        PENDING_COMMAND,
        REWARD_RECEIPT,
      ),
    );
    expect(discardRewardCommand).not.toHaveBeenCalled();
  });

  it("restores the durable reward key after the screen is remounted", async () => {
    const firstScreen = render(<ValueGrantScreen kind="reward" />);
    type("Member ID", MEMBER_ID);
    type("Amount", "500");
    type("Currency", "THB");
    type("Label", "Songkran bonus");
    press("Review grant");
    await waitFor(() => expect(screen.getByText("Approve")).toBeTruthy());

    request.mockRejectedValueOnce(new Error("response lost"));
    press("Approve");
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    firstScreen.unmount();

    render(<ValueGrantScreen kind="reward" />);
    type("Member ID", MEMBER_ID);
    type("Amount", "500");
    type("Currency", "THB");
    type("Label", "Songkran bonus");
    press("Review grant");
    await waitFor(() => expect(screen.getByText("Approve")).toBeTruthy());

    request.mockResolvedValueOnce(REWARD_RESPONSE);
    press("Approve");
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));

    expect(request.mock.calls[1][1].headers["Idempotency-Key"]).toBe(
      request.mock.calls[0][1].headers["Idempotency-Key"],
    );
    expect(stageRewardCommand).toHaveBeenCalledTimes(2);
  });

  it("loads and shows a confirmed receipt after a screen restart", async () => {
    loadRewardCommand.mockResolvedValueOnce(CONFIRMED_COMMAND);

    render(<ValueGrantScreen kind="reward" />);

    await waitFor(() =>
      expect(
        screen.getByText(/receipt 66b7f9e0a2c3d4e5f6071829/i),
      ).toBeTruthy(),
    );
    expect(
      screen.getByText(new RegExp(`to member ${MEMBER_ID}`, "i")),
    ).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
    expect(stageRewardCommand).not.toHaveBeenCalled();
  });

  it("never resends an intent whose durable journal is already confirmed", async () => {
    stageRewardCommand.mockResolvedValueOnce(CONFIRMED_COMMAND);
    render(<ValueGrantScreen kind="reward" />);
    type("Member ID", MEMBER_ID);
    type("Amount", "500");
    type("Currency", "THB");
    type("Label", "Songkran bonus");
    press("Review grant");
    await waitFor(() => expect(screen.getByText("Approve")).toBeTruthy());

    press("Approve");

    await waitFor(() =>
      expect(
        screen.getByText(/receipt 66b7f9e0a2c3d4e5f6071829/i),
      ).toBeTruthy(),
    );
    expect(request).not.toHaveBeenCalled();
    expect(confirmRewardCommand).not.toHaveBeenCalled();
  });

  it("clears a confirmed receipt only after explicit operator acknowledgment", async () => {
    loadRewardCommand.mockResolvedValueOnce(CONFIRMED_COMMAND);
    render(<ValueGrantScreen kind="reward" />);
    await waitFor(() =>
      expect(screen.getByText("Acknowledge and start new grant")).toBeTruthy(),
    );

    press("Acknowledge and start new grant");

    await waitFor(() =>
      expect(acknowledgeRewardCommand).toHaveBeenCalledWith(CONFIRMED_COMMAND),
    );
    await waitFor(() =>
      expect(
        screen.queryByText(/receipt 66b7f9e0a2c3d4e5f6071829/i),
      ).toBeNull(),
    );
  });

  it("clears an exact command after a definite API rejection", async () => {
    render(<ValueGrantScreen kind="reward" />);
    type("Member ID", MEMBER_ID);
    type("Amount", "500");
    type("Currency", "THB");
    type("Label", "Songkran bonus");
    press("Review grant");
    await waitFor(() => expect(screen.getByText("Approve")).toBeTruthy());

    request.mockRejectedValueOnce(new AdminApiError(422, "invalid"));
    press("Approve");

    await waitFor(() => expect(discardRewardCommand).toHaveBeenCalledTimes(1));
    expect(discardRewardCommand).toHaveBeenCalledWith(PENDING_COMMAND);
    expect(confirmRewardCommand).not.toHaveBeenCalled();
  });

  it("retains the command for a generic 409 that may describe an existing reward", async () => {
    render(<ValueGrantScreen kind="reward" />);
    type("Member ID", MEMBER_ID);
    type("Amount", "500");
    type("Currency", "THB");
    type("Label", "Songkran bonus");
    press("Review grant");
    await waitFor(() => expect(screen.getByText("Approve")).toBeTruthy());

    request.mockRejectedValueOnce(new AdminApiError(409, "conflict"));
    press("Approve");

    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(discardRewardCommand).not.toHaveBeenCalled();
    expect(confirmRewardCommand).not.toHaveBeenCalled();
  });

  it.each([
    "ADMIN_ACTOR_PRECONDITION_FAILED",
    "ADMIN_SESSION_IDENTITY_CHANGED",
  ])("discards the command for named pre-write conflict %s", async (code) => {
    render(<ValueGrantScreen kind="reward" />);
    type("Member ID", MEMBER_ID);
    type("Amount", "500");
    type("Currency", "THB");
    type("Label", "Songkran bonus");
    press("Review grant");
    await waitFor(() => expect(screen.getByText("Approve")).toBeTruthy());

    request.mockRejectedValueOnce(new AdminApiError(409, "conflict", code));
    press("Approve");

    await waitFor(() => expect(discardRewardCommand).toHaveBeenCalledTimes(1));
    expect(discardRewardCommand).toHaveBeenCalledWith(PENDING_COMMAND);
    expect(confirmRewardCommand).not.toHaveBeenCalled();
  });

  it("keeps an authoritative receipt visible when SecureStore promotion fails", async () => {
    confirmRewardCommand.mockRejectedValueOnce(
      new Error("keychain unavailable"),
    );
    render(<ValueGrantScreen kind="reward" />);
    type("Member ID", MEMBER_ID);
    type("Amount", "500");
    type("Currency", "THB");
    type("Label", "Songkran bonus");
    press("Review grant");
    await waitFor(() => expect(screen.getByText("Approve")).toBeTruthy());

    request.mockResolvedValueOnce(REWARD_RESPONSE);
    press("Approve");

    await waitFor(() =>
      expect(
        screen.getByText(/receipt 66b7f9e0a2c3d4e5f6071829/i),
      ).toBeTruthy(),
    );
    expect(
      screen.getByText(/local receipt could not be secured/i),
    ).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
    expect(confirmRewardCommand).toHaveBeenCalledTimes(1);
    expect(discardRewardCommand).not.toHaveBeenCalled();
  });

  it("retains the pending key when a 2xx response cannot be verified", async () => {
    render(<ValueGrantScreen kind="reward" />);
    type("Member ID", MEMBER_ID);
    type("Amount", "500");
    type("Currency", "THB");
    type("Label", "Songkran bonus");
    press("Review grant");
    await waitFor(() => expect(screen.getByText("Approve")).toBeTruthy());

    request.mockResolvedValueOnce({ created: true });
    press("Approve");

    await waitFor(() =>
      expect(
        screen.getByText(/may or may not have been applied/i),
      ).toBeTruthy(),
    );
    expect(confirmRewardCommand).not.toHaveBeenCalled();
    expect(discardRewardCommand).not.toHaveBeenCalled();
  });

  it("sends nothing when the durable command cannot be secured", async () => {
    stageRewardCommand.mockRejectedValueOnce(
      new Error("secure storage unavailable"),
    );
    render(<ValueGrantScreen kind="reward" />);
    type("Member ID", MEMBER_ID);
    type("Amount", "500");
    type("Currency", "THB");
    type("Label", "Songkran bonus");
    press("Review grant");
    await waitFor(() => expect(screen.getByText("Approve")).toBeTruthy());

    press("Approve");

    await waitFor(() => expect(stageRewardCommand).toHaveBeenCalledTimes(1));
    expect(request).not.toHaveBeenCalled();
    expect(discardRewardCommand).not.toHaveBeenCalled();
    expect(confirmRewardCommand).not.toHaveBeenCalled();
    expect(screen.getAllByText(/secure storage unavailable/i)).toHaveLength(2);
    expect(screen.queryByText(/may or may not have been applied/i)).toBeNull();
    expect(stageRewardCommand).toHaveBeenCalledWith(
      "https://api-staging.gogocash.co",
      "a1",
      expect.objectContaining({ kind: "reward" }),
    );
  });

  it("sends the grant that was approved even if the form is restaged in flight", async () => {
    let releaseClient!: () => void;
    clientGate = new Promise<void>((resolve) => {
      releaseClient = resolve;
    });
    render(<ValueGrantScreen kind="reward" />);
    type("Member ID", MEMBER_ID);
    type("Amount", "500");
    type("Currency", "THB");
    type("Label", "Approved grant");
    press("Review grant");
    await waitFor(() => expect(screen.getByText("Approve")).toBeTruthy());

    request.mockResolvedValueOnce({
      ...REWARD_RESPONSE,
      adv_sub1: "Approved grant",
    });
    press("Approve");

    // Client acquisition is deliberately paused after confirm(). A mutable
    // ref read after that await would silently substitute these newer values.
    type("Member ID", "77c8a0f1b3d4e5f607182930");
    type("Amount", "999");
    type("Label", "Different grant");
    press("Review grant");
    releaseClient();

    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({
      reward_type: "Approved grant",
      reward_amount: 500,
      reward_currency: "THB",
      user: MEMBER_ID,
    });
  });
});
