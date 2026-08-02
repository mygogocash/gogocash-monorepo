# PRD — Android production closed-track dogfood (milestones)

**Status:** Draft for backlog  
**Date:** 2026-07-30  
**Parent epics:** GH [#1124](https://github.com/mygogocash/gogocash-monorepo/issues/1124) · Linear [GGC-199](https://linear.app/gogocash/issue/GGC-199)  
**Primary delivery:** GH [#1156](https://github.com/mygogocash/gogocash-monorepo/issues/1156) · Linear [GGC-201](https://linear.app/gogocash/issue/GGC-201)  
**Invite path:** GH [#1157](https://github.com/mygogocash/gogocash-monorepo/issues/1157) · Linear [GGC-202](https://linear.app/gogocash/issue/GGC-202)

---

## 1. Overview

### 1.1 Purpose

Ship a **production-backed** Android binary on Play **closed testing** (custom track **GoGoCash Alpha**), invite the 22-tester cohort, and run the **14-day / ≥12 testers** clock required for personal Play production access — without mixing OTA channels with normal production.

### 1.2 Problem

- Store launch is blocked on human console steps (Firebase files, Play track, ASC).
- Agent cannot Approve bot-authored PRs or drive EAS without `EXPO_TOKEN` on a fresh Cloud Agent boot.
- Invite send API is live, but must not fire until a real Play opt-in URL exists.

### 1.3 Goals

| Goal | Success metric |
| --- | --- |
| Closed-track AAB live on **GoGoCash Alpha** | Exact EAS build ID submitted; Play shows Thailand + testers |
| Cohort invited | ≥12 opted-in within 48h of invite send |
| Money-path safe | Withdrawals requestable; settlements admin-gated / closed-test posture |
| 14-day clock started | Day-1 date recorded; daily ≥12 continuous |

### 1.4 Non-goals (this PRD)

- Public Play production listing unlock (follows clock).
- iOS App Store / TestFlight (separate milestone family).
- Fixing Involve upstream 5xx (ops credential — tracked via observability PR #1221).
- Committing production `google-services` into git (EAS secrets only).

---

## 2. Users & owners

| Role | Responsibility |
| --- | --- |
| Founder | Approve bot PRs; Firebase/EAS secrets; Play Console; `EXPO_TOKEN` on Cloud env; ASC later |
| Agent / CTO | Promote lanes; submit when token present; dry-run + send invites; evidence PRs; parity checklist assist |
| Testers (22) | Opt in via Play link; exercise auth, wallet, withdraw request (no settlement expectation) |

---

## 3. Constraints & contracts

- **Git tip:** promote from aligned `main` / `preview` / `production` after release-readiness (CI gate + DevSecOps + admin approval / admin-author).
- **EAS profile:** `production-closed` → environment `production` → OTA channel `production-closed`.
- **Submit track:** `GoGoCash Alpha` (not system `alpha`) — PR [#1223](https://github.com/mygogocash/gogocash-monorepo/pull/1223).
- **API:** `https://api.gogocash.co`; GoGoTrack / GoGoPass off in store profiles.
- **Invite:** `POST /admin/closed-beta/invite` with `dryRun` first; cohort PII only on GH #1156.
- **Agent limits:** no GitHub Issue write (403); no PR Approve as `cursor[bot]`; `EXPO_TOKEN` injects only on new agent boot.

Canonical runbooks: [production-closed-android-rollout.md](./production-closed-android-rollout.md), [PLAYSTORE_LAUNCH.md](./PLAYSTORE_LAUNCH.md), [closed-beta-invite-email.md](./closed-beta-invite-email.md), [store-release-checklist.md](./store-release-checklist.md).

---

## 4. Milestones

### M0 — Unblock promote (tip `88e91f78`)

**Outcome:** `main` = `preview` = `production` includes #1220–#1223 (password reset, mint tracking, Alpha track, withdraw false-zero fix).

| AC | Owner |
| --- | --- |
| Admin **Approve** on merged [#1222](https://github.com/mygogocash/gogocash-monorepo/pull/1222) | Founder |
| `npm run promote:check` PASS | Agent |
| Preview soak + production push + smoke + evidence PR | Agent |

**Blocked by:** Founder Approve (agent cannot).

---

### M1 — Agent EAS capability

**Outcome:** Cloud Agent can run `eas whoami` / `eas build` / `eas submit` non-interactively.

| AC | Owner |
| --- | --- |
| `EXPO_TOKEN` set on Cursor Cloud env `gogocash` | Founder |
| New agent boot sees token (`eas whoami` works) | Founder + Agent |
| Never paste token into chat / git | Both |

---

### M2 — L0-01 verify + Alpha submit

**Outcome:** Production Firebase files confirmed on EAS; existing AAB on **GoGoCash Alpha**.

| AC | Owner |
| --- | --- |
| `eas env:list --environment production` shows `GOOGLE_SERVICES_JSON`, plist, fingerprints | Founder / Agent+token |
| Re-submit build `faa27928-bd48-4ba6-8a71-7512dd89a340` (or newer closed build) with `--id` — no `--latest` | Founder / Agent+token |
| Play Console shows release on **GoGoCash Alpha** targeting Thailand | Founder |

**Depends on:** M0 (track string on production tip), M1 optional if founder submits locally.

---

### M3 — Opt-in URL + cohort invite

**Outcome:** ≥12 testers have the Play opt-in link; invite emails sent via admin API.

| AC | Owner |
| --- | --- |
| Closed-track opt-in URL copied (not committed) | Founder |
| `POST /admin/closed-beta/invite` `dryRun:true` receipt | Agent |
| Live send to cohort (emails from GH #1156 only) | Agent + Founder ack |
| Evidence note without PII | Agent |

**Depends on:** M2.

---

### M4 — Closed-test money posture + parity

**Outcome:** Cohort can request withdraw; settlements contained; 10-row parity checklist green.

| AC | Owner |
| --- | --- |
| Railway prod API: `PRODUCTION_CLOSED_TEST_MODE=true`, withdrawals/requests on, **settlements off** | Founder |
| Probe: request path OK; settlement blocked | Agent / Founder |
| Parity checklist (auth OTP on `gogocash-7518f`, wallet, deeplink, consent, withdraw request) | Founder device + Agent assist |

**Depends on:** M2–M3 (real binary + opted-in devices).

---

### M5 — 14-day tester clock

**Outcome:** Continuous ≥12 opted-in testers for 14 days; Day-1 recorded on checklist.

| AC | Owner |
| --- | --- |
| Day-1 date + daily headcount proof | Founder |
| Ledger row in `store-release-checklist.md` | Agent (docs PR) |

**Depends on:** M3.

---

### M6 — Follow-ons (not Alpha dogfood blockers)

| Item | Owner |
| --- | --- |
| Play App Signing SHA-256 → `assetlinks.json` | Founder + Agent |
| iOS ASC credentials + `eas build --profile production` | Founder |
| Console paste kits (Data safety / App Privacy) | Founder |
| Involve production deeplink credential ops (#1215 root cause) | Founder / ops |

---

## 5. Functional requirements (dogfood)

- **FR-1** Binary MUST use EAS `production` env and hit `api.gogocash.co`.
- **FR-2** Submit MUST target track **GoGoCash Alpha**.
- **FR-3** Invite send MUST support dry-run and https-only Play URL.
- **FR-4** Closed-test MUST keep settlement disabled until founder opens it.
- **FR-5** Every promote / build / submit MUST leave a correlation tip + evidence path under `evidence/`.

---

## 6. Risks

| Risk | Mitigation |
| --- | --- |
| Bot PR blocks promote | Founder Approve; prefer admin-authored merges for tip |
| Token not on running agent | New Cloud Agent after secret add |
| Wrong Play track | Locked by #1223 + readiness test |
| Invite before opt-in URL | Policy: refuse send without URL |
| Live money accidents | Settlements off; admin-gated payouts |

---

## 7. Backlog mapping

| Milestone | Linear | GitHub |
| --- | --- | --- |
| PRD epic | [GGC-206](https://linear.app/gogocash/issue/GGC-206) under GGC-199 | Agent **cannot** create GH issues (`403` for `cursor[bot]`). Mirror manually or via Linear↔GH sync. |
| M0 Promote unblock | [GGC-207](https://linear.app/gogocash/issue/GGC-207) | — |
| M1 EXPO_TOKEN | [GGC-208](https://linear.app/gogocash/issue/GGC-208) | — |
| M2 Alpha submit | [GGC-210](https://linear.app/gogocash/issue/GGC-210) | — |
| M3 Invites | [GGC-212](https://linear.app/gogocash/issue/GGC-212) | — |
| M4 Parity / withdraw posture | [GGC-213](https://linear.app/gogocash/issue/GGC-213) | — |
| M5 14-day clock | [GGC-211](https://linear.app/gogocash/issue/GGC-211) | — |
| M6 Follow-ons | [GGC-209](https://linear.app/gogocash/issue/GGC-209) | — |

Update [store-release-checklist.md](./store-release-checklist.md) human-gate rows as each milestone closes.
