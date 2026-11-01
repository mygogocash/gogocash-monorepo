import { describe, expect, it } from "vitest";

import {
  actionsSummary,
  activeCredentialsForEnv,
  authModeLabel,
  capLabel,
  identityPrimaryLabel,
  keyEnvTitle,
  keyEnvWord,
  makeKeyLabel,
  maskCredentialId,
  newKeyTitle,
  partnerStatusWords,
  rankLabel,
  settingsVersionLabel,
  valueKindLabel,
  verificationLabel,
} from "./partnerModel";

describe("partnerModel", () => {
  it("maps hmac auth to Signed requests", () => {
    expect(authModeLabel("hmac")).toBe("Signed requests");
  });

  it("masks a credential id without leaking the middle", () => {
    expect(maskCredentialId("pk_mock_abcdef12")).toBe("pk_moc••••ef12");
    expect(maskCredentialId("short")).toBe("short");
  });

  it("uses Draft and Live status words from the kit", () => {
    expect(partnerStatusWords("draft")).toEqual({ status: "Draft" });
    expect(partnerStatusWords("live")).toEqual({ status: "Live" });
    expect(partnerStatusWords("sandbox")).toEqual({
      label: "Sandbox",
      tone: "warning",
    });
    expect(partnerStatusWords("suspended")).toEqual({
      label: "Suspended",
      tone: "danger",
    });
  });

  it("calls sandbox keys test keys on the boards", () => {
    expect(keyEnvWord("sandbox")).toBe("test");
    expect(keyEnvTitle("sandbox")).toBe("Test keys");
    expect(makeKeyLabel("sandbox")).toBe("Make a test key");
    expect(newKeyTitle("MiniPay", "sandbox")).toBe("New test key for MiniPay");
    expect(keyEnvTitle("live")).toBe("Live keys");
    expect(makeKeyLabel("live")).toBe("Make a live key");
  });

  it("labels actions the way the opened board reads", () => {
    expect(verificationLabel("first_party")).toBe("We check");
    expect(verificationLabel("partner_attested")).toBe("Partner attested");
    expect(verificationLabel("chain_receipt")).toBe("Chain receipt");
    expect(valueKindLabel("count")).toBe("Count");
    expect(valueKindLabel("amount_minor")).toBe("Amount");
    expect(rankLabel(true)).toBe("Yes");
    expect(rankLabel(false)).toBe("No");
    expect(capLabel(1)).toBe("1");
    expect(capLabel(null)).toBe("—");
  });

  it("summarises the partner card facts", () => {
    expect(actionsSummary(0)).toBe("0 actions");
    expect(actionsSummary(1)).toBe("1 action");
    expect(actionsSummary(8)).toBe("8 actions");
    expect(settingsVersionLabel(0)).toBe("Settings version 0");
    expect(identityPrimaryLabel("wallet_address")).toBe("Wallet address");
  });

  it("keeps only active credentials for an env", () => {
    const rows = [
      {
        partner_key: "minipay",
        credential_id: "a",
        env: "sandbox" as const,
        status: "active" as const,
        created_at: "2026-10-28T07:05:00.000Z",
        last_used_at: null,
      },
      {
        partner_key: "minipay",
        credential_id: "b",
        env: "sandbox" as const,
        status: "revoked" as const,
        created_at: "2026-10-27T07:05:00.000Z",
        last_used_at: null,
      },
      {
        partner_key: "minipay",
        credential_id: "c",
        env: "live" as const,
        status: "active" as const,
        created_at: "2026-10-28T07:05:00.000Z",
        last_used_at: null,
      },
    ];
    expect(
      activeCredentialsForEnv(rows, "sandbox").map((r) => r.credential_id),
    ).toEqual(["a"]);
    expect(
      activeCredentialsForEnv(rows, "live").map((r) => r.credential_id),
    ).toEqual(["c"]);
  });
});
