# Migration ledger

One entry per Gate-2 step and per "signed" item of the Mongo → Neon migration
([zero-loss plan §2.2](../zero-loss-plan.md)). An entry is the record that the
founder approved a step.

Founder decision 2026-10-06 11:38 ICT, quoted exactly: "skip signature and
merge". Decision D5 (detached SSH signatures, #3043) is waived. An entry
counts as approved when the founder merges the pull request that contains it.
GitHub merge by @KunanonJ is the approval record.

`allowed_signers` and optional `entries/*.md.sig` files stay in the tree for a
future re-enable. They are not required.

## Entry format

`entries/<YYYY-MM-DD>-<step-id>.md`, copied from [TEMPLATE.md](TEMPLATE.md).
The front matter has these fields, all required:

| Field                       | Value                                                               |
| --------------------------- | ------------------------------------------------------------------- |
| `step_id`                   | The plan's step id, in lowercase kebab case, e.g. `oplog-retention` |
| `environment`               | `preview` or `production`                                           |
| `plan_digest`               | The 16-hex `plan_digest` from `ops-run <step> --dry-run`, or `none` |
| `operator`                  | Who ran it; a per-person database user after G6                     |
| `approver`                  | `founder`, unless the plan names another approver                   |
| `approval_quote`            | The approval, quoted exactly                                        |
| `approved_at`               | ISO 8601 UTC timestamp of the approval                              |
| `pre_counts`, `post_counts` | Value-free counts, or `none`                                        |
| `run_id`                    | Depot run id, Railway deployment id, or `dashboard`                 |
| `result`                    | `PASS`, `FAIL` or `ABORTED`                                         |

Entries hold no personal data, credentials, connection strings, hostnames or
document ids. Raw evidence goes to the private evidence bucket, referenced by
its key. A stage charter (plan §2.2 batching) is an entry whose body lists the
step digests it pre-approves.

## Gate templates

A gate that records more than the base fields has its own template under
`templates/`, copied the same way and used instead of TEMPLATE.md for that
gate's steps. The checker allows `templates/*.md` and keeps the same value rules
on them as on entries.

