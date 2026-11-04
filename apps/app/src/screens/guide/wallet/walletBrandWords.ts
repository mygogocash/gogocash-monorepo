import type { WalletTxRow } from "@mobile/api/walletTransactions";
import { BRAND_DECIDES_COPY } from "@mobile/screens/guide/brand/brandGuideModel";

import { WALLET_STATUS_WORD, walletRowKind } from "./walletGuideModel";

/**
 * The wallet names the brand as the one who decides (owner 2026-11-04): "รอ
 * Shopee ยืนยัน", "Shopee ปฏิเสธ", "Shopee เรียกคืน". Each line is English and
 * the `tc()` key; `{brand}` is filled with the shop's own name after the lookup.
 * UI only: the reasons the API stores stay as they are, and this file only
 * chooses the member's words for them.
 */
export type WalletWords = { readonly text: string; readonly values?: Readonly<Record<string, string>> };

export const WALLET_BRAND_COPY = {
  waiting: "Waiting for {brand} to confirm",
  confirmed: "{brand} confirmed · ready to withdraw",
  onHold: "On hold for checking",
  rejected: "{brand} rejected",
  tookBack: "{brand} took it back",
  cashbackBack: "Cashback is back",
  takenBack: "Bonus taken back",
  notice: "{brand} notice",
  cancelledAfterConfirm: "{brand} cancelled after confirming",
  confirmedAgain: "{brand} confirmed again",
  reasonFrom: "Reason from {brand}",
  nextTime: "Next time: open the store from GoGoCash and finish buying in one go.",
  wrongChat: "Think this is wrong? Chat with us",
  checking: "We're checking this order",
  checkingBody: "GoGoCash checks before confirming. Nothing to do; we'll tell you when it's done.",
  questionsChat: "Questions? Chat with us",
  whyTakenBack: "Why it was taken back",
  takenBackBody: "{brand} cancelled this order after confirming, so this cashback came off your balance.",
  comesBack: "If {brand} confirms again, the cashback comes back automatically.",
  withdrawOnce: "You can withdraw once {brand} finishes processing the payment",
  mayAdjust: "{brand} may adjust the amount if the order is cancelled or returned",
} as const;

type ReasonWords = { readonly title: string; readonly detail: string | null; readonly nextTime: boolean };

/**
 * The member's words for each reason the API sends (`failureReason`, shared with
 * the API's take-back lines, so its English stays put). Every unknown reason
 * reads as the brand not confirming.
 */
const REASON_WORDS: Readonly<Record<string, ReasonWords>> = {
  "Order was cancelled or returned": {
    title: "Order cancelled or returned",
    detail: "{brand} says this order was cancelled or returned",
    nextTime: false,
  },
  "Bought through another link or not tracked to us": {
    title: "{brand} found this order was bought through another affiliate's link",
    detail: "{brand} counted it for the other link you clicked last before paying",
    nextTime: true,
  },
  "This item does not earn cashback": {
    title: "This item doesn't earn cashback",
    detail: "{brand} pays no cashback on this item or category",
    nextTime: false,
  },
  "The store did not confirm this order in its sales report (e.g. cancelled/returned, or another link was clicked before payment)": {
    title: "{brand} couldn't find this order",
    detail: "It didn't match {brand}'s sales report, e.g. cancelled, returned, or another link clicked before paying",
    nextTime: false,
  },
  "Repeat order": {
    title: "More than 1 order per link click",
    detail: "{brand} pays cashback only on the first order after a click. Click the link again for every new order.",
    nextTime: false,
  },
};
const REASON_FALLBACK: ReasonWords = { title: "{brand} didn't confirm this order", detail: null, nextTime: false };

/** The shop the line is about, or null for a payout we minted or a withdrawal. */
function brandOf(row: WalletTxRow): string | null {
  if (row.partnerNotice) return row.partnerNotice.brand;
  return walletRowKind(row) === "shop" && !row.brandIsLabel ? row.brand : null;
}

function isOnHold(row: WalletTxRow): boolean {
  return row.statusLabel === "On hold";
}

function isTakeBack(row: WalletTxRow): boolean {
  return row.amount.trim().startsWith("-");
}

const words = (text: string, brand: string | null): WalletWords => (brand ? { text, values: { brand } } : { text });

