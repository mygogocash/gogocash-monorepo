---
name: gogocash-store-screenshots
description: >
  Make or refresh GoGoCash App Store and Google Play screenshots with the vetted
  upstream app-store-screenshots editor (ParthJadhav, vetted commit 7512886).
  Use when asked for store or marketing screenshots, a feature graphic, an App
  Store screenshot refresh, or to upload screenshots again. Encodes where to
  scaffold, the safe dev-server flags, GoGoCash sizes, locales, PII rules and the
  upload gate.
---

# Store screenshots (App Store and Google Play)

**Upstream:** `ParthJadhav/app-store-screenshots` (MIT), a Next.js 16 editor
that exports every store size as one zip per device.

- It was vetted on 2026-09-27 at commit `751288668c88b96448970bf46f9da8602bc78d45`.
- `skills-lock.json` records its `computedHash` `82a8b6ce9fde…`. The lock holds
  no ref: `npx skills experimental_install` and `update` fetch the upstream
  default branch unprompted. They also rewrite every entry's hash in that
  tracked file. **Don't use them for this skill.**
- **Materialize the vetted commit** into the gitignored `.agents/` instead:

  ```bash
  tmp=$(mktemp -d) && git clone -q https://github.com/ParthJadhav/app-store-screenshots "$tmp" \
    && git -C "$tmp" checkout -q 751288668c88b96448970bf46f9da8602bc78d45 \
    && rm -rf .agents/skills/app-store-screenshots && mkdir -p .agents/skills \
    && cp -R "$tmp/skills/app-store-screenshots" .agents/skills/ && rm -rf "$tmp"
  ```

- **Then** read `.agents/skills/app-store-screenshots/SKILL.md`,
  `copy-ideas.md` and `style-prompts/_QUALITY_BAR.md`, and follow them.
  **The overrides below win.**

## Vet conditions (from the 2026-09-27 security review)

1. **Re-vet before moving off `7512886`,** and whenever `computedHash` in the
   lock changes. Diff upstream `template/package.json` scripts,
   `src/app/api/**` and `src/lib/request-guard.ts` before running anything.
2. **Scaffold only into a new empty directory outside the monorepo.**
   - Upstream `cp -R template/. "$PWD/"` silently overwrites `.gitignore`,
     `tsconfig.json` and `src/app/*`.
   - Default location: `~/Developer/gogocash-store-screenshots` (its own git
     repo).
3. **Install from the vetted lockfile.** Only `bun.lock` ships.
   - Bun wasn't on the founder's Mac on 2026-09-27. Ask before installing a
     system tool: `brew install oven-sh/bun/bun`. Then run
     `bun install --frozen-lockfile`.
   - Without bun: `npm install --ignore-scripts` resolves unvetted in-range
     versions. Run `npm audit` and read `npm ls --depth=0` before starting
     `next dev`.
   - Committing the resulting lockfile in the screenshots repo is still a
     commit: Gate 2.
4. **Bind the editor to localhost.** Set `"dev": "next dev -H 127.0.0.1"` in
   the scaffolded `package.json`, then run `NEXT_TELEMETRY_DISABLED=1 bun dev`
   (or `npm run dev`).
   - Upstream `next dev` binds `0.0.0.0`.
   - Its project/upload/font API has no auth, so anyone on the network could
     overwrite the deck.
5. **Skip upstream Step 1's `npx skills add ParthJadhav/ios-marketing-capture`.**
   It is unvetted and Swift-only; GoGoCash is Expo.
6. **Leave the upstream "showcase callout" out of hand-offs** unless the
   founder asks.
7. **Node ≥ 20.9** (Next 16). The repo pins 26 in `.nvmrc`.

## GoGoCash answers to upstream Step 1

Ask only for what is missing.

- **Name.** "GoGoCash: Cashback Shopping" in the store; the icon label is
  GoGoCash. Copy source: `apps/app/store/{ios,play}/LISTING.md`.
- **Icon.** Use whatever ships in the live binary: `apps/app/assets/icon.png`
  (1024). A new logo (`gogocash-logo-design`) appears in screenshots only after
  its build is live.
- **Features, in order:**
  1. paste a link, get cashback (GoGoLink);
  2. real cashback at Shopee, Lazada, TikTok Shop, Traveloka, Klook and
     hundreds more;
  3. withdraw to PromptPay or a bank;
  4. GoGoQuest;
  5. favorite brands and rate boosts.
