/**
 * Catalog ops CLI — bulk brand / tracking-link management for Cursor agents
 * (#2185 Phase 3d).
 *
 * Default is dry-run. Apply requires --confirm and an admin Bearer JWT in
 * GOGOCASH_ADMIN_JWT (or ADMIN_JWT). Never invent provider_offer_id values.
 *
 * Usage:
 *   node --experimental-strip-types apps/api/scripts/catalog-ops/cli.mjs \
 *     --manifest path/to/brands.yaml --api https://api-staging.gogocash.co
 *   ... --apply --confirm
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

/**
 * @typedef {{
 *   brand_name: string,
 *   tracking_link: string,
 *   countries?: string[],
 *   commission_store?: number,
 *   merchant_domains?: string[],
 *   logo?: string,
 *   top_brand?: boolean,
 * }} BrandManifestEntry
 */

function usage() {
  return `catalog-ops — dry-run (default) or apply a brand manifest

Options:
  --manifest <path>   YAML or JSON brand list (required)
  --api <url>         API base URL (default GOGOCASH_API_URL or http://localhost:8080)
  --apply             Perform writes (still requires --confirm)
  --confirm           Required with --apply
  --help              Show this help
`;
}

/**
 * Minimal YAML subset: top-level `brands:` list of maps with scalar values.
 * Prefer JSON for agent-authored manifests when possible.
 * @param {string} text
 * @returns {{ brands: BrandManifestEntry[] }}
 */
function parseManifest(text) {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    const brands = Array.isArray(parsed) ? parsed : parsed.brands;
    if (!Array.isArray(brands)) {
      throw new Error('JSON manifest must be an array or { brands: [] }');
    }
    return { brands };
  }
  // Extremely small YAML list parser for agent convenience.
  /** @type {BrandManifestEntry[]} */
  const brands = [];
  /** @type {BrandManifestEntry | null} */
  let current = null;
  for (const rawLine of trimmed.split(/\r?\n/)) {
    // Only a `#` at line start or after whitespace opens a comment. Stripping
    // every `#` silently truncated any affiliate tracking link carrying a
    // fragment (`...?o=123#ref`), and the mangled value still passed the
    // non-empty check — so the plan printed a broken link with no warning.
    const line = rawLine.replace(/(^|\s)#.*$/, '$1');
    if (!line.trim() || line.trim() === 'brands:') continue;
    const item = line.match(/^\s*-\s+brand_name:\s*(.+)\s*$/);
    if (item) {
      if (current) brands.push(current);
      current = { brand_name: stripQuotes(item[1]), tracking_link: '' };
      continue;
    }
    if (!current) continue;
    const field = line.match(/^\s{2,}([a-z_]+):\s*(.+)\s*$/);
    if (!field) continue;
    const key = field[1];
    const value = stripQuotes(field[2]);
    if (key === 'countries' || key === 'merchant_domains') {
      current[key] = value
        .replace(/^\[|\]$/g, '')
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
    } else if (key === 'commission_store') {
      current.commission_store = Number(value);
    } else if (key === 'top_brand') {
      current.top_brand = parseManifestBoolean(value);
    } else if (
      key === 'tracking_link' ||
      key === 'brand_name' ||
      key === 'logo'
    ) {
      current[key] = value;
    }
  }
  if (current) brands.push(current);
  return { brands };
}

/**
 * `top_brand` accepts the spellings a human actually writes.
 *
 * A bare `value === 'true'` turned `True` / `yes` / `1` into `false`, quietly
 * dropping the brand from the Top Brands rail. Anything unrecognised becomes
 * `undefined` so `validateBrand` can reject it instead of guessing.
 *
 * @param {string} value
 * @returns {boolean | undefined}
 */
function parseManifestBoolean(value) {
  const t = value.trim().toLowerCase();
  if (t === 'true' || t === 'yes' || t === '1') return true;
  if (t === 'false' || t === 'no' || t === '0') return false;
  return undefined;
}

/** @param {string} value */
function stripQuotes(value) {
  const t = value.trim();
  if (
    (t.startsWith('"') && t.endsWith('"')) ||
    (t.startsWith("'") && t.endsWith("'"))
  ) {
    return t.slice(1, -1);
  }
  return t;
}

/**
 * @param {BrandManifestEntry} brand
 * @returns {string[]}
 */
