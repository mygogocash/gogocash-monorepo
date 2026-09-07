# PDPA section 41 — Data Protection Officer assessment

**Controller:** GOGO HOLDING Limited Partnership, registration `0323568000161`
**Status:** accountability record, working draft. Counsel confirmation pending.
**First recorded:** 2 September 2026 (resolves #2224)
**Position recorded:** DPO **not appointed**. Dedicated privacy contact maintained at `dpo@gogocash.co`.
**Next scheduled review:** on any trigger in section 6, and no later than the Privacy Notice 3.2 publish.

This file is the written record that section 41 was considered and why the
current answer is what it is. It is not legal advice. Every fact below is
sourced to the repository; every legal statement is marked with how well it
is sourced. Counsel fills the `‹‹…››` markers. The pre-commit placeholder
gate allows them in this directory.

## 1. Question

Must GoGoCash appoint a Data Protection Officer under section 41 of the
Personal Data Protection Act B.E. 2562 (2019)?

## 2. Legal test as understood

Section 41 requires a controller to appoint a DPO where any one of three
conditions holds:

| # | Condition | Applies to GoGoCash? |
| --- | --- | --- |
| 41(1) | Controller is a public authority | No. Private limited partnership. |
| 41(2) | Core activities involve processing that requires regular monitoring of personal data, or of the system, because of a large volume of personal data | **Swing condition.** See section 4. |
| 41(3) | Core activities involve processing of sensitive personal data under section 26 | No, by declaration. Live Notice §4.6: "We do not seek, and the Service is not designed to collect, sensitive personal data". |

The PDPC notification on section 41(2), reported as dated 14 September 2023,
is understood to define "large volume" as personal data of **100,000 or more
data subjects**, and "regular monitoring" to include tracking, profiling and
behavioural analysis.

**Authority caveat.** When this was researched the statute could not be read
from a primary source: `krisdika.go.th` failed on a certificate error and
`pdpc.or.th` served a JavaScript shell. The section numbers and the 100,000
figure come from the counsel drafts in this directory and one secondary guide
(DLA Piper, Thailand). ‹‹COUNSEL CONFIRM — section numbering, the 100,000
threshold, the "regular monitoring" definition, and the notification date.››

## 3. Facts

All figures are from the repository, not from a live query.

| Fact | Value | Source |
| --- | --- | --- |
| Registered users in the production database | **760** | `docs/RECOVERY.md`, immutable archive of 2026-07-28 |
| Registered users, earlier reading | 746 | `apps/api/src/user/mycashback-link.ts`, measured 2026-07-25 |
| Legacy MyCashBack account rows (`usermycashbacks`) | **1,410,613** | `docs/RECOVERY.md`, same archive |
| Behavioural monitoring feature | GoGoTrack (Android only). On-device detection of partner app opens; server stores redacted observations with no package name, URL or notification text; 90-day TTL | `knowledge/compliance/gototrack-detection-data.md`, `privacy-notice-v3.2-accuracy-corrections.bilingual.md` C-02 |
| Cross-partner attribution | ClickID session identifier per activation; confirmed by affiliate networks (Involve Asia, Optimise, TikTok Shop CPS) | Live Notice §3 definitions |
| iOS device-activity monitoring | Not shipped. Spike rejected it, noting "PDPA s.41(2) forces DPO past 100k users" | `docs/gototrack-ios-deviceactivity-spike.md:79` |
| Sensitive data (s.26) | Not collected by design | Live Notice §4.6 |

The legacy rows are imported MyCashBack accounts carrying phone number and
email identifiers. They are not GoGoCash registered users. Whether they are
"data subjects" for the section 41(2) threshold is a legal question, not a
counting question. If they count, the threshold is exceeded fourteen times
over.

## 4. Analysis of section 41(2)

The condition has two parts: the *kind* of processing and its *scale*.

**Kind.** Cashback attribution and GoGoTrack are behavioural by design. The
counsel draft's own note says cross-partner attribution "is likely to meet"
the regular-monitoring test. This record does not dispute that. Treat the
activity as regular monitoring.

**Scale.** 760 registered data subjects is roughly 0.8% of the 100,000
threshold. On registered users alone, the large-volume limb is not met and
section 41(2) does not require a DPO.

**Legacy rows.** This is the only fact that could change the answer today.
‹‹COUNSEL CONFIRM — whether the 1,410,613 `usermycashbacks` rows are personal
data of data subjects for whom GoGoCash is controller, and if so whether they
count toward the section 41(2) volume threshold.›› If counsel says yes, the
recorded position flips to "appointed" and section 7 lists what changes.

## 5. Position recorded

- A DPO is **not appointed**. This matches the live Privacy Notice 3.1, whose
  §2.1 is headed "Privacy contact" and makes no appointment claim.
- A dedicated privacy contact is maintained at `dpo@gogocash.co` and at the
  registered address. The mailbox name predates this record.
  ‹‹COUNSEL CONFIRM — whether a `dpo@` mailbox name is acceptable while no
  DPO is appointed, or whether it should be renamed at 3.2.››
- Voluntary appointment remains open to the founder at any time. It is a
  preference, not an obligation, on the facts above.

## 6. Re-assessment triggers

Re-open this record when any of the following happens:

1. Registered data subjects reach **50,000** (early warning) or **100,000**
   (threshold). Source of truth is the production `users` collection count.
2. Counsel rules that legacy MyCashBack rows count toward the threshold.
3. Any processing of section 26 sensitive data is introduced.
4. GoGoTrack materially changes scope, for example iOS device-activity
   monitoring or server-side storage of unredacted observations.
5. The PDPC amends the section 41(2) notification or its threshold.
6. The founder elects to appoint a DPO voluntarily.

## 7. If the answer becomes "appointed"

1. Record the appointment here: name or role, date, internal or external.
2. Provide the DPO's contact details to the PDPC. No registration is
   required, but the contact must be given. ‹‹COUNSEL CONFIRM — channel.››
3. Privacy Notice: ship Option A wording for §2.1 through the Privacy Notice
   3.2 publish flow. `legal-baseline-hashes.ts` pins the 3.1 bytes, so this
   is a publish, not a string edit.
4. `EPIC.md`: change the DPO row back to Option A.
5. `apps/app/src/legal/legalMarkdown.integration.test.ts`: the test
   "uses a neutral privacy contact because GoGoCash has not appointed a DPO"
   encodes the current position and must be inverted.
6. `privacy-notice-v3.2-accuracy-corrections.bilingual.md`: withdraw C-05.

## 8. Sources aligned by this record

| Source | Before | After |
| --- | --- | --- |
| `docs/legal/thai-alignment/EPIC.md` | DPO row said "Option A (appointed)" | Option B (not appointed), linked here |
| `docs/legal/thai-alignment/drafts/privacy-notice.bilingual.md` §2.1 | Shipped both Option A and Option B | Option B only, EN and TH, with a note pointing here |
| `docs/legal/thai-alignment/drafts/privacy-notice.filled.md` §2.1 | Option A only ("We have appointed") in EN and TH. Not listed in #2224 | Option B, heading aligned to live 3.1 |
| `docs/legal/thai-alignment/drafts/privacy-notice-v3.2-accuracy-corrections.bilingual.md` | §2.1 listed under "Still open" | Drafted as C-05 |
| `apps/app/src/legal/currentPrivacyNoticeMarkdown.ts` §2.1 | "Privacy contact", no appointment | Unchanged. Already consistent |
| `apps/app/src/legal/legalMarkdown.integration.test.ts:128` | Pins "not appointed" | Unchanged. Comment points here |

## 9. Change log

| Date | Change | By |
| --- | --- | --- |
| 2026-09-02 | First record. Position: not appointed, on 760 registered users against a 100,000 threshold. Counsel confirmation pending. | Engineering, from #2224 |
