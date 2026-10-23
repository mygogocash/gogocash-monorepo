import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// expo-image as a plain <img>, so a load failure can be fired (same seam as home-v2-floating-widget).
vi.mock("expo-image", () => ({
  Image: (props: { source: { uri: string }; onError?: () => void; testID?: string }) =>
    createElement("img", { "data-testid": props.testID, onError: props.onError, src: props.source.uri }),
}));

import { resolveOfferMediaUrl } from "@mobile/api/mediaUrl";
import { BRAND_LOGO_IMAGE_WIDTH } from "@mobile/api/optimizedImageUrl";
import type { WalletTxRow } from "@mobile/api/walletTransactions";
import { getMobileEnv } from "@mobile/config/env";
import { WalletRowMark } from "@mobile/screens/guide/wallet/WalletGuide";

/*
 * Wallet history shows each brand's logo (owner, 2026-10-23): the list row and
 * the detail sheet draw the shop's logo in the round mark; with no logo, or one
 * that fails to load, they keep today's kind icon.
 */
const row = (overrides: Partial<WalletTxRow>): WalletTxRow => ({
  amount: "+22.49",
  brand: "Lazada",
  brandIsLabel: false,
  currency: "THB",
  dateLabel: "Sep 24",
  id: "conv-1",
  identifiers: [],
  info: "Electronics Parts & Accessories",
  infoIsOrderId: false,
  infoIsStatusFallback: false,
  kind: "earn",
  status: "success",
  statusLabel: "Success",
  ts: Date.UTC(2026, 8, 24),
  ...overrides,
});

describe("WalletRowMark", () => {
  it("given a shop row with a logo > then the round mark is the brand's logo", () => {
    render(<WalletRowMark row={row({ logoRef: "https://cdn.example/lazada.png" })} size={40} />);
    // Sized like a brand card, from the same helper the catalog uses.
    expect(screen.getByTestId("guide-wallet-logo").getAttribute("src")).toBe(
      resolveOfferMediaUrl("https://cdn.example/lazada.png", getMobileEnv().apiUrl, { width: BRAND_LOGO_IMAGE_WIDTH }),
    );
    expect(screen.queryByTestId("guide-wallet-kind-icon")).toBeNull();
  });

  it("given the logo fails to load > then it falls back to the kind icon instead of an empty circle", () => {
    render(<WalletRowMark row={row({ logoRef: "https://cdn.example/broken.png" })} size={56} />);
    act(() => {
      fireEvent.error(screen.getByTestId("guide-wallet-logo"));
    });
    expect(screen.queryByTestId("guide-wallet-logo")).toBeNull();
    expect(screen.getByTestId("guide-wallet-kind-icon")).toBeTruthy();
  });

  it("given a row with no logo (a withdrawal, a minted payout, a shop without one) > then it keeps the kind icon", () => {
    render(<WalletRowMark row={row({ kind: "withdraw", brand: "Withdraw", brandIsLabel: true })} size={40} />);
    expect(screen.queryByTestId("guide-wallet-logo")).toBeNull();
    expect(screen.getByTestId("guide-wallet-kind-icon")).toBeTruthy();
  });
});
