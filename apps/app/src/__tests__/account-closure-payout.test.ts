import { describe, expect, it } from "vitest";

import {
  CLOSURE_PAYOUT_COPY,
  closurePayoutNotice,
  parseAccountClosurePayoutAnswer,
  type ClosurePayoutNotice,
} from "@mobile/account/accountClosurePayout";
import { translateCopy } from "@mobile/i18n/messages";

/*
 * #3113 decision 17 (founder, 30 Oct 2026: "B, with A's screen first"). The
 * delete step's balance comes from GET /withdraw/account-closure-payout
 * (#4740). These pin how the answer is read and what each answer shows.
 */
const PAYABLE = {
  amount: 1234.56,
  currency: "THB",
  min_withdraw: 50,
  payable: true,
  reason: null,
  bank: { bank_name: "KBANK", account_last4: "5678" },
  files_on_delete: true,
};

function notPayable(
  reason: string,
  amount = 120.5,
  minWithdraw: number | null = 50,
) {
  return {
    amount,
    currency: "THB",
    min_withdraw: minWithdraw,
    payable: false,
    reason,
    bank: null,
    files_on_delete: false,
  };
}

function noticeFor(payload: unknown): ClosurePayoutNotice | null {
  const answer = parseAccountClosurePayoutAnswer(payload);
  if (!answer) throw new Error("the payload should read as an answer");
  return closurePayoutNotice({ kind: "ready", answer });
}

/** What the member reads, in English: bold line | body | link label. */
function shown(notice: ClosurePayoutNotice | null): string {
  if (!notice) return "";
  return [
    notice.title
      ? translateCopy(notice.title.text, "en", notice.title.values)
      : "",
    translateCopy(notice.body.text, "en", notice.body.values),
    notice.withdrawFirst ? CLOSURE_PAYOUT_COPY.withdrawFirst : "",
  ].join(" | ");
}

describe("account closure payout · reading the answer", () => {
  it("parse > given a payable answer > keeps only what the step shows", () => {
    expect(parseAccountClosurePayoutAnswer(PAYABLE)).toEqual({
      amount: 1234.56,
      minWithdraw: 50,
      reason: null,
      accountLast4: "5678",
      promptPay: false,
      filesOnDelete: true,
    });
  });

  it("parse > given a saved PromptPay ID > marks it as PromptPay", () => {
    expect(
      parseAccountClosurePayoutAnswer({
        ...PAYABLE,
        bank: { bank_name: "PromptPay (Phone)", account_last4: "5678" },
      })?.promptPay,
    ).toBe(true);
  });

  it.each([
    ["no payload", null],
    ["a string", "THB 50"],
    ["another route's answer", { email: { enabled: false } }],
    ["another currency", { ...PAYABLE, currency: "USD" }],
    ["a negative amount", { ...PAYABLE, amount: -1 }],
    ["an amount that is not a number", { ...PAYABLE, amount: "1234.56" }],
    [
      "an amount that is not finite",
      { ...PAYABLE, amount: Number.POSITIVE_INFINITY },
    ],
    ["a reason only the filing uses", notPayable("switch_off")],
    ["an unknown reason", notPayable("brand_new_reason")],
    [
      "payable with a reason",
      { ...notPayable("below_minimum"), payable: true },
    ],
    ["not payable without a reason", { ...PAYABLE, payable: false }],
    [
      "files on delete while not payable",
      { ...notPayable("no_bank_method"), files_on_delete: true },
    ],
    ["payable with no bank", { ...PAYABLE, bank: null }],
    [
      "no minimum where the balance was read",
      notPayable("below_minimum", 12, null),
    ],
    [
      "files_on_delete that is not a boolean",
      { ...PAYABLE, files_on_delete: "true" },
    ],
  ])(
    "parse > given %s > null, so the step says it could not check",
    (_label, payload) => {
      expect(parseAccountClosurePayoutAnswer(payload)).toBeNull();
    },
  );
});

describe("account closure payout · privacy", () => {
  it.each(["0012345678", "56789", "567", "56a8", " 5678"])(
    "privacy > given account_last4 %j > never kept or shown; the line names the saved bank account",
    (last4) => {
      const payload = {
        ...PAYABLE,
        bank: { bank_name: "KBANK", account_last4: last4 },
      };
      expect(parseAccountClosurePayoutAnswer(payload)?.accountLast4).toBeNull();
      const text = shown(noticeFor(payload));
      expect(text).toContain("your saved bank account, with no fee.");
      expect(text).not.toContain(last4.trim());
    },
  );
});

