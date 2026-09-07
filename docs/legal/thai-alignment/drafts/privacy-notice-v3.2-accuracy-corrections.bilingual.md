# Privacy Notice 3.2 — accuracy corrections (counsel working draft)

**Status:** working draft, NOT live product copy.
**Supersedes:** nothing. This is a set of redlines to fold into a complete
Privacy Notice 3.2, alongside
[`privacy-notice-v3.2-gogopass-addendum.bilingual.md`](./privacy-notice-v3.2-gogopass-addendum.bilingual.md).
**Effective date:** ‹‹FOUNDER/COUNSEL CONFIRM››

## Why this draft exists

Privacy Notice 3.1 is live on `origin/production`. A code-versus-notice
reconciliation found statements in it that the implementation contradicts. These
are not drafting preferences — each one is a factual claim a data subject or the
PDPC could check against behaviour.

This file does not edit the live notice. `apps/api/src/legal-documents/legal-baseline-hashes.ts`
pins `PRIVACY_3_1_CONTENT_SHA256` to the reviewed bytes, and
[`README.md`](./README.md) states the rule directly: *"Do not edit a previously
published bundled baseline in place."* Changing the live string would either
break the pin or require silently re-pinning it, which would present unreviewed
text as reviewed. So the corrections are staged here for the Legal Management
publish flow.

**Every item below is a code finding, not a legal opinion.** Section numbers
follow the existing notice. Counsel decides the wording that discharges the
obligation; this draft proposes wording that is at least *true*.

---

## C-01 — Feature name does not match the product (§1, §3, §4.4, §6 row 6, §8)

**Severity: correct before anything else.** The notice discloses the feature as
"GoGoSense" throughout. The product calls it **GoGoTrack** — `title: "GoGoTrack"`
in `apps/app/src/screens/CustomerGoGoTrackScreen.tsx:89`, and "GoGoTrack" appears
**zero times** in `apps/app/src/legal/privacyNoticeMarkdown.ts`. A data subject
reading the notice has no way to connect it to the feature they were asked to
enable, which defeats the purpose of disclosing it.

**Resolved: rename to GoGoTrack throughout both language bodies.**

The alternative would have been dual naming — "GoGoTrack (previously
GoGoSense)" — which is necessary if stored consent evidence refers to GoGoSense,
because `pdpa-consent.consentText` records the verbatim wording the person was
shown and that is the evidence of what they agreed to. It does not:
"GoGoSense" appears **only** in `apps/app/src/legal/*` and
`docs/legal/thai-alignment/`, with no occurrence in `apps/app/src/pdpa/`,
`apps/app/src/components/`, or `packages/`. So no consent row names the feature
GoGoSense, and a straight rename loses no evidentiary continuity.

Affected occurrences (EN): lines 13, 43, 81, 83, 89, 126, 155, 157, 160, 161.
Affected occurrences (TH): lines 392, 421, 459, 461, 467, 504, 533, 535, 538, 539.

A regression test should pin the notice's feature name to the UI's feature name,
so this cannot drift again.

---

## C-02 — §6 row 6 overstates deletion

The notice says unlinked detection data is **discarded**. It is not discarded.
Per `knowledge/compliance/gototrack-detection-data.md`, an unmatched observation
is *redacted* — the server stores no `package_name`, `url`, or
`notification_text` — and the row itself survives until a 90-day Mongo TTL
removes it. Redaction is a real and good minimisation, but it is not discarding,
and the honest version is still defensible.

**EN — before**

> | 6 | Operate GoGoSense partner detection | 4.4 | **Consent** — s.19, collected separately in-app | Retained only for the Cashback attribution window; detection data not linked to an activation is discarded |

**EN — after**

> | 6 | Operate GoGoTrack partner detection | 4.4 | **Consent** — s.19, collected separately in-app | **90 days** from the observation. Where an observation does not match a Partner, no application identifier, URL, or notification text is stored at all, and the remaining record is deleted automatically at 90 days |

**TH — before**

