---
type: Index
title: Testing
description: The E2E harness, the advisory preview Playwright lane, the manual local stack, mutation testing on changed files, and the dormant CodeQL setup.
tags: [audience:internal, testing]
timestamp: 2026-10-22T00:00:00Z
---

# Testing

How to run this system against itself.

CI runs on native Depot CI — see [ci-workflows](../delivery/ci-workflows.md).
The PR gate (`ci.yml`) is deliberately lean: typecheck, lint and unit tests,
with no Mongo E2E, no `expo export` and no browser. The git hooks stay
load-bearing — see [deploy-lanes](../delivery/deploy-lanes.md).

## Browser E2E

| Where | What runs | Gate? |
| --- | --- | --- |
| Your machine, `npm run e2e` | The containerised harness: API, admin and the customer-app `backend-*` and WebKit checkout Playwright projects against a seeded local stack (not design-parity, not the screenshot checks below). See [e2e-harness](./e2e-harness.md). | No |
| Depot, `.depot/workflows/e2e-preview.yml` | The customer-app specs reviewed as safe against shared data (`public-routes`, `auth-routes`, `nonfunctional`, `visual-screens`) on Chromium and WebKit, against `https://preview.gogocash.co` nightly (03:30 UTC) and on demand; a preview push no longer starts it (#6122). | **Advisory only**: nothing reads it |

The preview lane's only triggers are `schedule` and `workflow_dispatch`
(#6122), so it never waits for a deploy or a release marker: a run tests
whatever preview serves when it starts and names that commit in its summary. It
refuses to start unless the served `env-manifest.json` names the preview API,
frontend and `APP_ENV`. Specs that mock the API with fake sessions
or refuse non-loopback origins (wallet layout and pagination, shortcut rail,
WebKit checkout) and the quarantined design-parity suite run only locally. A
spec reaches preview only by being added to `PREVIEW_SAFE_SPECS`, which the
workflow contract (`scripts/ci-workflows.test.mjs`) pins and screens for
checkout, withdraw-submit, affiliate-link and OTP-send actions.

⚠️ **The customer JWT specs skip on preview by default.** They run only when
Depot secrets `E2E_PREVIEW_CUSTOMER_USER_ID` and `E2E_PREVIEW_CUSTOMER_TOKEN`
hold a dedicated preview test account. A customer access JWT expires after one
day (`generateToken` in `apps/api/src/auth/auth.service.ts`), so a stored token
goes stale within a day; a durable setup needs a token-minting step, which is
an open decision. With the token set the run disables tracing, because traces
record request headers.

## Customer web screenshot checks

`apps/app/e2e/visual-screens.spec.ts` (#3358) compares four logged-out pages
(home, one brand's page, sign-in, FAQs) with committed pictures, on a desktop
(Chromium, 2048×1005) and a phone (WebKit, iPhone 12). It has its own
Playwright projects, `visual-desktop` and `visual-mobile`; the `backend-*`
projects skip it, so the local harness never runs it (its dev server has no
`env-manifest.json`). It runs in the preview lane above and through
`visual-screens.sh` below; the pull request checks never build the app for it.
The lane runs it only when preview serves the run's own commit: the baselines
are that commit's, so a nightly run on `main` skips it, and says so in the run
summary, whenever preview still serves an older commit (preview moves only on
a promote).
Do not run the `visual-*` projects straight on a Mac: the renders differ from
the Linux baselines, and Playwright writes `-darwin.png` files next to them.

The deployed bundle is real; everything else is held still by the spec:

- **Data.** Every call to the build's API (named by the served
  `env-manifest.json`) gets fixed fixtures or a 503. No call reaches the preview
  API. Images get one grey placeholder; analytics and ads are refused.
- **Page policy.** Preview enforces the `Content-Security-Policy` in
  `nginx.conf.template` (`location /`), and `visual-screens.sh` serves the same
  policy, with the local API wherever the preview API is allowed. The browser
  refuses an image from a host `img-src` does not list before any request is
  made, so the spec never gets to answer it. The fixture logos therefore live
  on the build's API, and the contract refuses any other host in the spec.
- **Fonts.** The Google Fonts stylesheet is answered with the
  `@expo-google-fonts` files pinned in `package-lock.json`, and React Native
  Web's system stack (`-apple-system … Arial`, which Thai text uses in the new
  design) with Anuphan. Without that, each Linux host picks its own installed
  font and the pictures change with the runner image.
- **Motion and visitor.** Reduced motion, CSS animations off, Thai, Bangkok
  time, light theme, analytics cookies already declined.
- **Tolerance.** Per-pixel threshold 0.03 and 0.1% of the screen, the same
  options on every call. Playwright's default threshold (0.2) passes `#00CC99`
  for `#00AA80`. What still passes: a pixel whose grey moves by less than 8 of
  255 (at 0.05, a muted-text step from `#7F7F7F` to `#8C8C8C` passed all eight
  pictures; at 0.03 it fails the desktop brand page and FAQs, about 3,200
  pixels each, and still passes the other six), and any change on fewer pixels
  than the budget (about 2,000 on the desktop, 260 on the phone).

Baselines are the `-linux.png` files in `visual-screens.spec.ts-snapshots/`,
one per page and project. `scripts/ci-workflows.test.mjs` pins the committed
set and the options above, and refuses whatever turns a changed picture into a
pass: `--update-snapshots`, `--ignore-snapshots`, a test filter (`--grep`,
`--shard`, `--test-list` and the like) or `--config` in the lane, a flag or a
pre/post hook on the app's `test:e2e` script, screenshot settings in
`playwright.config.ts`, a per-call override or a change to `SCREENSHOT`, a
caught comparison, and a skipped, `.only` or expected-to-fail test. It also
refuses any network call from the spec other than the `env-manifest.json` read.

**Architecture.** The committed baselines are linux/arm64 renders (Docker on an
Apple-silicon Mac runs the image native to the host); the preview lane renders
on x86_64 Depot runners. Playwright keys baselines by platform, not CPU. The
lane compared the two for the first time on 12 and 13 Nov 2026 (33 passed, 1
failed, 18 skipped each night): all four desktop pictures and three of the four
phone ones matched on x86_64, so the architecture is not the difference. The
local renders use preview's page policy, so a difference there is not a blocked
image. If it fails every page with small scattered differences and nothing
visible in the diff images, that is the architecture, not a design change.
Then record the architecture in the snapshot names (`snapshotPathTemplate` on
the `visual-*` projects) and commit the lane's `-actual.png` files as the
x86_64 baselines.

**Lane result, 12 and 13 Nov 2026.** The one failure, `VIS-01 home` on the phone
(946 pixels, byte-identical `-actual.png` on all six tries), was neither a late
image nor the architecture: the baseline was stale. It shows the Thai heading
"ร้านโปรดของฉัน", which #6023 renamed to "แบรนด์โปรดของฉัน" on 10 Nov, a day
before the baseline was committed (#5667). Read the diff image before choosing
a cause, and render baselines from a tree that contains current `main`.

**After an intended design change**, refresh them in the same PR:

```bash
# Needs Docker. Exports the web bundle with the preview build's flags (API on a
# dead loopback port), then runs the spec in the Playwright Linux image that
# matches package-lock.json.
apps/app/scripts/visual-screens.sh check    # compare
apps/app/scripts/visual-screens.sh update   # rewrite the pictures that changed
```

Merge `origin/main` first, so the pictures show main's copy, then review the
new pictures before committing them. When the preview lane goes red
on this spec, its `e2e-preview-report-<sha>` artifact holds the expected,
actual and diff images. An `-actual.png` from there is also a valid baseline,
because the lane compares only when preview serves that run's commit.

## Concepts

- [e2e-harness](./e2e-harness.md) — the containerised cross-app suite
- [local-stack](./local-stack.md) — running the four apps by hand
- [codeql](./codeql.md) — dormant since the Actions retirement, kept for restore
- [mutation](./mutation.md) — `npm run mutation:changed`: StrykerJS on the API files a branch changed, and how to read a surviving mutant
