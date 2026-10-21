import { describe, expect, it } from "vitest";

import {
  resolveLinkedMyCashbackAvailableTHB,
  resolveMyCashbackAccountLinked,
  resolveProfileCashbackTotalTHB,
  PROFILE_WALLET_AMOUNT_PLACEHOLDER,
  formatProfileWalletAmountTHB,
  resolveProfileCashbackBreakdownRows,
  resolveProfileCurrency,
  resolveProfileWalletAmount,
} from "@mobile/account/resolveProfileWalletAmount";
import { webProfileWalletSummary } from "@mobile/design/webDesignParity";

describe("formatProfileWalletAmountTHB", () => {
  it("given a zero balance > then shows a bare 0 (founder feedback 2026-07-11: not 0.00)", () => {
    expect(formatProfileWalletAmountTHB(0)).toBe("0");
  });

  it("given a whole-baht balance > then drops the .00", () => {
    expect(formatProfileWalletAmountTHB(1250)).toBe("1,250");
  });

  it("given satang precision > then keeps two decimals", () => {
    expect(formatProfileWalletAmountTHB(3180.24)).toBe("3,180.24");
    expect(formatProfileWalletAmountTHB(12.5)).toBe("12.50");
  });

  it("#3106 > cuts to 2 decimals, never rounds a balance up", () => {
    expect(formatProfileWalletAmountTHB(3180.249)).toBe("3,180.24");
    expect(formatProfileWalletAmountTHB(1249.999)).toBe("1,249.99");
  });

  it("given a stale session wallet string of 0.00 > then normalizes to 0", () => {
    expect(resolveProfileWalletAmount("backend", "0.00", undefined)).toBe("0");
    expect(resolveProfileWalletAmount("backend", "125.00", undefined)).toBe("125");
    expect(resolveProfileWalletAmount("backend", "125.40", undefined)).toBe("125.40");
  });
});

describe("resolveProfileCashbackBreakdownRows", () => {
  const fixtureRows = [
    { amount: "675.00", label: "Linked My Cashback" },
    { amount: "2,505.24", label: "GoGoCash balance" },
  ];

  it("resolveProfileCashbackBreakdownRows > given backend mode > then hides the fixture rows — no per-source data exists", () => {
    // Field bug 2026-07-10: the live /profile panel rendered fixture
    // "675.00" + "2,505.24" as a BALANCE BREAKDOWN next to a real 0.00
    // balance. The backend exposes no per-source split, so the section
    // hides rather than fakes one (money rule: backend-derived or nothing).
    expect(resolveProfileCashbackBreakdownRows("backend", fixtureRows)).toEqual([]);
  });

  it("resolveProfileCashbackBreakdownRows > given fixtures mode > then keeps the design-parity rows", () => {
    expect(resolveProfileCashbackBreakdownRows("fixtures", fixtureRows)).toEqual(fixtureRows);
  });
});

describe("resolveProfileWalletAmount", () => {
  it("resolveProfileWalletAmount > given backend mode and session wallet > then prefers session string", () => {
    expect(resolveProfileWalletAmount("backend", "1,234.56", null)).toBe("1,234.56");
  });

  it("resolveProfileWalletAmount > given a session wallet that is a crypto address > then never shows it as money", () => {
    // The native sign-in handoff fills `session.wallet` from the user's
    // `wallet ?? address` (apps/api auth.service), so a wallet-linked member
    // carries an 0x address there. The money card must not render it.
    const address = "0x52908400098527886E0F7030069857D2E4169EE7";
    expect(resolveProfileWalletAmount("backend", address, null)).toBe(
      PROFILE_WALLET_AMOUNT_PLACEHOLDER,
    );
    expect(resolveProfileWalletAmount("fixtures", address, null)).toBe(
      webProfileWalletSummary.amount,
    );
  });

  it("resolveProfileWalletAmount > given backend mode without session wallet or wallet query > then shows placeholder", () => {
    expect(resolveProfileWalletAmount("backend", null, null)).toBe(
      PROFILE_WALLET_AMOUNT_PLACEHOLDER,
    );
  });

  it("resolveProfileWalletAmount > given backend mode with wallet query ready > then formats netAmountTHB", () => {
    expect(
      resolveProfileWalletAmount("backend", null, {
        netAmountTHB: 1000,
        netAmount: 1000,
        totalPayoutTHB: 1000,
        totalPayoutUSD: 1000,
      }),
    ).toBe("1,000");
  });

  it("resolveProfileWalletAmount > given a stale zero session wallet and a ready live wallet query > then prefers the live wallet balance", () => {
    // Regression: GET /user/profile's cached `wallet` field can lag or hold an
    // unrelated value (e.g. "0.00") while the same wallet-check resource the
    // Wallet screen renders from has already resolved the real balance. The
    // live, authoritative resource must win over the stale session value.
    expect(
      resolveProfileWalletAmount("backend", "0.00", {
        netAmountTHB: 3180.24,
        netAmount: 3180.24,
        totalPayoutTHB: 3180.24,
        totalPayoutUSD: 3180.24,
      }),
    ).toBe("3,180.24");
  });

  it("resolveProfileWalletAmount > given backend mode without session or wallet data > then never returns fixture amount", () => {
    expect(resolveProfileWalletAmount("backend", null, null)).toBe(
      PROFILE_WALLET_AMOUNT_PLACEHOLDER,
    );
    expect(resolveProfileWalletAmount("backend", null, null)).not.toBe(
      webProfileWalletSummary.amount,
    );
  });

  it("resolveProfileWalletAmount > given fixtures mode without session wallet > then uses fixture amount", () => {
    expect(resolveProfileWalletAmount("fixtures", null, null)).toBe(webProfileWalletSummary.amount);
  });
});

