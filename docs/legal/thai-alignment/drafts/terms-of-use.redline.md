# Terms of Use v2.0 → v2.1 — Redline

Targeted amendments only. Clauses not listed here are unchanged and require no edit.
Apply each change to **both** the English and Thai halves of `termOfUseMarkdown.ts`.

Legend: ~~strikethrough~~ = delete · **bold** = insert

---

## C-01 · Header — version and date

**Why:** version bump, and the Privacy Notice must carry the same date so the pair is coherent.

```diff
- **Effective Date:** 15 July 2026
- **Version:** 2.0
+ **Effective Date:** ‹‹CONFIRM: same date as Privacy Notice v3.0››
+ **Version:** 2.1
```

Thai:
```diff
- **วันที่มีผลบังคับใช้:** 15 กรกฎาคม 2569
- **เวอร์ชัน:** 2.0
+ **วันที่มีผลบังคับใช้:** ‹‹ยืนยัน: วันเดียวกับประกาศความเป็นส่วนตัว ฉบับ 3.0››
+ **เวอร์ชัน:** 2.1
```

---

## C-02 · §1 — internal naming inconsistency + entity registration number

**Why:** the document is titled "Terms of Use" but its first sentence calls itself "Terms of Service", and both route names exist. Pick one label. Separately, the juristic person registration number is absent — expected on a Thai commercial site and needed so users can verify who they are contracting with.

**EN §1, paragraph 1:**
```diff
- These Terms of Service ("**Terms**") govern your use of the GoGoCash service
+ These Terms of Use ("**Terms**") govern your use of the GoGoCash service
```

**EN §1, paragraph 2:**
```diff
- The Service is operated by **ห้างหุ้นส่วนจำกัด โกโกโฮลดิ้ง ประเทศไทย / GOGO HOLDING
- Thailand Limited Partnership** ("**GoGoCash**", "**we**", "**our**", "**us**"),
- a limited partnership registered in Thailand.
+ The Service is operated by **ห้างหุ้นส่วนจำกัด โกโกโฮลดิ้ง ประเทศไทย / GOGO HOLDING Thailand Limited Partnership** ("**GoGoCash**", "**we**",
+ "**our**", "**us**"), a limited partnership (ห้างหุ้นส่วนจำกัด) registered in Thailand under
+ juristic person registration number 0323568000161, with its
+ registered office at 536/3 Sangkha, Surin 32150, Thailand.
```

**TH §1, paragraph 1:**
```diff
- เงื่อนไขการให้บริการนี้ ("**เงื่อนไข**") กำกับการใช้บริการ GoGoCash ของคุณ
+ เงื่อนไขการใช้งานนี้ ("**เงื่อนไข**") กำกับการใช้บริการ GoGoCash ของคุณ
```

**TH §1, paragraph 2:**
```diff
- บริการนี้ดำเนินการโดย **ห้างหุ้นส่วนจำกัด โกโกโฮลดิ้ง ประเทศไทย / GOGO HOLDING
- Thailand Limited Partnership** ("**GoGoCash**" "**เรา**" "**ของเรา**" "**พวกเรา**")
- ซึ่งเป็นห้างหุ้นส่วนจำกัดจดทะเบียนในประเทศไทย
+ บริการนี้ดำเนินการโดย **ห้างหุ้นส่วนจำกัด โกโกโฮลดิ้ง ประเทศไทย / GOGO HOLDING Thailand Limited Partnership** ("**GoGoCash**" "**เรา**"
+ "**ของเรา**" "**พวกเรา**") ซึ่งเป็นห้างหุ้นส่วนจำกัดจดทะเบียนในประเทศไทย
+ เลขทะเบียนนิติบุคคล 0323568000161 สำนักงานจดทะเบียนตั้งอยู่ที่
+ 536/3 อำเภอสังขะ จังหวัดสุรินทร์ 32150 ประเทศไทย
```

> **RESOLVED.** The entity conflict is settled: the **Terms of Use were correct** and the Privacy Policy was wrong. The operating entity is a **limited partnership (ห้างหุ้นส่วนจำกัด)**, not a company limited, registration number **0323568000161**.
>
> Verification performed: the number passes the Thai mod-11 juristic-person checksum, and its structural digits are internally consistent — `d2–d3 = 32` (Surin province, matching the registered address) and `d4 = 3` (limited partnership, matching the legal form). Three independent signals agree.
>
> Remaining item, non-blocking: the registered address as supplied — *536/3 Sangkha, Surin 32150* — omits the **ตำบล (sub-district)**. Sangkha (สังขะ) is the *อำเภอ*. A registered address printed in a legal notice should match the DBD record character-for-character, so confirm the full Thai postal form (บ้านเลขที่ / หมู่ที่ / ตำบล / อำเภอ / จังหวัด / รหัสไปรษณีย์) and correct both documents if it differs.

