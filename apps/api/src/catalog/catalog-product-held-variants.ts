import { ADMIN_V2_CATALOG_VARIANT_HELD_MESSAGE } from '@gogocash/contracts';
import { ConflictException } from '@nestjs/common';

/**
 * #4369 D1: a product save that sends `variants` must keep each stored SKU's
 * held stock and every field not sent, and must refuse dropping a SKU whose
 * `reserved_quantity` is above 0.
 */

type StoredCatalogVariant = {
  sku?: unknown;
  title?: unknown;
  attributes?: unknown;
  reserved_quantity?: unknown;
  active?: unknown;
  image_url?: unknown;
};

type SentCatalogVariant = {
  sku: string;
  title?: string;
  attributes?: Record<string, string>;
  price_amount: number;
  currency: string;
  inventory_quantity: number;
  active?: boolean;
  image_url?: string;
};

function storedReserved(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : 0;
}

function storedAttributes(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, string>;
}

function heldVariantWouldDrop(
  stored: StoredCatalogVariant[],
  sent: Array<{ sku: string }>,
): boolean {
  const sentSkus = new Set(sent.map((variant) => variant.sku));
  return stored.some(
    (row) =>
      storedReserved(row.reserved_quantity) > 0 &&
      !sentSkus.has(String(row.sku)),
  );
}

export function assertNoHeldVariantDropped(
  stored: StoredCatalogVariant[],
  sent: Array<{ sku: string }>,
): void {
  if (heldVariantWouldDrop(stored, sent)) {
    throw new ConflictException(ADMIN_V2_CATALOG_VARIANT_HELD_MESSAGE);
  }
}

export function mergeCatalogProductVariants(
  stored: StoredCatalogVariant[],
  sent: SentCatalogVariant[],
): Array<Record<string, unknown>> {
  return sent.map((variant) => {
    const previous = stored.find((row) => String(row.sku) === variant.sku);
    const merged: Record<string, unknown> = {
      sku: variant.sku,
      attributes:
        variant.attributes !== undefined
          ? variant.attributes
          : storedAttributes(previous?.attributes),
      price_amount: variant.price_amount,
      currency: variant.currency,
      inventory_quantity: variant.inventory_quantity,
      reserved_quantity: storedReserved(previous?.reserved_quantity),
      active:
        variant.active !== undefined
          ? variant.active
          : typeof previous?.active === 'boolean'
            ? previous.active
            : true,
    };
    const title =
      variant.title !== undefined
        ? variant.title
        : typeof previous?.title === 'string'
          ? previous.title
          : undefined;
    if (title !== undefined) merged.title = title;
    const imageUrl =
      variant.image_url !== undefined
        ? variant.image_url
        : typeof previous?.image_url === 'string'
          ? previous.image_url
          : undefined;
    if (imageUrl !== undefined) merged.image_url = imageUrl;
    return merged;
  });
}
