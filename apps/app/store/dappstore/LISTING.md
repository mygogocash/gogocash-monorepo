# Solana dApp Store listing: GoGoCash (`co.gogocash.app`)

Listing kit for plan step B4 (issue #2998, epic #2974): GoGoCash v1 on the
Solana dApp Store with the Solana feature off. The founder enters everything
here in the Publisher Portal (`PORTAL-CHECKLIST.md`). Agents never upload
listing assets or submit releases (Gate 2).

The copy describes GoGoCash as a cashback app. It must not advertise USDC,
crypto or token payouts until counsel has answered and the publisher policy's
financial-services documentation is in place. `listing.test.mjs` enforces that
for every field below, the release notes in `REVIEW-NOTES.md`, the text in
the SVG sources and every file name in this folder.

## Assets

| Portal slot | File | Size | Source |
| --- | --- | --- | --- |
| App icon | `icon-512.png` | 512×512, RGB | Byte-identical copy of `store/play/icon-512.png`, the 512 px render of the shipped `assets/icon.png` |
| Banner graphic | `banner-1200x600.png` | 1200×600, RGB | Rendered from `src/banner-1200x600.svg` |
| Feature graphic | `feature-graphic-1200x1200.png` | 1200×1200, RGB | Rendered from `src/feature-graphic-1200x1200.svg` |
| Screenshot 1 | `screenshot-1-topbrands.png` | 1080×1920, RGB | Copy of `store/play/screenshot-2-topbrands.png` |
| Screenshot 2 | `screenshot-2-shop.png` | 1080×1920, RGB | Copy of `store/play/screenshot-3-shop.png` |
| Screenshot 3 | `screenshot-3-favorites.png` | 1080×1920, RGB | Copy of `store/play/screenshot-4-favorites.png` |
| Screenshot 4 | `screenshot-4-quest.png` | 1080×1920, RGB | Copy of `store/play/screenshot-5-quest.png` |

Sizes follow the dApp publishing spec (icon 512×512, banner 1200×600, feature
graphic 1200×1200, screenshots 1080×1920 in `publishing-spec/SPEC.md` of
`solana-mobile/dapp-publishing`) and issue #2998 (at least 4 portrait
screenshots, 1080 px or more).

- **Graphics.** The banner and feature graphic use the icon that ships in the
  binary, DM Sans and the brand greens, plus one line of product copy. They
  carry no partner marks, rates, coins, tokens or payout claims. A new logo
  (`gogocash-logo-design`) appears here only after its build is live.
  Re-render with `node apps/app/store/dappstore/src/render-graphics.mjs`.
- **Screenshots.** These are the Play listing's phone captures, taken on a
  real device against staging (`store/play/LISTING.md`). They show no Solana
  UI and no personal data: the avatar is the bundled default
  `assets/profile-avatar.png`.
- **Left out on purpose:**
  - `store/play/screenshot-1-home.png` was captured under the launch overlay,
    so Home is washed out behind the logo.
  - `store/play/marketing-*.png` have transparent corners. `marketing-1` and
    `marketing-3` also show a coin with a Bitcoin-style symbol behind the
    GoGoQuest trophy, and `marketing-1` and `marketing-2` show partial member
    names and a balance.
  - `store/play/tablet-*` show the tablet layout, and the 7" Home shot has the
    same Bitcoin-style coin in its GoGoQuest banner.
- **Refresh before upload (founder, all four, unconditional):** the
  store-screenshots skill requires rates true for the market on the capture
  date and bans unverified cashback claims. None of these shots meets that
  today.
  - `screenshot-1-topbrands.png` shows dated partner promos: a Traveloka
    "Upsize เงินคืน" banner for "1 - 15 มิ.ย. 69" (1-15 June 2026, expired) and
    a TikTok Shop "8.8%" campaign banner. Its brand rates are staging values.
  - `screenshot-2-shop.png` shows the staging Shopee rate and a broken
    "Cashback starting from 0% up to 0%" row.
  - `screenshot-3-favorites.png` lists King Power, KTC, Photobook and Banggood
    at "0%".
  - `screenshot-4-quest.png` shows a GoGoQuest campaign that ended on
    31 March 2026, with its prize pool.
  - Recapture all four on production data, scrolled or timed so that no dated
    campaign banner, expired prize pool, 0% rate or "0% up to 0%" row shows.
    Otherwise pick other captures that meet the same rule. Keep them
    1080×1920 RGB, numbered 1..N, with no Solana UI and no personal data, and
    re-run `listing.test.mjs`.

## Limits and counting

| Field | Limit | Source |
| --- | --- | --- |
| App name | 32 | `name.maxLength` in the dApp publishing release schema, and issue #2998 |
| Short description | 30 | Issue #2998 (the release schema allows 50; the stricter limit wins) |
| Long description | 4000 | House limit, same as Play; the release schema sets none |
| Release notes (`REVIEW-NOTES.md`) | 500 | House limit; the release schema sets none |

- **Counting.** Counts are Unicode code points: Thai vowel and tone marks count
  as characters. That is never lower than what a grapheme counter shows.
- **Pasting.** Paste each block as-is. Every paragraph is one line, and blank
  lines separate paragraphs.
- **Drift.** `listing.test.mjs` recounts every block and fails when a stated
  count or limit drifts.

## Shared fields

- **Category:** Shopping. If the Portal has no Shopping category, use the
  closest lifestyle category.
