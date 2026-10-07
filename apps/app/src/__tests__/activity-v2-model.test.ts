import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import type { WalletTxRow } from "@mobile/api/walletTransactions";
import { translateCopy } from "@mobile/i18n/messages";
import {
  ACTIVITY_STATUS,
  ACTIVITY_STEP_STATE_LABEL,
  activityDayKey,
  activityStepAccessibilityLabel,
  buildActivityTimeline,
  canOfferWithdraw,
  DEFAULT_ACTIVITY_FILTERS,
  filterActivityRows,
  groupActivityRows,
  isActivityFiltered,
  PENDING_CASHBACK_FILTERS,
  resolveActivityEmptyKind,
  resolveActivityStatus,
  resolveActivityWalletState,
  rowOffersMissingOrders,
  selectActivityBalance,
  shouldShowPendingStrip,
  type ActivityStatusId,
} from "@mobile/screens/v2/activity/activityModel";

const NOW = Date.UTC(2026, 8, 27, 5, 0, 0); // 12:00 in Bangkok
const DAY = 86_400_000;

const walletPayload = (netAmountTHB: number) => ({ netAmountTHB, totalPayoutTHB: netAmountTHB });
const listCheck = (overrides: Record<string, unknown> = {}) => ({
  allConversions: [],
  withdrawList: [],
  totalsByStatusAndCurrency: [
    { status: "pending", totalTHB: 88 },
    { status: "approved", totalTHB: 1200 },
  ],
  withdrawSumThbApproved: { netAmount: 1000 },
  ...overrides,
});
const backend = (data: unknown, status: "ready" | "loading" | "error" = "ready") => ({
  data,
  source: "backend" as const,
  status,
});

function row(partial: Partial<WalletTxRow>): WalletTxRow {
  return {
    amount: "+10.00",
    brand: "Shop",
    brandIsLabel: false,
    currency: "THB",
    dateLabel: "",
    id: `row-${Math.random()}`,
    identifiers: [],
    info: "",
    infoIsOrderId: false,
    infoIsStatusFallback: false,
    kind: "earn",
    status: "success",
    statusLabel: "Success",
    ts: NOW,
    ...partial,
  };
}

