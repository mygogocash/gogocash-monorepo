# G1 — Privacy Notice processor / transfer update

Gate G1 of epic #3009. The founder publishes Privacy Notice **3.3** himself
(6 Oct 2026: no counsel review of the notice). Founder merge of the filled
ledger pull request is the approval record (D5 waived).

## Publishable revision

The bilingual draft ready for Legal Management is:

[`docs/legal/thai-alignment/drafts/privacy-notice-v3.3-processor-transfer.bilingual.md`](../../legal/thai-alignment/drafts/privacy-notice-v3.3-processor-transfer.bilingual.md)

That file is the complete EN+TH notice (same shape as live 3.2), with only the
processor / cross-border / changelog edits for this gate. Do not edit the
bundled app baseline (`apps/app/src/legal/currentPrivacyNoticeMarkdown.ts`)
until after Legal Management publication.

`content_digest` is the SHA-256 of that file after LF line endings and NFC
normalisation (same algorithm as `legalContentSha256`).

## Ledger entries

- [`../ledger/entries/2026-10-06-g1-processor-transfer-update-preview.md`](../ledger/entries/2026-10-06-g1-processor-transfer-update-preview.md)
- [`../ledger/entries/2026-10-06-g1-processor-transfer-update-production.md`](../ledger/entries/2026-10-06-g1-processor-transfer-update-production.md)

## Founder checklist (after this PR)

1. Publish notice 3.3 through Legal Management (effective 2026-11-07).
2. Save evidence (archived page or screenshot) to the private evidence store.
3. Fill `evidence_key`, `evidence_digest`, and a one-line `approval_quote` on
   both ledger entries; set `approved_at`.
4. Merge this ledger PR yourself (do not ask an agent to merge).
5. `result` may become `PASS` only on or after 2026-11-07 (the effective date).
