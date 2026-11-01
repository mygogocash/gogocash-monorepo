import { describe, expect, it } from "vitest";

import type { DataConversion } from "@/types/api";

import {
  createdMemberUserId,
  createdNote,
  createdShopName,
  createdStatusPill,
} from "./createdModel";

function row(over: Partial<DataConversion> = {}): DataConversion {
  return {
    conversion_id: 600100,
    offer_id: 1001,
    offer_name: "Banana IT TH - CPS",
    aff_sub1: "66f1c2a9e4b07d3a1c5e8f20",
    aff_sub2: null,
    aff_sub3: null,
    aff_sub4: null,
    aff_sub5: null,
    adv_sub1: "order",
    adv_sub2: "order_mock_001",
    adv_sub3: "",
    adv_sub4: null,
    adv_sub5: "",
    datetime_conversion: new Date("2026-10-14T10:00:00.000Z"),
    conversion_status: "approved",
    sale_amount: "1500.00",
    payout: "75.00",
    currency: "THB",
    affiliate_remarks: "GoGoQuest rank 1",
    createdAt: new Date("2026-10-14T10:00:00.000Z"),
    updatedAt: new Date("2026-10-14T10:00:00.000Z"),
    ...over,
  } as DataConversion;
}

describe("createdModel", () => {
  it("maps status words in sentence case", () => {
    expect(createdStatusPill("approved")).toEqual({
      kind: "named",
      status: "Approved",
    });
    expect(createdStatusPill("PAID")).toEqual({
      kind: "named",
      status: "Approved",
    });
    expect(createdStatusPill("pending")).toEqual({
      kind: "named",
      status: "Pending",
    });
    expect(createdStatusPill("rejected")).toEqual({
      kind: "named",
      status: "Rejected",
    });
    expect(createdStatusPill("")).toEqual({
      kind: "free",
      label: "—",
      tone: "neutral",
    });
  });

  it("reads the admin note and member user id", () => {
    expect(createdNote(row())).toBe("GoGoQuest rank 1");
    expect(
      createdNote(row({ affiliate_remarks: null, remark: "Manual" })),
    ).toBe("Manual");
    expect(
      createdNote(row({ affiliate_remarks: null, remark: undefined })),
    ).toBe("—");
    expect(createdMemberUserId(row())).toBe("66f1c2a9e4b07d3a1c5e8f20");
    expect(
      createdMemberUserId(
        row({
          aff_sub1: null,
          user: {
            _id: "user-from-embed",
            address: "",
            email: "",
            username: "",
          },
        }),
      ),
    ).toBe("user-from-embed");
    expect(createdShopName(row())).toBe("Banana IT TH - CPS");
  });
});