- [templates/g7-spend-headroom.md](templates/g7-spend-headroom.md) (G7, #3035)
  adds `spend_limit_before_usd`, `spend_limit_usd`, `projected_monthly_usd`,
  `alert_thresholds_pct`, `database_alert_usd`, `database_alert_on` and
  `runner_region`. Every entry whose step id is `g7` or starts with `g7-` must carry them
  in their shape, with `pending-g3` in both database alert fields or in
  neither, and a `result` of exactly `PASS`, `FAIL` or `ABORTED`. A G7 `PASS`
  also needs `spend_limit_usd` of at least twice `projected_monthly_usd`, and
  alerts at 75% and 90%. The numbers come from the
  [G7 cost worksheet](../g7-cost-worksheet.md).
- A G7 `PASS` that records `pending-g3` covers the Railway hard limit and its
  alerts only. The plan's G7 database alert stays open until a later G7 entry
  records it.
- The 2026-10-06 fill is
  [entries/2026-10-06-g7-spend-headroom.md](entries/2026-10-06-g7-spend-headroom.md).
  The Railway hard limit is 80 USD and 75%/90% alerts are confirmed. Founder
  merge of this entry's PR is the approval record.
- [templates/g1-processor-transfer-update.md](templates/g1-processor-transfer-update.md)
  (G1, #3031) adds `dpa_counterparty`, `revision_version`, `effective_date`,
  `content_digest`, `runner_region`, `bucket_regions`, `subprocessor_channels`,
  `ops_alert_check`, `section_outcome`, `evidence_key` and
  `evidence_digest`. `section_outcome` is the notice §20 result, and
  `evidence_digest` is the SHA-256 of each filed document. `runner_region`
  is the same field the G7 template records. `plan_digest` is `none`,
  `run_id` is `dashboard` and `pre_counts` is `none`. `post_counts` is the dispatch counts, or `none` when a memo
  applies. The template's `environment` stays a placeholder and its `result`
  is not `PASS`. Preview and production fills live at
  [entries/2026-10-06-g1-processor-transfer-update-preview.md](entries/2026-10-06-g1-processor-transfer-update-preview.md)
  and
  [entries/2026-10-06-g1-processor-transfer-update-production.md](entries/2026-10-06-g1-processor-transfer-update-production.md).
  They are not `PASS`: the founder supplies the privacy-notice facts and
  publishes the revision himself (6 Oct 2026: no counsel review of the
  notice). Fill those facts first; do not invent them. `result`,
  `approval_quote` and `approved_at` stay `PENDING-FOUNDER` until then
  (the checker accepts that token). Founder merge of the filled ledger PR
  is the approval record (signatures waived 6 Oct 2026 under D5). Remaining
  evidence fields are `PENDING-FOUNDER`.
- [templates/g3-create-prod-database.md](templates/g3-create-prod-database.md)
  (G3, #3024) keeps the base fields (`plan_digest: none`, `run_id: dashboard`,
  `environment: production`). The body has blanks for C1–C9, `roles.sql`,
  `roles:diff`, the follow-up PlanetScale allowlist PR, and step 7 JSON.
  The unsigned paste file is
  [g3-create-prod-database-draft.md](../g3-create-prod-database-draft.md).
  It is not a signed entry. Founder Console create on 2026-10-06 13:11 ICT
  (Cloudflare-billed, Postgres 18.6, ap-southeast-1, PS-5 HA, 15 USD/mo,
  Initializing, no passwords) is recorded there; G3 is not PASS until
  `roles:diff` and the four JSON files (or a quoted Console exception) land.
  Do not sign it in the post-create PR.
- [templates/w-1-synthetic-only-preview-waiver.md](templates/w-1-synthetic-only-preview-waiver.md)
  (W-1, #3009) adds `data_class`, `applies_to` and `revoked_if`. Every entry
  whose step id is `w-1` or starts with `w-1-` must carry them in their
  shape (`synthetic`, `preview`, `real-data-detected`), with
  `environment: preview`. `result` may be `PASS`, `FAIL`, `ABORTED` or
  `PENDING-FOUNDER`. W-1 never applies to production or to real customer
  data. The 2026-10-07 fill is
  [entries/2026-10-07-w-1-synthetic-only-preview-waiver.md](entries/2026-10-07-w-1-synthetic-only-preview-waiver.md).
  It is `PASS`. A PASS W-1 lets the D4-P preview tracker treat `prereq-g1`
  and `prereq-g2` as MET; production G1/G2 stay required for any real
  customer data and remain unmet.
- [entries/2026-10-10-w-2-github-free-preview-cloudflare.md](entries/2026-10-10-w-2-github-free-preview-cloudflare.md)
  (W-2, draft Amendment A1.17) uses [TEMPLATE.md](TEMPLATE.md) with
  `environment: preview`. The organization stays on GitHub Free, so it
  replaces "Buy GitHub Team and enforce branch protection" for one
  preview-only Cloudflare Workers token, under compensating controls. It is
  `PENDING-FOUNDER` until the account's Worker list is recorded. On
  2026-10-10 the founder confirmed #2785 actions 1–5. Provenance passed, and
  the hidden-code sweep is clean after 154 stale infected branches were
  deleted. Production still needs H0 step 3 in full.
- [entries/2026-10-10-cf-preview-upload-founder-mac.md](entries/2026-10-10-cf-preview-upload-founder-mac.md)
  records the first Cloudflare preview upload (2026-10-10, `PASS`): the
  synthetic API, admin and gateway Workers, from a verified `main` commit,
  run from the founder's machine with no new credential. W-2 found that a
  Workers token would expose all 27 Workers in the account.
- [entries/2026-10-10-w-3-agent-preview-database-credential.md](entries/2026-10-10-w-3-agent-preview-database-credential.md)
  (W-3, draft Amendment A1.19) records one agent credential for
  `gogocash-preview` only, under W-1. It is `PENDING-FOUNDER` until the
  founder records the preview role's Keychain item name and Railway access
  scoped to preview. Every other K-D4 rule stands.
- A D4-P preview-defaults fill uses [TEMPLATE.md](TEMPLATE.md) with
  `step_id: d4p-preview-decisions` and `environment: preview`. The
  2026-10-07 fill is
  [entries/2026-10-07-d4p-preview-decisions.md](entries/2026-10-07-d4p-preview-decisions.md).
  It records K-D2 through K-D9 (2026-10-07 16:51 ICT; K-D2 changed to
  cluster B on 16:59 ICT). The D4-P exit failover drill needs HA, so
  preview must be resized to cluster A before that drill. It is `PASS`.
  K-D4 (MCP scope) stays founder-owned and is not done, and is required
  before `gogocash-preview` is created. #3042 decisions 2, 4 and 5, and
  #3046, stay not decided. #3048: the private evidence bucket must exist
  before the preview backup.
- A D4-P create-preview-database fill uses [TEMPLATE.md](TEMPLATE.md) with
  `step_id: d4p-create-preview-database` and `environment: preview`. The
  2026-10-07 fill is
  [entries/2026-10-07-d4p-create-preview-database.md](entries/2026-10-07-d4p-create-preview-database.md).
  It records the dashboard create and the psql apply of roles.sql,
  sync-schema.sql and control-schema.sql. `approval_quote` and
  `approved_at` record the founder approval at 2026-10-07 21:15 ICT.
  `result` stays `PENDING-FOUNDER` until `roles:diff` runs on a
  `--print-query` snapshot (checklist steps 8 and 13). Only step 8 remains.
- A founder-delegated decisions fill uses [TEMPLATE.md](TEMPLATE.md) with
  `step_id: founder-delegated-decisions` and `environment: production`. The
  2026-10-08 fill is
  [entries/2026-10-08-founder-delegated-decisions.md](entries/2026-10-08-founder-delegated-decisions.md).
  Status: decided by Grok Bot on founder delegation 2026-10-08, pending
  founder merge (`approved_at` and `result` stay `PENDING-FOUNDER` until
  then). It records:
  - D-0, with #3046 kept as `archive-meta/v1` with namespace names;
  - the seven D1 questions from #3155;
  - `pg_trgm` on preview;
  - K-D4, including how to handle the databases created before it;
  - #3042 decisions 2, 4 and 5;
  - the G6 and ops-run supporting choices;
  - plan decisions 8, 11 (provisional) and 14.

  Decision 10 stays open until the #3019 spike data exists. On merge it
  supersedes the "not decided" lines above for #3042 decisions 2, 4 and 5,
  and for #3046. The founder's live steps are in
  [founder-runbook-2026-10-08.md](../founder-runbook-2026-10-08.md).

## Approval (D5 waived)

<a id="signing-founder-decision-d5"></a>

Squash merges replace commit signatures. D5 used a detached SSH signature
next to each entry. The founder waived that on 2026-10-06 11:38 ICT
("skip signature and merge"). Approval is the GitHub merge of the PR that
adds the entry.

To re-enable D5 later: put one presence-required key in `allowed_signers` as
`founder namespaces="gogocash-migration-ledger" <type> <public key>`, sign
each entry with `ssh-keygen -Y sign -f <founder key> -n gogocash-migration-ledger entries/<name>.md`,
and restore the checker's signature rules.

## Verification

```sh
node scripts/check-migration-ledger.mjs
```

It runs in the DevSecOps `provenance` job on every PR and lane push. Output
names a path and a rule, never a value. Exit 0 clean, 1 a violation, 2 a usage
error.

Automerge refuses any PR that touches `docs/migration/ledger/**`; the founder
merges ledger PRs interactively. Until branch protection exists (#2785) these
checks are tripwires, not locks.

## D4-P run start and exit

The preview 7-day run ([d4p-run-runbook](../d4p-run-runbook.md#run-start-how-the-7-day-run-is-recorded))
is recorded with three PASS entries, all `environment: preview`, in this
order:

1. **`d4-seed-archive`** — after the seeding archive and archive-meta
   (`archive_key`, `applied_at`). Starts the 48 h stream-open clock, not the
   7-day streak.
2. **`d4-seed-load`** — after load + verify (deployment id as `run_id`).
3. **`d4-stream-open`** — when the bridge opens the stream (start, T0,
   archive-meta sha256). Counting nights for `nightly-compares` begin on
   this entry's UTC date.

Copy [TEMPLATE.md](TEMPLATE.md). Do not invent a separate `d4p-run-start`
step id; the three entries above are the run start. End the run only when
`node scripts/migration/d4-exit-status.mjs --env preview --evidence <dir>
--coverage-min <N>` exits 0 (MET), then ledger **`d4p-exit`**
([runbook §12](../d4p-run-runbook.md#12-the-7-day-exit-and-the-d4p-exit-entry)).
Production reads that exit as `prereq-d4p-exit`.

`plan_digest` on these entries is `none` unless an `ops-run` apply produced
one. Do not put the Mongo G6 lock digest from
[`g6-plan.lock.json`](../g6-plan.lock.json) (`35621f87297e1dd4`) in a
Postgres `roles:diff` or D4-P seed entry: that value is the Mongo G6
role-plan digest from `g6-roles.mjs`, not a `roles:diff` output.

## Closing keywords

Ledger pull requests (and any other PR whose issue is not actually finished)
must use `Refs #NNNN` in the title, body and commit messages. Never
`Closes`, `Fixes`, or `Resolves`. GitHub closes the issue on merge when
those words appear. #2785 must stay open until G2 is really PASS; merging
[#3310](https://github.com/mygogocash/gogocash-monorepo/pull/3310) closed it
via a closing keyword and it had to be reopened.
