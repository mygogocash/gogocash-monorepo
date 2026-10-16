# PostHog Feedback Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix every finding from the 2026-10-16 PostHog feedback review, in priority order: permission-screen clarity (P0), survey reach/timing/PII (P1), and error-board hygiene + non-TH expectations (P2).

**Architecture:** All client changes are JS/TS in `apps/app` (OTA-safe, no native modules). Survey targeting changes happen in the PostHog dashboard (project `214303`) and take effect immediately; code changes only add the arming events those targets listen to. Copy follows the existing consent pattern: English keys in a copy module, `tc()` reverse lookup, TH/VI overlays landed in the same edit.

**Tech Stack:** Expo/React Native (`@gogocash/mobile`), Vitest (unit `vitest.config.ts`, render `vitest.render.config.ts`), PostHog Surveys + Error Tracking (MCP tools `plugin-posthog-posthog`), analytics-schema package (`packages/analytics-schema`).

## Global Constraints

- Read `knowledge/compliance/system-consent.md` before touching permission copy: JIT primer + Open Settings is the locked Phase 0 pattern; never mix PDPA-banner copy with OS-permission copy; native never says "cookies".
- Read `.claude/skills/gogocash-i18n-thai/SKILL.md` before any user-facing copy change. English source string first, TH/VI overlays (`apps/app/src/messages/mobile-overlay.{en,th,vi}.json`) in the same commit.
- Event names live in `packages/analytics-schema` (see header of `apps/app/src/gototrack/telemetry.ts`). New events are added there first; `apps/app/src/gototrack/telemetry.ts` is the only emitter call sites import.
- Telemetry must never crash a user flow and must never carry secrets/PII (`apps/app/src/observability/client.ts` redaction contract).
- No new native modules, no permission changes (Gate 1 territory, `knowledge/compliance/system-consent.md` "Never requested" list).
- Tests are run the canonical way: `npm test -w @gogocash/mobile -- --run <file>`, `npm run test:render -w @gogocash/mobile -- --run <file>`, `npm run typecheck -w @gogocash/mobile`. Never bare `npx vitest`.
- Baseline evidence (2026-10-16, PostHog project 214303): survey shown 215 / dismissed 168 (78.1%) / responded 36 (16.7%); ease avg 3.94/5, detractors (1–2★) 7/36 (19%); blocker Q2 n=15 with "Permission screens felt unclear" = 5 (tied #1); open-text Q3 n=4 including one phone number.

---

### Task 1 (P2-quick-win, do first — no release needed): Error-board hygiene in PostHog

**Files:**
- No repo files. PostHog ops via MCP (`plugin-posthog-posthog`) on project `214303`.
- Evidence to re-check first: `query-error-tracking-issues-list` with `dateRange.date_from = "-30d"`, `status = "active"`.

**Interfaces:**
- Consumes: issue IDs from the review — popup-cancel issue `01a039a7-b848-7b83-aded-755d16d62196`, stale ApiError issue `01a02cf3-8266-7691-9b2b-fc21b872acf3`. Re-resolve by name at execution time; IDs may have been re-fingerprinted.
- Produces: an Error Tracking board whose only active issues are real defects. Task 6 makes the code stop feeding the popup-cancel issue.

- [ ] **Step 1: Suppress the user-cancelled auth issue**

Use `error-tracking-issues-partial-update` (or a suppression rule via `error-tracking-suppression-rules-create`) on the `[auth/popup-closed-by-user]` issue so future occurrences do not reopen it. Rationale recorded in the issue note: user cancelling `signInWithPhoneNumber` is a handled user action, not a defect; code-side stop lands in Task 6.

- [ ] **Step 2: Resolve the stale ApiError issue**

Use `error-tracking-issues-partial-update` to set the "Missing token on legal/session poll" issue to resolved. Its own description states the client already skips Error Tracking for unauthorized/session classes; last seen 2026-10-02.

- [ ] **Step 3: Verify the board**

Re-run `query-error-tracking-issues-list` (`status = "active"`, `-30d`).
Expected: 0 active issues (or only issues created after this cleanup, which get triaged normally).

- [ ] **Step 4: Note it in the PR description of Task 6**

No commit for this task. Record both issue IDs and the actions taken in the Task 6 PR body so the ops change is auditable alongside the code change.

---

### Task 2 (P0): Permission primer clarity — checklist before Open Settings

**Files:**
- Modify: `apps/app/src/gototrack/GoGoTrackUsageAccessBanner.tsx` (hub banner: title + one-liner + button today, lines 67–85)
- Modify: `apps/app/src/gototrack/GoGoTrackPermissionGrantSection.tsx` (`/gototrack/permissions` grant section; `AppState` return-refresh already wired at lines 81–89)
- Modify: `apps/app/src/consent/systemConsentCopy.ts` (add a `SYSTEM_CONSENT_GOTOTRACK_COPY` block; export it from `SYSTEM_CONSENT_COPY` and `listSystemConsentCustomerStrings()`)
- Modify: `apps/app/src/design/webDesignParity.ts` (`webGoGoTrackPermissionsPage` — the permissions-page copy/items source both surfaces read)
- Modify: `apps/app/src/messages/mobile-overlay.en.json`, `mobile-overlay.th.json`, `mobile-overlay.vi.json` (overlays for every new English key)
- Test: `apps/app/src/__tests__/gototrack-permissions.render.test.tsx` (extend), `apps/app/src/consent/systemConsentCopy.test.ts` (extend), `apps/app/src/consent/osGrantChecklist.test.ts` (only if checklist rows change — they should not)

**Interfaces:**
- Consumes: existing `useGoGoTrack` state (`state.supported`, `state.permissionGranted`, `refreshPermission`, `requestPermission`), `tc()` from `@mobile/i18n/useCopy`, `trackGoGoTrackOpenSettings` / `trackGoGoTrackPermissionDenied` from `apps/app/src/gototrack/telemetry.ts`.
- Produces: primer UI that renders the same 3-step checklist on both surfaces from one copy block, so a later copy fix cannot drift between hub and permissions page.

Primer copy (English keys — exact strings to add; TH/VI overlays translated in the same edit):

```ts
export const SYSTEM_CONSENT_GOTOTRACK_COPY = {
  primerTitle: "Turn on Usage Access",
  primerBody:
    "GoGoTrack spots when you open a supported shop so cashback can follow your order. It only sees which shop app opened — never messages, passwords, or what you tap inside the shop.",
  step1: "Tap Open Usage Access settings below",
  step2: "Find GoGoCash in the list and choose it",
  step3: "Turn on Allow usage access, then come back here — we check automatically",
  deniedTitle: "Usage Access is still off",
  deniedBody:
    "Cashback detection stays off until Usage Access is on. Check the three steps above — the switch is inside GoGoCash's row in the Android list.",
} as const;
```

- [ ] **Step 1: Write the failing copy-contract test**

In `apps/app/src/consent/systemConsentCopy.test.ts`, assert `SYSTEM_CONSENT_GOTOTRACK_COPY` exists, every value is a non-empty string, and `listSystemConsentCustomerStrings()` includes all six new strings. Follow the existing push/media assertions in that file.

Run: `npm test -w @gogocash/mobile -- --run src/consent/systemConsentCopy.test.ts`
Expected: FAIL — `SYSTEM_CONSENT_GOTOTRACK_COPY` is not exported.

- [ ] **Step 2: Add the copy block**

Add the block above to `apps/app/src/consent/systemConsentCopy.ts`, wire it into `SYSTEM_CONSENT_COPY` and `listSystemConsentCustomerStrings()`. Add TH/VI translations for all six strings to the overlay JSONs (i18n skill rules: source English is the `tc()` key; do not invent keys in overlays that are not in the EN source).

Run the Step 1 command. Expected: PASS.

- [ ] **Step 3: Write the failing render test**

In `apps/app/src/__tests__/gototrack-permissions.render.test.tsx`, add a case: with permission not granted, the grant section renders all three steps (`step1`–`step3`) and the privacy line from `primerBody` before the settings button; after a simulated granted state, none of them render. Mirror the existing granted/denied fixtures in that file.

Run: `npm run test:render -w @gogocash/mobile -- --run src/__tests__/gototrack-permissions.render.test.tsx`
Expected: FAIL — steps not rendered.

- [ ] **Step 4: Render the checklist on both surfaces**

In `GoGoTrackPermissionGrantSection.tsx`, render title/body/steps above the existing settings CTA (reuse `MotionPressable` + themed styles already in the file). In `GoGoTrackUsageAccessBanner.tsx`, replace the single body line with `primerBody` plus the three steps in compact form (same copy constants — no second wording). Keep `testID`s stable: `gototrack-usage-access-banner`, `gototrack-usage-access-settings-button`.

Run the Step 3 command. Expected: PASS.

- [ ] **Step 5: Typecheck + full GoGoTrack test slice**

Run: `npm run typecheck -w @gogocash/mobile`
Run: `npm test -w @gogocash/mobile -- --run src/__tests__/gototrack-permissions.render.test.tsx src/__tests__/gototrack-session.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/app/src/consent/systemConsentCopy.ts apps/app/src/consent/systemConsentCopy.test.ts apps/app/src/gototrack/GoGoTrackUsageAccessBanner.tsx apps/app/src/gototrack/GoGoTrackPermissionGrantSection.tsx apps/app/src/design/webDesignParity.ts apps/app/src/messages/mobile-overlay.en.json apps/app/src/messages/mobile-overlay.th.json apps/app/src/messages/mobile-overlay.vi.json apps/app/src/__tests__/gototrack-permissions.render.test.tsx
git commit -m "feat(app): clarify GoGoTrack Usage Access primer with 3-step checklist"
```

**Success metric (measure 30 days / 30 new survey responses after release):** "Permission screens felt unclear" share of Q2 answers < 20% (baseline 33%); `gototrack_permission_denied` per `gototrack_permission_requested` trending down in PostHog.

---

### Task 3 (P1): Delay the post-activation survey until the next session

**Files:**
- Modify: `apps/app/src/gototrack/telemetry.ts` (`trackGoGoTrackActivationCompleted`, lines 136–158 — currently arms the popover immediately via the activation event)
- Modify: `apps/app/src/analytics/presentGoGoTrackPostActivationSurvey.native.ts` (still a no-op presenter; arming stays event-driven)
- Create: `apps/app/src/analytics/goGoTrackSurveyPending.ts` (pure pending-flag logic, no native imports — unit-testable in node)
- Modify: the analytics session/startup path that first captures after consent (find it with `rg "capture\(|identify\(" apps/app/src/analytics/createPostHogClient.native.ts` and the app root that calls it; hook the pending-check there)
- Modify: `packages/analytics-schema` (add the `gototrack_post_activation_survey_ready` event name + payload type, following the `activationDetailProperties` pattern in the same package)
- Test: `apps/app/src/analytics/goGoTrackSurveyPending.test.ts` (create), extend `apps/app/src/analytics/surveys.test.ts` only if web stub behaviour changes (it should not)
- Dashboard: PostHog survey `019fa665-c63f-0000-a955-e012699b581c` targeting (MCP `survey-update`)

**Interfaces:**
- Consumes: `trackClientEvent` from `@mobile/analytics/bus`; an existing key-value storage helper already used by `apps/app/src/analytics/surveys.ts` (`localStorage` on web — for native use the AsyncStorage wrapper that `surveys.ts`'s storage seam or `src/lib` already provides; find it, do not add a dependency).
- Produces: event `gototrack_post_activation_survey_ready` with `{ merchant_id, activation_event_id, delay_hours }`, captured at most once per activation, only on a session that starts ≥ 12h after `gototrack_activation_completed`. The dashboard retarget (Step 5) depends on this exact event name.

Pending-flag logic (pure module):

```ts
export const GOTOTRACK_SURVEY_PENDING_KEY = "gototrack_survey_pending_v1";
export const GOTOTRACK_SURVEY_MIN_DELAY_MS = 12 * 60 * 60 * 1000;

export type GoGoTrackSurveyPending = {
  merchantId: string;
  activationEventId: string;
  completedAt: number;
};

export function shouldArmSurvey(
  pending: GoGoTrackSurveyPending | null,
  now: number,
): boolean {
  return pending !== null && now - pending.completedAt >= GOTOTRACK_SURVEY_MIN_DELAY_MS;
}
```

- [ ] **Step 1: Add the event to analytics-schema**

Add `gototrack_post_activation_survey_ready` with the payload above to `packages/analytics-schema`, following the package's existing event-definition pattern. Run that package's tests (`npm test -w @gogocash/analytics-schema` — confirm the workspace name from its `package.json` first).

- [ ] **Step 2: Write failing tests for the pending module**

Cover: no pending → false; pending younger than 12h → false; pending ≥ 12h → true; exactly 12h → true.

Run: `npm test -w @gogocash/mobile -- --run src/analytics/goGoTrackSurveyPending.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Implement the module + storage seam**

Implement `goGoTrackSurveyPending.ts` with `readPending`, `writePending`, `clearPending`, `shouldArmSurvey` against the storage helper found in Global Constraints. Keep all functions synchronous or explicitly async per the helper's API — match the helper, do not wrap it in a new abstraction.

Run the Step 2 command. Expected: PASS.

- [ ] **Step 4: Wire completion → pending, next session → arm**

In `trackGoGoTrackActivationCompleted`, after capturing `gototrack_activation_completed`, write the pending record instead of relying on immediate popover arming (keep calling `presentGoGoTrackPostActivationSurvey()` — it is the native no-op seam). In the startup path, after analytics consent is granted and the client is live: read pending; if `shouldArmSurvey`, capture `gototrack_post_activation_survey_ready` once and clear pending. Guard with try/catch like every other telemetry emitter (fire-and-forget).

Run: `npm run typecheck -w @gogocash/mobile` and the gototrack telemetry tests (`rg -l "trackGoGoTrackActivationCompleted" apps/app/src --glob "*.test.*"` to find them, then run those files). Expected: PASS.

- [ ] **Step 5: Retarget the dashboard survey (after the code is on a release train)**

Via MCP `survey-update` on survey `019fa665-c63f-0000-a955-e012699b581c`: change the display condition event from `gototrack_activation_completed` to `gototrack_post_activation_survey_ready`; keep URL condition (`gototrack`), 30-day seen-wait, and question set unchanged; set `enable_partial_responses: true` so Q2/Q3-only answers are retained (42% / 11% answer rates today). Do not create a new survey — keep response history continuous.

Verify with `survey-get`: conditions show the new event and partial responses enabled.

- [ ] **Step 6: Commit**

```bash
git add packages/analytics-schema apps/app/src/analytics/goGoTrackSurveyPending.ts apps/app/src/analytics/goGoTrackSurveyPending.test.ts apps/app/src/gototrack/telemetry.ts
git commit -m "feat(app): defer GoGoTrack feedback survey to the next session"
```

(Startup-path file added to the `git add` list by exact path once identified in Step 4.)

**Success metric:** dismissal rate < 60% (baseline 78.1%) and Q2 answer rate > 60% of respondents (baseline 42%) over the next 30 responses.

---

### Task 4 (P1): Ask the users who did not finish — settings-return survey trigger

**Files:**
- Modify: `apps/app/src/gototrack/telemetry.ts` (new emitter `trackGoGoTrackSettingsReturnedWithoutGrant`)
- Modify: `packages/analytics-schema` (event `gototrack_settings_returned_without_grant`, payload `{ permission_type: "usage_access", attempts: number }`)
- Modify: `apps/app/src/gototrack/useGoGoTrack.ts` (the shared hook both surfaces use — emit on the AppState-return refresh when a request was made and permission is still denied; find the exact refresh/request functions first)
- Test: extend the existing useGoGoTrack/permission tests (`rg -l "useGoGoTrack" apps/app/src --glob "*.test.*"`), plus `apps/app/src/__tests__/gototrack-permissions.render.test.tsx` if rendering changes (it should not)
- Dashboard: create the drop-off survey in PostHog (MCP `survey-create` + `survey-launch`)

**Interfaces:**
- Consumes: `useGoGoTrack` state transitions (`requestPermission` marks an attempt; `refreshPermission` on AppState `active` re-reads the grant), `trackGoGoTrackPermissionDenied` pattern for payload shape.
- Produces: event `gototrack_settings_returned_without_grant`, emitted at most once per app session and only when (a) `requestPermission` was called since last grant check, (b) the app returned to foreground, (c) permission is still denied. Task 5's survey targets exactly this event.

- [ ] **Step 1: Add the event to analytics-schema**

Same pattern as Task 3 Step 1. Run the schema package tests. Expected: PASS.

- [ ] **Step 2: Write the failing hook test**

Simulate: request permission → AppState `active` → still denied ⇒ emitter called once with `{ permission_type: "usage_access", attempts: 1 }`; second foreground return without a new request ⇒ not called again; granted on return ⇒ not called.

Run the identified test file with `npm test -w @gogocash/mobile -- --run <file>`. Expected: FAIL — emitter does not exist.

- [ ] **Step 3: Implement in the shared hook**

Add an `attemptedRef` set by `requestPermission`, cleared on grant. In the existing AppState/refresh path, when refresh completes still-denied and `attemptedRef` is set, call the new telemetry emitter and clear the ref. Both `GoGoTrackUsageAccessBanner` and `GoGoTrackPermissionGrantSection` consume this hook, so neither surface changes.

Run Step 2's command, then `npm run typecheck -w @gogocash/mobile`. Expected: PASS.

- [ ] **Step 4: Create the drop-off survey (dashboard, after code ships)**

Via MCP: `survey-create` named "GoGoTrack setup drop-off feedback", type `popover`, triggered on `gototrack_settings_returned_without_grant`, URL condition `gototrack`, 30-day seen-wait, questions:
1. Rating 1–5: "How clear were the permission steps?"
2. Single choice: "What stopped you?" — choices: "Couldn't find GoGoCash in the list", "Didn't want to grant this permission", "Worried about privacy", "Didn't understand the benefit", "Other" (open choice on).
3. Open (optional): "What would have made it clearer?" — description: "Please don't share phone numbers, emails, or account details."

Then `survey-launch`. Verify with `surveys-get-all` that both surveys are running and target different events (no double-prompt: completers get Task 3's survey, drop-offs get this one; a person cannot fire both trigger events for the same attempt because the drop-off event requires still-denied).

- [ ] **Step 5: Commit**

```bash
git add packages/analytics-schema apps/app/src/gototrack/telemetry.ts apps/app/src/gototrack/useGoGoTrack.ts
git commit -m "feat(app): emit survey trigger when users return from Settings without granting"
```

(Test files added by exact path from Step 2.)

**Success metric:** first 20 drop-off responses collected within 30 days of launch; their blocker distribution compared against the completer survey in the next review.

---

### Task 5 (P1): PII guard on survey free text

**Files:**
- Dashboard only: survey `019fa665-c63f-0000-a955-e012699b581c` and the Task 4 survey (MCP `survey-update` / at creation).
- PostHog data hygiene: archive the one response containing a phone number.
- No repo files. (Client-side scrubbing is impossible: survey answers go browser/RN → PostHog directly and never pass through `apps/app/src/observability/client.ts` redaction. Do not pretend a client fix exists.)

**Interfaces:**
- Consumes: `surveys-responses-list` with `question_id = "479a15c2-1674-48ac-acb8-fb719289ea1e"` (the open question) to locate the PII response by `submitted_at` (2026-09-21) — never copy the answer text into any ticket, doc, or commit.
- Produces: both surveys carry a no-PII hint; the stored phone number is archived out of response views.

- [ ] **Step 1: Add the hint to both open questions**

Via `survey-update`: set the open question's description to "Please don't share phone numbers, emails, or account details." on the post-activation survey; Task 4's survey is created with it.

- [ ] **Step 2: Archive the PII response**

Find the response UUID via `surveys-responses-list` filtered to the open question, identify the 2026-09-21 row whose answer is a phone number (do not print it), and archive it using PostHog's response-archive endpoint for that survey/response. If the MCP surface has no archive tool, do it in the PostHog UI (Surveys → responses → archive) and record the response UUID + timestamp in the Task 6 PR body.

- [ ] **Step 3: Check the synthetic-looking response**

One 2026-09-21 response has test-pattern IDs (`…7000-8000…` UUID segments). Check its person record; if it is an internal/test person, note that project default filtering missed it and exclude it from future manual tallies. Do not delete real user data on suspicion alone — archive only if confirmed internal.

- [ ] **Step 4: Verify**

Re-list open-question responses. Expected: the phone-number answer no longer appears in the default (non-archived) response list; both surveys show the hint (`survey-get`).

---

### Task 6 (P2): Stop feeding Error Tracking user-cancelled auth errors

**Files:**
- Modify: `apps/app/src/observability/client.ts` (`captureHandledException` / `emitExceptionTelemetry`, lines 100–196 — the single PostHog capture chokepoint)
- Modify: `apps/app/src/auth/authSendErrorKind.ts` (existing auth error-code classification home — confirm with `rg "popup-closed" apps/app/src/auth` and add the cancelled-code predicate beside its siblings)
- Test: the existing observability tests (`rg -l "captureHandledException|emitExceptionTelemetry" apps/app/src --glob "*.test.*"` to locate; extend the nearest one)

**Interfaces:**
- Consumes: Firebase auth error `code` on the thrown error (`auth/popup-closed-by-user`; also accept `auth/cancelled-popup-request` — same user action in the web popup flow).
- Produces: `isUserCancelledAuthError(error: unknown): boolean` in `authSendErrorKind.ts`; `emitExceptionTelemetry` returns early for it (Sentry path in `captureHandledException` is unchanged — Sentry stays authoritative and keeps the breadcrumb trail; only the PostHog Error Tracking emit is skipped, mirroring the existing budget-suppression reasoning in that function).

- [ ] **Step 1: Write the failing tests**

Cases: `{ code: "auth/popup-closed-by-user" }` → true; `{ code: "auth/cancelled-popup-request" }` → true; `new Error("auth/popup-closed-by-user")` (code embedded in message, matching how the PostHog issue description renders it) → true; `{ code: "auth/wrong-password" }` → false; `null` → false. Plus an observability test: capturing a cancelled-auth error does not call the PH adapter's `captureException`.

Run the located test files. Expected: FAIL — predicate does not exist.

- [ ] **Step 2: Implement the predicate + early return**

Add `isUserCancelledAuthError` to `authSendErrorKind.ts` (check `code` property first, fall back to message substring `popup-closed-by-user` / `cancelled-popup-request`). In `emitExceptionTelemetry`, return before the budget/PH-adapter block when the predicate matches. Do not touch `redactTelemetryValue` or the Sentry init.

Run Step 1's commands, then `npm run typecheck -w @gogocash/mobile`. Expected: PASS.

- [ ] **Step 3: Full app test slice for touched areas**

Run: `npm test -w @gogocash/mobile -- --run src/__tests__/customer-auth` (resolve exact auth test filenames with `rg --files apps/app/src/__tests__ | rg -i auth` first) plus the observability test file from Step 1. Expected: PASS.

- [ ] **Step 4: Commit (PR body records Task 1 + Task 5 ops actions)**

```bash
git add apps/app/src/auth/authSendErrorKind.ts apps/app/src/observability/client.ts
git commit -m "fix(app): keep user-cancelled auth errors out of PostHog Error Tracking"
```

(Test files added by exact path from Step 1.)

**Success metric:** 14 days after the release carrying this change, `query-error-tracking-issues-list` shows zero new occurrences of the popup-cancel issue; Sentry still records the events (spot-check one in Sentry if needed).

---

### Task 7 (P2): Set store-coverage expectations for non-TH users

**Files:**
- Modify: `apps/app/src/design/webDesignParity.ts` (`webGoGoTrackPermissionsPage` education/disclosure copy — `GoGoTrackPermissionDisclosure` renders `disclosure.title/body` from it)
- Modify: `apps/app/src/messages/mobile-overlay.{en,th,vi}.json` (overlays for the new string, same edit)
- Test: `apps/app/src/__tests__/gototrack-permissions.render.test.tsx` (assert the line renders), `apps/app/src/__tests__/gototrack-store-privacy-contract.test.ts` (only if it pins disclosure copy — check and update its expectation deliberately, not blindly)

**Interfaces:**
- Consumes: `tc()` copy flow; the disclosure card already rendered on the permissions page.
- Produces: one added disclosure line, exact English key: "GoGoTrack currently works with Thai stores, including Shopee Thailand. Stores from other countries are not tracked yet."

- [ ] **Step 1: Write the failing render assertion**

In `gototrack-permissions.render.test.tsx`, assert the disclosure card contains the new line. Run it. Expected: FAIL — string absent.

- [ ] **Step 2: Add the copy + overlays**

Append the line to the disclosure body in `webGoGoTrackPermissionsPage` (as its own string so TH/VI translate independently), add both overlays in the same edit. Respect `knowledge/gototrack/platform-support.md` (Android UsageStats detection; do not promise iOS detection the platform does not have — the line above only speaks about stores, which is safe).

Run Step 1's command, then `npm run typecheck -w @gogocash/mobile`. Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add apps/app/src/design/webDesignParity.ts apps/app/src/messages/mobile-overlay.en.json apps/app/src/messages/mobile-overlay.th.json apps/app/src/messages/mobile-overlay.vi.json apps/app/src/__tests__/gototrack-permissions.render.test.tsx
git commit -m "feat(app): state Thai-store coverage on GoGoTrack permissions page"
```

**Success metric:** in the next survey review, non-TH detractor (1–2★) share is reported explicitly; expectation copy is live so any remaining non-TH detractors are informed-choice data, not surprise.

---

### Task 8: Measurement checkpoint (30 days or 30 new responses per survey, whichever first)

**Files:**
- No repo files. PostHog review via MCP; update this plan's checkboxes and record results in the PR that closes the epic (or a knowledge note under `knowledge/gototrack/` if the team prefers durable form).

- [ ] **Step 1: Re-pull the numbers**

`survey-stats` (with `include_per_question_stats`) for both surveys; `surveys-responses-list` for open text; `query-error-tracking-issues-list` (`-30d`, active).

- [ ] **Step 2: Compare against baselines**

| Metric | Baseline (2026-10-16) | Target |
|---|---|---|
| Post-activation dismissal rate | 78.1% | < 60% |
| Q2 answer rate | 42% | > 60% |
| "Permission screens felt unclear" share of Q2 | 33% | < 20% |
| Detractors (1–2★) share | 19% | reported, trending down |
| Drop-off survey responses | 0 (did not exist) | ≥ 20 collected |
| Popup-cancel issue occurrences | ~10/60d | 0 in last 14d |
| Open-text answers containing PII | 1 | 0 |

- [ ] **Step 3: Decide iterate-or-close per row**

Any missed target gets a follow-up issue with the new data attached, not a silent extension. Close this plan only when every row is met or has a filed follow-up.

---

## Sequencing

1. **Task 1** immediately (ops only, zero release risk).
2. **Task 2** next — the only P0; it is also the fix the drop-off survey (Task 4) will validate, so ship it before or with Task 4's code.
3. **Tasks 3 + 4 code** in one release train (both touch `telemetry.ts` / analytics-schema; land schema events together), then their dashboard steps (3.5, 4.4) the same day the release reaches users — retargeting before the arming events exist would silence the survey entirely.
4. **Task 5** with Task 4's survey creation (hint is baked in at creation).
5. **Tasks 6 + 7** anytime; batch into one PR each as written.
6. **Task 8** closes the loop.

## Risks

- **Dashboard-before-code gap:** if Task 3 Step 5 runs before the `gototrack_post_activation_survey_ready` event exists in production, the survey shows to nobody. The step order above is the mitigation; verify the event exists in PostHog (event explorer) before retargeting.
- **Double-prompting:** a user who returns without granting, then later grants, could see the drop-off survey and later the completer survey. That is intended (different attempts), and each survey's own 30-day seen-wait plus PostHog's responded/dismissed person props cap frequency.
- **Copy drift:** both permission surfaces must read from `SYSTEM_CONSENT_GOTOTRACK_COPY` / `webGoGoTrackPermissionsPage` — no surface-local strings (Task 2 Step 4 enforces this by construction).
- **OTA boundary:** every code change here is JS/TS + dashboard config; no native module, permission, or `app.config` change, so this ships OTA per `knowledge/delivery/ota-vs-native.md` — confirm with the gogocash-ota-vs-native skill at implementation time.