describe("Activity v2 wallet state (money rule)", () => {
  it("is loading while either wallet resource is in flight — never a zero balance", () => {
    expect(
      resolveActivityWalletState({
        myCashbackWithdrawableTHB: null,
        transactions: backend(null, "loading"),
        wallet: backend(walletPayload(125)),
      }),
    ).toEqual({ kind: "loading" });
    expect(
      resolveActivityWalletState({
        myCashbackWithdrawableTHB: null,
        transactions: backend(listCheck()),
        wallet: backend(null, "loading"),
      }),
    ).toEqual({ kind: "loading" });
  });

  it.each([
    ["a list-check failure", backend(walletPayload(125)), backend(null, "error")],
    ["a wallet failure", backend(null, "error"), backend(listCheck())],
    ["a malformed list-check", backend(walletPayload(125)), backend({ message: "nope" })],
    [
      "fixtures data (no demo money)",
      { data: null, source: "fixtures" as const, status: "ready" as const },
      { data: null, source: "fixtures" as const, status: "ready" as const },
    ],
  ])("is unavailable on %s", (_label, wallet, transactions) => {
    expect(
      resolveActivityWalletState({ myCashbackWithdrawableTHB: null, transactions, wallet }),
    ).toEqual({ kind: "unavailable" });
  });

  it("treats a new member's empty list-check (API data: {}) as a zero history, not a load failure", () => {
    // The shared resource reports a backend list-check whose `data` is {} as
    // status "empty" with data null. That is a real, truthful zero history —
    // the first-shop audience must see 0.00 and the zero state, not an error.
    const state = resolveActivityWalletState({
      myCashbackWithdrawableTHB: null,
      transactions: { data: null, source: "backend", status: "empty" },
      wallet: backend(walletPayload(0)),
    });
    expect(state.kind).toBe("ready");
    if (state.kind !== "ready") return;
    expect(state.rows).toEqual([]);
    expect(
      state.metrics.find((metric) => metric.metricId === "gogocashWithdrawable")
        ?.amount,
    ).toBe("0.00");
  });

  it("still refuses an empty list-check that is not backend-sourced", () => {
    const state = resolveActivityWalletState({
      myCashbackWithdrawableTHB: null,
      transactions: { data: null, source: "fixtures", status: "empty" },
      wallet: backend(walletPayload(0)),
    });
    expect(state.kind).toBe("unavailable");
  });

  it("maps balances through the legacy wallet mapper, keyed by metric id", () => {
    const state = resolveActivityWalletState({
      myCashbackWithdrawableTHB: null,
      transactions: backend(listCheck()),
      wallet: backend(walletPayload(125.5)),
    });
    expect(state.kind).toBe("ready");
    if (state.kind !== "ready") return;
    const balance = selectActivityBalance(state.metrics, false);
    // The hero is the withdrawable net alone — never net + pending (213.50).
    expect(balance.available?.amount).toBe("125.50");
    expect(balance.available?.currency).toBe("THB");
    expect(balance.secondaries.map((metric) => [metric.metricId, metric.amount])).toEqual([
      ["pending", "88.00"],
      ["totalWithdrawn", "1,000.00"],
      ["totalEarned", "1,200.00"],
    ]);
    expect(balance.myCashback).toBeUndefined();
    expect(state.extras.pendingAmountTHB).toBe(88);
  });

  it("shows the MyCashback balance only once the backend proves a link", () => {
    const state = resolveActivityWalletState({
      myCashbackWithdrawableTHB: 42,
      transactions: backend(listCheck()),
      wallet: backend(walletPayload(10)),
    });
    if (state.kind !== "ready") throw new Error("expected ready");
    expect(selectActivityBalance(state.metrics, null).myCashback).toBeUndefined();
    expect(selectActivityBalance(state.metrics, false).myCashback).toBeUndefined();
    expect(selectActivityBalance(state.metrics, true).myCashback?.amount).toBe("42.00");
  });
});

describe("Activity v2 withdraw gate and pending strip", () => {
  const metric = (amountTHB: number | undefined, metricId = "gogocashWithdrawable") => ({
    amount: "x",
    amountTHB,
    currency: "THB",
    hint: "",
    label: "",
    metricId: metricId as never,
    primary: false,
  });

  it("mirrors the legacy Withdraw gate: GoGoCash balance above zero only", () => {
    expect(canOfferWithdraw(metric(125))).toBe(true);
    expect(canOfferWithdraw(metric(0))).toBe(false);
    expect(canOfferWithdraw(metric(125, "myCashback"))).toBe(false);
    expect(canOfferWithdraw(undefined)).toBe(false);
  });

  it("hides the pending strip at zero and while unknown", () => {
    expect(shouldShowPendingStrip(metric(88, "pending"))).toBe(true);
    expect(shouldShowPendingStrip(metric(0, "pending"))).toBe(false);
    expect(shouldShowPendingStrip(metric(undefined, "pending"))).toBe(false);
    expect(shouldShowPendingStrip(undefined)).toBe(false);
  });
});

describe("Activity v2 status chips", () => {
  it("keeps the status map total and every chip labelled", () => {
    const ids: ActivityStatusId[] = [
      "pending",
      "confirmed",
      "failed",
      "onHold",
      "updateBankDetails",
      // #3113: a transfer the bank sent back.
      "returned",
    ];
    expect(Object.keys(ACTIVITY_STATUS).sort()).toEqual([...ids].sort());
    expect(ACTIVITY_STATUS.onHold.tone).toBe("neutral");
    expect(ACTIVITY_STATUS.failed.tone).toBe("danger");
    expect(ACTIVITY_STATUS.updateBankDetails.tone).toBe("info");
  });

  it("reads pending_review / legacy On hold and Update bank details (#3095)", () => {
    expect(
      resolveActivityStatus({ status: "pending_review", statusLabel: "Pending review" }),
    ).toBe("onHold");
    expect(resolveActivityStatus({ status: "failed", statusLabel: "On hold" })).toBe("onHold");
    expect(
      resolveActivityStatus({ status: "pending", statusLabel: "Update bank details" }),
    ).toBe("updateBankDetails");
    expect(resolveActivityStatus({ status: "success", statusLabel: "Success" })).toBe("confirmed");
    expect(resolveActivityStatus({ status: "failed", statusLabel: "Failed" })).toBe("failed");
    expect(resolveActivityStatus({ status: "pending", statusLabel: "Pending" })).toBe("pending");
  });
});

