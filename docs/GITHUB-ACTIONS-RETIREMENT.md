# GitHub Actions retirement — what was removed and what must be replaced

GitHub Actions was retired for cost on 2026-07-25. Every workflow in
`.github/workflows/` was deleted, along with `.github/actions/` (composite
actions used only by them) and `.github/codeql/`.

**Recovering any file below:** they all exist at commit `e80ee652`.

```bash
git show e80ee652:.github/workflows/mongo-r2-backup.yml
git checkout e80ee652 -- .github/workflows        # restore the whole directory
```

## ⚠️ OFFSITE database backups have STOPPED

It ran daily at 03:00 UTC and last succeeded 2026-07-25 05:45 UTC.

> **Scoped 2026-07-26.** This originally read _"no replacement in place"_, which
> overstated the gap. Two layers do still run:
>
> - **Railway native backups** — daily + weekly on the Railway MongoDB service
>   (verified 2026-07-26, ~1.3 GB per archive)
> - **Atlas Cloud Backup** — available on the production M10 cluster
>   _(confirm it is enabled — M10 makes it available, not automatic)_
>
> What is genuinely missing is only the **offsite** layer: both of the above live
> inside the same provider account as the data they protect. Losing an account —
> to compromise or a billing lapse — takes the backups with it.
>
> A ported, ready-to-deploy replacement lives in `scripts/backup/`. Full coverage
> matrix: `knowledge/platform/backups.md`.

`mongo-r2-backup.yml` streamed a gzip archive of production MongoDB to
Cloudflare R2. Per its own header it protected against _"a project wipe /
regional failure"_ — volume snapshots (#545) cover volume loss, this covered
losing the project or region. That second protection is currently gone.

**What to reproduce** (Cloud Scheduler + Cloud Build, a cron box, anything that
can hold secrets and reach the DB):

|            |                                                                                                                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schedule   | `0 3 * * *` (daily 03:00 UTC), non-overlapping — never interrupt an in-flight backup                                                                                                   |
| Tooling    | `mongodb-database-tools` 100.10.0                                                                                                                                                      |
| Command    | `mongodump --uri=$MONGO_BACKUP_URI --gzip --archive \| aws s3 cp - s3://$R2_BUCKET/mongo/gogocash-<ISO8601>.archive.gz --endpoint-url https://$R2_ACCOUNT_ID.r2.cloudflarestorage.com` |
| Key format | `mongo/gogocash-YYYY-MM-DDTHHMMSSZ.archive.gz`                                                                                                                                         |
| Region     | `AWS_DEFAULT_REGION=auto` — R2 ignores it but the aws cli demands one                                                                                                                  |

Three properties worth preserving deliberately, not just the happy path:

1. **Streamed, never written to disk** — the archive contains production PII, so
   it goes `mongodump | aws s3 cp -` with no temp file. Keep it that way.
2. **Post-upload verification** — `head-object` and fail if `ContentLength` is
   under 1024 bytes. A silently-truncated backup is worse than none, because it
   looks like coverage.
3. **Dead-man's switch on success only** (`BACKUP_DEADMAN_URL`, now BetterStack).
   Pinging on completion rather than success would hide failures — the
   whole point is that silence trips the alarm.

Secrets it needs:

- `MONGO_BACKUP_URI` — a dedicated user with MongoDB's built-in `backup` role,
  connected privately from the Railway producer. Explicitly never a public TCP
  proxy or application/root user.
- `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`
- Optional: `BACKUP_DEADMAN_URL`, `BACKUP_RETENTION_DAYS` (prunes
  `mongo/` objects older than N days; unset means keep everything)

`mongo-restore-drill.yml` (`0 5 * * 1`, weekly Monday 05:00 UTC) proved the
archives were actually restorable. A backup nobody has restored is a hypothesis —
port this too, or the first real restore is also the first test.

## Also stopped, with no replacement

| Workflow                           | Schedule       | What it did                                                                                                                                              |
| ---------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `staging-firebase-token-login.yml` | `0 3 * * 1`    | Weekly auth smoke. Needs `QA_FIREBASE_SERVICE_ACCOUNT`, `QA_FIREBASE_UID`, `QA_FIREBASE_WEB_API_KEY`.                                                    |
| `e2e-weekly.yml`                   | `0 4 * * 1`    | Weekly full-stack Playwright run.                                                                                                                        |
| `secret-scan.yml`                  | `15 2 * * 1`   | Weekly gitleaks over full history. **Partly replaced** — `.githooks/pre-commit` is now blocking, but it only scans staged changes, not history.          |
| `codeql.yml`                       | `30 1 * * 0`   | Weekly CodeQL. Note it had already been failing on _"Advanced Security must be enabled for this repository"_, so this was not providing coverage anyway. |

## Restored on native Depot CI