describe("account closure payout · what the step shows", () => {
  it("payable with the switch on > the balance now, the bank account ending 5678 with no fee, and Withdraw first", () => {
    expect(noticeFor(PAYABLE)).toEqual({
      title: {
        text: CLOSURE_PAYOUT_COPY.balanceNow,
        values: { amount: "฿1,234.56" },
      },
      body: {
        text: CLOSURE_PAYOUT_COPY.sendsToBank,
        values: { last4: "5678" },
      },
      withdrawFirst: true,
    });
    expect(shown(noticeFor(PAYABLE))).toBe(
      "Your balance now: ฿1,234.56 | If you delete your account, we'll send your balance to your bank account ending 5678, with no fee. | Withdraw first",
    );
  });

  it("payable with the switch on and a saved PromptPay ID > names the PromptPay ID ending 5678", () => {
    expect(
      shown(
        noticeFor({
          ...PAYABLE,
          bank: { bank_name: "PromptPay (Phone)", account_last4: "5678" },
        }),
      ),
    ).toContain(
      "we'll send your balance to your PromptPay ID ending 5678, with no fee.",
    );
  });

  it("payable with the switch off > the balance now and Withdraw first, and no payout on deletion is promised", () => {
    const text = shown(noticeFor({ ...PAYABLE, files_on_delete: false }));
    expect(text).toBe(
      "Your balance now: ฿1,234.56 | Withdraw your balance before you delete your account. | Withdraw first",
    );
    expect(text).not.toMatch(/send|no fee/);
  });

  it.each([
    [
      "below_minimum",
      notPayable("below_minimum", 12.34, 50),
      "Your balance now: ฿12.34 | It's under the ฿50.00 minimum, so it can't be withdrawn or paid out. | ",
    ],
    [
      "already_filed",
      notPayable("already_filed"),
      "Your balance now: ฿120.50 | A deletion payout was already requested for this account, so this balance won't be sent automatically. Withdraw it before you delete your account. | Withdraw first",
    ],
    [
      "no_bank_method",
      notPayable("no_bank_method"),
      "Your balance now: ฿120.50 | Withdraw your balance before you delete your account. | Withdraw first",
    ],
    [
      "payout_details_invalid",
      notPayable("payout_details_invalid"),
      "Your balance now: ฿120.50 | Withdraw your balance before you delete your account. | Withdraw first",
    ],
    [
      "withdrawals_paused",
      notPayable("withdrawals_paused"),
      "Your balance now: ฿120.50 | Withdrawals are paused right now. Withdraw your balance once they reopen, before you delete your account. | ",
    ],
    [
      "wallet_frozen",
      notPayable("wallet_frozen", 0, null),
      " | Your wallet is on hold. Contact support before you delete your account. | ",
    ],
    [
      "no_bank_rail",
      notPayable("no_bank_rail", 0, null),
      " | Withdraw any cashback before you delete your account. | Withdraw first",
    ],
  ])("not payable, %s > shows its own line", (_reason, payload, expected) => {
    expect(shown(noticeFor(payload))).toBe(expected);
  });

  it.each(["no_balance", "anonymized"])(
    "not payable, %s > nothing to show",
    (reason) => {
      expect(
        noticeFor(notPayable(reason, 0, reason === "anonymized" ? null : 50)),
      ).toBeNull();
    },
  );

  it.each(["wallet_frozen", "no_bank_rail"])(
    "not payable, %s > no figure, because the balance was not read",
    (reason) => {
      const notice = noticeFor(notPayable(reason, 0, null));
      expect(notice?.title).toBeNull();
      expect(shown(notice)).not.toContain("฿");
    },
  );

  it("already_filed > never says newer, since a released payout's money is not newer (slice 2 review NIT 3)", () => {
    expect(CLOSURE_PAYOUT_COPY.alreadyRequested).not.toMatch(/newer/i);
  });

  it("still reading > says it is checking, with no figure and no Withdraw first", () => {
    expect(closurePayoutNotice({ kind: "loading" })).toEqual({
      title: null,
      body: { text: CLOSURE_PAYOUT_COPY.checking },
      withdrawFirst: false,
    });
  });

  it("the read failed > says it could not check, claims no balance, and still offers Withdraw first", () => {
    const notice = closurePayoutNotice({ kind: "error" });
    expect(shown(notice)).toBe(
      "We couldn't check your cashback balance | Withdraw any cashback before you delete your account. | Withdraw first",
    );
    expect(shown(notice)).not.toContain("฿");
  });

  it("not started > nothing", () => {
    expect(closurePayoutNotice({ kind: "idle" })).toBeNull();
  });

  it("the figure is cut to 2 decimals, never rounded (#3106)", () => {
    expect(noticeFor({ ...PAYABLE, amount: 1234.569 })?.title?.values).toEqual({
      amount: "฿1,234.56",
    });
    expect(noticeFor({ ...PAYABLE, amount: 50.999 })?.title?.values).toEqual({
      amount: "฿50.99",
    });
  });
});

