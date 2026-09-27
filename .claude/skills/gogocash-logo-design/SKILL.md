---
name: gogocash-logo-design
description: >
  Upgrade or change the GoGoCash GO logo and app icon in the appicons.store
  soft-3D style without losing recognition or shipping a wrong size. Covers
  the adaptive/themed icon, splash, favicons, the in-app tile and the Play store
  icon. Use when redesigning the logo, making the icon premium/3D/glossy/mascot,
  or editing assets/icon.png, adaptive-icon*, splash.png, nav/logo.png,
  favicon.ico, apple-touch-icon, android-chrome-* or store/play/icon-512.png.
---

# GoGoCash logo and app icon

Style source: 73 appicons.store icons, measured. Detail and legal line are in
[references/appicons-store-style.md](references/appicons-store-style.md).

## Brand invariants

- **The mark is the italic heavy GO.** The vector master is
  [assets/go-mark.svg](assets/go-mark.svg) (`id="go-mark"`, 650×350). It was
  traced from `adaptive-icon.png` (IoU 0.998).
  - Every raster in the repo cuts the O flat at x=577. The master restores it
    with the fitted ellipse (rms 0.29).
  - Ship the full O. Only bleed the mark off an edge when that is plainly on
    purpose.
- **Colour is white on brand green.**
  - Tokens live in `packages/brand-shell/src/tokens.ts`: primary `#00CC99`,
    primaryDark `#00AA80`, primarySoft `#D8F8EF`, accent `#005D46`.
  - `site.webmanifest`, `public/index.html` and the email theme still use
    `#00B14F`. Align them only with a founder call.
- **It must read as GO** at 29 px, in grayscale and on light and dark
  wallpapers. The QA sheet checks all three.

## Style rules (appicons.store, measured)

1. **One hero, no words.** GO is the hero; never add a wordmark or tagline.
2. **Hero width is 66–79% of the tile** (catalog median 70%). The masters use
   74%, because GO is wide.
3. **Tile:** a saturated same-hue gradient. It is lighter at the top-left
   (`#26E6B0`), `#00CC99` in the middle and deeper at the bottom-right
   (`#00A386`), with a soft glow and a slight edge vignette.
4. **Light from the top-left:**
   - a crisp silhouette;
   - a face gradient from white down to a mint tint;
   - a mint extruded side about 16 px deep at 1024;
   - a soft shade inside the bottom edge;
   - a green-tinted contact shadow, never grey.
5. **No outlines, glass, iridescence or rainbow.** They fight the brand green.
6. **Faces only in the mascot direction.** Two pill eyes at most.
7. **Deliver a full-bleed square.** The OS applies the ~22.37% mask, so never
   bake corners into store or OS icons.

## Directions

| | Direction | Change | Risk |
| --- | --- | --- | --- |
| **A** | **Jelly GO** (`assets/masters/`, default) | Same GO with the full O, soft-3D white on a lit green tile | Low: equity kept |
| B | GoGo coin | GO embossed on a glossy coin, as a cashback cue | Medium: generic in the category |
| C | GoGo buddy (`assets/concepts/icon-buddy.svg`) | The O's counter becomes a face with two pill eyes | High: a new brand character |

Replacing the shipped mark, or adopting B or C, is a **founder decision
(Gate 1)**. Show the QA sheet and a side-by-side of current vs. new first.

## Loop

1. **Edit the masters** in `assets/masters/*.svg`.
   - Keep `<!-- @go-mark -->` in `<defs>` and `<use href="#go-mark">`.
   - Figma export is fine: paste its layers around the `<use>`.
   - Never draw the letters by hand; they come from the master.
2. **Dry-run the render** with the QA sheet. Nothing in the repo changes:

   ```bash
   npm ci   # once per fresh sc worktree: Playwright comes from the root devDependency
   node .claude/skills/gogocash-logo-design/scripts/render-icons.mjs --qa [--out DIR]
   ```

   - The output goes to a fresh temp dir per run. `--out` is refused inside
     the repo.
   - `--only native,web` renders part of the set, but the QA sheet needs
     native, inapp and web.

   The script fails when:
   - a size is wrong;
   - an RGB target has any transparency;
   - the GO mark covers under 3% of a render, meaning it is missing;
   - a solid adaptive pixel falls outside the 66 dp safe circle (r 313 px);
   - a monochrome pixel isn't white.

   `qa-sheet.png` in the out dir shows the iOS ladder (180 → 29 px) on light
   and dark wallpapers, Android circle, squircle and rounded masks with the
   safe zones, the themed icon, 16/32 favicons, grayscale and the in-app tile.
3. **Write:** add `--write` to overwrite the committed files. It writes only
   when every check passes. Then run the pinned tests below and
   `git diff --stat`.