describe("Activity v2 filters", () => {
  const rows = [
    row({ id: "earn-pending", kind: "earn", status: "pending", brand: "Orbit Airways" }),
    row({ id: "earn-ok", kind: "earn", status: "success", brand: "Glow Theory" }),
    row({ id: "wd", kind: "withdraw", status: "success", brand: "Withdraw", brandIsLabel: true }),
    row({ id: "old", kind: "earn", status: "success", ts: NOW - 40 * DAY, brand: "Old Shop" }),
  ];
  const brand = (r: WalletTxRow) => r.brand;
  const ids = (filters: typeof DEFAULT_ACTIVITY_FILTERS) =>
    filterActivityRows(rows, filters, NOW, brand).map((r) => r.id);

  it("uses the legacy tab ids and predicates", () => {
    expect(ids(DEFAULT_ACTIVITY_FILTERS)).toEqual(["earn-pending", "earn-ok", "wd", "old"]);
    expect(ids({ ...DEFAULT_ACTIVITY_FILTERS, tab: "earning" })).toEqual([
      "earn-pending",
      "earn-ok",
      "old",
    ]);
    expect(ids({ ...DEFAULT_ACTIVITY_FILTERS, tab: "withdraw" })).toEqual(["wd"]);
    expect(ids({ ...DEFAULT_ACTIVITY_FILTERS, dateDays: 30 })).toEqual(["earn-pending", "earn-ok", "wd"]);
    expect(ids({ ...DEFAULT_ACTIVITY_FILTERS, search: "glow" })).toEqual(["earn-ok"]);
  });

  it("sends the pending strip to pending cashback only", () => {
    expect(ids(PENDING_CASHBACK_FILTERS)).toEqual(["earn-pending"]);
  });

  it("splits empty states by why the list is empty", () => {
    expect(isActivityFiltered(DEFAULT_ACTIVITY_FILTERS)).toBe(false);
    expect(isActivityFiltered({ ...DEFAULT_ACTIVITY_FILTERS, tab: "withdraw" })).toBe(true);
    expect(resolveActivityEmptyKind(DEFAULT_ACTIVITY_FILTERS)).toBe("cashback");
    expect(resolveActivityEmptyKind({ ...DEFAULT_ACTIVITY_FILTERS, tab: "earning" })).toBe("cashback");
    expect(resolveActivityEmptyKind({ ...DEFAULT_ACTIVITY_FILTERS, tab: "withdraw" })).toBe("withdraw");
    expect(resolveActivityEmptyKind(PENDING_CASHBACK_FILTERS)).toBe("filtered");
    expect(resolveActivityEmptyKind({ ...DEFAULT_ACTIVITY_FILTERS, search: "x" })).toBe("filtered");
  });
});

describe("Activity v2 date groups (Asia/Bangkok calendar)", () => {
  it("labels today, yesterday, older days and undated rows", () => {
    expect(activityDayKey(NOW, NOW)).toBe("today");
    expect(activityDayKey(NOW - DAY, NOW)).toBe("yesterday");
    expect(typeof activityDayKey(NOW - 3 * DAY, NOW)).toBe("number");
    expect(activityDayKey(0, NOW)).toBe("none");
    // 23:30 Bangkok the previous evening is yesterday, not today.
    expect(activityDayKey(Date.UTC(2026, 8, 26, 16, 30), NOW)).toBe("yesterday");
  });

  it("groups consecutive rows by day without summing money", () => {
    const sections = groupActivityRows(
      [
        row({ id: "a", ts: NOW }),
        row({ id: "b", ts: NOW - 1000 }),
        row({ id: "c", ts: NOW - DAY }),
        row({ id: "d", ts: 0 }),
      ],
      NOW,
    );
    expect(sections.map((s) => [s.key, s.rows.map((r) => r.id)])).toEqual([
      ["today", ["a", "b"]],
      ["yesterday", ["c"]],
      ["none", ["d"]],
    ]);
  });
});

