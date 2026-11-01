import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { userCopyForWithdrawFailure } from "@mobile/analytics/withdrawTelemetry";
import { ApiError } from "@mobile/api/client";
import {
  STEP_UP_BODY_COPY,
  STEP_UP_SUPPORT_COPY,
} from "@mobile/auth/addSignInProof";
import { translateCopy } from "@mobile/i18n/messages";
import {
  createWithdrawApi,
  type WithdrawBaseClient,
} from "@mobile/withdraw/api";
import { sendWithPayoutWalletProof } from "@mobile/withdraw/payoutWalletStepUp";

/*
 * #4661 slice 2: the manual MiniPay payout wallet rule (#4901). The words per
 * code, the one-retry "Confirm it's you" helper, the proof on the request,
 * and the Thai and Vietnamese drafts (they need a native review).
 */

const WALLET = `0x${"c".repeat(40)}`;
const NOT_SIGN_IN_WORDS =
  "You can only withdraw to the MiniPay wallet you sign in with.";
const CONFIRM_FIRST_WORDS =
  "For your security, confirm it's you first, then try again.";
const COOLDOWN_WORDS =
  "For your safety, we wait 72 hours before paying a withdrawal to a different wallet.";
const SHEET_BODY_WORDS =
  "To keep your account safe, confirm it's you before you withdraw to a different wallet.";
const SHEET_SUPPORT_WORDS =
  "For your safety, our support team will confirm it's you before you withdraw to a different wallet.";

const proofRequired = () =>
  new ApiError("server words", 400, "PAYOUT_WALLET_PROOF_REQUIRED");

describe("payout wallet codes > member words (#4661)", () => {
  it.each([
    [403, "PAYOUT_WALLET_NOT_SIGN_IN_WALLET", NOT_SIGN_IN_WORDS],
    [400, "PAYOUT_WALLET_PROOF_REQUIRED", CONFIRM_FIRST_WORDS],
    [409, "PAYOUT_WALLET_COOLDOWN", COOLDOWN_WORDS],
  ] as const)(
    "#4661: %i %s > its own words, not the generic failure",
    (status, code, words) => {
      expect(
        userCopyForWithdrawFailure(new ApiError("server words", status, code)),
      ).toBe(words);
    },
  );

  it("PIN (#4661): another code, or none, keeps the caller's fallback", () => {
    expect(
      userCopyForWithdrawFailure(new ApiError("Bad", 400, "SOMETHING_ELSE")),
    ).toBeNull();
    expect(userCopyForWithdrawFailure(new ApiError("Bad", 400))).toBeNull();
    expect(userCopyForWithdrawFailure("PAYOUT_WALLET_COOLDOWN")).toBeNull();
  });
});

