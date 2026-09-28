# Admin-managed Home engagement appearance: local verification

Date: 2026-09-28. Branch: `codex/admin-engagement-appearance`.

Implementation is complete locally. The two follow-up blockers are resolved:
real iOS pull gestures now verify the admin-to-app flow, and the unrelated
support-chat test's mixed-clock fixture is corrected. The affected automated
gates pass. Broader release limitations are listed below. These receipts describe
the local verification snapshot before commit and PR preparation; no deployment
or production mutation was performed.

## Implemented

- Existing Banner → Flash Sale and Banner → Floating widget editors now provide
  appearance controls, draft-only phone previews, light/dark switching and reset.
- Shared contracts validate opaque colors and contrast, normalize malformed
  public appearance, and provide presentation values to both admin and app.
- Existing API records/endpoints preserve omitted appearance and reset on null.
  Permissions, market scopes, audit records, scheduling and uploads are retained.
- App themes affect the Flash Sale bar/header only. Widget size, shape and
  initial corner respect saved positions, dismissal history and safe bounds.
- Home activation and refresh revalidate without polling. Flash Sale respects
  its 30-second cache. Widgets expire locally even during a stalled request.
- Large accessibility text stacks the bar title/countdown instead of squeezing
  the title beside the countdown.

## Automated receipts

Commands run from the named workspace. The original five affected selections
total **980 passing tests**. Follow-up full-suite counts overlap those selections
and must not be added to them.

| Workspace | Command | Result |
| --- | --- | --- |
| API | `npm test -- --testPathPatterns='(flash-sale\|floating-widget)' --maxWorkers=1 --watchman=false` | PASS: 312 tests, 15 suites |
| API | `npm run test:e2e -- --runInBand --watchman=false flash-sale-stress floating-widget-stress` | PASS: 141 tests against isolated local Mongo replica set |
| Admin | `npm test -- src/components/flash-sale/FlashSaleManager.test.tsx src/components/flash-sale/flashSaleEditorModel.test.ts src/components/floating-widget/FloatingWidgetSetForm.test.tsx src/components/floating-widget/floatingWidgetForm.test.ts src/lib/flashSaleApi.test.ts src/lib/floatingWidgetApi.test.ts --maxWorkers=1` | PASS: 114 tests |
| App | `npm run test -- flash-sale floating-widget engagement refresh --maxWorkers=1` | PASS: 326 tests, including shared appearance validation |
| App | `npm run test:render -- flash-sale floating-widget engagement refresh --maxWorkers=1` | PASS: 87 tests |
| Contracts, API, admin, app | `npm run typecheck` | PASS in each workspace |
| API and admin | `npm run lint:ci` | PASS in each workspace, including formatting |
| API | `npm run build` | PASS |
| Admin | `NEXT_TELEMETRY_DISABLED=1 npm run build` | PASS |
| App | `WEB_EXPORT_DIR=/tmp/gogocash-appearance.1YwHMY/customer-web-export npm run export:web` | PASS |
| Repository | `git diff --check` | PASS |
| API follow-up | `npm test -- --testPathPatterns='(withdraw/withdraw.service.spec.ts\|support-inbox/)' --maxWorkers=1 --watchman=false` | PASS: 553 tests, 19 suites |
| API follow-up | `npm run typecheck` and `npm run lint:ci` | PASS after the test-fixture correction |
| API full regression | `npm test -- --maxWorkers=1 --watchman=false` | PASS: 13,138 tests, 882 suites; 28 tests / 10 suites skipped by the existing harness; 383.418s |
| App full logic | `npm run test -- --maxWorkers=1` | PASS: 9,943 tests, 804 files; 229.02s |
| App full render | `npm run test:render -- --maxWorkers=1` | PASS: 3,281 tests, 319 files; 432.07s |
| App final types | `npm run typecheck` | PASS after both complete app suites |
| Admin unrelated timeout recheck | `npm test -- src/components/customer-inbox/CustomerInboxPanel.stress.test.tsx --maxWorkers=1` | PASS: 13 tests; 7.73s; no inbox code changes |

The Mongo suites require the existing test harness's loopback-only database
configuration; they were not pointed at preview or production.

New behavior was tested RED → GREEN, including validation, expiry while a
request remains pending, deadlines beyond 24 hours and large-text layout.
Independent source review found the expiry gap; its fix was reviewed again
with no outstanding actionable findings. This was a focused change review,
not a full repository security audit.

## Browser and iOS evidence

The signed-in Next admin used a loopback Nest host with the real feature
controllers, services, guards, validators and Mongo models. The host was an
isolated integration harness, not the full production AppModule. Its login
adapter called the real UserAdminService with a disposable local fixture.
Scheduled jobs, external writes and uploads were disabled in this host.

Observed in the real browser:

- Blue remained unpublished while editing; Save returned HTTP 200 with the
  new appearance. Reopening retained it. Reset saved explicit null.
