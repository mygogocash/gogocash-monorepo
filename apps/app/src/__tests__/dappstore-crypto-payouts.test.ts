import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  COMPILED_COUNTRIES,
  isStablecoinOnlyMarket,
  type CountryRecord,
} from "@gogocash/contracts";

/*
 * #2998: the Solana dApp Store builds must neither offer nor advertise the
 * older EVM stablecoin ("crypto") payout rail. The pure resolvers take the
 * channel answer as a REQUIRED `dappStore` input; only the thin getter
 * `isDappStoreBuild()` reads the native expo-updates channel, which is mocked
 * here so each case can claim one.
 */
const channel = vi.hoisted(() => ({ current: undefined as string | undefined }));
vi.mock("@mobile/config/distributionChannel", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/config/distributionChannel")>();
  return { ...actual, readNativeUpdateChannel: () => channel.current };
});

import {
  PAYOUT_METHOD_TABS,
  isWeb3ExcludedFromMobileBackend,
  resolvePayoutMethodTabs,
  type PayoutMethodTab,
} from "@mobile/api/backendIntegrationScope";
import type { AccountDataSource } from "@mobile/auth/routeGuard";
import {
  DAPP_STORE_PAYOUT_COPY,
  isDappStoreBuild,
  payoutCopyForBuild,
} from "@mobile/config/dappStorePayouts";
import { translateCopy } from "@mobile/i18n/messages";
import { ONBOARDING_COPY } from "@mobile/onboarding/onboardingCopy";
import {
  payoutRailsForMarket,
  payoutRailsLine,
  presentedPayoutRails,
} from "@mobile/onboarding/v2/welcomeModel";
import {
  payoutUnavailableMarketName,
  withdrawCopy,
} from "@mobile/screens/customerMoneyAction/moneyActionCopy";
import {
  withoutCryptoPayoutMethods,
  type PayoutMethod,
} from "@mobile/withdraw/payoutMethodModel";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

/** Any way a line can name the crypto rail, in en, th and vi. */
const CRYPTO_WORDS = /crypto|stable\s*coin|usdt|usdc|\bevm\b|คริปโต|tiền mã hóa|tiền điện tử/i;

const BRAZIL: CountryRecord = {
  iso2: "BR",
  name: "Brazil",
  timezone: "America/Sao_Paulo",
  locale_ids: ["en"],
  payout_rails: ["bank"],
  fee_lane: "USD",
};
/** A Create-country market whose only rail is crypto (registry-only). */
const CAMBODIA: CountryRecord = {
  iso2: "KH",
  name: "Cambodia",
  timezone: "Asia/Phnom_Penh",
  locale_ids: ["en"],
  payout_rails: ["crypto"],
  fee_lane: "USD",
};

/**
 * The resolver exactly as it was before the dApp Store gate (main d9e139639),
 * kept as the oracle that proves every other channel is unchanged.
 */
function preGatePayoutMethodTabs(
  source: AccountDataSource,
  options: {
    minipayRuntime?: boolean;
    market?: string;
    countries?: readonly CountryRecord[];
  },
): readonly PayoutMethodTab[] {
  const registry =
    options.countries && options.countries.length > 0
      ? options.countries
      : undefined;
  if (isStablecoinOnlyMarket(options.market, registry)) {
    return PAYOUT_METHOD_TABS.filter((tab) => tab === "crypto");
  }
  if (isWeb3ExcludedFromMobileBackend(source) && !options.minipayRuntime) {
    return PAYOUT_METHOD_TABS.filter((tab) => tab !== "crypto");
  }
  return PAYOUT_METHOD_TABS;
}

const SOURCES: readonly AccountDataSource[] = ["backend", "fixtures", "disabled"];
const MINIPAY = [undefined, false, true] as const;
const MARKETS = [
  undefined,
  "",
  "TH",
  "th",
  "VN",
  " vn ",
  "PH",
  "LA",
  "ID",
  "SG",
  "MY",
  "MM",
  "BR",
  "KH",
  "US",
  "SEA",
] as const;
const REGISTRIES: readonly (readonly CountryRecord[] | undefined)[] = [
  undefined,
  [],
  [BRAZIL],
  [...COMPILED_COUNTRIES, CAMBODIA],
];

