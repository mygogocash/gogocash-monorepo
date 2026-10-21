import { privacyNoticeMarkdown as basePrivacyNoticeMarkdown } from "./privacyNoticeMarkdown";

const MYCASHBACK_DISCLOSURE_EN = `### 10.6 Legacy MyCashBack linked accounts

From 2 August 2026, we no longer collect personal data for new MyCashBack registrations or new MyCashBack account-linking requests through the Service.

If you linked a MyCashBack account before that date, we may retain and process limited linked-account data to show linked status, support withdrawals or linked features, handle support requests or disputes, prevent fraud, and meet accounting or legal obligations.`;

const MYCASHBACK_DISCLOSURE_TH = `### 10.6 บัญชี MyCashBack ที่เชื่อมต่อไว้เดิม

ตั้งแต่วันที่ 2 สิงหาคม 2569 เป็นต้นไป เราจะไม่เก็บรวบรวมข้อมูลส่วนบุคคลเพื่อการลงทะเบียนผู้ใช้งาน MyCashBack รายใหม่ หรือคำขอเชื่อมต่อบัญชี MyCashBack รายใหม่ผ่านบริการ

หากท่านได้เชื่อมต่อบัญชี MyCashBack ก่อนวันดังกล่าว เราอาจเก็บรักษาและประมวลผลข้อมูลบัญชีที่เชื่อมต่อในขอบเขตจำกัด เพื่อแสดงสถานะการเชื่อมต่อ สนับสนุนการถอนเงินหรือฟีเจอร์ที่เกี่ยวข้อง จัดการคำขอรับการสนับสนุนหรือข้อพิพาท ป้องกันการฉ้อโกง และปฏิบัติตามหน้าที่ทางบัญชีหรือกฎหมาย`;

const REWARDED_ADS_DISCLOSURE_EN = `### 4.7 Rewarded advertisements (optional)

If you choose to watch a rewarded ad (Daily Bonus), we and our advertising processor Google AdMob may process:

- Your mobile advertising identifier
- Approximate IP address
- Device model and ad-request context needed to serve the ad and prevent fraud

This processing starts when you tap Watch, not when you open the app. On iOS we ask for App Tracking Transparency at that moment. If you refuse tracking, a non-personalised ad may still be shown. Rewarded-ad coins are not withdrawable Cashback.`;

const REWARDED_ADS_DISCLOSURE_TH = `### 4.7 โฆษณาแบบให้รางวัล (ทางเลือก)

หากท่านเลือกดูโฆษณาแบบให้รางวัล (Daily Bonus) เราและผู้ประมวลผลโฆษณา Google AdMob อาจประมวลผล:

- รหัสโฆษณาบนมือถือของท่าน
- หมายเลข IP โดยประมาณ
- รุ่นอุปกรณ์และบริบทคำขอโฆษณาที่จำเป็นต่อการแสดงโฆษณาและการป้องกันการฉ้อโกง

การประมวลผลนี้เริ่มเมื่อท่านแตะ Watch ไม่ใช่เมื่อเปิดแอปพลิเคชัน บน iOS เราจะขอความยินยอม App Tracking Transparency ในขณะนั้น หากท่านปฏิเสธการติดตาม โฆษณาแบบไม่เจาะจงบุคคลอาจยังแสดงได้ เหรียญจากโฆษณาแบบให้รางวัลไม่ใช่เงินคืนที่ถอนได้`;

/*
 * #2819 step 5 — people who open an invitation link before they have an
 * account. Every statement below is pinned to code, not to intent:
 *   - record shape: apps/api/src/user/schemas/referral-visit.schema.ts
 *   - visitor code: apps/api/src/user/referral-view-id.ts (HMAC of the install's
 *     PDPA consent id, never the id itself)
 *   - device word: apps/api/src/user/referral-device.ts (agent read, not kept)
 *   - steps and the 50-entry trail: apps/api/src/user/referral-visit.ts
 *   - trail only with product_analytics consent: hasReferralTrackingConsent in
 *     apps/api/src/user/user.service.ts
 *   - linking at sign-in, only for visits first seen at or before the account
 *     was created: apps/api/src/user/referral-visit-conversion.ts
 *   - deletion with the Account: the converted-visit purge in user.service.ts
 *   - anonymous link-open rows (90 days) and day tallies (kept):
 *     referral-link-open.schema.ts, referral-funnel-day.schema.ts
 *   - staff view: apps/api/src/admin/referrals/referrals.service.ts (totals for
 *     visitors, per-member journey only after sign-up)
 *   - visitor self-service: apps/app/src/components/InviteRecordSection.tsx
 * Change the text when any of those change.
 */
const INVITE_VISITOR_DISCLOSURE_EN = `### 4.8 Opening an invitation link without an account

This section applies when you open a GoGoCash invitation link that a member has shared with you and you do not have a GoGoCash account. If you already have an account when you open the link, the same record is made, but it is never linked to your account.

We keep one record for each invitation you open. It contains:

- The invitation code in the link, or for older links the inviter's account ID, which identifies the member who invited you, and the type of link (standard, older format, or LINE)
- A pseudonymous visitor code. Our server derives it, using a one-way function, from an ID that the GoGoCash website or app creates and stores on your device to record your privacy choices. That ID itself is not stored in this record
- Your device type, as one word from a fixed list (for example iPhone, Samsung, Android, or Windows). We use your browser's or app's user-agent only to choose that word and do not keep it
- The steps you reached: opening the link, the link matching a member whose profile we could show you, being shown the cookie banner, declining or accepting it, and starting sign-up
- Whether you allowed product analytics
- When we first and last recorded activity on the invitation
- Only if you allowed product analytics (Section 9): the time of each step, up to the latest 50

The record does not contain your name, email address, telephone number, IP address, or full browser details.

**Why we keep it.** To credit the member who invited you if you sign up, including when the invitation is lost between opening the link and signing up; to check referral claims and prevent referral abuse, such as an existing member being credited as someone's new referral; and to find where invitations stop working. The legal bases are in row 16 of Section 6.

**Who can see it.** For people who have not signed up, our admin tools show authorised staff only totals: how many people reached each step, by device type, and how many times each invitation code was opened. They do not show any individual visitor. The member who invited you does not see this record. We store it in our own database, hosted by Railway (Sections 10.1 and 11), and do not share it with analytics, advertising, or other third parties. If you allowed product analytics, the app separately sends PostHog (Section 10.1) an event saying that an invitation link was opened and its type of link, without the invitation code or the visitor code.

**If you sign up.** If you then create a GoGoCash account on the same device and browser, the records of visits made before your account was created are linked to your account when you sign in. They become part of your referral relationship (Section 4.2), and we add later referral steps to them: phone number verification, first Cashback activation, and first approved Cashback. From then on, our staff who handle referrals can see these steps on your member record, and the records are deleted when your Account is deleted, as described in row 1 of Section 6.

**How long we keep it.** If you do not sign up, the record is deleted automatically 90 days after your last activity on the invitation; opening the link again or reaching a further step restarts the 90 days. Separately, we keep a record of each opening of an invitation link (the invitation code, the type of link, and whether the code matched a member), which contains nothing that identifies you and is deleted after 90 days, and daily counts of how many people reached each step, by device type and by whether they allowed product analytics. These counts contain no identifier and are kept after your record is deleted.

**Your choices.** You can see whether we hold a record for your device, and delete it at once, under "Your invite visit" in the [Privacy center](https://gogocash.co/privacy-center); you do not need an account. You may also exercise your rights under Section 13, including by email to **dpo@gogocash.co**. Declining product analytics does not stop the record above; it means we do not add the time of each step.`;

