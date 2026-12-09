import client from "@/lib/axios/client";

/*
 * #3133 B4: the admin test-order log. HQ only on the API.
 * - GET /admin/tracking-test-orders: viewer.
 * - POST /admin/tracking-test-orders: support (Editor) and up.
 * - PATCH /admin/tracking-test-orders/:id/result: support and up.
 * Both writes are in the admin activity log. Who is the signed-in admin.
 */

/** Rows asked for per load. The API caps the list at 200. */
export const TRACKING_TEST_ORDERS_LIMIT = 100;

export type TrackingTestOrderPlatform = "android" | "ios";
export type TrackingTestOrderResult = "waiting" | "tracked" | "not_tracked";

export const TRACKING_TEST_ORDER_PLATFORM_LABEL: Readonly<
  Record<TrackingTestOrderPlatform, string>
> = { android: "Android", ios: "iPhone" };

export const TRACKING_TEST_ORDER_RESULT_LABEL: Readonly<
  Record<TrackingTestOrderResult, string>
> = { waiting: "Waiting", tracked: "Tracked", not_tracked: "Not tracked" };

export type TrackingTestOrder = {
  id: string;
  testedAt: string;
  platform: TrackingTestOrderPlatform;
  appVersion: string;
  device: string | null;
  shopName: string;
  offerId: number | null;
  orderNumber: string | null;
  result: TrackingTestOrderResult;
  conversionId: string | null;
  note: string | null;
  recordedBy: string;
  resultUpdatedAt: string | null;
  resultUpdatedBy: string | null;
};

export type RecordTrackingTestOrderInput = {
  /** ISO time of the purchase. */
  testedAt: string;
  platform: TrackingTestOrderPlatform;
  appVersion: string;
  device?: string;
  shopName: string;
  offerId?: number;
  orderNumber?: string;
  note?: string;
};

const PLATFORMS: readonly TrackingTestOrderPlatform[] = ["android", "ios"];
const RESULTS: readonly TrackingTestOrderResult[] = [
  "waiting",
  "tracked",
  "not_tracked",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** A row from the API, or null when it lacks a field the screen needs. */
export function toTrackingTestOrder(value: unknown): TrackingTestOrder | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  const testedAt = text(value.tested_at);
  const appVersion = text(value.app_version);
  const shopName = text(value.shop_name);
  const platform = PLATFORMS.find((entry) => entry === value.platform);
  const result = RESULTS.find((entry) => entry === value.result);
  if (!id || !testedAt || !appVersion || !shopName || !platform || !result) {
    return null;
  }
  const offerId = Number(value.offer_id);
  return {
    id,
    testedAt,
    platform,
    appVersion,
    device: text(value.device),
    shopName,
    offerId: Number.isSafeInteger(offerId) && offerId > 0 ? offerId : null,
    orderNumber: text(value.order_number),
    result,
    conversionId: text(value.conversion_id),
    note: text(value.note),
    recordedBy: text(value.recorded_by) ?? "",
    resultUpdatedAt: text(value.result_updated_at),
    resultUpdatedBy: text(value.result_updated_by),
  };
}

/** The log, newest test purchase first (the API's order). */
export type TrackingTestOrdersRead = {
  /** The rows this client could read. */
  rows: TrackingTestOrder[];
  /** How many rows the server sent, read or not: what counts and caps use. */
  sent: number;
};

/** The newest test orders, with how many the server sent. */
export async function readTrackingTestOrders(): Promise<TrackingTestOrdersRead> {
  const { data } = await client.get<unknown>("/admin/tracking-test-orders", {
    params: { limit: TRACKING_TEST_ORDERS_LIMIT },
  });
  const items = isRecord(data) && Array.isArray(data.items) ? data.items : [];
  const rows = items.flatMap((item) => {
    const row = toTrackingTestOrder(item);
    return row ? [row] : [];
  });
  return { rows, sent: items.length };
}

export async function listTrackingTestOrders(): Promise<TrackingTestOrder[]> {
  return (await readTrackingTestOrders()).rows;
}

export async function recordTrackingTestOrder(
  input: RecordTrackingTestOrderInput,
): Promise<TrackingTestOrder> {
  const body: Record<string, unknown> = {
    tested_at: input.testedAt,
    platform: input.platform,
    app_version: input.appVersion.trim(),
    shop_name: input.shopName.trim(),
  };
  const device = input.device?.trim();
  if (device) body.device = device;
  if (input.offerId !== undefined) body.offer_id = input.offerId;
  const orderNumber = input.orderNumber?.trim();
  if (orderNumber) body.order_number = orderNumber;
  const note = input.note?.trim();
  if (note) body.note = note;
  const { data } = await client.post<unknown>(
    "/admin/tracking-test-orders",
    body,
  );
  const row = toTrackingTestOrder(data);
  if (!row) throw new Error("The server did not return the saved test order.");
  return row;
}

/** `conversionId: null` clears the partner record link (#3133). */
export async function updateTrackingTestOrderResult(
  id: string,
  input: { result: TrackingTestOrderResult; conversionId?: string | null },
): Promise<TrackingTestOrder> {
  const body: Record<string, unknown> = { result: input.result };
  if (input.conversionId === null) {
    body.conversion_id = null;
  } else {
    const conversionId = input.conversionId?.trim();
    if (conversionId) body.conversion_id = conversionId;
  }
  const { data } = await client.patch<unknown>(
    `/admin/tracking-test-orders/${encodeURIComponent(id)}/result`,
    body,
  );
  const row = toTrackingTestOrder(data);
  if (!row)
    throw new Error("The server did not return the updated test order.");
  return row;
}
