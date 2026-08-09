/**
 * Creating a canonical brand — the first native write that carries files.
 *
 * Contract verified against apps/api/src/brand (2026-08-09 investigation):
 *   POST /brand, multipart, @Roles('support')
 *   brand_name is the ONLY server-required field (MinLength 1, Max 120)
 *   files logo / logo_circle / banner are each OPTIONAL on the server —
 *     the web form requires the square logo client-side, and this port keeps
 *     that: a brand tile without a logo is broken on every customer screen
 *   brand_slug is DERIVED server-side from brand_name; a duplicate is 409
 *   is_global=true without default_country is 400
 *   string logo/banner fields in the BODY are rejected — media arrives only
 *     as multipart file parts ("Brand media must be uploaded through the R2
 *     media endpoint")
 *
 * attachAffiliateIntegration is deliberately NOT ported. It is a separate,
 * optional, superadmin-only second call gated on BRAND_AFFILIATE_INDEXES_READY;
 * the web form itself treats its failure as non-fatal and points the admin at
 * the Brand detail page. Minimal correct create is this one call.
 */
import type { AdminApiClient } from "./client";
import {
  type AdminPickedImage,
  appendImagePart,
} from "@admin/media/adminMediaTypes";

export const BRAND_COUNTRIES = [
  "Thailand",
  "Indonesia",
  "Vietnam",
  "Philippines",
  "Malaysia",
  "Singapore",
] as const;

export type BrandCountry = (typeof BRAND_COUNTRIES)[number];

export type BrandCreateInput = {
  name: string;
  country: BrandCountry;
  isGlobal: boolean;
  /** Comma-separated in the UI, JSON string[] on the wire — same as web. */
  categories: readonly string[];
  shopSlug?: string;
  shopVisible: boolean;
  logo: AdminPickedImage;
  logoCircle?: AdminPickedImage;
  banner?: AdminPickedImage;
};

export class InvalidBrandError extends Error {}

export function assertBrandCreatable(input: {
  name: string;
  logo: AdminPickedImage | null;
}): asserts input is { name: string; logo: AdminPickedImage } {
  if (!input.name.trim()) {
    throw new InvalidBrandError("A brand name is required.");
  }
  if (input.name.trim().length > 120) {
    throw new InvalidBrandError("Brand name is over 120 characters.");
  }
  if (!input.logo) {
    // Server would accept a logoless brand; the product would not. Same
    // requirement the web form enforces.
    throw new InvalidBrandError("Pick the square logo before creating.");
  }
}

export type CreatedBrand = {
  _id: string;
  brand_name?: string;
  brand_slug?: string;
};

export async function createBrand(
  client: AdminApiClient,
  input: BrandCreateInput,
): Promise<CreatedBrand> {
  const form = new FormData();
  form.append("brand_name", input.name.trim());
  form.append("default_country", input.country);
  form.append("is_global", String(input.isGlobal));
  form.append(
    "categories",
    JSON.stringify(input.categories.map((c) => c.trim()).filter(Boolean)),
  );
  if (input.shopSlug?.trim()) form.append("shop_slug", input.shopSlug.trim());
  form.append("shop_visible", String(input.shopVisible));

  appendImagePart(form, "logo", input.logo);
  if (input.logoCircle) appendImagePart(form, "logo_circle", input.logoCircle);
  if (input.banner) appendImagePart(form, "banner", input.banner);

  // No Content-Type header: fetch must set the multipart boundary itself. The
  // client's request() only forces Accept + Authorization, so this holds.
  return client.request<CreatedBrand>("/brand", { method: "POST", body: form });
}

/** The confirmation line. A brand create publishes a customer-visible tile. */
export function describeBrandCreate(input: {
  name: string;
  country: string;
  isGlobal: boolean;
}): { effect: string; consequences: string[] } {
  const scope = input.isGlobal ? "globally" : `in ${input.country}`;
  return {
    effect: `Create brand "${input.name.trim()}" ${scope}`,
    consequences: [
      "The brand slug is derived from this name and cannot collide with an existing brand.",
      "Affiliate routing is NOT set up here — attach integrations from the web Brand page.",
    ],
  };
}
