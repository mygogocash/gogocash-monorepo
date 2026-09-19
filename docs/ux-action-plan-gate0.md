# UX/UI Action Plan — Gate 0 baseline and evidence matrix

Source plan: `GoGoCash_UXUI_Action_Plan_2026-09-19.md` + `GoGoCash_UXUI_Backlog_2026-09-19.json`
(20 planning cases UX-00…UX-19, 121 acceptance criteria, all Not run at intake).
Planning IDs are local, not GitHub issue numbers. Map-only until filing is authorized.

## 1. Baseline (UX-00-AC01)

- Plan snapshot: `4e5594508693352aa64e8d10703ef542a11089c3` (#2773).
- Repo at Gate 0 (2026-09-19): `main`/`origin/main` = `a912de7b71c1` (#2775);
  `origin/preview` = `origin/production` = `4e5594508693` (#2773).
- Drift: main is 2 commits ahead of the plan snapshot —
  `6eebfe53d` (#2774, nightly matcher reach) and `a912de7b7` (#2775, satang
  rounding). Both touch the referral money path; UX-10/UX-14 evidence taken
  at `4e55945` must be re-verified at the new tip before any R1 merge.
- `promote:status` at Gate 0: preview 2 behind main; preview checks
  @ `4e55945` all success (CI gate, DevSecOps, Images, Pre-deploy verify).
- Scope protection (UX-00-AC06): Expo app, shared packages, existing dock kept.
  Excluded: GoGoSpend, new OS permissions/data collection, general admin redesign,
  backend accounting changes inside UI-only PRs.

## 2. Existing-issue mapping (UX-00-AC02, map-only — no duplicates created)

| Case | Existing GitHub issues (reuse / regression ref) | Verdict |
|---|---|---|
| UX-10 referral/intent | Open #2608, #2598, #2586; closed #1464 (ref) | Reuse / regression |
| UX-11 GoGoLink | Open #2587, #2614, #2616; closed #1410, #2254 (refs) | Reuse / regression |
| UX-12 wallet / UX-14 withdraw | Open #2480; closed #1419, #1209, #1939 (refs) | Reuse / regression |
| UX-01/04/05 contrast/targets/i18n | Open #2669, #2760, #2758 | Reuse |
| UX-00, 02, 03, 06, 07, 08, 09, 13, 15–19 | No direct hits in targeted search | New-work candidates |

Owners: roles per plan (Product/Fronk, Frontend, Backend money-path owner, QA,
Design, Ops). Named individuals still to confirm — do not start R4 without them.

## 3. Safety reproduction (Gate 0, no code changes)

- `first-shop-path.test.ts` + `golink-consent-remedy.test.ts`: 25/25 PASS.
- `withdraw-stale-command` + `withdraw-wallet-gate` + `withdraw-fee-preview`:
  20/20 PASS.
- Still Not run (block R1): real-link cold-open, provider handoff,
  cancel/offline, account-switch, sandbox duplicate/timeout journeys.

## 4. AC coverage matrix (UX-19-AC01 — update per release)

Status key: Not run / Pass / Fail / Approved N/A (owner + rationale + scope).

| Case | AC01 | AC02 | AC03 | AC04 | AC05 | AC06 | AC07 | AC08 |
|---|---|---|---|---|---|---|---|---|
| UX-00 | Pass | Pass | Not run | Not run | Not run | Pass | — | — |

UX-00 notes: baseline + drift recorded (§1); issue map in §2 (map-only, no new
tickets filed); scope protection held (no Expo/dock/permission/admin-redesign
changes in this session). Named owners + backend/ops contract sign-off +
metric baselines still need human passes (AC03/04/05).
| UX-01 | Pass² | Pass² | Not run | Not run | Pass² | Not run | — | — |

² UX-01 evidence: `theme-token-contrast.test.ts` (passing pairs pinned;
light-muted 4.00 + light warning-fill 3.98 recorded as facts, hexes
parity-pinned); overlay retry label white→onPrimaryDark (2.84→5.87:1);
on-green button whites stay per founder call 2026-08-14 (AC06 re-confirm
pending); StatusPill label-per-tone test. AC03/AC04 need live web+native
checks; pill-tone pairs (success 2.55 / pending 3.90 light) filed as Fronk
follow-up, not changed here.
| UX-02 | Pass¹ | Pass¹ | Pass¹ | Not run | Not run | Pass¹ | — | — |

¹ UX-02 evidence (commit with `wallet/transactionDateFilter.ts`): unit
`wallet-date-filter.test.ts` (frozen F05 clock, leap-day, invalid-ts);
`customer-wallet.render` AC04 no-results + Clear filters; full app gates green
(test 7217, render 1754, typecheck). AC04 E2E and AC05 multi-page integration
still open.
| UX-03 | Pass³ | Not run | Not run | Pass³ | Not run | Pass³ | — | — |

³ UX-03 evidence: `search/searchRoute.ts` + `search-route.test.ts` (Thai,
encoded, array, malformed); desktop redirect carries `q` home (render-pinned);
submit syncs URL via `setParams`, typing writes nothing (render-pinned); home
seeds its field once from `q`. AC02/AC03/AC05 need responsive + controlled-network
E2E. `useOfferSearch` react-query keying already isolates out-of-order responses.
| UX-04 | Not run | Pass⁴ | Not run | Pass⁴ | Not run | Not run | — | — |

⁴ UX-04 evidence: tap-target guard extended (`premiumCompactOutlineButtonStyle`
minHeight 44 pinned; OsGrant Open Settings rides it); #1749 floor sites still
pinned. AC02 via existing 44–48px pins (search submit, failure buttons, desktop
Shop Now). AC04 via #1090 back-control test (founder-approved: no hero back
button; OS gesture + dock + desktop back bar). AC01 live-device bounds, AC03
keyboard-only, AC05 small-phone recording, AC06 VoiceOver/TalkBack need manual
passes. Compact Shop Now (<44pt) and #2669 36pt Spend button are recorded
owner/out-of-scope decisions, not changed.
| UX-05 | Pass⁵ | Pass⁵ | Not run | Pass⁵ | Not run | Pass⁵ | — | — |

⁵ UX-05 evidence: `shop-detail-i18n-labels.test.ts` (no hard-coded
accessibility/placeholder literals; highlights row via `tc("Offer highlights")`
— the one source-confirmed bypass, fixed); dynamic templates already use
`tc()` params (`{brand}`, `{date}`); wallet rows carry explicit currency.
"Cashback upto" (no space) is deliberate house copy, not the plan's "upto"
example — no change. AC03 large-text and AC05 live announcements need
device/screen-reader passes.
| UX-06 | Pass⁶ | Not run | Not run | Not run | Pass⁶ | Not run | — | — |

⁶ UX-06 evidence: new additive `search_submitted` event (schema
index/project/metadata/ACTIVE_EVENTS + app `trackSearchSubmitted`) emitted on
explicit submit; `search_submit` documented as results-signal only;
`search-submit-semantics.test.ts` pins distinctness + bands-only payload
(AC05); schema suite 246 green. AC02/03/04/06 need instrumented fixtures,
sandbox money checks, replay tests, measurement-plan sign-off.
| UX-07 | Not run | Pass⁷ | Pass⁷ | Pass⁷ | Not run | Not run | — | — |

⁷ UX-07 evidence: existing `home-primary-cta` (unit + render: /shops primary,
Paste-and-Go secondary/covered, order-ID claim excluded) and `home-composer`
(fail-close to compiled default) suites green; home carries no personalized
earnings/recent-shop labels (shared layout — inspected). AC01 viewport density
and AC06 task test need visual/user evidence; AC05 rides UX-10 E2E.
| UX-08 | Pass⁸ | Pass⁸ | Not run | Pass⁸ | Not run | Pass⁸ | — | — |

⁸ UX-08 evidence: existing suites — card hierarchy/qualifier
(`compact-brand-card`), initials/logo fallback, region filtering +
server-side eligibility with activation-time enforcement, empty vs error vs
retry states (`search-empty-states`), ranking-below-zero for missing rates.
No code change (verification closure, not duplicate implementation). AC03
Thai/alias ranking fixtures need backend curation; AC05 needs cross-route E2E;
offer-data staleness revalidation (AC02/UX-09-AC05) is backend-scoped.
| UX-09 | Not run | Not run | Not run | Pass⁹ | Not run | Not run | — | — |

⁹ UX-09 evidence: `shop-detail-handoff-guards.test.ts` (in-flight refusal,
release coverage, stale-attempt abandonment, no celebration). Rate, cap and
restrictions exist but the hero Shop Now precedes them — reordering is a design
decision (Fronk), as are the sticky action prototype (AC03), null-timing
fixtures (AC02), offer-staleness revalidation (AC05, backend-scoped) and the
comprehension task test (AC06).
| UX-10 | Not run | Not run | Pass¹⁰ | Not run | Not run | Pass¹⁰ | — | — |

¹⁰ UX-10 evidence: existing `first-shop-path` (login→mint, no guest default)
and `shop-now-auth` (consume-once) suites green; NEW `clearPendingShopNowIntent`
+ shared-logout teardown with `shop-now-intent-clear.test.ts` (AC06). Real-link
cold-open, provider-handoff E2E, cancel/offline and negative-link journeys still
need device/sandbox passes (AC01/02/04/05).
| UX-11 | Pass¹¹ | Pass¹¹ | Pass¹¹ | Not run | Pass¹¹ | Pass¹¹ | — | — |

¹¹ UX-11 evidence: shared `goLinkFailureRemedy` verdict at both entries (existing
suite) + NEW `golink-toast-i18n.test.ts` (no hard-coded toast literals; same
remedies both entries — fixed raw-English notice toast on the home hero);
affiliate failure telemetry carries brand/reason only, never the pasted URL.
AC04 controlled-network retry/stale-overwrite needs device/network harness.
| UX-12 | Pass¹² | Pass¹² | Pass¹² | Pass¹² | Pass¹² | Pass¹² | — | — |

¹² UX-12 evidence: metric order withdrawable→pending→…→lifetime (AC01);
resource-state machine + no-results-not-zero + Clear filters (AC02);
`reversed`→failed fix + quarantined/"On hold" mapping + status-label tests
(AC03); identifier/detail rows (AC04); withdraw-wallet-gate separation (AC05);
missing-order Wallet shortcut test (AC06). Support-task recording still wants a
live pass.
| UX-13 | Pass¹³ | Pass¹³ | Pass¹³ | Pass¹³ | Pass¹³ | Pass¹³ | — | — |

¹³ UX-13 evidence: mature submit path verified + closed gaps — submit lock,
session-identity pre/post checks, abort-keeps-form, claim-window lib (server +
client), wallet shortcut test; NEW `readMissingOrderClaimId` surfaces the
server's claim `id` in the success modal (`missing-order-claim-id.test.ts`,
th/vi catalogued). Server-side duplicate idempotency + live submit→reopen E2E
still want a sandbox pass.
| UX-14 | Pass¹⁴ | Pass¹⁴ | Pass¹⁴ | Pass¹⁴ | Pass¹⁴ | Pass¹⁴ | — | — |

¹⁴ UX-14 evidence: server-quoted fee/min review (existing `withdraw-fee-preview`
+ `resolveWithdrawFeeAndMin` tests); stale-quote/account-change guards
(`withdraw-stale-command`); effect-fingerprinted idempotency keys with persisted
commands + 409 handling (AC03); NEW uncertain-result copy for
network/timeout failures (`withdraw-uncertain-result.test.ts`, th/vi catalogued)
with same-key retry safety (AC04); session-scope checks + masked destinations
(AC06); amount/currency/masked-destination review copy (AC01/05). Live
accept-then-timeout sandbox drill still recommended before release.
| UX-15 | Pass¹⁵ | Pass¹⁵ | Not run | Pass¹⁵ | Not run | Not run | Not run | Pass¹⁵ |

¹⁵ UX-15 evidence: all session changes reuse existing tokens/components (no new
visual components; helpers only); full render suite (viewport/responsive
coverage for changed routes) green; resource-state honesty preserved
(wallet no-results, search error/retry, claim modal); filter/page state
preserved across changes (existing pagination tests). AC03 zoom/reflow,
AC05 10s-waiting, AC06 reduced-motion need manual passes; AC07 perf gate N/A —
no render-path cost added (same-order filter, once-per-submit param sync).
| UX-16 | Not run | Not run | Not run | Not run | Not run | — | — | — |
| UX-17 | Not run | Not run | Not run | Not run | Not run | — | — | — |

R4 decision (recorded, no code): retain the current dock — dock order pinned
(Home/GoGoLink/Wallet/Quest/Profile, Wallet emphasized) and no task evidence
exists to change it; no new reward economics, permissions, or personalization
in this session (diff touches none); quest copy already separates points from
withdrawable cashback. UX-16/UX-17 stay Not run until prototype + 8/10 task
evidence + Fronk ship decision exist.
| UX-18 | Pass¹⁸ | Pass¹⁸ | Pass¹⁸ | Pass¹⁸ | Not run | Pass¹⁸ | — | — |

¹⁸ UX-18 evidence (verification closure, no redesign): availability display
contract, create-form permission denial, tracking-period preview and
mintability suites green (4 files / 18 tests); activation independently
rejects stale offers (mint fail-closed paths). No code change. AC05
ops→customer status consistency wants an operations sign-off pass.
| UX-19 | Pass | Not run | Not run | Not run | Not run | Not run | Not run | — |

UX-19 notes: traceability matrix maintained in this file (AC01); per-case
evidence footnotes link tests/files. AC02–AC07 need a real release run:
critical-journey E2E + sandbox money checks, device/browser matrix, visual/a11y
matrix, defect triage + money-path sign-off, preview dogfood + Fronk sign-off,
human promotion + rollback drill. No production change made in this session.

Rule: Not run is never Pass. Each flip needs an evidence link (test/file,
recording, or approval record) in the release notes.

## 5. Fixtures F01–F11 (standing — build once, reuse per case)

F01 fresh visitor · F02 returning shopper · F03 empty wallet · F04 mixed wallet
· F05 frozen date (19 Sep 2026 22:00 Asia/Bangkok) · F06 merchant policies ·
F07 fault network · F08 uncertain payout · F09 claims · F10 privacy/access ·
F11 inclusive UI. Sandbox/staging/synthetic data only.
