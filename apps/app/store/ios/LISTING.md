# App Store listing — GoGoCash (`co.gogocash.app`)

Phone-only (`supportsTablet: false` in `app.config.js`). Reuse Play phone
screenshots from `apps/app/store/play/screenshot-*.png` (1080×1920) after
founder review; recapture on production catalog before final submit. Do **not**
upload tablet sets for this binary.

## en-US

**Name (≤30):** GoGoCash: Cashback Shopping

27 characters. This is the App Store **name**, not the subtitle — App
Updates (the iOS “App Updates” list) shows **name only**, which is why
Plasma One wraps as “Plasma One: / Stablecoin Card”. The home-screen
icon label stays **GoGoCash** (`app.config.js` `name` / CFBundleDisplayName).
Do not put this string in the binary display name.

**Subtitle (≤30):** Cashback on Shop & Travel

**Full display (name + subtitle):** GoGoCash: Cashback Shopping · Cashback on Shop & Travel

**Promotional text (≤170, optional):**
Real cashback at Shopee, Lazada & 100s of brands. Paste a link, shop as usual,
withdraw to PromptPay or bank.

**Description:**

GoGoCash pays you back for shopping you already do. Copy a product link,
paste it in GoGoCash, and shop as usual — the cashback lands in your wallet.

HOW IT WORKS
1. Copy a product or shop link from your favorite store
2. Paste it in GoGoCash and tap "Paste and Go"
3. Shop & earn — cashback tracks automatically

WHY GOGOCASH
• Real cashback at Shopee, Lazada, TikTok Shop, Traveloka, Klook and hundreds
  more brands
• GoGoLink: turn any product link into a cashback link in one paste
• Withdraw to PromptPay or your bank account
• GoGoQuest: seasonal quests and leaderboards with bonus prizes
• Save favorite brands and never miss a rate boost
• English + ไทย

Download GoGoCash and stop leaving money on the table.

**Keywords (≤100 chars, comma-separated):**
cashback,rewards,shopee,lazada,shopping,promptpay,deals,thailand,travel

**Support URL:** https://gogocash.co  
**Marketing URL (optional):** https://gogocash.co  
**Privacy Policy URL:** https://gogocash.co/privacy-notice

## th-TH

**ชื่อ (≤30):** GoGoCash: แคชแบ็กช้อปปิ้ง

25 characters. Same rule as en-US: this is the store **name**. Home
screen stays GoGoCash.

**คำบรรยายย่อย (≤30):** แคชแบ็กทุกการช้อปและท่องเที่ยว

**คำอธิบาย:** ใช้ข้อความไทยจาก `apps/app/store/play/LISTING.md` (th-TH) เป็นฐาน
แล้วปรับความยาวให้ตรงลิมิต App Store

## Console quick-fill

- Category: Shopping / Lifestyle
- Price: Free
- Apple Sign-In: not offered in v1 (hidden)
- In-App Purchases: none in this binary (GoGoPass off)

### Name change (App Updates two-line title)

App Store Connect → the **next version** → iOS App Version → **Name**
(en-US / th-TH). Subtitle stays on the product page; it does **not** show
in App Updates. A live name change needs that version submitted — not an
OTA, not a binary display-name change. Never `eas submit --latest`.