- Unreadable custom text disabled Save; valid custom light/dark colors saved.
- Widget size/shape/corner changes saved through the authenticated API.
- Disabling each surface returned HTTP 200 and the public API returned no
  active content. Mobile admin at 390px had no horizontal page overflow.

Observed on iPhone 18 Pro / iOS 27:

- Local API green theme and 80dp rounded-square widget rendered together.
- After Home re-entry, the browser's 48dp original-artwork/bottom-left edit
  appeared. A native drag moved it right; a later 80dp/circle/top-left edit
  retained the customer's right-side placement.
- Custom light/dark colors rendered. Maximum accessibility text showed the
  complete title, countdown and subtitle after the stacked-layout fix.
- A follow-up physical swipe through the simulator's native input system
  published the browser's Blue theme and "Native pull verified" subtitle to
  Home, then its 48dp circular widget edit. Each save returned HTTP 200; each
  pull issued exactly one public request per surface. No direct refresh-handler
  invocation, cache injection or payload replacement was used in this check.
- Disabling the widget in the signed-in browser and pulling removed only the
  widget. Disabling Flash Sale and pulling after the 30-second cache window
  removed the bar as well. Native UI snapshots confirmed both controls absent.
- The successful gesture was a 2-second full-distance downward swipe within
  Home's scroll view (538pt input stroke on this simulator). Shorter gestures
  reached only 131pt of rubber-band overscroll and did not trigger the native
  refresh control; the successful gesture reached about 182pt. No production
  refresh-code change was needed.

Follow-up screenshots (local temporary artifacts):

- Blue theme and edited subtitle:
  `/var/folders/cj/c3mbrj2n6c37226j2r0_t1w40000gn/T/screenshot_optimized_21f50fb2-fd63-47b6-9028-1a9bedf83de2.jpg`
- 48dp circle after pull:
  `/var/folders/cj/c3mbrj2n6c37226j2r0_t1w40000gn/T/screenshot_optimized_6b359dfa-fb28-4cfd-9098-2cd827606020.jpg`
- Both surfaces disabled after pull:
  `/var/folders/cj/c3mbrj2n6c37226j2r0_t1w40000gn/T/screenshot_optimized_9bebd2bb-e31a-4f32-ae2b-9e2d37739d13.jpg`

## Support-chat regression follow-up

The unchanged retention race test reproduced RED in isolation. It passed an
explicit `2026-09-28T03:00:00Z` service clock but its fake Mongo message creation
used wall time. The production auto-reply path correctly extends retention to
the newest persisted message timestamp, so the exact test assertion started
failing once wall time passed that fixture date.

Only this test's fake message timestamps now use the injected clock. The strict
730-day assertion, racing retention sweep and no-orphan checks are unchanged;
production retention logic is untouched. The complete support-inbox suite plus
withdrawal tests passes (553 tests). A fresh independent source review found no
actionable issue: moving or removing the pre-insert retention update would
still allow the simulated sweep to delete the thread and fail the regression.

## Remaining release limitations

- Native rotation/tablet visual acceptance was not performed. The existing
  iOS config is portrait-only with `supportsTablet: false`; these settings
  were not changed. All size/shape/corner combinations, rotated bounds and
  saved-position precedence have model/render coverage.
- Native Reduce Motion and dismissal persistence have regression coverage;
  they were not re-tested manually on a physical device. Upload failure
  coverage is automated; the isolated browser host did not perform a live
  object-storage upload.
- The first full API run was stopped under severe host memory pressure. The
  withdrawal timeout did not reproduce in isolation; the support-chat fixture
  failure is resolved as described above. After temporary services were
  stopped, the complete API command passed (13,138 tests). Existing skipped
  opt-in Mongo tests remain skipped; no test was disabled for this change.
- A parallel admin-wide attempt had timed out in the unchanged customer-inbox
  stress file. Its isolated primary-checkout rerun passed all 13 tests. The
  complete admin suite was not rerun; affected appearance tests, admin types,
  lint and production build passed as recorded above.
- No complete monorepo suite, signed native rebuild, hosted CI, deployment or
  production acceptance was claimed. The running native development client
  loaded the changed JavaScript; the customer web bundle was built.

## Environment and rollout

The app's original preview API URL, light system appearance, default text size
and absent stored theme preference were restored. Runtime inspection confirmed
`https://api-preview.gogocash.co` and removal of the temporary fetch/scroll
probes; simulator settings confirmed light appearance and large text size.
Existing consent and
dismissal choices were not cleared. Temporary local admin/API/browser processes
and the task's Mongo container were stopped; the local test database remains
recoverable. Metro and the iOS development app remain available.

No persistent secret, dependency, production content or recurring service was
added. Local admin session secrets were ephemeral and not printed. Deploy API
support before admin/customer bundles only after separate authorization and
completion of remaining acceptance checks. Existing surface server flags remain
the runtime kill switches; appearance can be reset without a migration.