## What the script writes

| Group | File | From | Size / format |
| --- | --- | --- | --- |
| native | `apps/app/assets/icon.png` | icon.svg | 1024, RGB (iOS and Expo) |
| native | `apps/app/assets/adaptive-icon.png` / `-bg.png` | adaptive-foreground / -background | 1024, RGBA / RGB |
| native | `apps/app/assets/adaptive-icon-monochrome.png` (new) | monochrome.svg | 1024, white on transparent |
| native | `apps/app/assets/splash.png` | splash.svg | 512, mark only on transparent |
| inapp | `apps/app/assets/nav/logo.png` | logo-tile.svg | 512, squircle |
| inapp | `apps/app/assets/favorite-hero-logo.png` | logo-tile.svg | 240 |
| email (opt-in, `--only email`) | `apps/api/assets/email/gogocash-logo.png` | logo-tile.svg | 512, see "Email logo" |
| web | `apps/app/public/favicon.ico` + `favicon-16x16/32x32.png` | favicon.svg (flat) | ICO 16/32/48 |
| web | `apps/app/public/apple-touch-icon.png` (RGB), `android-chrome-192/512` | icon.svg | 180 / 192 / 512 |
| store | `apps/app/store/play/icon-512.png` | icon.svg | 512, RGB (uploaded in Play Console) |

Notes on these files:

- **The splash** becomes a mark on a transparent background. That fixes the
  tile-on-ground seam noted in `app.config.js`.
  - It is drawn at `imageWidth`, which is unset here, so the default 100 dp
    applies. The plugin resamples the source to `imageWidth` × density (400 px
    at xxxhdpi).
  - The old 240 px source was being upscaled. 512 is sharp and changes no
    layout.
- **`favorite-hero-logo.png`** used to be a copy of the splash. It now renders
  from the tile, so it stays visible on light cards.

Still by hand, because the logo is baked into the art:

- `auth-login-hero.png`;
- `golink-banner-illustration.png`;
- `home-banner.png`;
- `public/home/og-overview.{webp,png}`;
- `store/play/feature-graphic-1024x500.png`;
- store screenshots (`gogocash-store-screenshots`).

The admin uses its own black-and-white `go-bw*.png` and is out of scope.

## After `--write`

- **Monochrome:** add
  `monochromeImage: "./assets/adaptive-icon-monochrome.png"` under
  `android.adaptiveIcon` in `apps/app/app.config.js`.
- **Email logo** (the `email` group, opt-in). Emails load `EMAIL_LOGO_URL`,
  which is published `immutable` for one year. Changing the bytes under the old
  key never reaches inboxes. Order:
  1. New key in `EMAIL_LOGO_OBJECT_KEY` (`apps/api/src/email/logo-asset.ts`)
     and `scripts/publish-email-assets.mjs`, kept equal by
     `logo-asset.spec.ts`.
  2. Publish it with `scripts/publish-email-assets.mjs`. That is an R2
     production write: Gate 2.
  3. Confirm the new URL returns 200.
  4. Only then switch `EMAIL_LOGO_URL` in all of:
     - the fallback in `apps/api/src/config/env.config.ts`;
     - `.env.railway.production.example`, pinned by
       `scripts/railway-apply-secrets.test.mjs`;
     - `apps/api/.env.example`;
     - `docs/railway-env-matrix.md`;
     - the Railway variables themselves (production: Gate 2).

  Switching first shows a broken image, the GH #1157 bug.
- **Tests that pin these files:**
  - `apps/app/src/__tests__/web-metadata-parity.test.ts` (sizes, ICO, links);
  - `apps/api/src/email/logo-asset.spec.ts`;
  - `scripts/store-release-agent-preflight.mjs` (Play icon 512);
  - `scripts/image-asset-magic-bytes.test.mjs`.

## Ship

- **Icon, adaptive, monochrome and splash are native.** They ship only in a new
  EAS build, never OTA (`gogocash-ota-vs-native`, `gogocash-eas-release`).
  - The iOS App Store icon comes from the binary.
  - The Play listing icon is a separate upload.
- **Web icons** ship with the web deploy (`gogocash-promote`).
- **Commit, push, store upload and PR** need Gate 2.

## Never

- **Never copy, trace, recolour or img2img an appicons.store icon.** Each is a
  paid, non-exclusive product (US$150–250, exclusivity +US$500). Learn the
  rules and draw our own.
- **Never ship an alpha channel or baked rounded corners** in `icon.png` or the
  store icons.
- **Never ship a transparent iOS icon.**
- **Never let detail thinner than 2 px at 48 px carry meaning.**
- **Never replace the mark silently.** Gate 1 comes first. Keep the old files
  in git history for rollback, so a revert is one commit plus one build.
