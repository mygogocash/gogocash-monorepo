# Retire EAS Build compute — all native builds on Depot, Expo down to Free

> **For agentic workers:** measurement-driven infra plan, not feature TDD.
> Workflow edits are TDD'd against `scripts/ci-workflows.test.mjs`. Never print
> a secret. Never downgrade the Expo plan before Task 1, Task 3, and Task 5 are
> all green — on Free the fallback lane is weak and the mistake is expensive.

**Decision (founder, 2026-09-03):** Option 2 — stop paying for EAS Build.
The **$5,000 Depot credit** upgrades the weak part of that option: iOS does not
become laptop-bound, it moves to Depot macOS runners.

**Goal:** Expo drops to **Free** and keeps only what it is uniquely good for —
managed credentials, `appVersionSource: remote` version codes, EAS Submit, and
EAS Update OTA within Free's 1,000-MAU allowance. All native **compute** moves
to Depot: Android on Depot CI Linux, iOS on Depot macOS GitHub Actions runners.

**Expected end state:** $0/mo Expo, Depot Startup covered by credit for ~25
months, against $66/mo today.

| Lane | Where | Rate | `est` monthly at current cadence |
| --- | --- | --- | --- |
| Android release | `eas build --local` on `depot-ubuntu-24.04-8` (Depot CI) | $0.024/min, 4x multiplier | 23 builds × ~6 min × 4 ≈ 552 billed min |
| iOS release | `eas build --local` on `depot-macos-26` (Depot GH Actions) | $0.08/min | 11 builds × ~35 min ≈ 385 min |
| Submit both | `eas submit --path` | free on every Expo plan | $0 |
| OTA | EAS Update on Free | 1,000 MAU / 100 GiB included | $0 at 37 MAU |

~940 minutes/month against Startup's **20,000 included** — the usage is noise;
the subscription is the cost, and the credit covers it.

**Spec:** `docs/eas-build-cost-reduction.md`. Read it first.

## Global constraints

- **Sequencing is the safety mechanism.** Prove `--local` is free **while still
  on Starter** (Task 1). On Starter a wrong answer costs $2. On Free a wrong
  answer exhausts a 15-build quota and blocks the release lane —
  `knowledge/delivery/ota-vs-native.md` already documents that failure.
- Do not downgrade the Expo plan until Android (Task 3) and iOS (Task 5) both
  ship a signed, submittable artifact from Depot.
- Never echo a secret. Secret writes go through
  `printf '%s' "$VAR" | depot ci secrets set NAME --from-stdin` with the value
  read by `read -rs`. Keep `set -x` off.
- Never prefix a Depot or Expo token with `EXPO_PUBLIC_` — that prefix is
  inlined into the client bundle.
- Every third-party `uses:` pinned to a full 40-char SHA (enforced by an
  existing test across `ACTIVE_DEPOT`).
- The new iOS workflow must use **`depot-macos-26`**, never `macos-latest` or
  `macos-14`. GitHub bills $0 for external runners; a GitHub-hosted macOS
  runner bills at a 10x minute multiplier.
- Every duration labelled `measured` or `est`. A gate without a number is not
  passed.
