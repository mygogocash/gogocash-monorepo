import { describe, expect, it } from "vitest";

import {
  mapCheckWithdrawToWalletMetrics,
  type WalletMetricView,
} from "@mobile/api/walletMapper";
import type { WalletTxRow } from "@mobile/api/walletTransactions";
import { deepLinkRoutes } from "@mobile/config/mobileAppConfig";
import { webWalletCashbackSummary } from "@mobile/design/webDesignParity";
import { translateCopy } from "@mobile/i18n/messages";
import { WALLET_WIDGET_INITIAL_PROPS } from "@mobile/widgets/walletWidgetInitialProps";
import {
  WALLET_WIDGET_AMOUNT_HIDDEN,
  WALLET_WIDGET_ENGLISH_STRINGS,
  WALLET_WIDGET_LATEST,
  WALLET_WIDGET_PENDING,
  WALLET_WIDGET_PENDING_AMOUNT,
  WALLET_WIDGET_READY,
  WALLET_WIDGET_SIGN_IN,
  WALLET_WIDGET_UPDATED,
} from "@mobile/widgets/walletWidgetCopy";
import {
  WALLET_WIDGET_DARK,
  WALLET_WIDGET_GREEN,
  WALLET_WIDGET_LIGHT,
} from "@mobile/widgets/walletWidgetPalette";
import type { WalletWidgetProps } from "@mobile/widgets/walletWidgetTypes";
import {
  buildSignedOutWalletWidgetProps,
  buildWalletWidgetSnapshot,
  formatWidgetUpdatedTime,
  selectLatestCashbackRow,
  type WalletWidgetLabels,
  type WalletWidgetSnapshotInput,
} from "@mobile/widgets/widgetSnapshot";
import { DEFAULT_WIDGET_SETTINGS } from "@mobile/widgets/widgetSettings";

/**
 * The widget's privacy and money rules live in the snapshot builder, because
 * the widget itself renders whatever props it is handed. These tests pin:
 *   - hidden amounts produce no amount string anywhere in the props;
 *   - a signed-out card carries no wallet data;
 *   - money is formatted by the app's existing wallet pipeline, never here;
 *   - no identifier of any kind reaches the props.
 */

const ENGLISH_LABELS: WalletWidgetLabels = {
  amountHidden: WALLET_WIDGET_AMOUNT_HIDDEN,
  cashbackReady: WALLET_WIDGET_READY,
  latest: WALLET_WIDGET_LATEST,
  pending: WALLET_WIDGET_PENDING,
  pendingAmount: WALLET_WIDGET_PENDING_AMOUNT,
  signIn: WALLET_WIDGET_SIGN_IN,
  updated: WALLET_WIDGET_UPDATED,
};

/** 09:30 in Bangkok (02:30 UTC) on 22 Oct 2026. */
const READ_AT = Date.UTC(2026, 9, 22, 2, 30);

/** Live metrics exactly as the wallet screen builds them. */
function liveMetrics(readyTHB: number, pendingTHB: number): WalletMetricView[] {
  return mapCheckWithdrawToWalletMetrics(
    {
      netAmount: readyTHB,
      netAmountTHB: readyTHB,
      totalPayoutTHB: readyTHB,
      totalPayoutUSD: 0,
    },
    webWalletCashbackSummary.metrics,
    { approvedAmountTHB: readyTHB, pendingAmountTHB: pendingTHB },
  );
}

function input(
  overrides: Partial<WalletWidgetSnapshotInput> = {},
): WalletWidgetSnapshotInput {
  return {
    figuresReadAt: READ_AT,
    labels: ENGLISH_LABELS,
    latestCashback: {
      amount: "+42.00",
      currency: "THB",
      merchantName: "Orbit Airways",
      statusLabel: "Pending",
    },
    settings: DEFAULT_WIDGET_SETTINGS,
    signedIn: true,
    walletMetrics: liveMetrics(1240.5, 312),
    ...overrides,
  };
}

function build(
  overrides: Partial<WalletWidgetSnapshotInput> = {},
): WalletWidgetProps {
  const props = buildWalletWidgetSnapshot(input(overrides));
  if (!props) throw new Error("expected a snapshot");
  return props;
}

