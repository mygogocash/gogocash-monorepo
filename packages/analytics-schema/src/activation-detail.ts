/**
 * Shared identity + Bangkok clock for cashback activation events.
 *
 * PostHog `$timestamp` is UTC. Manifest insights cannot interval by hour, so
 * hour-of-day and weekday charts need event properties. Asia/Bangkok is a
 * fixed UTC+07:00 (no DST) — same offset as `APP_OPEN_POPUP_UTC_OFFSET_MINUTES`
 * in @gogocash/contracts. Host local TZ never enters the calculation.
 *
 * Names are public catalog copy (offer display name, Xtra shop name, OG
 * title). Destination URLs stay out — parse host/kind here, never the path
 * with query string.
 */

const MS_PER_MINUTE = 60_000;

/** Must stay equal to `APP_OPEN_POPUP_UTC_OFFSET_MINUTES` (Asia/Bangkok). */
export const BANGKOK_ACTIVATION_UTC_OFFSET_MINUTES = 420;

export const ACTIVATION_INVENTORY_KINDS = [
  "offer",
  "xtra_shop",
  "golink",
  "gototrack",
] as const;

export type ActivationInventoryKind =
  (typeof ACTIVATION_INVENTORY_KINDS)[number];

export const ACTIVATION_DESTINATION_KINDS = [
  "product",
  "shop",
  "other",
] as const;

export type ActivationDestinationKind =
  (typeof ACTIVATION_DESTINATION_KINDS)[number];

export interface ActivationTimeFacets {
  occurred_local_date: string;
  occurred_local_hour: number;
  occurred_local_dow: number;
}

export interface ActivationDetailInput {
  brandName?: string;
  inventoryKind?: ActivationInventoryKind;
  shopId?: string | number;
  shopName?: string;
  destinationUrl?: string;
  destinationHost?: string;
  destinationKind?: ActivationDestinationKind;
  productTitle?: string;
  now?: Date;
}

export interface ActivationDetailProperties extends ActivationTimeFacets {
  brand_name?: string;
  inventory_kind?: ActivationInventoryKind;
  shop_id?: string;
  shop_name?: string;
  destination_host?: string;
  destination_kind?: ActivationDestinationKind;
  product_title?: string;
}

export const ACTIVATION_DETAIL_PAYLOAD_KEYS = [
  "occurred_local_date",
  "occurred_local_hour",
  "occurred_local_dow",
  "brand_name",
  "inventory_kind",
  "shop_id",
  "shop_name",
  "destination_host",
  "destination_kind",
  "product_title",
] as const satisfies readonly (keyof ActivationDetailProperties)[];

export type ActivationDetailPayloadKey =
  (typeof ACTIVATION_DETAIL_PAYLOAD_KEYS)[number];

/** Event-payload mixin — every field optional so older emitters stay valid. */
export type ActivationDetailProps = Partial<ActivationDetailProperties>;

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

function shiftedBangkok(now: Date): Date {
  return new Date(
    now.getTime() + BANGKOK_ACTIVATION_UTC_OFFSET_MINUTES * MS_PER_MINUTE,
  );
}

/**
 * Bangkok calendar day / hour / weekday for one instant.
 *
 * `occurred_local_dow`: 0 = Sunday … 6 = Saturday (JS `getUTCDay` after the
 * +07:00 shift). 2026-07-31T17:00Z is 2026-08-01 00:00 ICT, Saturday.
 */
export function bangkokActivationTime(
  now: Date = new Date(),
): ActivationTimeFacets {
  const shifted = shiftedBangkok(now);
  return {
    occurred_local_date: `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`,
    occurred_local_hour: shifted.getUTCHours(),
    occurred_local_dow: shifted.getUTCDay(),
  };
}

function hostnameFromUrl(value: string): string | undefined {
  try {
    const host = new URL(value).hostname.trim().toLowerCase();
    if (!host) return undefined;
    return host.startsWith("www.") ? host.slice(4) : host;
  } catch {
    return undefined;
  }
}

function pathnameFromUrl(value: string): string {
  try {
    return new URL(value).pathname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Coarse landing class from a public merchant URL. Product beats shop when
 * both match (a Shopee product path lives under a shop slug).
 */
export function destinationKindFromUrl(
  value: string,
): ActivationDestinationKind | undefined {
  const host = hostnameFromUrl(value);
  if (!host) return undefined;
  const path = pathnameFromUrl(value);

  if (
    /\/products?\//.test(path) ||
    /\/item\//.test(path) ||
    /\/view\/product\//.test(path) ||
    /\/\d{5,}\/\d{5,}/.test(path)
  ) {
    return "product";
  }
  if (/\/shop\//.test(path) || /(^|\.)shp\.ee$/.test(host)) {
    return "shop";
  }
  return "other";
}

export function destinationHostFromUrl(value: string): string | undefined {
  return hostnameFromUrl(value);
}

function compactString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Build the activation-detail bag. Always includes Bangkok time. Drops empty
 * identity fields. Parses `destinationUrl` into host + kind and never returns
 * the URL itself.
 */
export function activationDetailProperties(
  input: ActivationDetailInput = {},
): ActivationDetailProperties {
  const destinationUrl = compactString(input.destinationUrl);
  const fromUrlHost = destinationUrl
    ? destinationHostFromUrl(destinationUrl)
    : undefined;
  const fromUrlKind = destinationUrl
    ? destinationKindFromUrl(destinationUrl)
    : undefined;
  const shopId =
    input.shopId === undefined || input.shopId === null
      ? undefined
      : String(input.shopId).trim();

  const props: ActivationDetailProperties = {
    ...bangkokActivationTime(input.now ?? new Date()),
  };
  const brandName = compactString(input.brandName);
  if (brandName) props.brand_name = brandName;
  if (input.inventoryKind) props.inventory_kind = input.inventoryKind;
  if (shopId) props.shop_id = shopId;
  const shopName = compactString(input.shopName);
  if (shopName) props.shop_name = shopName;
  const host = compactString(input.destinationHost) ?? fromUrlHost;
  if (host) props.destination_host = host;
  if (input.destinationKind) {
    props.destination_kind = input.destinationKind;
  } else if (fromUrlKind) {
    props.destination_kind = fromUrlKind;
  }
  const productTitle = compactString(input.productTitle);
  if (productTitle) props.product_title = productTitle;
  return props;
}