const INVITE_VISITOR_DISCLOSURE_TH = `### 4.8 การเปิดลิงก์คำเชิญโดยยังไม่มีบัญชี

ข้อนี้ใช้บังคับเมื่อท่านเปิดลิงก์คำเชิญของ GoGoCash ที่สมาชิกแชร์ให้ท่าน ในขณะที่ท่านยังไม่มีบัญชี GoGoCash หากท่านมีบัญชีอยู่แล้วในขณะที่เปิดลิงก์ เราจะจัดทำบันทึกในลักษณะเดียวกัน แต่บันทึกนั้นจะไม่ถูกเชื่อมโยงกับบัญชีของท่าน

เราเก็บบันทึกหนึ่งรายการต่อหนึ่งคำเชิญที่ท่านเปิด ซึ่งประกอบด้วย:

- รหัสคำเชิญในลิงก์ หรือรหัสบัญชีของผู้เชิญสำหรับลิงก์รูปแบบเดิม ซึ่งระบุตัวสมาชิกที่เชิญท่าน และประเภทของลิงก์ (ลิงก์มาตรฐาน ลิงก์รูปแบบเดิม หรือลิงก์ผ่าน LINE)
- รหัสผู้เยี่ยมชมแบบนามแฝง ซึ่งเซิร์ฟเวอร์ของเราสร้างขึ้นด้วยฟังก์ชันทางเดียวจากรหัสที่เว็บไซต์หรือแอปพลิเคชัน GoGoCash สร้างและจัดเก็บไว้บนอุปกรณ์ของท่านเพื่อบันทึกการเลือกด้านความเป็นส่วนตัวของท่าน โดยรหัสดังกล่าวจะไม่ถูกจัดเก็บไว้ในบันทึกนี้
- ประเภทอุปกรณ์ของท่าน เป็นคำเดียวจากรายการที่กำหนดไว้ (เช่น iPhone, Samsung, Android หรือ Windows) เราใช้ข้อมูล user-agent ของเบราว์เซอร์หรือแอปพลิเคชันของท่านเพื่อเลือกคำดังกล่าวเท่านั้น และไม่เก็บข้อมูลนั้นไว้
- ขั้นตอนที่ท่านไปถึง ได้แก่ การเปิดลิงก์ การที่ลิงก์ตรงกับสมาชิกซึ่งเราสามารถแสดงโปรไฟล์ให้ท่านเห็นได้ การแสดงแบนเนอร์คุกกี้ การปฏิเสธหรือยอมรับในแบนเนอร์ดังกล่าว และการเริ่มลงทะเบียน
- ท่านอนุญาตการวิเคราะห์ผลิตภัณฑ์หรือไม่
- เวลาที่เราบันทึกกิจกรรมบนคำเชิญนั้นครั้งแรกและครั้งล่าสุด
- เฉพาะในกรณีที่ท่านอนุญาตการวิเคราะห์ผลิตภัณฑ์ (ข้อ 9): เวลาของแต่ละขั้นตอน สูงสุด 50 รายการล่าสุด

บันทึกนี้ไม่มีชื่อ ที่อยู่อีเมล หมายเลขโทรศัพท์ หมายเลข IP หรือรายละเอียดเบราว์เซอร์แบบครบถ้วนของท่าน

**เหตุผลที่เราเก็บบันทึกนี้** เพื่อให้เครดิตแก่สมาชิกที่เชิญท่านหากท่านลงทะเบียน รวมถึงกรณีที่คำเชิญสูญหายไประหว่างการเปิดลิงก์และการลงทะเบียน เพื่อตรวจสอบคำร้องเกี่ยวกับการแนะนำเพื่อนและป้องกันการใช้โปรแกรมแนะนำเพื่อนโดยมิชอบ เช่น การที่สมาชิกเดิมถูกนับเป็นเพื่อนใหม่ที่ได้รับการแนะนำ และเพื่อค้นหาจุดที่คำเชิญไม่สำเร็จ ฐานทางกฎหมายระบุไว้ในลำดับ 16 ของข้อ 6

**ผู้ที่สามารถเห็นบันทึกนี้** สำหรับบุคคลที่ยังไม่ได้ลงทะเบียน เครื่องมือผู้ดูแลระบบของเราแสดงต่อเจ้าหน้าที่ที่ได้รับอนุญาตเฉพาะยอดรวม ได้แก่ จำนวนผู้ที่ไปถึงแต่ละขั้นตอนแยกตามประเภทอุปกรณ์ และจำนวนครั้งที่มีการเปิดรหัสคำเชิญแต่ละรหัส โดยไม่แสดงข้อมูลของผู้เยี่ยมชมรายบุคคล สมาชิกที่เชิญท่านไม่สามารถเห็นบันทึกนี้ได้ เราจัดเก็บบันทึกนี้ในฐานข้อมูลของเราเองซึ่งให้บริการโดย Railway (ข้อ 10.1 และข้อ 11) และไม่เปิดเผยแก่ผู้ให้บริการด้านการวิเคราะห์ ผู้ให้บริการด้านโฆษณา หรือบุคคลภายนอกอื่น หากท่านอนุญาตการวิเคราะห์ผลิตภัณฑ์ แอปพลิเคชันจะส่งเหตุการณ์แยกต่างหากไปยัง PostHog (ข้อ 10.1) ว่ามีการเปิดลิงก์คำเชิญและเป็นลิงก์ประเภทใด โดยไม่มีรหัสคำเชิญหรือรหัสผู้เยี่ยมชม

**หากท่านลงทะเบียน** หากท่านสร้างบัญชี GoGoCash ในภายหลังบนอุปกรณ์และเบราว์เซอร์เดียวกัน บันทึกการเยี่ยมชมที่เกิดขึ้นก่อนการสร้างบัญชีจะถูกเชื่อมโยงกับบัญชีของท่านเมื่อท่านเข้าสู่ระบบ และกลายเป็นส่วนหนึ่งของความสัมพันธ์การแนะนำเพื่อนของท่าน (ข้อ 4.2) โดยเราจะเพิ่มขั้นตอนการแนะนำเพื่อนในภายหลังลงในบันทึกดังกล่าว ได้แก่ การยืนยันหมายเลขโทรศัพท์ การเปิดใช้งานเงินคืนครั้งแรก และเงินคืนครั้งแรกที่ได้รับอนุมัติ นับแต่นั้นเจ้าหน้าที่ที่ดูแลการแนะนำเพื่อนจะสามารถเห็นขั้นตอนเหล่านี้ในข้อมูลสมาชิกของท่าน และบันทึกดังกล่าวจะถูกลบเมื่อบัญชีของท่านถูกลบ ตามที่อธิบายไว้ในลำดับ 1 ของข้อ 6

**ระยะเวลาเก็บรักษา** หากท่านไม่ได้ลงทะเบียน บันทึกจะถูกลบโดยอัตโนมัติเมื่อครบ 90 วันนับจากกิจกรรมครั้งล่าสุดของท่านบนคำเชิญ โดยการเปิดลิงก์อีกครั้งหรือการไปถึงขั้นตอนถัดไปจะเริ่มนับ 90 วันใหม่ นอกจากนี้ เราเก็บบันทึกการเปิดลิงก์คำเชิญแต่ละครั้ง (รหัสคำเชิญ ประเภทของลิงก์ และรหัสนั้นตรงกับสมาชิกหรือไม่) ซึ่งไม่มีข้อมูลที่ระบุตัวท่านและจะถูกลบเมื่อครบ 90 วัน รวมถึงยอดนับรายวันของจำนวนผู้ที่ไปถึงแต่ละขั้นตอน แยกตามประเภทอุปกรณ์และตามการอนุญาตการวิเคราะห์ผลิตภัณฑ์ ยอดนับเหล่านี้ไม่มีรหัสระบุตัวตนใด ๆ และยังคงเก็บไว้หลังจากบันทึกของท่านถูกลบแล้ว

**ทางเลือกของท่าน** ท่านสามารถตรวจสอบว่าเราเก็บบันทึกสำหรับอุปกรณ์ของท่านหรือไม่ และลบบันทึกนั้นได้ทันทีในส่วน "การเข้าชมจากคำเชิญของคุณ" ใน [ศูนย์ความเป็นส่วนตัว](https://gogocash.co/privacy-center) โดยไม่ต้องมีบัญชี ท่านยังสามารถใช้สิทธิตามข้อ 13 ได้ รวมถึงทางอีเมลที่ **dpo@gogocash.co** การปฏิเสธการวิเคราะห์ผลิตภัณฑ์ไม่ได้ทำให้การเก็บบันทึกข้างต้นหยุดลง แต่เราจะไม่เพิ่มเวลาของแต่ละขั้นตอน`;