/** Every string anywhere in the props, palettes included. */
function allStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(allStrings);
  if (value && typeof value === "object") {
    return Object.values(value).flatMap(allStrings);
  }
  return [];
}

/** Every key anywhere in the props. */
function allKeys(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => [key, ...allKeys(child)]);
}

/** A money figure: digits with a two-place decimal, e.g. 1,240.50 or 42.00. */
const MONEY_PATTERN = /\d[\d,]*\.\d{2}/;

describe("wallet widget snapshot > amounts shown", () => {
  it("given live wallet figures > then it shows the withdrawable and pending amounts the wallet shows", () => {
    const props = build();
    expect(props.state).toBe("wallet");
    expect(props.readyLabel).toBe("Cashback ready");
    expect(props.readyAmount).toBe("฿1,240.50");
    expect(props.pendingLabel).toBe("Pending");
    expect(props.pendingAmount).toBe("฿312.00");
    expect(props.pendingLine).toBe("Pending ฿312.00");
    expect(props.amountHiddenLabel).toBe("");
    expect(props.signedOutMessage).toBe("");
  });

  it("given a sub-satang balance > then it is cut by the wallet mapper, never rounded up", () => {
    const props = build({ walletMetrics: liveMetrics(1240.509, 0.999) });
    expect(props.readyAmount).toBe("฿1,240.50");
    expect(props.pendingAmount).toBe("฿0.99");
  });

  it("given a figure in another currency > then it uses the wallet's own non-baht form", () => {
    const metrics = liveMetrics(12, 3).map((metric) => ({
      ...metric,
      currency: "USD",
    }));
    const props = build({ walletMetrics: metrics });
    expect(props.readyAmount).toBe("12.00 USD");
    expect(props.pendingAmount).toBe("3.00 USD");
  });

  it("given a zero-balance wallet > then it shows zero rather than nothing", () => {
    const props = build({ walletMetrics: liveMetrics(0, 0) });
    expect(props.readyAmount).toBe("฿0.00");
    expect(props.pendingAmount).toBe("฿0.00");
  });

  it("given the latest cashback > then the medium card line names the shop and its amount", () => {
    const props = build();
    expect(props.latestLabel).toBe("Latest · Orbit Airways");
    expect(props.latestAmount).toBe("+42.00 THB");
    expect(props.latestStatus).toBe("Pending");
  });

  it("given no cashback yet > then the latest line is empty", () => {
    const props = build({ latestCashback: null });
    expect(props.latestLabel).toBe("");
    expect(props.latestAmount).toBe("");
    expect(props.latestStatus).toBe("");
  });

  it("given when the figures were read > then it prints Updated HH:MM in Asia/Bangkok", () => {
    expect(build().updatedLabel).toBe("Updated 09:30");
  });

  it("given a signed-in wallet card > then a tap opens the wallet", () => {
    expect(build().openUrl).toBe(deepLinkRoutes.wallet);
  });
});

describe("wallet widget snapshot > money must be backend-derived", () => {
  it("given the wallet has not loaded > then there is no snapshot to write", () => {
    expect(buildWalletWidgetSnapshot(input({ walletMetrics: null }))).toBeNull();
  });

  it("given fixture metrics with no live figure > then it refuses to show them as money", () => {
    // Fixture rows carry display strings but no `amountTHB`: demo money.
    const fixtureMetrics =
      webWalletCashbackSummary.metrics as unknown as WalletMetricView[];
    expect(
      buildWalletWidgetSnapshot(input({ walletMetrics: fixtureMetrics })),
    ).toBeNull();
  });

  it("given metrics without the withdrawable row > then it refuses rather than substitute another figure", () => {
    const withoutReady = liveMetrics(1240.5, 312).filter(
      (metric) => metric.metricId !== "gogocashWithdrawable",
    );
    expect(
      buildWalletWidgetSnapshot(input({ walletMetrics: withoutReady })),
    ).toBeNull();
  });
});

