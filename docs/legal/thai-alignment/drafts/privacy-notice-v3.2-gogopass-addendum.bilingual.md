# Candidate Privacy Notice 3.2 — GoGoPass addendum (EN / TH)

> **Working draft only — not published product copy.** Merge these clauses into
> the complete English and Thai Privacy Notice 3.2. Do not publish this addendum
> by itself and do not modify the published Privacy Notice 3.1 baseline.

| Field              | English                     | ไทย                                  |
| ------------------ | --------------------------- | ------------------------------------ |
| Candidate version  | 3.2                         | 3.2                                  |
| Supersedes         | Privacy Notice 3.1          | ประกาศความเป็นส่วนตัว 3.1            |
| Effective date     | ‹‹FOUNDER/COUNSEL CONFIRM›› | ‹‹ผู้ก่อตั้ง/ที่ปรึกษากฎหมายยืนยัน›› |
| Publication status | Draft — not effective       | ร่าง — ยังไม่มีผลใช้บังคับ           |

## English publication clauses

### GoGoPass membership and billing data

If you use GoGoPass, we process the minimum data needed to verify and administer
your membership across iOS, Android, and web:

- an opaque RevenueCat App User ID linked to your GoGoCash account;
- the entitlement and product identifiers, purchase platform or store,
  production or sandbox environment, membership status, original purchase,
  purchase, expiry and last-verification times, renewal indicator, management
  URL, and verified entitlement-period history;
- RevenueCat webhook event identifier and type, a one-way body hash, processing
  result, and a bounded failure code. We do not retain the raw webhook body or
  affected App User IDs in the webhook inbox;
- pilot-enrolment status and timestamps, including a short-lived random purchase
  attempt identifier used to prevent two devices from consuming one pilot slot;
  and
- records needed to apply and audit GoGoPass benefits, including withdrawal-fee
  discounts, Quest point ledger entries and reversals, and the membership input
  used to calculate My Rating Score.

Payment-card details are collected by the applicable payment channel and are not
stored by GoGoCash. Depending on your platform, the payment channel is Apple App
Store, Google Play, or RevenueCat Web Billing using Stripe as its payment
gateway. ‹‹COUNSEL: confirm each party's controller/processor role and exact data
flow against the signed contracts and production dashboard configuration.››

### Purposes and legal bases

We use this data to provide and verify the paid membership and its benefits,
restore eligible purchases, prevent duplicate enrolment and benefit abuse,
support customers, reconcile provider events, maintain accounting and audit
records, and establish or defend legal claims. The proposed legal bases are
performance of contract, compliance with legal obligations, and our legitimate
interests in service security, fraud prevention, reconciliation, and legal
claims. ‹‹COUNSEL: confirm the final PDPA section 24 mapping and legitimate-
interest assessment.››

### Disclosure and international transfers

We disclose the relevant identifiers and subscription facts to RevenueCat and,
depending on the purchase platform, Apple, Google, or Stripe. These providers
may process data outside Thailand under their own infrastructure and contractual
safeguards. The final notice must identify the confirmed destination regions and
the PDPA transfer safeguard relied on for each provider.

### Retention, export, and account deletion

We retain membership, benefit, security, and billing-reconciliation records only
for the period stated in the complete Privacy Notice 3.2 and as needed for the
membership, accounting, fraud-prevention, legal-claim, and statutory-retention
purposes above. On account deletion, GoGoCash ends local benefit eligibility and
detaches the local account from the RevenueCat identifier where retention or
anonymisation is permitted or required. Customer data exports include a curated
GoGoPass membership and enrolment section; internal capacity, reserve, security
hashes, and purchase-attempt tokens are excluded.

Deleting a GoGoCash account does **not** cancel billing through Apple App Store,
Google Play, or web billing. You must manage or cancel the subscription through
the subscription-management link before deleting the account. A provider may
retain transaction records under its own legal obligations and privacy notice.

‹‹COUNSEL/PRIVACY OWNER: confirm exact retention periods and the vendor-side
RevenueCat erasure procedure before publication. Code currently performs the
local unlinking step; a production operations receipt is still required for any
provider-side request.››

## ข้อความสำหรับเผยแพร่ภาษาไทย

### ข้อมูลสมาชิกและการเรียกเก็บเงิน GoGoPass

หากคุณใช้ GoGoPass เราจะประมวลผลข้อมูลเท่าที่จำเป็นเพื่อยืนยันและจัดการสมาชิก
ของคุณบน iOS, Android และเว็บ ได้แก่

- รหัสผู้ใช้แอป RevenueCat แบบไม่เปิดเผยตัวตนซึ่งเชื่อมโยงกับบัญชี GoGoCash;
- รหัสสิทธิ์และผลิตภัณฑ์ แพลตฟอร์มหรือร้านค้าที่ซื้อ สภาพแวดล้อมจริงหรือ
  ทดสอบ สถานะสมาชิก เวลาซื้อครั้งแรก เวลาซื้อ เวลาหมดอายุและเวลาตรวจสอบ
  ล่าสุด ตัวบ่งชี้การต่ออายุ URL สำหรับจัดการสมาชิก และประวัติช่วงเวลาที่
  ยืนยันสิทธิ์แล้ว;
- รหัสและประเภทเหตุการณ์ webhook ของ RevenueCat ค่าแฮชทางเดียวของเนื้อหา
  ผลการประมวลผล และรหัสข้อผิดพลาดแบบจำกัด โดยเราไม่เก็บเนื้อหา webhook
  ต้นฉบับหรือรหัสผู้ใช้แอปที่เกี่ยวข้องไว้ในกล่องรับเหตุการณ์;
