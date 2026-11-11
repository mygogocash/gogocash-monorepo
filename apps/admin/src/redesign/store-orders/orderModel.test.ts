import { describe, expect, it } from "vitest";

import {
  FIXTURE_PACKING,
  FIXTURE_PAYMENT_FAILED,
  FIXTURE_TO_PACK,
  FIXTURE_WAITING,
  FIXTURE_HISTORY_WAITING,
  FIXTURE_LIST,
} from "./orderFixtures";
import {
  filterStoreOrders,
  formatOrderMoney,
  historyStepLabel,
  itemCountLabel,
  listNextAction,
  matchesStatusFilter,
  memberDisplayName,
  orderHistoryOrWaiting,
  orderListStatusTone,
  orderListStatusWord,
  panelActions,
  paymentFailedLine,
  paymentProviderLabel,
} from "./orderModel";

describe("orderListStatusTone", () => {
  it("draws Waiting for payment amber, as the Store orders board does", () => {
    expect(orderListStatusTone("Waiting for payment")).toBe("warning");
  });
});

describe("orderListStatusWord", () => {
  it("maps stored statuses to board words", () => {
    expect(orderListStatusWord("pending_payment")).toBe("Waiting for payment");
    expect(orderListStatusWord("paid")).toBe("To pack");
    expect(orderListStatusWord("processing")).toBe("Packing");
    expect(orderListStatusWord("fulfilled")).toBe("Sent");
    expect(orderListStatusWord("cancelled")).toBe("Cancelled or refunded");
    expect(orderListStatusWord("refunded")).toBe("Cancelled or refunded");
  });
});

describe("listNextAction / panelActions", () => {
  it("Start packing on paid", () => {
    expect(listNextAction(FIXTURE_TO_PACK)).toEqual({
      label: "Start packing",
      status: "processing",
      tone: "primary",
    });
  });

  it("Mark as sent on packing", () => {
    expect(listNextAction(FIXTURE_PACKING)?.label).toBe("Mark as sent");
  });

  it("Cancel order on unpaid pending", () => {
    expect(listNextAction(FIXTURE_WAITING)?.label).toBe("Cancel order");
  });

  it("panel adds Mark as refunded on paid path", () => {
    const labels = panelActions(FIXTURE_TO_PACK).map((a) => a.label);
    expect(labels).toEqual(["Start packing", "Mark as refunded"]);
    expect(
      panelActions(FIXTURE_TO_PACK).find((a) => a.status === "refunded")
        ?.needsRefundPermission,
    ).toBe(true);
  });
});

describe("filters and money", () => {
  it("status filter groups to-pack and cancelled-or-refunded", () => {
    expect(matchesStatusFilter(FIXTURE_TO_PACK, "to_pack")).toBe(true);
    expect(matchesStatusFilter(FIXTURE_PACKING, "to_pack")).toBe(true);
    expect(matchesStatusFilter(FIXTURE_WAITING, "waiting_for_payment")).toBe(
      true,
    );
    expect(
      matchesStatusFilter(FIXTURE_PAYMENT_FAILED, "cancelled_or_refunded"),
    ).toBe(true);
  });

  it("search matches order number or member", () => {
    const byNumber = filterStoreOrders(FIXTURE_LIST, {
      status: "all",
      search: "100241",
    });
    expect(byNumber.map((r) => r.order_number)).toEqual(["GG-100241"]);
    const byMember = filterStoreOrders(FIXTURE_LIST, {
      status: "all",
      search: "nok.p",
    });
    expect(byMember.every((r) => r.memberName.displayName === "nok.p")).toBe(
      true,
    );
  });

  it("formats satang as guide money", () => {
    expect(formatOrderMoney(149000, "THB")).toBe("1,490.00 THB");
    expect(formatOrderMoney(39000, "THB")).toBe("390.00 THB");
  });

  it("item count and payment failed line", () => {
    expect(itemCountLabel(1)).toBe("1 item");
    expect(itemCountLabel(2)).toBe("2 items");
    expect(paymentFailedLine(FIXTURE_PAYMENT_FAILED)).toBe("Payment failed");
    expect(paymentFailedLine(FIXTURE_TO_PACK)).toBeNull();
  });

  it("member display and payment provider", () => {
    expect(memberDisplayName(FIXTURE_TO_PACK)).toBe("somchai.k");
    // D3: no username is no name, never a dash; the kit cell shows the ID.
    expect(memberDisplayName(FIXTURE_PAYMENT_FAILED)).toBeNull();
    expect(
      memberDisplayName({
        ...FIXTURE_TO_PACK,
        memberName: { displayName: "  ", source: null },
      }),
    ).toBeNull();
    expect(paymentProviderLabel("stripe")).toBe("Paid by card");
  });
});

describe("history", () => {
  it("maps steps to Bought / Packing / Sent", () => {
    expect(historyStepLabel("made")).toBe("Bought");
    expect(historyStepLabel("packing")).toBe("Packing");
    expect(historyStepLabel("sent")).toBe("Sent");
  });

  it("missing history waits on the server (#4255)", () => {
    expect(orderHistoryOrWaiting(FIXTURE_HISTORY_WAITING)).toEqual({
      kind: "waiting",
    });
    expect(orderHistoryOrWaiting(FIXTURE_TO_PACK).kind).toBe("steps");
  });
});