const PROCESSOR_ROWS_EN = `| RevenueCat | Subscription entitlement and in-app billing verification | App User ID, store transaction identifiers, subscription status, purchase timestamp |
| Google Analytics 4 | Server-side measurement protocol analytics | Pseudonymous client ID, page views, conversion events — consent-gated |
| Meta / Messenger | Customer support message delivery and inbox synchronization | Customer sender ID, message body, message timestamps |
| Google Cloud Storage / Google Drive | Secure original media archive | Uploaded receipt images, brand assets, file metadata |
| Salt Edge | Open banking connectivity and bank statement transaction ingest | Account identifier and transaction history — optional / pre-launch |
| Google AdMob | Rewarded video ad serving and fraud verification | Mobile advertising ID, approximate IP, device model — optional / gated |`;

const PROCESSOR_ROWS_TH = `| RevenueCat | การตรวจสอบสิทธิ์สมาชิกและการเรียกเก็บเงินในการซื้อผ่านแอป | App User ID, รหัสธุรกรรมของ App Store/Play Store, สถานะสมาชิก, เวลาการซื้อ |
| Google Analytics 4 | การวิเคราะห์สถิติและการวัดผลระดับเซิร์ฟเวอร์ (Measurement Protocol) | Client ID แบบนามแฝง, สถิติการเข้าชมหน้าเว็บ, เหตุการณ์คอนเวอร์ชัน — ต้องได้รับความยินยอม |
| Meta / Messenger | การรับส่งข้อความและการสนับสนุนลูกค้าผ่านช่องทางแชท | Sender ID ของลูกค้า, เนื้อหาข้อความ, เวลาส่งข้อความ |
| Google Cloud Storage / Google Drive | การจัดเก็บสำรองไฟล์สื่อต้นฉบับอย่างปลอดภัย | รูปภาพใบเสร็จที่อัปโหลด, ภาพเครื่องหมายการค้า, ข้อมูลเมตาของไฟล์ |
| Salt Edge | การเชื่อมต่อบริการ Open Banking และการนำเข้าประวัติธุรกรรมธนาคาร | รหัสบัญชีและประวัติรายการเดินบัญชี — ฟีเจอร์เตรียมเปิดตัว / เลือกเปิดใช้งาน |
| Google AdMob | การแสดงโฆษณาวิดีโอแบบให้รางวัลและการป้องกันการฉ้อโกง | รหัสโฆษณาบนมือถือ, IP โดยประมาณ, รุ่นอุปกรณ์ — ทางเลือก / มีระบบควบคุมการเข้าถึง |`;

function replaceOnce(
  source: string,
  search: string,
  replacement: string,
): string {
  const markerIndex = source.indexOf(search);
  if (markerIndex === -1) {
    throw new Error(
      `Current Privacy Notice update marker not found: ${search}`,
    );
  }
  if (source.indexOf(search, markerIndex + search.length) !== -1) {
    throw new Error(
      `Current Privacy Notice update marker is not unique: ${search}`,
    );
  }
  return source.replace(search, replacement);
}

function insertBeforeOnce(
  source: string,
  marker: string,
  insertion: string,
): string {
  const markerIndex = source.indexOf(marker);
  if (markerIndex === -1) {
    throw new Error(
      `Current Privacy Notice insertion marker not found: ${marker}`,
    );
  }
  if (source.indexOf(marker, markerIndex + marker.length) !== -1) {
    throw new Error(
      `Current Privacy Notice insertion marker is not unique: ${marker}`,
    );
  }
  return source.replace(marker, `${insertion}${marker}`);
}