describe("Activity v2 timeline (truthful)", () => {
  const cases: Array<[string, Partial<WalletTxRow>]> = [
    ["earn pending", { kind: "earn", status: "pending", statusLabel: "Pending" }],
    ["earn confirmed", { kind: "earn", status: "success", statusLabel: "Success" }],
    ["earn failed", { kind: "earn", status: "failed", statusLabel: "Failed" }],
    [
      "earn pending review",
      { kind: "earn", status: "pending_review", statusLabel: "Pending review" },
    ],
    ["withdraw pending", { kind: "withdraw", status: "pending", statusLabel: "Pending" }],
    ["withdraw paid", { kind: "withdraw", status: "success", statusLabel: "Success" }],
    ["withdraw failed", { kind: "withdraw", status: "failed", statusLabel: "Failed" }],
    [
      "withdraw awaiting bank details",
      { kind: "withdraw", status: "pending", statusLabel: "Update bank details" },
    ],
    [
      "GoGoQuest prize",
      { kind: "earn", brand: "GoGoQuest prize", brandIsLabel: true, status: "success", statusLabel: "Success" },
    ],
    [
      "referral bonus",
      { kind: "earn", brand: "Referral bonus", brandIsLabel: true, status: "success", statusLabel: "Success" },
    ],
  ];

  it.each(cases)("%s dates only the first step and promises no ETA", (_label, partial) => {
    const steps = buildActivityTimeline(row(partial));
    expect(steps[0].meta).toEqual({ type: "date" });
    expect(steps.slice(1).some((step) => step.meta?.type === "date")).toBe(false);
    for (const step of steps) {
      expect(step.title).not.toMatch(/\d|days?\b|hours?\b|within|soon|estimated/i);
    }
  });

  it("drops the date when the row has none", () => {
    expect(buildActivityTimeline(row({ ts: 0 }))[0].meta).toBeUndefined();
  });

  it("marks the live step for each state", () => {
    const states = (partial: Partial<WalletTxRow>) =>
      buildActivityTimeline(row(partial)).map((step) => step.state);
    expect(states({ kind: "earn", status: "pending", statusLabel: "Pending" })).toEqual([
      "done",
      "current",
      "future",
    ]);
    expect(
      states({ kind: "earn", status: "pending_review", statusLabel: "Pending review" }),
    ).toEqual(["done", "hold"]);
    expect(
      states({ kind: "withdraw", status: "pending", statusLabel: "Update bank details" }),
    ).toEqual(["done", "action", "future"]);
    expect(states({ kind: "withdraw", status: "success", statusLabel: "Success" })).toEqual([
      "done",
      "done",
    ]);
  });

  it("names steps that have not happened without claiming they did, in every language", () => {
    const futureTitles = cases.flatMap(([, partial]) =>
      buildActivityTimeline(row(partial))
        .filter((step) => step.state === "future")
        .map((step) => step.title),
    );
    expect(new Set(futureTitles)).toEqual(
      new Set(["Cashback approval", "Transfer to your account"]),
    );
    for (const title of futureTitles) {
      expect(title).not.toMatch(/\b(approved|paid|sent|added|done|completed?)\b/i);
      // Thai "แล้ว" and Vietnamese "đã" mark something as already done.
      expect(translateCopy(title, "th"), title).not.toContain("แล้ว");
      expect(translateCopy(title, "vi").toLowerCase(), title).not.toContain("đã");
    }
  });

  it("keeps the titles of steps that did happen", () => {
    const titles = (partial: Partial<WalletTxRow>) =>
      buildActivityTimeline(row(partial)).map((step) => step.title);
    expect(titles({ kind: "earn", status: "success", statusLabel: "Success" })).toEqual([
      "Purchase tracked",
      "Cashback approved",
    ]);
    expect(titles({ kind: "withdraw", status: "success", statusLabel: "Success" })).toEqual([
      "Withdrawal requested",
      "Paid out",
    ]);
  });

  it.each(["GoGoQuest prize", "Referral bonus"])(
    "gives a minted %s one dated Reward added step and no purchase step",
    (brand) => {
      expect(
        buildActivityTimeline(
          row({ brand, brandIsLabel: true, kind: "earn", status: "success", statusLabel: "Success" }),
        ),
      ).toEqual([{ id: "reward", title: "Reward added", state: "done", meta: { type: "date" } }]);
    },
  );

  it("keeps the purchase timeline for real shopping, even a merchant named like a reward", () => {
    expect(buildActivityTimeline(row({ brand: "GoGoQuest prize", brandIsLabel: false }))[0].id).toBe(
      "tracked",
    );
    // "Cashback" is our label for a purchase with no shop name — still a purchase.
    expect(buildActivityTimeline(row({ brand: "Cashback", brandIsLabel: true }))[0].id).toBe(
      "tracked",
    );
  });

  it("says why a failed order was not approved, and says nothing it does not know (#3052)", () => {
    const reason = "The store did not confirm this order";
    const failed = (partial: Partial<WalletTxRow>) =>
      buildActivityTimeline(row({ kind: "earn", status: "failed", statusLabel: "Failed", ...partial }));
    expect(failed({ failureReason: reason })[1]).toEqual({
      id: "not-approved",
      title: "Cashback not approved",
      state: "failed",
      meta: { type: "copy", english: reason },
    });
    expect(failed({})[1].meta).toBeUndefined();
  });

  it("never says Reward added for a minted reward that is not confirmed", () => {
    const steps = buildActivityTimeline(
      row({ brand: "Referral bonus", brandIsLabel: true, status: "pending", statusLabel: "Pending" }),
    );
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ state: "current", meta: { type: "date" } });
    expect(steps[0].title).not.toBe("Reward added");
    expect(steps[0].id).not.toBe("tracked");
  });
});