> | 6 | ให้ GoGoSense ตรวจจับแอปพันธมิตร | 4.4 | **ความยินยอม** — ม.19 ขอแยกต่างหากในแอปพลิเคชัน | เก็บเฉพาะภายในช่วงเวลาการระบุแหล่งที่มาของเงินคืน ข้อมูลการตรวจจับที่ไม่เชื่อมโยงกับการเปิดใช้งานจะถูกทิ้ง |

**TH — after**

> | 6 | ให้ GoGoTrack ตรวจจับแอปพันธมิตร | 4.4 | **ความยินยอม** — ม.19 ขอแยกต่างหากในแอปพลิเคชัน | **90 วัน** นับแต่เวลาที่ตรวจจับ ในกรณีที่การตรวจจับไม่ตรงกับพันธมิตร เราไม่จัดเก็บตัวระบุแอปพลิเคชัน URL หรือข้อความแจ้งเตือนใด ๆ เลย และระเบียนส่วนที่เหลือจะถูกลบโดยอัตโนมัติเมื่อครบ 90 วัน |

Worth stating the 90 days plainly rather than "the attribution window": the
window is *derived* (30-day tracking + 30-day confirmation, both already
disclosed to customers, plus 30 days of dispute slack), so naming the number
costs nothing and is checkable.