- **Price:** free. **In-app purchases:** none on this build (GoGoPass is off).
- **Ads:** declare "contains ads": the APK carries the same AdMob
  rewarded-video SDK as the Play build (as in `store/play/DECLARATIONS.md`).
  Rewarded ads are switched off on this build: `production-dappstore`
  inherits `EXPO_PUBLIC_ENABLE_REWARDED_ADS=0` from `production`.
- **Google Store package:** `co.gogocash.app` (the Play listing's package).
- **Languages in the APK:** en, th and vi resources (`withAndroidLocaleFilters`).
  The listing ships en-US and th, matching Play.
- **Legal URLs:** the privacy URL is the one the Play listing and
  `store/play/DATA_SAFETY.md` use. On 2026-10-03 it returned HTTP 200 with the
  title "Privacy Notice | GoGoCash", and the terms URL returned HTTP 200 with
  "Terms of Service | GoGoCash".
- **Copyright line:** the repo doesn't record the registered legal entity. If
  the Portal asks for one, replace "GoGoCash" with the entity name.
- **Support e-mail:** the Play listing's contact e-mail, also the address the
  account-deletion page gives. Play marks it "(confirm)", so confirm the inbox
  is monitored.

Website:

<!-- field: global website -->
```text
https://gogocash.co
```

Privacy policy URL:

<!-- field: global privacy_policy_url -->
```text
https://gogocash.co/privacy-notice
```

Licence URL (terms of service):

<!-- field: global license_url -->
```text
https://gogocash.co/terms-of-service
```

Copyright URL:

<!-- field: global copyright_url -->
```text
https://gogocash.co/terms-of-service
```

Copyright line:

<!-- field: global copyright -->
```text
© 2026 GoGoCash. All rights reserved.
```

Support e-mail:

<!-- field: global support_email -->
```text
support@gogocash.co
```

## en-US

### App name

<!-- field: en-US name max=32 -->
```text
GoGoCash: Cashback Shopping
```

Characters: 27 / 32

### Short description

<!-- field: en-US short_description max=30 -->
```text
Cashback on Shop & Travel
```

Characters: 25 / 30

### Long description

<!-- field: en-US long_description max=4000 -->
```text
GoGoCash pays you back for shopping you already do. Copy a product link, paste it in GoGoCash and shop as usual. Your cashback is tracked automatically and shows up in your GoGoCash account.

★ HOW IT WORKS
1. Copy a product or shop link from your favorite store
2. Paste it in GoGoCash and tap "Paste and Go"
3. Shop as usual and earn: cashback tracks automatically

★ WHY GOGOCASH
• Cashback at Shopee, Lazada, TikTok Shop, Traveloka, Klook and hundreds more brands
• GoGoLink: turn any product link into a cashback link in one paste
• Withdraw your cashback to PromptPay or your bank account
• GoGoQuest: seasonal quests and leaderboards with bonus prizes
• Save favorite brands and never miss a rate boost
• English + ไทย

Cashback rates, tracking windows and eligibility are set by each merchant and can change.

Download GoGoCash and stop leaving money on the table.
```

Characters: 872 / 4000

## th

### ชื่อแอป

<!-- field: th name max=32 -->
```text
GoGoCash: แคชแบ็กช้อปปิ้ง
```

Characters: 25 / 32

### คำอธิบายสั้น

Exactly at the limit, matching the Play and App Store Thai line. If the
Portal counts it as over, use `เงินคืนทุกการช้อปและเที่ยว` (26).

<!-- field: th short_description max=30 -->
```text
แคชแบ็กทุกการช้อปและท่องเที่ยว
```

Characters: 30 / 30

### คำอธิบายเต็ม

<!-- field: th long_description max=4000 -->
```text
GoGoCash คืนเงินให้คุณจากการช้อปปิ้งที่ทำอยู่แล้ว แค่คัดลอกลิงก์สินค้า วางใน GoGoCash แล้วช้อปตามปกติ ระบบติดตามเงินคืนให้อัตโนมัติและแสดงในบัญชี GoGoCash ของคุณ

★ วิธีใช้งาน
1. คัดลอกลิงก์สินค้าหรือร้านค้าจากร้านโปรดของคุณ
2. วางใน GoGoCash แล้วกด "วางแล้วไป"
3. ช้อปตามปกติแล้วรับเงินคืน ระบบติดตามให้อัตโนมัติ

★ ทำไมต้อง GoGoCash
• เงินคืนจาก Shopee, Lazada, TikTok Shop, Traveloka, Klook และอีกหลายร้อยแบรนด์
• GoGoLink: เปลี่ยนลิงก์สินค้าเป็นลิงก์เงินคืนได้ในการวางครั้งเดียว
• ถอนเงินคืนเข้าพร้อมเพย์หรือบัญชีธนาคาร
• GoGoQuest: ภารกิจตามฤดูกาลและกระดานผู้นำ พร้อมรางวัลโบนัส
• บันทึกแบรนด์โปรด ไม่พลาดช่วงเรทเงินคืนสูง
• รองรับภาษาอังกฤษและภาษาไทย

อัตราเงินคืน ระยะเวลาการติดตาม และเงื่อนไข เป็นไปตามที่แต่ละร้านค้ากำหนดและอาจเปลี่ยนแปลงได้

ดาวน์โหลด GoGoCash แล้วรับเงินคืนจากทุกการช้อป
```

Characters: 798 / 4000