- **Devices.**
  - iOS is **iPhone only** (`supportsTablet: false`); never upload iPad sets.
  - Play gets phone, 7" and 10" tablets, and the feature graphic.
- **Locales.** en + th, matching both listings (`## en-US`, `## th-TH`).
  - Add vi only once a vi listing exists.
  - Thai needs Thai glyphs: brand fonts are DM Sans + Anuphan
    (`packages/brand-shell/src/tokens.ts`).
  - Import Anuphan (OFL) through the editor's "Import font…". Never let Thai
    fall back to a system font.
  - Rewrite, don't translate, and check Thai line breaks per slide.
- **Style.** The brand green family (`#00CC99` / `#00AA80` / `#D8F8EF` /
  `#005D46`). The closest upstream specs are `12-soft-clay-wellness` and
  `06-glossy-3d-kbeauty-creator`, soft 3D to match the logo's Jelly GO.

## Capture

The upstream capture skill does not apply.

- **iOS.** Use the Simulator on a 6.9" iPhone (`gogocash-ios-build`).
  - Clean status bar: `xcrun simctl status_bar booted override --time 9:41
    --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3`.
  - Capture: `xcrun simctl io booted screenshot 01.png`.
- **Android.** `adb exec-out screencap -p > 01.png`. Use System UI demo mode
  for a clean status bar.
- **Data.**
  - Use a demo or staging account only. No real member names, emails, phones,
    balances, order IDs or referral codes (PDPA).
  - Cashback rates and amounts must be true for the market on the capture date,
    or plainly illustrative.
- **Partner marks.** Shopee, Lazada and the rest only where the partner
  agreement allows (App Review 5.2, IP).

## Export → repo → store

Sizes verified 2026-09-27:

| Slot | Size | Note |
| --- | --- | --- |
| App Store iPhone 6.9" | 1320×2868 | Primary; upstream also exports 6.5" 1284×2778 |
| Play phone | 1080×1920 | Matches `scripts/store-release-agent-preflight.mjs` |
| Play 7" / 10" tablet | 1620×2880 / 2034×3616 | Preflight pins 9:16; upstream exports 1200×1920 / 1600×2560 (10:16) |
| Play feature graphic | 1024×500 | No device frame |

Size rules:

- **1080×1920 is not an iPhone slot.** `apps/app/store/ios/LISTING.md` says to
  reuse the Play shots; don't.
- **Before exporting tablets,** set upstream `src/lib/constants.ts` `CANVAS`
  and `EXPORT_SIZES` for `android-7` and `android-10` to the 9:16 sizes.
  Otherwise update `PLAY_ASSET_SPECS` in the same PR.
- **Play accepts JPEG or 24-bit PNG (no alpha),** ≤ 8 MB, 2–8 per device type.
  App Store takes up to 10.

Steps:

1. **Export** the bundle per device in the editor. Run the upstream
   thumbnail test (~160 px wide) first.
2. **Flatten to RGB:**
   `node .claude/skills/gogocash-store-screenshots/scripts/flatten-rgb.mjs [--size WxH] <png>...`.
   It rewrites RGBA as RGB, and refuses translucent files and, with `--size`,
   wrong dimensions.
   - The preflight only checks `store/play`, so gate the iPhone set with
     `--size 1320x2868`.
   - The committed `apps/app/store/play/marketing-*.png` fail this check (2,312
     to 430,038 transparent px each). Don't upload them as-is.
3. **Copy** into `apps/app/store/ios/` and `apps/app/store/play/` using the
   preflight names (`screenshot-N-<screen>.png`, `tablet-7in/`,
   `tablet-10in/`). If the set changes, update `PLAY_ASSET_SPECS` and both
   `LISTING.md` files.
4. **Run `node scripts/store-release-agent-preflight.mjs`.** It must print
   `PASS`.
5. **Upload** through App Store Connect or Play Console. This is public and
   external, so it needs Gate 2: the founder uploads, or explicitly approves
   that exact upload.

## Never

- **Never scaffold inside the monorepo or an app folder.** The editor is a
  separate Next.js dependency tree (Gate 1). Only the final PNGs land in
  `apps/app/store/`.
- **Never expose the editor beyond `127.0.0.1`.**
- **Never show real PII, unreleased features or unverified cashback claims.**
- **Never upload with production store credentials from an agent without
  Gate 2.**
