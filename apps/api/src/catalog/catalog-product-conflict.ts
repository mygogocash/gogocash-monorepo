import {
  ADMIN_V2_CATALOG_PRODUCT_CHANGED_MESSAGE,
  type AdminV2CatalogProductCurrentStock,
} from '@gogocash/contracts';
import { ConflictException } from '@nestjs/common';

/**
 * #4369: the 409 a product save answers when it was made against an older
 * version of the product, in the shape agreed in #4380 (packages/contracts).
 * The Inventory page (69) sends the `updatedAt` it read as
 * `expected_updated_at`. The schema keeps timestamps, so every write to the
 * product moves `updatedAt`: an admin edit, and an order that holds, sells or
 * puts back stock. On the SanitisedExceptionFilter allowlist
 * (FEATURE_ERROR_CODES); `current_stock` is the only field that rides with it.
 */
export const CATALOG_PRODUCT_CHANGED = 'CATALOG_PRODUCT_CHANGED';

/** The stored fields the 409 reads, as a lean read returns them. */
type StoredProductStock = {
  updatedAt?: unknown;
  inventory_quantity?: unknown;
  variants?: unknown;
};

/** A stored count; a missing one reads as 0, as the checkout reads it. */
function storedCount(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : 0;
}

/** The 409 for a save made against an older version, with the stock now. */
export function catalogProductChanged(
  product: StoredProductStock,
): ConflictException {
  const variants: Array<Record<string, unknown>> = Array.isArray(
    product.variants,
  )
    ? product.variants
    : [];
  return new ConflictException({
    code: CATALOG_PRODUCT_CHANGED,
    message: ADMIN_V2_CATALOG_PRODUCT_CHANGED_MESSAGE,
    current_stock: {
      inventory_quantity: storedCount(product.inventory_quantity),
      variants: Object.fromEntries(
        variants.map((variant) => [
          String(variant.sku),
          storedCount(variant.inventory_quantity),
        ]),
      ),
      // Null only for a row with no timestamps; the filter then drops it.
      updated_at:
        product.updatedAt instanceof Date
          ? product.updatedAt.toISOString()
          : null,
    },
  });
}

/** `Date.prototype.toISOString()` output: how the 409 sends `updated_at`. */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** The product DTO's caps: 50 sizes, a SKU of 1 to 120 characters. */
const MAX_VARIANTS = 50;
const MAX_SKU_LENGTH = 120;

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * The SanitisedExceptionFilter's gate for `current_stock` (#4369): whole
 * numbers and the one ISO `updated_at`, rebuilt key by key, so nothing else
 * reaches the client. Any other shape drops `current_stock`; the code still
 * passes.
 */
export function safeCatalogProductCurrentStock(
  value: unknown,
): AdminV2CatalogProductCurrentStock | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const stock = value as Record<string, unknown>;
  const { inventory_quantity, variants, updated_at } = stock;
  if (typeof updated_at !== 'string' || !ISO_INSTANT.test(updated_at)) {
    return undefined;
  }
  if (!isCount(inventory_quantity)) return undefined;
  if (!variants || typeof variants !== 'object' || Array.isArray(variants)) {
    return undefined;
  }
  const entries = Object.entries(variants);
  if (entries.length > MAX_VARIANTS) return undefined;
  const sizes: Array<[string, number]> = [];
  for (const [sku, count] of entries) {
    if (sku.length < 1 || sku.length > MAX_SKU_LENGTH || !isCount(count)) {
      return undefined;
    }
    sizes.push([sku, count]);
  }
  return {
    inventory_quantity,
    variants: Object.fromEntries(sizes),
    updated_at,
  };
}
