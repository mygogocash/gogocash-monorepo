# Local tester-army/e2e pilot

Scratch, **local-only** experiment of [tester-army/e2e](https://github.com/tester-army/e2e) (Apache-2.0, pre-1.0). It is **not** a workspace of this monorepo, **not** wired into Depot CI, and **does not** use `@e2e-dev/github`.

Kunanon merges later. Do not mark a PR ready from this folder.

## What this covers

Existing Playwright customer e2e (`apps/app/e2e/auth-routes.spec.ts`) already asserts these pages **load**. These three tests drive the **next P1 interaction** that has no Playwright coverage:

| Test | Route | Why it is new |
| --- | --- | --- |
| Save seeded brand | `/favorite` → `/shops` | Load-only CUS-05 exists; saving a heart does not |
| Open seeded quest | `/quest` | Load-only CUS-09 exists; opening E2E Quest / the shop task does not |
| Open Add Methods | `/method` → `/method/create` | Load-only CUS-07 exists; reaching the PromptPay form does not |

Not in this slice: `/referral` (copy/share already in `design-parity.spec.ts`) and `/missing-orders` submit (evidence upload is required; the API path is already in `e2e/cross-system/e2e-08-missing-conversions.spec.ts`). Use `e2e explore` for those.

## Preconditions

From the **repo root**, not this folder:

```bash
npm run e2e:up
npm run e2e:seed
npm run e2e:stack
```

Customer web is `http://localhost:8081`. Seed lands in repo-root `.e2e/seed.json` (gitignored). This pilot reads **only** `userId` and `customerToken`. Admin / viewer / editor JWTs in that file are ignored. No Cloudflare Access tokens.

Then in this folder:

```bash
cp .env.example .env
# put a spend-capped key in E2E_MODEL_API_KEY (never commit .env)
npm ci --ignore-scripts
npm run check:pins
npm run install:browser
npm test
```

`npm ci --ignore-scripts` is required so this folder does not run package lifecycle scripts (there is no `postinstall` here). Exact pins are checked by `npm run check:pins`, not an install hook.

This folder has **no** `.npmrc`. Installs inherit the repo-root 7-day `min-release-age` (and `legacy-peer-deps`). Do not add a local override.

`E2E_TELEMETRY_DISABLED=1` is set in every npm script and at the top of `e2e.config.ts`.

## Screenshots go to OpenAI (opt-in, local-only)

When `E2E_MODEL_API_KEY` is set, each `agent.act`, `agent.assert`, and `e2e explore` step sends a **screenshot** (plus a redacted accessibility tree) of the current **local** customer-web page to **OpenAI** through `@ai-sdk/openai`. That is third-party processing of whatever is on screen.

This is **opt-in**: leave `E2E_MODEL_API_KEY` empty and the suite never calls OpenAI. Locator-only collection still loads; `agent.act` / `e2e explore` fail with `MODEL_UNAVAILABLE` or `MODEL_PROVIDER_FAILED`.

This is **local-only**: `e2e.config.ts` refuses any `E2E_APP_URL` that is not `http://localhost`, `127.0.0.1`, or `::1`. There is no CI workflow. Do not point `app.url` at staging or production. Do not run this against live members.

## Model key

| Variable | Role |
| --- | --- |
| `E2E_MODEL_API_KEY` | OpenAI-compatible secret. **Separate spend-capped key**, not a production or Railway credential. |
| `E2E_MODEL_ID` | Optional. Default `gpt-4o-mini`. |

The config passes that key into `@ai-sdk/openai` only. It never reads `OPENAI_API_KEY` so a leftover shell key cannot spend against this suite.

## What else is sent to OpenAI

On each modeled step, e2e also sends:

- The step instruction and this project's `agents.default.context` (product vocabulary, **no tokens**).
- Tool results (clicks, fills) from that step.

e2e masks configured `secrets` and credential passwords. This pilot injects the customer JWT through `browser.addInitScript` so the model is not asked to type it. Still treat screenshots as possibly showing masked account digits (`****7890` style) from the seeded Kasikorn method.

Not sent:

- Admin JWTs, Cloudflare Access client secrets, Railway/PlanetScale/Mongo URIs
- Repo files other than what appears on screen
- TesterArmy telemetry (disabled)

OpenAI requests from this SDK use `store: false` by default. The provider still bills the key.

Replay cache (`.e2e/` locally, gitignored): a later commit that **tracks** a recording must be reviewed as code, because it encodes UI actions.

## `e2e` package publisher

Unscoped `e2e@0.17.0` is the tester-army SDK (`packages/e2e` in [tester-army/e2e](https://github.com/tester-army/e2e)). npm maintainers are `okwasniewski` and `szymonrybczak` (tester.army). `0.17.0` was published 2026-10-04 with GitHub Actions trusted publisher and SLSA provenance. There is no `@e2e-dev/e2e` on the registry; the companion package is `@e2e-dev/web@0.12.0`. Kept as-is.

## `e2e explore` recipe

Stack already up. From this folder:

```bash
export E2E_TELEMETRY_DISABLED=1
# spend-capped key already in .env
npm run explore -- --session customer --max-steps 8 --timeout 10m \
  --reporter list,markdown \
  'Explore customer-web missing-orders and referral as the seeded member. Do not submit a claim, do not withdraw, do not open /admin. Report functional issues only.'
```

`--session customer` runs `tests/*.e2e.ts` setup (`seeded customer jwt`) and restores that session. Replay cache is off for explore. Findings land in `.e2e/report.json` (`run.explore`) and `.e2e/summary.md`.

Repeat with a tighter goal when hunting one surface, for example favorites search or payout-method validation copy.

## How to measure the pilot

Run the same three tests three times against an unchanged local stack. Record:

| Signal | Where | Pass bar for this scratch |
| --- | --- | --- |
| Bugs found | Unique `issue` findings from `e2e explore` + assertion failures that reproduce under Playwright | Count distinct, human-confirmed defects. Ignore cosmetic `warning`. |
| Flakiness | Same test, 3 consecutive `npm test` | Fail if any test is not 3/3 without `--no-cache` on run 1 and with cache on 2–3 |
| Cost per run | Provider dashboard for `E2E_MODEL_API_KEY` plus `.e2e/report.json` step durations / model-call counts | Compare first uncached run vs cached replay. Cache hits should drop model spend toward zero until the UI changes. |

Suggested log line (no secrets):

```text
date, git_sha, cached, tests_pass, explore_issues, provider_usd, wall_clock_s
```

Stop the experiment if a run spends more than the key's cap, or if it cannot finish without admin/production credentials.

## Isolation rules

- Exact versions in `package.json` (enforced by `npm run check:pins`, not a postinstall hook). Own `package-lock.json`.
- Root `workspaces` do not include this folder.
- No GitHub reporter, no `.github/workflows` / `.depot/workflows` job for this suite.
- Do not point `app.url` at staging or production.
- Do not edit issues #3311, #3312, #3313, G1 #3309, or migration epic slices from this pilot.
