# Thai legal drafts (counsel working copies)

These files are **not** live product copy. They may contain `‹‹…››` placeholders
until founder/counsel fills them. The pre-commit placeholder gate intentionally
**excludes** this directory and only blocks `‹‹` under `apps/` and `packages/`.

When a draft is approved, the complete bilingual document is published through
the Legal Management workflow. Do not edit a previously published bundled
baseline in place.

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

## Solana wallet withdrawal candidate (#3005)

- `privacy-notice-solana-wallet-addendum.bilingual.md` contains the proposed
  clauses for Solana USDC withdrawals: the wallet address and signed consent
  we store, the public-blockchain permanence clause, the RPC provider role,
  retention then anonymisation, and the limits on rights for on-chain data.
  It must be live before the mainnet pilot (#3006). Founder/counsel must
  confirm the legal bases, retention, cross-border wording, the
  anonymisation test for on-chain-linkable ids, and Thai/English equivalence.
  Its masking clause waits on the #3005 engineering items.

## Migration processor and transfer candidate (#3031)

- `privacy-notice-migration-processors-addendum.bilingual.md` contains the
  proposed §10.1 and §11 rows for the Mongo → PlanetScale Postgres 18
  migration (gate G1 of #3009): PlanetScale as the new database, Depot as the
  CI service that restores backups for verification, the Cloudflare R2 row
  widened to cover database backups, and a backup paragraph that states each
  zero-loss plan §11.1 window. Every unverified fact is a `‹‹…››` placeholder
  listed at the top, including the PlanetScale sub-processors and the DPA
  counterparty if the database is billed through Cloudflare. It must be live,
  and its §20 period over or waived by a counsel memo, before any
  production-derived data reaches PlanetScale or a new location.
  Founder/counsel must settle the placeholders, the transfer bases, whether
  §20 applies and Thai/English equivalence; the open questions are in
  `docs/migration/counsel-brief.md` and the publication steps in
  `docs/migration/g1-checklist.md`.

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
