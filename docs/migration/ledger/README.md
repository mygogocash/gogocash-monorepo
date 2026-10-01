# Migration ledger

One entry per Gate-2 step and per "signed" item of the Mongo → Neon migration
([zero-loss plan §2.2](../zero-loss-plan.md)). An entry is the record that the
founder approved a step, so it counts only when it carries the founder's own
signature.

Fingerprint: PENDING-FOUNDER

## Entry format

`entries/<YYYY-MM-DD>-<step-id>.md`, copied from [TEMPLATE.md](TEMPLATE.md).
The front matter has these fields, all required:

| Field                       | Value                                                               |
| --------------------------- | ------------------------------------------------------------------- |
| `step_id`                   | The plan's step id, for example `g7-railway-spend-limit`            |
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

## Signing (founder decision D5)

Squash merges replace commit signatures, so each entry has its own detached
signature, `entries/<name>.md.sig`, made with the founder's presence-required
key:

```sh
ssh-keygen -Y sign -f <founder key> -n gogocash-migration-ledger entries/<name>.md
```

`allowed_signers` holds exactly that one key, restricted to the
`gogocash-migration-ledger` namespace, and the `Fingerprint:` line above names
it (`ssh-keygen -lf <key>.pub`). Until the founder registers the key, the line
reads `PENDING-FOUNDER` and no entry can pass.

Founder bootstrap, once:

1. Create the key, for example `ssh-keygen -t ed25519-sk -O verify-required -C gogocash-ledger`.
2. Add `founder namespaces="gogocash-migration-ledger" <type> <public key>` to `allowed_signers`.
3. Replace `PENDING-FOUNDER` with the key's fingerprint.
4. Merge the PR yourself. Rotating the key is the same interactive PR.

## Verification

```sh
node scripts/check-migration-ledger.mjs
```

It runs in the DevSecOps `provenance` job on every PR and lane push. Output
names a path and a rule, never a value. Exit 0 clean, 1 a violation, 2 could
not verify.

Automerge refuses any PR that touches `docs/migration/ledger/**`; the founder
merges ledger PRs interactively. Until branch protection exists (#2785) these
checks are tripwires, not locks.
