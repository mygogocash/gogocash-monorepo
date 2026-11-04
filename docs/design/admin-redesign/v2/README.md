# Admin redesign v2: working guideline

Version 1, 28 Oct 2026. It applies to every ticket labelled `admin-redesign-v2` (umbrella #4393). It is inlined in the umbrella epic and committed as `docs/design/admin-redesign/v2/README.md` by #4349. On what to build, the page ticket and its canvas tab win. On how to deliver, this guideline wins.

### 1. Where things are

| What | Where |
|---|---|
| The spec | Design canvas https://claude.ai/artifact/E3iimd6FLVMSHeACinGejf, one tab per menu section; find a page by its number. It is private to the founder, so ask for access. Every page ticket writes its boards out, so a build can start from the ticket. |
| Design guide | https://claude.ai/artifact/R6Jkd4akstQDJma8hDSsxq (private until shared); repo copy `docs/design/admin-redesign/guide/` (voice, formats, component cards) |
| Delivery plan | `docs/design/admin-redesign/v2/plan.md` (committed by #4349): coverage matrix, new features, backend items BE-01 to BE-34, phases, decisions, risks |
| Tokens | `docs/design/admin-redesign/canvas/project/ds/ggcadmin/tokens.json`, mirrored as the `ggc` block in `apps/admin/src/app/globals.css` |
| Kit | `apps/admin/src/redesign/ui/` (no barrel file: import each component by path), `apps/admin/src/redesign/PageHeader.tsx`, `apps/admin/src/redesign/format.ts` |
| Frame and menu | `apps/admin/src/redesign/frame/` (`AdminFrame.tsx`, `FrameTopBar.tsx`, `frameNav.ts`) |
| Reference pages | `apps/admin/src/redesign/missing/` and `apps/admin/src/redesign/fee/`; switch test pattern `apps/admin/src/redesign/rewards/route.test.tsx` |
| The flag | `apps/admin/src/config/adminDesignMix.ts`: `NEXT_PUBLIC_ADMIN_DESIGN_MIX` is `all` or a comma list of pieces, read at build time, fails closed (unset means classic) |
| Classic routes | `apps/admin/src/app/(admin)/(others-pages)/<route>/page.tsx`; each page switches with one `if (isAdminDesignMixOn("<piece>"))` line |
| Mock API | `apps/admin/src/app/api/mock/[...path]/route.ts` calls `handleMockApiRequest` in `apps/admin/src/lib/mockApiCore.ts`; fixtures `apps/admin/src/app/api/mock/data.ts`; modules `apps/admin/src/lib/mock*.ts` with a `tryMock...Request` hook |
| Contracts | `packages/contracts/src/*.ts`; barrel `packages/contracts/src/index.ts` (explicit `.ts` specifiers) |
| Server | `apps/api/src/`; RBAC `admin/roles.guard.ts`; pins `admin/admin-rbac-guards.spec.ts`, `audit/api-route-inventory.spec.ts`, `audit/kill-switch-inventory.spec.ts`; switch runbook `knowledge/delivery/kill-switches.md` |
| Lint gates | `apps/admin/scripts/check-design-set.mjs` with `design-set-baseline.json`, `check-control-system.mjs` with `control-system-baseline.json`, `check-dark-pairs.mjs`; the set itself is `apps/admin/src/lib/adminDesignSet.ts` |
| Railway | `docs/railway-env-matrix.md` (design mix section); services `gogocash-admin-preview` and `gogocash-admin-production` |
| Agent rules | `CLAUDE.md` and `.claude/skills/` (for example `gogocash-admin`, `gogocash-ship-pr`, `gogocash-issue-style`) load in every Claude Code session in the repo |

### 2. Phases and gates

| Phase (milestone) | What | Gate to leave it |
|---|---|---|
| 0 Foundations | Setup, decisions, F1 to F9, Fee parity, pages 81 to 83 | Kit matches D1 and the 28 Oct rules; `npm run lint:ci` green with no baseline re-pin; switch tests prove "piece off = classic untouched" for the eight existing pieces |
| 1 Shared backend | BE-01, BE-02, BE-03, BE-04, BE-05, BE-14, contracts for them | Each endpoint RED first in jest, pinned in the RBAC and route inventory specs; no money behaviour changed |
| 2 Conversions, Partners | UI-only pages first, then 5, 19, 20, 38, 41 | Every drawn state has a render test; section on in preview and checked by the ops owner |
| 3 Brands, Marketing | 31, 32, 30, 33, 34, 35, Create brand last; Marketing pages | BE-07 and the BE-26 fee pass a fresh money review; Create brand matches boards 4A to 4F |
| 4 Money, Home | 13, 14, 16, 8, 4, 2, 7, 10, 11, Cash flow last | Cash flow totals reconcile for one closed month; money PRs Draft until review |
| 5 Members, Quest | 24 to 29, 3, GoGoPass, Merge last; Quest pages, Quest home last | Merge staging dry run with two test accounts; balance before equals after; a retry moves nothing twice |
| 6 Settings, Inbox, Store | Settings pages, Roles last; Customer inbox; Store pages | Custom roles pass a security review (D6); inbox notes and photos reviewed for PDPA |
| 7 Retire classic | Per section, two weeks after its production switch | The section ran two weeks with no rollback |

The server lane runs from day one. A phase does not wait for the previous phase to finish; it waits for its own dependencies.

### 3. Priority scheme

| Label | Meaning in this program |
|---|---|
| p0 | Kept wherever it already is. Never removed or lowered. |
| p1 | Phase 0, Phase 1 and Phase 2 (the first section group), so parallel UI work starts at once |
| p2 | Phases 3 to 6 |
| p3 | The brand-new features the plan puts last in each group (Create brand, Cash flow, GoGoPass, Merge, Quest home, custom roles) and Phase 7 |

Every ticket carries exactly one p-label. The board's Priority field mirrors it. Within one priority, follow the plan's order in section 2.

### 4. How to pick and claim work

1. Open project 17, view "Current sprint" (or "Admin redesign v2 by phase"). Take the highest-priority Ready item.
2. Read "Depends on" in the ticket's delivery comment. Start only when every dependency has merged, or when the comment says the part can ship greyed.
3. Assign yourself and set Status to In progress. One item In progress per person or agent lane.
4. One ticket, one branch, one worktree. Never two writers in one worktree.
5. Open the PR: Status In review. Squash merge with "Closes #n" moves it to Done.
6. Blocked: add the `blocked` label, write the blocker in a comment, and pick other work.

### 5. Parallel rules

A page ticket owns `apps/admin/src/redesign/<piece>/**` and the one switch line (with its import) in its classic route's `page.tsx`. A server ticket owns its module under `apps/api/src/`. Shared files belong to the tickets below. If you need a change in a file you do not own, comment on the owner ticket or open a foundation ticket; do not edit it in your PR.

| Hot file | Owner | Rule |
|---|---|---|
| `apps/admin/src/config/adminDesignMix.ts` and `adminDesignMix.test.ts` | #4357 registers every v2 piece once | After F7, page tickets never edit them. A new piece needs a foundation ticket. |
| Shared tab routes: `brands/page.tsx` (pages 6, 31, 32, 36, 38, 40), `conversion/page.tsx` (20, 21), `notifications/page.tsx` (50, 78, 79) | #4357 pre-wires one switch per tab to a pass-through stub in each tab's folder | A tab ticket replaces its own stub only. |
| `apps/admin/src/redesign/frame/*`, including `frameNav.ts` | #4354 | Later, only the tickets for pages 15, 57, 60, 61 and 62 change their own menu line; rebase before merge. |
| `apps/admin/src/redesign/ui/*` and the kit cards in `docs/design/admin-redesign/guide/` | #4350, #4351, #4352, #4353 in Phase 0 | Page tickets never edit the kit. Ask the owner ticket, or open a new foundation ticket. |
| `apps/admin/src/app/globals.css` | #4350 (#4358 for dark values) | No page ticket edits it. Unlayered rules there beat Tailwind utilities. |
| `apps/admin/scripts/design-set-baseline.json`, `control-system-baseline.json` | Nobody; count-pinned | Never edit by hand. Regenerate with `npm run lint:design-set -- --update-baseline` only after rebasing on origin/main and only when your change removes findings. Never re-pin to hide a new finding. |
| `apps/admin/src/lib/mockApiCore.ts` and `apps/admin/src/app/api/mock/data.ts` | The contracts tickets (#4375 to #4380) | New handlers live in their own module; `mockApiCore.ts` gets one hook line per module and one write-permission entry per write; append only; rebase before merge. |
| `packages/contracts/src/index.ts` | The contracts tickets | Append export blocks at the end with explicit `.ts`; rebase before merge. |
| `apps/api/src/audit/api-route-inventory.spec.ts` | Every server PR | Counts are pinned: merge origin/main right before pushing, set the counts to main's plus your delta, and re-run the spec (git can auto-merge the wrong number). |
| `apps/api/src/admin/admin-rbac-guards.spec.ts`, `audit/kill-switch-inventory.spec.ts`, `knowledge/delivery/kill-switches.md` | Every server PR that adds a route or a switch | Append rows only; rebase before merge. |
| `apps/admin/src/redesign/member/MemberHub.tsx` | #3510 | #4337 adds the one More actions entry for Merge; the second PR to merge rebases. |

### 6. Contracts first

- Each phase has a contracts ticket (#4375 to #4380). It puts the request and response types in `packages/contracts/src/admin-v2-<group>.ts` and serves the same shapes from a mock module, before the server lands.
- Pages build against the mock (leave `NEXT_PUBLIC_API_URL` unset). The server implements the same type, RED first.
- A drawn part whose server is not live shows greyed "Waiting on the server", except where the page note says otherwise (page 15 ships blank; page 16 draws the date range only once the server has it).
- A contract change after merge is one PR that changes the type, the mock, the server and the page tests together.
- Add a parity test like `apps/admin/src/app/api/mock/memberActivity.contract-parity.test.ts` for each mock module.

### 7. Branch, commit and PR conventions

- Branch per ticket from origin/main: `git switch -c feat/admin-v2-<piece> --no-track origin/main` (server: `feat/api-v2-<item>`; kit: `feat/admin-v2-kit-<slug>`).
- Commits: conventional, `type(scope): outcome (#n)`, for example `feat(admin): Held conversions on the redesign kit (#4202)`. The body says the problem, the change, what it does not change, the pinning test, the flag posture, and `Part of #n`.
- PR body: what changed, a table of every drawn state with a screenshot, the tests, the flag posture, and `Closes #n` when the PR finishes the ticket (otherwise `Part of #n`).
- Push an explicit SHA: `S=$(git rev-parse HEAD); git push origin "${S}:refs/heads/<branch>"`. The pre-push gate takes 5 to 15 minutes; never `--no-verify`. Confirm the remote head equals your SHA.
- Merge: poll the `CI / CI gate` check by name, then `gh pr merge <n> --squash --match-head-commit <sha>`. Squash only.
- After merge: remove the worktree, delete the branch.

### 8. Definition of done

A page ticket is done when:
- every drawn state has a render test, and the PR shows a screenshot of each state;
- a permission test proves a viewer sees no edit control and the server's refusal shows its words;
- a switch test proves the classic page is unchanged with the piece unset;
- it uses the kit only, and `npm run lint:ci` is green with no baseline re-pin;
- it follows the 28 Oct sizes (36px boxes and buttons, 440px side panel) or notes D1 while D1 is open;
- every control has an accessible name, Esc closes panels and dialogs, and focus returns to the opener;
- `npm run typecheck`, `npm run lint:ci` and `npm test` in apps/admin and `npm exec -- knip --no-progress` at the root are green;
- it is checked on the preview admin with the piece on (rebuild, then check the deployed bundle);
- the ticket's own "Done when" holds.

A server ticket is done when every item is RED first in jest, matches its contract type and mock, is pinned in the RBAC and route inventory specs, writes Platform activity for writes, sits behind a default-off switch for money paths, and passed a fresh review if it touches money, personal data or sign-in.

### 9. Review rules

- Every PR gets a fresh-context review: a reviewer (person or separate agent) that did not write the code reads the diff and the ticket only.
- Money, personal data (PII) and sign-in or permission PRs open as Draft. They become ready only after the review passes and the gate is green; fix commits get a second round.
- For money and permission tests, break each part of the fix on purpose and check that a test goes red.
- The founder approves each section's production switch (Gate 2) and flips every new money switch.

### 10. Test commands

| Where | Command |
|---|---|
| apps/admin | `npm run typecheck`; `npm run lint:ci`; `npm test` (vitest run); `npx vitest run <files>`; `npm run test:coverage` (what the pre-push gate runs); `npm run test:e2e` (Playwright, base URL `E2E_ADMIN_URL` or http://localhost:3000) |
| apps/admin, design set | `npm run lint:design-set`; `npm run lint:control-system`; `npm run lint:dark-pairs` |
| repo root | `npm exec -- knip --no-progress`; `npm run check` (typecheck plus api and admin lint:ci) |
| apps/api | `npm test` (jest); `NODE_OPTIONS=--experimental-vm-modules npx jest <path> --runInBand`; `npm run lint:ci`; `npm run typecheck`; Mongo integration specs need `MONGO_TEST_URI` |

### 11. Known traps

- The design-set gate is count-pinned. Reusing a Tailwind class string that is not in the set fails `lint:ci`, and a `dark:` twin must sit in the same class string. Parallel PRs that change the pin conflict: rebase and regenerate the pin before merge.
- Unlayered CSS in `apps/admin/src/app/globals.css` (for example the apexcharts and flatpickr rules) beats Tailwind v4 utilities. Prove a style by its computed value in a browser, not by the class name.
- Admin vitest has no React Testing Library cleanup (`apps/admin/vitest.setup.ts` registers none): the DOM persists between tests in one file, so call `cleanup()` in `afterEach`. Render tests need `// @vitest-environment happy-dom`, and happy-dom has no `window.confirm`.
- A fixture pinned for the whole file hides loading and error states. Mock the data hook per test so each drawn state really renders.
- Calling a parent's setState during render loops (React error #301). Derive values; do not sync them.
- flatpickr: blur fires no onChange, and a build effect whose dependencies change wipes typed text.
- A 404 from the admin mock is a mock gap, not a client bug. The real bug is a page that shows a silent empty state for it.
- The console sweep harness: the mock sign-in click can be lost before hydration, and locators run in strict mode.
- A fresh worktree has no node_modules: you get fake TypeScript errors and "PASS (0 tests)". With symlinked node_modules the admin needs `next dev --webpack`.
- next.config headers beat route-handler headers (#3632). Prove headers with `curl -sI`.
- `NEXT_PUBLIC_ADMIN_DESIGN_MIX` is read at build time. Preview needs a rebuild after a change; verify in the deployed bundle.
- A Railway variable staged with `--skip-deploys` goes live at the next deploy of any change. Never stage the production design mix ahead of an approved flip.
- The route inventory spec pins counts, so server PRs conflict on it (section 5).
- Exit codes lie: read the test summary line and the pushed SHA, not only the exit status.
- `pkill` matches the dev server of every worktree. Stop a dev server by its PID.
- A new `*_ENABLED` switch fails `audit/kill-switch-inventory.spec.ts` until it is in `knowledge/delivery/kill-switches.md`.
- Thai names and text use combining marks: `\p{L}\p{N}` alone rejects them. Count characters and validate names with `\p{M}` included, and test with Thai text.

### 12. The workstation

Development runs on an M5 Max with 48 GB of memory and 1 TB of disk (set up by #4349).
- Start with at most 6 parallel agents. Every kind counts: Claude Code sessions, subagents and workflow agents. Raise the cap only while macOS memory pressure stays green for a full working session; drop back on yellow.
- One worktree per ticket with a real `npm ci` (disk is plenty); symlinked node_modules only as a fallback, with `next dev --webpack`.
- One dev-server port per worktree (3001, 3002, and so on), with `NEXTAUTH_URL` set to the same port in that worktree's `apps/admin/.env.local`.
- At most two heavy runs at once (a pre-push gate, a full vitest or jest run), never two in one worktree.
- WIP-commit before spawning any task or agent that could touch the worktree.
- Suggested Phase 0 lanes: server (Phase 1 items); kit F1 then F2; kit F3a; kit F3b; frame F4 after F7; contracts and pages 81 to 83.

### 13. Switch-over and rollback by flag

1. A piece merges with production unset, so production stays classic.
2. Preview runs `NEXT_PUBLIC_ADMIN_DESIGN_MIX=all` on `gogocash-admin-preview`; set it with `railway variables --set 'NEXT_PUBLIC_ADMIN_DESIGN_MIX=all' --service gogocash-admin-preview` and rebuild.
3. A section is ready when every page in it is built and tested, the parity sweep is clean, and its server parts are live or greyed as the page note allows.
4. Production order (D8): the frame with pages 81 to 83 first, then Conversions, Partners, Brands, Marketing, Home, Money, Members, Quest, Settings, Inbox, Store. Each step adds that section's pieces to the production value on `gogocash-admin-production` and redeploys. Each flip is a founder Gate 2 action.
5. Soak five business days per section: PostHog errors, failed actions in Platform activity, ops feedback.
6. Rollback: remove the section's pieces and rebuild, or redeploy the previous Railway deployment for an instant return. There is no runtime toggle.
7. Two weeks after a section runs clean, its retire ticket deletes the classic code. The flag goes after the last section.
8. New money switches (`MEMBER_MERGE_ENABLED`, `REWARD_SCHEDULE_ENABLED`, the bonus rounding switch, `STUCK_RESERVATION_AUTOCLEAR_ENABLED`; proposed names) stay off in production until the founder flips them.

### 14. Who decides what

| Who | Decides |
|---|---|
| Founder | D1 to D10 (#4348), each production switch (Gate 2), every money switch, scope changes, closing tickets as not needed |
| Redesign owner (author of #4194) | What a board means, wording, which board a state belongs to |
| Ops owner | Whether a section works in preview (Phase 2 gate onwards) |
| Ticket assignee | How to build it inside the kit, the contract and this guideline |
| Reviewer | Whether a PR is ready; a Draft money, PII or auth PR stays Draft until the review passes |
