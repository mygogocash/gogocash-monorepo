import { describe, expect, it } from "vitest";

import type { SolanaWithdrawConfig } from "./solanaWithdrawApi";
import { resolveSolanaWithdrawOffer } from "./solanaWithdrawOffer";

/*
 * #2997: "Solana wallet (USDC)" shows in WithdrawMethodField only when all
 * hold: getSolanaWalletMode() is "enabled", the MWA module is present, and
 * GET /withdraw/solana/config says enabled for the same cluster and SIWS
 * domain (contract v0 §10.1: identity.uri must string-equal siws_uri).
 */

const CONFIG: SolanaWithdrawConfig = {
  enabled: true,
  unavailable_reason: null,
  cluster: "devnet",
  program_id: "HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje",
  usdc_mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  siws_domain: "app-staging.gogocash.co",
  siws_uri: "https://app-staging.gogocash.co",
  ledger_currency: "THB",
  min_payout_atomic: "1000000",
  max_payout_atomic: "5000000",
  active_withdrawal_id: null,
};

const BASE = {
  mode: "enabled" as const,
  walletAvailable: true,
  buildCluster: "devnet",
  config: CONFIG,
};

describe("resolveSolanaWithdrawOffer", () => {
  it("offers the method when flag, MWA and config agree", () => {
    expect(resolveSolanaWithdrawOffer(BASE)).toBe(true);
  });

  it.each([
    ["the build ceiling is hidden", { mode: "hidden" as const }],
    ["the MWA module is absent", { walletAvailable: false }],
    ["the build has no cluster", { buildCluster: undefined }],
    ["the build cluster is unknown", { buildCluster: "testnet" }],
    ["config is not loaded", { config: null }],
    [
      "config says disabled",
      {
        config: {
          ...CONFIG,
          enabled: false,
          unavailable_reason: "disabled" as const,
        },
      },
    ],
    [
      "config is paused",
      {
        config: {
          ...CONFIG,
          enabled: false,
          unavailable_reason: "paused" as const,
        },
      },
    ],
    ["config is for another cluster", { config: { ...CONFIG, cluster: "mainnet" as const } }],
    [
      "the SIWS URI is production on a devnet build",
      { config: { ...CONFIG, siws_uri: "https://app.gogocash.co" } },
    ],
    [
      "the SIWS domain differs from the identity host",
      { config: { ...CONFIG, siws_domain: "app.gogocash.co" } },
    ],
    [
      "the SIWS URI differs only by a trailing slash",
      { config: { ...CONFIG, siws_uri: "https://app-staging.gogocash.co/" } },
    ],
  ])("hides it when %s", (_label, override) => {
    expect(resolveSolanaWithdrawOffer({ ...BASE, ...override })).toBe(false);
  });

  it("matches a mainnet build against the production identity", () => {
    expect(
      resolveSolanaWithdrawOffer({
        ...BASE,
        buildCluster: "mainnet",
        config: {
          ...CONFIG,
          cluster: "mainnet",
          siws_domain: "app.gogocash.co",
          siws_uri: "https://app.gogocash.co",
        },
      }),
    ).toBe(true);
  });
});