**Retention caveat that must be resolved before publishing this.** The TTL only
deletes rows carrying `expires_at`, which means rows written before #973 never
expire until `backfill-gototrack-detection-retention.ts` has run *in that
environment*. **Whether it has run in production is unverified** (blocked on
prod access, see issue #2214). Do not publish a 90-day retention claim for
production until that is confirmed — a notice promising deletion that does not
happen is worse than the current vague wording.

---

## C-03 — §4.4 understates what is transmitted (screenshot recovery)

**EN, current:**

> **GoGoSense does not read, collect, or transmit** your screen contents,
> keystrokes, browsing history, messages, contacts, files, or the content of any
> Partner application. Detection occurs **on your device**; only the three fields
> listed above are transmitted to us, and only when you choose to activate
> Cashback.

The screenshot-recovery path contradicts the second sentence. `POST
/gototrack/screenshot` creates a `gogosense_screenshot_jobs` row, and the
document holds **`extracted_text`** — OCR of the screenshot. That is more than
the three listed fields, and it is screen content.

Two mitigating facts, both worth keeping in the wording:

- It is **user-initiated**. The route is only reachable when the member submits a
  screenshot, and it fails closed unless `enabled === true` and
  `screenshot_recovery_enabled !== false` (`gototrack.service.ts`, #953).
- The app does not read the screen autonomously. The "does not read your screen
  contents" half of the sentence remains true for the detector itself.

So this is an under-disclosure, not a false denial. Proposed replacement:

> **GoGoTrack does not read, collect, or transmit** your screen contents,
> keystrokes, browsing history, messages, contacts, files, or the content of any
> Partner application. Detection happens **on your device**, and only the three
> fields listed above are transmitted to us when you activate Cashback.
>
> **Screenshot recovery is separate and you start it.** If a Cashback session was
> not recorded, you may choose to send us a screenshot as evidence. When you do,
> we receive the image and the text read from it, and we use both only to
> reconstruct that one Cashback claim. It is deleted automatically after
> ‹‹CONFIRM: 24 hours per SCREENSHOT_JOB_TTL_MS — see note below››.

**Retention note:** `SCREENSHOT_JOB_TTL_MS` is 24 hours and the service reads
through `expires_at: { $gt: now }`, so a job is unusable after a day — but until
the fix on branch `claude/pdpa-p0-retention-and-anonymize`, the row carried no
TTL index and the OCR text was retained indefinitely. Confirm the fix is deployed
before publishing a deletion claim here.

TH equivalent still to be drafted once counsel settles the EN wording.

---

## C-04 — §7 states an identifier is not shared, and it is

**Severity: highest of this set.** §7 currently says:

> **We do not disclose your name, email address, telephone number, or device
> identifier to Affiliate Networks or Partners for attribution purposes.** The
> ClickID is the only link, and only we hold the mapping between a ClickID and an
> Account.

The second sentence is false as written. Outbound tracked links carry the account
identifier itself:

```
tracked.searchParams.set('aff_sub', `user_id:${userObjectId.toHexString()}`)
```

at `apps/api/src/involve/involve.service.ts:1109` and `:1230`, and conversion
postbacks echo it back (`:3175`). The affiliate network therefore holds the
Mongo account id, not an opaque per-click token, so it is not true that "only we
hold the mapping".

**This needs a product decision before wording.** Two routes:

- **Preferred (Option B — Notice Alignment):** Disclose that a pseudonymous
  internal account identifier (`user_id:<ObjectId>`) is transmitted to Affiliate
  Networks (Involve Asia, Optimise, Accesstrade) for attribution and
  reconciliation, confirm that direct personal contact data (name, email,
  telephone) is never shared, and drop the "only we hold the mapping" sentence.
- **Alternative (Option A — Code Architecture Migration):** Replace `aff_sub`
  with an opaque per-click identifier that only GoGoCash can resolve to an
  account. Blast radius: migration of conversion ingest across Involve,
  Optimise, and Accesstrade, historical query compatibility, and a dual-read
  window.

Below are the **Option B** redlines staged for Privacy Notice 3.2:

### §7 (Cashback Attribution)

**EN — before** (3.1)

> 1. You activate a Cashback session for a Partner. We generate a **ClickID** — an opaque identifier that carries no personal data.
> 2. You are directed to the Partner. The ClickID travels with you.
> 3. If you complete a purchase, the Partner reports the transaction to the Affiliate Network, referencing the ClickID.
> 4. The Affiliate Network confirms the Eligible Purchase and reports it to us, again referencing only the ClickID.
> 5. We match the ClickID to your Account internally and credit the Cashback.
>
> **We do not disclose your name, email address, telephone number, or device identifier to Affiliate Networks or Partners for attribution purposes.** The ClickID is the only link, and only we hold the mapping between a ClickID and an Account.

**EN — after** (Option B)

> 1. You activate a Cashback session for a Partner. We generate a session **ClickID** and assign a pseudonymous internal account reference (`user_id:<id>`).
> 2. You are directed to the Partner. The ClickID and pseudonymous account reference travel with you in the tracking link.
> 3. If you complete a purchase, the Partner reports the transaction to the Affiliate Network, referencing these identifiers.
> 4. The Affiliate Network confirms the Eligible Purchase and reports it to us, referencing the ClickID and pseudonymous reference.
> 5. We match the reference to your Account internally and credit the Cashback.
>
> **We do not disclose your name, email address, or telephone number to Affiliate Networks or Partners for attribution purposes.** We disclose only the session ClickID and pseudonymous internal account reference necessary to attribute and reconcile your Cashback.

**TH — before** (3.1)

> 1. ท่านเปิดใช้งานเซสชันเงินคืนสำหรับพันธมิตร เราจะสร้าง **ClickID** ซึ่งเป็นรหัสที่ไม่ระบุตัวตนและไม่มีข้อมูลส่วนบุคคล
> 2. ท่านจะถูกนำทางไปยังพันธมิตร โดย ClickID จะเดินทางไปพร้อมกับท่าน
> 3. หากท่านทำการซื้อเสร็จสมบูรณ์ พันธมิตรจะรายงานธุรกรรมไปยังเครือข่ายพันธมิตรโดยอ้างอิง ClickID
> 4. เครือข่ายพันธมิตรจะยืนยันการซื้อที่เข้าเงื่อนไขและรายงานกลับมายังเรา โดยอ้างอิงเฉพาะ ClickID เท่านั้น
> 5. เราจะจับคู่ ClickID กับบัญชีของท่านเป็นการภายในและบันทึกเงินคืนให้
>
> **เราไม่เปิดเผยชื่อ อีเมล หมายเลขโทรศัพท์ หรือรหัสอุปกรณ์ของท่านแก่เครือข่ายพันธมิตรหรือร้านพันธมิตรเพื่อวัตถุประสงค์ในการระบุแหล่งที่มา** ClickID เป็นเพียงการเชื่อมโยงเดียว และมีเพียงเราเท่านั้นที่ถือครองการจับคู่ระหว่าง ClickID กับบัญชี

**TH — after** (Option B)

> 1. ท่านเปิดใช้งานเซสชันเงินคืนสำหรับพันธมิตร เราจะสร้างรหัสเซสชัน **ClickID** และกำหนดรหัสอ้างอิงบัญชีภายในแบบนามแฝง (`user_id:<id>`)
> 2. ท่านจะถูกนำทางไปยังพันธมิตร โดย ClickID และรหัสอ้างอิงบัญชีแบบนามแฝงจะเดินทางไปพร้อมกับท่านในลิงก์ติดตาม
> 3. หากท่านทำการซื้อเสร็จสมบูรณ์ พันธมิตรจะรายงานธุรกรรมไปยังเครือข่ายพันธมิตรโดยอ้างอิงรหัสดังกล่าว
> 4. เครือข่ายพันธมิตรจะยืนยันการซื้อที่เข้าเงื่อนไขและรายงานกลับมายังเรา โดยอ้างอิง ClickID และรหัสอ้างอิงแบบนามแฝง
> 5. เราจะจับคู่รหัสอ้างอิงกับบัญชีของท่านเป็นการภายในและบันทึกเงินคืนให้
>
> **เราไม่เปิดเผยชื่อ อีเมล หรือหมายเลขโทรศัพท์ของท่านแก่เครือข่ายพันธมิตรหรือร้านพันธมิตรเพื่อวัตถุประสงค์ในการระบุแหล่งที่มา** เราเปิดเผยเฉพาะ ClickID ของเซสชันและรหัสอ้างอิงบัญชีภายในแบบนามแฝงเท่าที่จำเป็นเพื่อระบุแหล่งที่มาและกระทบยอดเงินคืนของท่าน

### §10.2 (Independent Controllers — Affiliate Networks)

**EN — before** (3.1)

> - **Affiliate Networks** — Involve Asia, Optimise, TikTok Shop CPS. They receive the ClickID and transaction reference only, as described in Section 7.

**EN — after** (Option B)

> - **Affiliate Networks** — Involve Asia, Optimise, Accesstrade, TikTok Shop CPS. They receive the ClickID, pseudonymous internal account reference, and transaction reference solely for attribution and reconciliation as described in Section 7.

**TH — before** (3.1)

> - **เครือข่ายพันธมิตร** — Involve Asia, Optimise, TikTok Shop CPS โดยจะได้รับเฉพาะ ClickID และหมายเลขอ้างอิงธุรกรรมตามที่อธิบายไว้ในข้อ 7 เท่านั้น

**TH — after** (Option B)

> - **เครือข่ายพันธมิตร** — Involve Asia, Optimise, Accesstrade, TikTok Shop CPS โดยจะได้รับ ClickID รหัสอ้างอิงบัญชีภายในแบบนามแฝง และหมายเลขอ้างอิงธุรกรรมเพื่อวัตถุประสงค์ในการระบุแหล่งที่มาและกระทบยอดตามที่อธิบายไว้ในข้อ 7

---

## C-05 — §2.1 is silent on section 41 while the programme record said "appointed"

Three sources disagreed (#2224). `EPIC.md` listed "Option A (appointed)"; live 3.1 §2.1 is headed "Privacy contact" and drops the appointment sentence; `apps/app/src/legal/legalMarkdown.integration.test.ts:128` pins "has not appointed a DPO". The counsel draft still carried both options.

Resolved on the facts in [`../pdpa-section-41-dpo-assessment.md`](../pdpa-section-41-dpo-assessment.md): 760 registered data subjects at 2026-07-28 against the 100,000 large-scale threshold, and §4.6 declares no section 26 collection. Position recorded: **not appointed, privacy contact maintained** (Option B). `EPIC.md` and the counsel draft now say the same. The live heading is already right. The body should state the assessment rather than stay silent, so a data subject can see the section 41 question was considered.

**EN — before** (3.1)

For privacy and data subject requests, contact us at **dpo@gogocash.co** or at the registered address above, marked for the attention of the privacy contact.

**EN — after**

We have assessed our processing against PDPA section 41 and concluded that we are not currently required to appoint a Data Protection Officer. We nonetheless maintain a dedicated privacy contact at **dpo@gogocash.co** or at the registered address above, marked for the attention of the privacy contact, and we review this assessment whenever our processing activities materially change.

**TH — before** (3.1)

สำหรับเรื่องความเป็นส่วนตัวและการใช้สิทธิของเจ้าของข้อมูล โปรดติดต่อเราที่ **dpo@gogocash.co** หรือตามที่อยู่จดทะเบียนข้างต้น โดยระบุถึงผู้รับผิดชอบด้านความเป็นส่วนตัว

**TH — after**

เราได้ประเมินกิจกรรมการประมวลผลของเราตามมาตรา 41 แล้ว และเห็นว่าปัจจุบันเรายังไม่มีหน้าที่ต้องแต่งตั้งเจ้าหน้าที่คุ้มครองข้อมูลส่วนบุคคล อย่างไรก็ดี เราจัดให้มีช่องทางติดต่อเฉพาะด้านความเป็นส่วนตัวที่ **dpo@gogocash.co** หรือตามที่อยู่จดทะเบียนข้างต้น โดยระบุถึงผู้รับผิดชอบด้านความเป็นส่วนตัว และเราจะทบทวนการประเมินนี้ทุกครั้งที่กิจกรรมการประมวลผลของเราเปลี่ยนแปลงอย่างมีนัยสำคัญ

Test impact: `legalMarkdown.integration.test.ts:134` asserts the bundled notice never contains "Data Protection Officer". That pins the 3.1 bundle and is untouched by a Legal Management 3.2 publish. If 3.2 is ever re-bundled, relax that one assertion to the appointment sentence ("appointed a Data Protection Officer"), which the neighbouring assertions already cover.

Open: ‹‹COUNSEL CONFIRM›› the assessment, and whether the 1,410,613 legacy MyCashBack rows are "data subjects" for the threshold. If they are, the answer flips to Option A and this item is withdrawn.

---

## C-06 — §10.1 and §10.2 omit live processors and independent controllers (#2231)

**Severity: required before Privacy Notice 3.2 publish.** As established in
#2231 and pinned by `apps/api/src/legal-documents/data-processor-registry.spec.ts`,
the processor table in §10.1 omits several active processors, while listing
Stripe as a primary payment processor when billing runs through RevenueCat.

### §10.1 Processors acting on our instructions

Fold the following rows into the §10.1 processor table in both language bodies:

**EN — additions to §10.1**

| Processor | Function | Data involved |
|---|---|---|
| RevenueCat | Subscription entitlement and in-app billing verification | App User ID, store transaction identifiers, subscription status, purchase timestamp |
| Google Analytics 4 | Server-side measurement protocol analytics | Pseudonymous client ID, page views, conversion events — consent-gated |
| Crossmint | Custodial Web3 wallet provisioning and identity mapping | User identifier, custodial wallet address |
| Meta / Messenger | Customer support message delivery and inbox synchronization | Customer sender ID, message body, message timestamps |
| Google Cloud Storage / Google Drive | Secure original media archive | Uploaded receipt images, brand assets, file metadata |
| Salt Edge | Open banking connectivity and bank statement transaction ingest | Account identifier, bank account credentials (handled by aggregator), transaction history — *pre-launch / optional* |
| Google AdMob | Rewarded video ad serving and fraud verification | Mobile advertising ID (`AD_ID`), approximate IP, device model — *optional / gated* |

**TH — additions to §10.1**

| ผู้ประมวลผล | หน้าที่การทำงาน | ข้อมูลที่เกี่ยวข้อง |
|---|---|---|
| RevenueCat | การตรวจสอบสิทธิ์สมาชิกและการเรียกเก็บเงินในการซื้อผ่านแอป | App User ID, รหัสธุรกรรมของ App Store/Play Store, สถานะสมาชิก, เวลาการซื้อ |
| Google Analytics 4 | การวิเคราะห์สถิติและการวัดผลระดับเซิร์ฟเวอร์ (Measurement Protocol) | Client ID แบบนามแฝง, สถิติการเข้าชมหน้าเว็บ, เหตุการณ์คอนเวอร์ชัน — ต้องได้รับความยินยอม |
| Crossmint | การจัดเตรียมและเชื่อมโยงกระเป๋าเงิน Web3 | รหัสผู้ใช้งาน, ที่อยู่กระเป๋าเงินดิจิทัล |
| Meta / Messenger | การรับส่งข้อความและการสนับสนุนลูกค้าผ่านช่องทางแชท | Sender ID ของลูกค้า, เนื้อหาข้อความ, เวลาส่งข้อความ |
| Google Cloud Storage / Google Drive | การจัดเก็บสำรองไฟล์สื่อต้นฉบับอย่างปลอดภัย | รูปภาพใบเสร็จที่อัปโหลด, ภาพเครื่องหมายการค้า, ข้อมูลเมตาของไฟล์ |
| Salt Edge | การเชื่อมต่อบริการ Open Banking และการนำเข้าประวัติธุรกรรมธนาคาร | รหัสบัญชี, ข้อมูลรับรองสถาบันการเงิน (จัดการโดยผู้ให้บริการภายนอก), ประวัติรายการเดินบัญชี — *ฟีเจอร์เตรียมเปิดตัว / เลือกเปิดใช้งาน* |
| Google AdMob | การแสดงโฆษณาวิดีโอแบบให้รางวัลและการป้องกันการฉ้อโกง | รหัสโฆษณาบนมือถือ (`AD_ID`), IP โดยประมาณ, รุ่นอุปกรณ์ — *ทางเลือก / มีระบบควบคุมการเข้าถึง* |

### §10.2 Independent controllers

Add **Accesstrade** alongside Involve Asia, Optimise, and TikTok Shop CPS in both EN and TH (see C-04 above for exact wording).

---

## Still open, not yet drafted

| Item | Why it is not in this draft |
| --- | --- |
| §11 cross-border table | All eight rows are `‹‹CONFIRM››` placeholders. Needs the destination audit finished (PostHog defaults to **US**, SaltEdge is **EU**, Involve **MY/SG**, LINE **JP**), plus the Railway region and R2 jurisdiction, which are not pinned anywhere in the repo |
| §6 legitimate-interest summary | The notice offers a summary of the balancing assessment for rows 4, 8, 9, 11, 14. No such assessment exists in the repo. Either write it or stop offering it |
| Rights §13.4 / 13.7 / 13.8 | Objection, restriction and rectification-as-request have no endpoint. Either build them or qualify the notice |
| Retention rows generally | Declared 2y / 5y / 24m windows need reconciling against actual TTLs and purge jobs |

An earlier draft of this analysis asserted the notice named "MongoDB Atlas" as
the primary database while production runs Railway Mongo. **That was not
reproducible** — `grep -i atlas` finds no match in either the drafts or the live
notice string. Recorded here so it is not re-raised without evidence.

## Publish path

1. Counsel settles wording, including the Thai bodies. My Thai above is a working
   proposal, not counsel-approved text.
2. Confirm the two deployment preconditions: the detection-retention backfill has
   run in production (C-02), and the screenshot TTL fix is deployed (C-03).
3. Resolve C-04 as a product decision before it can be worded either way.
4. Fold these redlines plus the GoGoPass addendum into complete EN and TH 3.2
   drafts in Legal Management.
5. Verify SHA-256 receipts, publish, update `PRIVACY_3_1_CONTENT_SHA256` to the
   3.2 pin, and capture any required reacceptance receipt.
6. Production promote stays **founder-gated** per `EPIC.md`.
