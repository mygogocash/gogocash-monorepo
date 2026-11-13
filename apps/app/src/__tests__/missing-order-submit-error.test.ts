import { describe, expect, it } from "vitest";

import { formatMissingOrderSubmitError } from "@mobile/account/missingOrderResource";
import { ApiError } from "@mobile/api/client";
import { translateCopy } from "@mobile/i18n/messages";

/*
 * Owner decision, 13 Nov 2026 (claim form round 2, artifact v12): a refused
 * claim shows one short line that says what to fix, never "HTTP 400: …" in
 * English. Where the form cannot help, the line points to the LINE chat.
 */
const SERVER_REFUSALS: ReadonlyArray<{
  readonly when: string;
  readonly error: ApiError;
  readonly line: string;
  readonly thai: string;
}> = [
  {
    when: "the order ID is empty",
    error: new ApiError("Order ID is required.", 400),
    line: "Enter the order ID.",
    thai: "กรอกหมายเลขคำสั่งซื้อ",
  },
  {
    when: "the order ID is over 100 characters",
    error: new ApiError("Order ID must be 100 characters or fewer.", 400),
    line: "The order ID is over 100 characters. Check it again.",
    thai: "หมายเลขคำสั่งซื้อยาวเกิน 100 ตัว ตรวจสอบอีกครั้ง",
  },
  {
    when: "the amount is not a number",
    error: new ApiError(
      "Amount must be a number in baht, such as 1250 or 1,250.50.",
      400,
    ),
    line: "Enter the amount as a number, such as 1250 or 1,250.50.",
    thai: "กรอกยอดซื้อเป็นตัวเลข เช่น 1250 หรือ 1,250.50",
  },
  {
    when: "the amount is 0",
    error: new ApiError("Amount must be more than 0.", 400),
    line: "Enter an amount above 0 baht.",
    thai: "กรอกยอดซื้อมากกว่า 0 บาท",
  },
  {
    when: "the amount is too large",
    error: new ApiError("Amount is too large for one order.", 400),
    line: "That amount is too high for one order. Check the number again.",
    thai: "ยอดซื้อสูงเกินสำหรับ 1 คำสั่งซื้อ ตรวจสอบตัวเลขอีกครั้ง",
  },
  {
    when: "the note is too long",
    error: new ApiError("Note must be 1000 characters or fewer.", 400),
    line: "A note can be up to 1,000 characters.",
    thai: "หมายเหตุยาวได้สูงสุด 1,000 ตัวอักษร",
  },
  {
    when: "the date is not a real day",
    error: new ApiError(
      "Purchase date must be a real date, such as 30-10-2026 (day-month-year).",
      400,
    ),
    line: "Pick the purchase date from the calendar.",
    thai: "เลือกวันที่ซื้อจากปฏิทิน",
  },
  {
    when: "the date is in the future",
    error: new ApiError("Purchase date cannot be in the future.", 400),
    line: "Pick today or an earlier day.",
    thai: "เลือกวันที่ซื้อเป็นวันนี้หรือก่อนหน้า",
  },
  {
    when: "the order is past 85 days",
    error: new ApiError("Purchase date must be within the last 85 days.", 400),
    line: "This order is past 85 days. Chat with our team on LINE and we'll look into it.",
    thai: "คำสั่งซื้อนี้เลย 85 วันแล้ว ทักทีมเราทาง LINE เพื่อช่วยดูให้",
  },
  {
    when: "the store has no display name",
    error: new ApiError(
      "The selected brand is missing a display name. Choose another brand.",
      400,
    ),
    line: "Claims for this store go through our team. Chat with us on LINE.",
    thai: "ร้านนี้ส่งคำขอผ่านทีมเรา ทักทาง LINE ได้เลย",
  },
  {
    when: "the store is missing its partner details",
    error: new ApiError(
      "The selected offer is missing canonical provider details.",
      503,
    ),
    line: "Claims for this store go through our team. Chat with us on LINE.",
    thai: "ร้านนี้ส่งคำขอผ่านทีมเรา ทักทาง LINE ได้เลย",
  },
  {
    when: "the store is not found",
    error: new ApiError("Offer 64f0c0ffee not found", 404),
    line: "Claims for this store go through our team. Chat with us on LINE.",
    thai: "ร้านนี้ส่งคำขอผ่านทีมเรา ทักทาง LINE ได้เลย",
  },
  {
    when: "the member sent too many times in a minute",
    error: new ApiError("Too Many Requests", 429),
    line: "Several tries in a row. Wait 1 minute, then try again.",
    thai: "ส่งติดกันหลายครั้ง รอ 1 นาทีแล้วลองอีกครั้ง",
  },
  {
    when: "the server fails",
    error: new ApiError("Internal server error", 500),
    line: "Try sending again, or chat with our team on LINE.",
    thai: "ลองส่งอีกครั้ง หรือทักทีมเราทาง LINE",
  },
];

describe("formatMissingOrderSubmitError (owner wording, 13 Nov 2026)", () => {
  it.each(SERVER_REFUSALS)(
    "formatMissingOrderSubmitError > given $when > then shows the line that says what to fix",
    ({ error, line }) => {
      expect(formatMissingOrderSubmitError(error)).toBe(line);
    },
  );

  it.each(SERVER_REFUSALS)(
    "formatMissingOrderSubmitError > given $when > then the line reads in Thai",
    ({ error, thai }) => {
      expect(translateCopy(formatMissingOrderSubmitError(error), "th")).toBe(
        thai,
      );
    },
  );

  it("formatMissingOrderSubmitError > given several field problems in one refusal > then shows the first one only", () => {
    const error = new ApiError(
      "Amount must be more than 0. Purchase date cannot be in the future.",
      400,
    );

    expect(formatMissingOrderSubmitError(error)).toBe(
      "Enter an amount above 0 baht.",
    );
  });

  it("formatMissingOrderSubmitError > given no signal > then shows the try-again line", () => {
    expect(formatMissingOrderSubmitError(new TypeError("Failed to fetch"))).toBe(
      "Try sending again, or chat with our team on LINE.",
    );
  });

  it("formatMissingOrderSubmitError > given any refusal > then never shows an HTTP code", () => {
    for (const { error } of SERVER_REFUSALS) {
      expect(formatMissingOrderSubmitError(error)).not.toMatch(/HTTP/);
    }
  });

  it("formatMissingOrderSubmitError > given a repeat claim > then keeps the repeat-claim line", () => {
    const error = new ApiError(
      "Already claimed",
      409,
      "MISSING_ORDER_ALREADY_CLAIMED",
    );

    expect(formatMissingOrderSubmitError(error)).toBe(
      "You already filed a claim for this order.",
    );
  });
});
