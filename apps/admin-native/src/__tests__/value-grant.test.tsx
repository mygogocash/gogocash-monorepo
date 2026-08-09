// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.fn();
vi.mock("@admin/api/sharedClient", () => ({
  getSharedAdminApiClient: async () => ({ request }),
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
const REWARD: ValueGrant = { ...POINTS, kind: "reward", currency: "THB" };

beforeEach(() => request.mockReset());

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
});

describe("grantValue", () => {
  it("posts points to the /point namespace", async () => {
    request.mockResolvedValueOnce({});
    await grantValue(client, POINTS);

    // NOT /admin/points — the route name predicts nothing.
    expect(request.mock.calls[0][0]).toBe("/point/admin-create-point");
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({
      point_name: "Songkran bonus",
      point_amount: 500,
      user: "ops@example.co",
    });
  });

  it("posts rewards under /withdraw, not /reward", async () => {
    request.mockResolvedValueOnce({});
    await grantValue(client, REWARD);

    expect(request.mock.calls[0][0]).toBe("/withdraw/create-conversion-reward");
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({
      reward_type: "Songkran bonus",
      reward_amount: 500,
      reward_currency: "THB",
      user: "ops@example.co",
    });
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
      'Credit 500 THB to ops@example.co as "Songkran bonus"',
    );
  });
});

describe("ValueGrantScreen", () => {
  it("marks both routes ported", () => {
    for (const route of ["/points", "/reward"]) {
      expect(
        SCREEN_REGISTRY.find((e) => e.route === route)?.status,
        route,
      ).toBe("ported");
    }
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
});