function matrix() {
  return SOURCES.flatMap((source) =>
    MINIPAY.flatMap((minipayRuntime) =>
      MARKETS.flatMap((market) =>
        REGISTRIES.map((countries) => ({
          source,
          options: { minipayRuntime, market, countries },
        })),
      ),
    ),
  );
}

afterEach(() => {
  channel.current = undefined;
});

describe("resolvePayoutMethodTabs > off the dApp Store channels", () => {
  it("is identical to the pre-gate resolver for every source, runtime, market and registry", () => {
    const rows = matrix();
    expect(rows.length).toBeGreaterThan(500);
    for (const { source, options } of rows) {
      expect(
        resolvePayoutMethodTabs(source, { ...options, dappStore: false }),
        JSON.stringify({ source, ...options, countries: options.countries?.length }),
      ).toEqual(preGatePayoutMethodTabs(source, options));
    }
  });

  it("still hands back the shared tab list itself where every tab is offered", () => {
    expect(resolvePayoutMethodTabs("fixtures", { dappStore: false })).toBe(
      PAYOUT_METHOD_TABS,
    );
  });

  it("keeps the crypto-only tab for VN, PH and LA", () => {
    for (const market of ["VN", "PH", "LA"]) {
      expect(
        resolvePayoutMethodTabs("backend", { market, dappStore: false }),
      ).toEqual(["crypto"]);
    }
  });
});

describe("resolvePayoutMethodTabs > on the dApp Store channels", () => {
  it("never returns the crypto tab, for any source, runtime, market or registry", () => {
    for (const { source, options } of matrix()) {
      const tabs = resolvePayoutMethodTabs(source, { ...options, dappStore: true });
      expect(tabs).not.toContain("crypto");
      // Only the crypto tab is removed; nothing else moves.
      expect(tabs).toEqual(
        preGatePayoutMethodTabs(source, options).filter((tab) => tab !== "crypto"),
      );
    }
  });

  it("gives Thailand its bank and PromptPay tabs, in every runtime", () => {
    for (const market of [undefined, "TH"]) {
      expect(resolvePayoutMethodTabs("backend", { market, dappStore: true })).toEqual([
        "promptpay",
        "bank",
      ]);
      expect(
        resolvePayoutMethodTabs("backend", {
          market,
          minipayRuntime: true,
          dappStore: true,
        }),
      ).toEqual(["promptpay", "bank"]);
      expect(resolvePayoutMethodTabs("fixtures", { market, dappStore: true })).toEqual([
        "promptpay",
        "bank",
      ]);
    }
  });

  it.each(["VN", "PH", "LA"])("gives %s no payout tab at all", (market) => {
    expect(resolvePayoutMethodTabs("backend", { market, dappStore: true })).toEqual([]);
    expect(
      resolvePayoutMethodTabs("backend", {
        market,
        countries: COMPILED_COUNTRIES,
        dappStore: true,
      }),
    ).toEqual([]);
  });

  it("gives a registry-only market whose only rail is crypto no payout tab", () => {
    expect(
      resolvePayoutMethodTabs("backend", {
        market: "KH",
        countries: [...COMPILED_COUNTRIES, CAMBODIA],
        dappStore: true,
      }),
    ).toEqual([]);
  });

  it("leaves a registry-only bank market its fiat tabs", () => {
    expect(
      resolvePayoutMethodTabs("backend", {
        market: "BR",
        countries: [BRAZIL],
        dappStore: true,
      }),
    ).toEqual(["promptpay", "bank"]);
  });
});

describe("isDappStoreBuild (thin getter over the native channel)", () => {
  it.each([
    ["production-dappstore", true],
    ["dappstore-devnet", true],
    ["production", false],
    ["preview", false],
    ["Production-Dappstore", false],
    [undefined, false],
  ] as const)("channel %s > %s", (value, expected) => {
    channel.current = value;
    expect(isDappStoreBuild()).toBe(expected);
  });
});