describe("account closure payout · words", () => {
  const WORDS: Array<[string, string, string]> = [
    [
      CLOSURE_PAYOUT_COPY.checking,
      "กำลังตรวจสอบยอดเงินคืนของคุณ…",
      "Đang kiểm tra số dư hoàn tiền của bạn…",
    ],
    [
      CLOSURE_PAYOUT_COPY.checkFailed,
      "เราไม่สามารถตรวจสอบยอดเงินคืนของคุณได้",
      "Chúng tôi không thể kiểm tra số dư hoàn tiền của bạn",
    ],
    [
      CLOSURE_PAYOUT_COPY.withdrawAny,
      "ถอนเงินคืนที่มีอยู่ก่อนลบบัญชี",
      "Hãy rút số tiền hoàn bạn đang có trước khi xóa tài khoản.",
    ],
    [CLOSURE_PAYOUT_COPY.withdrawFirst, "ถอนเงินก่อน", "Rút tiền trước"],
    [
      CLOSURE_PAYOUT_COPY.balanceNow,
      "ยอดเงินคืนของคุณตอนนี้: {amount}",
      "Số dư hiện tại của bạn: {amount}",
    ],
    [
      CLOSURE_PAYOUT_COPY.sendsToBank,
      "หากคุณลบบัญชี เราจะโอนยอดเงินคืนของคุณเข้าบัญชีธนาคารที่ลงท้ายด้วย {last4} โดยไม่มีค่าธรรมเนียม",
      "Nếu bạn xóa tài khoản, chúng tôi sẽ chuyển số dư của bạn vào tài khoản ngân hàng có số cuối {last4}, không mất phí.",
    ],
    [
      CLOSURE_PAYOUT_COPY.sendsToPromptPay,
      "หากคุณลบบัญชี เราจะโอนยอดเงินคืนของคุณเข้าพร้อมเพย์ที่ลงท้ายด้วย {last4} โดยไม่มีค่าธรรมเนียม",
      "Nếu bạn xóa tài khoản, chúng tôi sẽ chuyển số dư của bạn vào PromptPay có số cuối {last4}, không mất phí.",
    ],
    [
      CLOSURE_PAYOUT_COPY.sendsToSavedBank,
      "หากคุณลบบัญชี เราจะโอนยอดเงินคืนของคุณเข้าบัญชีธนาคารที่บันทึกไว้ โดยไม่มีค่าธรรมเนียม",
      "Nếu bạn xóa tài khoản, chúng tôi sẽ chuyển số dư của bạn vào tài khoản ngân hàng đã lưu, không mất phí.",
    ],
    [
      CLOSURE_PAYOUT_COPY.withdrawBalance,
      "ถอนยอดเงินคืนของคุณก่อนลบบัญชี",
      "Hãy rút số dư của bạn trước khi xóa tài khoản.",
    ],
    [
      CLOSURE_PAYOUT_COPY.underMinimum,
      "ยอดนี้ต่ำกว่ายอดถอนขั้นต่ำ {minimum} จึงถอนหรือโอนออกไม่ได้",
      "Số dư này thấp hơn mức rút tối thiểu {minimum}, nên không thể rút hoặc chi trả.",
    ],
    [
      CLOSURE_PAYOUT_COPY.alreadyRequested,
      "บัญชีนี้เคยมีคำขอโอนเงินตอนลบบัญชีแล้ว ยอดนี้จึงจะไม่ถูกโอนให้อัตโนมัติ โปรดถอนก่อนลบบัญชี",
      "Tài khoản này đã có yêu cầu chi trả khi xóa tài khoản, nên số dư này sẽ không được chuyển tự động. Hãy rút số dư trước khi xóa tài khoản.",
    ],
    [
      CLOSURE_PAYOUT_COPY.paused,
      "ขณะนี้ปิดการถอนเงินชั่วคราว โปรดถอนยอดเงินคืนของคุณเมื่อเปิดให้ถอนอีกครั้ง ก่อนลบบัญชี",
      "Hiện đang tạm dừng rút tiền. Hãy rút số dư của bạn khi chức năng mở lại, trước khi xóa tài khoản.",
    ],
    [
      CLOSURE_PAYOUT_COPY.walletOnHold,
      "กระเป๋าเงินของคุณถูกระงับไว้ โปรดติดต่อฝ่ายสนับสนุนก่อนลบบัญชี",
      "Ví của bạn đang bị tạm giữ. Vui lòng liên hệ bộ phận hỗ trợ trước khi xóa tài khoản.",
    ],
  ];

  it.each(WORDS)(
    "words > %s > reads in Thai and Vietnamese",
    (english, th, vi) => {
      expect(translateCopy(english, "th")).toBe(th);
      expect(translateCopy(english, "vi")).toBe(vi);
    },
  );

  it("words > every line of the step has a Thai and a Vietnamese reading pinned here", () => {
    expect(WORDS.map(([english]) => english).sort()).toEqual(
      Object.values(CLOSURE_PAYOUT_COPY).sort(),
    );
  });

  it("words > each translation keeps the line's placeholders", () => {
    const tokens = (text: string) =>
      (text.match(/\{[a-zA-Z0-9]+\}/g) ?? []).sort();
    for (const [english, th, vi] of WORDS) {
      expect(tokens(th), english).toEqual(tokens(english));
      expect(tokens(vi), english).toEqual(tokens(english));
    }
  });
});
