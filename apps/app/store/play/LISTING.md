# Play Store listing — GoGoCash (co.gogocash.app)

Assets in this folder are console-ready (specs verified):
- `icon-512.png` — 512×512 app icon
- `feature-graphic-1024x500.png` — feature graphic
- `screenshot-1..5-*.png` — 1080×1920 (9:16) phone screenshots, captured from a
  real device on staging (status bar removed). Recapture on production data
  before the production-track release if the catalog differs.
- `tablet-7in/` (1620×2880) and `tablet-10in/` (2034×3616) — 9:16 tablet
  screenshots captured against staging at the app's real Tablet breakpoint
  (768–1023px CSS width; see mobileShellLayout in webDesignParity.ts) via
  Playwright, so they show the actual tablet layout, not a stretched phone
  view. Same three screens as the phone set (Home, Shopee brand detail,
  Favorite Brands). Recapture on production data before the production-track
  release.

## en-US

**App name / title (≤30):** GoGoCash: Cashback Shopping

27 characters. Play title is 30 max (same as iOS). This is the store
**name**, not the short description — listing cards and updates show
the title. The launcher icon label stays **GoGoCash** (`app.config.js`
`name` / `android:label`). Do not put this string in the binary display
name.

**Short description / title line (≤80):**
Cashback on Shop & Travel

**Full display (name + short description):** GoGoCash: Cashback Shopping · Cashback on Shop & Travel

**Full description (≤4000):**

GoGoCash pays you back for shopping you already do. Copy a product link,
paste it in GoGoCash, and shop as usual — the cashback lands in your wallet.

★ HOW IT WORKS
1. Copy a product or shop link from your favorite store
2. Paste it in GoGoCash and tap "Paste and Go"
3. Shop & earn — cashback tracks automatically

★ WHY GOGOCASH
• Real cashback at Shopee, Lazada, TikTok Shop, Traveloka, Klook and hundreds
  more brands
• GoGoLink: turn any product link into a cashback link in one paste
• Withdraw to PromptPay or your bank account
• GoGoQuest: seasonal quests and leaderboards with bonus prizes
• Save favorite brands and never miss a rate boost
• English + ไทย

Download GoGoCash and stop leaving money on the table.

## th-TH

**ชื่อแอป (≤30):** GoGoCash: แคชแบ็กช้อปปิ้ง

25 characters. Same rule as en-US: store title only. Launcher stays
GoGoCash.

**คำอธิบายสั้น / บรรทัดใต้ชื่อ (≤80):**
แคชแบ็กทุกการช้อปและท่องเที่ยว

**คำอธิบายเต็ม:**

GoGoCash คืนเงินให้คุณจากการช้อปปิ้งที่ทำอยู่แล้ว แค่คัดลอกลิงก์สินค้า
วางใน GoGoCash แล้วช้อปตามปกติ — เงินคืนเข้ากระเป๋าอัตโนมัติ

★ วิธีใช้งาน
1. คัดลอกลิงก์สินค้า/ร้านค้าจากร้านโปรดของคุณ
2. วางใน GoGoCash แล้วกด "วางแล้วไป"
3. ช้อปแล้วรับเงินคืน — ระบบติดตามให้อัตโนมัติ

★ ทำไมต้อง GoGoCash
• เงินคืนจริงจาก Shopee, Lazada, TikTok Shop, Traveloka, Klook และอีกหลายร้อยแบรนด์
• GoGoLink: เปลี่ยนลิงก์สินค้าเป็นลิงก์เงินคืนในคลิกเดียว
• ถอนเงินเข้าพร้อมเพย์หรือบัญชีธนาคาร
• GoGoQuest: ภารกิจและกระดานผู้นำ พร้อมรางวัลโบนัส
• บันทึกแบรนด์โปรด ไม่พลาดช่วงเรทเงินคืนสูง

## Console fields quick-fill

- Category: **Shopping** · Free · Contains no ads
- Tags: cashback, rewards, shopping, travel
- Contact email: support@gogocash.co (confirm), website: https://gogocash.co
- Privacy policy: https://gogocash.co/privacy-notice (verify it resolves!)

### Title change (listing card two-line name)

Play Console → Grow → Store presence → Main store listing → **App name**.
en-US: `GoGoCash: Cashback Shopping`. th-TH: `GoGoCash: แคชแบ็กช้อปปิ้ง`.
This is listing metadata — no new AAB required. Do not change
`app.config.js` `name`. Do not `eas submit --latest`.