| Retired Actions workflow | Depot replacement | Notes |
| --- | --- | --- |
| `production-smoke.yml` (`0 2,14 * * *`) | `.depot/workflows/production-smoke.yml` | Twice-daily + push → `production` + manual. Canonical hosts + `railway-acceptance.sh`. |
| `staging-smoke.yml` (`0 2,14 * * *`) | `.depot/workflows/staging-smoke.yml` | Twice-daily + manual. Optional `INVOLVE_POSTBACK_TEST_TOKEN`. |

## Deploy and release paths removed

Deleting these removes the ability to ship **from GitHub**. If any of it is still
the real deploy route, restore from `e80ee652` or port before the next release.

- `build-staging.yml`, `release-staging.yml` (manual) — staging build/release
- `_build-push.yml`, `_deploy-cloudrun.yml` (reusable, called by the above)
- `deploy-app-native-eas.yml` (manual) — native app via EAS; needs `EXPO_TOKEN`
  plus the `EXPO_PUBLIC_*` set
- `sync-eas-preview-env.yml` (manual) — syncs EAS preview env
- `ci-staging.yml` — pushed staging CI
- `e2e-clean-runner.yml` (reusable) — isolated E2E runner

`cloudbuild/*.yaml` remains and is **deploy-only** — it does not run any gates.

## Test guards removed with the workflows

The workflow-file assertions became unrunnable when those files were retired.
Their surviving product contracts now run as source tests under the canonical
Depot/mobile test lane:

| Removed case                                                                                        | What it guaranteed                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `store-launch-config-contract.test.ts`                                                             | Every staging-channel EAS profile rejects production API/frontend targets and the production Play track. It also rejects shaped placeholders, nonnumeric ASC IDs, and malformed signing fingerprints.                                                                        |
| `native-oauth-config-parity.test.ts`                                                               | Store-distributed non-production profiles carry the Google web client ID; production iOS requires the platform client ID and matching plist through `validate-production-mobile-build-env.mjs`.                                                                                |
| `line-login-deployment-config` → _"staging GitHub variable through the retained GCP build path"_    | `_build-push.yml` passed `EXPO_PUBLIC_LIFF_ID` through.                                                                                                                                                                                                                      |
| `featureFlags.buildWiring` → _"`_build-push.yml` passes `--build-arg <flag>=0`"_                    | Pre-launch flags (credit score, GoGoPass) shipped **off** in staging builds. **Not lost** — the same suite asserts it against `cloudbuild/build-staging.yaml`, which survives.                                                                                               |

Also removed: `featureFlags.buildWiring`'s _"ci.yml admin filter triggers this
guard on the pinned build files"_. It existed because that suite asserts on files
outside `apps/admin/**`, so ci.yml had to list them in its `admin` path filter or
a clobber would not re-run the guard — which is exactly how #574 regressed
unnoticed. **That link is preserved**: `.githooks/pre-push` treats `cloudbuild/`
as a fan-out trigger and runs the admin gates on any change there.

And `scripts/ci-workflow-contract.test.mjs` (2245 lines) plus
`scripts/deployment/eas-ci-proof.mjs`, both of which existed only to assert on
workflow structure. The `test:workflow-contracts` npm script is gone; its
surviving half is still covered by `test:dependency-hygiene`.

## What replaces CI

Depot CI is the canonical remote gate. `.githooks/pre-push`, wired via
`core.hooksPath` by the root `prepare` script, adds a local fast-fail layer after
`npm install`. Path-filtering keeps both lanes focused: a change under
`apps/api` runs API gates; root config fans out to all.

Per workspace: typecheck, lint, tests (with coverage thresholds), plus a
repo-wide `knip`.

**Understand its limits before relying on it:**

- **Skippable.** `git push --no-verify` bypasses it, silently.
- **Local only.** It never runs for a change pushed from a machine that skipped
  `npm install`, or through the GitHub web UI.
- **Not a merge gate.** Branch protection is unavailable on this plan — the
  branch-protection API returns _"Upgrade to GitHub Pro or make this repository
  public"_ — so nothing blocks a merge. It was already this way: five PRs merged
  on 2026-07-25 with red checks and nothing objected.

That last point is why the hook matters. On 2026-07-25 commit `cfe33e63` merged
with an import of `CouponInsightsSummary` — a symbol that exists nowhere in the
repo — and left `main` red on tsc, lint and knip until it was found by hand. It
survived because `npm run build` uses swc, which transpiles **without**
typechecking: the file compiled fine. Only `tsc` catches that class, which is why
the hook runs typecheck even where the build passes.

## Sole exception: Native iOS release builds on Depot macOS (2026-09-03)

GitHub Actions remains retired as a CI/CD surface. The only active workflow permitted
under `.github/workflows/` is `native-ios-macos.yml`. It exists solely because Depot CI
is Linux-only and cannot provide macOS compute, whereas Depot's `depot-macos-26` runner
is delivered as an external GitHub Actions runner (billed at $0 by GitHub).

This exception is strictly bound:
- It is `workflow_dispatch` only (manual releases, never PR or schedule triggers).
- It runs exclusively on `depot-macos-26`.
- It performs `eas build --local` so compute is entirely on Depot.
- Contract enforced by `scripts/ci-workflows.test.mjs`.

