# Current Quest provisional-score rollout

This runbook applies only to Quest `6a43f952106c296bf96389be` and only to
conversion timestamps in:

- start inclusive: `2026-06-30T17:00:00.000Z` (`2026-07-01 00:00`
  Bangkok)
- end exclusive: `2026-07-31T17:00:00.000Z` (`2026-08-01 00:00`
  Bangkok)
- late-arrival grace end: `2026-08-07T17:00:00.000Z`
  (`2026-08-08 00:00` Bangkok)

Production currently stores the stale UTC date preimage
`2026-07-01T00:00:00.000Z` through `2026-07-31T00:00:00.000Z`. Activation must
match those two old values exactly and install shadow scoring **without
changing the top-level Quest dates**. The live cutover later atomically changes
both dates to the approved Bangkok equivalents above together with the
`shadow -> live` read-pointer switch. It must not accept any other preimage.

The goal is live ranking from tracked pending conversions without creating
withdrawable cashback. The projection is separate from `Point`, wallet,
withdrawal, and payout records. Pending, approved, and paid conversions may
rank; terminal transitions reverse the frozen provisional score exactly once.

## Hard stops

Do not run an apply command unless all of the following are true:

- the production release containing the provisional-score schemas, index
  catalog,
  source ingestion, consumer, public read gate, and operator runtime passed CI;
- `QUEST_TASK_V2_ENABLED` remains unchanged;
- a fresh Railway production Mongo backup has an immutable backup ID and a
  tested restore path;
- an independent reviewer approved the exact private dry-run artifact;
- `quest_conversion_score_operations` has a unique `_id` receipt constraint;
- the command's target, plan, preimage, projection, and rollback checksums match
  the reviewed dry-run;
- the private report directory is absolute, outside this repository, mode
  `0700`, and excluded from sync or source control;
- no ambiguous or quarantined rows remain before cutover or freeze;
- the current Quest's missing reward/distribution configuration is resolved
  before any winner or payout operation. Ranking rollout is not payout
  authorization.
- the legacy reward-evidence generator refuses every Quest with
  `provisional_scoring`, including frozen Quests. Any future cash-prize flow
  requires a separate Finance-approved frozen-manifest implementation and
  break-glass review; this rollout cannot unlock it.

The CLI runs canary, backfill, resume, gap scan, authoritative reconciliation
attestation, and batch rollback through the dedicated atomic
`quest-provisional-score.operator-runtime`. Never bypass that runtime with
direct Mongo writes.

The activation dry-run reports every required index as present, missing, or
mismatched. Confirmed activation creates only missing indexes from the
authoritative catalog before the Quest CAS, then verifies exact key/name/unique
parity. A same-name definition mismatch fails closed; never drop or replace a
production index ad hoc.

## Runtime gates

Deploy first with all scoring disabled:

```text
QUEST_PROVISIONAL_SCORE_MODE=off
QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED=false
QUEST_PROVISIONAL_SCORE_QUEST_IDS=
```

After schema/index verification and the `activate` CAS succeeds, enable only
the current Quest in shadow:

```text
QUEST_PROVISIONAL_SCORE_MODE=shadow
QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED=true
QUEST_PROVISIONAL_SCORE_QUEST_IDS=6a43f952106c296bf96389be
```

Shadow mode ingests and reconciles the projection but must not change the
customer leaderboard. Public reads switch only after the Quest document moves
from `provisional_scoring.state=shadow` to `live`.

Emergency processing brake:

```text
QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED=false
QUEST_PROVISIONAL_SCORE_MODE=off
```

That stops new projection work. If the Quest is already live, use the reviewed
cutover rollback artifact to CAS it back to shadow; changing an environment
variable alone is not proof that customer reads stopped using the live
projection.

## Prepare one private operator session

Run commands from the repository root. Load `MONGO_URI` from the production
secret manager or Railway shell; never paste it into shell history, a report,
or a ticket.

Set these non-secret values for one reviewed operation:

```bash
export QUEST_SCORE_REPORT_DIR='/absolute/private/path/outside/the/repository'
export QUEST_SCORE_OPERATOR_ID='ops-alias'
export QUEST_SCORE_REVIEWER_ID='independent-reviewer-alias'
export QUEST_SCORE_REVIEW_REFERENCE='QUEST-CHANGE-2026-07'
export QUEST_SCORE_BACKUP_ID='railway-snapshot-id'
```