describe("Activity v2 timeline accessibility", () => {
  it("names every step state for screen readers", () => {
    expect(ACTIVITY_STEP_STATE_LABEL).toEqual({
      done: "Complete",
      current: "In progress",
      action: "Action needed",
      failed: "Failed",
      hold: "Pending review",
      future: "Not yet",
    });
  });

  it("reads each step as one label: title, state, then its detail", () => {
    expect(
      activityStepAccessibilityLabel({
        title: "Purchase tracked",
        state: "Complete",
        meta: "Sat, 27 Sep 2026 · 12:00",
      }),
    ).toBe("Purchase tracked, Complete, Sat, 27 Sep 2026 · 12:00");
    expect(
      activityStepAccessibilityLabel({ title: "Cashback approval", state: "Not yet", meta: "" }),
    ).toBe("Cashback approval, Not yet");
    // The hold step's title is its state: say it once.
    expect(
      activityStepAccessibilityLabel({
        title: "Pending review",
        state: "Pending review",
        meta: "Cashback under review",
      }),
    ).toBe("Pending review, Cashback under review");
  });
});

describe("Activity v2 missing-orders entry", () => {
  it("offers the missing-orders claim only on unconfirmed earn rows", () => {
    expect(rowOffersMissingOrders({ kind: "earn", status: "pending" })).toBe(true);
    expect(rowOffersMissingOrders({ kind: "earn", status: "pending_review" })).toBe(true);
    expect(rowOffersMissingOrders({ kind: "earn", status: "failed" })).toBe(true);
    expect(rowOffersMissingOrders({ kind: "earn", status: "success" })).toBe(false);
    expect(rowOffersMissingOrders({ kind: "withdraw", status: "failed" })).toBe(false);
  });
});