describe("wallet widget snapshot > hidden amounts", () => {
  const hidden = { ...DEFAULT_WIDGET_SETTINGS, hideAmounts: true };

  it("given hide amounts > then no amount string appears anywhere in the props", () => {
    const props = build({ settings: hidden });
    const strings = allStrings(props);
    expect(strings.filter((s) => MONEY_PATTERN.test(s))).toEqual([]);
    const serialized = JSON.stringify(props);
    for (const figure of ["1,240.50", "1240.5", "312.00", "312", "42.00", "+42"]) {
      expect(serialized).not.toContain(figure);
    }
  });

  it("given hide amounts > then both amounts read as the fixed mask", () => {
    const props = build({ settings: hidden });
    expect(props.readyAmount).toBe("฿••••");
    expect(props.pendingAmount).toBe("฿••••");
    expect(props.pendingLine).toBe("Pending ฿••••");
    expect(props.amountHiddenLabel).toBe("Amount hidden");
  });

  it("given hide amounts > then the mask is a constant, not derived from the balance", () => {
    // A mask built from the number (one bullet per digit) would leak its size.
    const small = build({ settings: hidden, walletMetrics: liveMetrics(1, 2) });
    const large = build({
      settings: hidden,
      walletMetrics: liveMetrics(987654.32, 12345.67),
    });
    expect(small).toEqual(large);
  });

  it("given hide amounts > then the latest line (shop and amount) is dropped entirely", () => {
    const props = build({ settings: hidden });
    expect(props.latestLabel).toBe("");
    expect(props.latestAmount).toBe("");
    expect(props.latestStatus).toBe("");
    expect(JSON.stringify(props)).not.toContain("Orbit Airways");
  });
});

describe("wallet widget snapshot > signed out", () => {
  it("given signed out > then it draws the sign-in card", () => {
    const props = build({ signedIn: false });
    expect(props.state).toBe("signedOut");
    expect(props.signedOutMessage).toBe("Sign in to see your cashback");
    expect(props.openUrl).toBe(deepLinkRoutes.login);
  });

  it("given signed out with wallet data still in memory > then none of it reaches the card", () => {
    const props = build({ signedIn: false });
    for (const field of [
      "readyLabel",
      "readyAmount",
      "pendingLabel",
      "pendingAmount",
      "pendingLine",
      "amountHiddenLabel",
      "latestLabel",
      "latestAmount",
      "latestStatus",
      "updatedLabel",
    ] as const) {
      expect(props[field], field).toBe("");
    }
    expect(allStrings(props).filter((s) => MONEY_PATTERN.test(s))).toEqual([]);
    expect(JSON.stringify(props)).not.toContain("Orbit Airways");
  });

  it("given the dedicated builder > then it matches the signed-out snapshot", () => {
    expect(
      buildSignedOutWalletWidgetProps({
        labels: ENGLISH_LABELS,
        settings: DEFAULT_WIDGET_SETTINGS,
      }),
    ).toEqual(build({ signedIn: false }));
  });

  it("given the build-time initial props > then they are the English green signed-out card", () => {
    // `walletWidgetInitialProps.ts` is written out by hand because the native
    // layout registry cannot resolve `@mobile/*` imports. This pins it to the
    // token-derived palette and the copy table.
    expect(WALLET_WIDGET_INITIAL_PROPS).toEqual(
      buildSignedOutWalletWidgetProps({
        labels: ENGLISH_LABELS,
        settings: DEFAULT_WIDGET_SETTINGS,
      }),
    );
  });
});

describe("wallet widget snapshot > no personal data", () => {
  const FORBIDDEN_KEY =
    /token|email|phone|mobile|account|user|session|(^|_)id$|Id$|birth|name$/i;

  it("given every card state > then no key names an identifier or contact detail", () => {
    const states = [
      build(),
      build({ settings: { style: "auto", hideAmounts: true } }),
      build({ signedIn: false }),
    ];
    for (const props of states) {
      const keys = allKeys(props).filter(
        // `brandName` is the literal "GoGoCash"; checked separately below.
        (key) => key !== "brandName",
      );
      expect(keys.filter((key) => FORBIDDEN_KEY.test(key))).toEqual([]);
      expect(props.brandName).toBe("GoGoCash");
    }
  });

  it("given every card state > then no value looks like an email, phone number or token", () => {
    const strings = allStrings(build());
    expect(strings.filter((s) => /@/.test(s))).toEqual([]);
    expect(strings.filter((s) => /\d{8,}/.test(s))).toEqual([]);
    expect(strings.filter((s) => /^ey[A-Za-z0-9_-]{10,}\./.test(s))).toEqual([]);
  });
});

