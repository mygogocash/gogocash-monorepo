# G5 runbook: the 72 h oplog and pre-image retention horizon

Gate G5 of the [zero-loss plan](./zero-loss-plan.md#21-gates) (#3013): keep at
least 72 hours of oplog, expire change stream pre- and post-images after
259200 seconds, make the 72 hours survive a restart, and record the window
weekly until the bridge metric exists. This runbook holds the reviewed
start-command change, the order of operations, the read-only check, and the
disk-headroom worksheet.

**Status:** repo-only. Nothing in this runbook has been applied to preview or
production. ops-run is not deployed (S9), and its `--apply` exits 4 until
`OPS_RUN_G4_SOURCE` is set. Preview **K-D5** (`d4p-preview-decisions`)
picks `github`; the latest scheduled restore drill must PASS within 7
days or less.

Every command below that has not been run against a local replica set is
marked UNVERIFIED. "Verified locally" means a throwaway mongod 8.0.28
(macOS arm64 build) replica set; the Railway images (`mongo:8.0.4` on dev,
`mongo:8.3.4` on staging, production unrecorded) were not used.

## 1. Order of operations

[Plan §7.6](./zero-loss-plan.md#76-d4-p-preview-first-run-before-any-production-collmod-or-oplog-gate-2)
governs, as [erratum 1](./zero-loss-plan.md#errata-2026-10-01) records:
D4-P runs on preview before any production collMod or production oplog Gate 2.
The "now" in G5 describes when `replSetResizeOplog` takes effect (immediately,
until the next restart), not when it is scheduled.

1. **Preview first.** On mongo-preview: run `oplog-window` (read-only) for a
   baseline, then `oplog-retention` (dry-run, then apply), then
   `oplog-window --post-apply`, which must PASS. Stage the startup flag
   (section 2) for mongo-preview's next restart. D4-P's kill-and-resume
   depends on this retention, and D4-P itself is gated on G1 and G2, or on
   a PASS `w-1-synthetic-only-preview-waiver` for synthetic-only preview
   ([plan §7.6](./zero-loss-plan.md#76-d4-p-preview-first-run-before-any-production-collmod-or-oplog-gate-2));
   see the open discrepancy in section 5.
2. **Preconditions for any production oplog change.** That covers
   `replSetResizeOplog`, `setClusterParameter changeStreamOptions` and the
   start-command change. All of these must hold first:
   - the D4-P exit (#3014);
   - G1 (#3031) published, with both windows disclosed: the plan's
     [retention budget](./zero-loss-plan.md#111-retention-budget) lists
     pre-images at 72 h and the oplog at 72 h or more, and G1 requires the
     §11.1 windows to be stated in the notice (plus 30 days if notice §20
     applies). Raising both retentions keeps personal data for 72 h, so the
     disclosure comes before the change, never after it;
   - a G4 drill PASS no older than 7 days;
   - for the ops-run service itself, G2 (#2785), G7 (#3035) and founder
     approval.
3. **Production, after the preconditions.** `oplog-window` baseline, then
   `oplog-retention` dry-run and apply (ledgered), then
   `oplog-window --post-apply`, which must PASS.
4. **Production restart window.** Apply the start-command change (section 2)
   at a founder-scheduled restart. After the restart, `oplog-window` must show
   `startup_min_retention_hours: 72` and `reverts_on_restart: false` (pass
   `--post-apply` if fewer than 72 h have passed since the retention apply,
   because the window verdict cannot pass before then). This is the plan's G5
   evidence, `getCmdLineOpts().parsed.storage.oplogMinRetentionHours === 72`.
5. **Weekly, until the bridge metric exists.** Run `oplog-window` without
   `--post-apply` at the weekly peak and record its `counts` and
   `plan_digest`. This is the weekly G5 record: it passes only when both the
   `window` verdict (an observed window of at least 72 h, plan G5
   `timeDiffHours >= 72`) and the `config` verdict pass. If the `config`
   verdict fails on the minimum after an unplanned restart, re-run
   `oplog-retention`, then `oplog-window --post-apply`; the weekly record
   stays FAIL until the observed window is back to 72 h.

## 2. The reviewed start-command change

The reviewed production start command is set in the Railway dashboard
([railway-mongo-replica-set.md §4](../railway-mongo-replica-set.md#4-create-the-internal-authentication-keyfile)).
It has no oplog retention flag. The change is one insertion: add
` --oplogMinRetentionHours 72` as the last `mongod` option, immediately before
the closing single quote. Every other character stays as it is.

```diff
-sh -lc 'export GLIBC_TUNABLES=glibc.pthread.rseq=1; exec /usr/local/bin/docker-entrypoint.sh mongod --replSet rs0 --keyFile /data/db/mongo-keyfile <the reviewed --ipv6 and --bind_ip options> --setParameter diagnosticDataCollectionEnabled=false'
+sh -lc 'export GLIBC_TUNABLES=glibc.pthread.rseq=1; exec /usr/local/bin/docker-entrypoint.sh mongod --replSet rs0 --keyFile /data/db/mongo-keyfile <the reviewed --ipv6 and --bind_ip options> --setParameter diagnosticDataCollectionEnabled=false --oplogMinRetentionHours 72'
```

Copy the current command from the dashboard rather than from this page: the
dashboard is the source of truth. The placeholder stands for the two options
exactly as they appear there.

- **Verified locally:** mongod 8.0.28 started with `--replSet rs0
  --oplogMinRetentionHours 72` reports
  `getCmdLineOpts().parsed.storage.oplogMinRetentionHours` 72 and
  `serverStatus().oplogTruncation.oplogMinRetentionHours` 72, and
  `oplog-window --post-apply` reports `startup_min_retention_hours: 72`,
  `reverts_on_restart: false` and `verdicts.config: PASS` once pre-image
  expiry is 259200 s.
- **UNVERIFIED:** whether saving the start command in the Railway dashboard
  stages it until the next deploy or redeploys at once. Until that is known,
  edit it only inside the restart window.
- **Risk:** a mistyped start command can stop MongoDB from starting. Keep the
  SERVER-121912 and `GLIBC_TUNABLES` notes in
  [railway-mongo-replica-set.md §3](../railway-mongo-replica-set.md#3-pin-the-compatible-mongodb-runtime)
  in mind. A single-node restart is a brief API outage, so treat the window as
  maintenance: writers stopped, a verified backup first.
- **Rollback:** remove the inserted option and restart. The minimum then
  reverts to whatever `replSetResizeOplog` sets after the restart (0 until it
  is re-applied).
- **Drift:** the MongoDB service is outside `scripts/railway-config-drift.mjs`,
  so once the flag is set, nothing but the weekly `oplog-window`
  (`startup_min_retention_hours`) notices if it is removed.

## 3. The read-only check: `oplog-window`

`ops-run oplog-window` is a check with no apply (see
[apps/ops-run/README.md](../../apps/ops-run/README.md#the-oplog-window-check)).
It sends seven reads and no write: four admin commands, the first and last
`local.oplog.rs` entry and the oldest `config.system.preimages` entry, each
projected to its timestamp only. It prints durations and counts, never a
document value, and exits 0 on PASS and 6 on FAIL.

It reports two verdicts on every run:

| Verdict  | PASS when                                                                                                  |
| -------- | ---------------------------------------------------------------------------------------------------------- |
| `config` | The minimum retention in effect is at least 72 h, and pre-image `expireAfterSeconds` is exactly 259200.    |
| `window` | The observed oplog window (newest minus oldest entry) is at least 72 h: plan G5's `timeDiffHours >= 72`.   |

Which verdicts the exit code rests on depends on the mode:

| Mode                     | Command                       | Exit 0 needs           | Use                                              |
| ------------------------ | ----------------------------- | ---------------------- | ------------------------------------------------ |
| Weekly record (default)  | `oplog-window`                | `config` and `window`  | The weekly G5 record, and any steady-state check |
| Post-apply               | `oplog-window --post-apply`   | `config` only          | Straight after `oplog-retention`                 |

The configuration does not stand in for the window. A minimum retention
stops truncation from the moment it takes effect, but entries an oplog capped
by size had already truncated are gone, so the window can stay short for up
to 72 h after the apply, and the check cannot tell a young oplog from a
truncated one. So a run straight after `oplog-retention` can
pass only in post-apply mode, which says so in its output
(`check: note: post-apply: ...`), and the weekly record can pass only once
72 h of oplog have accumulated. The oldest pre-image age is reported but not
judged, because it also depends on when images were enabled.

Inside the ops-run service, once it exists (the service name is decided with
S9):

```bash
railway ssh --environment preview --service ops-run -- \
  'node bin/ops-run.ts oplog-window --environment preview'
```

- **Cost and schedule:** run it at the weekly peak, as plan G5 requires; the
  check has one schedule. The oldest pre-image is found with one collection
  scan and a top-1 sort (verified locally with explain), because
  `config.system.preimages` is clustered by collection UUID first. Every local
  and config read is bounded by `maxTimeMS` 60000. A pre-image read the server
  stops at that bound (code 50, `MaxTimeMSExpired`) is reported as
  `oldest_age_timed_out: true` with `oldest_age_seconds: null` and a
  `check: note:` line; both verdicts stand, so a slow scan at peak never costs
  the weekly record (verified locally with a `failCommand` fail point). Any
  other error, or a timeout on an oplog read, still exits 1.
- **Credential:** the MongoDB user needs `find` on `local.oplog.rs` and
  `config.system.preimages` as well as the four admin reads. The smallest
  built-in role that grants this is UNVERIFIED: the local replica set runs
  without auth, and the auth-enabled harness comes with S6 (README decision 3).
- **Topology:** the figures are those of the member the driver reads, the
  primary. On a set with more than one member, each member has its own oplog.
- **The weekly record:** the check prints `counts` and a `plan_digest` in the
  shapes the [ledger template](./ledger/TEMPLATE.md) takes for `pre_counts`
  and `plan_digest`. Whether a read-only weekly check needs a signed entry,
  and its `step_id` and `run_id`, is a founder decision.

## 4. Disk-headroom sizing worksheet

Formulas only. Every input is measured on the environment being sized; none
is assumed here. Measure at the weekly peak, on preview first.

| Input      | Meaning                                                                                  | Source                                                                                                   |
| ---------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `V`        | Volume size, bytes                                                                       | `dbStats().fsTotalSize` (verified locally); the Railway volume setting is UNVERIFIED as a source        |
| `U`        | Bytes used on the volume now                                                             | `dbStats().fsUsedSize` (verified locally)                                                                |
| `O_max`    | Configured oplog maximum size, bytes                                                     | `local.oplog.rs` `$collStats` `storageStats.maxSize` (verified locally)                                  |
| `O_now`    | Oplog size now, bytes                                                                    | `local.oplog.rs` `$collStats` `storageStats.size` (verified locally)                                     |
| `W`        | Oplog window now, hours                                                                  | `oplog-window` `window_hours`                                                                            |
| `P_now`    | Pre-image bytes now                                                                      | `serverStatus().changeStreamPreImages.totalBytes` (verified locally)                                     |
| `A`        | Age of the oldest pre-image, hours                                                       | `oplog-window` `oldest_age_seconds / 3600`; null when `oldest_age_timed_out`, so take it from the next weekly run |
| `N`        | Documents the largest bulk script updates                                                | That script's dry run (plan G5)                                                                          |
| `e`        | Mean oplog bytes per update of that script's shape                                       | Measured on preview: the `storageStats.size` change over a sample run, while the oplog is below `O_max`, divided by its updates |
| `s`        | Mean document size of that script's collection, bytes                                    | `$collStats` `storageStats.avgObjSize` on that collection                                                |
| `G`        | Data growth over the alert horizon, bytes                                                | Two `dbStats().dataSize` readings, scaled to the horizon                                                 |
| `M`        | Safety margin, bytes                                                                     | Founder decision                                                                                         |

ops-run's read-only `preimage-storage` check (#3014) reads `V`, `U`, `O_max`,
`O_now`, `P_now`, `s` for every regular collection of the target and the
`dataSize` for `G`, value-free; see the
[ops-run README](../../apps/ops-run/README.md#the-preimage-storage-check). Outside
it, the `$collStats` and `dbStats` sources are founder reads in the MongoDB
service shell. `mongosh` was not available locally, so the `mongosh` spelling
of each is UNVERIFIED.

```text
Oplog bytes per hour at peak     r_o = O_now / W
Oplog held under a 72 h minimum  O_72 = max(O_max, r_o * 72 + N * e)
Pre-image bytes per hour         r_p = P_now / min(A, 72)
Pre-image bytes held at 72 h     P_72 = r_p * 72 + N * s
Extra space the horizon needs    F = (O_72 - O_now) + (P_72 - P_now) + G + M
Headroom now                     H = V - U
Alert                            page when H < F
```

- A pre-image stores the whole document before each update, which is why the
  bulk term for pre-images uses `s`, not `e`.
- `r_o` and `r_p` need `W > 0` and `A > 0`: measure on an environment with at
  least an hour of oplog and of pre-images, never on a freshly started one.
- With a minimum retention, the oplog can grow past `O_max` to hold 72 h.
  Whether WiredTiger returns that space to the filesystem after truncation is
  UNVERIFIED, so treat `O_72` as sticky until it is measured.
- Re-measure after enabling images on more collections: `r_p` grows with every
  collection that records pre-images.

## 5. Open discrepancies

1. **No issue owns mongo-preview's retention.** D4-P's kill-and-resume needs
   72 h of oplog and pre-images on preview, but neither #3013 (production) nor
   #3014 (D4-P) names the preview `oplog-retention` apply or the preview
   start-command change. Recommended: #3014 owns it, as step 1 of section 1.
2. **Exactly or at least 72 h** (ops-run README decision 5). `oplog-retention`
   sets exactly 72 h and 259200 s. `oplog-window` reads the minimum retention
   and the oplog window as at least 72 h, and pre-image expiry as exactly
   259200 s inside its `config` verdict; the decision may change the last.
3. **Production server version.** The repo does not record it. `setClusterParameter
   changeStreamOptions` needs 6.0 or later; record the `server_version` from
   the #3046 prelude before the production steps.
4. **Production topology.** `oplog-retention` refuses a set with more than one
   member, and `oplog-window` reads one member. A multi-member set needs a
   per-member procedure first (README decision 6).
5. **Start-command drift.** No drift contract covers the MongoDB service, and
   whether `railway status --json` exposes its start command is UNVERIFIED.