function buildCurrentPrivacyNoticeMarkdown() {
  let document = basePrivacyNoticeMarkdown;

  document = replaceOnce(
    document,
    "**Effective Date:** 1 August 2026",
    "**Effective Date:** 2 August 2026",
  );
  document = replaceOnce(
    document,
    "**Last Updated:** 1 August 2026",
    "**Last Updated:** 2 August 2026",
  );
  document = replaceOnce(document, "**Version:** 3.0", "**Version:** 3.1");
  document = replaceOnce(
    document,
    "Your use of the Service is also governed by our [Terms of Use](https://gogocash.co/term-of-use). Where the Terms of Use and this Notice conflict on a matter of personal data protection, **this Notice prevails**.",
    "Your use of the Service is also governed by our [Terms of Service](https://gogocash.co/terms-of-service). Where the Terms of Service and this Notice conflict on a matter of personal data protection, **this Notice prevails**.",
  );
  document = replaceOnce(
    document,
    "- **Consent is separate.** We obtain your explicit consent in-app, distinctly from your acceptance of this Notice or the Terms of Use.",
    "- **Consent is separate.** We obtain your explicit consent in-app, distinctly from your acceptance of this Notice or the Terms of Service.",
  );
  document = replaceOnce(
    document,
    "The Service is intended for persons aged **20 years or over**, being the age of majority under the Civil and Commercial Code, and the Terms of Use require this.",
    "The Service is intended for persons aged **20 years or over**, being the age of majority under the Civil and Commercial Code, and the Terms of Service require this.",
  );
  document = replaceOnce(
    document,
    "การใช้บริการของท่านอยู่ภายใต้ [เงื่อนไขการให้บริการ](https://gogocash.co/term-of-use) ด้วย",
    "การใช้บริการของท่านอยู่ภายใต้ [เงื่อนไขการให้บริการ](https://gogocash.co/terms-of-service) ด้วย",
  );
  document = replaceOnce(
    document,
    "**วันที่มีผลบังคับใช้:** 1 สิงหาคม 2569",
    "**วันที่มีผลบังคับใช้:** 2 สิงหาคม 2569",
  );
  document = replaceOnce(document, "**เวอร์ชัน:** 3.0", "**เวอร์ชัน:** 3.1");
  document = replaceOnce(
    document,
    "### 2.1 Data Protection Officer",
    "### 2.1 Privacy contact",
  );
  document = replaceOnce(
    document,
    "We have appointed a Data Protection Officer under PDPA section 41. You may contact the DPO directly at **dpo@gogocash.co** or at the registered address above, marked for the attention of the Data Protection Officer.",
    "For privacy and data subject requests, contact us at **dpo@gogocash.co** or at the registered address above, marked for the attention of the privacy contact.",
  );
  document = replaceOnce(
    document,
    "### 2.1 เจ้าหน้าที่คุ้มครองข้อมูลส่วนบุคคล (DPO)",
    "### 2.1 ช่องทางติดต่อด้านความเป็นส่วนตัว",
  );
  document = replaceOnce(
    document,
    "เราได้แต่งตั้งเจ้าหน้าที่คุ้มครองข้อมูลส่วนบุคคลตามมาตรา 41 แห่ง พ.ร.บ. คุ้มครองข้อมูลส่วนบุคคล ท่านสามารถติดต่อ DPO ได้โดยตรงที่ **dpo@gogocash.co** หรือตามที่อยู่จดทะเบียนข้างต้น โดยระบุถึงเจ้าหน้าที่คุ้มครองข้อมูลส่วนบุคคล",
    "สำหรับเรื่องความเป็นส่วนตัวและการใช้สิทธิของเจ้าของข้อมูล โปรดติดต่อเราที่ **dpo@gogocash.co** หรือตามที่อยู่จดทะเบียนข้างต้น โดยระบุถึงผู้รับผิดชอบด้านความเป็นส่วนตัว",
  );

  document = replaceOnce(
    document,
    "- Withdrawal details — bank account, PromptPay identifier, or e-wallet identifier\n- Support requests, complaints, and correspondence",
    "- Withdrawal details — bank account, PromptPay identifier, or e-wallet identifier\n- MyCashBack contact or account-linking identifiers, where you linked a MyCashBack account before 2 August 2026\n- Support requests, complaints, and correspondence",
  );
  document = replaceOnce(
    document,
    "- ข้อมูลการถอนเงิน ได้แก่ บัญชีธนาคาร รหัส PromptPay หรือรหัส e-wallet\n- คำขอรับการสนับสนุน ข้อร้องเรียน และการติดต่อสื่อสาร",
    "- ข้อมูลการถอนเงิน ได้แก่ บัญชีธนาคาร รหัส PromptPay หรือรหัส e-wallet\n- ข้อมูลติดต่อหรือรหัสการเชื่อมต่อบัญชี MyCashBack ในกรณีที่ท่านได้เชื่อมต่อบัญชี MyCashBack ก่อนวันที่ 2 สิงหาคม 2569\n- คำขอรับการสนับสนุน ข้อร้องเรียน และการติดต่อสื่อสาร",
  );
  document = replaceOnce(
    document,
    "- Withdrawal history and payout status\n- Referral relationships, where you use a referral feature",
    "- Withdrawal history and payout status\n- Legacy MyCashBack linked-account status, linked balance, and linked withdrawal records, where available in the Service\n- Referral relationships, where you use a referral feature",
  );
  document = replaceOnce(
    document,
    "- ประวัติการถอนเงินและสถานะการจ่ายเงิน\n- ความสัมพันธ์การแนะนำเพื่อน ในกรณีที่ท่านใช้ฟีเจอร์แนะนำเพื่อน",
    "- ประวัติการถอนเงินและสถานะการจ่ายเงิน\n- สถานะบัญชี MyCashBack ที่เชื่อมต่อไว้เดิม ยอดคงเหลือที่เชื่อมต่อ และประวัติการถอนเงินที่เชื่อมต่อ เท่าที่มีอยู่ในบริการ\n- ความสัมพันธ์การแนะนำเพื่อน ในกรณีที่ท่านใช้ฟีเจอร์แนะนำเพื่อน",
  );
  document = replaceOnce(
    document,
    "- **From social login providers** — where you sign in using Google or another supported provider, the identifier and basic profile fields that provider releases to us under your authorisation\n- **From fraud and security tooling** — risk signals relating to your account or device",
    "- **From social login providers** — where you sign in using Google or another supported provider, the identifier and basic profile fields that provider releases to us under your authorisation\n- **From MyCashBack or its provider** — where you requested account linking before 2 August 2026, limited linked-account status, balance, and transaction references needed to operate or evidence the legacy linked-account feature\n- **From fraud and security tooling** — risk signals relating to your account or device",
  );
  document = replaceOnce(
    document,
    "- **จากผู้ให้บริการเข้าสู่ระบบผ่านโซเชียล** — ในกรณีที่ท่านเข้าสู่ระบบด้วย Google หรือผู้ให้บริการอื่นที่รองรับ ได้แก่ รหัสประจำตัวและข้อมูลโปรไฟล์พื้นฐานที่ผู้ให้บริการนั้นเปิดเผยแก่เราภายใต้การอนุญาตของท่าน\n- **จากเครื่องมือป้องกันการฉ้อโกงและความมั่นคงปลอดภัย** — สัญญาณความเสี่ยงที่เกี่ยวข้องกับบัญชีหรืออุปกรณ์ของท่าน",
    "- **จากผู้ให้บริการเข้าสู่ระบบผ่านโซเชียล** — ในกรณีที่ท่านเข้าสู่ระบบด้วย Google หรือผู้ให้บริการอื่นที่รองรับ ได้แก่ รหัสประจำตัวและข้อมูลโปรไฟล์พื้นฐานที่ผู้ให้บริการนั้นเปิดเผยแก่เราภายใต้การอนุญาตของท่าน\n- **จาก MyCashBack หรือผู้ให้บริการของ MyCashBack** — ในกรณีที่ท่านเคยขอเชื่อมต่อบัญชีก่อนวันที่ 2 สิงหาคม 2569 ได้แก่ สถานะบัญชีที่เชื่อม ยอดคงเหลือ และหมายเลขอ้างอิงธุรกรรมเท่าที่จำเป็นเพื่อให้บริการหรือเก็บหลักฐานฟีเจอร์บัญชีที่เชื่อมต่อไว้เดิม\n- **จากเครื่องมือป้องกันการฉ้อโกงและความมั่นคงปลอดภัย** — สัญญาณความเสี่ยงที่เกี่ยวข้องกับบัญชีหรืออุปกรณ์ของท่าน",
  );
  document = replaceOnce(
    document,
    "4. From social login and authentication providers you choose to use;\n5. From our processors, in the course of them providing services to us.",
    "4. From social login and authentication providers you choose to use;\n5. From MyCashBack or its provider, where you linked a MyCashBack account before 2 August 2026 and processing is necessary to operate or evidence the legacy linked-account feature;\n6. From our processors, in the course of them providing services to us.",
  );
  document = replaceOnce(
    document,
    "4. จากผู้ให้บริการเข้าสู่ระบบและยืนยันตัวตนที่ท่านเลือกใช้\n5. จากผู้ประมวลผลของเรา ในระหว่างการให้บริการแก่เรา",
    "4. จากผู้ให้บริการเข้าสู่ระบบและยืนยันตัวตนที่ท่านเลือกใช้\n5. จาก MyCashBack หรือผู้ให้บริการของ MyCashBack ในกรณีที่ท่านได้เชื่อมต่อบัญชี MyCashBack ก่อนวันที่ 2 สิงหาคม 2569 และการประมวลผลจำเป็นต่อการให้บริการหรือเก็บหลักฐานฟีเจอร์บัญชีที่เชื่อมต่อไว้เดิม\n6. จากผู้ประมวลผลของเรา ในระหว่างการให้บริการแก่เรา",
  );
  document = replaceOnce(
    document,
    "| 13 | Send service, security, and transactional notices | 4.1 | **Contract** — s.24(3) | Life of the Account |",
    "| 13 | Send service, security, and transactional notices | 4.1 | **Contract** — s.24(3) | Life of the Account |\n| 14 | Maintain legacy MyCashBack account-linking records and support linked-account withdrawals or disputes for users who linked before 2 August 2026 | 4.1, 4.2, 4.5 | **Contract** — s.24(3); **Legitimate interest** — s.24(5); **Legal claims** — s.24(5) | **5 years** from the last linked-account transaction or dispute closure |",
  );
  document = replaceOnce(
    document,
    "| 13 | ส่งการแจ้งเตือนเกี่ยวกับบริการ ความมั่นคงปลอดภัย และธุรกรรม | 4.1 | **ฐานสัญญา** — ม.24(3) | ตลอดอายุบัญชี |",
    "| 13 | ส่งการแจ้งเตือนเกี่ยวกับบริการ ความมั่นคงปลอดภัย และธุรกรรม | 4.1 | **ฐานสัญญา** — ม.24(3) | ตลอดอายุบัญชี |\n| 14 | เก็บรักษาบันทึกการเชื่อมต่อบัญชี MyCashBack เดิม และสนับสนุนการถอนเงินหรือข้อพิพาทที่เกี่ยวข้องกับบัญชีที่เชื่อมต่อไว้ก่อนวันที่ 2 สิงหาคม 2569 | 4.1, 4.2, 4.5 | **ฐานสัญญา** — ม.24(3); **ฐานประโยชน์โดยชอบด้วยกฎหมาย** — ม.24(5); **การใช้สิทธิเรียกร้องตามกฎหมาย** — ม.24(5) | **5 ปี** นับจากธุรกรรมบัญชีที่เชื่อมต่อครั้งสุดท้ายหรือการปิดข้อพิพาท |",
  );
  document = replaceOnce(
    document,
    "Where we rely on legitimate interest (rows 4, 8, 9, 11)",
    "Where we rely on legitimate interest (rows 4, 8, 9, 11, 14)",
  );
  document = replaceOnce(
    document,
    "ในกรณีที่เราอาศัยฐานประโยชน์โดยชอบด้วยกฎหมาย (ลำดับ 4, 8, 9 และ 11)",
    "ในกรณีที่เราอาศัยฐานประโยชน์โดยชอบด้วยกฎหมาย (ลำดับ 4, 8, 9, 11 และ 14)",
  );
  document = replaceOnce(
    document,
    "- **Social login providers** — where you choose to use one.",
    "- **Social login providers** — where you choose to use one.\n- **MyCashBack / its operator** — for MyCashBack account administration, balances, and records maintained in the MyCashBack service. GoGoCash processes only the limited linked-account data needed for legacy account linking and support.",
  );
  document = replaceOnce(
    document,
    "- **ผู้ให้บริการเข้าสู่ระบบผ่านโซเชียล** — ในกรณีที่ท่านเลือกใช้",
    "- **ผู้ให้บริการเข้าสู่ระบบผ่านโซเชียล** — ในกรณีที่ท่านเลือกใช้\n- **MyCashBack / ผู้ดำเนินการ MyCashBack** — สำหรับการบริหารบัญชี MyCashBack ยอดคงเหลือ และบันทึกที่เก็บรักษาในบริการ MyCashBack โดย GoGoCash จะประมวลผลเฉพาะข้อมูลบัญชีที่เชื่อมต่อในขอบเขตจำกัดเท่าที่จำเป็นต่อการเชื่อมต่อบัญชีเดิมและการสนับสนุนที่เกี่ยวข้อง",
  );

  document = insertBeforeOnce(
    document,
    "\n\n## 11. Cross-Border Transfers",
    `\n\n${MYCASHBACK_DISCLOSURE_EN}`,
  );
  document = insertBeforeOnce(
    document,
    "\n\n## 11. การส่งหรือโอนข้อมูลส่วนบุคคลไปต่างประเทศ",
    `\n\n${MYCASHBACK_DISCLOSURE_TH}`,
  );

  return document;
}

