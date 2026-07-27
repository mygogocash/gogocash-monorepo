import { createElement, type ReactElement } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@mobile/components/Toast";
import { ProfileInfoPanel } from "@mobile/components/ProfileInfoPanel";
import type { MobileSession } from "@mobile/auth/session";

const accountDataSource = vi.hoisted(() => ({ current: "backend" as string }));
const wallet = vi.hoisted(() => ({
  netAmountTHB: 85.53 as number | null,
  linkedMyCashbackTHB: null as number | null,
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ accountDataSource: accountDataSource.current }),
}));

// Mocked at the hook seam so these cases drive the two NUMBERS the card composes,
// without standing up react-query and two POST endpoints. The resolvers those
// hooks delegate to are unit-tested directly in profile-wallet-amount.test.ts.
vi.mock("@mobile/account/useProfileWalletAmount", () => ({
  useProfileWalletAmount: () => ({
    amount:
      wallet.netAmountTHB === null ? "—" : String(wallet.netAmountTHB),
    isLoading: false,
    netAmountTHB: wallet.netAmountTHB,
  }),
  useLinkedMyCashbackAvailableTHB: () => wallet.linkedMyCashbackTHB,
}));

vi.mock("@mobile/account/useLinkedMyCashbackAccountRows", () => ({
  useLinkedMyCashbackAccountRows: () => [],
}));

function renderPanel(session: MobileSession = { username: "Mock User" }) {
  const panel: ReactElement = createElement(ProfileInfoPanel, { session });
  return render(createElement(ToastProvider, {}, panel));
}

/**
 * The card reads POST /withdraw/check, whose `checkWithdraw` contains no
 * MyCashback money at all. A member linked by scripts/backfill-mycashback-links.ts
 * therefore had withdrawable MyCashback shown NOWHERE in the app, while the card's
 * own subtitle promises a split by source. POST /withdraw/check-my-cashback
 * supplies it.
 */
describe("ProfileInfoPanel — linked MyCashback in Total Cashback", () => {
  beforeEach(() => {
    accountDataSource.current = "backend";
    wallet.netAmountTHB = 85.53;
    wallet.linkedMyCashbackTHB = null;
  });

  it("given a linked MyCashback balance > sums it into AVAILABLE TO WITHDRAW and splits by source", () => {
    wallet.linkedMyCashbackTHB = 675;

    renderPanel();

    expect(screen.getByText("760.53")).toBeTruthy();
    expect(screen.getByText("Linked My Cashback")).toBeTruthy();
    expect(screen.getByText("675.00")).toBeTruthy();
    expect(screen.getByText("GoGoCash balance")).toBeTruthy();
    expect(screen.getByText("85.53")).toBeTruthy();
  });

  it("given NO linked MyCashback > shows GoGoCash only and no breakdown", () => {
    renderPanel();

    expect(screen.getByText("85.53")).toBeTruthy();
    expect(screen.queryByText("Linked My Cashback")).toBeNull();
    expect(screen.queryByText("BALANCE BREAKDOWN")).toBeNull();
  });

  it("given a zero or negative remaining MyCashback > the total never shrinks below GoGoCash", () => {
    // The hook resolves <= 0 to null (see resolveLinkedMyCashbackAvailableTHB):
    // `availableTHB` is total-minus-withdrawn and a contested pre-#810 row is
    // deducted from every linked user, so a negative is reachable. Summing it
    // would show LESS than the member can actually withdraw.
    wallet.linkedMyCashbackTHB = null;

    renderPanel();

    expect(screen.getByText("85.53")).toBeTruthy();
    expect(screen.queryByText("Linked My Cashback")).toBeNull();
  });

  it("given no numeric GoGoCash figure > falls back to the previous amount and hides the split", () => {
    // resolveProfileWalletAmount fell back to session.wallet or the placeholder,
    // so there is no number to add to. Partially summing would be worse than not.
    wallet.netAmountTHB = null;
    wallet.linkedMyCashbackTHB = 675;

    renderPanel();

    expect(screen.getByText("—")).toBeTruthy();
    expect(screen.queryByText("Linked My Cashback")).toBeNull();
  });
});