describe("resolveProfileCurrency", () => {
  it("resolveProfileCurrency > given Thailand's ISO-3166-1 alpha-2 code > then returns THB", () => {
    // Regression: the backend canonicalizes country to ISO-2 (toIso2Server in
    // apps/api/src/utils/country.ts), so session.region is "TH", never the
    // English display name "Thailand" — comparing against "Thailand" always
    // failed and every backend session showed "USD".
    expect(resolveProfileCurrency("TH")).toBe("THB");
  });

  it("resolveProfileCurrency > given a lowercase Thailand code > then returns THB case-insensitively", () => {
    expect(resolveProfileCurrency("th")).toBe("THB");
  });

  it("resolveProfileCurrency > given a non-Thailand ISO-2 code > then returns USD", () => {
    expect(resolveProfileCurrency("US")).toBe("USD");
  });

  it("resolveProfileCurrency > given no region > then defaults to THB", () => {
    expect(resolveProfileCurrency(undefined)).toBe(webProfileWalletSummary.currency);
    expect(resolveProfileCurrency(null)).toBe(webProfileWalletSummary.currency);
  });
});

/**
 * Linked MyCashback on the profile "Total Cashback" card.
 *
 * The card previously showed GoGoCash money only: it reads POST /withdraw/check,
 * whose `checkWithdraw` has zero references to MyCashback, and the balance
 * breakdown was hidden in live mode because no per-source endpoint was wired. A
 * user linked by scripts/backfill-mycashback-links.ts therefore had withdrawable
 * MyCashback money that the app never showed anywhere.
 *
 * POST /withdraw/check-my-cashback supplies it. `availableTHB` there is
 * `totalMyCashbackTHB - totalWithdrawnTHB`, so it can legitimately be ZERO or
 * NEGATIVE — withdraw.service documents a pre-#810 contested row being deducted
 * twice ("under-pays rather than over-pays"). Those cases must not reach the
 * card: a negative would silently shrink the GoGoCash total the member can
 * actually withdraw, which is a worse lie than omitting the row.
 */
describe("resolveLinkedMyCashbackAvailableTHB", () => {
  const walletMyCashback = (availableTHB: unknown) => ({
    totalMyCashbackTHB: 500,
    totalMyCashbackUSD: 14,
    availableUSD: 3,
    availableTHB,
    conversionIdMyCashback: [],
  });

  it("given a positive linked balance in backend mode > returns it", () => {
    expect(
      resolveLinkedMyCashbackAvailableTHB("backend", walletMyCashback(675)),
    ).toBe(675);
  });

  it("given zero > returns null so no row and no total change", () => {
    expect(
      resolveLinkedMyCashbackAvailableTHB("backend", walletMyCashback(0)),
    ).toBeNull();
  });

  it("given a NEGATIVE available balance > returns null, never reducing the total", () => {
    // Reachable: withdraw.service deducts a contested pre-#810 row's full
    // amount_net from every linked user. Adding this to the total would show a
    // member LESS GoGoCash than they can withdraw.
    expect(
      resolveLinkedMyCashbackAvailableTHB("backend", walletMyCashback(-120.5)),
    ).toBeNull();
  });

  it("given an unlinked account marker > returns null", () => {
    expect(
      resolveLinkedMyCashbackAvailableTHB("backend", {
        ...walletMyCashback(0),
        myCashbackAccountUnlinked: true,
      }),
    ).toBeNull();
  });

  it("given a malformed or missing payload > returns null (fails closed)", () => {
    // #810 rule: a live build shows only what the backend actually returned. A
    // 200-wrapped error envelope must never become a balance.
    expect(resolveLinkedMyCashbackAvailableTHB("backend", null)).toBeNull();
    expect(resolveLinkedMyCashbackAvailableTHB("backend", undefined)).toBeNull();
    expect(
      resolveLinkedMyCashbackAvailableTHB("backend", { message: "nope" }),
    ).toBeNull();
    expect(
      resolveLinkedMyCashbackAvailableTHB("backend", walletMyCashback("abc")),
    ).toBeNull();
  });

  it("given fixtures mode > returns null so the design fixture stays authoritative", () => {
    expect(
      resolveLinkedMyCashbackAvailableTHB("fixtures", walletMyCashback(675)),
    ).toBeNull();
  });
});