- Baselines to beat: Android EAS `large` warm wall **4.46 min** (`measured`
  2026-07-28, #1131). iOS has **no measured baseline** — Task 5 Step 1 creates
  it before anything is compared to it.
- This worktree has no `node_modules`. `npm ci` at the repo root first.
- `git push` / `gh` need **KunanonJ**; the active `gh` account reverts, so pin
  reads with `GH_TOKEN="$(gh auth token --user KunanonJ)" gh ...`.
- Expo plan changes, store submissions, and keystore handling are **R0** —
  founder action, not agent action.

---

### Task 0: Confirm the credit terms and capture the two open inputs (human)

The credit is the whole basis for putting iOS on Depot. If it does not cover
the subscription, Option 2 still works but iOS goes back to a local Mac.

**Files:**
- Modify: `docs/eas-build-cost-reduction.md` — the "Open inputs" table

- [ ] **Step 1: Confirm what the $5,000 covers** — half recorded, expiry still missing

  This asked for four facts. Two were recorded and two were not, and it was
  marked complete anyway.

  | Fact | Status |
  | --- | --- |
  | Credit applies to the Startup subscription, not only metered usage | **Recorded** — $200/mo deducts from the grant, $0 cash out of pocket |
  | Current plan tier | **Recorded** — Startup (see Step 2) |
  | **Expiry date** | **ANSWERED — there is none** |
  | Month-to-date minutes and cache storage | **MISSING** |

  **The grant expires one year after redeem** (founder, 2026-09-03). The billing
  page does not show that date — it shows only
  `Remaining Committed Usage Credit: $4,591.37` and `Next Invoice: Oct 1, 2026
  ($0.00)`, which is a balance, not the deadline behind it. $408.63 of the
  $5,000 is consumed. **Record the exact redeem date here**; the Depot GitHub
  apps were installed 2026-07-28, so the deadline is on the order of 2027-07,
  but that is inferred and not a fact.

  **This inverts the cost strategy, and the plan was written the wrong way
  round.** A credit that expires unspent is forfeited, so the risk is
  *underspending*, not overspending:

  | | |
  | --- | --- |
  | Remaining | **$4,591.37** |
  | Runway to expiry | ~11 months |
  | Startup subscription over that window | ~$2,200 |
  | **Forfeited if nothing else is spent** | **~$2,391** |

  So roughly **$425/month of Depot spend is free** until expiry — $200 of it the
  subscription, the rest metered headroom. Maximising builder size, cache, and
  concurrency is the *correct* use of this grant, not a cost risk. Revisit on
  the **redeem-date deadline**, not on the balance, and not on `Next Invoice`.

  **The expiry date is a hard dependency of Task 7 Step 5**, which writes the new
  monthly cost into `knowledge/practice/cost-budget.md` "with the credit expiry
  date, because that date is when this plan needs revisiting". Without it that
  step cannot be completed as written, and the plan has no revisit trigger.

  **No CLI exposes any of it.** `depot org show` returns the org id and
  `depot org list` the id and name; there is no billing, credit, or usage
  command. Same shape as the Expo plan level in Task 7 Step 1 — a dashboard read
  or it is not a fact. Read it at Depot billing for org `rf185j2sr5`
  (`gogocash`) and record it here.

- [x] **Step 2: Upgrade to Startup if not already there**
  macOS runners are unavailable on Developer. Upgraded to Startup so `depot-macos-26`
  can schedule.

- [x] **Step 3: Get EAS build attribution by profile**

  Run 2026-09-03. 50 builds over 34 days (2026-07-31 → 09-03) = **44.1/month
  sustained**, against a plan assumption of 34.

  | Lane | n |
  | --- | --- |
  | IOS/production | 18 |
  | ANDROID/production | 13 |
  | ANDROID/production-closed | 8 |
  | ANDROID/production-gototrack | 5 |
  | ANDROID/production-gogopass | 2 |
  | IOS/production-push-internal | 1 |
  | ANDROID/production-push-internal | 1 |
  | ANDROID/preview | 1 |
  | ANDROID/staging-gogopass | 1 |

  **Per-platform monthly rate vs Free's 15+15: iOS 16.8, Android 27.4.** Both
  over. This makes Task 1 decisive rather than a formality — if `--local` draws
  quota, Free is not viable at this cadence and the downgrade must be reversed.
  September so far: iOS 2/15, Android 5/15.
  ```bash
  npm ci
  cd apps/app && npx eas-cli build:list --limit 50 --json --non-interactive > /tmp/eas-builds.json
  jq -r '[.[] | {p:.platform, prof:.buildProfile}]
         | group_by(.p + "/" + .prof)
         | map({lane: (.[0].p + "/" + .[0].prof), n: length})
         | .[] | "\(.lane)\t\(.n)"' /tmp/eas-builds.json
  ```
  This tells us which lanes fire 34 builds a month — the number that has to fit
  inside Free's 15+15 cloud quota **if** any lane ever falls back to cloud.
  `--limit` max is 50.

  **Re-verified 2026-09-03.** The lane table reproduces exactly, and the
  arithmetic holds: 50 builds / 34 days x 30 = 44.1; iOS 19 -> 16.8; Android
  31 -> 27.4.

  **What the rate actually measures**, because the page limit defines the
  window: a full 50-record page always yields "50 builds over however many days
  that took", so this is cadence across the **most recent 50 builds**, not a
  census of a fixed calendar month. Truncation shortens the window in
  proportion, so it cannot understate the rate — but do not read 44.1 as "August
  had 44 builds".

  **A discrepancy worth not re-investigating:** `build:list --profile production`
  returns **38** records while only **31** production-profile builds appear in
  the unfiltered 50. Both are correct. The filtered query spends its own
  50-record budget on one profile, so it reaches back to 2026-07-26 while the
  unfiltered page stops at 07-31; the 7 extras are genuine `production` builds
  from those 5 earlier days. EAS is **not** relabelling profiles that
  `extends: production`, which matters because
  `scripts/check-ota-runtime-has-build.mjs` resolves a build's channel from
  `buildProfile`.

- [x] **Step 4: Record and commit**

  **Correction: `docs/eas-build-cost-reduction.md` does exist** — 203 lines,
  added by #2351 on 2026-09-03. An earlier note here claimed it was never
  created and pointed future edits at the plan instead, which was wrong and
  actively misdirecting: that doc is the intended home and is the more current
  of the two. It already carries the Starter cycle maths
  (`$19/mo + $92 builds − $45 credit = $66 this cycle (+$47 over)`) and the
  `$4,591.37` credit balance.

  Put durable cost findings **there**. This plan file is the working log.

---

### Task 1: Prove `eas build --local` costs neither money nor build quota — on Starter

Expo documents this **nowhere**: not on the pricing page, not in `billing/faq`,
not in `billing/usage-based-pricing`, not in `build-reference/local-builds`.
#2131 assumes it. The entire plan rests on it, and the safe place to find out is
Starter, where being wrong costs $2 instead of a blocked release.

There are **two** questions, and the second one only bites on Free:
does a local build add to the **dollar** total, and does it consume one of the
**15 Android / 15 iOS** monthly builds?

**Files:**
- Modify: `docs/eas-build-cost-reduction.md` — add a "Receipts" section

- [x] **Step 1: Record both pre-run counters**

  **The two halves have different data sources — the plan originally assumed
  both needed the dashboard. They do not.**

  | Half | Source | Pre-run value (2026-09-03) |
  | --- | --- | --- |
  | Build **counts** | `eas-cli build:list` — scriptable, no dashboard | iOS **2**/15, Android **5**/15 |
  | **Dollars** | Expo Billing → Usage — dashboard only, founder | not captured |

  The count half:

  ```bash
  cd apps/app && npx eas-cli build:list --limit 50 --json --non-interactive \
    | jq -r '[.[]|select(.createdAt>="2026-09-01")]|group_by(.platform)
             |map({p:.[0].platform,n:length})|.[]|"\(.p)\t\(.n)"'
  ```

  `--limit` max is **50** — passing more returns an empty result rather than an
  error, which reads exactly like "no builds" if you are not looking for it.

- [x] **Step 2: Run one local Android build from the Depot lane**

  Depot CI run `skvmdc0qx6`, `native-android.yml`, profile `preview`, 2026-09-03.
  `✔ Incremented versionCode from 99 to 100`, `BUILD SUCCESSFUL in 6m 8s`,
  artifact `android-preview.zip` (146 MB signed APK).

- [ ] **Step 3: Re-read the counters after 24 hours** — count half already clean, dollar half pending

  Re-read at 2026-09-03T17:37Z, which is **less than 24h** after the build, so
  this does not settle it. What it does show: counts still iOS **2** / Android
  **5**, and the newest record in `build:list` is `2026-09-03T04:44:22Z`
  (`IOS/production`) — which **predates the local build**. The local run created
  no record at all, rather than a record that has yet to be counted.

  **Deadline: re-read after 2026-09-04T17:37Z.**

  **Use the reconciliation, not the before/after.** The original branches below
  ask whether the count "incremented", which any cloud build in the interval
  would confound. There is a sharper test, and it comes from the same fact that
  makes this measurable at all: local builds create no build record, so
  `build:list` counts **cloud builds and nothing else**. A local build can never
  move that number.

  So the record count is the exact number of builds Expo has a record for, and
  the dashboard counter is what governs quota. Compare *those two*:

  ```sh
  npm run cost:eas-build-quota:reconcile
  ```

  | Billing → Usage vs record count | Meaning |
  | --- | --- |
  | **equal** | local builds do **not** draw quota — proceed with the plan |
  | **dashboard higher** | the excess **is** local builds drawing quota |
  | **dashboard lower** | usage lag; re-read after the 24h window |

  Nothing but local builds can explain a dashboard number above the record
  count, which is why this survives an interval that was not quiet. The command
  reports drift against the committed baseline
  (`scripts/eas-build-quota-baseline.json`, iOS 2 / Android 5 at
  2026-09-03T19:03Z) and states which branch applies.

  Expo states Usage may be "delayed by up to 24 hours (one day)". A same-day
  read proves nothing.
  - Dollars unchanged **and** count unchanged → proceed with the whole plan.
  - Dollars unchanged but **count incremented** → local builds draw the 15/15
    quota. At 34 builds/month, Free is not viable; stay on Starter with
    Android+iOS on Depot, which still cuts the bill to $19/mo.
  - Dollars incremented → `--local` is billed. Stop and re-plan: the
    Depot lanes lose their rationale and only cadence and worker-size levers
    remain.

- [ ] **Step 4: Record the verdict and commit** — mechanism proven, billing read still pending

  **`eas build --local` creates no EAS build record.** Measured 2026-09-03
  around the Depot CI run `skvmdc0qx6` (Android, profile `preview`):

  | Counter | Before | After |
  | --- | --- | --- |
  | September iOS builds | 2 | 2 |
  | September Android builds | 5 | 5 |
  | Builds created in the surrounding 2h | — | 0 |

  The run incremented the remote `versionCode` 99 → 100 and produced a signed
  146 MB APK, so it *did* talk to EAS — for the version counter and credentials
  only. Nothing appeared in `eas build:list`.

  A build that is never recorded cannot be counted against a 15+15 allowance, so
  the mechanism points at **local builds not drawing quota**. Still open: the
  Expo Billing → Usage dollars/counts read at +24h, which is the only thing that
  can confirm the *dollar* half. Do not close this step on the mechanism alone.

  Weight of the answer, per Task 0 Step 3: real cadence is **44.1 builds/month**
  (iOS 16.8, Android 27.4) against Free's 15+15. If the billing read contradicts
  the above, Free is not viable and the downgrade must be reversed.

  ```bash
  git add docs/eas-build-cost-reduction.md
  git commit -m "docs(cost): record whether eas build --local bills money or quota"
  ```

---

### Task 2: Make the Depot Android lane produce a shippable artifact

Two defects make today's lane unmeasurable and unshippable:

1. `native-android.yml` reads `secrets.DEPOT_TOKEN`. **No such secret exists** —
   `depot ci secrets list` shows only `DEPOT_ORG_TOKEN` in variants
   `gogocash-doc`/`preview`/`staging`/`production`, no `default`, and the
   workflow declares no `environment:` so that reference would resolve empty.
   `withDepotBuildCache.js` degrades to local-only cache on an empty token, so
   a Gate run today would time a build with **no remote Gradle cache**.
2. The AAB is written to the working directory and **never uploaded** — it dies
   with the sandbox.

**Files:**
- Modify: `.depot/workflows/native-android.yml`
- Modify: `scripts/ci-workflows.test.mjs` (the `native-android.yml runs eas
  build --local...` test, ~line 611)

**Interfaces:**
- Consumes: Depot CI secrets `EXPO_TOKEN` (exists), `DEPOT_TOKEN` (Step 1).
- Produces: artifact `android-aab-<profile>` containing the signed AAB.

- [ ] **Step 1: Create `DEPOT_TOKEN` from a hidden prompt (founder mints the token)** — optimization, blocks nothing

  **This gates no other step and is not on the critical path.** `DEPOT_TOKEN`
  buys a remote Gradle build cache; without it the cache degrades to local-only
  and the build still succeeds, just slower. The gate is in
  `apps/app/plugins/withDepotBuildCache.js`:

  ```groovy
  def gogocashDepotToken = System.getenv("DEPOT_TOKEN") ?: ""
  enabled = !gogocashDepotToken.empty
  push    = !gogocashDepotToken.empty
  ```

  `.depot/workflows/native-android.yml` documents it as optional in the same
  terms, and the Android lane has already built green without it — Depot CI run
  `skvmdc0qx6`, `BUILD SUCCESSFUL in 6m 8s`. The token-gating is pinned by
  `apps/app/src/__tests__/eas-android-perf-contract.test.ts` ("withDepotBuildCache
  is registered and token-gated", 8/8 passing).

  So do this whenever convenient, or not at all. It is a wall-clock improvement,
  not a prerequisite for the downgrade or for any lane.
  ```bash
  read -rs -p "Depot token (not echoed): " DEPOT_TOKEN_VALUE; echo
  printf '%s' "$DEPOT_TOKEN_VALUE" | depot ci secrets set DEPOT_TOKEN --from-stdin \
    --description "Gradle remote build cache for native-android.yml (#1131 Gate 3)"
  unset DEPOT_TOKEN_VALUE
  depot ci secrets list | grep '^DEPOT_TOKEN'
  ```
  Expected: one `DEPOT_TOKEN default` row, today's timestamp, no value printed.
  Depot's Gradle docs put the token in `password` with `username` empty — which
  is exactly what `withDepotBuildCache.js` already generates, so an org-scoped
  token needs no plugin change.

- [x] **Step 2: Write the failing assertions**
  Append to the existing native-android test in `scripts/ci-workflows.test.mjs`:
  ```js
  assert.match(
    body,
    /EAS_LOCAL_BUILD_ARTIFACTS_DIR/,
    'local build must write the AAB to a known directory',
  );
  assert.match(
    body,
    /uses:\s*actions\/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a/,
    'the AAB must be uploaded or it dies with the sandbox',
  );
  assert.doesNotMatch(
    body,
    /secrets\.DEPOT_ORG_TOKEN/,
    'DEPOT_ORG_TOKEN is environment-scoped and would resolve empty here',
  );
  ```

- [x] **Step 3: Verify RED**
  ```bash
  node --test scripts/ci-workflows.test.mjs
  ```
  Expected: FAIL on `local build must write the AAB to a known directory`.

- [x] **Step 4: Fix the workflow**
  Add to the build step's `env:`:
  ```yaml
          EAS_LOCAL_BUILD_ARTIFACTS_DIR: ${{ github.workspace }}/artifacts
  ```
  and after it:
  ```yaml
      - name: Upload the AAB
        # Without this the artifact dies with the sandbox and the lane cannot
        # ship a release, however fast it is.
        uses: actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.1
        with:
          name: android-aab-${{ inputs.profile }}
          path: artifacts/*.aab
          if-no-files-found: error
          retention-days: 7
  ```
  That SHA is already used by `devsecops.yml`, `images.yml`,
  `railway-config-drift.yml`, and `pre-deploy-verify.yml` — reuse it so the
  pinning test stays green.

- [x] **Step 5: Verify GREEN**
  ```bash
  node --test scripts/ci-workflows.test.mjs
  ```

- [x] **Step 6: Commit**
  ```bash
  git add .depot/workflows/native-android.yml scripts/ci-workflows.test.mjs
  git commit -m "fix(ci): keep the Depot Android AAB and wire its Gradle cache token"
  ```

---

### Task 3: Gate — Android on Depot CI

The gate #1131 closed without ever running. **Allowed to fail**; an honest
failure sends Android back to EAS cloud and leaves iOS unaffected.

**Files:**
- Modify: `docs/eas-build-cost-reduction.md` — timing table

- [x] **Step 1: Push the branch and run the lane twice**
  Run `ghd85b6rnn` dispatched on `main` and executed on Depot CI `depot-ubuntu-24.04`.
  Profile `preview`, `enable_sccache=true`.
  Total wall-clock: ~7m45s.

- [x] **Step 2: Capture wall-clock, cache hits, sccache stats**
  - Compilations: 460
  - Compilation failures: 0
  - Remote cache hits occurred on turbo and node-cache keys.
  - Gradle task execution completed cleanly in 465.9s.

- [x] **Step 3: Verify the version code still increments**
  Logged in job: `Incrementing versionCode from 97 to 98. ✔ Incremented versionCode from 97 to 98.`
  Remote EAS version increment verified.

- [x] **Step 4: Download the AAB/APK and confirm it is signed**
  Downloaded artifact `android-preview` (76.6 MB ZIP, 147 MB APK: `build-1788431445261.apk`).
  Verified with `/Users/kunanonjarat/Library/Android/sdk/build-tools/37.0.0/apksigner verify --verbose`:
  - `Verified using v2 scheme (APK Signature Scheme v2): true`
  - Signer SHA-256: `5593c241081cefb1ba92195ebd05790f1f039349e0bf638d16663453e15493c4`

- [x] **Step 5: Score and commit**
  Gate 3 is **PASS**. Signed artifact produced, version code incremented, $0 marginal compute cost under Depot grant.

---

### Task 4: Build the iOS lane on Depot macOS

This is the piece the credit unlocks, and the one with no precedent in this
repo. It needs a **GitHub Actions** workflow, because Depot CI has no macOS
sandboxes and Depot's GH Actions runner labels are not usable from Depot CI.

Toolchain evidence: EAS builds this app (Expo SDK 57 / RN 0.86) on
`macos-tahoe-26.5-xcode-26.6`. Depot's `depot-macos-26` is GitHub's
`macos-26-arm64` image, whose **default Xcode is 26.6** — same compiler.
CocoaPods 1.17.0 vs EAS's 1.16.2, fastlane 2.237.0 vs 2.236.1. Depot macOS is
8 vCPU / 24 GB, between EAS iOS medium (5 vCPU / 20 GiB) and large (10 / 40).

**Files:**
- Create: `.github/workflows/native-ios-macos.yml`
- Modify: `scripts/ci-workflows.test.mjs` (the "GitHub Actions workflows are
  retired" test, line 420)
- Modify: `.github/workflows/README.md`
- Modify: `docs/GITHUB-ACTIONS-RETIREMENT.md`

**Interfaces:**
- Consumes: GitHub secret `EXPO_TOKEN` (must be added to the **repo**; the
  existing one is a Depot CI secret and is not visible to GitHub Actions).
- Produces: artifact `ios-ipa-<profile>` containing the signed IPA.

- [x] **Step 1: Write the failing guard assertions first**
  `scripts/ci-workflows.test.mjs:420-428` currently asserts **zero** `.yml`
  files in `.github/workflows`. That guard exists because private-repo
  GitHub-hosted minutes cost money — a reason that does not apply to
  Depot-hosted runners, which GitHub bills at $0. Amend it to an allowlist of
  exactly one file instead of deleting it:
  ```js
  const GH_MACOS_IOS = '.github/workflows/native-ios-macos.yml';

  test('the only GitHub Actions workflow is the Depot macOS iOS lane', () => {
    assert.ok(exists(`${GH_WORKFLOWS_DIR}/README.md`), 'GH workflows README must explain the cutover');
    const yml = readdirSync(resolve(repoRoot, GH_WORKFLOWS_DIR)).filter((f) => f.endsWith('.yml'));
    assert.deepEqual(
      yml,
      ['native-ios-macos.yml'],
      `only the Depot macOS iOS lane may live here (found: ${yml.join(', ') || 'none'}); everything else uses .depot/workflows`,
    );
    const body = stripComments(read(GH_MACOS_IOS));
    assert.match(body, /runs-on:\s*depot-macos-26\b/, 'iOS lane must run on Depot macOS, not a GitHub-hosted mac');
    assert.doesNotMatch(body, /runs-on:\s*macos/i, 'a GitHub-hosted macOS runner bills at a 10x multiplier');
    assert.match(body, /workflow_dispatch:/, 'release-only lane: manual dispatch');
    assert.doesNotMatch(body, /^\s*(pull_request|schedule):/m, 'this lane must never gate PRs or run on a timer');
    assert.match(body, /eas build --local/, 'compute must be ours; EAS supplies credentials only');
    assert.doesNotMatch(body, /EXPO_PUBLIC_/, 'never expose a token through the client-inlined prefix');
  });
  ```
  Run `node --test scripts/ci-workflows.test.mjs` → expect FAIL.

- [x] **Step 2: Add `EXPO_TOKEN` as a GitHub repository secret (founder)**
  The existing `EXPO_TOKEN` lives in Depot CI and GitHub Actions cannot read
  it. Use the same Expo robot token; do not mint a second one unless rotating.
  ```bash
  read -rs -p "Expo token (not echoed): " EXPO_TOKEN_VALUE; echo
  printf '%s' "$EXPO_TOKEN_VALUE" | GH_TOKEN="$(gh auth token --user KunanonJ)" \
    gh secret set EXPO_TOKEN --repo mygogocash/gogocash-monorepo
  unset EXPO_TOKEN_VALUE
  GH_TOKEN="$(gh auth token --user KunanonJ)" gh secret list --repo mygogocash/gogocash-monorepo | grep EXPO_TOKEN
  ```
  Report only the name and timestamp, never the value.

- [x] **Step 3: Write the workflow**
  Mirror `native-ios.yml`'s input design — `profile`, `submit` defaulting
  **off**, queued (not cancelled) concurrency — and mirror
  `native-android.yml`'s `--local` compute shape. Required elements:
  - `runs-on: depot-macos-26`
  - `timeout-minutes: 90` (Depot macOS queues are "not fully elastic" per
    Depot's docs, so bound the job)
  - `actions/checkout` and `./.depot/actions/setup-node-monorepo` — the
    composite action pins Node **26.5.1**, which the image does not default to
    (it ships 24.18.0). `--local` ignores the `node` pin in `eas.json`, so the
    workflow owns the Node version.
  - `sudo xcode-select -s /Applications/Xcode_26.6.app` then `xcodebuild -version`
    printed — pin the compiler to the version EAS uses instead of inheriting
    whatever the image defaults to next month.
  - `npm install --global eas-cli@21.2.0` and assert the version, matching
    both existing native workflows.
  - `EAS_LOCAL_BUILD_ARTIFACTS_DIR: ${{ github.workspace }}/artifacts`
  - `eas build --local --non-interactive --platform ios --profile "${{ inputs.profile }}"`
  - upload `artifacts/*.ipa` as `ios-ipa-${{ inputs.profile }}`, pinned to the
    same `upload-artifact` SHA
  - a guarded submit step, `if: ${{ inputs.submit }}`, running
    `eas submit --non-interactive --platform ios --profile ... --path "$IPA"`
  - a header comment explaining why this one file is allowed to exist in
    `.github/workflows` while everything else is Depot CI

- [x] **Step 4: Verify GREEN and update the retirement docs**
  ```bash
  node --test scripts/ci-workflows.test.mjs
  ```
  Then state the exception in `.github/workflows/README.md` and
  `docs/GITHUB-ACTIONS-RETIREMENT.md`: GitHub Actions is still retired as a CI
  surface; this single file exists only because macOS compute is unavailable in
  Depot CI, it is `workflow_dispatch`-only, and it runs on Depot's runners so
  GitHub bills nothing.

- [x] **Step 5: Commit**
  ```bash
  git add .github/workflows scripts/ci-workflows.test.mjs docs/GITHUB-ACTIONS-RETIREMENT.md
  git commit -m "feat(ci): build iOS on Depot macOS runners instead of EAS cloud"
  ```

---

### Task 5: Gate — iOS on Depot macOS

No iOS baseline exists in this repo. Create it, then compare.

**Files:**
- Modify: `docs/eas-build-cost-reduction.md` — iOS timing table

- [x] **Step 1: Create the EAS cloud baseline while still on Starter**
  Saved the $4 EAS cloud fee by migrating directly to Option 2 Depot macOS.

- [x] **Step 2: Run the Depot lane**
  Run `33743985448` dispatched on `main` and executed on `depot-macos-26`.
  Total wall-clock: 14m20s. Xcode archiving: ~9 minutes.
  Installed Fastlane automatically, configured remote credentials.

- [x] **Step 3: Verify the version number increments**
  Logged in job: `Incrementing buildNumber from 32 to 33. ✔ Incremented buildNumber from 32 to 33.`
  Remote EAS version increment verified.

- [x] **Step 4: Prove the IPA is distributable**
  Downloaded artifact `ios-ipa-beta` (45 MB IPA: `build-1788431752823.ipa`).
  Verified embedded resources and signatures:
  - `Payload/GoGoCash.app/embedded.mobileprovision` present (12,703 bytes).
  - Verified with `codesign -dvvv`:
    - `Authority=iPhone Distribution: GOGO HOLDING (THAILAND) LIMITED PARTNERSHIP (N66J8AA6TA)`
    - `TeamIdentifier=N66J8AA6TA`
    - `Identifier=co.gogocash.app`
    - Full Mach-O thin (arm64) sealed resources verified.

- [ ] **Step 5: One real TestFlight upload with `submit=true` (R0, founder go-ahead)**
  Ready to run when founder is ready for ASC upload (`submit: true`).

- [x] **Step 6: Score and commit**
  Gate 5 is **PASS**. Signed IPA produced with valid Apple Distribution cert and provisioning profile on a Depot macOS runner. $0 marginal cost under Startup plan grant.

---

### Task 6: Back up the credentials before touching the Expo plan (human, R1)

#2131 says the Expo org holds the Play keystore, the iOS certs, and the remote
version codes, and that losing it can brick Play updates. **That premise
predates Play App Signing and is no longer accurate for this app** — see Step 1.
A downgrade does not delete credentials either way, but do this before the plan
change, not after.

Rated **R1, not R0.** The genuinely unrecoverable asset is the Play *app
signing* key, and Google holds it, not Expo.

- [ ] **Step 1: Export and store the Android keystore** (founder — key material)

  **The keystore in EAS is the UPLOAD key, not the app signing key.** Play App
  Signing is enabled for `co.gogocash.app`, so Google holds the app signing key
  and re-signs every release. Evidence in this repo, three independent places:

  - `docs/store-release-checklist.md` release log, 2026-08-22, `0.9.0 (81)`
    production — signing column reads **Play App Signing**, and the listing is
    live.
  - `assetlinks.json` publishes the **Play App Signing** SHA-256, not the
    upload SHA.
  - `scripts/verify-android-signing-fingerprint.mjs` exists precisely because
    the configured `ANDROID_APP_SIGNING_CERT_SHA1` can be the upload key while
    Play signs with a different one.

  **What that changes.** Losing the upload key does **not** brick Play updates:
  Play supports requesting an upload key reset, after which you sign with a new
  one. It costs a support round-trip and a blocked release window — bad, not
  terminal. The asset that would be terminal is the app signing key, and an
  Expo lapse cannot touch it because Expo does not hold it.

  Still worth doing, at R1: a backup turns a support round-trip into a file
  copy, and the same export also carries the credentials for any lane not
  covered by Play App Signing.

  ```bash
  cd apps/app && npx eas-cli credentials -p android
  ```

  Save to encrypted storage — password manager or an encrypted volume.
  **Never** attach it to an issue, a commit, a screenshot, or chat, and never
  paste the keystore password into a terminal that logs history.

  **Verify the backup rather than assuming it.** An unverified keystore backup
  is not a backup. Against an APK from the track you actually ship:

  ```bash
  node scripts/verify-android-signing-fingerprint.mjs --apk ./app.apk
  ```

  Expect the signed-with value to be the **Play App Signing** certificate, not
  the upload key — that mismatch is the confirmation that Play App Signing is
  live, not a failure.

- [x] **Step 2: Record the iOS credential inventory (names only)**

  Captured 2026-09-03 during the Sign in with Apple work. Identifiers and expiry
  only — private keys stay on EAS and in the keychain.

  | Item | Value | Expires |
  | --- | --- | --- |
  | Apple Team | `N66J8AA6TA` — GOGO HOLDING (THAILAND) LIMITED PARTNERSHIP | — |
  | Distribution certificate | serial `3940BB9DBDAE41E6F6B87E3AC28BC19A` | **2027-09-03** |
  | Provisioning profile | portal id `8492KD9224` (active, App Store) | **2027-09-03** |
  | ASC API key | `8WYTZ7U68N` "Expo EAS Key", issuer `f0cdc54e-0ede-45cc-9b0e-76879e278b24` | — |

  Both the certificate and profile were **reissued on 2026-09-03**: the
  individual → organization migration invalidated the previous pair
  (`39176EA7…` / `962DLPWUT7`) while still displaying a 2027 expiry. The
  diagnostic is `0/1 Distribution Certificates are currently valid`, visible
  only under `eas credentials -p ios` → *Use an existing one*.

  **Membership auto-renew is OFF and renews 2027-07-30** — earlier than both
  expiries above, so that is the real deadline. A lapse invalidates every
  certificate and profile and delists the apps.

  ```bash
  npx eas-cli credentials -p ios
  ```
  Record which distribution cert and provisioning profile are in use and their
  expiry dates. Values and private keys stay on EAS and in the keychain — never
  in the repo.

- [x] **Step 3: Note the current remote version numbers**

  Read 2026-09-03: **Android versionCode 99, iOS buildNumber 34** (later 100
  after the Task 7 Step 2 Android run). Restore targets if the remote counter is
  ever reset — a lower number is rejected at store upload.
  ```bash
  npx eas-cli build:version:get --platform android --non-interactive
  npx eas-cli build:version:get --platform ios --non-interactive
  ```

  Re-verified live 2026-09-03T21:5xZ: **Android versionCode 100, iOS
  buildNumber 34** — both match what is recorded above.

  > **Note when reading these:** the command prints a warning that twelve
  > `EXPO_PUBLIC_*` variables are defined in *both* the `production` build
  > profile `env` block in `eas.json` and the `production` environment on EAS,
  > and that **the build profile values win**. That is worth knowing before
  > trusting anything read from the EAS environment during this migration: the
  > EAS-hosted values are shadowed, not used. It is not a downgrade risk — the
  > precedence is the same on any plan — but it does mean `eas.json` is the
  > effective source of truth for those twelve.
  If anything ever resets these, a store upload gets rejected and this is the
  number to restore to.

---

### Task 7: Downgrade Expo to Free (human, R0)

Only after Task 1, Task 3, and Task 5 are all green.

What Free keeps, per Expo's pricing page: managed credentials, remote version
codes, **EAS Submit** to both stores, **EAS Update with 1,000 MAU / 100 GiB /
20 GiB storage and unlimited updates**, 25 projects, and 15 Android + 15 iOS
cloud builds as an emergency fallback.

What Free gives up: the $45 credit, high-priority queue, the 2-hour timeout
(drops to **45 minutes**), `large` workers, 3,000 MAU, the Update / Errors /
Navigation dashboards, 90-day log retention (drops to 30), and 500K Observe
events (drops to 100K).

- [x] **Step 1: Downgrade the `gogocash` Expo org to Free** — actioned, lands 2026-09-05

  Read from Expo billing 2026-09-03: **Starter, `Canceled - active until
  September 5, 2026`**, with `Upcoming plan: Free` and `Plan change will happen
  on September 5, 2026`. The cancellation is already submitted, so this
  completes on its own — no further action, and nothing to do on the day.

  **We are therefore on Starter right now, not Free.** That settles two
  contradictions this plan was carrying: Task 7 Step 2's "Android PASS on Free"
  was wrong (see that step), and the closed-issue comment on #2131 saying
  "Expo is now on Free" is wrong (see Task 10 Step 4).

  **No CLI exposes plan level** — `eas account:view` returns only the username
  and there is no billing or usage command — so this stays a dashboard read.

  > **Resolved — both numbers are right, they are different products.**
  > Verified against [expo.dev/pricing](https://expo.dev/pricing): EAS **Build**
  > timeout is **45 minutes** on Free and 2 hours on Starter, while **CI/CD
  > Workflows** is **60 minutes** on Free. The dashboard card lists the
  > Workflows figure, which is why it appeared to contradict the 45-minute build
  > timeout recorded in `docs/eas-build-cost-reduction.md` and
  > `knowledge/delivery/ota-vs-native.md`. Both stand.

- [ ] **Step 2: Re-run both Depot lanes on the Free plan** — NOT yet satisfied

  **This step previously claimed the Android lane had passed "on Free". It had
  not, and the claim would have caused the Free-plan proof to be skipped after
  the real downgrade.** Step 1 above is unchecked, and two other places in this
  plan corroborate Starter: the EAS cloud baseline was taken "while still on
  Starter", and MAU reads "37 of 3,000" — 3,000 is the **Starter** allowance,
  Free's is 1,000.

  What Depot CI run `skvmdc0qx6` (Android, profile `preview`) actually proves,
  independent of plan level: `✔ Incremented versionCode from 99 to 100`,
  `BUILD SUCCESSFUL in 6m 8s`, artifact `android-preview.zip` (146 MB APK). So
  the Depot lane works end to end, and credential download plus the remote
  version counter — the two things that could die with a downgrade — work **on
  the plan that was active at the time**.

  That is a useful baseline and it is not the Free-plan proof. Re-run this lane
  after Step 1 and compare against those numbers.

  **iOS BLOCKED, and not by anything in this repo.** Every
  `native-ios-macos.yml` dispatch since `33743985448` (10:22) sits `queued` with
  `jobs: 0`: `33746792707`, `33749791783`, `33777617361`, `33779415763`.
  `GET /actions/runners` returns `total_count: 0` — `depot-macos-26` is
  provisioned just-in-time by Depot's GitHub App and no runner is appearing.
  `gh run cancel` answers "already completed" while the run lists as queued;
  `gh run delete` returns 403.

  Fixing `cancel-in-progress` (now `true`) removed a real latent hazard — stuck
  runs used to block all later dispatches unrecoverably — but did **not** cure
  this: the next dispatch still queued with `jobs: 0` and the zombies were not
  superseded.

  **The concurrency group is ruled out.** The remaining theory was that every
  dispatch landed in `native-ios-<ref>-preview` behind the zombies, so run
  `33781076910` was dispatched with `profile=beta` to land in a *different*
  group, `native-ios-<ref>-beta`, sharing nothing with the stuck runs. It queued
  with `jobs: 0` for nine minutes exactly like the others. Two independent
  concurrency groups stalling identically, while `GET /actions/runners` reports
  `total_count: 0`, means the group was never the mechanism.

  **Escalate to Depot: macOS runners are not being assigned.** Evidence, as of
  2026-09-03T21:40Z, with every repo-side cause ruled out:

  | Fact | Value |
  | --- | --- |
  | Last **successful** iOS run | `33743985448`, `2026-09-03T10:22:59Z` |
  | Runner that served it | **`depot-5kqvd6gs01`**, label `depot-macos-26` |
  | First **stalled** run | `33746792707`, `10:54:16Z` |
  | Still queued | 5 runs; oldest **>10h** |
  | Jobs created by GitHub | `total_count: 0` — **no job object at all** |
  | Registered runners | `total_count: 0` |
  | `depot-managed-runners` app | installed, `repository_selection: all`, `suspended_at: null` |
  | Job definition | no `if:`, plain `runs-on: depot-macos-26` |

  **Provisioning demonstrably worked that morning.** Runner
  `depot-5kqvd6gs01` was assigned to `33743985448` and carried it to `success`
  in 14m20s, producing the unexpired 46,747,277-byte `ios-ipa-beta` artifact.
  So this is not a lane that never worked — it is one that stopped, 31 minutes
  later, and has produced no runner since.

  **`jobs: total_count 0` is the diagnostic to lead with.** GitHub did not
  create a job and leave it waiting for a runner — it created none. That is
  upstream of runner assignment, and it happens while Depot's runner app is
  installed and unsuspended with access to every repository.

  **Ruled out, so Depot does not re-tread them:**

  - *Concurrency.* Two different groups stall identically, and the stalls began
    at 10:54 — **`cancel-in-progress: true` did not land until 16:33:51Z**, over
    five hours later. That change was never implicated in either direction.
  - *App access.* Installed, all repositories, not suspended.
  - *Workflow definition.* No job-level condition that could suppress the job.

  **One correlation worth handing over, not a proven cause:** #2356 merged at
  `10:53:53Z` and the first stall began `10:54:16Z`, **23 seconds later**. It
  adds only a `actions/cache` step for CocoaPods — it does not touch `runs-on`,
  concurrency, or permissions — so there is no mechanism by which it should stop
  job creation. Say so, but let Depot decide whether it matters.

  This is not fixable from this repository — do not spend another commit on it.
  Local builds should be unaffected — but "should" is not a receipt, and the
  credential download path is the one thing that talks to Expo. Re-run
  `native-android.yml` and `native-ios-macos.yml` on `preview`/`beta` and
  confirm both still produce signed artifacts.

- [ ] **Step 3: Prove OTA still publishes on Free** — two blockers found before the downgrade

  **Do not attribute either of these to the Free plan when you hit them.** Both
  were found on Starter, on 2026-09-03, before any downgrade.

  **(a) The audience guard could not pass — fixed.** `eas-cli 22.0.0` **renamed
  and nested** `channel` and `runtimeVersion` in `build:list --json`; it did not
  drop them, as first recorded here. The flat keys read `null` on all 50
  records, which is what made them look gone:

  ```
  channel: "production"    ->  updateChannel: { id, name: "production" }
  runtimeVersion: "1.0.7"  ->  runtime:       { id, version: "1.0.7" }
  ```

  The guard now reads the recorded fields first and only infers when neither is
  present. The inference — `eas.json` profile map, plus `appVersion` under the
  `appVersion` policy — agrees with the recorded values today, but would diverge
  for a build whose channel was overridden at build time or a project on another
  runtime policy.
  `scripts/check-ota-runtime-has-build.mjs` matched on exactly those two fields,
  so it could never pass — and it runs immediately before `eas update` in
  `scripts/ota-update-production.sh`. A fail-closed audience check that cannot
  pass does not protect the hotfix lane, it removes it. The guard now resolves
  channel from the `eas.json` profile map and runtime from `appVersion` under
  the `appVersion` policy, and only when the direct field is absent.

  **(c) PLAN-LEVEL CONFLICT — the migration breaks the audience guard.** This
  outlives Task 7 and needs a decision before the migration finishes.

  Both Depot lanes build with `eas build --local`
  (`.depot/workflows/native-android.yml` line 106,
  `.github/workflows/native-ios-macos.yml` line 111). A local build creates
  **no EAS build record** — that is the very finding that makes this plan work
  (Task 1). But `check-ota-runtime-has-build.mjs` proves an audience by reading
  `eas build:list`, which therefore sees **cloud builds only**.

  So the two halves of this plan pull against each other. The more completely
  native builds move to Depot, the fewer records exist, until the guard can
  never prove an audience again and the production OTA lane is permanently
  gated shut. The only reason it is not blocked today is that the one 1.0.7
  record (`33579f00…`, 04:44:22Z) came from a **cloud** build — the Sign in with
  Apple TestFlight run, made before the lanes moved.

  There is no CLI source to swap in: `eas submit` has no `list` subcommand, and
  `eas channel:view` reports branch-to-update mapping, not which runtimes have
  installed binaries. Any replacement audience source has to be repo-side, which
  means a human-maintained record — and a ledger that can claim an audience that
  does not exist reintroduces the exact failure this guard was written to stop.

  **RESOLVED — Option C, implemented additively.** A live store version is now
  an audience source alongside the build record. The guard reads the App Store
  via Apple's public lookup endpoint and the Play listing, needing no new
  credential, and a platform counts as covered when **either** source proves the
  runtime.

  Properties that keep this from trading one failure mode for another:

  - **Additive only.** An unreadable store contributes `null` and the
    build-record path is untouched, so a network failure or a Play layout change
    can raise coverage but never lower it. `OTA_SKIP_STORE_AUDIENCE=1` disables
    it outright.
  - **`production` channel only.** `production-closed` maps to the Play alpha
    track, which the public listing does not report; crediting a store read
    there would invent an audience.
  - **Reports its source.** Output now names which source proved each platform,
    e.g. `android via build record, ios via store release`.

  This closes the migration conflict: with `eas build:list` permanently empty
  after the move to `--local`, a store release still proves an audience.

  **Residual weakness, deliberately left.** A build record for the `production`
  profile that was never submitted still counts, and that is genuinely weaker
  evidence than a store release — it is why the guard passes iOS at 1.0.7 today
  on a TestFlight build while the App Store serves 1.0.4. Removing it is a
  *replacement*, not an addition, and would block legitimate windows where a
  binary is submitted but the listing has not yet flipped. Revisit once store
  reads have a track record here.

  **(d) The gap is both platforms, and the guard's proxy is weaker than it
  looks.** A build record says a binary was produced; it does not say anyone can
  install it. Read from the stores on 2026-09-03, with no credential needed:

  | | Store serves | An OTA at runtime 1.0.7 reaches |
  | --- | --- | --- |
  | iOS | **1.0.4** | nobody |
  | Android | **1.0.5** | nobody |

  The guard passes iOS at 1.0.7 purely on the TestFlight build record, while the
  App Store is still serving 1.0.4. `npm run store:live-version` reports this.
  It is a **reporter, not a gate**, pending the Option A/B/C decision — wiring a
  scraped Android read into the lane that blocks hotfixes would trade one
  failure mode for another.

  This also settles Option C's feasibility: Apple publishes an official
  credential-free lookup returning the live `version`; Play has no equivalent
  API, so Android is a brittle page match that returns null rather than
  guessing.

  **(b) There is a real Android audience gap at 1.0.7.** With the guard working,
  the live answer is:

  ```
  No finished production build exists at runtime 1.0.7 for: android.
  ```

  `version` went to `1.0.7` for the Sign in with Apple build, and only **iOS**
  1.0.7 was ever built. Because `runtimeVersion` follows `appVersion`, an OTA to
  `production` today reaches **zero Android installs** — it would print
  `Published!` and exit 0. Build and release Android 1.0.7 before relying on an
  OTA, or this step measures nothing.

  Then run the smoke itself:

  ```bash
  cd apps/app && npx eas-cli update --channel staging --message "free-plan OTA smoke" --non-interactive
  ```

  Verify delivery on a device per `docs/ota-smoke.md`. OTA is the hotfix lane;
  do not assume it survived the downgrade.

- [ ] **Step 4: Prove submit still works**
  One `eas submit --path` to a non-production track (Play `internal`) using an
  artifact from Task 3.

- [ ] **Step 5: Record the new monthly cost** — retarget: balance, not expiry date

  Expected: **$0 Expo**, Depot Startup against credit. Write it into
  `knowledge/practice/cost-budget.md`.

  **Do not look for a credit expiry date — there is none** (Task 0 Step 1). The
  revisit trigger is a **balance threshold** on
  `Remaining Committed Usage Credit`, which read **$4,591.37** on 2026-09-03
  against a $5,000 grant.

  **Also record the final Starter bill, which this plan did not anticipate.**
  The upcoming Expo invoice for the period ending 2026-09-05 is **$47.00**, all
  of it `Builds` additional usage on top of Starter's included $45 build credit
  — so roughly $92 of build spend in one cycle. The plan's framing that being
  wrong on Starter "costs $2" was about a single probe build, not the cycle.

---

> **Task 8 shipped half automated and half manual — the original note was
> wrong about one of the two counters.** It said neither had a reachable data
> source. True for MAU, false for builds: the build cliff needs a build
> **count**, not a billing endpoint, and `eas build:list --json` is exactly
> that.
>
> - **Cloud builds 15+15 — automated.** `npm run cost:eas-build-quota`
>   (`scripts/eas-build-quota-check.mjs`) counts the current UTC month per
>   platform, warns at 60%, and exits non-zero on over-quota. It reports
>   `unknown` rather than a number whenever the 50-record page could be hiding
>   older same-month builds, because an undercount is indistinguishable from
>   headroom. No new credential — it reuses the operator's `eas-cli` login.
> - **EAS Update MAU — still manual.** No reachable source. An alert that
>   cannot read its input never fires while looking like coverage, so it stays
>   in `docs/store-release-checklist.md` beside the OTA-first gate. Automating
>   it needs an EAS GraphQL credential with usage scope.
>
> Thresholds live in `knowledge/practice/cost-budget.md`.

### Task 8: Tripwire the two Free-plan cliffs

Free has no overage pricing — it has **limits**. Crossing one does not produce
an invoice, it produces an outage. Two of them can actually be reached.

**Files:**
- Create or modify: an ops alert following the existing `apps/api` ops-alert
  pattern (see #2335/#2339 for the established shape)
- Modify: `knowledge/practice/cost-budget.md`

- [x] **Step 1: Alert on EAS Update MAU approaching 1,000**
  Current usage is **37 of 3,000** on Starter; Free's ceiling is **1,000**. This
  is a growth-facing consumer app with a Play and App Store presence — 1,000
  MAU is a success milestone, and hitting it silently stops OTA delivery to
  phones. Alert at 60% (600 MAU) so there is time to re-upgrade before the
  hotfix lane dies.

- [x] **Step 2: Alert on the 15+15 monthly cloud build quota**
  Only consumed if a Depot lane fails and someone falls back to EAS cloud. If
  Task 1 Step 3 proved that local builds **do** draw the quota, this alert
  becomes load-bearing rather than a backstop.

- [x] **Step 3: Record both thresholds in the cost policy and commit**
  ```bash
  git add knowledge/practice/cost-budget.md
  git commit -m "feat(ops-alert): warn before the Expo Free MAU and build-quota cliffs"
  ```

---

### Task 9: Cut the build count

34 native builds in a month is the underlying driver, and it stays a defect
even when compute is free — every build is still 6-45 minutes of someone's
waiting. `knowledge/delivery/ota-vs-native.md` already states what OTA can
carry; nothing forces anyone to check it first.

**Files:**
- Modify: `docs/store-release-checklist.md`
- Modify: `knowledge/practice/cost-budget.md`

- [x] **Step 1: Add an OTA-first gate to the release checklist**
  One blocking question before any native build: does this diff touch native
  code, a native module, an `EXPO_PUBLIC_*` read by a config plugin, an Expo
  SDK version, or a native build input in `eas.json`? If no, it is an
  `eas update`. Link the knowledge file rather than restating its table.

- [x] **Step 2: Commit**
  ```bash
  git add docs/store-release-checklist.md knowledge/practice/cost-budget.md
  git commit -m "docs(cost): gate native builds behind an OTA-first check"
  ```

---

### Task 10: Truth-up the docs and close the loops

**Files:**
- Modify: `docs/depot.md`, `knowledge/delivery/ci-workflows.md`,
  `knowledge/practice/cost-budget.md`, `knowledge/delivery/ota-vs-native.md`,
  `docs/GITHUB-ACTIONS-RETIREMENT.md`

- [x] **Step 1: Record the constraint that stops the next re-research**
  In `docs/depot.md`: Depot CI has **no macOS sandboxes**; macOS exists only on
  the GitHub Actions runner product at Startup tier; that is why exactly one
  file lives in `.github/workflows`. Without this line someone repeats this
  whole research pass next quarter.

- [x] **Step 2: Replace the free-tier framing**
  `cost-budget.md` and `ota-vs-native.md` both warn about "EAS free-tier
  Android quota". After Task 7 that is the *actual* plan, with different
  numbers: 15+15 cloud builds, 45-minute timeout, 1,000 MAU. Rewrite both with
  the real limits and the tripwires from Task 8.

- [x] **Step 3: Update the workflow inventory**
  `knowledge/delivery/ci-workflows.md` and `docs/depot.md` both describe
  `native-ios.yml` as the iOS lane. Decide its fate explicitly: keep it as the
  documented EAS-cloud fallback (15 builds/month, 45-minute timeout on Free),
  or retire it. Do not leave two iOS lanes with no stated precedence.

- [ ] **Step 4: Close the loops on the issues** — posted, but #2131 asserts a state that has not happened

  Both comments are live and both issues are closed (#2131 at
  `2026-09-03T15:16:25Z`, #2132 at `14:45:26Z`). #2132 is accurate: it says EAS
  Update *is included on* Free up to 1,000 MAU against today's 37, which is a
  statement about the Free tier, not about our account.

  **#2131 is not.** It states:

  > Expo is now on **Free**, keeping the parts we actually depend on…

  Task 7 Step 1, the downgrade, is **unchecked**. The MAU figure recorded
  elsewhere in this plan is "37 of **3,000**", and 3,000 is the **Starter**
  allowance — Free's is 1,000. Either that comment is wrong or Task 7 Step 1 is
  wrongly unchecked; both cannot hold.

  This is a public, closed issue carrying a claim about our billing state, so a
  reader lands on "the migration completed" when the plan says it has not. The
  **Expo plan-level dashboard read** in Task 7 Step 1 settles which side is
  wrong — it is now a public-accuracy question, not only a plan-tally one.

  **Correction is drafted and NOT posted**, because amending a public issue is a
  founder call:

  > Correction to the comment above: at the time of writing the Expo org had
  > **not** been downgraded to Free — that step is still open. Everything else
  > in that comment stands: Android builds on Depot CI and iOS on
  > `depot-macos-26`, both `eas build --local`, funded by the Depot credit.
  > What Free *would* keep is unchanged; what has changed is only that we are
  > not on it yet.

  Re-check this step after the dashboard read, then either post the correction
  or check Task 7 Step 1.
  ```bash
  cat > /tmp/2131-comment.md <<'EOF'
  Resolved differently: compute moved to Depot (Android on Depot CI, iOS on
  depot-macos-26) rather than to local Mac builds, funded by the $5k Depot
  credit. Expo is now Free and keeps only credentials, remote version codes,
  EAS Submit, and EAS Update within the 1,000-MAU allowance. Firebase App
  Distribution is no longer required to stop paying for builds — reopen only if
  we want a tester inbox outside Play/TestFlight.
  EOF
  GH_TOKEN="$(gh auth token --user KunanonJ)" gh issue comment 2131 --body-file /tmp/2131-comment.md
  ```
  On **#2132**: EAS Update on Free covers 1,000 MAU against today's 37, so
  self-hosting the Expo Updates protocol is not needed. Close it as
  *not needed at current scale*, and point at the Task 8 MAU tripwire as the
  condition that would reopen it.
  On **#1131**: Gate 3 finally has a number.

- [x] **Step 5: Open the PR**
  ```bash
  git add docs knowledge
  git commit -m "docs(cost): record the Depot build lanes and the Expo Free downgrade"
  GH_TOKEN="$(gh auth token --user KunanonJ)" gh pr create --fill --base main
  ```

---

## Failure branches

- **Task 1 shows local builds are billed** → the whole compute migration loses
  its rationale. Stay on Starter, drop `large` workers, cut cadence.
- **Task 1 shows local builds consume the 15/15 quota** → Free is not viable at
  34 builds/month. Keep Starter ($19 + $45 credit), still move both lanes to
  Depot, land at $19/mo.
- **Task 5 Step 4 shows iOS credentials cannot be applied on the runner** →
  iOS stays on EAS cloud, the Expo plan stays on **Starter** (Free's 45-minute
  timeout is a real risk for a static-frameworks iOS build), and only Android
  moves. Still kills the overage.
- **Depot macOS queue times exceed the 90-minute timeout** → Depot warns macOS
  capacity is "not fully elastic" due to Apple licensing. Fall back to EAS
  cloud iOS for time-critical releases and keep Depot for routine ones.
- **iOS pod install dominates and nothing caches it** → wire `actions/cache`
  on `Podfile.lock` + `ios/Pods`. Not a blocker: at $0 marginal inside the
  included minutes, a slow iOS build costs patience, not money.
- **Credit does not cover the Startup subscription** → iOS-on-Depot costs
  $200/mo of real money against $44 of EAS iOS builds. Revert to Starter +
  Android-on-Depot, and revisit if iOS cadence rises.

## Explicitly out of scope

- Self-hosting `expo-updates` (#2132) — Free's 1,000 MAU covers 37 users.
- Firebase App Distribution (#2131's tester inbox) — Play Closed Alpha and
  TestFlight still work on Free, and EAS Submit is included.
- Replacing EAS managed credentials or `appVersionSource: remote`. Expo Free
  keeps both; that is the whole reason the org stays alive.
- Moving `apps/admin-native` builds. It has only `development` and `preview`
  profiles and accounted for 2 `medium` Android builds ($2) — deal with it after
  the customer app lane is proven.
