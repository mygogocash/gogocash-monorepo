# Legacy quest reward reconciliation and manifest resolution

This runbook freezes historical legacy quest payouts before any keyed scheduler
is enabled. It is deliberately fail-closed: a missing key or missing row is not
evidence that a user was unpaid.

The commands below default to dry-run. Do not use them against a hosted database
until a database backup, the reviewed evidence file, the change ticket, and a
rollback owner are all recorded. This implementation was originally verified
against isolated local standalone MongoDB and replica-set test databases. On
2026-07-18 the reconciliation was run against the hosted dev and staging
Railway environments as part of the quest task-v2 rollout (GitHub issue #353)
and was a no-op on both — see "Execution status" below. No hosted apply has
been performed against production; the pre-apply requirements above still hold
there.

## Execution status

- 2026-07-18 — dev and staging (Railway): run as part of the completed quest
  task-v2 rollout (GitHub issue #353, closed with acceptance evidence). The
  reconciliation was a no-op on both environments: 0 legacy quests,
  0 memberships, 0 membership tiers, and 0 legacy reward manifests, resolution
  commands, or social rewards. Both environments now run authenticated
  single-node replica sets (rs0; Mongo 8.0.4 dev, 8.3.4 staging), so
  multi-document transactions commit.
- Purchase-identity note: `conversions.conversion_id_1` is now NON-unique on
  dev and staging (task-v2 index migration; the legacy unique index was
  dropped and recreated non-unique). Canonical provider-conversion uniqueness
  is enforced by the partial composite unique index
  `uniq_conversion_provider_identity` on (source, provider_account,
  provider_conversion_id), and `conversion_id_1` must remain non-unique even
  if `QUEST_TASK_V2_ENABLED` is rolled back to false. The staging pre-check
  found 0 duplicate identity groups across 2907 string-identity conversions
  (all source=involve).
- Production: not yet run. The safety contract and pre-apply requirements in
  this runbook apply unchanged.

## Safety contract

- `reward_model: task_v2` is never read or modified by this workflow.
- A legacy scheduler runs only for reconciliation version `1` with status
  `ready`.
- Historical rows remain unkeyed unless their lineage is proven. The partial
  unique indexes intentionally permit multiple unkeyed rows.
- Rank and special-point schedulers replay immutable recipient manifests. They
  never recompute a leaderboard during a retry.
- Both the `rank` and `special-next-round` manifests are required for every
  legacy quest. Every reviewed candidate is either included or explicitly
  excluded with a reason.
- The first resolver write freezes the quest's payout configuration checksum,
  config/campaign revisions, command key, and plan checksum. Legacy economics,
  schedule, and configured social destinations cannot change after resolution
  starts.
- A resolution command is `preparing` until the exact reviewed pair is durable.
  Reconciliation withholds `ready` unless that one command is `complete` and
  names both immutable manifest hashes.
- Purchase Point creation runs only from durable conversion state `ready`; the
  canonical provider identity and frozen amount are persisted before payout.
- An empty recipient set requires a written `no_recipient_reason` based on
  reviewed external evidence. Database absence alone is not an acceptable
  reason.
- Apply commands require the dry-run checksum, credential-free target
  fingerprint, and explicit quest id. Any drift aborts before a write.

## 0. Backfill historical reward tiers (only when `quest.rewards` is empty)

Added 2026-08-15 (#1494). Every 2026 closed quest reached settlement with an
empty `rewards` array: the legacy payout read prizes from the mutable
RewardList, which this reconciliation deliberately refuses as historical proof
(`mutable_reward_fallback`), and the admin reward editor freezes once a window
closes (`QUEST_ECONOMICS_WINDOW_CLOSED`). Without tiers on the quest document,
step 1 quarantines the quest and steps 3-4 can never reach `ready` — so tier
backfill is step 0, and it is skipped entirely for quests that already carry
tiers.

Prepare an evidence file. The attestation must be the exact sentence exported
as `LEGACY_TIER_BACKFILL_ATTESTATION`; each quest's `source` names the reviewed
external evidence for the amounts (announcement copy, campaign images — the
current RewardList row only if attested unchanged since that month):

```json
{
  "attestation": "<LEGACY_TIER_BACKFILL_ATTESTATION, verbatim>",
  "quests": [
    {
      "quest_id": "<24-hex quest id>",
      "source": "February 2026 quest announcement, prize table screenshot",
      "tiers": [
        { "rank": 1, "reward": 5000 },
        { "rank": 2, "reward": 3000 }
      ]
    }
  ]
}
```

Ranks must cover 1..n exactly once; rewards are positive THB amounts (currency
defaults to explicit `THB` on write). The batch is all-or-nothing: one blocked
quest (unknown, open, task_v2, already-tiered, already-reconciled, or already
backfilled) empties the whole plan.

```bash
node -r ./scripts/register-swc-runtime.cjs scripts/backfill-legacy-quest-reward-tiers.ts \
  --dry-run \
  --evidence-file=</absolute/path/to/tier-evidence.json> \
  --run-id=<change-ticket>-tiers
```

Review the report: per-quest operations must expect the exact observed absence
and set only `rewards` plus the four `legacy_reward_tier_backfill_*`
provenance fields. Then apply with the dry-run's checksum and the target
fingerprint from the same report:

```bash
node -r ./scripts/register-swc-runtime.cjs scripts/backfill-legacy-quest-reward-tiers.ts \
  --apply \
  --evidence-file=</absolute/path/to/tier-evidence.json> \
  --run-id=<change-ticket>-tiers \
  --confirm-checksum=<dry-run-evidence-checksum> \
  --confirm-target=<target-fingerprint>
```

Keep the confirmed apply report; it is the rollback artifact
(`--rollback --report-file=... --confirm-checksum=<rollback_checksum>
--confirm-target=...`). The same pre-apply requirements as every other apply in
this runbook hold: database backup, reviewed evidence file, change ticket,
rollback owner. This step writes no reconciliation fields and no payouts; a
wrong tier table is still caught downstream by the manifest amount cross-check
(`amount_currency_rank_mismatch`) before anything pays.

## 1. Run the base reconciliation dry-run

Run from `apps/api` with `MONGO_URI` injected by the approved secret mechanism.
Do not paste credentials into shell history or the evidence file.

```bash
node -r ./scripts/register-swc-runtime.cjs scripts/reconcile-legacy-quest-rewards.ts \
  --dry-run \
  --run-id=<change-ticket>-inventory
```

Archive the complete JSON report. Review:

- `target_fingerprint` and `evidence_checksum`;
- every planned operation and preimage in `backup`;
- every quarantine reason and record id;
- confirmation that `task_v2_quests_excluded` is correct;
- confirmation that no identity was derived from an absent row.

The first confirmed apply is allowed to backfill proven row identities, create
the partial unique indexes, and publish `quarantined` state. It must not make a
quest `ready` while either immutable manifest is missing.

```bash
node -r ./scripts/register-swc-runtime.cjs scripts/reconcile-legacy-quest-rewards.ts \
  --apply \
  --run-id=<change-ticket>-quarantine \
  --confirm-checksum=<dry-run-evidence-checksum> \
  --confirm-target=<dry-run-target-fingerprint> \
  > /absolute/path/to/confirmed-apply-report.json
```

Any CAS conflict or index failure is a stop condition. Archive the apply report
and rerun dry-run; never reuse the old checksum.

The checksum confirms the data, not the code. Run the dry-run and the apply
from the same deployed build, at or after `d86a7ec8d` (#3100 slice 3b), and
before the apply check that no `purchase-state:` operation leaves a row
`ready` without `legacy_point_balance_only: true`. Each operation that sets
`legacy_point_reconciliation_status: 'ready'` must either also set the mark
or target a row that already has it. An operation sets only the fields that
change, so the report does not show a mark the row already has: look those
rows up by the operation's `id` (see
`docs/runbooks/3100-purchase-points-owed.md`).

## 2. Prepare reviewed manifest evidence

Use one JSON file per quest. The file is an audit input, not an export inferred
from current database absence. It must name the source review and contain both
manifest types. Payout keys are not accepted from the operator; the resolver
derives them from quest, user, reward type, and rank.

```json
{
  "quest_id": "<24-character quest ObjectId>",
  "reconciliation_version": 1,
  "reviewed_by": "<operator identity>",
  "review_reference": "<ticket or immutable evidence location>",
  "completeness_attestation": "reviewed_complete_recipient_and_exclusion_set",
  "manifests": [
    {
      "reward_type": "rank",
      "recipients": [
        {
          "user_id": "<included user ObjectId>",
          "rank": 1,
          "amount": 1200,
          "currency": "THB"
        },
        {
          "user_id": "<excluded user ObjectId>",
          "rank": 2,
          "amount": 800,
          "currency": "THB",
          "excluded": true,
          "exclusion_reason": "<reviewed reason>"
        }
      ]
    },
    {
      "reward_type": "special-next-round",
      "recipients": [],
      "no_recipient_reason": "<reviewed evidence proving an intentional empty set>"
    }
  ]
}
```

For an included rank recipient, amount and currency must match the quest's
immutable `rewards` snapshot. Excluded candidates do not mint an effect but stay
in the manifest as evidence. A manifest may use `no_recipient_reason` only when
its recipient list is empty.

## 3. Resolve the two manifests with guarded CAS

The quest must still be `pending` or `quarantined` at reconciliation version
`1`. Dry-run validates the complete evidence, derives payout identities, hashes
empty-set reasons, verifies rank economics, and reports manifest hashes.

```bash
node -r ./scripts/register-swc-runtime.cjs scripts/resolve-legacy-reward-manifests.ts \
  --dry-run \
  --quest-id=<quest-id> \
  --evidence-file=</absolute/path/to/reviewed-evidence.json>
```

Have a second reviewer compare the reported included/excluded counts and hashes
to the evidence source. Apply only the unchanged plan:

```bash
node -r ./scripts/register-swc-runtime.cjs scripts/resolve-legacy-reward-manifests.ts \
  --apply \
  --quest-id=<quest-id> \
  --evidence-file=</absolute/path/to/reviewed-evidence.json> \
  --confirm-quest=<quest-id> \
  --confirm-checksum=<dry-run-plan-checksum> \
  --confirm-target=<dry-run-target-fingerprint>
```

The resolver is a standalone-safe, recoverable state machine. It performs these
guarded writes in order:

1. Revalidate the live payout configuration and quest snapshot, then CAS-freeze
   the command key, plan/config checksums, and resolution start time at the
   expected config/campaign revisions.
2. Idempotently create the immutable resolution command in `preparing` state.
3. Insert each manifest independently with `$setOnInsert`, then compare every
   persisted immutable evidence field to the confirmed plan.
4. Verify that the quest has exactly the two confirmed manifest hashes, then
   mark the command `complete`.

Concurrent identical applies produce one `inserted` result and idempotent
`already_applied` results. If a process stops after the freeze, command insert,
or first manifest, rerun the same confirmed evidence: the resolver validates
the durable prefix, inserts only the missing manifest, and completes the
command. A conflicting command or manifest is an immutable-evidence conflict
and is never overwritten. A partial command never makes the quest `ready`.

## 4. Rerun reconciliation before enabling schedulers

Manifest resolution does not set a quest to `ready`. Run the base reconciliation
again, review the new report, and confirm that the target quest has no remaining
quarantine entries. Apply its new checksum and target using the command in step

1. Quest readiness is the final write, after data backfills and index checks.

If a quarantine remains:

- `missing_recipient_manifest`: the evidence file omitted a manifest or the
  resolver was not applied.
- `invalid_recipient_manifest`: stop. Compare the stored document with its
  archived resolver output and database backup. Do not replace immutable
  evidence with a newly inferred list.
- `incomplete_manifest_resolution`: rerun the same confirmed resolver plan if
  its command and existing manifest are compatible. Stop for any command,
  checksum, or manifest conflict.
- `quest_config_checksum_mismatch`: stop. The quest economics, schedule, or
  configured social destinations changed after review; do not refresh the
  checksum from the mutated row.
- `rank_manifest_coverage_mismatch` or `rank_user_identity_conflict`: stop.
  Resolve the exact manifest/effect coverage or `user_id`/`aff_sub1` conflict;
  zero, partial, orphaned, or extra rank effects cannot publish readiness.
- `purchase_identity_conflict`, `duplicate_purchase_effect`, or
  `purchase_missing_effect`: stop. A purchase Point must map to exactly one
  canonical provider conversion and durable conversion payout state.
- `unsupported_purchase_currency`: stop. An unpaid non-THB/non-USD conversion
  has no immutable quote and must not enter `ready` state.
- `amount_currency_rank_mismatch`, `partial_round`, or `duplicate_round`:
  reconcile the reviewed payout export against the named source rows; correct
  only a proven source-data error under its own audited migration, then rerun.
- `missing_quest_lineage`, `social_referral_ambiguity`,
  `purchase_lineage_mismatch`, or `overlapping_quest_windows`: obtain external
  lineage evidence and perform a separately reviewed identity backfill. A
  manifest does not override ambiguous Point or Conversion provenance.
- `absence_does_not_prove_unpaid`: supply a complete reviewed manifest,
  including an explicit reviewed empty-set reason when appropriate. Never clear
  this quarantine because no row was found.
- `task_v2_legacy_effect` or `unknown_reward_model`: stop and investigate the
  model classification; this workflow must not override it.

## 5. Acceptance and rerun checks

Before allowing the scheduled/manual endpoints to run, verify:

- both manifest documents exist with the dry-run hashes and review metadata;
- the named quest is `ready`, version `1`, and not `task_v2`;
- the six unique indexes exist:
  `uniq_point_idempotency_key`, `uniq_conversion_quest_payout_key`,
  `uniq_social_reward_legacy_payout_key`,
  `uniq_legacy_reward_manifest_key`,
  `uniq_legacy_reward_manifest_quest_type`, and
  `uniq_legacy_reward_resolution_command`;
- the resolution command is `complete`, its plan/config checksums match the
  frozen quest markers, and its expected hashes are exactly the two stored
  manifests;
- another reconciliation dry-run plans zero writes for the quest;
- rerunning the manifest resolver reports `already_applied`;
- a crash/retry test uses the same payout keys and does not complete the quest
  before all recipient effects exist.

After the first scheduler run, compare manifest recipients to keyed Point,
SocialReward, and Conversion effects. Included recipients must have exactly one
effect; excluded recipients must have none.

## Rollback and incident handling

The apply report contains exact changed-field preimages, reverse-order rollback
operations, and a `rollback_checksum`. Archive the complete apply JSON to an
absolute path. With schedulers disabled and an approved incident owner, execute
only that artifact against its original target:

```bash
node -r ./scripts/register-swc-runtime.cjs scripts/reconcile-legacy-quest-rewards.ts \
  --rollback \
  --run-id=<change-ticket>-rollback \
  --report-file=</absolute/path/to/confirmed-apply-report.json> \
  --confirm-checksum=<apply-report-rollback-checksum> \
  --confirm-target=<apply-report-target-fingerprint>
```

Rollback restores exact preimages in reverse CAS order. A row already at its
preimage is an idempotent `already_restored`; any third-party drift is a
`cas_conflict` and a stop condition. Never edit the archived report or invent a
replacement preimage. The JSON marker `__gogocash_legacy_reward_absent__`
preserves fields that were absent before apply so rollback can issue an exact
`$unset`; do not remove or rewrite that marker.

A failed resolver can leave a frozen `preparing` command and one compatible
manifest. This is an expected recoverable prefix, not readiness: rerun the same
confirmed manifest plan to complete the exact pair. Do not delete the command
or partial manifest.

If reviewed manifest evidence is later proven wrong, immediately set the quest
back to a non-ready state through an audited incident change and preserve the
stored manifests and reports as evidence. Do not delete or overwrite them in
place. Determine compensating ledger actions with Finance; keyed idempotency
prevents duplication but does not authorize silently reversing a paid reward.

## Purchase cashback reversal (clawback)

`reverseCompletedPurchaseConversion`
(`apps/api/src/tasks/legacy-purchase-reversal.ts`) exists and is unit-tested,
and **nothing calls it**. That is deliberate, not an oversight.

It closes an asymmetry: the quest task-v2 path already emits a compensating
`type: 'remove'` ledger row when a conversion reverses, while the legacy
purchase path had none — `add_point: { $ne: true }` prevents re-crediting but
never undoes an existing credit. So a conversion that was approved, paid out,
and later rejected by the network left the points in place.

The function mirrors `awardReconciledPurchaseConversion`'s discipline:

- It reverses only the **frozen** `legacy_point_amount` as persisted, never a
  recomputed one. An FX-rate change between payout and reversal would otherwise
  debit a different number than was credited. A missing frozen amount is a
  refusal, not a guess.
- It claims the reversal with a CAS update **before** touching the ledger, so a
  crash between the two leaves a retryable state rather than a silent
  double-debit window.
- The debit is idempotent under `legacy:purchase:reversal:conversion:<identity>`
  — a namespace disjoint from both the payout key
  (`legacy:purchase:conversion:<identity>`) and the quest task-v2 compensation
  key, so the legacy and quest paths cannot double-debit the same user for one
  reversed conversion.

### Why the trigger is unwired

It is unresolved how `legacy_point_reconciliation_status` reaches `'ready'` for
a brand-new conversion in steady state. The only writer found is the one-time
reconciliation planner. Until that is settled, a scanner that automatically
reverses could fire against rows the planner is still moving.

**Until it is wired, reversals are a manual operator action:** invoke the
function against a specific conversion `_id`, with the same evidence discipline
the rest of this runbook requires. Keyed idempotency prevents duplication but
does not authorize silently reversing a paid reward — confirm the compensating
action with Finance first.

### Before wiring a trigger

Settle the `'ready'` question above, then decide the scanner's home: extending
the legacy cron in `apps/api/src/point/tasksService.ts`, or a separate
reconciliation script. Whichever is chosen must be gated the same way the rest
of the legacy payout path is, and must not reverse a conversion whose
`legacy_point_reconciliation_status` is anything other than `'completed'`.