---

## C-03 · §3.1 — age of majority ⚠️ highest-priority substantive fix

**Why:** the age of majority in Thailand is **20** (Civil and Commercial Code s.19), not 18. A person aged 18–19 who is not sui juris cannot make a binding contract without their guardian's consent, so every such account is on a voidable contract. PDPA s.20 separately requires the consent of the holder of parental power where consent is the processing basis.

**EN §3:**
```diff
- 1. Be at least 18 years of age and legally capable of entering into a binding
-    contract under Thai law;
+ 1. Be at least 20 years of age, being the age of majority under the Civil and
+    Commercial Code, or otherwise have attained legal capacity, and be legally
+    capable of entering into a binding contract under Thai law;
```

**TH §3:**
```diff
- 1. มีอายุไม่ต่ำกว่า 18 ปี และมีความสามารถตามกฎหมายไทยในการเข้าทำสัญญาที่มีผลผูกพัน
+ 1. มีอายุไม่ต่ำกว่า 20 ปีบริบูรณ์ ซึ่งเป็นอายุที่บรรลุนิติภาวะตามประมวลกฎหมายแพ่งและ
+    พาณิชย์ หรือบรรลุนิติภาวะแล้วด้วยเหตุอื่น และมีความสามารถตามกฎหมายไทยในการเข้าทำ
+    สัญญาที่มีผลผูกพัน
```

**Engineering dependency:** the sign-up flow must enforce this. Add an age attestation at registration and gate account creation on it.

---

## C-04 · §5.5 — new sub-clause: Cashback is not stored value

**Why:** you hold a balance and pay out to PromptPay. That superficially resembles e-money under the Payment Systems Act B.E. 2560. It almost certainly is not — users never deposit funds, and the balance is unspent commission you already owe them — but the reasoning should be on the record rather than left to inference. §14 currently asserts the conclusion without the premise.

**Insert at the end of EN §5.5:**
> - Cashback is a marketing reward funded entirely from commission we receive from Affiliate Networks. You never deposit, top up, or transfer funds to us. Your Cashback balance is a record of a reward owed to you — it is **not a deposit, not stored value that you have funded, and not electronic money** under the Payment Systems Act B.E. 2560. We do not hold customer funds, and we do not provide payment services.

**Insert at the end of TH §5.5:**
> - เงินคืนเป็นรางวัลทางการตลาดซึ่งมีที่มาจากค่าคอมมิชชันที่เราได้รับจากเครือข่ายพันธมิตรทั้งหมด คุณไม่เคยฝาก เติมเงิน หรือโอนเงินมายังเรา ยอดเงินคืนของคุณเป็นเพียงบันทึกรางวัลที่เราค้างจ่ายให้คุณ ซึ่ง**มิใช่เงินฝาก มิใช่มูลค่าที่เก็บไว้ล่วงหน้าที่คุณเป็นผู้เติม และมิใช่เงินอิเล็กทรอนิกส์** ตามพระราชบัญญัติระบบการชำระเงิน พ.ศ. 2560 เราไม่ได้ถือครองเงินของลูกค้า และไม่ได้ให้บริการการชำระเงิน

---

## C-05 · §5.6 — inactive account forfeiture ⚠️ unfair-terms exposure

**Why:** forfeiting Cashback the user has already earned — and that you have already been paid for by the Affiliate Network — is the clause most exposed under the Unfair Contract Terms Act B.E. 2540. A term letting a business retain accrued consumer value can be reduced by a court to what is fair and reasonable. Your own hedge, *"เท่าที่กฎหมายไทยอนุญาต"*, already concedes the risk. Pay it out instead of keeping it; you lose nothing you were entitled to.

**Replace EN §5.6 entirely:**
> ### 5.6 Inactive Accounts
>
> If your Account has had no log-in or qualifying activity for 24 consecutive months, we will notify you at your registered email address and give you a further 60 days to log in.
>
> If the Account remains inactive after that period, we may close it. **Before closing it, we will pay any Confirmed Cashback to your verified withdrawal method.** Where the balance is below the minimum withdrawal threshold, or where we cannot pay it because you have not provided or verified a withdrawal method and do not respond to our notice, we will hold the balance for you and release it on request for **‹‹CONFIRM: 5 years — align with the statutory limitation period on the advice of counsel››** from the date of closure.
>
> We do not forfeit Confirmed Cashback that you have earned.