/**
 * Privacy Notice 3.2 — #2231 processor table, GoGoTrack rename, and the
 * attribution identifier correction. Does not claim the unverified 90-day
 * detection deletion (C-02) or screenshot-OCR TTL (C-03).
 */
function applyPrivacyNotice32(document: string): string {
  document = replaceOnce(
    document,
    "**Effective Date:** 2 August 2026",
    "**Effective Date:** 5 September 2026",
  );
  document = replaceOnce(
    document,
    "**Last Updated:** 2 August 2026",
    "**Last Updated:** 5 September 2026",
  );
  document = replaceOnce(document, "**Version:** 3.1", "**Version:** 3.2");
  document = replaceOnce(
    document,
    "**Supersedes:** Privacy Policy v1 (Effective 1 April 2026)",
    "**Supersedes:** Privacy Notice 3.1 (Effective 2 August 2026)",
  );
  document = replaceOnce(
    document,
    "**วันที่มีผลบังคับใช้:** 2 สิงหาคม 2569",
    "**วันที่มีผลบังคับใช้:** 5 กันยายน 2569",
  );
  document = replaceOnce(document, "**เวอร์ชัน:** 3.1", "**เวอร์ชัน:** 3.2");
  document = replaceOnce(
    document,
    "**ใช้แทน:** นโยบายความเป็นส่วนตัว ฉบับที่ 1 (มีผลบังคับใช้ 1 เมษายน 2569)",
    "**ใช้แทน:** ประกาศความเป็นส่วนตัว ฉบับที่ 3.1 (มีผลบังคับใช้ 2 สิงหาคม 2569)",
  );

  const senseCount = document.split("GoGoSense").length - 1;
  if (senseCount === 0) {
    throw new Error("Privacy Notice 3.2 expected GoGoSense markers");
  }
  document = document.replaceAll("GoGoSense", "GoGoTrack");

  document = replaceOnce(
    document,
    `1. You activate a Cashback session for a Partner. We generate a **ClickID** — an opaque identifier that carries no personal data.
2. You are directed to the Partner. The ClickID travels with you.
3. If you complete a purchase, the Partner reports the transaction to the Affiliate Network, referencing the ClickID.
4. The Affiliate Network confirms the Eligible Purchase and reports it to us, again referencing only the ClickID.
5. We match the ClickID to your Account internally and credit the Cashback.

**We do not disclose your name, email address, telephone number, or device identifier to Affiliate Networks or Partners for attribution purposes.** The ClickID is the only link, and only we hold the mapping between a ClickID and an Account.`,
    `1. You activate a Cashback session for a Partner. We generate a session **ClickID** and assign a pseudonymous internal account reference (prefixed \`user_id:\`).
2. You are directed to the Partner. The ClickID and pseudonymous account reference travel with you in the tracking link.
3. If you complete a purchase, the Partner reports the transaction to the Affiliate Network, referencing these identifiers.
4. The Affiliate Network confirms the Eligible Purchase and reports it to us, referencing the ClickID and pseudonymous reference.
5. We match the reference to your Account internally and credit the Cashback.

**We do not disclose your name, email address, or telephone number to Affiliate Networks or Partners for attribution purposes.** We disclose only the session ClickID and pseudonymous internal account reference necessary to attribute and reconcile your Cashback.`,
  );
  document = replaceOnce(
    document,
    `1. ท่านเปิดใช้งานเซสชันเงินคืนสำหรับพันธมิตร เราสร้าง **ClickID** ซึ่งเป็นรหัสแบบไม่ระบุตัวตนที่ไม่มีข้อมูลส่วนบุคคลใด ๆ
2. ท่านถูกนำไปยังพันธมิตร โดยมี ClickID ติดไปด้วย
3. หากท่านทำการซื้อสำเร็จ พันธมิตรจะรายงานธุรกรรมไปยังเครือข่ายพันธมิตรโดยอ้างอิง ClickID
4. เครือข่ายพันธมิตรยืนยันการซื้อที่เข้าเงื่อนไขและรายงานกลับมายังเรา โดยอ้างอิงเฉพาะ ClickID เช่นกัน
5. เราจับคู่ ClickID กับบัญชีของท่านภายในระบบของเรา และให้เครดิตเงินคืน

**เราไม่เปิดเผยชื่อ ที่อยู่อีเมล หมายเลขโทรศัพท์ หรือรหัสอุปกรณ์ของท่านแก่เครือข่ายพันธมิตรหรือพันธมิตร เพื่อวัตถุประสงค์ในการระบุแหล่งที่มา** ClickID เป็นตัวเชื่อมโยงเพียงอย่างเดียว และมีเพียงเราเท่านั้นที่ถือข้อมูลการจับคู่ระหว่าง ClickID กับบัญชี`,
    `1. ท่านเปิดใช้งานเซสชันเงินคืนสำหรับพันธมิตร เราจะสร้างรหัสเซสชัน **ClickID** และกำหนดรหัสอ้างอิงบัญชีภายในแบบนามแฝง (ขึ้นต้นด้วย \`user_id:\`)
2. ท่านถูกนำไปยังพันธมิตร โดย ClickID และรหัสอ้างอิงบัญชีแบบนามแฝงจะเดินทางไปพร้อมกับท่านในลิงก์ติดตาม
3. หากท่านทำการซื้อสำเร็จ พันธมิตรจะรายงานธุรกรรมไปยังเครือข่ายพันธมิตรโดยอ้างอิงรหัสดังกล่าว
4. เครือข่ายพันธมิตรยืนยันการซื้อที่เข้าเงื่อนไขและรายงานกลับมายังเรา โดยอ้างอิง ClickID และรหัสอ้างอิงแบบนามแฝง
5. เราจับคู่รหัสอ้างอิงกับบัญชีของท่านภายในระบบของเรา และให้เครดิตเงินคืน

**เราไม่เปิดเผยชื่อ ที่อยู่อีเมล หรือหมายเลขโทรศัพท์ของท่านแก่เครือข่ายพันธมิตรหรือพันธมิตร เพื่อวัตถุประสงค์ในการระบุแหล่งที่มา** เราเปิดเผยเฉพาะ ClickID ของเซสชันและรหัสอ้างอิงบัญชีภายในแบบนามแฝงเท่าที่จำเป็นเพื่อระบุแหล่งที่มาและกระทบยอดเงินคืนของท่าน`,
  );

  document = replaceOnce(
    document,
    `currently Involve Asia, Optimise, and TikTok Shop CPS.`,
    `currently Involve Asia, Optimise, Accesstrade, and TikTok Shop CPS.`,
  );
  document = replaceOnce(
    document,
    `ซึ่งปัจจุบันได้แก่ Involve Asia, Optimise และ TikTok Shop CPS`,
    `ซึ่งปัจจุบันได้แก่ Involve Asia, Optimise, Accesstrade และ TikTok Shop CPS`,
  );
  document = replaceOnce(
    document,
    "- **Affiliate Networks** — Involve Asia, Optimise, TikTok Shop CPS. They receive the ClickID and transaction reference only, as described in Section 7.",
    "- **Affiliate Networks** — Involve Asia, Optimise, Accesstrade, TikTok Shop CPS. They receive the ClickID, pseudonymous internal account reference, and transaction reference solely for attribution and reconciliation as described in Section 7.",
  );
  document = replaceOnce(
    document,
    "- **เครือข่ายพันธมิตร** — Involve Asia, Optimise, TikTok Shop CPS ซึ่งได้รับเฉพาะ ClickID และหมายเลขอ้างอิงธุรกรรมเท่านั้น ตามที่อธิบายในข้อ 7",
    "- **เครือข่ายพันธมิตร** — Involve Asia, Optimise, Accesstrade, TikTok Shop CPS โดยจะได้รับ ClickID รหัสอ้างอิงบัญชีภายในแบบนามแฝง และหมายเลขอ้างอิงธุรกรรมเพื่อวัตถุประสงค์ในการระบุแหล่งที่มาและกระทบยอดตามที่อธิบายไว้ในข้อ 7",
  );

  document = replaceOnce(
    document,
    "| Stripe | Payment processing | Optional GoGoPass/membership billing and catalog commerce checkout when enabled; payment method, email, and charge metadata — not cashback withdrawals |",
    `| Stripe | Payment processing | Optional GoGoPass/membership billing and catalog commerce checkout when enabled; payment method, email, and charge metadata — not cashback withdrawals |\n${PROCESSOR_ROWS_EN}`,
  );
  document = replaceOnce(
    document,
    "| Stripe | การประมวลผลการชำระเงิน | การเรียกเก็บเงินสมาชิก GoGoPass และการชำระเงินในแค็ตตาล็อกเมื่อเปิดใช้งาน; ข้อมูลวิธีการชำระเงิน อีเมล และข้อมูลการเรียกเก็บ — ไม่ใช่การถอนเงินคืน |",
    `| Stripe | การประมวลผลการชำระเงิน | การเรียกเก็บเงินสมาชิก GoGoPass และการชำระเงินในแค็ตตาล็อกเมื่อเปิดใช้งาน; ข้อมูลวิธีการชำระเงิน อีเมล และข้อมูลการเรียกเก็บ — ไม่ใช่การถอนเงินคืน |\n${PROCESSOR_ROWS_TH}`,
  );

  document = insertBeforeOnce(
    document,
    "\n\n## 5. Sources of Personal Data",
    `\n\n${REWARDED_ADS_DISCLOSURE_EN}`,
  );
  document = insertBeforeOnce(
    document,
    "\n\n## 5. แหล่งที่มาของข้อมูลส่วนบุคคล",
    `\n\n${REWARDED_ADS_DISCLOSURE_TH}`,
  );

  document = replaceOnce(
    document,
    "| 14 | Maintain legacy MyCashBack account-linking records and support linked-account withdrawals or disputes for users who linked before 2 August 2026 | 4.1, 4.2, 4.5 | **Contract** — s.24(3); **Legitimate interest** — s.24(5); **Legal claims** — s.24(5) | **5 years** from the last linked-account transaction or dispute closure |",
    "| 14 | Maintain legacy MyCashBack account-linking records and support linked-account withdrawals or disputes for users who linked before 2 August 2026 | 4.1, 4.2, 4.5 | **Contract** — s.24(3); **Legitimate interest** — s.24(5); **Legal claims** — s.24(5) | **5 years** from the last linked-account transaction or dispute closure |\n| 15 | Serve optional rewarded advertisements (Daily Bonus) and prevent ad fraud | 4.3, 4.7 | **Consent** — s.19, collected when you tap Watch | For the period needed to grant the reward, prevent duplicate grants, and detect fraud; advertising identifiers are processed by Google AdMob under its terms |",
  );
  document = replaceOnce(
    document,
    "| 14 | เก็บรักษาบันทึกการเชื่อมต่อบัญชี MyCashBack เดิม และสนับสนุนการถอนเงินหรือข้อพิพาทที่เกี่ยวข้องกับบัญชีที่เชื่อมต่อไว้ก่อนวันที่ 2 สิงหาคม 2569 | 4.1, 4.2, 4.5 | **ฐานสัญญา** — ม.24(3); **ฐานประโยชน์โดยชอบด้วยกฎหมาย** — ม.24(5); **การใช้สิทธิเรียกร้องตามกฎหมาย** — ม.24(5) | **5 ปี** นับจากธุรกรรมบัญชีที่เชื่อมต่อครั้งสุดท้ายหรือการปิดข้อพิพาท |",
    "| 14 | เก็บรักษาบันทึกการเชื่อมต่อบัญชี MyCashBack เดิม และสนับสนุนการถอนเงินหรือข้อพิพาทที่เกี่ยวข้องกับบัญชีที่เชื่อมต่อไว้ก่อนวันที่ 2 สิงหาคม 2569 | 4.1, 4.2, 4.5 | **ฐานสัญญา** — ม.24(3); **ฐานประโยชน์โดยชอบด้วยกฎหมาย** — ม.24(5); **การใช้สิทธิเรียกร้องตามกฎหมาย** — ม.24(5) | **5 ปี** นับจากธุรกรรมบัญชีที่เชื่อมต่อครั้งสุดท้ายหรือการปิดข้อพิพาท |\n| 15 | แสดงโฆษณาแบบให้รางวัลตามทางเลือก (Daily Bonus) และป้องกันการฉ้อโกงโฆษณา | 4.3, 4.7 | **ความยินยอม** — ม.19 เก็บเมื่อท่านแตะ Watch | เท่าที่จำเป็นต่อการให้รางวัล ป้องกันการให้รางวัลซ้ำ และการตรวจจับการฉ้อโกง โดยรหัสโฆษณาถูกประมวลผลโดย Google AdMob ตามข้อกำหนดของ Google |",
  );

  return document;
}