describe("payout copy on the dApp Store channels", () => {
  it("names bank and PromptPay for Thailand, and no crypto wallet", () => {
    const rails = presentedPayoutRails(payoutRailsForMarket("TH"), { dappStore: true });
    expect(rails).toEqual(["bank", "promptpay"]);
    expect(payoutRailsLine(rails)).toBe("Withdraw to a bank account or PromptPay.");
  });

  it.each(["VN", "PH", "LA"])("names no rail and no line for %s", (market) => {
    const rails = presentedPayoutRails(payoutRailsForMarket(market), { dappStore: true });
    expect(rails).toEqual([]);
    expect(payoutRailsLine(rails)).toBeNull();
  });

  it("leaves every market's rails untouched off the dApp Store channels", () => {
    for (const country of COMPILED_COUNTRIES) {
      const rails = payoutRailsForMarket(country.iso2);
      expect(presentedPayoutRails(rails, { dappStore: false })).toBe(rails);
    }
    expect(payoutRailsLine(payoutRailsForMarket("TH"))).toBe(
      "Withdraw to a bank account, PromptPay or a crypto wallet.",
    );
  });

  it.each(["en", "th", "vi"] as const)(
    "given %s > then no compiled market's dApp Store rails line names crypto",
    (locale) => {
      for (const country of COMPILED_COUNTRIES) {
        const line = payoutRailsLine(
          presentedPayoutRails(country.payout_rails, { dappStore: true }),
        );
        if (line === null) continue;
        expect(translateCopy(line, locale), country.iso2).not.toMatch(CRYPTO_WORDS);
      }
    },
  );

  it("swaps the wallet's withdrawn hint for a variant with no crypto wallet", () => {
    const hint = "Already sent to your bank or crypto wallet.";
    expect(payoutCopyForBuild(hint, { dappStore: true })).toBe(
      "Already sent to your payout account.",
    );
    expect(payoutCopyForBuild(hint, { dappStore: false })).toBe(hint);
    expect(payoutCopyForBuild("Cashback already paid out.", { dappStore: true })).toBe(
      "Cashback already paid out.",
    );
  });

  it("maps only lines that name crypto, to lines that do not", () => {
    const entries = Object.entries(DAPP_STORE_PAYOUT_COPY);
    expect(entries.length).toBeGreaterThan(0);
    for (const [from, to] of entries) {
      expect(from).toMatch(CRYPTO_WORDS);
      for (const locale of ["en", "th", "vi"] as const) {
        expect(translateCopy(to, locale), `${locale}: ${to}`).not.toMatch(CRYPTO_WORDS);
      }
    }
  });

  it.each(["th", "vi"] as const)(
    "given %s > then every new no-crypto line is translated",
    (locale) => {
      const lines = [
        "Withdraw to a bank account or PromptPay.",
        ...Object.values(DAPP_STORE_PAYOUT_COPY),
        withdrawCopy.unavailableTitle,
        withdrawCopy.unavailableBody,
        withdrawCopy.unavailableBodyMarket,
      ];
      for (const line of lines) {
        const translated = translateCopy(line, locale);
        expect(translated, line).not.toBe(line);
        expect(translated, line).not.toMatch(CRYPTO_WORDS);
      }
      expect(translateCopy(withdrawCopy.unavailableBodyMarket, locale)).toContain(
        "{market}",
      );
    },
  );

  it("puts the dApp Store rails line in the onboarding catalogue", () => {
    expect(ONBOARDING_COPY).toContain("Withdraw to a bank account or PromptPay.");
  });
});

describe("withdrawals-unavailable state", () => {
  it("names the member's market from the registry, or nothing", () => {
    expect(payoutUnavailableMarketName("VN", [])).toBe("Vietnam");
    expect(payoutUnavailableMarketName(" ph ", [])).toBe("Philippines");
    expect(payoutUnavailableMarketName("LA", COMPILED_COUNTRIES)).toBe("Laos");
    expect(
      payoutUnavailableMarketName("KH", [...COMPILED_COUNTRIES, CAMBODIA]),
    ).toBe("Cambodia");
    expect(payoutUnavailableMarketName("US", [])).toBeNull();
    expect(payoutUnavailableMarketName(undefined, [])).toBeNull();
  });

  it("states the build, not a fault, and never names crypto", () => {
    expect(withdrawCopy.unavailableBodyMarket).toBe(
      "Withdrawals for your country ({market}) aren't available in this version of GoGoCash.",
    );
    expect(withdrawCopy.unavailableBody).toBe(
      "Withdrawals for your country aren't available in this version of GoGoCash.",
    );
    for (const line of [
      withdrawCopy.unavailableTitle,
      withdrawCopy.unavailableBody,
      withdrawCopy.unavailableBodyMarket,
    ]) {
      expect(line).not.toMatch(CRYPTO_WORDS);
    }
  });
});