**Replace TH §5.6 entirely:**
> ### 5.6 บัญชีที่ไม่มีการเคลื่อนไหว
>
> หากบัญชีของคุณไม่มีการเข้าสู่ระบบหรือกิจกรรมที่เข้าเงื่อนไขเป็นเวลา 24 เดือนติดต่อกัน เราจะแจ้งให้คุณทราบทางอีเมลที่ลงทะเบียนไว้ และให้เวลาคุณอีก 60 วันในการเข้าสู่ระบบ
>
> หากบัญชียังคงไม่มีการเคลื่อนไหวหลังพ้นกำหนดดังกล่าว เราอาจปิดบัญชี **โดยก่อนปิดบัญชี เราจะจ่ายเงินคืนที่ยืนยันแล้วเข้าช่องทางการถอนที่ได้รับการยืนยันของคุณ** ในกรณีที่ยอดคงเหลือต่ำกว่ายอดถอนขั้นต่ำ หรือในกรณีที่เราไม่สามารถจ่ายเงินได้เพราะคุณยังไม่ได้ให้หรือยืนยันช่องทางการถอนและไม่ตอบกลับการแจ้งของเรา เราจะเก็บรักษายอดคงเหลือไว้ให้คุณและจ่ายคืนเมื่อคุณร้องขอ เป็นเวลา **‹‹ยืนยัน: 5 ปี — ให้สอดคล้องกับอายุความตามคำแนะนำของที่ปรึกษากฎหมาย››** นับแต่วันที่ปิดบัญชี
>
> เราไม่ริบเงินคืนที่ยืนยันแล้วซึ่งคุณได้รับสิทธิ์ไปแล้ว

---

## C-06 · §11 — align cross-reference with the renamed Privacy Notice

```diff
- Your use of the Service is also governed by our **[Privacy Policy](https://gogocash.co/privacy-policy)**,
- which describes how we handle your personal data in compliance with the Thailand
- Personal Data Protection Act B.E. 2562. By using the Service, you acknowledge the
- Privacy Policy. Consent to specific data processing (including GoGoSense) is
- collected separately, in the app.
+ Your use of the Service is also governed by our **[Privacy Notice](https://gogocash.co/privacy-policy)**,
+ which describes how we handle your personal data in compliance with the Personal
+ Data Protection Act B.E. 2562. Consent to specific data processing — including
+ GoGoSense, product analytics, and marketing — is collected separately in the app,
+ and is never implied by your acceptance of these Terms. **Where these Terms and
+ the Privacy Notice conflict on a matter of personal data protection, the Privacy
+ Notice prevails.**
```

**TH §11:**
```diff
- การใช้บริการของคุณอยู่ภายใต้ **[นโยบายความเป็นส่วนตัว](https://gogocash.co/privacy-policy)** ของเราด้วย ...
+ การใช้บริการของคุณอยู่ภายใต้ **[ประกาศความเป็นส่วนตัว](https://gogocash.co/privacy-policy)**
+ ของเราด้วย ซึ่งอธิบายวิธีที่เราจัดการข้อมูลส่วนบุคคลของคุณตามพระราชบัญญัติคุ้มครองข้อมูล
+ ส่วนบุคคล พ.ศ. 2562 ความยินยอมสำหรับการประมวลผลข้อมูลเฉพาะเรื่อง ซึ่งรวมถึง GoGoSense
+ การวิเคราะห์ผลิตภัณฑ์ และการตลาด จะถูกขอแยกต่างหากในแอปพลิเคชัน และจะไม่ถือว่าเกิดขึ้น
+ โดยปริยายจากการที่คุณยอมรับเงื่อนไขนี้ **ในกรณีที่เงื่อนไขนี้ขัดหรือแย้งกับประกาศความเป็น
+ ส่วนตัวในเรื่องที่เกี่ยวกับการคุ้มครองข้อมูลส่วนบุคคล ให้ใช้ประกาศความเป็นส่วนตัวบังคับ**
```

---

## C-07 · §12 — notice period 14 → 30 days

**Why:** consistency with the Privacy Notice's 30 days, and closer to Thai consumer-contract practice. Low cost, removes an argument.

```diff
- Material changes will be notified to you at least 14 days before they take effect,
+ Material changes will be notified to you at least 30 days before they take effect,
```

```diff
- การเปลี่ยนแปลงที่เป็นสาระสำคัญจะแจ้งให้คุณทราบล่วงหน้าอย่างน้อย 14 วันก่อนมีผลบังคับใช้
+ การเปลี่ยนแปลงที่เป็นสาระสำคัญจะแจ้งให้คุณทราบล่วงหน้าอย่างน้อย 30 วันก่อนมีผลบังคับใช้
```

