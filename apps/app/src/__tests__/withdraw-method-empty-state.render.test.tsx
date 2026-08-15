import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const status = vi.hoisted(() => ({ value: "empty" as string, methods: [] as unknown[] }));

vi.mock("@mobile/withdraw/usePayoutMethods", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    usePayoutMethods: () => ({
      findMethodById: () => undefined,
      methods: status.methods,
      saveMethod: async () => undefined,
      status: status.value,
    }),
  };
});

import { CustomerWithdrawMethodScreen } from "@mobile/screens/CustomerWithdrawMethodScreen";

/**
 * Owner design 2026-08-12 (GoGoCash_Empty_Withdraw_Method_Illustration.svg plus
 * the empty-state mock): a member with no saved payout method sees the wallet
 * illustration and two lines telling them what to do, instead of a heading over
 * empty space with a button under it.
 *
 * Owner answers that shape this:
 *   - today's wording stays ("Withdraw Method" header, "My withdrawal methods"
 *     heading, "Add Methods" button) — nothing is renamed;
 *   - the illustration and copy are EMPTY-STATE ONLY. A member with methods
 *     sees exactly today's page.
 *
 * Gated on the hook's own `status`, not on `methods.length`: length is 0 while
 * the request is still in flight and when it fails, and "add your first method"
 * is the wrong thing to say in either case.
 */
const ILLUSTRATION = "withdraw-method-empty-illustration";
const LINE_1 = "Choose how you'd like to get paid.";
const LINE_2 = "Add your preferred payout method below.";

function renderScreen(nextStatus: string, methods: unknown[] = []) {
  status.value = nextStatus;
  status.methods = methods;
  return render(createElement(CustomerWithdrawMethodScreen));
}

describe("withdrawal methods — the empty state", () => {
  afterEach(() => {
    status.value = "empty";
    status.methods = [];
  });

  it("given no saved methods > then it shows the illustration and both lines of copy", () => {
    renderScreen("empty");
    expect(screen.getByTestId(ILLUSTRATION)).toBeTruthy();
    expect(screen.getByText(LINE_1)).toBeTruthy();
    expect(screen.getByText(LINE_2)).toBeTruthy();
  });

  it("given no saved methods > then the heading and Add Methods are still there", () => {
    renderScreen("empty");
    expect(screen.getByText("My withdrawal methods")).toBeTruthy();
    expect(screen.getByText("Add Methods")).toBeTruthy();
  });

  it("given no saved methods > then Add Methods still comes last", () => {
    // #1427 put the primary action below the content. The empty state must not
    // quietly restore the old order.
    renderScreen("empty");
    const copy = screen.getByText(LINE_2);
    const addButton = screen.getByText("Add Methods");
    expect(copy.compareDocumentPosition(addButton)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});

describe("withdrawal methods — when the empty state must NOT appear", () => {
  afterEach(() => {
    status.value = "empty";
    status.methods = [];
  });

  it("given saved methods > then the page is exactly today's layout", () => {
    renderScreen("ready", [
      {
        id: "m1",
        accountName: "Demo Shopper",
        accountNo: "1234567890",
        bankName: "Kasikorn Bank",
        maskedAccount: "****7890",
        isDefault: true,
      },
    ]);
    expect(screen.queryByTestId(ILLUSTRATION)).toBeNull();
    expect(screen.queryByText(LINE_1)).toBeNull();
    expect(screen.getByText("Kasikorn Bank", { exact: false })).toBeTruthy();
  });

  it("given the methods are still loading > then it does not say the member has none", () => {
    renderScreen("loading");
    expect(screen.queryByTestId(ILLUSTRATION)).toBeNull();
    expect(screen.queryByText(LINE_1)).toBeNull();
  });

  it("given the request failed > then it does not say the member has none", () => {
    renderScreen("error");
    expect(screen.queryByTestId(ILLUSTRATION)).toBeNull();
    expect(screen.queryByText(LINE_1)).toBeNull();
  });

  it("given payout data is disabled > then it does not say the member has none", () => {
    renderScreen("disabled");
    expect(screen.queryByTestId(ILLUSTRATION)).toBeNull();
    expect(screen.queryByText(LINE_1)).toBeNull();
  });
});

// #1864 — the bespoke empty layout becomes the shared CustomerRouteState; the
// founder-approved wallet illustration (owner design 2026-08-12) rides the
// component's `icon` prop instead of being redrawn.
describe("withdrawal methods — the empty state is the shared route state (#1864)", () => {
  it("renders through CustomerRouteState with the illustration as the icon", () => {
    renderScreen("empty");
    expect(screen.getByTestId("withdraw-method-empty-state")).toBeTruthy();
    expect(screen.getByTestId(ILLUSTRATION)).toBeTruthy();
    expect(screen.getByText(LINE_1)).toBeTruthy();
    expect(screen.getByText(LINE_2)).toBeTruthy();
  });
});