The operator and reviewer aliases must differ. The review reference accepts
only a ticket/change identifier, not an email address, name, credential, or
free-form note.

Every dry-run and its apply must reuse the same `--run-id`, backup ID, scope,
operator, reviewer, review reference, and action options. Copy checksums only
from the fresh dry-run stdout/private artifact.

## 1. Activate the exact Quest in shadow

Dry-run:

```bash
npm run operate:quest-conversion-score -w gogocash-api -- \
  --action=activate \
  --dry-run \
  --run-id=activate-current-quest-20260728-01 \
  --quest-id=6a43f952106c296bf96389be \
  --window-start=2026-06-30T17:00:00.000Z \
  --window-end-exclusive=2026-07-31T17:00:00.000Z \
  --operator-id="$QUEST_SCORE_OPERATOR_ID" \
  --reviewed-by="$QUEST_SCORE_REVIEWER_ID" \
  --review-reference="$QUEST_SCORE_REVIEW_REFERENCE" \
  --backup-id="$QUEST_SCORE_BACKUP_ID" \
  --report-dir="$QUEST_SCORE_REPORT_DIR"
```

The reviewed plan must have `expected_scoring=null` and
`next_scoring.state=shadow`, plus the complete required-index inventory. Apply
only after recording the dry-run
`target_fingerprint`, `plan_checksum`, and `preimage_checksum`:

```bash
npm run operate:quest-conversion-score -w gogocash-api -- \
  --action=activate \
  --apply \
  --run-id=activate-current-quest-20260728-01 \
  --quest-id=6a43f952106c296bf96389be \
  --window-start=2026-06-30T17:00:00.000Z \
  --window-end-exclusive=2026-07-31T17:00:00.000Z \
  --operator-id="$QUEST_SCORE_OPERATOR_ID" \
  --reviewed-by="$QUEST_SCORE_REVIEWER_ID" \
  --review-reference="$QUEST_SCORE_REVIEW_REFERENCE" \
  --backup-id="$QUEST_SCORE_BACKUP_ID" \
  --report-dir="$QUEST_SCORE_REPORT_DIR" \
  --confirm-target='<dry-run-target-fingerprint>' \
  --confirm-plan='<dry-run-plan-checksum>' \
  --confirm-preimage='<dry-run-preimage-checksum>' \
  --confirm-reviewer="$QUEST_SCORE_REVIEWER_ID" \
  --production-ack=APPLY_CURRENT_QUEST_PROVISIONAL_SCORE
```

Refetch the Quest and confirm the exact policy, version, UTC window, grace,
`state=shadow`, and unchanged legacy top-level dates. A concurrent edit makes
the compare-and-set fail with no receipt committed.

## 2. Five-conversion canary

The current-Quest canary is fixed at exactly five deterministic conversions,
one from each required class:

1. an existing pending score (active provisional state or exactly one valid
   legacy purchase Point);
2. a missing pending score;
3. an approved score;
4. a rejected stale score (active provisional state or exactly one valid
   legacy purchase Point);
5. a yet-to-consume conversion.

The operator fails closed if any class is absent or the five classes do not
resolve to five distinct sources. First dry-run:

```bash
npm run operate:quest-conversion-score -w gogocash-api -- \
  --action=canary \
  --dry-run \
  --canary-size=5 \
  --run-id=canary-current-quest-20260728-01 \
  --quest-id=6a43f952106c296bf96389be \
  --window-start=2026-06-30T17:00:00.000Z \
  --window-end-exclusive=2026-07-31T17:00:00.000Z \
  --operator-id="$QUEST_SCORE_OPERATOR_ID" \
  --reviewed-by="$QUEST_SCORE_REVIEWER_ID" \
  --review-reference="$QUEST_SCORE_REVIEW_REFERENCE" \
  --backup-id="$QUEST_SCORE_BACKUP_ID" \
  --report-dir="$QUEST_SCORE_REPORT_DIR"
```

Apply with the same arguments plus the seven common apply gates from step 1:
`--apply`, `--confirm-target`, `--confirm-plan`, `--confirm-preimage`,
`--confirm-reviewer`, `--production-ack`, and `--report-dir`.

Canary acceptance:

- exactly five source conversions are classified;
- every canary duplicate replay returns a zero second delta;
- score values use the frozen source amount/FX evidence;
- a legacy-only rejected sample transactionally writes a guarded `+legacy`
  canary seed and then the actual rejected snapshot with exact `-legacy`;