---

## C-08 · New §17 — Taxes *(renumber existing §17–19 to §18–20)*

**Why:** Cashback may be assessable income under the Revenue Code. Silence invites the argument that you assumed the obligation.

**EN — new section:**
> ## 17. Taxes
>
> You are responsible for determining and meeting any tax obligation arising from Cashback you receive. We do not provide tax advice. Where the Revenue Code or another applicable law requires us to withhold tax or report a payment, we will do so and will make the relevant documentation available to you.

**TH — new section:**
> ## 17. ภาษี
>
> คุณมีหน้าที่พิจารณาและปฏิบัติตามภาระภาษีใด ๆ ที่เกิดจากเงินคืนที่คุณได้รับ เราไม่ได้ให้คำแนะนำด้านภาษี ในกรณีที่ประมวลรัษฎากรหรือกฎหมายอื่นที่ใช้บังคับกำหนดให้เราต้องหักภาษี ณ ที่จ่าย หรือรายงานการจ่ายเงิน เราจะดำเนินการดังกล่าวและจัดเตรียมเอกสารที่เกี่ยวข้องให้คุณ

---

## C-09 · §17 → §18 — complaints procedure and jurisdiction

**Why:** two problems. (1) *"exclusive jurisdiction"* / *"เขตอำนาจเด็ดขาด"* overstates — under the Consumer Case Procedure Act B.E. 2551 a consumer may file in the court of their own domicile, and you cannot contract that away. The existing carve-out mostly saves the clause, but the word "exclusive" is the part a regulator would object to. (2) There is no complaint-handling commitment; your competitor benchmark commits to 30 business days.

**Replace EN §17 (renumbered §18) entirely:**
> ## 18. Complaints, Governing Law, and Disputes
>
> **Complaints.** If you have a complaint, contact us at **support@gogocash.co** with the relevant details. We will acknowledge your complaint within **7 days** and respond substantively within **30 days** of receiving the information we need. If we need longer because the matter is complex, we will tell you why and when you can expect a response, which will be no later than **60 days** from your original complaint.
>
> **Governing law.** These Terms are governed by the laws of the Kingdom of Thailand.
>
> **Disputes.** Any dispute arising out of or in connection with these Terms shall be submitted to the courts of Thailand. ~~exclusive jurisdiction~~ **Nothing in this Section limits your right as a consumer to bring proceedings in the court of your own domicile under the Consumer Case Procedure Act B.E. 2551, or to pursue any other remedy available to you under Thai consumer protection law.**

**Replace TH §17 (renumbered §18) entirely:**
> ## 18. การร้องเรียน กฎหมายที่ใช้บังคับ และข้อพิพาท
>
> **การร้องเรียน** หากคุณมีข้อร้องเรียน โปรดติดต่อเราที่ **support@gogocash.co** พร้อมรายละเอียดที่เกี่ยวข้อง เราจะตอบรับข้อร้องเรียนของคุณภายใน **7 วัน** และตอบกลับในเนื้อหาภายใน **30 วัน** นับแต่ได้รับข้อมูลที่จำเป็น หากเราต้องใช้เวลานานกว่านั้นเพราะเรื่องมีความซับซ้อน เราจะแจ้งเหตุผลและกำหนดเวลาที่คุณจะได้รับคำตอบ ซึ่งจะไม่เกิน **60 วัน** นับแต่วันที่คุณร้องเรียนครั้งแรก
>
> **กฎหมายที่ใช้บังคับ** เงื่อนไขนี้อยู่ภายใต้กฎหมายของราชอาณาจักรไทย
>
> **ข้อพิพาท** ข้อพิพาทใด ๆ ที่เกิดขึ้นจากหรือเกี่ยวข้องกับเงื่อนไขนี้ให้เสนอต่อศาลไทย **ทั้งนี้ ไม่มีข้อความใดในข้อนี้จำกัดสิทธิของคุณในฐานะผู้บริโภคที่จะฟ้องคดีต่อศาลที่คุณมีภูมิลำเนาตามพระราชบัญญัติวิธีพิจารณาคดีผู้บริโภค พ.ศ. 2551 หรือใช้สิทธิเยียวยาอื่นใดที่กฎหมายคุ้มครองผู้บริโภคของไทยกำหนดไว้**

---

## C-10 · §19 → §20 — contact block