- สถานะและเวลาของการลงทะเบียนโครงการนำร่อง รวมถึงรหัสสุ่มอายุสั้นสำหรับความ
  พยายามซื้อ ซึ่งใช้ป้องกันไม่ให้อุปกรณ์สองเครื่องใช้สิทธิ์นำร่องช่องเดียวกัน;
  และ
- บันทึกที่จำเป็นต่อการให้และตรวจสอบสิทธิประโยชน์ GoGoPass เช่น ส่วนลดค่า
  ธรรมเนียมถอนเงิน รายการบัญชีคะแนน Quest และการย้อนรายการ ตลอดจนข้อมูลสมาชิก
  ที่ใช้คำนวณ My Rating Score

GoGoCash ไม่จัดเก็บรายละเอียดบัตรชำระเงิน ช่องทางชำระเงินจะแตกต่างตาม
แพลตฟอร์ม ได้แก่ Apple App Store, Google Play หรือ RevenueCat Web Billing ซึ่ง
ใช้ Stripe เป็นช่องทางรับชำระเงิน ‹‹ที่ปรึกษากฎหมาย: ยืนยันบทบาทผู้ควบคุม/
ผู้ประมวลผลข้อมูลและการไหลของข้อมูลจริงตามสัญญาและแดชบอร์ดที่ใช้จริง››

### วัตถุประสงค์และฐานกฎหมาย

เราใช้ข้อมูลนี้เพื่อให้บริการและยืนยันสมาชิกแบบชำระเงินและสิทธิประโยชน์ กู้คืน
รายการซื้อที่เข้าเงื่อนไข ป้องกันการลงทะเบียนซ้ำและการใช้สิทธิ์โดยมิชอบ ให้
ความช่วยเหลือลูกค้า กระทบยอดเหตุการณ์จากผู้ให้บริการ จัดทำบันทึกบัญชีและการ
ตรวจสอบ และก่อตั้ง ใช้ หรือยกข้อต่อสู้สิทธิเรียกร้อง ฐานกฎหมายที่เสนอคือการ
ปฏิบัติตามสัญญา การปฏิบัติตามกฎหมาย และประโยชน์โดยชอบด้วยกฎหมายด้านความ
ปลอดภัย การป้องกันทุจริต การกระทบยอด และสิทธิเรียกร้อง ‹‹ที่ปรึกษากฎหมาย:
ยืนยันการอ้างอิงมาตรา 24 และการประเมินประโยชน์โดยชอบด้วยกฎหมาย››

### การเปิดเผยและการโอนข้อมูลไปต่างประเทศ

เราเปิดเผยรหัสและข้อมูลการสมัครที่เกี่ยวข้องแก่ RevenueCat และตามแพลตฟอร์มที่
ซื้อ แก่ Apple, Google หรือ Stripe ผู้ให้บริการเหล่านี้อาจประมวลผลข้อมูลนอก
ประเทศไทยภายใต้โครงสร้างพื้นฐานและมาตรการตามสัญญาของตน ประกาศฉบับสมบูรณ์
ต้องระบุภูมิภาคปลายทางและมาตรการคุ้มครองการโอนข้อมูลตาม PDPA ที่ยืนยันแล้ว
สำหรับผู้ให้บริการแต่ละราย

### การเก็บรักษา การส่งออกข้อมูล และการลบบัญชี

เราเก็บบันทึกสมาชิก สิทธิประโยชน์ ความปลอดภัย และการกระทบยอดการเรียกเก็บเงิน
ตามระยะเวลาที่ระบุในประกาศความเป็นส่วนตัว 3.2 ฉบับสมบูรณ์ และเท่าที่จำเป็นต่อ
วัตถุประสงค์ด้านสมาชิก บัญชี การป้องกันทุจริต สิทธิเรียกร้อง และการเก็บรักษา
ตามกฎหมาย เมื่อลบบัญชี GoGoCash เราจะยุติสิทธิประโยชน์ในระบบของเราและแยกบัญชี
ออกจากรหัส RevenueCat เท่าที่กฎหมายอนุญาตหรือกำหนดให้เก็บแบบไม่ระบุตัวตน การ
ส่งออกข้อมูลของลูกค้าจะมีส่วนข้อมูลสมาชิกและการลงทะเบียน GoGoPass ที่คัดสรร
แล้ว แต่ไม่รวมข้อมูลความจุ เงินสำรอง ค่าแฮชด้านความปลอดภัย และรหัสความพยายามซื้อ

การลบบัญชี GoGoCash **ไม่ได้** ยกเลิกการเรียกเก็บเงินผ่าน Apple App Store,
Google Play หรือเว็บ คุณต้องจัดการหรือยกเลิกสมาชิกผ่านลิงก์จัดการสมาชิกก่อน
ลบบัญชี ผู้ให้บริการอาจต้องเก็บบันทึกธุรกรรมตามกฎหมายและประกาศความเป็นส่วนตัว
ของตน

‹‹ที่ปรึกษากฎหมาย/ผู้รับผิดชอบความเป็นส่วนตัว: ยืนยันระยะเวลาเก็บรักษาที่แน่นอน
และขั้นตอนลบข้อมูลฝั่ง RevenueCat ก่อนเผยแพร่ ปัจจุบันโค้ดดำเนินการแยกข้อมูล
ในระบบแล้ว แต่ยังต้องมีหลักฐานการปฏิบัติงานจริงสำหรับคำขอฝั่งผู้ให้บริการ››