/**
 * Privacy Notice 3.3 — #2819 step 5: people who open an invitation link
 * without an account (Section 4.8, row 16). Text only; nothing collected
 * changes. Invitation tracking is always on since #3101, so this has to be
 * live before that code reaches production.
 */
function applyPrivacyNotice33(document: string): string {
  document = replaceOnce(
    document,
    "**Effective Date:** 5 September 2026",
    "**Effective Date:** 21 October 2026",
  );
  document = replaceOnce(
    document,
    "**Last Updated:** 5 September 2026",
    "**Last Updated:** 21 October 2026",
  );
  document = replaceOnce(document, "**Version:** 3.2", "**Version:** 3.3");
  document = replaceOnce(
    document,
    "**Supersedes:** Privacy Notice 3.1 (Effective 2 August 2026)",
    "**Supersedes:** Privacy Notice 3.2 (Effective 5 September 2026)",
  );
  document = replaceOnce(
    document,
    "**วันที่มีผลบังคับใช้:** 5 กันยายน 2569",
    "**วันที่มีผลบังคับใช้:** 21 ตุลาคม 2569",
  );
  document = replaceOnce(document, "**เวอร์ชัน:** 3.2", "**เวอร์ชัน:** 3.3");
  document = replaceOnce(
    document,
    "**ใช้แทน:** ประกาศความเป็นส่วนตัว ฉบับที่ 3.1 (มีผลบังคับใช้ 2 สิงหาคม 2569)",
    "**ใช้แทน:** ประกาศความเป็นส่วนตัว ฉบับที่ 3.2 (มีผลบังคับใช้ 5 กันยายน 2569)",
  );

  document = replaceOnce(
    document,
    "- Referral relationships, where you use a referral feature\n",
    "- Referral relationships, where you use a referral feature, including any invitation-link record linked to your Account under Section 4.8\n",
  );
  document = replaceOnce(
    document,
    "- ความสัมพันธ์การแนะนำเพื่อน ในกรณีที่ท่านใช้ฟีเจอร์แนะนำเพื่อน\n",
    "- ความสัมพันธ์การแนะนำเพื่อน ในกรณีที่ท่านใช้ฟีเจอร์แนะนำเพื่อน รวมถึงบันทึกการเปิดลิงก์คำเชิญที่เชื่อมโยงกับบัญชีของท่านตามข้อ 4.8\n",
  );

  // After 4.7, which 3.2 inserted directly before Section 5.
  document = insertBeforeOnce(
    document,
    "\n\n## 5. Sources of Personal Data",
    `\n\n${INVITE_VISITOR_DISCLOSURE_EN}`,
  );
  document = insertBeforeOnce(
    document,
    "\n\n## 5. แหล่งที่มาของข้อมูลส่วนบุคคล",
    `\n\n${INVITE_VISITOR_DISCLOSURE_TH}`,
  );

  document = insertBeforeOnce(
    document,
    "\n\n**On legitimate interest.**",
    "\n| 16 | Record visits to invitation links by people without an account; credit inviters, check referral claims, prevent referral abuse, and find where invitations stop working | 4.8 | **Legitimate interest** — s.24(5); the time of each step only with **Consent** — s.19, the same consent as row 7 | **90 days** from the last activity on the invitation; if you sign up, kept with your referral relationship until your Account is deleted (row 1) |",
  );
  document = insertBeforeOnce(
    document,
    "\n\n**เกี่ยวกับฐานประโยชน์โดยชอบด้วยกฎหมาย**",
    "\n| 16 | บันทึกการเปิดลิงก์คำเชิญของบุคคลที่ยังไม่มีบัญชี เพื่อให้เครดิตแก่ผู้เชิญ ตรวจสอบคำร้องเกี่ยวกับการแนะนำเพื่อน ป้องกันการใช้โปรแกรมแนะนำเพื่อนโดยมิชอบ และค้นหาจุดที่คำเชิญไม่สำเร็จ | 4.8 | **ฐานประโยชน์โดยชอบด้วยกฎหมาย** — ม.24(5); เวลาของแต่ละขั้นตอนเฉพาะเมื่อได้รับ **ความยินยอม** — ม.19 ซึ่งเป็นความยินยอมเดียวกับลำดับ 7 | **90 วัน** นับจากกิจกรรมครั้งล่าสุดบนคำเชิญ หากท่านลงทะเบียน จะเก็บไว้พร้อมความสัมพันธ์การแนะนำเพื่อนจนกว่าบัญชีของท่านจะถูกลบ (ลำดับ 1) |",
  );
  document = replaceOnce(
    document,
    "Where we rely on legitimate interest (rows 4, 8, 9, 11, 14)",
    "Where we rely on legitimate interest (rows 4, 8, 9, 11, 14, 16)",
  );
  document = replaceOnce(
    document,
    "ในกรณีที่เราอาศัยฐานประโยชน์โดยชอบด้วยกฎหมาย (ลำดับ 4, 8, 9, 11 และ 14)",
    "ในกรณีที่เราอาศัยฐานประโยชน์โดยชอบด้วยกฎหมาย (ลำดับ 4, 8, 9, 11, 14 และ 16)",
  );

  return document;
}

/**
 * Bundled Privacy Notice 3.3 (#2819). Legal Management must publish exactly
 * these bytes (PRIVACY_3_3_CONTENT_SHA256 in the API) on preview and
 * production. 3.2 (SHA e49519a3…, published 2026-09-07) stays pinned in the
 * API as the previous live revision; 3.1 remains pinned for historical Mongo
 * rows in legal-availability-readiness.
 */
export const currentPrivacyNoticeMarkdown = applyPrivacyNotice33(
  applyPrivacyNotice32(buildCurrentPrivacyNoticeMarkdown()),
);
