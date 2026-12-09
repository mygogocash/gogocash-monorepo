import {
  TRACKING_TEST_ORDERS_LIMIT,
  TRACKING_TEST_ORDER_PLATFORM_LABEL,
  TRACKING_TEST_ORDER_RESULT_LABEL,
  type RecordTrackingTestOrderInput,
  type TrackingTestOrder,
  type TrackingTestOrderPlatform,
  type TrackingTestOrderResult,
} from "@/lib/api/trackingTestOrdersApi";

import type { StatusTone } from "../ui/statusTones";

export const TEST_ORDER_RESULTS: readonly TrackingTestOrderResult[] = [
  "waiting",
  "tracked",
  "not_tracked",
];

/** The server's field names, with the labels the form draws (for the error line). */
export const TEST_ORDER_FIELDS: Readonly<Record<string, string>> = {
  tested_at: "Date",
  platform: "Phone",
  app_version: "App version",
  device: "Phone model",
  shop_name: "Shop",
  offer_id: "Offer id",
  order_number: "Order number",
  note: "Note",
  conversion_id: "Partner record id",
};

/** The API's own limits (`CreateTrackingTestOrderDto`), checked before sending. */
const APP_VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z .()+_-]{0,31}$/;
const CONVERSION_ID_PATTERN = /^\d{1,16}$/;
const SHOP_MAX = 120;
const DEVICE_MAX = 80;
const ORDER_NUMBER_MAX = 64;
const NOTE_MAX = 500;

export function resultWords(result: TrackingTestOrderResult): string {
  return TRACKING_TEST_ORDER_RESULT_LABEL[result];
}

/** Waiting is amber (still to set), Tracked green, Not tracked red. */
export function resultTone(result: TrackingTestOrderResult): StatusTone {
  if (result === "tracked") return "positive";
  if (result === "not_tracked") return "danger";
  return "warning";
}

/** "Android · Pixel 8", or the platform alone when no model was typed. */
export function phoneWords(row: TrackingTestOrder): string {
  const platform = TRACKING_TEST_ORDER_PLATFORM_LABEL[row.platform];
  return row.device ? `${platform} · ${row.device}` : platform;
}