describe("saved payout methods on the dApp Store channels", () => {
  const methods: PayoutMethod[] = [
    {
      id: "bank-1",
      type: "bank",
      bankName: "Bangkok Bank",
      accountNo: "1234567890",
      accountName: "Ada Lovelace",
      isDefault: true,
    },
    {
      id: "crypto-1",
      type: "crypto",
      bankName: "Crypto Wallet",
      accountNo: `0x${"a".repeat(40)}`,
      accountName: "Crypto Wallet",
      isDefault: false,
    },
  ];

  it("hides a saved crypto wallet on the dApp Store channels", () => {
    expect(
      withoutCryptoPayoutMethods(methods, { dappStore: true }).map((m) => m.id),
    ).toEqual(["bank-1"]);
  });

  it("returns the same list untouched everywhere else", () => {
    expect(withoutCryptoPayoutMethods(methods, { dappStore: false })).toBe(methods);
  });
});

describe("wiring: call sites pass the channel answer, and only the getter reads it", () => {
  it("reads the native channel in the getter, and nowhere in the pure resolvers", () => {
    const gate = read("src/config/dappStorePayouts.ts");
    const getter =
      /export function isDappStoreBuild\([\s\S]*?\n\}\n/.exec(gate)?.[0] ?? "";
    expect(getter).toContain("readNativeUpdateChannel()");
    for (const pure of [
      "src/api/backendIntegrationScope.ts",
      "src/onboarding/v2/welcomeModel.ts",
      "src/onboarding/onboardingCards.ts",
      "src/withdraw/payoutMethodModel.ts",
      "src/screens/customerMoneyAction/moneyActionCopy.ts",
    ]) {
      // Line comments first: a `/*` inside one would open a fake block comment.
      const code = read(pure)
        .replace(/\/\/.*$/gm, "")
        .replace(/\/\*[\s\S]*?\*\//g, "");
      expect(code, pure).not.toContain("readNativeUpdateChannel");
      expect(code, pure).not.toContain("isDappStoreBuild");
      expect(code, pure).not.toContain("@mobile/config/distributionChannel");
      expect(code, pure).not.toContain("@mobile/config/dappStorePayouts");
    }
  });

  it("makes dappStore a required input of every pure resolver", () => {
    expect(read("src/api/backendIntegrationScope.ts")).toMatch(
      /export function resolvePayoutMethodTabs\([\s\S]*?options: \{[\s\S]*?\n\s+dappStore: boolean;/,
    );
    expect(read("src/onboarding/onboardingCards.ts")).toMatch(
      /export function legacyOnboardingCards\(\s*market: string \| null \| undefined,\s*input: \{ dappStore: boolean \},?\s*\)/,
    );
    expect(read("src/onboarding/v2/welcomeModel.ts")).toMatch(
      /export function presentedPayoutRails\([\s\S]*?input: \{ dappStore: boolean \}/,
    );
  });

  it.each([
    ["src/screens/CustomerMoneyActionScreen.tsx", /resolvePayoutMethodTabs\(env\.accountDataSource, \{[\s\S]*?dappStore,?/],
    ["src/onboarding/useOnboardingExperience.ts", /legacyOnboardingCards\(market, \{ dappStore/],
    ["src/screens/v2/home/GuestWelcomeCards.tsx", /presentedPayoutRails\(payoutRailsForMarket\(market\), \{[\s\S]*?dappStore/],
    ["src/withdraw/usePayoutMethods.ts", /withoutCryptoPayoutMethods\(/],
    ["src/screens/CustomerAccountSetupScreen.tsx", /showCryptoOption=\{!dappStore\}/],
    ["src/screens/CustomerWalletScreen.tsx", /tc\(payoutCopyForBuild\(metric\.hint, \{ dappStore/],
    ["src/screens/v2/activity/ActivityBalanceCard.tsx", /tc\(payoutCopyForBuild\(metric\.hint, \{ dappStore/],
  ] as const)("%s passes the channel answer", (file, pattern) => {
    const source = read(file);
    expect(source).toContain("isDappStoreBuild()");
    expect(source).toMatch(pattern);
  });
});