- both compound terminal events and state/projection preimages are in the
  immutable rollback journal;
- no `Point`, wallet, withdrawal, conversion amount, or payout row changes;
- shadow API/customer reads still use the legacy leaderboard;
- the apply receipt is immutable, contains only hashes/counts, and the report is
  mode `0600`.

## 3. Rehearse canary rollback

Use the successful canary apply artifact, never its dry-run artifact.

Dry-run:

```bash
npm run operate:quest-conversion-score -w gogocash-api -- \
  --action=rollback \
  --dry-run \
  --run-id=rollback-canary-current-quest-20260728-01 \
  --quest-id=6a43f952106c296bf96389be \
  --window-start=2026-06-30T17:00:00.000Z \
  --window-end-exclusive=2026-07-31T17:00:00.000Z \
  --operator-id="$QUEST_SCORE_OPERATOR_ID" \
  --reviewed-by="$QUEST_SCORE_REVIEWER_ID" \
  --review-reference="$QUEST_SCORE_REVIEW_REFERENCE" \
  --backup-id="$QUEST_SCORE_BACKUP_ID" \
  --report-file='<absolute-canary-apply-report.json>' \
  --report-dir="$QUEST_SCORE_REPORT_DIR"
```

Apply the freshly reviewed rollback plan with all common apply gates and:

```text
--confirm-rollback=<source-apply-rollback-checksum>
```

Batch rollback must use the core atomic adapter to reverse only the source run's
events/state/projections inside the same transaction. If that adapter is
missing, the CLI must stop before any write. A successful rehearsal restores
all five projection preimages, creates one rollback receipt, leaves legacy
points/wallet untouched, and makes a second rollback refuse or plan zero work.
The source action, run ID, target, plan, preimage, rollback transition, and
successful apply status are bound by the apply artifact identity checksum; a
renamed or edited report must be rejected.

After rehearsal, run a new five-row canary and retain that new evidence before
continuing.

## 4. Shadow backfill and resume

Process sequentially in batches of ten. Never run two operators or a scheduler
backfill against the same Quest simultaneously.

```bash
npm run operate:quest-conversion-score -w gogocash-api -- \
  --action=backfill \
  --dry-run \
  --batch-size=10 \
  --run-id=backfill-current-quest-0001 \
  --quest-id=6a43f952106c296bf96389be \
  --window-start=2026-06-30T17:00:00.000Z \
  --window-end-exclusive=2026-07-31T17:00:00.000Z \
  --operator-id="$QUEST_SCORE_OPERATOR_ID" \
  --reviewed-by="$QUEST_SCORE_REVIEWER_ID" \
  --review-reference="$QUEST_SCORE_REVIEW_REFERENCE" \
  --backup-id="$QUEST_SCORE_BACKUP_ID" \
  --report-dir="$QUEST_SCORE_REPORT_DIR"
```

Apply the reviewed batch with all common apply gates. For the next batch use
`--action=resume`, a new run ID, and the same batch size. Each resume dry-run
must refetch the current watermark and source records; never reuse a checksum
after a source, policy, deployment, target, backup, or projection change.

Continue until a resume dry-run is complete with zero pointer lag. Stop
immediately on:

- an ambiguous identity, conflicting attribution, unavailable FX, or any
  quarantine;
- classification hash drift between dry-run and apply;
- a lease/CAS conflict, duplicate receipt, or source update;
- any Point/wallet mutation;
- projection error, negative total, or user-rank mismatch outside the reviewed
  expected diff.

## 5. Gap scan and shadow sign-off

Run a final `--action=gap-scan` dry-run/apply in a batch of at most ten until it
reports:

```text
complete=true
pointer_lag=0
counts.ambiguous=0
counts.quarantined=0
```

The reviewer must compare:

- legacy leaderboard versus shadow projection for every ranked user;
- score components (conversion, merchant bonus, threshold, referral, social);
- deterministic tie ordering;
- pending-to-terminal reversal behavior;
- legacy points/wallet row counts and sums before versus after.

Record the approved rank diff, projection hash, classification hash, gap-scan
run ID, and source high-water mark in the private change evidence.

## 6. Cut over customer reads

Before the cutover dry-run, deploy this control-plane change while the Quest
document still has `provisional_scoring.state=shadow`:

```text
QUEST_PROVISIONAL_SCORE_MODE=live
QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED=true
QUEST_PROVISIONAL_SCORE_QUEST_IDS=6a43f952106c296bf96389be
```

Verify the API startup guard is healthy and customer reads still use the legacy
leaderboard because the Quest pointer remains shadow. Only then run the CAS
below. The operator refuses cutover or freeze unless the runtime mode is
`live`, the consumer is enabled, and the exact Quest is allowlisted.

Cutover dry-run requires the reviewed projection hash and rank-diff flag:

```bash
npm run operate:quest-conversion-score -w gogocash-api -- \
  --action=cutover \
  --dry-run \
  --rank-diff-approved \
  --confirm-projection-hash='<reviewed-projection-hash>' \
  --run-id=cutover-current-quest-20260728-01 \
  --quest-id=6a43f952106c296bf96389be \
  --window-start=2026-06-30T17:00:00.000Z \
  --window-end-exclusive=2026-07-31T17:00:00.000Z \
  --operator-id="$QUEST_SCORE_OPERATOR_ID" \
  --reviewed-by="$QUEST_SCORE_REVIEWER_ID" \
  --review-reference="$QUEST_SCORE_REVIEW_REFERENCE" \
  --backup-id="$QUEST_SCORE_BACKUP_ID" \
  --report-dir="$QUEST_SCORE_REPORT_DIR"
```

Apply with the same rank/hash inputs and all common apply gates. One atomic
Quest CAS performs both changes: `state: shadow -> live` and legacy top-level
dates to the corrected Bangkok-aligned dates. Its reviewed rollback restores
`state=shadow` and both legacy dates in the same CAS.

Observe for at least 30 minutes:

- customer leaderboard and current-user score refresh without restart;
- web foreground/refocus and app polling converge to the API projection;
- rank order, score labels, and History remain internally consistent;
- API p95 and Mongo CPU remain within the existing production baseline;
- queue lag stays zero and error/quarantine count stays zero;
- no wallet/Point deltas occur.

Any acceptance failure triggers the processing brake and the cutover artifact
rollback to shadow.

## 7. Late-arrival grace and freeze

Keep the live projection processing late conversions until
`2026-08-07T17:00:00.000Z`. The authoritative provider scheduler is
fail-closed at that boundary, so both freeze-evidence reconciliation cycles
must complete **before** grace ends. The scheduler interval is 15 minutes:
complete the first cycle no later than `2026-08-07T16:44:00.000Z`, then
immediately dry-run/apply its operator receipt before the next cycle can
replace the lease timestamp. Complete the second cycle at least ten minutes
later and inside the final ten minutes before grace (target
`2026-08-07T16:55:00.000Z` through `16:59:59.999Z`), strictly before
`2026-08-07T17:00:00.000Z`, and receipt it immediately. For each cycle,
dry-run and then apply
`--action=reconcile` with the common review/apply gates:

```bash
npm run operate:quest-conversion-score -w gogocash-api -- \
  --action=reconcile \
  --dry-run \
  --run-id=reconcile-current-quest-20260808-01 \
  --quest-id=6a43f952106c296bf96389be \
  --window-start=2026-06-30T17:00:00.000Z \
  --window-end-exclusive=2026-07-31T17:00:00.000Z \
  --operator-id="$QUEST_SCORE_OPERATOR_ID" \
  --reviewed-by="$QUEST_SCORE_REVIEWER_ID" \
  --review-reference="$QUEST_SCORE_REVIEW_REFERENCE" \
  --backup-id="$QUEST_SCORE_BACKUP_ID" \
  --report-dir="$QUEST_SCORE_REPORT_DIR"
```

The second authoritative cycle must have a different scheduled cycle timestamp
and run ID, complete at least ten minutes after the first but before the grace
boundary, and produce the identical ranked-leaderboard hash and authoritative
source-high-water hash. Both receipts must show zero pointer lag, zero failed
jobs, zero unexplained quarantine, and no active reconciliation cursor or
high-water. Do not attempt to manufacture a provider reconciliation cycle
after grace.

