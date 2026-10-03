# Sensitive-field disposition register (#3027)

Stage D0.5 of the [zero-loss plan](./zero-loss-plan.md#31-stage-d05-sensitive-field-disposition-gate-1--gate-2-before-full-snapshot-d2-d3-and-d4)
decides, before any full snapshot moves to the target Postgres, what happens to
every sensitive path in MongoDB. The zero-loss invariants copy everything they
are not told to drop, so a path without a row here would be carried into every
new store by default. This page is that list: one row per path, with its data
class, its legal basis, the proposed decision and, once approved, who signed it
and which ledger entry records the approval.

Every row is `proposed` until it is signed. Nothing on this page has been run
against any database. A `notice §6 row N` basis cites the live Privacy Notice
members see, at the version recorded in
[notice-section6.json](./notice-section6.json).

## The rule: the register never holds a value

The register holds paths, enum values, counts and ledger ids, and nothing else
(plan [§14.1](./zero-loss-plan.md#141-output-contract)). Never paste a document
value, an id, an email, a token, a hash or a sample into any cell, including
`notes`. Counts come from a value-free dry run and are written as `name=N`
pairs, for example `carrying=0, populated=0`.

## Reading a row

- `path`: `<collection>.<segment>[.<segment>...]`, with `*` for an array
  element, exactly as the code contracts in `packages/db/contracts/code` write
  it ([data-contracts.md](./data-contracts.md)). A row covers every path below
  it, so `conversions.raw` also covers anything stored under `conversions.raw`.
- `source`: `code` when the path is in a code contract; `legacy` when the field
  was removed from the schema but stored values may remain.
- `data class`: the kind of sensitive data, one of the classes the lint's
  patterns use (`national-id`, `password`, `secret`, `credential-verifier`,
  `bearer-token`, `payout-account`, `payout-evidence`, `raw-payload`,
  `detection-observation`).
- `basis`: the row of the privacy notice's §6 table that covers the
  processing (`notice §6 row N`), `counsel (#3034)` where the legal basis is
  open, or `not personal data` for a business credential. Row numbers are the
  live notice's, as rendered by
  [currentPrivacyNoticeMarkdown.ts](../../apps/app/src/legal/currentPrivacyNoticeMarkdown.ts),
  not the 3.0 base it patches. [notice-section6.json](./notice-section6.json)
  records that notice's version and §6 row numbers; the lint checks every
  cited row against it, and an app test fails when it no longer matches the
  rendered notice. When the notice changes, update the file and re-check every
  basis here against the new rows.
- `decision`: `keep`, `keep-restricted` (migrate with column grants and
  masking), `purge-before-migrate` (remove in MongoDB through `ops-run` before
  the snapshot), `exclude-from-transform` (leave it out of the target), or
  `hmac` (replace it with a keyed HMAC).
- `status`: `proposed` or `signed`.
- `approver`, `counts`, `ledger id`: blank while `proposed`.

## Signing a row

1. Agree the decision. Counsel approves the national IDs, the legacy
   credentials and the 1.41M legacy MyCashback rows (plan §3.1); the founder
   approves the rest.
2. For a purge or a backfill, run it through `ops-run`: the dry-run count, the
   apply with the confirmed plan digest, then a post-count of 0, with the
   pre-apply dump in the restricted location and its dated deletion.
3. Record the approval and the value-free counts as a signed entry in the
   [migration ledger](./ledger/README.md).
4. In the same change, set `status` to `signed`, `approver` to `founder` or
   `counsel`, `counts` to the ledgered counts, and `ledger id` to the entry's
   file name without `.md` (`<YYYY-MM-DD>-<step-id>`). A signed row's `basis`
   is decided: `counsel (#3034)` does not pass. A `national-id` row, and the
   `usermycashbacks.withdrawalPassword` and `usermycashbacks.buyerToken`
   rows, need `counsel` as the approver.

## The lint

```bash
npm run check:disposition-register
```

It runs on every push, in the CI `repo-wide` job and in the pre-push hook,
because a schema change in `apps/api/src` can add a sensitive contract path
without touching this page. It reads this table, the code contracts, the
ledger entries and `notice-section6.json`, and exits 1 on any finding, which
names a line, a rule and a path, never a cell value. It checks that the table
has exactly the columns below, valid enum values and a blank line after it;
that a proposed row has no sign-off and a signed row names an approver and an
existing ledger entry, under the rules in "Signing a row"; that no two rows
are equal or overlap; that a `code` row names a contract path or a prefix of
one, a `legacy` row names none, and the `users.id_card` and `users.passport`
rows exist; and that every contract path its sensitive patterns tag is
covered by a row.

The transform cannot read this page, so the lint also keeps
[disposition-register.json](./disposition-register.json) in step with it.
That file is the value-free export `applyDisposition` in `packages/data-model`
applies to each document: every row's path, source, data class, decision and
status, in table order, and the sensitive patterns and exemptions without
their reasons. Basis, approver, counts, ledger id and notes are never
exported. After a clean lint the check first parses the export it would
write with `packages/data-model`'s own parser, and exits 1 with
`export-unparseable` if the two disagree. It then compares the committed file
with the table and exits 1 with `export-stale` when it is missing or differs,
naming the file but never its content. Regenerate it in the same change as any edit
to this table, the patterns or the exemptions:

```bash
node scripts/migration/disposition-register.mjs --write-export
```

It lints first and writes the file only when the lint is clean, replacing it
in one rename. Never edit the file by hand.

The patterns, each with its reason, are `SENSITIVE_PATH_PATTERNS` in
[disposition-register.mjs](../../scripts/migration/disposition-register.mjs).
They match broad substrings of each field name after lowercasing it and
removing `_` and `-`, so `buyer_token`, `buyerToken` and a new
`provider_api_key` are all tagged. Names they tag that are not sensitive, such
as lease and attempt fencing tokens and payload digests, are listed in
`SENSITIVE_PATH_EXEMPTIONS`, each with its reason. An exemption for a path,
such as `analytics_outbox.payload`, also covers that field's name in the
fields below it, which `applyDisposition` walks into, while a sensitive child
such as `payload.access_token` is still tagged by its own name. When a
contract gains a path they tag, add a row here or an exemption there in the
same change; a path you cannot classify gets the most protective proposed
decision and a note, never silence.

## Open questions

- `conversions.raw` and the quarantined provider payloads: trim to the fields
  reconciliation needs, or keep them whole behind column grants?
- `usermycashbacks.withdrawalPassword` and `buyerToken`: purge in MongoDB, or
  exclude from the transform? Decision 4 in #3036 decides from the
  `audit:usermycashbacks-governance --json` buckets. Exclusion keeps the values
  in MongoDB backups for the whole retention window; purging `buyerToken`
  first needs the schema change that makes it optional.
- GoGoTrack: notice §4.4 lists only a partner app identifier, a session id and
  a timestamp, while the detection events also hold a URL and notification
  text, and screenshot jobs hold OCR text. Counsel to confirm the basis.
- Where the pre-apply dumps live and when they are deleted (decision 4).

## Register

| path                                                | source | data class            | basis                 | decision               | status   | approver | counts | ledger id | notes                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------- | ------ | --------------------- | --------------------- | ---------------------- | -------- | -------- | ------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| users.id_card                                       | legacy | national-id           | counsel (#3034)       | purge-before-migrate   | proposed |          |        |           | Thai 13-digit national ID. The `@Prop` was removed but stored values remain (`user.schema.ts:294-307`). Purge with the `ops-run` step `purge-identity-documents` (as `purge-identity-document-fields.ts`), which dumps the fields first; whether it ran in production is unverified.                       |
| users.passport                                      | legacy | national-id           | counsel (#3034)       | purge-before-migrate   | proposed |          |        |           | Removed with `users.id_card`, by the same `ops-run` step `purge-identity-documents` and with the same open production state.                                                                                                                                                                               |
| sponsor_accounts.tax_id                             | code   | national-id           | counsel (#3034)       | keep-restricted        | proposed |          |        |           | Needed on sponsor tax invoices. Sponsors are businesses, but a sole proprietor's Thai tax id is their citizen id, so it is treated as a national ID until counsel decides.                                                                                                                                 |
| usermycashbacks.withdrawalPassword                  | code   | password              | counsel (#3034)       | purge-before-migrate   | proposed |          |        |           | Legacy MyCashback withdrawal password, default null. Decision 4 in #3036 chooses purge-before-migrate or exclude-from-transform; no purge script exists yet.                                                                                                                                               |
| usermycashbacks.buyerToken                          | code   | bearer-token          | counsel (#3034)       | purge-before-migrate   | proposed |          |        |           | Legacy MyCashback buyer token, a required string read only for the admin `buyerTokenPreview`. A purge needs the schema made optional and deployed first. Decision 4 in #3036 decides from the audit's buyerToken buckets.                                                                                  |
| spend_import_jobs.payload                           | code   | raw-payload           | counsel (#3034)       | exclude-from-transform | proposed |          |        |           | A member's uploaded spending-app export or transfer slip (Buffer or null), dropped after parse and never copied to R2. Drain queued and running jobs before any cutover. Not a data category in notice §4.                                                                                                 |
| conversions.raw                                     | code   | raw-payload           | notice §6 row 2       | keep-restricted        | proposed |          |        |           | Affiliate network conversion payload as received (`conversion.schema.ts:211`). Trim or keep whole is an open question.                                                                                                                                                                                     |
| quest_conversion_quarantine.payload                 | code   | raw-payload           | notice §6 row 2       | keep-restricted        | proposed |          |        |           | Immutable copy of a quarantined provider conversion payload, kept as evidence. Same trim question as `conversions.raw`.                                                                                                                                                                                    |
| quest_conversion_quarantine.authoritative_payload   | code   | raw-payload           | notice §6 row 2       | keep-restricted        | proposed |          |        |           | Provider payload a reconciliation adapter fetched after verifying ordering. Same trim question as `conversions.raw`.                                                                                                                                                                                       |
| withdraws.account_number                            | code   | payout-account        | notice §6 row 3       | keep-restricted        | proposed |          |        |           | 5 years from the transaction. Column grants and masking on the target.                                                                                                                                                                                                                                     |
| withdraws.account_name                              | code   | payout-account        | notice §6 row 3       | keep-restricted        | proposed |          |        |           | 5 years from the transaction. Column grants and masking on the target.                                                                                                                                                                                                                                     |
| withdraws.bank_name                                 | code   | payout-account        | notice §6 row 3       | keep-restricted        | proposed |          |        |           | 5 years from the transaction. Restricted with the account it names.                                                                                                                                                                                                                                        |
| withdraws.payout_correction_previous_account_number | code   | payout-account        | notice §6 row 3       | keep-restricted        | proposed |          |        |           | The value an admin payout correction replaced, kept so the correction is auditable. Same 5-year basis.                                                                                                                                                                                                     |
| withdraws.payout_correction_previous_account_name   | code   | payout-account        | notice §6 row 3       | keep-restricted        | proposed |          |        |           | As `payout_correction_previous_account_number`.                                                                                                                                                                                                                                                            |
| withdraws.payout_correction_previous_bank_name      | code   | payout-account        | notice §6 row 3       | keep-restricted        | proposed |          |        |           | As `payout_correction_previous_account_number`.                                                                                                                                                                                                                                                            |
| withdraws.address                                   | code   | payout-account        | notice §6 row 3       | keep-restricted        | proposed |          |        |           | The wallet a crypto withdrawal pays to, which must be the member's `users.address`. Visible on-chain once paid, but it links a member to the wallet.                                                                                                                                                       |
| users.address                                       | code   | payout-account        | notice §6 rows 1, 3   | keep-restricted        | proposed |          |        |           | The member's linked wallet and the only crypto payout destination: `withdraw.service.ts` refuses a withdrawal authorization for any other address. Row 1 covers the linked account, row 3 the payout.                                                                                                      |
| user_identities.external_user_id                    | code   | payout-account        | notice §6 rows 1, 3   | keep-restricted        | proposed |          |        |           | For provider `minipay`, the same wallet as `users.address` (`user-identity.service.ts` maps that column to `minipay`); for `line`, `telegram`, `google` and `facebook`, the social account id the matching `users.id_*` column holds. One row covers every provider, so all take the wallet's restriction. |
| solana_withdraw_challenges.recipient                | code   | payout-account        | notice §6 rows 1, 3   | keep-restricted        | proposed |          |        |           | The member's Solana wallet that signs the withdrawal consent and is its only payee (`solana-withdraw-challenge.schema.ts`). Base58 and case-sensitive. The `purge_at` TTL deletes a challenge a day after issue; the withdraws row keeps the copy. Row 1 covers the signer, row 3 the payout.              |
| solana_withdraw_challenges.recipient_token_account  | code   | payout-account        | notice §6 rows 1, 3   | keep-restricted        | proposed |          |        |           | The canonical USDC token account of `recipient`, derived from the member's wallet, so it identifies the same member. Same TTL as `recipient`.                                                                                                                                                              |
| solana_ata_sponsorships.recipient                   | code   | payout-account        | notice §6 rows 1, 3   | keep-restricted        | proposed |          |        |           | The wallet whose USDC token account GoGoCash paid to create, one row per member (`solana-ata-sponsorship.schema.ts`); the admin cancel of a payout that never landed deletes it. Row 1 covers the one-time benefit, row 3 the payout.                                                                      |
| solana_ata_sponsorships.recipient_token_account     | code   | payout-account        | notice §6 rows 1, 3   | keep-restricted        | proposed |          |        |           | The sponsored token account itself, derived from `solana_ata_sponsorships.recipient`. As that row.                                                                                                                                                                                                         |
| withdraws.solana_recipient                          | code   | payout-account        | notice §6 rows 1, 3   | keep-restricted        | proposed |          |        |           | The member's Solana wallet: the consent signer and the only payee (`withdraw.schema.ts`). The row is the durable consent evidence. Visible on-chain once paid, but it links a member to the wallet, as `withdraws.address` does. Row 1 covers the signer, row 3 the payout.                                |
| withdraws.solana_recipient_token_account            | code   | payout-account        | notice §6 rows 1, 3   | keep-restricted        | proposed |          |        |           | The canonical USDC token account of `solana_recipient`, derived from the member's wallet. As `withdraws.solana_recipient`.                                                                                                                                                                                 |
| solana_wallet_bindings.recipient                    | code   | payout-account        | notice §6 rows 1, 3   | keep-restricted        | proposed |          |        |           | The member's Solana wallet, bound at the first verified submit once the consent signature proves control: one wallet per member and one member per wallet (`solana-wallet-binding.schema.ts`). Row 1 covers the binding, row 3 the payouts it gates.                                                       |
| solana_allowlist.wallet                             | code   | payout-account        | notice §6 rows 1, 3   | keep-restricted        | proposed |          |        |           | The one wallet a pilot member may withdraw to on mainnet, pinned by an audited superadmin route and absent on devnet (`solana-allowlist.schema.ts`). Row 1 covers the account's pilot entry, row 3 the payout.                                                                                             |
| partner_chain_claims.recipient                      | code   | payout-account        | counsel (#3034)       | purge-before-migrate   | proposed |          |        |           | Transfer recipient a partner claims as its user's wallet. Written before ingest resolves that user, so it can be a wallet with no linked member, outside the notice: most protective proposal. Required in the schema, so a purge needs it optional first; nothing reads it, the chain re-derives it.      |
| partner_event_receipts.external_user_id             | code   | payout-account        | counsel (#3034)       | hmac                   | proposed |          |        |           | The partner's user id as sent; for MiniPay, the lowercased wallet. Quarantined receipts keep it until the user links, so it can identify someone with no linked account. Re-attribution and ingest retries match on it: purge or exclude would strand those awards; HMAC needs both to match HMACs first.  |
| withdraws.slip_file                                 | code   | payout-evidence       | notice §6 row 3       | keep-restricted        | proposed |          |        |           | Reference to the bank-transfer slip an admin attached, immutable once set. The slip image itself is in object storage, outside this register.                                                                                                                                                              |
| withdrawmethods.account_no                          | code   | payout-account        | notice §6 rows 1, 3   | keep-restricted        | proposed |          |        |           | A member's saved payout account. Row 3 covers payouts; a saved method is not a transaction record, so it follows the account (row 1).                                                                                                                                                                      |
| withdrawmethods.account_name                        | code   | payout-account        | notice §6 rows 1, 3   | keep-restricted        | proposed |          |        |           | As `withdrawmethods.account_no`.                                                                                                                                                                                                                                                                           |
| withdrawmethods.bank_code                           | code   | payout-account        | notice §6 rows 1, 3   | keep-restricted        | proposed |          |        |           | As `withdrawmethods.account_no`.                                                                                                                                                                                                                                                                           |
| withdrawmethods.bank_name                           | code   | payout-account        | notice §6 rows 1, 3   | keep-restricted        | proposed |          |        |           | As `withdrawmethods.account_no`.                                                                                                                                                                                                                                                                           |
| gogosense_detection_events.package_name             | code   | detection-observation | notice §6 row 6       | keep                   | proposed |          |        |           | The partner app seen in the foreground (notice §4.4). Run the `ops-run` step `backfill-gototrack-detection-retention` first: it redacts unmatched rows and stamps a 90-day `expires_at` that TTL deletes, so read its dry-run count before apply.                                                          |
| gogosense_detection_events.url                      | code   | detection-observation | counsel (#3034)       | keep                   | proposed |          |        |           | Browser equivalent of `package_name`, with the same `ops-run` step `backfill-gototrack-detection-retention` first. Notice §4.4 does not list it.                                                                                                                                                           |
| gogosense_detection_events.notification_text        | code   | detection-observation | counsel (#3034)       | keep                   | proposed |          |        |           | Notification equivalent of `package_name`, with the same `ops-run` step `backfill-gototrack-detection-retention` first. Notice §4.4 does not list it.                                                                                                                                                      |
| gogosense_screenshot_jobs.extracted_text            | code   | detection-observation | counsel (#3034)       | keep-restricted        | proposed |          |        |           | OCR text of a member's purchase screenshot, 24-hour TTL. Notice §4.4 says GoGoSense collects no screen contents. Exclude-from-transform is the alternative if the cutover lets in-flight jobs expire.                                                                                                      |
| gogosense_screenshot_jobs.upload_url                | code   | detection-observation | counsel (#3034)       | keep-restricted        | proposed |          |        |           | Where that screenshot was uploaded; same TTL and question as `extracted_text`.                                                                                                                                                                                                                             |
| useradmins.password                                 | code   | password              | counsel (#3034)       | keep-restricted        | proposed |          |        |           | Staff login password, bcrypt hash. Staff data is outside the customer notice. Admin login needs it after cutover.                                                                                                                                                                                          |
| admintokens.tokenHash                               | code   | credential-verifier   | counsel (#3034)       | keep-restricted        | proposed |          |        |           | SHA-256 of a one-time admin invite or password-reset link token, TTL on `expiresAt`. Staff data.                                                                                                                                                                                                           |
| admin_invite_states.activeTokenHash                 | code   | credential-verifier   | counsel (#3034)       | keep-restricted        | proposed |          |        |           | Hash of the admin invite token currently valid for an address. Staff data.                                                                                                                                                                                                                                 |
| partner_credentials.secret_hash                     | code   | secret                | not personal data     | keep-restricted        | proposed |          |        |           | scrypt hash of a partner's shared secret; never selected by default in the app.                                                                                                                                                                                                                            |
| partner_credentials.secret_salt                     | code   | secret                | not personal data     | keep-restricted        | proposed |          |        |           | Salt for `secret_hash`.                                                                                                                                                                                                                                                                                    |
| partner_credentials.hmac_secret_encrypted           | code   | secret                | not personal data     | keep-restricted        | proposed |          |        |           | AES-GCM ciphertext under `PARTNER_SIGNING_KEK`, inert without that key, which is not in MongoDB. The target needs the same key or a re-encryption step.                                                                                                                                                    |
| emailotpverifications.otpHash                       | code   | credential-verifier   | notice §6 row 1       | keep-restricted        | proposed |          |        |           | bcrypt of a 6-digit email OTP, or a legacy SHA-256 digest on older rows (`common/otp-hash.ts`). TTL on `expiresAt`.                                                                                                                                                                                        |
| mycashbackclaimotps.otpHash                         | code   | credential-verifier   | notice §6 row 1       | keep-restricted        | proposed |          |        |           | MyCashback claim OTP hash, or the consumed sentinel. The code contract declares no TTL index for this collection.                                                                                                                                                                                          |
| user_contact_otps.otpHash                           | code   | credential-verifier   | notice §6 row 1       | keep-restricted        | proposed |          |        |           | Contact-verification OTP hash. TTL on `expiresAt`.                                                                                                                                                                                                                                                         |
| mobileauthhandoffs.code_hash                        | code   | credential-verifier   | notice §6 row 1       | keep-restricted        | proposed |          |        |           | Hash of the single-use native login handoff code, 2-minute TTL on `createdAt`.                                                                                                                                                                                                                             |
| pushdevices.token                                   | code   | bearer-token          | notice §6 rows 10, 13 | keep-restricted        | proposed |          |        |           | Expo token or web-push endpoint for a member's device, unique per device. Push delivery needs it after cutover.                                                                                                                                                                                            |
| pushdevices.subscription                            | code   | secret                | notice §6 rows 10, 13 | keep-restricted        | proposed |          |        |           | Full web-push subscription on `web` rows only (`push-device.schema.ts`): the same endpoint as `token` plus the VAPID `keys`, including the `auth` secret web-push encrypts a payload to. Stored verbatim because web-push needs it; push delivery needs it after cutover.                                  |
| admin_money_operation_previews.token                | code   | bearer-token          | not personal data     | keep-restricted        | proposed |          |        |           | Single-use confirmation token for an admin money-operation preview, bound to its actor, TTL on `expires_at`.                                                                                                                                                                                               |
| admin_money_operations.preview_token                | code   | bearer-token          | not personal data     | keep-restricted        | proposed |          |        |           | Copy of the preview's confirmation token on the operation it confirmed. The preview is bound to its actor and params and lasts 15 minutes, so the copy confirms nothing once the preview has expired.                                                                                                      |
