import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  CASHBACK_ACTIVATION_LAST_STAGES,
  CONTINUED_WITHOUT_CASHBACK_LAST_STAGE,
  isCashbackActivationLastStage,
} from "@gogocash/analytics-schema";
import {
  canResumeMintOnSession,
  decideShopNowPath,
} from "@mobile/features/firstShopPath";
import { readCustomerShopDetailSources } from "../test-support/customerShopDetailSource";

const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function readSrc(relativePath: string): string {
  return readFileSync(resolve(srcRoot, relativePath), "utf8");
}

describe("decideShopNowPath (GGC-281 Week A)", () => {
  it("waits until the auth guard is ready", () => {
    expect(
      decideShopNowPath({
        authReady: false,
        isAuthed: false,
        hasSessionIdentity: false,
      }),
    ).toBe("wait");
    expect(
      decideShopNowPath({
        authReady: false,
        isAuthed: true,
        hasSessionIdentity: true,
      }),
    ).toBe("wait");
  });

  it("sends a guest to login-then-mint — never a guest shop", () => {
    expect(
      decideShopNowPath({
        authReady: true,
        isAuthed: false,
        hasSessionIdentity: false,
      }),
    ).toBe("login_then_mint");
  });

  it("waits when signed-in but the session identity has not hydrated", () => {
    expect(
      decideShopNowPath({
        authReady: true,
        isAuthed: true,
        hasSessionIdentity: false,
      }),
    ).toBe("wait");
  });

  it("mints on session for a signed-in shop with identity", () => {
    expect(
      decideShopNowPath({
        authReady: true,
        isAuthed: true,
        hasSessionIdentity: true,
      }),
    ).toBe("mint_on_session");
  });
});

describe("canResumeMintOnSession (GGC-281)", () => {
  const readyAuthed = {
    authReady: true,
    isAuthed: true,
    hasSessionIdentity: true,
    merchantReady: true,
  };

  it("resumes mint only when the session can actually mint", () => {
    expect(canResumeMintOnSession(readyAuthed)).toBe(true);
  });

  it("does not consume a pending shop while identity is missing", () => {
    expect(
      canResumeMintOnSession({ ...readyAuthed, hasSessionIdentity: false }),
    ).toBe(false);
  });

  it("does not resume for a guest", () => {
    expect(
      canResumeMintOnSession({
        ...readyAuthed,
        isAuthed: false,
        hasSessionIdentity: false,
      }),
    ).toBe(false);
  });

  it("does not resume before the merchant row is ready", () => {
    expect(canResumeMintOnSession({ ...readyAuthed, merchantReady: false })).toBe(
      false,
    );
  });
});

describe("continued_without_cashback is not a first-shop last_stage", () => {
  it("is not in the abandoned last_stage contract", () => {
    expect(CASHBACK_ACTIVATION_LAST_STAGES).not.toContain(
      CONTINUED_WITHOUT_CASHBACK_LAST_STAGE,
    );
    expect(isCashbackActivationLastStage("continued_without_cashback")).toBe(
      false,
    );
    expect(isCashbackActivationLastStage("login_required")).toBe(true);
    expect(isCashbackActivationLastStage("mint_failed")).toBe(true);
  });

  it("ShopRedirectOverlay never offers Continue without cashback", () => {
    const overlay = readSrc("components/ShopRedirectOverlay.tsx");
    expect(overlay).not.toContain("Continue without cashback");
    expect(overlay).not.toContain("mobileShopNowContinueWithoutCashback");
    expect(overlay).toContain("Stay on GoGoCash");
  });

  it("shop detail never emits continued_without_cashback", () => {
    const shop = readSrc("screens/CustomerShopDetailScreen.tsx");
    // The screen and every module split out of it.
    expect(readCustomerShopDetailSources(resolve(srcRoot, ".."))).not.toContain(
      "continued_without_cashback",
    );
    expect(shop).toContain("decideShopNowPath");
    expect(shop).toContain("canResumeMintOnSession");
  });
});
