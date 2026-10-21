# Figma brand logo export

Downloads all merchant logos from the [Merchant Brands logo redesigned](https://www.figma.com/design/3ICE2VHGMZqzTRweq3vCMI/Merchant-Brands-logo-redesigned?node-id=1-2) Figma file and organizes them by **brand slug** and **size category**.

## Size categories

| Folder                    | Figma source                              | Dimensions | Admin FormOffer field                     |
| ------------------------- | ----------------------------------------- | ---------- | ----------------------------------------- |
| `default-shop-card`       | Default Shop Card symbols (`Cover=False`) | 264×148.5  | (legacy card art; not synced by default)  |
| `default-shop-card-cover` | Default Shop Card symbols (`Cover=True`)  | 264×148.5  | cover art variant                         |
| `logo-circle`             | Mini Shop Card / 1:1 Logo symbols         | 144×144    | **Logo** → `logo_desktop` + `logo_mobile` |
| `shop-page-banner`        | Logo Banner for Shop Page instances       | 1200×410   | **Banner** → `banner` + `banner_mobile`   |

## Prerequisites

1. Figma personal access token: **Settings → Security → Personal access tokens**
2. Export token as `FIGMA_ACCESS_TOKEN` (do not commit)

## Usage

```bash
# Preview what would be downloaded
FIGMA_ACCESS_TOKEN=figd_xxx node scripts/figma-brand-logos/download-brand-logos.mjs --dry-run

# Download all logos @2x PNG
FIGMA_ACCESS_TOKEN=figd_xxx node scripts/figma-brand-logos/download-brand-logos.mjs
```

Output:

```
docs/assets/brand-logos/
  shopee_th/
    default-shop-card/logo.png
    logo-circle/logo.png
    shop-page-banner/logo.png
  …
  manifest.json   # maps slug → figma node id, admin field, path
```

## Slug rules

Brand labels like `Shopee TH - CPS` become `shopee_th` (strip `- CPS`, lowercase, spaces → `_`). Override slugs in admin via **lookup_value** if needed.

## Shop page banners

Banner instances must expose a **Brand** component property in Figma. Unmapped banners are saved under `unknown_{nodeId}/` — fix in Figma and re-run, or rename folders manually to match `lookup_value`.

## Sync to offers (admin Logos & media)

After downloading assets, push **Logo** and **Banner** to every matching offer (`lookup_value` ↔ manifest slug):

```bash
# Preview matches + planned field updates (no writes)
node scripts/figma-brand-logos/sync-offer-media-from-manifest.mjs --dry-run

# One brand
node scripts/figma-brand-logos/sync-offer-media-from-manifest.mjs --slug=agoda --apply

# All brands with both logo-circle + shop-page-banner in manifest
MONGO_URI=... R2_*=... node scripts/figma-brand-logos/sync-offer-media-from-manifest.mjs --apply
```

Field mapping matches admin **FormOffer → Logos & media**:

- `logo-circle/logo.png` → `logo_desktop` + `logo_mobile` (square brand-card logo)
- `shop-page-banner/logo.png` → `banner` + `banner_mobile` (wide shop-page hero)

`logo_circle` is deprecated and no longer written here — `resolvePublicOfferLogo` serves the
square `logo_desktop`/`logo_mobile` as the card logo, and the shop hero reads `banner`.

Requires the same `MONGO_URI` and `R2_*` env vars as `gogocash-api`. Default is dry-run; pass `--apply` to upload and patch offers.

## Sync the checked-in library to live brands

`sync-live-brand-media.mjs` is the production-safe path for bulk brand refreshes.
Unlike the legacy manifest writer above, it sends the same two multipart fields
as Admin → Brands → Logos & media through the authenticated admin BFF. The API
therefore retains its superadmin guard, optimization, structured media
ownership, replacement journal, and cleanup behavior.

```bash
# Default mode: read production, classify every live offer, and write a private
# local report under ~/.gogocash/brand-media-sync/. No credentials or writes.
npm run brand-media:sync

# Audit an authoritative Google Drive folder download instead of the legacy
# checked-in Figma manifest. The folder must contain "Brand Logo 1_1" and
# "Cover"; every source file is fingerprinted into the private run report.
npm run brand-media:sync -- \
  --asset-root="/absolute/path/to/Brand image for beta version"

# Five-offer production canary. Supply either the complete Cookie header or the
# encrypted NextAuth cookie value on stdin; it is never logged or written.
printf '%s' "$ADMIN_SESSION_COOKIE" |
  npm run brand-media:sync -- --apply --canary

# Roll back one verified offer from the archived pre-write images.
printf '%s' "$ADMIN_SESSION_COOKIE" |
  npm run brand-media:sync -- \
    --rollback=/absolute/private/run-directory \
    --only-offer-id=offer-id

# Resume after the required rollback rehearsal. This reapplies the rehearsed
# target, skips the other verified canaries, and processes the remaining plan.
# The same command safely resumes an interruption.
printf '%s' "$ADMIN_SESSION_COOKIE" |
  npm run brand-media:sync -- --resume=/absolute/private/run-directory

# Narrow a gated resume to one mapped asset. A rehearsed canary is restored
# first, and no unrelated remaining brand is processed.
printf '%s' "$ADMIN_SESSION_COOKIE" |
  npm run brand-media:sync -- \
    --resume=/absolute/private/run-directory \
    --only-asset=tiktok_shop
```

The dry-run summary also counts `missingMedia` (live offers whose public `logo`
or `banner` is empty, so customers see an initials tile and no cover) and
`missingMediaNoAsset` (those offers with no matching source asset). In
`classification.json`, each of those offers carries `missingMedia: true`. Add the
missing source files to the asset library before an apply can fill them.

Safety rules:

- Without `--asset-root`, the checked-in `manifest.json` and its `logo-circle`
  - `shop-page-banner` files are the asset source.
- With `--asset-root`, only exact PNG pairs from `Brand Logo 1_1` + `Cover`
  are eligible. Unpaired files are reported, and every SHA-256 is rechecked
  immediately before upload so a source cannot drift after planning.
- The approved Lazada offer `6a5ee0caa19f58525d294a2d` is protected.
- Generic assets win over qualified variants (`shein` before `shein_global`,
  `taobao` before `taobao_deeplinkable`). True ties are reported, never guessed.
- One matched core-brand asset is applied to all live regional variants.
- Unmatched brands remain unchanged.
- Every offer is re-read immediately before upload; catalog/media drift stops
  the run.
- Apply is sequential and stops on the first archive, upload, or verification
  failure. Resume uses the append-only run journal.
- Verification re-reads `GET /offer`. `logo_desktop` and `banner` must be
  HTTPS URLs that are not Google Drive links or bare Drive ids, `logo`,
  `logo_mobile` and `logo_circle` must equal the square `logo_desktop`, and
  `banner_mobile` must equal `banner`. The API has already blanked any image
  that is not on a trusted GoGo media origin, so an untrusted host fails
  this check.
- Direct full apply is rejected. A five-offer canary and one targeted rollback
  rehearsal must be journaled before resume unlocks the remaining offers.
