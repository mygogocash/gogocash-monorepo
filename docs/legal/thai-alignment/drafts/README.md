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

## Migration processor and transfer candidate (#3031 / G1 of #3009)

- `privacy-notice-v3.3-processor-transfer.bilingual.md` is the complete
  bilingual Privacy Notice **3.3** draft for founder publication through Legal
  Management (effective 2026-10-22). It starts from live 3.2 and changes only
  the processor / cross-border rows plus a document changelog: PlanetScale,
  Inc. (PostgreSQL in Singapore, ap-southeast-1), Depot for CI restore drills,
  and Cloudflare R2 widened to database backups. Founder decided 6 Oct 2026:
  no counsel review; he publishes himself. Do not edit the bundled app
  baseline until after publication.
- `privacy-notice-migration-processors-addendum.bilingual.md` remains the
  earlier clause-level working addendum (still holds UNVERIFIED placeholders
  such as PlanetScale sub-processors and longer retention windows). Prefer the
  3.3 complete draft for the G1 publish path; see
  `docs/migration/g1/README.md` and `docs/migration/g1-checklist.md`.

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
