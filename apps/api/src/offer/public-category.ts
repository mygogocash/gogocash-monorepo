import { trustedMediaUrl } from '../brand/brand-presentation';
import {
  CATEGORY_ICON_KEYS,
  type CategoryIconKey,
} from './schemas/category.schema';

/**
 * The only category fields the public, no-login `GET /offer/get-category/list`
 * may return (#2842). The customer app and web read `name`, `icon_key` and
 * `image` (apps/app/src/account/directoryCatalogResource.ts); `_id` is the
 * public category id banner destinations and policy reads already use.
 *
 * Everything else stays server-side: storage assets (`image_asset`,
 * `banner_asset`), the policy banner (`banner`, read by admin only), and
 * internal bookkeeping (`name_normalized`, `lifecycle_status`, `revision`,
 * timestamps, `__v`). Admin reads the full record from
 * `GET /offer/admin/category/list`.
 */
export type PublicCategory = {
  _id: string;
  name: string;
  icon_key?: CategoryIconKey;
  image?: string;
};

const ICON_KEYS: ReadonlySet<string> = new Set(CATEGORY_ICON_KEYS);

/**
 * Allowlist projection for one stored category. Returns undefined for a record
 * without a usable id or name. `image` passes only when it is on a trusted
 * GoGo media origin, so a production response never points at the staging
 * bucket or a third-party host.
 */
export function toPublicCategory(
  category: Record<string, unknown>,
): PublicCategory | undefined {
  const id = category._id == null ? '' : String(category._id);
  const name = typeof category.name === 'string' ? category.name : '';
  if (!id || !name) return undefined;
  const iconKey =
    typeof category.icon_key === 'string' && ICON_KEYS.has(category.icon_key)
      ? (category.icon_key as CategoryIconKey)
      : undefined;
  const image = trustedMediaUrl(category.image);
  return {
    _id: id,
    name,
    ...(iconKey ? { icon_key: iconKey } : {}),
    ...(image ? { image } : {}),
  };
}