function validateBrand(brand) {
  /** @type {string[]} */
  const errors = [];
  if (!brand.brand_name?.trim()) errors.push('brand_name required');
  if (!brand.tracking_link?.trim()) {
    errors.push('tracking_link required');
  } else if (!/^https?:\/\/\S+$/.test(brand.tracking_link.trim())) {
    // A non-empty check alone let a truncated or unbalanced-quote value through
    // as a "valid" brand. Attribution is lost silently when that link is used.
    errors.push(`tracking_link must be an http(s) URL: ${brand.tracking_link}`);
  }
  if ('commission_store' in brand) {
    const commission = brand.commission_store;
    // `Number('4.5%')` is NaN, which JSON.stringify renders as null — a money
    // field typo read as "not set" rather than "malformed" in plan review.
    if (
      typeof commission !== 'number' ||
      !Number.isFinite(commission) ||
      commission < 0 ||
      commission > 100
    ) {
      errors.push('commission_store must be a number between 0 and 100');
    }
  }
  if ('top_brand' in brand && typeof brand.top_brand !== 'boolean') {
    errors.push('top_brand must be true/false (or yes/no, 1/0)');
  }
  if (
    'provider_offer_id' in brand ||
    'provider_merchant_id' in /** @type {object} */ (brand)
  ) {
    errors.push(
      'provider_offer_id / provider_merchant_id forbidden on create — use reviewed binding',
    );
  }
  return errors;
}

/**
 * @param {BrandManifestEntry} brand
 * @param {{ api: string, apply: boolean }} opts
 */
function planBrand(brand, opts) {
  const errors = validateBrand(brand);
  const steps = [
    `GET ${opts.api}/involve (prefer network ingest when the offer exists)`,
    `POST ${opts.api}/offer multipart brand_name=${brand.brand_name}`,
    `PATCH ${opts.api}/admin/update-offer/:id tracking_link + merchant_domains`,
    ...(brand.countries ?? []).map(
      (market) =>
        `PATCH ${opts.api}/admin/offer/:id/country-membership { market: ${market}, op: add }`,
    ),
    `POST ${opts.api}/admin/offer/:id/approve (if pending)`,
    'Print mintability (manual ids stay non-mintable until provider-bound)',
  ];
  return { brand: brand.brand_name, errors, steps, wouldApply: opts.apply };
}

async function main() {
  const { values } = parseArgs({
    options: {
      manifest: { type: 'string' },
      api: { type: 'string' },
      apply: { type: 'boolean', default: false },
      confirm: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });

  if (values.help || !values.manifest) {
    process.stdout.write(usage());
    process.exit(values.help ? 0 : 1);
  }

  if (values.apply && !values.confirm) {
    console.error('Refusing --apply without --confirm');
    process.exit(1);
  }

  const api =
    values.api ||
    process.env.GOGOCASH_API_URL ||
    process.env.API_URL ||
    'http://localhost:8080';
  const text = readFileSync(resolve(values.manifest), 'utf8');
  const { brands } = parseManifest(text);

  if (brands.length === 0) {
    console.error('Manifest contains no brands');
    process.exit(1);
  }

  const plans = brands.map((brand) =>
    planBrand(brand, { api, apply: Boolean(values.apply) }),
  );
  const invalid = plans.filter((plan) => plan.errors.length > 0);
  console.log(
    JSON.stringify(
      {
        mode: values.apply ? 'apply' : 'dry-run',
        api,
        brandCount: brands.length,
        plans,
      },
      null,
      2,
    ),
  );

  if (invalid.length > 0) {
    console.error(`Validation failed for ${invalid.length} brand(s)`);
    process.exit(1);
  }

  if (!values.apply) {
    console.error(
      'Dry-run only — no HTTP writes. Re-run with --apply --confirm after review.',
    );
    process.exit(0);
  }

  const token =
    process.env.GOGOCASH_ADMIN_JWT || process.env.ADMIN_JWT || '';
  if (!token) {
    console.error(
      'GOGOCASH_ADMIN_JWT (or ADMIN_JWT) is required for --apply',
    );
    process.exit(1);
  }

  console.error(
    'Apply HTTP fan-out is intentionally staged: use admin UI or follow the printed recipe with authenticated curl until the multipart helper lands. Manifest validated; dry-run path is the supported Cursor workflow for this slice.',
  );
  process.exit(2);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
