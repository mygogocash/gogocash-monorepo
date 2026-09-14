import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import {
  buildFixturePayoutMethods,
  formatBilingualAccountName,
  isDigitPayoutAccountInput,
  mapWithdrawMethodRecordToPayoutMethod,
  maskAccountNumber,
  mergePayoutMethodSave,
  normalizeDigitPayoutAccountInput,
  parseAccountNumberForApi,
  parseBilingualAccountName,
  PayoutAccountValidationError,
  type PayoutMethod,
} from "@mobile/withdraw/payoutMethodModel";
import { resolvePayoutMethodsQueryKey } from "@mobile/withdraw/payoutMethodsQueryKey";

describe("payoutMethodModel", () => {
  it("formatBilingualAccountName > given Thai and English > then joins with a pipe", () => {
    expect(formatBilingualAccountName("สมชาย ใจดี", "Somchai Jaidee")).toBe(
      "สมชาย ใจดี | Somchai Jaidee",
    );
  });

  it("formatBilingualAccountName > given only Thai > then keeps the stored single name", () => {
    expect(formatBilingualAccountName("Ada Lovelace", "")).toBe("Ada Lovelace");
  });

  it("parseBilingualAccountName > given a joined name > then splits Thai and English", () => {
    expect(
      parseBilingualAccountName("สมชาย ใจดี | Somchai Jaidee"),
    ).toEqual({
      thaiName: "สมชาย ใจดี",
      englishName: "Somchai Jaidee",
    });
  });

  it("parseBilingualAccountName > given a legacy single name > then leaves English empty", () => {
    expect(parseBilingualAccountName("Ada Lovelace")).toEqual({
      thaiName: "Ada Lovelace",
      englishName: "",
    });
  });

  it("maskAccountNumber > given long account > then masks all but last four digits", () => {
    expect(maskAccountNumber("1234567890")).toBe("****7890");
  });

  it("mergePayoutMethodSave > given a server record on create > then keeps the server id", () => {
    // The backend create path passes the mapped server record back in as the
    // draft with no existingId. Minting a fresh id there would put an id in the
    // cache that the API has never seen, so a follow-up edit or delete would
    // address a method that does not exist.
    const serverRecord: PayoutMethod = {
      id: "wm_server_issued_1",
      type: "bank",
      bankName: "Test Bank",
      accountNo: "1234567890",
      accountName: "Somchai",
      isDefault: false,
    };

    const { methods, saved } = mergePayoutMethodSave([], serverRecord);

    expect(saved.id).toBe("wm_server_issued_1");
    expect(methods.at(-1)?.id).toBe("wm_server_issued_1");
  });

  it("mergePayoutMethodSave > given no global crypto (Hermes) > then still mints an id", () => {
    // Hermes has no `crypto` global, so a bare `crypto.randomUUID()` throws
    // "Property 'crypto' doesn't exist" and crashes the save. Node provides
    // the global, which is why this gap only ever appeared on native.
    const originalCrypto = globalThis.crypto;
    Reflect.deleteProperty(globalThis, "crypto");

    try {
      const { saved } = mergePayoutMethodSave([], {
        type: "bank",
        bankName: "Test Bank",
        accountNo: "1234567890",
        accountName: "Somchai",
        isDefault: true,
      });

      expect(saved.id).toEqual(expect.any(String));
      expect(saved.id.length).toBeGreaterThan(0);
    } finally {
      Object.defineProperty(globalThis, "crypto", {
        configurable: true,
        enumerable: false,
        value: originalCrypto,
        writable: true,
      });
    }
  });

  it("digit account normalization > strips safe paste separators without deleting invalid letters", () => {
    expect(normalizeDigitPayoutAccountInput(" 089-123 4567 ")).toBe(
      "0891234567",
    );
    expect(normalizeDigitPayoutAccountInput("089A-123")).toBe("089A123");
    expect(isDigitPayoutAccountInput("089-123 4567")).toBe(true);
    expect(isDigitPayoutAccountInput("089A-123")).toBe(false);
  });

  it("account parser > returns a typed validation outcome for non-digit input", () => {
    expect(() => parseAccountNumberForApi("089A123")).toThrowError(
      expect.objectContaining({
        name: "PayoutAccountValidationError",
        reason: "digits_only",
      }),
    );
    expect(() => parseAccountNumberForApi("****4567")).toThrowError(
      PayoutAccountValidationError,
    );
  });

  it("mapWithdrawMethodRecordToPayoutMethod > maps API record fields", () => {
    expect(
      mapWithdrawMethodRecordToPayoutMethod({
        _id: "method-1",
        account_name: "Demo Shopper",
        account_no: "0891234567",
        bank_name: "PromptPay (Phone)",
        is_default: true,
      }),
    ).toEqual({
      id: "method-1",
      type: "promptpay",
      bankName: "PromptPay (Phone)",
      accountNo: "0891234567",
      accountName: "Demo Shopper",
      isDefault: true,
      maskedAccount: "****4567",
    });
  });

  it("mergePayoutMethodSave > given new default method > then clears other defaults", () => {
    const seed = buildFixturePayoutMethods();
    const next = mergePayoutMethodSave(seed, {
      type: "bank",
      bankName: "SCB",
      accountNo: "1111222233",
      accountName: "New Account",
      isDefault: true,
    });

    expect(next.methods).toHaveLength(seed.length + 1);
    expect(next.methods.filter((method) => method.isDefault)).toHaveLength(1);
    expect(next.saved.accountName).toBe("New Account");
    expect(next.saved.isDefault).toBe(true);
  });
});

describe("usePayoutMethods shared cache", () => {
  it("saveMethod > given fixtures mode > then query cache updates are visible to later readers", () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "fixtures");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "");

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const queryKey = resolvePayoutMethodsQueryKey("", "anon");
    const seed = buildFixturePayoutMethods();
    queryClient.setQueryData(queryKey, seed);

    const { methods: nextMethods, saved } = mergePayoutMethodSave(seed, {
      type: "bank",
      bankName: "SCB",
      accountNo: "5555666677",
      accountName: "Saved In Shared Cache",
      isDefault: false,
    });
    queryClient.setQueryData(queryKey, nextMethods);

    const reader = queryClient.getQueryData<PayoutMethod[]>(queryKey) ?? [];
    expect(reader.some((method) => method.id === saved.id)).toBe(true);
    expect(saved.accountName).toBe("Saved In Shared Cache");

    vi.unstubAllEnvs();
  });
});