Keep `INVOLVE_RECONCILIATION_ENABLED` from being `false` on every service
whose quest switches are on until both receipts are applied: while it is
`false` the scheduler completes no cycle, and once grace ends the month
cannot be frozen (#5211, `knowledge/delivery/kill-switches.md`).

Immediately after grace ends, require a fresh, idle, error-free, fully caught-up
Point recovery scan, then run and apply the final gap scan. Freeze must be
attempted within ten minutes of that successful gap scan. The
reviewed projection hash and frozen manifest hash must match, and the private
freeze evidence must contain the full ordered pseudonymous ranked rows plus
explicit tie cohorts and their hashes. It must contain no raw user IDs.

```bash
npm run operate:quest-conversion-score -w gogocash-api -- \
  --action=freeze \
  --dry-run \
  --confirm-projection-hash='<final-projection-hash>' \
  --confirm-manifest-hash='<final-projection-hash>' \
  --confirm-gap-scan-run-id='<final-gap-scan-run-id>' \
  --run-id=freeze-current-quest-20260808-01 \
  --quest-id=6a43f952106c296bf96389be \
  --window-start=2026-06-30T17:00:00.000Z \
  --window-end-exclusive=2026-07-31T17:00:00.000Z \
  --operator-id="$QUEST_SCORE_OPERATOR_ID" \
  --reviewed-by="$QUEST_SCORE_REVIEWER_ID" \
  --review-reference="$QUEST_SCORE_REVIEW_REFERENCE" \
  --backup-id="$QUEST_SCORE_BACKUP_ID" \
  --report-dir="$QUEST_SCORE_REPORT_DIR"
```

Apply with the same three freeze confirmations and all common apply gates.
`state=frozen` is immutable to normal canary/backfill/resume/cutover/freeze
operations. Preserve the final projection artifact for winner review; it still
does not authorize payout.

## Acceptance criteria

| Gate           | Required evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scope          | Exact Quest ID, approved Bangkok start-inclusive/end-exclusive UTC equivalents, version 1, and grace through `2026-08-07T17:00:00.000Z` on every plan and CAS.                                                                                                                                                                                                                                                                                                      |
| Safety         | Dry-run is default; no production write without backup ID, target fingerprint, plan/preimage checksums, exact production ack, and an independent reviewer.                                                                                                                                                                                                                                                                                                          |
| Classification | Every in-window source is eligible, excluded, ambiguous, or quarantined; unknown/invalid/flagged/unattributed rows never score silently.                                                                                                                                                                                                                                                                                                                            |
| Canary         | Exactly one existing-pending, missing-pending, approved, rejected-stale, and yet-to-consume source; idempotent rerun; one terminal reversal; zero wallet/Point changes.                                                                                                                                                                                                                                                                                             |
| Resume         | Sequential batches no larger than ten; immutable receipt per run; safe restart from reviewed watermark; classification drift aborts transaction.                                                                                                                                                                                                                                                                                                                    |
| Shadow         | Complete gap scan, zero pointer lag, zero ambiguous/quarantined rows, stable projection hash, and reviewer-approved full rank diff.                                                                                                                                                                                                                                                                                                                                 |
| Realtime       | After live cutover, the signed-in visible route uses one authenticated combined leaderboard/My Rank read; foreground/refocus is immediate, the steady cadence is 30 seconds, no hidden/background/history polling occurs, and rank-related traffic stays at or below four requests per minute.                                                                                                                                                                           |
| Rollback       | One canary rollback rehearsal restores exact event/state/projection preimages; control rollback CAS restores the exact Quest config; repeat does not double-reverse.                                                                                                                                                                                                                                                                                                |
| Freeze         | Grace ended; two distinct complete authoritative reconciliation cycles finished before grace, at least ten minutes apart, with the second inside the final ten pre-grace minutes; hashes match with zero lag/failures/quarantine; Point recovery is fresh, idle, error-free, and caught up; final gap scan is under ten minutes old; projection/manifest hashes match; bounded pseudonymous ranked rows and tie cohorts are retained; frozen timestamp is recorded. |
| Privacy        | Stdout and operation receipts contain no URI, credentials, raw payloads, or unhashed user/operator identities; private files are outside the repo at `0700/0600`.                                                                                                                                                                                                                                                                                                   |
| Money boundary | No `Point`, wallet, withdrawal, payout, or conversion amount mutations; reward/payout stays blocked until separate funded-manifest approval.                                                                                                                                                                                                                                                                                                                        |
| Performance    | Queue lag zero at sign-off, bounded batch queries, no N+1 customer read, and production latency/CPU within baseline.                                                                                                                                                                                                                                                                                                                                                |

Production sign-off requires every row above. A green build, successful deploy,
or `state=live` alone is not acceptance.