describe("Activity v2 copy", () => {
  it.each([
    ["Withdrawals", "การถอนเงิน", "Rút tiền"],
    ["Transaction type", "ประเภทรายการ", "Loại giao dịch"],
    ["Confirmed", "ยืนยันแล้ว", "Đã xác nhận"],
    ["Yesterday", "เมื่อวาน", "Hôm qua"],
    ["Date unavailable", "ไม่มีข้อมูลวันที่", "Không có ngày"],
    ["No cashback yet", "ยังไม่มีเงินคืน", "Chưa có tiền hoàn"],
    [
      "Shop through GoGoCash and your cashback will show up here.",
      "ช้อปผ่าน GoGoCash แล้วเงินคืนของคุณจะแสดงที่นี่",
      "Mua sắm qua GoGoCash và tiền hoàn của bạn sẽ hiển thị tại đây.",
    ],
    ["No withdrawals yet", "ยังไม่มีรายการถอนเงิน", "Chưa có giao dịch rút tiền"],
    [
      "When you withdraw your cashback, it will show up here.",
      "เมื่อคุณถอนเงินคืน รายการจะแสดงที่นี่",
      "Khi bạn rút tiền hoàn, giao dịch sẽ hiển thị tại đây.",
    ],
    ["Transaction details", "รายละเอียดรายการ", "Chi tiết giao dịch"],
    ["Details", "รายละเอียด", "Chi tiết"],
    ["Purchase tracked", "บันทึกการสั่งซื้อแล้ว", "Đã ghi nhận đơn hàng"],
    ["Waiting for approval", "รอการอนุมัติ", "Đang chờ duyệt"],
    ["Cashback approved", "อนุมัติเงินคืนแล้ว", "Tiền hoàn đã được duyệt"],
    ["Cashback not approved", "เงินคืนไม่ได้รับการอนุมัติ", "Tiền hoàn không được duyệt"],
    ["Withdrawal requested", "ส่งคำขอถอนเงินแล้ว", "Đã gửi yêu cầu rút tiền"],
    ["Processing your withdrawal", "กำลังดำเนินการถอนเงิน", "Đang xử lý yêu cầu rút tiền"],
    ["Paid out", "โอนเงินแล้ว", "Đã chuyển tiền"],
    ["Withdrawal failed", "ถอนเงินไม่สำเร็จ", "Rút tiền không thành công"],
    ["Account name", "ชื่อบัญชี", "Tên tài khoản"],
    ["Destination account", "บัญชีปลายทาง", "Tài khoản nhận"],
    ["Copy {label}", "คัดลอก{label}", "Sao chép {label}"],
    [
      "Need help with this transaction?",
      "ต้องการความช่วยเหลือเกี่ยวกับรายการนี้ไหม",
      "Bạn cần hỗ trợ về giao dịch này?",
    ],
    [
      "Report a purchase that never showed up",
      "แจ้งคำสั่งซื้อที่ไม่ปรากฏในรายการ",
      "Báo đơn hàng chưa được ghi nhận",
    ],
    ["Show pending cashback", "ดูเงินคืนที่รอยืนยัน", "Xem tiền hoàn đang chờ xác nhận"],
    ["Loading your activity", "กำลังโหลดกิจกรรมของคุณ", "Đang tải hoạt động của bạn"],
    [
      "We couldn't load your activity",
      "โหลดกิจกรรมของคุณไม่สำเร็จ",
      "Không tải được hoạt động của bạn",
    ],
    ["Show more", "ดูเพิ่มเติม", "Xem thêm"],
    // Timeline: forward-looking titles for steps that have not happened.
    ["Cashback approval", "การอนุมัติเงินคืน", "Duyệt tiền hoàn"],
    ["Transfer to your account", "การโอนเงินเข้าบัญชีของคุณ", "Chuyển tiền vào tài khoản của bạn"],
    ["Reward added", "ได้รับรางวัลแล้ว", "Đã cộng phần thưởng"],
    // Timeline step states, read by screen readers.
    ["Complete", "เสร็จแล้ว", "Đã hoàn thành"],
    ["In progress", "กำลังดำเนินการ", "Đang thực hiện"],
    ["Action needed", "ต้องดำเนินการ", "Cần bạn xử lý"],
    ["Not yet", "ยังไม่ถึงขั้นตอนนี้", "Chưa đến bước này"],
    // Copy control feedback.
    ["Copied", "คัดลอกแล้ว", "Đã sao chép"],
    [
      "Could not copy. Please try again.",
      "ไม่สามารถคัดลอกได้ กรุณาลองใหม่อีกครั้ง",
      "Không thể sao chép. Vui lòng thử lại.",
    ],
    // Screen copy that used to fall back to English.
    [
      "Not seeing cashback you expected?",
      "ไม่เห็นเงินคืนที่คุณคาดไว้ใช่ไหม",
      "Không thấy khoản tiền hoàn bạn mong đợi?",
    ],
    [
      "Cashback from a MyCashback account only appears here once that account is linked to your GoGoCash account. Contact support and we'll check it for you.",
      "เงินคืนจากบัญชี MyCashback จะแสดงที่นี่เมื่อเชื่อมต่อบัญชีนั้นกับบัญชี GoGoCash ของคุณแล้วเท่านั้น ติดต่อฝ่ายสนับสนุนแล้วเราจะตรวจสอบให้คุณ",
      "Tiền hoàn từ tài khoản MyCashback chỉ hiển thị tại đây khi tài khoản đó đã được liên kết với tài khoản GoGoCash của bạn. Hãy liên hệ bộ phận hỗ trợ, chúng tôi sẽ kiểm tra giúp bạn.",
    ],
    ["Clear filters", "ล้างตัวกรอง", "Xóa bộ lọc"],
    ["No transactions match", "ไม่พบธุรกรรมที่ตรงกัน", "Không có giao dịch nào khớp"],
  ])("pins Thai and Vietnamese for %s", (english, thai, vietnamese) => {
    expect(translateCopy(english, "th")).toBe(thai);
    expect(translateCopy(english, "vi")).toBe(vietnamese);
  });

  it("translates every timeline title, step state and status chip it can render", () => {
    const titles = new Set<string>([
      ...Object.values(ACTIVITY_STATUS).map((s) => s.label),
      ...Object.values(ACTIVITY_STEP_STATE_LABEL),
    ]);
    const reward = { kind: "earn", brand: "GoGoQuest prize", brandIsLabel: true } as const;
    const partials: Array<Partial<WalletTxRow>> = [
      { ...reward, status: "success", statusLabel: "Success" },
      { ...reward, status: "pending", statusLabel: "Pending" },
      { ...reward, status: "failed", statusLabel: "Failed" },
      { ...reward, status: "pending_review", statusLabel: "Pending review" },
      { kind: "earn", status: "pending", statusLabel: "Pending" },
      { kind: "earn", status: "success", statusLabel: "Success" },
      { kind: "earn", status: "failed", statusLabel: "Failed" },
      { kind: "earn", status: "pending_review", statusLabel: "Pending review" },
      { kind: "withdraw", status: "pending", statusLabel: "Pending" },
      { kind: "withdraw", status: "success", statusLabel: "Success" },
      { kind: "withdraw", status: "failed", statusLabel: "Failed" },
      { kind: "withdraw", status: "pending", statusLabel: "Update bank details" },
      { kind: "withdraw", status: "failed", statusLabel: "Returned" },
    ];
    for (const partial of partials) {
      for (const step of buildActivityTimeline(row(partial))) {
        titles.add(step.title);
        if (step.meta?.type === "copy") titles.add(step.meta.english);
      }
    }
    for (const title of titles) {
      expect(translateCopy(title, "th"), title).not.toBe(title);
      expect(translateCopy(title, "vi"), title).not.toBe(title);
    }
  });
});

describe("Activity v2 source guards", () => {
  const dir = resolve(dirname(fileURLToPath(import.meta.url)), "../screens/v2/activity");
  const sources = readdirSync(dir)
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) => [name, readFileSync(join(dir, name), "utf8")] as const);

  it("never hardcodes a currency or a zero balance", () => {
    for (const [name, source] of sources) {
      expect(source, name).not.toMatch(/["'`] ?THB["'`]|\bTHB`|"0\.00"/);
    }
  });

  it("links the missing-orders claim through its constant, never a literal", () => {
    for (const [name, source] of sources) {
      expect(source, name).not.toContain('"/missing-orders"');
    }
  });

  it("keeps money figures off brand colours", () => {
    for (const [name, source] of sources) {
      expect(source, name).not.toMatch(/amount[^\n]*colors\.primary\b/i);
    }
  });
});
