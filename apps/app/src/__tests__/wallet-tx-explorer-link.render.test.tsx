import { createElement } from "react";
import { Linking } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WalletTxExplorerLink } from "@mobile/wallet/WalletTxExplorerLink";

/*
 * #2997 history: a paid Solana USDC row links Solana Explorer. The link only
 * ever opens https://explorer.solana.com/ URLs.
 */

const URL = "https://explorer.solana.com/tx/5EMWeLtCM3Bofpf5DHDq3fKbgWPk2C4SZYFq6vCkPd4kYXWJWeePWvJyvJ3yfrC1tSEGMNcPDiRdUHD4RVYfg5Ru?cluster=devnet";

describe("WalletTxExplorerLink", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens the row's Explorer URL", () => {
    const open = vi.spyOn(Linking, "openURL").mockResolvedValue(true);
    render(createElement(WalletTxExplorerLink, { row: { explorerUrl: URL } }));
    const link = screen.getByTestId("wallet-tx-explorer-link");
    expect(link.textContent).toBe("View on Solana Explorer");
    fireEvent.click(link);
    expect(open).toHaveBeenCalledWith(URL);
  });

  it.each([
    ["no URL", {}],
    ["a non-Explorer URL", { explorerUrl: "https://evil.example/tx/abc" }],
  ])("renders nothing for %s", (_label, row) => {
    render(createElement(WalletTxExplorerLink, { row }));
    expect(screen.queryByTestId("wallet-tx-explorer-link")).toBeNull();
  });
});