/** "Offer 1452 · Monday run": the shop cell's quieter line, or null. */
export function shopSubWords(row: TrackingTestOrder): string | null {
  const parts = [
    row.offerId !== null ? `Offer ${row.offerId}` : null,
    row.note,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function resultCounts(
  rows: readonly TrackingTestOrder[],
): Record<TrackingTestOrderResult, number> {
  const counts: Record<TrackingTestOrderResult, number> = {
    waiting: 0,
    tracked: 0,
    not_tracked: 0,
  };
  for (const row of rows) counts[row.result] += 1;
  return counts;
}

/**
 * What the counts count: every logged order, or only the newest the API sent.
 * `shown` is the rows this page could read, `sent` how many the server sent:
 * a row it could not read is not counted, and the words say so (#7481 review).
 */
export function countScope(shown: number, sent: number = shown): string {
  const unread = Math.max(0, sent - shown);
  if (unread > 0)
    return `In ${unreadScope(shown, sent)}. ${unreadWords(unread)}.`;
  if (sent >= TRACKING_TEST_ORDERS_LIMIT) {
    return `In the ${TRACKING_TEST_ORDERS_LIMIT} most recent test orders.`;
  }
  return `In all ${sent} logged test ${sent === 1 ? "order" : "orders"}.`;
}

/** "98 of the 100 most recent test orders", "2 of the 3 logged test orders". */
function unreadScope(shown: number, sent: number): string {
  return sent >= TRACKING_TEST_ORDERS_LIMIT
    ? `${shown} of the ${TRACKING_TEST_ORDERS_LIMIT} most recent test orders`
    : `${shown} of the ${sent} logged test ${sent === 1 ? "order" : "orders"}`;
}

function unreadWords(unread: number): string {
  return `${unread} could not be read`;
}

/**
 * The list's caption: "26 logged", or "100 most recent" at the API's cap.
 * When rows could not be read it counts only the rows shown: "98 of 100
 * most recent" (#7481 review).
 */
export function loggedWords(shown: number, sent: number = shown): string {
  const base =
    sent >= TRACKING_TEST_ORDERS_LIMIT
      ? `${TRACKING_TEST_ORDERS_LIMIT} most recent`
      : `${sent} logged`;
  return sent > shown ? `${shown} of ${base}` : base;
}

/**
 * The sentence under the list when the server sent rows this page could not
 * read; null when every row was read (#7481 review).
 */
export function unreadSentence(shown: number, sent: number): string | null {
  const unread = Math.max(0, sent - shown);
  if (unread === 0) return null;
  if (shown === 0) {
    if (sent >= TRACKING_TEST_ORDERS_LIMIT) {
      return `None of the ${TRACKING_TEST_ORDERS_LIMIT} most recent test orders could be read.`;
    }
    return sent === 1
      ? "The 1 logged test order could not be read."
      : `None of the ${sent} logged test orders could be read.`;
  }
  return `Showing ${unreadScope(shown, sent)}. ${unreadWords(unread)}.`;
}

export type TestOrderDraft = {
  date: string;
  time: string;
  platform: TrackingTestOrderPlatform;
  appVersion: string;
  device: string;
  shopName: string;
  offerId: string;
  orderNumber: string;
  note: string;
};

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Today and now on the admin's own clock, as the date and time inputs read
 * them. The list shows each purchase on the viewer's clock too (the kit's
 * timestamps), so the time typed is the time shown. A test purchase is an
 * instant, not a Bangkok day or month, so no Bangkok helper applies.
 */
export function emptyDraft(now: Date = new Date()): TestOrderDraft {
  return {
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
    platform: "android",
    appVersion: "",
    device: "",
    shopName: "",
    offerId: "",
    orderNumber: "",
    note: "",
  };
}

export type DraftField = keyof TestOrderDraft;

export type DraftCheck =
  | { ok: true; input: RecordTrackingTestOrderInput }
  | { ok: false; field: DraftField; text: string };

/**
 * The form's draft as the API's body, or the first field to fix. Checks the
 * same limits the API's DTO does, so a typo is caught before a save goes out.
 */
export function checkDraft(draft: TestOrderDraft): DraftCheck {
  if (!draft.date) {
    return {
      ok: false,
      field: "date",
      text: "Enter the date of the test purchase.",
    };
  }
  if (!draft.time) {
    return {
      ok: false,
      field: "time",
      text: "Enter the time of the test purchase.",
    };
  }
  const testedAt = new Date(`${draft.date}T${draft.time}`);
  if (Number.isNaN(testedAt.getTime())) {
    return {
      ok: false,
      field: "date",
      text: "Enter the date of the test purchase.",
    };
  }
  const appVersion = draft.appVersion.trim();
  if (!APP_VERSION_PATTERN.test(appVersion)) {
    return {
      ok: false,
      field: "appVersion",
      text: "Enter the app version as the app shows it, like 1.0.12 (49).",
    };
  }
  const shopName = draft.shopName.trim();
  if (shopName === "" || shopName.length > SHOP_MAX) {
    return {
      ok: false,
      field: "shopName",
      text: `Enter the shop, up to ${SHOP_MAX} characters.`,
    };
  }
  const offerText = draft.offerId.trim();
  const offerId = offerText === "" ? undefined : Number(offerText);
  if (
    offerId !== undefined &&
    !(/^\d+$/.test(offerText) && Number.isSafeInteger(offerId) && offerId > 0)
  ) {
    return {
      ok: false,
      field: "offerId",
      text: "The offer id is a whole number.",
    };
  }
  if (draft.device.trim().length > DEVICE_MAX) {
    return {
      ok: false,
      field: "device",
      text: `The phone model is up to ${DEVICE_MAX} characters.`,
    };
  }
  if (draft.orderNumber.trim().length > ORDER_NUMBER_MAX) {
    return {
      ok: false,
      field: "orderNumber",
      text: `The order number is up to ${ORDER_NUMBER_MAX} characters.`,
    };
  }
  if (draft.note.trim().length > NOTE_MAX) {
    return {
      ok: false,
      field: "note",
      text: `The note is up to ${NOTE_MAX} characters.`,
    };
  }
  return {
    ok: true,
    input: {
      testedAt: testedAt.toISOString(),
      platform: draft.platform,
      appVersion,
      device: draft.device,
      shopName,
      offerId,
      orderNumber: draft.orderNumber,
      note: draft.note,
    },
  };
}

export type PartnerRecordChange =
  | { kind: "keep" }
  | { kind: "set"; id: string }
  | { kind: "clear" }
  | { kind: "invalid" };

/** What the typed partner record id asks for: nothing, a link, a clear, or a refusal (#3133). */
export function partnerRecordChange(
  row: TrackingTestOrder,
  typed: string,
): PartnerRecordChange {
  const next = typed.trim();
  if (next === (row.conversionId ?? "")) return { kind: "keep" };
  if (next === "") return { kind: "clear" };
  if (CONVERSION_ID_PATTERN.test(next)) return { kind: "set", id: next };
  return { kind: "invalid" };
}

/** The confirmation after a result save, from the row the server sent back. */
export function resultSavedWords(row: TrackingTestOrder): string {
  const link = row.conversionId
    ? ` Linked to partner record ${row.conversionId}.`
    : "";
  return `${row.shopName}: result saved as ${resultWords(row.result)}.${link} It is in the activity log.`;
}

/** The confirmation after a new test order, from the row the server sent back. */
export function recordedWords(row: TrackingTestOrder): string {
  return `Test order at ${row.shopName} saved as ${resultWords(row.result)}. It is in the activity log.`;
}
