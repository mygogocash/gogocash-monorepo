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

- **Preferred — change the code, keep the promise.** Replace `aff_sub` with an
  opaque per-click identifier that only GoGoCash can resolve to an account. The
  notice then becomes accurate as written, and the data-minimisation story in §7
  stays intact. Note the blast radius: conversion ingest matches on `aff_sub`, so
  attribution and any historical reconciliation query must migrate together.
- **Otherwise — correct the notice.** Disclose that a pseudonymous account
  identifier is transmitted to the Affiliate Network for attribution, name the
  lawful basis, and drop the "only we hold the mapping" sentence.

The first is better for the product as well as the notice. Filed for founder
decision — this draft deliberately does not pick.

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

## Still open, not yet drafted

| Item | Why it is not in this draft |
| --- | --- |
| §11 cross-border table | All eight rows are `‹‹CONFIRM››` placeholders. Needs the destination audit finished (PostHog defaults to **US**, SaltEdge is **EU**, Involve **MY/SG**, LINE **JP**), plus the Railway region and R2 jurisdiction, which are not pinned anywhere in the repo |
| Processor / vendor table | Around fourteen live processors appear absent from it — most importantly **SaltEdge** (open banking) — while it lists **Stripe**, which `STRIPE_BILLING_ENABLED=false` says is not in use. Needs verification per processor before redlining |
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
