import { describe, expect, it, vi } from "vitest";

import { buildWithdrawRowActions } from "./withdrawRowActions";

const USER_ID = "695128a0e1e210338c1d2b7e";

describe("buildWithdrawRowActions", () => {
  it("labels the first action Update while the request still needs a decision", () => {
    const pending = buildWithdrawRowActions({
      status: "pending",
      userId: USER_ID,
      onOpen: () => {},
    });
    const awaiting = buildWithdrawRowActions({
      status: "awaiting_payout_details",
      userId: USER_ID,
      onOpen: () => {},
    });

    expect(pending[0]).toMatchObject({ key: "open", label: "Update" });
    expect(awaiting[0]).toMatchObject({ key: "open", label: "Update" });
  });

  it("labels the first action View once the request is handled", () => {
    const actions = buildWithdrawRowActions({
      status: "approved",
      userId: USER_ID,
      onOpen: () => {},
    });

    expect(actions[0]).toMatchObject({ key: "open", label: "View" });
  });

  it("runs onOpen for the first action", () => {
    const onOpen = vi.fn();
    const actions = buildWithdrawRowActions({
      status: "pending",
      userId: USER_ID,
      onOpen,
    });

    actions[0].onSelect?.();

    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("links View user profile to the User Info tab", () => {
    const actions = buildWithdrawRowActions({
      status: "pending",
      userId: USER_ID,
      onOpen: () => {},
    });
    const profile = actions.find((a) => a.key === "profile");

    expect(profile).toMatchObject({
      label: "View user profile",
      href: `/withdraw/${USER_ID}?from=withdraw&tab=user`,
    });
  });

  it("links User withdrawal history to the Finance tab", () => {
    const actions = buildWithdrawRowActions({
      status: "pending",
      userId: USER_ID,
      onOpen: () => {},
    });
    const history = actions.find((a) => a.key === "history");

    expect(history).toMatchObject({
      label: "User withdrawal history",
      href: `/withdraw/${USER_ID}?from=withdraw&tab=withdraw`,
    });
  });

  it("orders the menu: open, profile, history", () => {
    const actions = buildWithdrawRowActions({
      status: "pending",
      userId: USER_ID,
      onOpen: () => {},
    });

    expect(actions.map((a) => a.key)).toEqual(["open", "profile", "history"]);
  });

  it("drops both user-scoped links when the row carries no user id", () => {
    for (const userId of [undefined, null, ""]) {
      const actions = buildWithdrawRowActions({
        status: "pending",
        userId: userId as string | undefined,
        onOpen: () => {},
      });

      expect(actions.map((a) => a.key)).toEqual(["open"]);
    }
  });
});
