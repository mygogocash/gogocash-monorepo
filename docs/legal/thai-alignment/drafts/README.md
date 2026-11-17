# Thai legal drafts (counsel working copies)

These files are **not** live product copy. They may contain `‹‹…››` placeholders
until founder/counsel fills them. The pre-commit placeholder gate intentionally
**excludes** this directory and only blocks `‹‹` under `apps/` and `packages/`.

When a draft is approved, the complete bilingual document is published through
the Legal Management workflow. Do not edit a previously published bundled
baseline in place.

## Privacy Notice: baseline, working copy and source of truth

- **Baseline (live):** Privacy Notice 3.3, effective 21 October 2026. The app
  builds its text in `apps/app/src/legal/currentPrivacyNoticeMarkdown.ts`, and
  `apps/api/src/legal-documents/legal-baseline-hashes.ts` pins its hash.
- **Working copy for the next version:**
  [`privacy-notice-v3.4-neon-move.bilingual.md`](./privacy-notice-v3.4-neon-move.bilingual.md),
  a redline against 3.3 for the database move (#6351). It lists its open
  placeholders and what each waits for. It also records two places set up to hold the production database that 3.3 does not name (the nightly R2 backup, where an archive existed on 28 Jul 2026, and the Depot restore drill, which holds a copy during a run; whether either has run is not verified), and lists other places that may hold member data. Marks in this README and in the other drafts are not part of the gate of that file.
- **Working copy for a correction of 3.3 (#6460):**
  [`privacy-notice-v3.3.1-backups.bilingual.md`](./privacy-notice-v3.3.1-backups.bilingual.md),
  a redline against 3.3 that changes only what 3.3 gets wrong today: it adds a
  row for the nightly archive in a Cloudflare R2 bucket set up as private (not verified in production), adds a row for
  the weekly restore test on a Depot runner, and adds member profile avatars to
  the Google Drive archive row where that archive is enabled. Its retention sentence follows the founder's
  answer "archive-0728: A" of 17 Nov 2026 (no archive is named as an exception). It does not decide
  whether Section 20's 30 days apply, and it changes nothing by itself:
  publishing is a production step on the founder's go. If it is published before
  3.4, the 3.4 draft replaces its R2 and Depot rows.
- **Source of truth for processors and transfers:** the published notice is
  what members are told. The processor list in the code
  (`apps/api/src/legal-documents/data-processor-registry.ts`) is expected to
  match it. Today it does not: it has no Railway, R2, Depot or Neon entry. When the two differ, record the difference as a finding and settle
  which one is wrong before changing either.
- **Superseded for this purpose, kept as history and not edited:**
  `privacy-notice.filled.md` (version 3.0), `privacy-notice.bilingual.md`
  (version 3.0 with placeholders) and
  `privacy-notice-v3.2-accuracy-corrections.bilingual.md` (redlines that 3.2 and
  3.3 took in part). Do not build a new notice from them.

## GoGoPass publication candidates

- `privacy-notice-v3.2-gogopass-addendum.bilingual.md` contains the proposed
  RevenueCat and membership-data clauses to merge into the complete Privacy
  Notice 3.2.
- `terms-of-use-v2.3-gogopass-addendum.bilingual.md` contains the proposed
  auto-renewal, pricing, benefit-limit, cancellation, and deletion clauses to
  merge into the complete Terms of Use 2.3.

Both files are working addenda, not standalone notices. Founder/counsel must
confirm the provider roles, cross-border transfer language, retention periods,
effective date, refund wording, and Thai/English equivalence. After that review,
create complete EN and TH drafts in Legal Management, verify their SHA-256
receipts, publish them, and capture any required reacceptance receipt before
turning on GoGoPass.

## Cookies Notice publication candidate (#1877)

- `cookie-notice.bilingual.md` is a standalone, publish-ready bilingual Cookies
  Notice (EN + TH in one markdown, `general` document type). The metadata block
  at the top of the file carries the exact Legal Management form values
  (slug `cookie-notice`, order 30, profile + footer navigation).
- Publish it **before** the #1877 banner-link change deploys, so the web
  consent banner's "Cookies Notice" link never lands on "Document unavailable".
- The category taxonomy mirrors the consent surfaces the product actually has
  (banner grants + Privacy Center purposes), and the native-app statement must
  stay in sync with the App Review 5.1.2(i) stance in
  `apps/app/src/pdpa/consentBannerCopy.ts`.
