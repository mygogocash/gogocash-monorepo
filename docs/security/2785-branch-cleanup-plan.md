# #2785 branch cleanup plan (read-only)

Status: **plan only.** Nothing in this document has been deleted, force-pushed,
rewritten, or protected. Kunanon approves this plan before any cleanup
command runs. Merging this pull request does **not** make G2 PASS and must
not close [#2785](https://github.com/mygogocash/gogocash-monorepo/issues/2785).

Related: [#2785](https://github.com/mygogocash/gogocash-monorepo/issues/2785)
(G2 human actions),
[#3009](https://github.com/mygogocash/gogocash-monorepo/issues/3009)
(migration epic),
[#2923](https://github.com/mygogocash/gogocash-monorepo/pull/2923)
(sweep tooling),
[incident-2785-build-config-payload.md](../incident-2785-build-config-payload.md),
[2785-hidden-payload-cleanup.md](../runbooks/2785-hidden-payload-cleanup.md).

## Why this exists

Merging [#3310](https://github.com/mygogocash/gogocash-monorepo/pull/3310)
auto-closed #2785 via a GitHub closing keyword. The issue was reopened. G2 is
the ledger entry at
[entries/2026-10-06-g2-branch-protection.md](../migration/ledger/entries/2026-10-06-g2-branch-protection.md)
and it is still `PENDING-FOUNDER`. This plan is the branch inventory #2785
needs before founder-only cleanup. It is not remediation.

## Hard limits (this PR and this plan)

This document and the pull request that lands it do **not**:

- delete any branch
- force-push or rewrite history
- change branch protection or rulesets
- rotate or print credentials
- touch live PlanetScale, Railway, Depot, Mongo, or Cloudflare
- check out an infected tree in a way that would run its configs
- execute `npm ci`, lint, test, knip, Babel, Metro, or editor ESLint on an
  infected tip (that is how the payload runs)

The commands in [Cleanup commands (do not run yet)](#cleanup-commands-do-not-run-yet)
are the exact commands the founder would run **after** approving this plan and
finishing the earlier founder-only steps. They were **not** run to produce
this inventory.

## Method

Read-only GitHub API only, 2026-10-06T07:51:08.353Z:

1. GraphQL `refs(refPrefix: "refs/heads/")` for every remote branch tip
   (name, OID, `committedDate`).
2. GraphQL `repository.object(expression: "<sha>:<path>") { ... on Blob { byteSize } }`
   for the four #2923 carriers. Blob **content was not stored**.
3. REST `GET /repos/mygogocash/gogocash-monorepo/compare/main...<branch>` for
   ahead/behind. `ahead_by === 0` means every commit is already in `main`
   (merged or identical). `gitbook` has no common ancestor (HTTP 404).
4. REST open pulls, mapped by `head.ref`.

Classification matches
`scripts/security/sweep-hidden-payload.mjs` `KNOWN_CARRIERS` plus the
infected sizes recorded in #2785. A carrier is:

| State | Rule used here |
| --- | --- |
| `infected` | size in the known infected set, or size ≥ 8000 (payload floor) |
| `clean` | size in the known clean set (postcss 72; babel 123; api eslint 1160 or 1365) |
| `absent` | GitHub returned no blob |
| `review` | present, not a known clean size, and below the payload floor |

Known infected sizes from #2785: postcss 8522 / 8527; babel 8573 / 8578; api
eslint 9703 / 9908; cms eslint 9403 (9408 also classified infected by the
≥8000 floor). `scanText` from `check-hidden-code.mjs` was **not** run
against these tips: that would `git cat-file` local objects after a fetch.
Size is the GitHub-API equivalent of the runbook's clean/infected table.

This is **not** `npm run security:sweep-hidden-payload`. That script is
read-only against git objects and does not execute configs, but this inventory
stayed on the GitHub API as required.

Headline vs earlier scans: #2923 (2026-09-28) reported 154 of 177 infected
locally; the 2026-09-29 comment on #2785 reported the same 154. This API scan
still finds **154 infected** tips. The extra branches since then are clean
(new work cut from cleaned `main`).

## Headline counts

| | Count |
| --- | ---: |
| Remote branches scanned | 344 |
| Infected | 154 |
| Clean | 190 |
| Review (unknown size) | 0 |
| Recommended **delete** as stale/merged | 5 |
| Recommended **keep** (clean-and-keep or keep as is) | 339 |

Action mix:

| Recommended action | Count |
| --- | ---: |
| keep as is (protected lane) | 3 |
| keep as is (open PR) | 8 |
| keep as is | 174 |
| clean and keep (unique commits vs main) | 154 |
| delete as stale/merged | 5 |

Carrier hits among the 154 infected tips (a tip can hit more than one file):

| File | Infected tips | Observed infected sizes | Clean tips | Absent |
| --- | ---: | --- | ---: | ---: |
| `apps/admin/postcss.config.js` | 154 | 8522 (128), 8527 (26) | 189 | 1 |
| `apps/app/babel.config.js` | 16 | 8573 (15), 8578 (1) | 0 | 328 |
| `apps/api/eslint.config.mjs` | 12 | 9703 (2), 9908 (10) | 0 | 332 |
| `apps/cms/eslint.config.mjs` | 2 | 9403 (1), 9408 (1) | 0 | 342 |

Every infected tip still has unique commits versus `main` (ahead 1–18,
median 1). That ahead count is often the payload rewrite itself, not product
work. Founder still reviews before treating any of those 154 as deleteable.

The five recommended deletes are **clean** and fully contained in `main`
(ahead 0). Deleting them does not remove payload; it only removes stale refs.

## Lanes: `main`, `preview`, `production`

Never delete these refs. Never force-push them as part of this cleanup.

| Lane | Verdict | Four carriers | Last commit (UTC) | Tip | vs `main` | Recommended action |
| --- | --- | --- | --- | --- | --- | --- |
| `main` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 07:38:06Z | `b38f74f5c451` | identical | keep as is (protected lane) |
| `preview` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 07:38:06Z | `b38f74f5c451` | identical | keep as is (protected lane) |
| `production` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-26 11:30:01Z | `a850035f62b3` | ahead 0 / behind 303 | keep as is (protected lane) |

`preview` currently points at the same tip as `main`. `production` is a
clean fast-forward of an older `main` (303 commits behind). Reconciling
`production` is promotion, not this cleanup, and is out of scope here.

`main` history still contains the forged infected commits
(`623eb52494`, `f67b798385`). Those are ancestors, not the tip. Do not
bisect or build them.

## Open pull requests (keep the heads)

All eight open PR heads are **clean**. Keep them. Do not rewrite them for
#2785.

| Branch | PR | Verdict |
| --- | --- | --- |
| `cursor/g1-ledger-entry-f82e` | [#3309](https://github.com/mygogocash/gogocash-monorepo/pull/3309) draft | clean |
| `dependabot/npm_and_yarn/main/npm-minor-patch-8e8d2b7083` | [#3304](https://github.com/mygogocash/gogocash-monorepo/pull/3304) | clean |
| `dependabot/npm_and_yarn/npm_and_yarn-498751dd07` | [#3088](https://github.com/mygogocash/gogocash-monorepo/pull/3088) | clean |
| `feat/app-dappstore-payouts` | [#3161](https://github.com/mygogocash/gogocash-monorepo/pull/3161) | clean |
| `feat/solana-cashback-vendor` | [#3149](https://github.com/mygogocash/gogocash-monorepo/pull/3149) draft | clean |
| `feat/solana-rail-admin` | [#3154](https://github.com/mygogocash/gogocash-monorepo/pull/3154) draft | clean |
| `feat/solana-rail-loops` | [#3153](https://github.com/mygogocash/gogocash-monorepo/pull/3153) draft | clean |
| `fix/public-no-raw-partner-link-3130` | [#3206](https://github.com/mygogocash/gogocash-monorepo/pull/3206) draft | clean |

## Recommended deletes (stale/merged, already clean)

Do **not** run these until this plan is approved and founder steps 1–3 below
are done. Record each tip SHA in #2785 first.

| Branch | Tip | Last commit (UTC) | vs `main` |
| --- | --- | --- | --- |
| `chore/deps-minor-patch-sep-2026` | `4ba248855463` | 2026-09-23 01:08:30Z | ahead 0 / behind 351 |
| `fix/2800-erase-every-firebase-login` | `65937d0017a1` | 2026-09-24 07:53:43Z | ahead 0 / behind 337 |
| `fix/security-remove-checklist-design-marketplace` | `d34120a0af7c` | 2026-09-30 23:38:39Z | ahead 0 / behind 187 |
| `perf/app-web-icon-deep-imports` | `af3b3e3b8c3a` | 2026-09-23 12:52:52Z | ahead 0 / behind 349 |
| `test/2802-pin-live-owner-check` | `e70d0ffc9e0d` | 2026-09-24 08:03:31Z | ahead 0 / behind 335 |

## Founder-only steps (this order)

Agents cannot do these. Record names, timestamps and metadata in #2785;
never secret values, and never the payload text. Do not start the sweep
until 1–3 are done; removing files without locking who can write `main`
has already failed three times.

### 1. Credential rotation

Do this first; it does not depend on branch cleanup.

Rotate in the order in #2785 / the runbook (names only):

1. `PRIVATE_KEY_WITHDRAW`
2. `MONGO_URI`
3. `JWT_SECRET`, `JWT_ADMIN_SECRET`
4. `STRIPE_SECRET_KEY`
5. `NEXTAUTH_SECRET`
6. Then `INVOLVE_SECRET`, `INVOLVE_AI_API_KEY`, `OPTIMISE_API_KEY`,
   `CROSSMINT_SECRET`, `RESEND_API_KEY`, `CUSTOMERIO_TRACK_API_KEY`,
   `CUSTOMERIO_APP_API_KEY`, `CUSTOMERIO_WEBHOOK_SECRET`,
   `TELEGRAM_BOT_TOKEN`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`
7. Then every CI secret-store name and every secret that lived on a machine
   that built or scanned an infected tree from 21 June 2026
   (`GH_AUTOMATION_PAT`, `GHCR_TOKEN`, Railway / Expo / Depot / npm /
   AI-tool tokens)

For each: create the new value in the existing secret store, redeploy
consumers, confirm health, revoke the old value at the provider. Watch old-key
usage for at least a week. Also revoke PATs, OAuth authorizations, GitHub App
user authorizations and sessions for `KunanonJ`, `ladykirsah` and
`janPhat`, and require 2FA.

Do not paste values into git, chat, or this plan.

### 2. Org-admin audit of what can write to `main`

Needs org admin. Evidence goes to the private bucket, not git.

Audit **who and what can write to `main` outside a reviewed PR diff**:

- GitHub Apps with `contents: write` on this repository (and org-wide
  installs). `GET /repos/mygogocash/gogocash-monorepo/installations` 404s
  for a non-admin token.
- Deploy keys
- PATs (classic and fine-grained) that can push
- Classic protection bypass list and every ruleset `bypass_actors` that
  targets `main` / `preview` / `production`
- Org audit log at the **four merge times** that put the payload on `main`
  (issue body) and the matching force-push waves (incident doc):

| Infected squash on `main` | PR | Wave window (UTC) |
| --- | --- | --- |
| `bbd7b9d683` | #2537 | 2026-09-09 00:34–00:49Z |
| `8a0568868c` | #2599 | 2026-09-10 19:23–19:25Z |
| `9b051d0dfb` | #2603 | 2026-09-10 19:23–19:25Z |
| `623eb52494` | #2780 | 2026-09-20 09:58–10:07Z |

Also 2026-09-21 04:44Z (ladykirsah wave). For each push: source IP, token id,
OAuth app or GitHub App, `forced: true`.

### 3. GitHub Team plus D6 protection settings

Needs GitHub Team. Adopted D6 (zero-loss plan erratum 8), which G2 checks:

- Repository: squash-only merges.
- `main`: pull requests required; squash-only; `enforce_admins` on; no
  force-push; no deletion. No user or team in the classic pull-request bypass
  list.
- `preview` and `production`: **no** pull-request rule (`promote.yml`
  fast-forwards); pushes restricted to the promote machine identity only; 
  `enforce_admins` on; no force-push; no deletion. A push restriction that
  names an admin role or org admin fails G2.
- Classic protection **and** every targeting ruleset's `bypass_actors`: an
  admin / human bypass fails G2.

Do not treat this PR as having changed those settings. It did not.

### 4. The sweep (only after 1–3)

Approve this plan's per-branch actions, then follow
[2785-hidden-payload-cleanup.md](../runbooks/2785-hidden-payload-cleanup.md)
§5. Re-run the read-only inventory **before** any delete, from a clone that
has current refs, **without** running infected configs:

```sh
git fetch --prune origin
npm run security:sweep-hidden-payload -- --json > sweep-2785-before.json
npm run security:sweep-hidden-payload -- --infected-only
```

Keep `sweep-2785-before.json` as the before record. Then delete only the
approved stale refs, and restore needed infected tips by copying **clean**
configs from `main` in a throwaway worktree (hooks disabled), never by
running lint/build on the old tip. Target: **0 infected**.

### 5. `check:branch-protection` and `check:provenance`

After protection is on and the sweep is 0 infected:

```sh
GH_TOKEN="$(gh auth token)" npm run check:branch-protection
PROVENANCE_EVENT=workflow_dispatch GITHUB_REPOSITORY=mygogocash/gogocash-monorepo \
  GH_TOKEN="$(gh auth token)" npm run check:provenance
```

`check:branch-protection` is GET-only. Exit 0 is the G2 evidence
(`main` / `preview` / `production` protection 200 under D6). Record the
JSON (no secret values) and the next DevSecOps `provenance` Depot run id in
the private bucket, then fill the G2 ledger `result: PASS` only when #2785
actions 1–5 are actually done.

Local `check:provenance` without a lane-push event prints "nothing to check"
and exits 0; the real G2 signal is the DevSecOps job on a lane push.

## Cleanup commands (do not run yet)

Copied from the #2923 runbook so the founder can see the exact argv. **Do not
run them in this PR, this agent, or this clone until steps 1–3 are done and
this plan is approved.**

Inventory (read-only; safe after a fetch; still do not `npm ci` an infected
worktree):

```sh
git fetch --prune origin
npm run security:sweep-hidden-payload
npm run security:sweep-hidden-payload -- --infected-only
npm run security:sweep-hidden-payload -- --json > sweep-2785.json
node scripts/check-hidden-code.mjs --ref <sha>
```

Delete one approved stale branch (irreversible without a local copy; note the
tip SHA in #2785 first):

```sh
git push origin --delete <branch>
```

The five candidates, if still approved after re-scan:

```sh
git push origin --delete chore/deps-minor-patch-sep-2026
git push origin --delete fix/2800-erase-every-firebase-login
git push origin --delete fix/security-remove-checklist-design-marketplace
git push origin --delete perf/app-web-icon-deep-imports
git push origin --delete test/2802-pin-live-owner-check
```

Restore a needed infected branch without executing its configs (copy clean
files from `main`, then scan the worktree). `main` has no babel / api
eslint / cms eslint carriers today; remove those paths on the branch if the
sweep still lists them:

```sh
git worktree add --detach ../clean-<branch> origin/<branch>
git -C ../clean-<branch> checkout origin/main -- apps/admin/postcss.config.js apps/app/babel.config.js
node scripts/check-hidden-code.mjs --dir ../clean-<branch>
```

Then open a PR from the restored branch. Do not force-push over the infected
tip until the PR is reviewed.

After restores and deletes:

```sh
git fetch --prune origin
npm run security:sweep-hidden-payload -- --infected-only
npm run check:hidden-code:branches
GH_TOKEN="$(gh auth token)" npm run check:branch-protection
```

Target: 0 infected; `check:branch-protection` exit 0; DevSecOps provenance
PASS on the next lane push.

## Every remote branch

Snapshot 2026-10-06T07:51:08.353Z. Sorted by name. Lanes are repeated from the
section above so this list is complete.

| Branch | Verdict | Four carriers (bytes + state) | Last commit (UTC) | Tip | vs `main` | Open PR | Recommended action |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `assets/home-mascot-2026-10-01` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-01 11:28:16Z | `835892767b74` | ahead 1 / behind 184 | — | keep as is |
| `backup/pre-latest-update` | infected | postcss 8522 infected; babel 8573 infected; api eslint 9908 infected; cms eslint absent | 2026-07-05 13:38:07Z | `c9cf78e1f8c2` | ahead 1 / behind 3201 | — | clean and keep (unique commits vs main) |
| `chore/check-for-gogotrack-feature-to` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-07 08:31:17Z | `3e6f87697732` | ahead 1 / behind 592 | — | clean and keep (unique commits vs main) |
| `chore/dependabot-guarded-pins` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-10 19:25:07Z | `c6f4bcf85261` | ahead 1 / behind 1198 | — | clean and keep (unique commits vs main) |
| `chore/deps-minor-patch-sep-2026` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-23 01:08:30Z | `4ba248855463` | ahead 0 / behind 351 | — | delete as stale/merged |
| `chore/deps-oct01-advisories` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-02 00:23:16Z | `5ab0d443fd91` | ahead 1 / behind 171 | — | keep as is |
| `chore/drop-dead-product-shop-button` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-12 00:08:06Z | `716e9b079fff` | ahead 1 / behind 484 | — | clean and keep (unique commits vs main) |
| `chore/knip-clean` | infected | postcss 8522 infected; babel 8573 infected; api eslint absent; cms eslint absent | 2026-07-23 07:35:48Z | `b6b56974f222` | ahead 3 / behind 2769 | — | clean and keep (unique commits vs main) |
| `chore/node-forge-trivy-waiver` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-02 01:49:37Z | `1780478f158e` | ahead 1 / behind 168 | — | keep as is |
| `chore/optimize-image-assets` | infected | postcss 8522 infected; babel 8573 infected; api eslint 9703 infected; cms eslint absent | 2026-06-21 13:46:21Z | `50741ec11918` | ahead 1 / behind 3419 | — | clean and keep (unique commits vs main) |
| `chore/resolve-issue-2884` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-28 09:16:15Z | `d9696101e94f` | ahead 1 / behind 275 | — | keep as is |
| `chore/review-and-solve-https-github-2` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-25 13:32:15Z | `2fb2223b7824` | ahead 1 / behind 320 | — | keep as is |
| `chore/review-and-solve-https-github-3` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-30 09:10:15Z | `ee80e0f2695a` | ahead 1 / behind 195 | — | keep as is |
| `chore/security-audit-2026-08-12` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 13:07:37Z | `3255febaff1f` | ahead 1 / behind 1202 | — | clean and keep (unique commits vs main) |
| `chore/store-preview-marketing-artwork` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-17 13:25:32Z | `aaca24419d97` | ahead 1 / behind 1054 | — | clean and keep (unique commits vs main) |
| `ci/d2-snapshot-roundtrip-3025` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-05 00:37:46Z | `fc8c3972ac58` | ahead 3 / behind 43 | — | keep as is |
| `ci/migration-image-publish-3020-3042` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 12:24:11Z | `5766203e0af5` | ahead 4 / behind 58 | — | keep as is |
| `ci/trim-depot-duplicates` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 16:07:23Z | `4e0c574de416` | ahead 1 / behind 109 | — | keep as is |
| `claude/admin-row-actions-menu` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-08 04:12:14Z | `de2bcdc5697c` | ahead 1 / behind 551 | — | clean and keep (unique commits vs main) |
| `claude/app-preview-upload-cc4d73` | infected | postcss 8522 infected; babel 8573 infected; api eslint 9908 infected; cms eslint absent | 2026-07-05 13:38:07Z | `c9cf78e1f8c2` | ahead 1 / behind 3201 | — | clean and keep (unique commits vs main) |
| `claude/brand-country-page` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-27 15:58:48Z | `00b49b0a823e` | ahead 2 / behind 293 | — | keep as is |
| `claude/brand-frame-button-layout-38b5c3` | infected | postcss 8522 infected; babel 8573 infected; api eslint 9908 infected; cms eslint absent | 2026-07-05 13:38:07Z | `c9cf78e1f8c2` | ahead 1 / behind 3201 | — | clean and keep (unique commits vs main) |
| `claude/cashback-product-type-visibility-f5685f` | infected | postcss 8522 infected; babel 8573 infected; api eslint 9908 infected; cms eslint absent | 2026-07-05 13:38:07Z | `c9cf78e1f8c2` | ahead 1 / behind 3201 | — | clean and keep (unique commits vs main) |
| `claude/customer-app-admin-user-test-2f373b` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-25 04:09:32Z | `c2ffece2d8b0` | ahead 1 / behind 1034 | — | clean and keep (unique commits vs main) |
| `claude/design-set-gate-holes` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-08 08:52:50Z | `db1dad748022` | ahead 1 / behind 538 | — | clean and keep (unique commits vs main) |
| `claude/ggc-core-api-flow-62a897` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-06 06:02:34Z | `57c11eb8f4aa` | ahead 1 / behind 1494 | — | clean and keep (unique commits vs main) |
| `claude/ggc-ui-ux-c5914e` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-29 05:00:15Z | `ef9eee67479e` | ahead 1 / behind 838 | — | clean and keep (unique commits vs main) |
| `claude/github-issue-review-7a874b` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-03 04:24:09Z | `3f1bd0f5679a` | ahead 1 / behind 1571 | — | clean and keep (unique commits vs main) |
| `claude/github-navbar-spacing-3f0127` | infected | postcss 8522 infected; babel 8573 infected; api eslint 9908 infected; cms eslint absent | 2026-07-05 13:38:07Z | `c9cf78e1f8c2` | ahead 1 / behind 3201 | — | clean and keep (unique commits vs main) |
| `claude/hide-all-product-types-rate-breakdown` | infected | postcss 8522 infected; babel 8573 infected; api eslint absent; cms eslint 9403 infected | 2026-07-26 13:28:30Z | `47cdc8d91da6` | ahead 1 / behind 2145 | — | clean and keep (unique commits vs main) |
| `claude/missing-orders-phase1-followups` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-26 07:08:24Z | `7d910b3d5b01` | ahead 1 / behind 309 | — | keep as is |
| `claude/mycashback-wallet-discrepancy-e077d6` | infected | postcss 8522 infected; babel 8573 infected; api eslint 9908 infected; cms eslint absent | 2026-07-05 13:38:07Z | `c9cf78e1f8c2` | ahead 1 / behind 3201 | — | clean and keep (unique commits vs main) |
| `claude/popup-fit-to-artwork` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-09 15:21:36Z | `eb82b5c08e6b` | ahead 1 / behind 517 | — | clean and keep (unique commits vs main) |
| `claude/posthog-web-sourcemaps` | infected | postcss 8522 infected; babel 8573 infected; api eslint 9908 infected; cms eslint absent | 2026-08-03 02:34:29Z | `95068ab2d3ec` | ahead 3 / behind 3201 | — | clean and keep (unique commits vs main) |
| `claude/pull-latest-from-main-29c270` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-19 02:58:28Z | `4472f9333d34` | ahead 7 / behind 1034 | — | clean and keep (unique commits vs main) |
| `claude/pull-latest-from-main-417e9b` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-13 02:25:37Z | `33e637359635` | ahead 2 / behind 449 | — | clean and keep (unique commits vs main) |
| `claude/pull-latest-main-fabce5` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-02 15:01:14Z | `2ba80a87ad82` | ahead 2 / behind 1594 | — | clean and keep (unique commits vs main) |
| `claude/quest-actions-dropdown` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-08 03:45:53Z | `19c7adec0be1` | ahead 1 / behind 552 | — | clean and keep (unique commits vs main) |
| `claude/quest-winner-gate` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-08 03:28:08Z | `42ea9ff5c7d1` | ahead 1 / behind 553 | — | clean and keep (unique commits vs main) |
| `claude/referral-link-full-check-3a74b4` | infected | postcss 8522 infected; babel 8573 infected; api eslint 9908 infected; cms eslint absent | 2026-08-09 15:03:55Z | `f6399ccfbaa4` | ahead 4 / behind 3201 | — | clean and keep (unique commits vs main) |
| `claude/referral-link-status-f92f6f` | infected | postcss 8522 infected; babel 8573 infected; api eslint 9908 infected; cms eslint absent | 2026-07-05 13:38:07Z | `c9cf78e1f8c2` | ahead 1 / behind 3201 | — | clean and keep (unique commits vs main) |
| `claude/specific-brand-input-bug-67ljpu` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-07 16:18:21Z | `ce02cf108ac2` | ahead 1 / behind 557 | — | clean and keep (unique commits vs main) |
| `claude/thailand-ggq-admin-salary-8f96ce` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-05 03:50:33Z | `d26216286dd0` | ahead 2 / behind 619 | — | clean and keep (unique commits vs main) |
| `claude/tiktok-shop-issue-c98cb4` | infected | postcss 8522 infected; babel 8573 infected; api eslint 9908 infected; cms eslint absent | 2026-07-05 13:38:07Z | `c9cf78e1f8c2` | ahead 1 / behind 3201 | — | clean and keep (unique commits vs main) |
| `claude/tracking-windows-one-setting` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-27 16:20:53Z | `5dbe3456d558` | ahead 3 / behind 291 | — | keep as is |
| `codex/publish-mobile-home-fit` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-11 23:49:30Z | `f8ce6fb5cb4c` | ahead 7 / behind 1242 | — | clean and keep (unique commits vs main) |
| `cursor/admin-mobile-ux-a1ad` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-13 05:15:03Z | `3a08d77661d4` | ahead 2 / behind 443 | — | clean and keep (unique commits vs main) |
| `cursor/canary-withheld-c82c` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 07:11:05Z | `24f4a67ddaec` | ahead 2 / behind 5 | — | keep as is |
| `cursor/cashback-approval-notice-table-4fbe` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-13 01:06:28Z | `96fc45c7b18c` | ahead 1 / behind 454 | — | clean and keep (unique commits vs main) |
| `cursor/cloud-agent-1787072329088-h9lgs` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-18 16:58:51Z | `40741f691bc9` | ahead 4 / behind 1041 | — | clean and keep (unique commits vs main) |
| `cursor/conformance-stray-forward-registry-c82c` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 02:19:48Z | `436a0ffd635b` | ahead 2 / behind 17 | — | keep as is |
| `cursor/create-brand-product-type-table-4fbe` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-09 14:41:30Z | `b8fd701016d2` | ahead 1 / behind 454 | — | clean and keep (unique commits vs main) |
| `cursor/d5-ledger-waiver-7ab4` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 06:08:22Z | `ab83767503e1` | ahead 1 / behind 6 | — | keep as is |
| `cursor/depot-maximize-production-smoke-ddf2` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-12 10:40:41Z | `a8920993b146` | ahead 1 / behind 467 | — | clean and keep (unique commits vs main) |
| `cursor/echo-race-rs0-c82c` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 02:49:48Z | `5508297b2eba` | ahead 2 / behind 15 | — | keep as is |
| `cursor/fence-db-wide-grant-c82c` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 04:20:12Z | `466baeac9198` | ahead 3 / behind 14 | — | keep as is |
| `cursor/fix-admin-notifications-500-6bca` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-13 03:33:07Z | `a1401fdfdab1` | ahead 1 / behind 446 | — | clean and keep (unique commits vs main) |
| `cursor/fix-admin-profile-account-settings-wrap-880b` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-13 03:26:00Z | `d062e42bf43e` | ahead 1 / behind 446 | — | clean and keep (unique commits vs main) |
| `cursor/fix-image-scan-cves-dbed` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 03:03:25Z | `ddaebb232d87` | ahead 2 / behind 15 | — | keep as is |
| `cursor/fix-mcb-dual-payout-fdf5` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-18 07:16:04Z | `152a0caea6be` | ahead 5 / behind 378 | — | clean and keep (unique commits vs main) |
| `cursor/fix-tinypool-image-cve-dbed` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 03:38:22Z | `47e0c3924a01` | ahead 1 / behind 13 | — | keep as is |
| `cursor/foldable-dual-pane-plan-0a3f` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-10 01:07:38Z | `139644caab68` | ahead 4 / behind 516 | — | clean and keep (unique commits vs main) |
| `cursor/g1-ledger-entry-f82e` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 07:28:43Z | `7cd4adb65065` | ahead 1 / behind 2 | #3309 (draft) | keep as is (open PR) |
| `cursor/g2-ledger-entry-47ad` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 07:29:08Z | `5f9f3621bee0` | ahead 1 / behind 2 | — | keep as is |
| `cursor/g3-prod-post-create-1492` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 06:36:02Z | `aac83846bbdd` | ahead 1 / behind 6 | — | keep as is |
| `cursor/g7-spend-headroom-fill-7ab4` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 04:34:34Z | `5b0a8a2e8cbf` | ahead 3 / behind 11 | — | keep as is |
| `cursor/hide-mycashback-unregistered-bcfe` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-11 14:56:15Z | `13cdc8d90d81` | ahead 1 / behind 490 | — | clean and keep (unique commits vs main) |
| `cursor/hyperdrive-gogocash-prod-record-bf0f` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 07:23:59Z | `f7fb39127ee1` | ahead 1 / behind 3 | — | keep as is |
| `cursor/impact-mcp-setup-0804` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-06 02:12:11Z | `36eb25ada53f` | ahead 2 / behind 603 | — | clean and keep (unique commits vs main) |
| `cursor/isolate-2694-thai-cta-production-303a` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-14 02:16:10Z | `5d7881c75622` | ahead 1 / behind 467 | — | clean and keep (unique commits vs main) |
| `cursor/liff-query-encode-guard-8f31` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-17 11:10:24Z | `76d5499ea1bf` | ahead 2 / behind 383 | — | clean and keep (unique commits vs main) |
| `cursor/open-app-settings-helper-c50f` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-12 06:37:16Z | `0c4c0429fd95` | ahead 1 / behind 475 | — | clean and keep (unique commits vs main) |
| `cursor/pg-native-reverse-c82c` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 06:18:04Z | `3723c42c4b7b` | ahead 1 / behind 6 | — | keep as is |
| `cursor/pg18-founder-decision-57e3` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 05:17:35Z | `97b76bcfbdca` | ahead 3 / behind 11 | — | keep as is |
| `cursor/phase-0-system-consent-lock-6093` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-12 09:46:16Z | `a7e7e6dfec7a` | ahead 1 / behind 468 | — | clean and keep (unique commits vs main) |
| `cursor/product-access-allowlist-user-search-c001` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-13 03:00:40Z | `662995d9cd51` | ahead 1 / behind 448 | — | clean and keep (unique commits vs main) |
| `cursor/reconcile-production-ancestry-ce2a` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-12 04:42:43Z | `a96849a78b91` | ahead 1 / behind 477 | — | clean and keep (unique commits vs main) |
| `cursor/register-wiring-c82c` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 05:48:19Z | `003200a7dfc8` | ahead 3 / behind 8 | — | keep as is |
| `cursor/remove-gogocompare-page-f410` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-09 23:36:39Z | `ad0c282fa3f9` | ahead 2 / behind 516 | — | clean and keep (unique commits vs main) |
| `cursor/spend-media-consent-primer-da43` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-12 08:38:41Z | `cf3835df1a12` | ahead 1 / behind 472 | — | clean and keep (unique commits vs main) |
| `cursor/sponsor-mvp-e-csv-flags-ddf2` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-11 23:05:50Z | `910701319780` | ahead 2 / behind 486 | — | clean and keep (unique commits vs main) |
| `cursor/sponsor-mvp-e-quest-badge-ddf2` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-11 16:13:18Z | `af77fa3c28fc` | ahead 3 / behind 490 | — | clean and keep (unique commits vs main) |
| `cursor/sponsor-mvp-s-openquok-webhook-ddf2` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-12 01:15:37Z | `2f5153da3110` | ahead 6 / behind 481 | — | clean and keep (unique commits vs main) |
| `cursor/th-home-cta-locale-b5f6` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-13 05:18:42Z | `bad312ce4a73` | ahead 2 / behind 446 | — | clean and keep (unique commits vs main) |
| `cursor/tracking-links-datagrid-4fbe` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-13 01:09:35Z | `c46fa51bbbd7` | ahead 1 / behind 454 | — | clean and keep (unique commits vs main) |
| `cursor/update-many-burst-c82c` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 05:03:54Z | `24c336b0fdac` | ahead 2 / behind 10 | — | keep as is |
| `cursor/view-mycashback-balances-table-4fbe` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-13 01:15:14Z | `2bbb07690fc6` | ahead 1 / behind 454 | — | clean and keep (unique commits vs main) |
| `cursor/wallet-currency-convert-notice-898a` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-11 13:45:56Z | `23c385af4c64` | ahead 1 / behind 491 | — | clean and keep (unique commits vs main) |
| `cursor/withdraw-methods-table-ui-a4b3` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-13 00:41:41Z | `313698602a34` | ahead 2 / behind 456 | — | clean and keep (unique commits vs main) |
| `dependabot/npm_and_yarn/main/npm-minor-patch-8e8d2b7083` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 06:15:25Z | `ff191ced446d` | ahead 1 / behind 7 | #3304 | keep as is (open PR) |
| `dependabot/npm_and_yarn/npm_and_yarn-498751dd07` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-02 00:52:08Z | `e4c2c5a5dba0` | ahead 1 / behind 169 | #3088 | keep as is (open PR) |
| `design/auth-consent-refusal` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-11 23:54:58Z | `e79bce2eb15a` | ahead 1 / behind 1238 | — | clean and keep (unique commits vs main) |
| `design/gogospend-premium-foundations` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-11 21:12:14Z | `62b0d3d496a3` | ahead 16 / behind 487 | — | clean and keep (unique commits vs main) |
| `design/owner-ui-refresh-2026-08-12` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-11 23:49:30Z | `f8ce6fb5cb4c` | ahead 7 / behind 1242 | — | clean and keep (unique commits vs main) |
| `docs/attest-reward-idempotency-index` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-11 03:03:27Z | `7bec529ea64f` | ahead 1 / behind 503 | — | clean and keep (unique commits vs main) |
| `docs/cutover-runbook-3011` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 14:29:46Z | `eb117ac41b6d` | ahead 3 / behind 46 | — | keep as is |
| `docs/disposition-register-coverage-3027` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 12:31:20Z | `1155a9e83568` | ahead 4 / behind 58 | — | keep as is |
| `docs/g1-ledger-template-3031` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-05 15:09:51Z | `2665a76514be` | ahead 1 / behind 25 | — | keep as is |
| `docs/g3-loader-row` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 01:26:34Z | `74548079d73f` | ahead 1 / behind 99 | — | keep as is |
| `docs/g7-template-landed-3146` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-05 13:21:26Z | `b15ddde65457` | ahead 1 / behind 32 | — | keep as is |
| `docs/manual-offer-binding-spec` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-06 00:46:57Z | `ba256a5beaa8` | ahead 1 / behind 1500 | — | clean and keep (unique commits vs main) |
| `docs/migration-counsel-g1-3031-3034` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 11:33:14Z | `c0b5ee3902a0` | ahead 3 / behind 65 | — | keep as is |
| `docs/quest-month-rollover` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-08 07:32:37Z | `f2d4cfece03a` | ahead 1 / behind 543 | — | clean and keep (unique commits vs main) |
| `docs/referral-cash-bonus` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-10 05:52:07Z | `e99277021dd2` | ahead 2 / behind 511 | — | clean and keep (unique commits vs main) |
| `docs/stuck-reservation-alert-spec` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-06 01:17:30Z | `c8671ce1cbfc` | ahead 2 / behind 1500 | — | clean and keep (unique commits vs main) |
| `feat/1861-evidence-upload-option-c` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-16 02:12:14Z | `0e467ea4fc54` | ahead 3 / behind 1109 | — | clean and keep (unique commits vs main) |
| `feat/2598-referral-window-and-brake` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-15 01:43:51Z | `266221f72fc8` | ahead 1 / behind 400 | — | clean and keep (unique commits vs main) |
| `feat/2611-customer-coupon-browse` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-15 00:01:30Z | `987887c0de56` | ahead 2 / behind 402 | — | clean and keep (unique commits vs main) |
| `feat/admin-brand-join-any-market-2875` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 12:28:13Z | `533a8496aee2` | ahead 1 / behind 131 | — | keep as is |
| `feat/admin-brand-move-links-2875` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 00:32:23Z | `a1dfe3e90d31` | ahead 4 / behind 100 | — | keep as is |
| `feat/admin-cash-member-amount-3193` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 15:34:58Z | `bcd2ca1b4bb0` | ahead 1 / behind 112 | — | keep as is |
| `feat/admin-cashback-allowed-default-3112` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 03:37:03Z | `1c1d817dc0bf` | ahead 4 / behind 91 | — | keep as is |
| `feat/admin-cashback-not-allowed-2879` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 14:42:10Z | `ff15f5b79d2a` | ahead 1 / behind 116 | — | keep as is |
| `feat/admin-freeze-add-conversion-3114` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 14:30:49Z | `fed66fe88d76` | ahead 1 / behind 119 | — | keep as is |
| `feat/admin-manual-shop-warning-2885` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 12:29:14Z | `ead7bc748e4b` | ahead 1 / behind 131 | — | keep as is |
| `feat/admin-offer-delete-guard-3112` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 01:47:39Z | `693324d2120d` | ahead 1 / behind 97 | — | keep as is |
| `feat/admin-untagged-weekly-3130` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 02:54:59Z | `e887a0e5ccd9` | ahead 2 / behind 94 | — | keep as is |
| `feat/api-member-rate-audit-3129` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 15:46:32Z | `e178b5e10922` | ahead 1 / behind 110 | — | keep as is |
| `feat/app-dappstore-apk-mwa` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 08:34:16Z | `4c747e6e3f2c` | ahead 2 / behind 137 | — | keep as is |
| `feat/app-dappstore-listing` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 05:21:19Z | `0bdf15eb139b` | ahead 1 / behind 142 | — | keep as is |
| `feat/app-dappstore-payouts` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 09:36:19Z | `58384dec0c08` | ahead 2 / behind 135 | #3161 | keep as is (open PR) |
| `feat/app-dappstore-qa` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 05:50:45Z | `f81e67b488d5` | ahead 1 / behind 140 | — | keep as is |
| `feat/app-fixed-amount-rates-3129` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 15:17:28Z | `8dc2a05ed2cb` | ahead 4 / behind 113 | — | keep as is |
| `feat/app-maintenance-retryable` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 00:26:21Z | `d98adb97e247` | ahead 1 / behind 150 | — | keep as is |
| `feat/app-referral-window-90d-2608` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 12:30:16Z | `b545e948dc0b` | ahead 1 / behind 131 | — | keep as is |
| `feat/app-round-buttons-shortcut-cards-legal-pages` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-16 00:18:48Z | `bf7f10e0f4b5` | ahead 7 / behind 1112 | — | clean and keep (unique commits vs main) |
| `feat/app-shop-back-button` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 14:00:08Z | `c5a34413290d` | ahead 1 / behind 121 | — | keep as is |
| `feat/app-shortcut-cards-withdraw-missing-orders` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-16 00:44:35Z | `29ff95ab58ed` | ahead 2 / behind 1111 | — | clean and keep (unique commits vs main) |
| `feat/app-solana-wallet` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 08:20:24Z | `d3895d3f20e4` | ahead 7 / behind 147 | — | keep as is |
| `feat/app-welcome-cashback-bubbles` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 12:53:35Z | `b94c400ff094` | ahead 1 / behind 128 | — | keep as is |
| `feat/archive-reader-followups-3046` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 05:48:05Z | `9e601ab848e1` | ahead 1 / behind 84 | — | keep as is |
| `feat/archive-reader-rs0` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 01:46:13Z | `4c811dd766d7` | ahead 2 / behind 97 | — | keep as is |
| `feat/brand-card-fixed-sizing` | infected | postcss 8522 infected; babel 8573 infected; api eslint 9703 infected; cms eslint absent | 2026-06-26 15:19:13Z | `d3aa73b6557c` | ahead 4 / behind 3416 | — | clean and keep (unique commits vs main) |
| `feat/capture-probes-followups-3045` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 05:26:48Z | `2ee2b10b7883` | ahead 1 / behind 85 | — | keep as is |
| `feat/census-canary-scan-3029` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 10:43:30Z | `b0845ce5f33b` | ahead 1 / behind 73 | — | keep as is |
| `feat/census-d0-exit-evaluator-3029` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-05 01:20:35Z | `f649a4ad3f17` | ahead 11 / behind 39 | — | keep as is |
| `feat/census-live-indexes-3029` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 10:35:59Z | `447f67dd1826` | ahead 2 / behind 75 | — | keep as is |
| `feat/census-mongod-checks-3029` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-05 00:26:02Z | `d014b6fb5a74` | ahead 9 / behind 44 | — | keep as is |
| `feat/cloudflare-infra-backend-migration` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-27 13:19:34Z | `d60735e6ba88` | ahead 7 / behind 296 | — | keep as is |
| `feat/compare-canary-typed-reader-3017` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 14:23:12Z | `32931d24f551` | ahead 4 / behind 49 | — | keep as is |
| `feat/compare-disposition-3017` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 03:36:44Z | `8a8e5bf0abad` | ahead 2 / behind 91 | — | keep as is |
| `feat/compare-pitr-harness-evidence-3017` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 11:01:38Z | `b619e7d6a56c` | ahead 3 / behind 67 | — | keep as is |
| `feat/compare-v2-replay-3017` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 10:21:42Z | `d278a1f04b28` | ahead 2 / behind 76 | — | keep as is |
| `feat/cutover-delta-verify-3011` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-05 01:37:13Z | `3ce8207c6e79` | ahead 5 / behind 37 | — | keep as is |
| `feat/cutover-parity-ssv-gate-3011` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 11:45:23Z | `05a3067fa2de` | ahead 7 / behind 63 | — | keep as is |
| `feat/cutover-precheck-3011` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-05 00:57:01Z | `a8576c45f238` | ahead 3 / behind 42 | — | keep as is |
| `feat/d1-ddl-codec-columns-3026` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 13:04:02Z | `814a5407be9b` | ahead 4 / behind 53 | — | keep as is |
| `feat/d1-multitype-unique-key-3026` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-05 01:08:01Z | `e751f1976d9b` | ahead 3 / behind 40 | — | keep as is |
| `feat/d2-all-contracts-sweep-3025` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 11:01:57Z | `a8fa735960a3` | ahead 2 / behind 67 | — | keep as is |
| `feat/docs-solana-privacy` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 06:57:20Z | `5dd5f608b6ba` | ahead 1 / behind 139 | — | keep as is |
| `feat/faqs-page` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-17 12:32:30Z | `1f191e0eaa0c` | ahead 1 / behind 1056 | — | clean and keep (unique commits vs main) |
| `feat/flip-preflight-3016` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 11:29:56Z | `fed059148fcf` | ahead 2 / behind 65 | — | keep as is |
| `feat/g6-plan-lock-drift-3015` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 14:17:40Z | `098ef9e1ccba` | ahead 2 / behind 50 | — | keep as is |
| `feat/gogocash-2-mobile-foundation-20260926` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-26 10:38:18Z | `d49585d2f9af` | ahead 27 / behind 305 | — | keep as is |
| `feat/golink-require-signin-2587` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 16:18:18Z | `8fcc1dafbbe0` | ahead 2 / behind 107 | — | keep as is |
| `feat/invite-code-signup` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-18 06:08:48Z | `9b07799de31e` | ahead 1 / behind 379 | — | clean and keep (unique commits vs main) |
| `feat/light-page-background-step` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 10:11:50Z | `a273a6273e98` | ahead 1 / behind 1218 | — | clean and keep (unique commits vs main) |
| `feat/migration-archive-reader` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-01 15:03:33Z | `e0417aeda3ec` | ahead 1 / behind 177 | — | keep as is |
| `feat/migration-capture-probes` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-02 16:17:35Z | `a388504d64bd` | ahead 3 / behind 154 | — | keep as is |
| `feat/migration-census-engine` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 00:42:49Z | `f9b60af907d7` | ahead 1 / behind 149 | — | keep as is |
| `feat/migration-compare` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 14:05:44Z | `fee3ebd4f3e1` | ahead 3 / behind 121 | — | keep as is |
| `feat/migration-cutover-kit` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 04:32:39Z | `46eafc540bd3` | ahead 1 / behind 143 | — | keep as is |
| `feat/migration-d1-schema` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 02:25:31Z | `ef9cc255b3a2` | ahead 2 / behind 145 | — | keep as is |
| `feat/migration-d2-transforms` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 09:52:30Z | `4ca81ba5863c` | ahead 3 / behind 135 | — | keep as is |
| `feat/migration-d4-exit` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 13:32:48Z | `1c2e4d3395dc` | ahead 1 / behind 124 | — | keep as is |
| `feat/migration-d4p` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 13:55:25Z | `fe7b58361457` | ahead 2 / behind 121 | — | keep as is |
| `feat/migration-data-contracts-generator` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-02 12:37:53Z | `c775b1b94234` | ahead 2 / behind 162 | — | keep as is |
| `feat/migration-db-contracts` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-01 15:10:56Z | `072681192c3d` | ahead 1 / behind 176 | — | keep as is |
| `feat/migration-disposition-apply` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 07:56:35Z | `ad723a1e35f0` | ahead 2 / behind 138 | — | keep as is |
| `feat/migration-disposition-register` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 00:00:15Z | `ff37514d2a59` | ahead 2 / behind 152 | — | keep as is |
| `feat/migration-g0a-fingerprint` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-05 15:30:29Z | `dbc344cf729d` | ahead 2 / behind 24 | — | keep as is |
| `feat/migration-g0b-auth-census` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-02 02:10:00Z | `b40f8c7f47d5` | ahead 1 / behind 167 | — | keep as is |
| `feat/migration-g3-roles` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 01:16:59Z | `30ca9d707459` | ahead 2 / behind 147 | — | keep as is |
| `feat/migration-g5-window` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 00:25:13Z | `7f5a70e1b92d` | ahead 1 / behind 150 | — | keep as is |
| `feat/migration-g6-roles` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 13:33:52Z | `7418397bfeb4` | ahead 2 / behind 124 | — | keep as is |
| `feat/migration-g7-ledger` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-05 11:34:51Z | `35e9d48b92c1` | ahead 1 / behind 34 | — | keep as is |
| `feat/migration-inbound-manifest` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-01 15:37:05Z | `148e88894e25` | ahead 2 / behind 175 | — | keep as is |
| `feat/migration-index-diff` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-02 14:42:11Z | `de7ad8fecf92` | ahead 1 / behind 159 | — | keep as is |
| `feat/migration-ledger-skeleton` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-01 15:38:16Z | `76623ce7147a` | ahead 3 / behind 175 | — | keep as is |
| `feat/migration-loader` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 23:14:04Z | `1d1ee056c0b2` | ahead 4 / behind 101 | — | keep as is |
| `feat/migration-loader-frozen-media-3022` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 12:26:00Z | `d285e2a049c3` | ahead 6 / behind 58 | — | keep as is |
| `feat/migration-loader-i3-3022` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 03:15:41Z | `8e3dff9a29f1` | ahead 1 / behind 93 | — | keep as is |
| `feat/migration-loader-i6-3022` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 05:45:41Z | `43e5a3c9b7b7` | ahead 1 / behind 84 | — | keep as is |
| `feat/migration-loader-orphans-anomalies-3022` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 10:41:29Z | `ca46b030ca58` | ahead 2 / behind 73 | — | keep as is |
| `feat/migration-maintenance-guard` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-01 15:43:50Z | `b462fbd249bc` | ahead 4 / behind 174 | — | keep as is |
| `feat/migration-mongo-appname` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-02 00:57:31Z | `a3135bc9d792` | ahead 1 / behind 169 | — | keep as is |
| `feat/migration-ops-run` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-02 13:21:44Z | `2c0aeff27f53` | ahead 1 / behind 161 | — | keep as is |
| `feat/migration-ops-run-purges` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 13:45:07Z | `ff7c5a599967` | ahead 1 / behind 123 | — | keep as is |
| `feat/migration-pg-backup` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 15:05:35Z | `a25723a5853c` | ahead 1 / behind 114 | — | keep as is |
| `feat/migration-retention-prune` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 01:27:02Z | `36a181b3894c` | ahead 1 / behind 147 | — | keep as is |
| `feat/migration-sync-bridge` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 12:42:13Z | `2b78ebd621ea` | ahead 1 / behind 128 | — | keep as is |
| `feat/missing-order-block-repeat-3094` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 01:23:21Z | `22492603f740` | ahead 3 / behind 100 | — | keep as is |
| `feat/missing-order-claim-filters` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-14 09:24:58Z | `d67442943e62` | ahead 1 / behind 1157 | — | clean and keep (unique commits vs main) |
| `feat/missing-order-failed-taps-3096` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 01:46:21Z | `979c2cd816b5` | ahead 4 / behind 97 | — | keep as is |
| `feat/mock-sign-in` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 08:06:51Z | `db529cc01f0a` | ahead 1 / behind 1220 | — | clean and keep (unique commits vs main) |
| `feat/onboarding-first-launch` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-13 09:44:50Z | `f7d572b60672` | ahead 1 / behind 440 | — | clean and keep (unique commits vs main) |
| `feat/ops-run-image-3042` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 03:35:26Z | `af112d153894` | ahead 1 / behind 91 | — | keep as is |
| `feat/ops-run-storage-impact-3014` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 11:45:14Z | `286d23006000` | ahead 5 / behind 63 | — | keep as is |
| `feat/ops-solana-public-export` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 11:17:57Z | `eed55dea5220` | ahead 2 / behind 133 | — | keep as is |
| `feat/pages-layout` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-14 11:49:10Z | `18baa92ccfa4` | ahead 18 / behind 1158 | — | clean and keep (unique commits vs main) |
| `feat/pg-backup-producer-image-3023` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 03:25:41Z | `96e36776cde6` | ahead 1 / behind 92 | — | keep as is |
| `feat/profile-hero-svg-redesign` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 10:08:24Z | `867e2fa04dc2` | ahead 1 / behind 1218 | — | clean and keep (unique commits vs main) |
| `feat/profile-information-rework` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 08:30:58Z | `4b9c8aae6a35` | ahead 1 / behind 1220 | — | clean and keep (unique commits vs main) |
| `feat/referral-link-open-recording` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-14 14:20:20Z | `ac4c926a79a1` | ahead 1 / behind 410 | — | clean and keep (unique commits vs main) |
| `feat/referral-payout-receipt` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-11 08:57:19Z | `03414714d630` | ahead 2 / behind 494 | — | clean and keep (unique commits vs main) |
| `feat/referral-reconcile-cron` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-17 13:49:06Z | `52d79d1966fd` | ahead 1 / behind 382 | — | clean and keep (unique commits vs main) |
| `feat/referral-tracking-quest` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-09 15:58:08Z | `bab8720a642c` | ahead 4 / behind 1297 | — | clean and keep (unique commits vs main) |
| `feat/referral-ux-group-1` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-09 07:28:47Z | `a2b74a924f5e` | ahead 5 / behind 536 | — | clean and keep (unique commits vs main) |
| `feat/reverse-echo-ledger-3016` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 11:49:03Z | `c02460052f8f` | ahead 5 / behind 63 | — | keep as is |
| `feat/reverse-mirror-v1-3016` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 05:58:14Z | `105ffba6227c` | ahead 3 / behind 82 | — | keep as is |
| `feat/reverse-mirror-v2-3016` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 07:18:18Z | `f56638db59db` | ahead 2 / behind 79 | — | keep as is |
| `feat/reverse-mirror-v3-3016` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 09:33:38Z | `a0e5f0ce89c7` | ahead 3 / behind 77 | — | keep as is |
| `feat/reverse-read-rows-3016` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 10:49:23Z | `c9761ee7a781` | ahead 1 / behind 70 | — | keep as is |
| `feat/reverse-roles-grants-3016` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 11:33:36Z | `60472744b193` | ahead 6 / behind 65 | — | keep as is |
| `feat/reverse-stray-detector-3016` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 14:11:39Z | `f03990ec0c90` | ahead 4 / behind 50 | — | keep as is |
| `feat/reverse-write-intents-3016` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-05 00:49:23Z | `2492a7aa5dea` | ahead 5 / behind 42 | — | keep as is |
| `feat/script-appnames-3015` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 04:25:26Z | `2cb39a07e51b` | ahead 3 / behind 86 | — | keep as is |
| `feat/solana-cashback-vendor` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 00:54:08Z | `d73ae4ce2393` | ahead 1 / behind 148 | #3149 (draft) | keep as is (open PR) |
| `feat/solana-preview-env` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 02:54:07Z | `7d7786b46d5a` | ahead 1 / behind 145 | — | keep as is |
| `feat/solana-preview-secrets` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-02 15:30:16Z | `a8798316fba7` | ahead 1 / behind 158 | — | keep as is |
| `feat/solana-rail-admin` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 02:29:55Z | `7a2f21739778` | ahead 11 / behind 148 | #3154 (draft) | keep as is (open PR) |
| `feat/solana-rail-allowlist` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-02 23:36:52Z | `21adbef8bca0` | ahead 1 / behind 152 | — | keep as is |
| `feat/solana-rail-amounts-state` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-02 15:27:22Z | `e0b4265cdf3d` | ahead 1 / behind 158 | — | keep as is |
| `feat/solana-rail-config` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-02 16:20:50Z | `896535835b5a` | ahead 2 / behind 154 | — | keep as is |
| `feat/solana-rail-heartbeat` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-02 15:28:44Z | `f155c0740d97` | ahead 1 / behind 158 | — | keep as is |
| `feat/solana-rail-loops` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 02:15:03Z | `00de265bea64` | ahead 10 / behind 148 | #3153 (draft) | keep as is (open PR) |
| `feat/solana-rail-schema` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-02 15:26:15Z | `de01573b1e5f` | ahead 1 / behind 158 | — | keep as is |
| `feat/sync-barrier-lag0-3016` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 12:23:31Z | `fec239060902` | ahead 8 / behind 58 | — | keep as is |
| `feat/sync-bridge-case-registry-3018` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 12:05:06Z | `cf378810606a` | ahead 8 / behind 60 | — | keep as is |
| `feat/sync-bridge-cdc-privileges-3020` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 10:19:50Z | `4dd7fbfc9a70` | ahead 1 / behind 76 | — | keep as is |
| `feat/sync-bridge-crash-soak-3018` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 05:28:30Z | `7368c9c71c8f` | ahead 3 / behind 85 | — | keep as is |
| `feat/sync-bridge-forward-ownership-3016` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 10:50:21Z | `d28dac116d9d` | ahead 10 / behind 70 | — | keep as is |
| `feat/sync-bridge-lag-deadman-3020` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 10:18:50Z | `a0a5e0dd4357` | ahead 4 / behind 76 | — | keep as is |
| `feat/sync-bridge-least-privilege-3020` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 10:21:10Z | `ffa038838acd` | ahead 2 / behind 76 | — | keep as is |
| `feat/sync-bridge-packaging-3020` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 06:00:15Z | `f02c30a092cd` | ahead 2 / behind 82 | — | keep as is |
| `feat/sync-bridge-periodic-checks-3020` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 13:46:14Z | `456be9dac6c3` | ahead 8 / behind 51 | — | keep as is |
| `feat/sync-bridge-s4` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 02:56:07Z | `ff41d8edea9e` | ahead 1 / behind 94 | — | keep as is |
| `feat/sync-bridge-single-writer-3020` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 08:11:01Z | `7926b7e83ae1` | ahead 5 / behind 78 | — | keep as is |
| `feat/sync-bridge-status-cli-3020` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 12:42:32Z | `028564ebec26` | ahead 1 / behind 54 | — | keep as is |
| `feat/tap-client-build-3096` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 14:43:16Z | `6a2566d2ff01` | ahead 1 / behind 116 | — | keep as is |
| `feat/upgrade-gogocash-logo-skill` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-27 00:47:38Z | `9aac7ba3f648` | ahead 1 / behind 300 | — | keep as is |
| `feat/wallet-hero-light-mint` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 10:10:06Z | `ee33f7bbd110` | ahead 1 / behind 1218 | — | clean and keep (unique commits vs main) |
| `feat/wallet-row-clarity` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-09 08:06:35Z | `8b5919e2caff` | ahead 3 / behind 535 | — | clean and keep (unique commits vs main) |
| `feat/withdraw-accountant-role-3113` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 16:45:05Z | `e916f2c4d824` | ahead 3 / behind 105 | — | keep as is |
| `feat/withdraw-method-empty-state` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 10:55:29Z | `8989eab809ba` | ahead 2 / behind 1217 | — | clean and keep (unique commits vs main) |
| `feat/withdraw-page-locked-layout` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-13 16:26:50Z | `94aa9c8fa027` | ahead 1 / behind 1173 | — | clean and keep (unique commits vs main) |
| `feat/withdraw-returned-3113` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 03:06:08Z | `a4abec6c7921` | ahead 11 / behind 93 | — | keep as is |
| `fix/1359-terms-gate-dead-end` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-02 16:53:27Z | `8553a07dd74d` | ahead 5 / behind 1594 | — | clean and keep (unique commits vs main) |
| `fix/1359-terms-gate-v2` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-02 17:26:32Z | `5287deb0541a` | ahead 2 / behind 1589 | — | clean and keep (unique commits vs main) |
| `fix/1494-quest-leaderboard-follow-through` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-15 02:28:35Z | `dbd9a0edfb34` | ahead 1 / behind 1134 | — | clean and keep (unique commits vs main) |
| `fix/2588-ops-alert-quota-copy` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-15 02:42:49Z | `65360e474154` | ahead 2 / behind 398 | — | clean and keep (unique commits vs main) |
| `fix/2588-referral-emails-say-cash` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-15 03:06:33Z | `d51bb78592fc` | ahead 1 / behind 397 | — | clean and keep (unique commits vs main) |
| `fix/2595-freeze-revenuecat-clock` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-15 01:57:38Z | `1a327ff55f3a` | ahead 1 / behind 399 | — | clean and keep (unique commits vs main) |
| `fix/2713-referred-by-index` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-14 22:49:42Z | `68421e524674` | ahead 1 / behind 403 | — | clean and keep (unique commits vs main) |
| `fix/2718-posthog-apply-plan-digest-gate` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-14 21:55:48Z | `d379588c709c` | ahead 1 / behind 405 | — | clean and keep (unique commits vs main) |
| `fix/2739-referral-link-open-from-client` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-15 00:45:46Z | `e26570d21c99` | ahead 1 / behind 401 | — | clean and keep (unique commits vs main) |
| `fix/2800-erase-every-firebase-login` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-24 07:53:43Z | `65937d0017a1` | ahead 0 / behind 337 | — | delete as stale/merged |
| `fix/admin-app-deeplink-dead-url` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-02 21:25:02Z | `2dc8aa904dd2` | ahead 8 / behind 1585 | — | clean and keep (unique commits vs main) |
| `fix/admin-console-errors` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-14 10:45:35Z | `2abf45888812` | ahead 4 / behind 421 | — | clean and keep (unique commits vs main) |
| `fix/admin-dead-delete-menus` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-08 05:04:21Z | `8f036c491023` | ahead 1 / behind 548 | — | clean and keep (unique commits vs main) |
| `fix/admin-list-contract-and-onboarding-a11y` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-15 14:05:28Z | `1c309d93c303` | ahead 3 / behind 394 | — | clean and keep (unique commits vs main) |
| `fix/admin-tab-favicon-go-mark` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-09 09:44:43Z | `adac0003201a` | ahead 1 / behind 528 | — | clean and keep (unique commits vs main) |
| `fix/admin-withdraw-actions-user-links` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-10 13:36:18Z | `0cd346d5fecb` | ahead 1 / behind 506 | — | clean and keep (unique commits vs main) |
| `fix/api-index-source-constants-3044` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-05 01:18:51Z | `d119df3d3a8b` | ahead 3 / behind 40 | — | keep as is |
| `fix/api-referral-cycle-guard-2608` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 16:08:23Z | `8230dd263498` | ahead 1 / behind 109 | — | keep as is |
| `fix/app-control-line-contrast` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-08 06:54:51Z | `29ab5fb5293b` | ahead 2 / behind 545 | — | clean and keep (unique commits vs main) |
| `fix/app-motion-guard-2667` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 12:11:29Z | `df2d3f9a3eb3` | ahead 1 / behind 132 | — | keep as is |
| `fix/app-shop-now-page-refused-3054` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 16:27:41Z | `e2dfaf2996c5` | ahead 1 / behind 106 | — | keep as is |
| `fix/app-spend-guards-2666` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 12:03:08Z | `50df3e345a61` | ahead 1 / behind 132 | — | keep as is |
| `fix/app-spend-styles-2668-2669` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 12:19:31Z | `95bb3b224b34` | ahead 2 / behind 132 | — | keep as is |
| `fix/app-web-pcre2-cve` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-02 13:33:48Z | `773558873b71` | ahead 1 / behind 161 | — | keep as is |
| `fix/app-welcome-brand-logos` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 10:26:40Z | `7a2be70deac8` | ahead 2 / behind 134 | — | keep as is |
| `fix/bottom-nav-ui-thread-animation` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-15 08:04:00Z | `f3e10598aba7` | ahead 1 / behind 1130 | — | clean and keep (unique commits vs main) |
| `fix/brand-card-height` | infected | postcss 8522 infected; babel 8573 infected; api eslint absent; cms eslint absent | 2026-07-23 07:06:28Z | `73da08a68099` | ahead 1 / behind 2769 | — | clean and keep (unique commits vs main) |
| `fix/consent-alert-scoped-series` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 13:56:10Z | `6acf40f872f1` | ahead 1 / behind 1199 | — | clean and keep (unique commits vs main) |
| `fix/consent-link-all-auth-routes` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 13:18:45Z | `56d5ef3ce125` | ahead 1 / behind 1202 | — | clean and keep (unique commits vs main) |
| `fix/control-secondary-dark-hover` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-11 04:06:32Z | `c30d4a69aa3b` | ahead 1 / behind 502 | — | clean and keep (unique commits vs main) |
| `fix/coupon-preview-parity-2750` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-15 14:04:17Z | `75807abbdb1f` | ahead 1 / behind 394 | — | clean and keep (unique commits vs main) |
| `fix/deps-security-floors-sep2026` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-09 10:05:20Z | `e87e97be82a3` | ahead 1 / behind 527 | — | clean and keep (unique commits vs main) |
| `fix/easignore-exclude-native-dirs` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-10 06:47:37Z | `60238098d5d8` | ahead 1 / behind 512 | — | clean and keep (unique commits vs main) |
| `fix/executive-summary-tile-icons` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-11 04:08:23Z | `9eabef5ff137` | ahead 1 / behind 502 | — | clean and keep (unique commits vs main) |
| `fix/g3-verify-full` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 15:52:13Z | `ad69ef9e22f3` | ahead 2 / behind 110 | — | keep as is |
| `fix/g6-ops-role` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 16:17:15Z | `95ed752417e1` | ahead 1 / behind 108 | — | keep as is |
| `fix/gitleaks-allowlist-generated-output` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 13:34:01Z | `2bde86de963b` | ahead 1 / behind 1201 | — | clean and keep (unique commits vs main) |
| `fix/green-button-white-label` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-11 22:38:37Z | `d905854f9a68` | ahead 1 / behind 487 | — | clean and keep (unique commits vs main) |
| `fix/images-cve-busboy-braces-hcs` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 05:25:53Z | `2e72ee33f0e7` | ahead 1 / behind 142 | — | keep as is |
| `fix/legal-table-horizontal-scroll` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 12:11:33Z | `f971cc23f66d` | ahead 1 / behind 1207 | — | clean and keep (unique commits vs main) |
| `fix/migration-drill-g4-no-cancel` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-02 00:20:54Z | `d92622bd9cbb` | ahead 1 / behind 171 | — | keep as is |
| `fix/mobile-tap-targets-and-referral-clipping` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 12:29:40Z | `8987418d88da` | ahead 1 / behind 1207 | — | clean and keep (unique commits vs main) |
| `fix/mycashback-link-dedupe` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 14:57:34Z | `cdc7f71b75b4` | ahead 1 / behind 115 | — | keep as is |
| `fix/native-gradient-rendering` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-15 03:10:31Z | `26d8a61424bf` | ahead 2 / behind 1131 | — | clean and keep (unique commits vs main) |
| `fix/posthog-diff-undefined-keys` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 12:42:50Z | `db19021202f0` | ahead 1 / behind 1203 | — | clean and keep (unique commits vs main) |
| `fix/posthog-plan-idempotent-diff` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 11:59:29Z | `0e540ba3b14b` | ahead 1 / behind 1208 | — | clean and keep (unique commits vs main) |
| `fix/posthog-retention-query-payload` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 08:04:03Z | `c2863d7ecf48` | ahead 2 / behind 1227 | — | clean and keep (unique commits vs main) |
| `fix/preserve-machine-flag-reason` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 13:51:06Z | `4b280014ed5c` | ahead 1 / behind 1200 | — | clean and keep (unique commits vs main) |
| `fix/primary-button-label-contrast` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 08:31:27Z | `6a4960773d56` | ahead 2 / behind 1220 | — | clean and keep (unique commits vs main) |
| `fix/profile-success-banner-autodismiss` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-13 08:25:29Z | `818913489bfd` | ahead 8 / behind 1185 | — | clean and keep (unique commits vs main) |
| `fix/public-no-raw-partner-link-3130` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 22:58:11Z | `029f44e77e4b` | ahead 2 / behind 101 | #3206 (draft) | keep as is (open PR) |
| `fix/public-no-raw-partner-link-3130-app` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 17:02:30Z | `a899ed82e7c5` | ahead 1 / behind 103 | — | keep as is |
| `fix/reanimated-render-read` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-14 12:00:35Z | `de27df155f34` | ahead 1 / behind 431 | — | clean and keep (unique commits vs main) |
| `fix/remove-offer-write-json` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 14:07:37Z | `188888f4e44f` | ahead 2 / behind 1196 | — | clean and keep (unique commits vs main) |
| `fix/robots-txt-indexing` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-08 04:37:27Z | `0572112dfbe2` | ahead 2 / behind 551 | — | clean and keep (unique commits vs main) |
| `fix/security-remove-checklist-design-marketplace` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-30 23:38:39Z | `d34120a0af7c` | ahead 0 / behind 187 | — | delete as stale/merged |
| `fix/slow-website-loading` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-28 10:09:05Z | `5d6b535e32fc` | ahead 1 / behind 274 | — | keep as is |
| `fix/spend-category-hue-contrast` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-11 14:06:15Z | `2e304c6baca6` | ahead 1 / behind 491 | — | clean and keep (unique commits vs main) |
| `fix/stray-detector-docref-3016` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 14:32:15Z | `32487faf33cc` | ahead 1 / behind 46 | — | keep as is |
| `fix/sync-bridge-review-followups-3016` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 14:13:33Z | `1d85650a69be` | ahead 8 / behind 50 | — | keep as is |
| `fix/withdrawal-method-and-settings-layout` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-13 10:52:29Z | `7978cee198e8` | ahead 16 / behind 1183 | — | clean and keep (unique commits vs main) |
| `fix/writer-map-referred-by-pin-3029` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-05 11:27:11Z | `5f664408d45d` | ahead 1 / behind 35 | — | keep as is |
| `gitbook` | clean | postcss absent; babel absent; api eslint absent; cms eslint absent | 2026-08-19 00:42:37Z | `7f28afd35edc` | no common ancestor | — | keep as is |
| `main` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 07:38:06Z | `b38f74f5c451` | identical | — | keep as is (protected lane) |
| `ops/mongo-r2-backup-railway-cron` | infected | postcss 8527 infected; babel 8578 infected; api eslint absent; cms eslint 9408 infected | 2026-07-27 00:51:31Z | `8aa3a5a0f30e` | ahead 2 / behind 2111 | — | clean and keep (unique commits vs main) |
| `perf/android-lane-16vcpu` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-03 23:57:30Z | `666667270674` | ahead 1 / behind 647 | — | clean and keep (unique commits vs main) |
| `perf/app-web-icon-deep-imports` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-23 12:52:52Z | `af3b3e3b8c3a` | ahead 0 / behind 349 | — | delete as stale/merged |
| `posthog-self-driving/fixapi-repair-rotted-local-mongo-money-c65431` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-29 08:13:48Z | `af6b109f8051` | ahead 1 / behind 818 | — | clean and keep (unique commits vs main) |
| `posthog-self-driving/fixapi-strip-internal-storage-fields-2de147` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-27 16:20:46Z | `25e1dc3b53ed` | ahead 3 / behind 291 | — | keep as is |
| `posthog-self-driving/fixapp-show-max-cap-in-thb-or-usd-0b3061` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-27 16:48:45Z | `a71f1540aeda` | ahead 4 / behind 288 | — | keep as is |
| `posthog-self-driving/fixbrand-media-backfill-logos-and-99d2e4` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-27 15:58:58Z | `dfd829ac3f97` | ahead 2 / behind 293 | — | keep as is |
| `posthog-self-driving/fixoffer-stable-order-and-full-list-for-d7b1e4` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-27 16:31:00Z | `19389699e688` | ahead 5 / behind 289 | — | keep as is |
| `posthog-self-driving/fixwithdraw-treat-max-cap-0-as-no-cap-4460a9` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-27 08:24:21Z | `19d0e0e1f1c8` | ahead 1 / behind 299 | — | keep as is |
| `posthog-self-driving/refactorapi-derive-involve-trusted-79c6f8` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-29 08:11:22Z | `593e3d423e6c` | ahead 1 / behind 818 | — | clean and keep (unique commits vs main) |
| `preview` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-06 07:38:06Z | `b38f74f5c451` | identical | — | keep as is (protected lane) |
| `production` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-26 11:30:01Z | `a850035f62b3` | ahead 0 / behind 303 | — | keep as is (protected lane) |
| `test/2511-terms-reacceptance-pins` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-08 04:18:14Z | `c6a570bfc097` | ahead 1 / behind 550 | — | clean and keep (unique commits vs main) |
| `test/2512-affiliate-network-inventory` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-08 06:53:57Z | `693e444a80af` | ahead 1 / behind 545 | — | clean and keep (unique commits vs main) |
| `test/2514-spendee-migrate-in-study` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-08 08:07:46Z | `a10a705e11d5` | ahead 1 / behind 541 | — | clean and keep (unique commits vs main) |
| `test/2515-week-b-withdraw-risk-thai` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-08 07:46:33Z | `a4be3a00d1a3` | ahead 1 / behind 542 | — | clean and keep (unique commits vs main) |
| `test/2523-spend-panel-switch-line` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-08 06:33:26Z | `8cff1d58922f` | ahead 1 / behind 546 | — | clean and keep (unique commits vs main) |
| `test/2526-spend-all-sticky-filters` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-08 06:15:31Z | `1c68e96cdc5a` | ahead 1 / behind 547 | — | clean and keep (unique commits vs main) |
| `test/2802-pin-live-owner-check` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-09-24 08:03:31Z | `e70d0ffc9e0d` | ahead 0 / behind 335 | — | delete as stale/merged |
| `test/api-referral-reearn-pin-2586` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-03 13:57:57Z | `43895244f98b` | ahead 1 / behind 121 | — | keep as is |
| `test/dependabot-csv-parse` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-09 09:03:31Z | `6173520f7af0` | ahead 1 / behind 529 | — | clean and keep (unique commits vs main) |
| `test/golink-mint-target-guard` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 12:17:57Z | `110e8a71903e` | ahead 1 / behind 1207 | — | clean and keep (unique commits vs main) |
| `test/quest-winner-check-transaction` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-09-09 08:41:10Z | `e8a3bde0c763` | ahead 1 / behind 531 | — | clean and keep (unique commits vs main) |
| `test/sync-bridge-deadman-global-halt-3018` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-04 13:03:16Z | `99d09ef9ad78` | ahead 5 / behind 53 | — | keep as is |
| `test/sync-bridge-outage-failover-3018` | clean | postcss 72 clean; babel absent; api eslint absent; cms eslint absent | 2026-10-05 00:24:57Z | `51764b83e54f` | ahead 1 / behind 44 | — | keep as is |
| `wip/all-work` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-12 08:05:29Z | `d0abb9b94be3` | ahead 1 / behind 1220 | — | clean and keep (unique commits vs main) |
| `wip/profile-details-draft-20260814` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-14 03:13:45Z | `ac3332c118aa` | ahead 3 / behind 1217 | — | clean and keep (unique commits vs main) |
| `wip/referral-short-codes-and-invite-links` | infected | postcss 8527 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-09 15:58:08Z | `a2f5bdd157aa` | ahead 4 / behind 1297 | — | clean and keep (unique commits vs main) |
| `worktree-1923-gate` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-16 08:02:39Z | `a1f84e3337aa` | ahead 1 / behind 1094 | — | clean and keep (unique commits vs main) |
| `worktree-add-gogocash-skills` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-16 05:29:05Z | `54d592b950a3` | ahead 1 / behind 1104 | — | clean and keep (unique commits vs main) |
| `worktree-add-mongo-mcp` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-16 06:33:53Z | `f1bb4b2f5bac` | ahead 2 / behind 1104 | — | clean and keep (unique commits vs main) |
| `worktree-referral-pretty-link` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-16 07:30:26Z | `6fe4e8bd5865` | ahead 1 / behind 1098 | — | clean and keep (unique commits vs main) |
| `worktree-remove-posthog-mcp` | infected | postcss 8522 infected; babel absent; api eslint absent; cms eslint absent | 2026-08-16 06:42:00Z | `f3207275316a` | ahead 1 / behind 1102 | — | clean and keep (unique commits vs main) |
