import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement, type ReactNode } from "react";
import { renderHook, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getMobileEnv } from "@mobile/config/env";
import { resolvePayoutMethodsQueryKey } from "@mobile/withdraw/payoutMethodsQueryKey";
import { usePayoutMethods, type PayoutMethod } from "@mobile/withdraw/usePayoutMethods";

// The native expo-updates channel, so a case can claim a dApp Store binary.
const channel = vi.hoisted(() => ({ current: undefined as string | undefined }));

vi.mock("@mobile/config/distributionChannel", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/config/distributionChannel")>();
  return { ...actual, readNativeUpdateChannel: () => channel.current };
});

const usePayoutMethodsSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../withdraw/usePayoutMethods.ts"),
  "utf8",
);

const moneyActionSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../screens/CustomerMoneyActionScreen.tsx"),
  "utf8",
);
const withdrawMethodSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../screens/CustomerWithdrawMethodScreen.tsx"),
  "utf8",
);

describe("payout methods shared state (source signals)", () => {
  it("CustomerMoneyActionScreen > reads and writes payout methods via usePayoutMethods", () => {
    expect(moneyActionSource).toContain("usePayoutMethods");
    expect(moneyActionSource).toContain("saveMethod");
    expect(moneyActionSource).not.toContain("INITIAL_METHODS");
    expect(moneyActionSource).not.toContain("setMethods(");
  });

  it("CustomerWithdrawMethodScreen > renders methods from usePayoutMethods", () => {
    expect(withdrawMethodSource).toContain("usePayoutMethods");
    expect(withdrawMethodSource).not.toContain("webWithdrawMethodPage.methods.map");
  });
});

describe("usePayoutMethods hook (render)", () => {
  it("usePayoutMethods > backend mode > does not seed fixture methods as initialData", () => {
    expect(usePayoutMethodsSource).toContain(
      "initialData: useFixtures ? buildFixturePayoutMethods() : undefined",
    );
    expect(usePayoutMethodsSource).toContain(
      "useFixtures\n    ? (query.data ?? buildFixturePayoutMethods())\n    : (query.data ?? [])",
    );
  });

  it("saveMethod > given fixtures mode > then a second hook instance sees the saved method", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "fixtures");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "");

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);

    const { result: writer } = renderHook(() => usePayoutMethods(), { wrapper });
    await waitFor(() => {
      expect(writer.current.status).toBe("ready");
    });

    await act(async () => {
      await writer.current.saveMethod({
        type: "bank",
        bankName: "SCB",
        accountNo: "5555666677",
        accountName: "Saved In Shared Cache",
        isDefault: false,
      });
    });

    const { result: reader } = renderHook(() => usePayoutMethods(), { wrapper });
    await waitFor(() => {
      expect(
        reader.current.methods.some((method) => method.accountName === "Saved In Shared Cache"),
      ).toBe(true);
    });

    vi.unstubAllEnvs();
  });
});

describe("usePayoutMethods on a dApp Store build (#2998)", () => {
  const seeded: PayoutMethod[] = [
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

  // Fixtures mode with no session: the cache entry the hook reads is seeded
  // with one bank and one crypto method, replacing the fixture banks.
  function renderSeededHook(nativeChannel: string) {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "fixtures");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "");
    channel.current = nativeChannel;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(
      resolvePayoutMethodsQueryKey(getMobileEnv().apiUrl ?? "", "anon"),
      seeded,
    );
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    return { queryClient, ...renderHook(() => usePayoutMethods(), { wrapper }) };
  }

  afterEach(() => {
    channel.current = undefined;
    vi.unstubAllEnvs();
  });

  it("given production-dappstore > then methods and findMethodById hide the saved crypto wallet", () => {
    const { result } = renderSeededHook("production-dappstore");
    expect(result.current.methods.map((method) => method.id)).toEqual(["bank-1"]);
    expect(result.current.findMethodById("crypto-1")).toBeUndefined();
    expect(result.current.findMethodById("bank-1")?.type).toBe("bank");
    expect(result.current.status).toBe("ready");
  });

  it("given production-dappstore > then the cache still holds the crypto wallet", () => {
    const { queryClient } = renderSeededHook("production-dappstore");
    const cached = queryClient.getQueryData<PayoutMethod[]>(
      resolvePayoutMethodsQueryKey(getMobileEnv().apiUrl ?? "", "anon"),
    );
    expect(cached?.map((method) => method.id)).toEqual(["bank-1", "crypto-1"]);
  });

  it("given production > then both methods stay", () => {
    const { result } = renderSeededHook("production");
    expect(result.current.methods.map((method) => method.id)).toEqual([
      "bank-1",
      "crypto-1",
    ]);
    expect(result.current.findMethodById("crypto-1")?.type).toBe("crypto");
  });

  it("given production-dappstore > when it re-renders with unchanged data > then the list identity is stable", () => {
    const { result, rerender } = renderSeededHook("production-dappstore");
    const first = result.current;
    rerender();
    expect(result.current.methods).toBe(first.methods);
    expect(result.current.findMethodById).toBe(first.findMethodById);
  });
});