describe("sendWithPayoutWalletProof (#4661)", () => {
  it("PIN (#4661): an accepted request > sent once with no proof, no sheet, not proven", async () => {
    const send = vi.fn(async () => "accepted");
    const requestProof = vi.fn(async () => "proof-1");

    await expect(
      sendWithPayoutWalletProof(send, requestProof),
    ).resolves.toEqual({ proven: false, result: "accepted" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith();
    expect(requestProof).not.toHaveBeenCalled();
  });

  it("#4661: PAYOUT_WALLET_PROOF_REQUIRED > asks for a payout_wallet proof, then sends once more with it", async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(proofRequired())
      .mockResolvedValueOnce("accepted");
    const requestProof = vi.fn(async () => "proof-1");

    await expect(
      sendWithPayoutWalletProof(send, requestProof),
    ).resolves.toEqual({ proven: true, result: "accepted" });
    expect(requestProof).toHaveBeenCalledTimes(1);
    expect(requestProof).toHaveBeenCalledWith({
      again: false,
      purpose: "payout_wallet",
      support: false,
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenNthCalledWith(1);
    expect(send).toHaveBeenNthCalledWith(2, "proof-1");
  });

  it("#4661: a refused proof > that refusal reaches the caller, and nothing is sent a third time", async () => {
    const refused = proofRequired();
    const send = vi
      .fn()
      .mockRejectedValueOnce(proofRequired())
      .mockRejectedValueOnce(refused)
      .mockResolvedValue("must not be sent");
    const requestProof = vi.fn(async () => "proof-1");

    await expect(sendWithPayoutWalletProof(send, requestProof)).rejects.toBe(
      refused,
    );
    expect(send).toHaveBeenCalledTimes(2);
    expect(requestProof).toHaveBeenCalledTimes(1);
  });

  it("#4661: the sheet closed > the server's answer reaches the caller, and nothing is sent again", async () => {
    const first = proofRequired();
    const send = vi
      .fn()
      .mockRejectedValueOnce(first)
      .mockResolvedValue("must not be sent");
    const requestProof = vi.fn(async () => null);

    await expect(sendWithPayoutWalletProof(send, requestProof)).rejects.toBe(
      first,
    );
    expect(requestProof).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "the 403 PAYOUT_WALLET_NOT_SIGN_IN_WALLET (step-up off)",
      () => new ApiError("x", 403, "PAYOUT_WALLET_NOT_SIGN_IN_WALLET"),
    ],
    [
      "the proof code on another status",
      () => new ApiError("x", 403, "PAYOUT_WALLET_PROOF_REQUIRED"),
    ],
    ["another 400", () => new ApiError("x", 400, "SOMETHING_ELSE")],
    [
      "a network failure",
      () => new ApiError("Network request failed", 0, "NETWORK_ERROR"),
    ],
  ] as const)(
    "PIN (#4661): %s > passed on untouched, sent once, no sheet",
    async (_what, make) => {
      const refusal = make();
      const send = vi.fn().mockRejectedValue(refusal);
      const requestProof = vi.fn(async () => "proof-1");

      await expect(sendWithPayoutWalletProof(send, requestProof)).rejects.toBe(
        refusal,
      );
      expect(send).toHaveBeenCalledTimes(1);
      expect(requestProof).not.toHaveBeenCalled();
    },
  );
});

describe("requestManual carries the proof only when it is given (#4661)", () => {
  function baseClient() {
    return {
      get: vi.fn(async () => []),
      patch: vi.fn(async () => ({})),
      post: vi.fn(async () => ({
        success: true,
        data: { _id: "manual-1", status: "pending" },
      })),
    } as WithdrawBaseClient & {
      get: ReturnType<typeof vi.fn>;
      patch: ReturnType<typeof vi.fn>;
      post: ReturnType<typeof vi.fn>;
    };
  }

  it("#4661: given a proof > sends it as reauth_proof beside today's fields", async () => {
    const client = baseClient();

    await createWithdrawApi(client).requestManual(
      { address: WALLET, amount: 12, currency: "USDT", reauthProof: "proof-1" },
      "manual-idem-1",
    );

    expect(client.post).toHaveBeenCalledWith(
      "/withdraw/request-manual",
      {
        address: WALLET,
        amount: 12,
        currency: "USDT",
        reauth_proof: "proof-1",
      },
      { "Idempotency-Key": "manual-idem-1" },
    );
  });

  it("PIN (#4661): given no proof or a blank one > the body is exactly today's", async () => {
    for (const reauthProof of [undefined, "", "   "]) {
      const client = baseClient();

      await createWithdrawApi(client).requestManual(
        {
          address: WALLET,
          amount: 12,
          currency: "USDT",
          ...(reauthProof === undefined ? {} : { reauthProof }),
        },
        "manual-idem-1",
      );

      expect(client.post.mock.calls[0][1]).toEqual({
        address: WALLET,
        amount: 12,
        currency: "USDT",
      });
    }
  });
});

describe("payout wallet words in Thai and Vietnamese (#4661, needs native review)", () => {
  it("#4661: the sheet has its own lines for purpose payout_wallet", () => {
    expect(STEP_UP_BODY_COPY.payout_wallet).toBe(SHEET_BODY_WORDS);
    expect(STEP_UP_SUPPORT_COPY.payout_wallet).toBe(SHEET_SUPPORT_WORDS);
  });

  it("#4661: pins the new Thai and Vietnamese drafts", () => {
    const lines: ReadonlyArray<readonly [string, string, string]> = [
      [
        NOT_SIGN_IN_WORDS,
        "คุณถอนเงินได้เฉพาะไปยังกระเป๋า MiniPay ที่คุณใช้เข้าสู่ระบบเท่านั้น",
        "Bạn chỉ có thể rút tiền về ví MiniPay mà bạn dùng để đăng nhập.",
      ],
      [
        COOLDOWN_WORDS,
        "เพื่อความปลอดภัย เราจะรอ 72 ชั่วโมงก่อนจ่ายเงินที่ถอนไปยังกระเป๋าอื่น",
        "Để bảo đảm an toàn, chúng tôi chờ 72 giờ trước khi chi trả khoản rút tiền về ví khác.",
      ],
      [
        SHEET_BODY_WORDS,
        "เพื่อความปลอดภัยของบัญชี โปรดยืนยันตัวตนก่อนถอนเงินไปยังกระเป๋าอื่น",
        "Để giữ an toàn cho tài khoản, hãy xác minh danh tính trước khi rút tiền về ví khác.",
      ],
      [
        SHEET_SUPPORT_WORDS,
        "เพื่อความปลอดภัย ทีมช่วยเหลือของเราจะยืนยันตัวตนของคุณก่อนที่คุณจะถอนเงินไปยังกระเป๋าอื่น",
        "Để bảo đảm an toàn, đội hỗ trợ của chúng tôi sẽ xác minh danh tính của bạn trước khi bạn rút tiền về ví khác.",
      ],
    ];
    for (const [english, thai, vietnamese] of lines) {
      expect(translateCopy(english, "th"), english).toBe(thai);
      expect(translateCopy(english, "vi"), english).toBe(vietnamese);
    }
  });

  it("PIN (#4661): the confirm-first line is reused and already reads in Thai and Vietnamese", () => {
    expect(translateCopy(CONFIRM_FIRST_WORDS, "th")).toBe(
      "เพื่อความปลอดภัย โปรดยืนยันตัวตนก่อน แล้วลองอีกครั้ง",
    );
    expect(translateCopy(CONFIRM_FIRST_WORDS, "vi")).toBe(
      "Để bảo mật, hãy xác minh danh tính trước, rồi thử lại.",
    );
  });
});

describe("the withdraw page wires it (#4661)", () => {
  const appSrc = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const read = (file: string) => readFileSync(resolve(appSrc, file), "utf8");

  it("#4661: the withdraw form renders the sheet and sends the manual request through the one-retry helper", () => {
    const money = read("screens/CustomerMoneyActionScreen.tsx");
    expect(money).toMatch(/const stepUp = useAddSignInStepUp\(\);/);
    expect(money).toMatch(/\{stepUp\.sheet\}/);
    expect(money).toMatch(
      /sendWithPayoutWalletProof\(\s*sendManual,\s*stepUp\.requestProof,?\s*\)/,
    );
  });

  it("PIN (#4661): the helper that carries the proof holds no console call and no error or analytics report", () => {
    const helper = read("withdraw/payoutWalletStepUp.ts");
    expect(helper).not.toMatch(/\bconsole\./);
    expect(helper).not.toMatch(
      /captureHandledException|captureException|trackEvent|posthog/i,
    );
  });
});