```diff
- **ห้างหุ้นส่วนจำกัด โกโกโฮลดิ้ง ประเทศไทย / GOGO HOLDING Thailand Limited Partnership**
+ **ห้างหุ้นส่วนจำกัด โกโกโฮลดิ้ง ประเทศไทย / GOGO HOLDING Thailand Limited Partnership**
+ Juristic person registration no.: 0323568000161
+ Registered address: 536/3 Sangkha, Surin 32150, Thailand

  Email: **support@gogocash.co**
  Privacy: **dpo@gogocash.co**
  Website: **gogocash.co**
```

---

## Unchanged and deliberately so

Recording these so a reviewer knows they were considered, not overlooked.

| Clause | Why left alone |
|---|---|
| §6.2 — Cashback not conditional on GoGoSense | Well drafted. Pre-empts a coercion argument under PDPA s.19 (consent must be freely given). Do not weaken. |
| §7 — no personal data to Affiliate Networks | Accurate against the ClickID implementation, and a genuine data-minimisation selling point. |
| §15 — liability cap | The carve-out for consumer law, PDPA, fraud, and wilful misconduct is correctly drafted. The THB 10,000 floor may still be read down under the Unfair Contract Terms Act, but the clause is honest about its own limits. **See the entity note below — this clause matters more than it would for a company limited.** |

> **Entity-form consequence — read this.** Now that the entity is confirmed as a **ห้างหุ้นส่วนจำกัด**, one structural fact follows that would not apply to a บริษัทจำกัด. Under the Civil and Commercial Code, a limited partnership has two classes of partner, and the **managing partner (หุ้นส่วนผู้จัดการ) must be drawn from the unlimited-liability class** (s.1087). That partner is personally liable, without limit, for the partnership's obligations.
>
> Practically: PDPA administrative fines (up to THB 5 million), PDPA civil damages including punitive damages of up to twice actual damages, and consumer claims are **not ring-fenced by the entity**. They reach the managing partner's personal assets.
>
> This is not a drafting issue and there is nothing to change in these documents — but it is the reason the compliance items in this redline are worth doing properly rather than approximately, and it may be worth asking counsel whether converting to a บริษัทจำกัด is proportionate as the user base grows. Flagging it because it is a material fact about personal exposure that follows directly from the entity you just confirmed, and it is easy to not realise.
| §16 — indemnification | Likely unenforceable against a consumer in Thailand, but harmless. Do not rely on it in practice. |
| §18 — Thai version prevails | Correct and consumer-protective. Keep. |
| §8 — acceptable use | Cites PDPA and the Computer-Related Crime Act correctly. |

---

## Placeholder register — every `‹‹…››` token above

Publication must be blocked until all are resolved. These are deliberately loud and greppable, unlike the silent `[Insert URL]` markers currently live in the Privacy Policy.

```bash
grep -rn '‹‹' .
```

| Token | Owner | Blocking? |
|---|---|---|
| ~~Entity + legal form + 13-digit reg. no.~~ | ~~Founder / DBD record~~ | ✅ **RESOLVED** — ห้างหุ้นส่วนจำกัด โกโกโฮลดิ้ง ประเทศไทย, `0323568000161`, checksum verified |
| Registered address — confirm the ตำบล against the DBD record | Founder | No — inserted as supplied, verify before publication |
| Effective date (both documents, same date) | Founder | Yes |
| DPO Option A or B in Privacy Notice §2.1 | Thai counsel | Yes |
| Cookie settings URL — needs a real granular panel first | Engineering | Yes |
| Processor table — verify against production; confirm Stripe's role; add LINE / Telegram / SMS provider if used | Engineering | Yes |
| Cross-border destination regions — 8 rows | Engineering / DevOps | Yes |
| Subprocessor page URL | Engineering | No — recommended |
| Dormant balance holding period in C-05 | Thai counsel | Yes |

---

## Engineering work this creates

| Item | Change |
|---|---|
| Sign-up | Enforce age **20**; add an age attestation checkbox |
| Cookie banner | Build a real granular settings panel — 4 categories, non-essential off by default. Today "Cookie Settings" is wired to the decline path and navigates to a Learn anchor. |
| Consent records | Confirm the append-only consent log captures notice version, timestamp, and channel per grant — needed for the §6 row-12 retention commitment |
| Legal source files | Replace `privacyPolicyMarkdown.ts`; patch `termOfUseMarkdown.ts`; verify `/term-of-use`, `/terms-of-service`, `/privacy-policy` all render the updated text |
| Parity tests | `customer-terms-of-service-parity.test.ts` and `legalMarkdown.test.ts` will need updating |
| Data export | Already implemented and already cited in the Notice (24h signed URL) — no change |