/** The status word under a row and on its sheet. */
export function walletStatusWords(row: WalletTxRow): WalletWords {
  const brand = brandOf(row);
  if (walletRowKind(row) === "adjustment") {
    if (row.partnerNotice) return isTakeBack(row) ? words(WALLET_BRAND_COPY.tookBack, brand) : words(WALLET_BRAND_COPY.cashbackBack, null);
    if (isTakeBack(row)) return words(WALLET_BRAND_COPY.takenBack, null);
  }
  if (!brand || walletRowKind(row) !== "shop") return words(WALLET_STATUS_WORD[row.status], null);
  if (row.status === "pending") return words(WALLET_BRAND_COPY.waiting, brand);
  if (row.status === "success") return words(WALLET_BRAND_COPY.confirmed, brand);
  return isOnHold(row) ? words(WALLET_BRAND_COPY.onHold, null) : words(WALLET_BRAND_COPY.rejected, brand);
}

/** A rejected order's reason in the member's words, or null for any other row. */
export function walletReasonWords(row: WalletTxRow): { title: WalletWords; detail: WalletWords | null; nextTime: boolean } | null {
  const brand = brandOf(row);
  if (!brand || !row.failureReason || isOnHold(row)) return null;
  const reason = REASON_WORDS[row.failureReason] ?? REASON_FALLBACK;
  return { detail: reason.detail ? words(reason.detail, brand) : null, nextTime: reason.nextTime, title: words(reason.title, brand) };
}

/** The row's second line when the brand's words replace it, or null to keep the product line. */
export function walletListLine(row: WalletTxRow): WalletWords | null {
  if (row.partnerNotice) return words(isTakeBack(row) ? WALLET_BRAND_COPY.cancelledAfterConfirm : WALLET_BRAND_COPY.confirmedAgain, row.partnerNotice.brand);
  return walletReasonWords(row)?.title ?? null;
}

/** A brand's take-back or restore line reads "Shopee แจ้ง"; null keeps the row's own name. */
export function walletBrandLine(row: WalletTxRow): WalletWords | null {
  return row.partnerNotice ? words(WALLET_BRAND_COPY.notice, row.partnerNotice.brand) : null;
}

export type WalletSheetNote = {
  readonly testID: string;
  readonly heading: WalletWords | null;
  readonly title: WalletWords | null;
  readonly lines: readonly WalletWords[];
  /** The "Chat with us" link under the note, or null for none. */
  readonly chat: WalletWords | null;
};

/** The explanation block on a row's sheet: waiting, rejected, on hold or taken back. */
export function walletSheetNote(row: WalletTxRow): WalletSheetNote | null {
  const brand = brandOf(row);
  if (!brand) return null;
  if (row.partnerNotice && isTakeBack(row)) {
    return {
      chat: null,
      heading: null,
      lines: [words(WALLET_BRAND_COPY.takenBackBody, brand), words(WALLET_BRAND_COPY.comesBack, brand)],
      testID: "guide-wallet-partner-notice",
      title: words(WALLET_BRAND_COPY.whyTakenBack, null),
    };
  }
  if (walletRowKind(row) !== "shop") return null;
  if (row.status === "pending") {
    return {
      chat: null,
      heading: null,
      lines: [words(WALLET_BRAND_COPY.withdrawOnce, brand), words(WALLET_BRAND_COPY.mayAdjust, brand), words(BRAND_DECIDES_COPY.reserve, brand)],
      testID: "guide-wallet-waiting-note",
      title: null,
    };
  }
  if (row.status !== "failed") return null;
  if (isOnHold(row)) {
    return {
      chat: words(WALLET_BRAND_COPY.questionsChat, null),
      heading: null,
      lines: [words(WALLET_BRAND_COPY.checkingBody, null)],
      testID: "guide-wallet-on-hold-note",
      title: words(WALLET_BRAND_COPY.checking, null),
    };
  }
  const reason = walletReasonWords(row);
  if (!reason) return null;
  return {
    chat: words(WALLET_BRAND_COPY.wrongChat, null),
    heading: words(WALLET_BRAND_COPY.reasonFrom, brand),
    lines: [...(reason.detail ? [reason.detail] : []), ...(reason.nextTime ? [words(WALLET_BRAND_COPY.nextTime, null)] : [])],
    testID: "guide-wallet-failure-reason",
    title: reason.title,
  };
}

/** Every line this file can render, for the Thai and Vietnamese check. */
export const WALLET_BRAND_COPY_LIST: readonly string[] = [
  ...Object.values(WALLET_BRAND_COPY),
  ...Object.values(REASON_WORDS).flatMap((reason) => [reason.title, ...(reason.detail ? [reason.detail] : [])]),
  REASON_FALLBACK.title,
];
