# G1 checklist: publish the processor and transfer update

Gate G1 ([zero-loss plan §2.1](./zero-loss-plan.md#21-gates), read through
[Amendment A1](./approved-program.md#amendment-a1) and plan
[errata 10](./zero-loss-plan.md#errata-2026-10-01) and
[errata 14](./zero-loss-plan.md#errata-2026-10-01)) puts the new database
vendor, Depot and the backup copies into the privacy notice before any
production-derived data reaches them. Until G1 is ledgered, D0, D3 and D4 do
not start, and no production-derived byte reaches PlanetScale or a new
location ([plan §15](./zero-loss-plan.md#15-what-i-will-not-do-without-your-explicit-go)).
The founder runs every step. On 6 Oct 2026 he decided not to consult legal
counsel on the privacy notice: he supplies the privacy-notice facts and
publishes the revision himself. The agent drafted this checklist (#3031).
Nothing here has been run yet.

D4-P preview may use a PASS `w-1-synthetic-only-preview-waiver` instead of a
preview G1 PASS, and only when preview holds synthetic data only. This
checklist stays required for production and for any real customer data. W-1
never publishes the notice and never applies to production.

The notice wording is in the
[processor and transfer addendum](../legal/thai-alignment/drafts/privacy-notice-migration-processors-addendum.bilingual.md)
(a draft the founder fills). Other PDPA questions that are not G1
privacy-notice facts stay in the [counsel brief](./counsel-brief.md) (#3034).

## Leak warning (read first)

- DPAs, vendor assessments, invoices and dashboard screenshots can hold
  account ids, bucket names, hostnames, signatories' names and email
  addresses. They go to the private evidence store only. The ledger cites each
  file by its evidence key and SHA-256 digest, never by its content.
- A bucket is recorded by its role and its location as a region (for example
  "Asia-Pacific"), never by its name. Bucket names stay in the private risk
  register.
- G1 creates no credential: no R2 token, database password or service token.
  If a dashboard shows one anyway, treat it as compromised and rotate it (a
  Gate-2 step); record only that it was rotated.

## 0. Preconditions

- [ ] The founder will supply every privacy-notice fact this checklist
      records (DPA counterparty, published revision, §20 outcome). Counsel
      is not a G1 gate (6 Oct 2026).
- [ ] The intended provisioning and billing route is recorded
      ([A1.7](./approved-program.md#a17-open-decision-g3)): Cloudflare-billed
      or a direct PlanetScale account. A1.7 decides the route at G3, but G1
      executes the DPA first, and the
      [G3 checklist](./g3-checklist.md#0-preconditions) requires a ledgered
      G1. If G3 later picks the other route, step 1 runs again and the notice
      row changes.
- [ ] [Decision 5](./zero-loss-plan.md#decision-5) is recorded, or the founder
      accepts that the revision states the windows in force today (step 6).

## 1. Database vendor DPA

- [ ] **Direct route:** execute the PlanetScale DPA.
- [ ] **Cloudflare-billed route:** the founder names the processor and the
      DPA counterparty (Cloudflare, PlanetScale or both;
      [A1.6](./approved-program.md#a16-pdpa)), then execute the DPA or DPAs he
      names.
- [ ] File the executed DPA, and any memo, in the private evidence store.
      Record each key and SHA-256 digest.
- [ ] Record the transfer safeguard the DPA provides (for example standard
      contractual clauses). The founder needs it for the §11 basis.
- [ ] Save a copy of the vendor's sub-processor list as of signature (names
      and countries) to the evidence store. It fills placeholder P1 of the
      addendum.

## 2. Vendor assessment

Complete one column per vendor and file the result in the private evidence
store; the ledger cites its key and digest. Leave a cell as UNVERIFIED rather
than guess.

| Item                                                                     | PlanetScale | Depot | Cloudflare R2 (backups) |
| ------------------------------------------------------------------------ | ----------- | ----- | ----------------------- |
| Contracting entity and its country                                       |             |       |                         |
| Role: processor, sub-processor or independent controller                 |             |       |                         |
| DPA or terms: version, and the date signed or accepted                   |             |       |                         |
| Notice §4 categories it receives                                         |             |       |                         |
| Storage and processing regions                                           |             |       |                         |
| Sub-processors and their countries; the list's date                      |             |       |                         |
| Transfer safeguard (PDPA s.28 or s.29)                                   |             |       |                         |
| Security attestations held, and the report date                          |             |       |                         |
| Breach notice commitment to us (hours)                                   |             |       |                         |
| Deletion or return at contract end; how long deleted data is recoverable |             |       |                         |
| Backup or point-in-time retention it applies                             |             |       |                         |
| Vendor staff access to our data, and its controls                        |             |       |                         |
| Sub-processor change notice: channel and notice period                   |             |       |                         |
| Exit path                                                                |             |       |                         |
| Outcome (accept, accept with conditions, reject), by whom, on what date  |             |       |                         |

## 3. Subscribe to sub-processor changes

- [ ] Subscribe to the sub-processor change notices of PlanetScale, Depot and,
      if the founder names it as a counterparty, Cloudflare. Use a role mailbox.
- [ ] Record each vendor and the channel type (email list, feed or portal) in
      the ledger body, never the address.
- [ ] When a notice arrives, update the vendor's assessment column. A new
      destination country or a new category of recipient needs a notice
      revision, which can start a new §20 period.

## 4. Depot terms, DPA and runner region

- [ ] Review Depot's terms and DPA, accept or execute them, and file them.
- [ ] Record the runner region or regions Depot reports for the organisation,
      as region codes. The G7 ledger template merged in #3146 records the
      same value as `runner_region`; record it once and cite it in both
      entries.
- [ ] Record whether Depot's terms or DPA say that each job's machine and
      disk are destroyed when the job ends, and for how long Depot keeps them
      if not. Together with the drill removing its data volume
      (`docker rm -f -v`, [data inventory note 5](./data-inventory.md#notes)),
      this fills placeholder P13.
- [ ] Note in the assessment that the weekly restore drill already restores
      production archives on Depot under the standing exception
      [D-0](./zero-loss-plan.md#d-0). G1 is the step that names Depot in the
      notice.

## 5. Buckets: create empty and private, record regions

Create each new bucket empty, in the Cloudflare dashboard, with the
Asia-Pacific location hint. A location hint is a preference, not a guarantee,
so record the location the dashboard reports after creation; how R2 reports it
is UNVERIFIED, so write `unreported` if it shows none.

| Bucket (by role)        | Account                       | Action at G1                                     | Record                    |
| ----------------------- | ----------------------------- | ------------------------------------------------ | ------------------------- |
| Mongo backup bucket     | Production Cloudflare account | Exists. Create nothing                           | Its location, as a region |
| pg_dump primary         | Production Cloudflare account | Create, empty                                    | Its location, as a region |
| pg_dump offsite         | A separate Cloudflare account | Create, empty                                    | Its location, as a region |
| Private evidence bucket | The founder's choice          | Create, empty, if it does not exist (UNVERIFIED) | Its location, as a region |

- [ ] Every new bucket is private: no anonymous access, the R2 development
      URL off and no custom domain
      ([pg-backup R2 settings](../../scripts/pg-backup/README.md#r2-settings-zero-loss-plan-111)).
- [ ] Record whether the Mongo backup bucket has an object lock or a lifecycle
      rule today ([data inventory note 3](./data-inventory.md#notes)); the
      founder needs it for addendum placeholder P12.
- [ ] Do not create tokens or apply the lifecycle and lock rules here: step 5
      of the pg-backup runbook's founder steps does that after G2 and G3.
- [ ] Record who can read each backup bucket, from the members of each
      Cloudflare account and its R2 tokens, as roles (for example "founder",
      "backup job", "restore drill"), never a person's name or address. It
      fills placeholder P15.
- [ ] Names go to the private risk register only.

## 6. Notice wording and windows

- [ ] The founder settles the
      [addendum](../legal/thai-alignment/drafts/privacy-notice-migration-processors-addendum.bilingual.md)
      in English and Thai, and every placeholder it lists (P1 to P15) is
      filled or removed.
- [ ] Each window and each mechanism the revision states is in force on the
      day it takes effect. Otherwise the revision states the window that does
      apply, or drops the sentence. The mechanisms include the Depot teardown
      (P13), the restore replay and the deletion records (P14), and who can
      read the copies (P15); none is in force today. The addendum's window
      cross-check lists what is configured today.
      In particular the 30-day MongoDB backup window needs
      `BACKUP_RETENTION_DAYS=30` (decision 5, after the G0-a verdict), and the
      Railway native backups need a recorded retention
      ([data inventory note 1](./data-inventory.md#notes)).
- [ ] Merge the addendum into the complete notice in Legal Management, together
      with any other pending draft the founder chooses
      ([drafts README](../legal/thai-alignment/drafts/README.md)). A Legal
      Management document is bilingual, the English and Thai renditions in one
      markdown (`apps/api/src/legal-documents/legal-locales.ts`). The addendum
      is never published by itself.

## 7. Value-free ops alerts and tickets

G1 asks that ops alerts and tickets stay value-free.

- [ ] Each dead-man monitor's name and alert text (`BACKUP_DEADMAN_URL` today;
      the pg-backup and pg-restore-drill heartbeats once created) holds no
      bucket name, hostname, account id or connection string.
- [ ] The step summaries of the Depot restore drill and the capture probes hold
      only names, counts, digests and run ids.
- [ ] `npm run check:links` passes on main. Its redaction rules cover only
      `zero-loss-plan.md`, `approved-program.md`, `data-inventory.md` and
      `d4p-preview-checklist.md`. Every other `docs/migration` page gets link,
      anchor and vendor CLI checks only, and the drafts under `docs/legal` get
      a link check that ignores anchors. Read those pages and the open
      migration issues (#3009 and its sub-issues) by hand for a hostname,
      bucket name, account id, connection string or person.
- [ ] Record the date and PASS or FAIL in the ledger body, never a finding's
      text. A finding is removed first and treated under the leak warning.

## 8. Publish through Legal Management

- [ ] Publish the complete bilingual revision with a new version and
      effective date (notice §20, first bullet).
- [ ] Verify the SHA-256 receipt: the content digest Legal Management shows
      for the draft, and again for the published revision, must equal the
      digest of the bytes the founder published. Legal Management hashes the
      markdown after converting line endings to LF and normalising to NFC
      (`legalContentSha256` in
      `apps/api/src/legal-documents/legal-document.service.ts`), so compute
      the local digest the same way. Run over the bundled 3.2 text, this
      command reproduces `PRIVACY_3_2_CONTENT_SHA256`:

  ```sh
  node -e 'const t=require("fs").readFileSync(process.argv[1],"utf8").replace(/\r\n?/g,"\n").normalize("NFC");console.log(require("crypto").createHash("sha256").update(t,"utf8").digest("hex"))' <approved-notice-file>
  ```

- [ ] Record the version, the effective date and the digest for the ledger.

## 9. Notice §20: the 30-day wait or a founder record

Notice §20 promises at least 30 days' notice, by email or in-app notice, before
a change that materially affects members' rights (for example a new category
of recipient or a materially longer retention period) takes effect.

- [ ] **Founder record:** if the founder records that §20 does not apply, file
      that record; the ledger cites its key and digest.
- [ ] **Otherwise:** send the change notice, then wait until the effective date,
      at least 30 days later. The dispatch receipt is the date sent, the channel
      and the counts sent and failed, never an address. This checklist names no
      dispatch tool; record the one used.
- [ ] G1 is PASS only on or after the effective date.

## 10. Ledger entry

Ledger `g1-processor-transfer-update`. The template is
[`templates/g1-processor-transfer-update.md`](./ledger/templates/g1-processor-transfer-update.md).
Decision D5 is waived: founder merge of the pull request that contains the
preview and production entries is the approval record (signatures waived
6 Oct 2026 under D5). The founder supplies the privacy-notice facts and
publishes the revision himself; do not invent them. Until those fields are
recorded, `result`, `approval_quote` and `approved_at` stay
`PENDING-FOUNDER` (the checker accepts that token). `result: PASS` only
after the founder has completed steps 1 to 9 and the effective date has
passed.
The file lives under `docs/migration/ledger/**`, so a ledger change needs
a founder merge.

- [ ] Copy the template. Its `step_id` is `g1-processor-transfer-update`, the
      id `scripts/migration/d4-exit-status.mjs` reads (`STEP_IDS.g1`). Keep
      `plan_digest: none`, `run_id: dashboard` and `pre_counts: none`. In
      `post_counts`, write the dispatch counts or `none` when a memo applies.
      Fill `environment` on each entry; the template leaves the placeholder.
- [ ] Write one entry per environment the exit tracker checks: `preview`
      (the D4-P exit reads it, unless a PASS W-1 covers preview) and
      `production` (printed as `info`), with the
      same evidence ([D4 runbook](./d4-production-runbook.md)). Name them
      `entries/<date>-g1-processor-transfer-update-preview.md` and
      `-production.md`.
- [ ] `result: PASS` only when steps 1 to 9 are done and the effective date has
      passed. Fill the template's evidence fields: the DPA counterparty, the
      revision's version, effective date and content digest, the Depot runner
      region, each bucket's role and region, the sub-processor channels, the
      ops-alert check and the §20 outcome, plus the evidence key and SHA-256
      of every filed document. No hostname, bucket name, account id,
      credential or person.
- [ ] Merge the entries as the [ledger README](./ledger/README.md) describes
      (D5 waived; no `.sig`). Fill `PENDING-FOUNDER` facts at merge; do not
      invent them.

## Out of scope

- Checker rules that judge a filled G1 entry's evidence-field shapes. The
  template to copy is section 10.
- Shipping the new notice inside the app and moving its baseline pin
  (`apps/api/src/legal-documents/legal-baseline-hashes.ts`), and adding the
  new vendors to `data-processor-registry.ts` once code reaches them: agent
  PRs after publication.
- Cloudflare Workers and Hyperdrive. They first carry personal data when a
  Workers route serves members, and need their own notice rows before then.
- R2 tokens, lifecycle and lock rules: the pg-backup runbook, after G2 and G3.