describe("resolveProfileCashbackTotalTHB", () => {
  it("adds a positive linked MyCashback balance to the GoGoCash total", () => {
    expect(resolveProfileCashbackTotalTHB(85.53, 675)).toBe(760.53);
  });

  it("given no linked MyCashback > returns the GoGoCash total unchanged", () => {
    expect(resolveProfileCashbackTotalTHB(85.53, null)).toBe(85.53);
  });

  it("keeps satang exact rather than drifting on float addition", () => {
    // 0.1 + 0.2 === 0.30000000000000004. A displayed balance must not gain a
    // trailing-noise digit, and must never be rounded UP past what is payable.
    expect(resolveProfileCashbackTotalTHB(0.1, 0.2)).toBe(0.3);
  });

  it("#3106 > cuts each part to the satang, never rounds one up", () => {
    // 85.539 + 675.005: a round would show 761.55; cut parts are 85.53 + 675.00.
    expect(resolveProfileCashbackTotalTHB(85.539, 675.005)).toBe(760.53);
  });
});

describe("resolveProfileCashbackBreakdownRows (live rows)", () => {
  const fixtureRows = [{ label: "fixture", subtitle: "fixture", amount: "1.00" }];

  it("given a linked MyCashback balance in backend mode > returns both real source rows", () => {
    expect(
      resolveProfileCashbackBreakdownRows("backend", fixtureRows, {
        gogocashTHB: 85.53,
        linkedMyCashbackTHB: 675,
      }),
    ).toEqual([
      {
        label: "MyCashback balance",
        subtitle: "Subject to withdrawal conditions",
        amount: "675.00",
      },
      { label: "GoGoCash balance", subtitle: "GoGoCash", amount: "85.53" },
    ]);
  });

  it("given NO linked MyCashback > stays hidden rather than showing a one-row split", () => {
    // A single "GoGoCash 85.53" row under a heading that promises a split by
    // source tells the member nothing and implies a second source exists.
    expect(
      resolveProfileCashbackBreakdownRows("backend", fixtureRows, {
        gogocashTHB: 85.53,
        linkedMyCashbackTHB: null,
      }),
    ).toEqual([]);
  });

  it("given fixtures mode > still returns the design fixtures untouched", () => {
    expect(
      resolveProfileCashbackBreakdownRows("fixtures", fixtureRows, {
        gogocashTHB: 85.53,
        linkedMyCashbackTHB: 675,
      }),
    ).toEqual(fixtureRows);
  });

  it("given no live context at all > behaves like the old fixtures-only resolver", () => {
    // Back-compat: existing callers that pass two arguments keep working.
    expect(resolveProfileCashbackBreakdownRows("backend", fixtureRows)).toEqual([]);
    expect(resolveProfileCashbackBreakdownRows("fixtures", fixtureRows)).toEqual(
      fixtureRows,
    );
  });
});

/*
 * #1419 hides the MyCashback row for members who do not hold the product, and
 * its own docs say `myCashbackAccountUnlinked` is "the real signal".
 *
 * On the customer route it is not a signal at all. `POST /withdraw/check-my-cashback`
 * passes `req.user.sub` — always a User `_id` — and withdraw.service resolves the
 * `users` collection FIRST, so the branch that sets `myCashbackAccountUnlinked`
 * (reached only when no user matched the id) can never run. The flag is therefore
 * never present on this route, this function always returned true, and #1419 never
 * fired: every member saw a MyCashback row, including members who never had one.
 *
 * #1480 added `myCashbackUserUnlinked`, set precisely when a resolved user holds
 * zero links. That is the signal #1419 wanted. It reaches the customer route, and
 * it is what issue #1468's reporter is looking at when the app reads 0.00.
 */
const zeroTotals = {
  totalMyCashbackTHB: 0,
  totalMyCashbackUSD: 0,
  availableUSD: 0,
  availableTHB: 0,
};

describe("resolveMyCashbackAccountLinked", () => {
  it("given a member holding no link > then reports not linked, so the row is hidden", () => {
    expect(
      resolveMyCashbackAccountLinked("backend", {
        ...zeroTotals,
        myCashbackUserUnlinked: true,
      }),
    ).toBe(false);
  });

  it("given an unclaimed MyCashback account subject > then still reports not linked", () => {
    expect(
      resolveMyCashbackAccountLinked("backend", {
        ...zeroTotals,
        myCashbackAccountUnlinked: true,
      }),
    ).toBe(false);
  });

  it("given a linked member with nothing left > then reports linked, so the row stays", () => {
    // The distinction the whole change exists to preserve: drained is not absent.
    expect(resolveMyCashbackAccountLinked("backend", zeroTotals)).toBe(true);
  });

  it("given an unreadable payload > then reports unknown until registration is proven", () => {
    expect(resolveMyCashbackAccountLinked("backend", null)).toBeNull();
    expect(resolveMyCashbackAccountLinked("backend", { nope: 1 })).toBeNull();
  });

  it("given fixtures mode > then reports linked without consulting the payload", () => {
    expect(
      resolveMyCashbackAccountLinked("fixtures", {
        ...zeroTotals,
        myCashbackUserUnlinked: true,
      }),
    ).toBe(true);
  });

  it("given disabled mode > then reports unknown because registration cannot be proven", () => {
    expect(resolveMyCashbackAccountLinked("disabled", null)).toBeNull();
  });
});
