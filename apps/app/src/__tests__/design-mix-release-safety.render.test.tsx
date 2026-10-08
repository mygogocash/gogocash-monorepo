import { createElement } from "react";
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// A release build: no design mix pieces at all.
vi.hoisted(() => {
  delete process.env.EXPO_PUBLIC_DESIGN_MIX;
});

const redirects: string[] = [];
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  Redirect: ({ href }: { href: string }) => {
    redirects.push(String(href));
    return null;
  },
  useLocalSearchParams: () => ({}),
}));

import WalletTransactionsRoute from "../../app/wallet/transactions";

describe("design mix > /wallet/transactions in a release build", () => {
  it("route > given the mix is off > then it goes where main sends an unknown wallet path", () => {
    render(createElement(WalletTransactionsRoute));
    expect(redirects).toEqual(["/wallet?tab=messages"]);
  });
});