describe("wallet widget snapshot > styles", () => {
  it("given the default settings > then the card is S1 green", () => {
    const props = build();
    expect(props.colors).toEqual(WALLET_WIDGET_GREEN);
    expect(props.colorsDark).toBeNull();
    expect(WALLET_WIDGET_GREEN.background).toBe("#005D46");
  });

  it("given light or dark > then it uses that palette alone", () => {
    expect(build({ settings: { style: "light", hideAmounts: false } }).colors).toEqual(
      WALLET_WIDGET_LIGHT,
    );
    expect(build({ settings: { style: "dark", hideAmounts: false } }).colors).toEqual(
      WALLET_WIDGET_DARK,
    );
  });

  it("given auto > then it ships both halves so the widget can follow the phone", () => {
    const props = build({ settings: { style: "auto", hideAmounts: false } });
    expect(props.colors).toEqual(WALLET_WIDGET_LIGHT);
    expect(props.colorsDark).toEqual(WALLET_WIDGET_DARK);
  });
});

describe("formatWidgetUpdatedTime", () => {
  it("given an instant > then it prints 24-hour HH:MM in Asia/Bangkok", () => {
    expect(formatWidgetUpdatedTime(Date.UTC(2026, 9, 22, 2, 30))).toBe("09:30");
    expect(formatWidgetUpdatedTime(Date.UTC(2026, 9, 22, 17, 5))).toBe("00:05");
    expect(formatWidgetUpdatedTime(Date.UTC(2026, 9, 22, 6, 0))).toBe("13:00");
  });
});

describe("selectLatestCashbackRow", () => {
  const row = (overrides: Partial<WalletTxRow>): WalletTxRow => ({
    amount: "+10.00",
    brand: "Shop",
    brandIsLabel: false,
    currency: "THB",
    dateLabel: "",
    id: "r",
    identifiers: [],
    info: "",
    infoIsOrderId: false,
    infoIsStatusFallback: false,
    kind: "earn",
    status: "pending",
    statusLabel: "Pending",
    ts: 0,
    ...overrides,
  });

  it("given earnings and withdrawals > then it picks the newest earning that is not failed", () => {
    const rows = [
      row({ id: "wd", kind: "withdraw", ts: 400 }),
      row({ id: "failed", status: "failed", ts: 300 }),
      row({ id: "newest-earn", ts: 200 }),
      row({ id: "older-earn", status: "success", ts: 100 }),
    ];
    expect(selectLatestCashbackRow(rows)?.id).toBe("newest-earn");
  });

  it("given no qualifying row > then there is no latest line", () => {
    expect(selectLatestCashbackRow([])).toBeNull();
    expect(
      selectLatestCashbackRow([row({ kind: "withdraw" }), row({ status: "failed" })]),
    ).toBeNull();
  });
});

describe("wallet widget copy > translations", () => {
  it("given every widget string > then Thai and Vietnamese both resolve", () => {
    for (const english of WALLET_WIDGET_ENGLISH_STRINGS) {
      expect(translateCopy(english, "th"), english).not.toBe(english);
      expect(translateCopy(english, "vi"), english).not.toBe(english);
    }
  });

  it("given a template > then its placeholder survives translation", () => {
    for (const [english, token] of [
      [WALLET_WIDGET_PENDING_AMOUNT, "{amount}"],
      [WALLET_WIDGET_UPDATED, "{time}"],
      [WALLET_WIDGET_LATEST, "{merchant}"],
    ] as const) {
      expect(translateCopy(english, "th")).toContain(token);
      expect(translateCopy(english, "vi")).toContain(token);
    }
  });
});
