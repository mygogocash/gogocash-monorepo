/**
 * The brand fields the Top brands editor reads (#6402 Part 27c): the brand's
 * name, and its logo, round logo and banner presentation fields, each with
 * its stored media asset. `admin-top-brands.mongo.adapter.ts` sends this list
 * as the brand read's field list, and `admin-top-brands.mongo.adapter.spec.ts`
 * pins its text.
 *
 * The list sits in its own file, away from the adapter that sends it, because
 * `policy/policy-media-writer-inventory.spec.ts` classes any production file
 * under `admin/` that names a media field beside a write call as a media
 * writer, and the adapter writes no media: its one write is the Top brands
 * config. This file makes no call at all.
 */
export const TOP_BRANDS_BRAND_FIELDS =
  'brand_name logo logo_asset logo_circle logo_circle_asset banner banner_asset';
