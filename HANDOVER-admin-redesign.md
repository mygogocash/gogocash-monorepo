# Handover: admin redesign epic (#3506), for Cursor

Last updated: 2026-10-24 12:40 ICT, from a Claude Code session. Not committed: this file is a working note.

## TL;DR
- **Goal:** build every page of the October 2026 admin redesign (epic #3506), plus the backend gaps those pages need. Rules: one PR per task, merge on green CI, then delete the worktree and branch.
- **Done (merged):**
  - Page 1, the frame;
  - the shared component kit and design guide;
  - Page 5, Missing conversions;
  - tab 8, Fee structure;
  - Page 6 slice 1, the Brands list;
  - 5 backend PRs.
- **In flight:** Pages 2, 3, 4 and 7, Brands slices 2 and 3, the backend gaps for the member page, missing conversions and rewards, and server-side fee validation. Each lives in its own worktree and branch, listed below.
- **Off on every lane:** every redesigned page sits behind `NEXT_PUBLIC_ADMIN_DESIGN_MIX` (unset = old admin). To review on preview, set `NEXT_PUBLIC_ADMIN_DESIGN_MIX=all` on the Railway service `gogocash-admin-preview` and redeploy. It is a build-time variable.

## First steps in Cursor
1. `cd /Users/kunanonjarat/Developer/gogocash && git fetch origin && git switch main && git pull`. The main checkout is stale at `ae5670f33`.
2. Before any gh or git network command, run `export GH_TOKEN="$(gh auth token --user KunanonJ)"`. The default gh account, kunanon-ui, cannot see the repo.
3. Check what has merged since this note: `gh pr list --repo mygogocash/gogocash-monorepo --state all --limit 30`.
4. For each in-flight item below, open its worktree (or check out its branch) and continue from "Next".

## Merged in this push
| PR | What |
|---|---|
| #3957 | Page 1: the admin frame (rail, section menu, top bar, `PageHeader`), the `ggc-*` guide tokens, the `src/redesign/` lint zone, and the flag. Closes #3508. |
| #3961 | The shared kit (`apps/admin/src/redesign/ui/*`, `format.ts`) and the design guide (`docs/design/admin-redesign/guide/`). Closes #3507. |
| #3974 | Page 5: Missing conversions (`redesign/missing/`), piece `missing`. Paid state, row tracking and the board's frames still wait on #3502. |
| #3976 | Tab 8: Fee structure (`redesign/fee/`), piece `fee`. |
| #3977 | Page 6, slice 1: the Brands list, piece `brands`. |
| #3965 | API #3503: missing-order Submit is one-way and recorded; Undo and Assign me removed. |
| #3966 | API #3479: wallet freeze needs a reason, plus a per-member freeze log. |
| #3967 | API: the withdraw summary and filters find PromptPay. |
| #3972 | API: fee change history (`GET /admin/fee-rate-history`). |
| #3956 | Admin BFF responses are `private, no-store`, and the upstream call is cancelled on disconnect (#3938). |

## In flight (worktree → branch → state → next)
Every worktree is under `/Users/kunanonjarat/Developer/gogocash/.claude/worktrees/` unless a path is given.
- **#3979, side-panel dock** (`panel-dock`, `refactor/admin-redesign-panel-dock`). Open with `automerge`. It moves the "sticky under the top bar" wrapper into the kit as `ui/DetailPanelDock.tsx`. Next: let it merge, then delete the worktree and branch.
- **Page 2, Withdraw** (`agent-af3cddbc4340e0273`, `feat/admin-redesign-withdraw`). Ticket #3509, boards `Option2*`, `Panel*`. Next: finish, use `DetailPanelDock` for the panel, open a PR. The approve, reject, ask and crypto actions reuse the existing endpoints exactly.
- **Page 3, Member profile** (`agent-a23e3cfce8983404a`, `feat/admin-redesign-member-profile`). Ticket #3510, boards `MemberC*`. Ship as 4 slices. It depends on the member APIs below and on #3667 (full name, owner decision).
- **Page 4, Rewards and compensation** (`agent-a0e2a18da88176a37`, `feat/admin-redesign-rewards`). Ticket #3511, boards `Rewards*`. It depends on #3504 and #3483.
- **Page 6, Brands slices 2 and 3** (`agent-aaa17002155a5625b`, `feat/admin-redesign-brands-page`). Ticket #3513, boards `Brands*`; the owner's decisions are in canvas note `s_p6`. Slice 2 is the brand and program pages with edit modes; slice 3 is Create brand. Server gaps that aren't built get their own tickets and stay out of the UI.
- **Tab 7, Platform dashboard** (`agent-a7b4fb1b3bdf85d7a`, `feat/admin-redesign-dashboard`). Boards `Dashboard*`. Money stays in THB until #3679 is decided.
- **Member page APIs** (`agent-a211743e6753c394b`). #3477 activity timeline (PR #3969, open), #3480 score history (branch `feat/api-credit-score-history`), #3482 invite QR, and #3478 sign-in log (worktree in the scratchpad, `.../scratchpad/wt3478`, branch `feat/api-member-sign-in-log`; labelled `solve: both`, so it has an owner step).
- **Missing conversions APIs** (`agent-a7a7ac80bf94bad98`, `feat/missing-orders-member-claims`). #3502 (status filter, search, counts, and the claim panel fed by the partner) and #3481 (claims by member). After #3502 merges, Page 5 needs a follow-up PR: the Paid state, row tracking and the board's frames.
- **Money-path APIs** (`agent-a8f306816c55ad8a6`, `feat/api-rewards-one-record`). #3504 (several rewards, scheduled pay, member ID check), #3483 (one reward record and history), #3473 (withdraw expiry after 15 days). Scheduled and automatic behaviour ships behind default-OFF kill switches.
- **Fee validation on the server** (`agent-a21af63e66265925c`, `fix/api-fee-rate-validation`). `PATCH /admin/update-fee-rate/:id` must refuse more than 2 decimals and a minimum at or below the fee. It first checks stored production values read-only; if stored data already breaks a rule, it enforces only on changed values.
- **#3955, Facebook login on iPhone, 1.0.12** (`facebook-native`, `feat/app-native-facebook-production`). **DRAFT, do not merge.** It needs:
  1. the Facebook client token's digest from the owner, run locally: `printf '%s' '<token>' | shasum -a 256`, then pin it in `scripts/mobile-production-public-identities.mjs`;
  2. Meta console setup: iOS bundle `co.gogocash.app`, the Android package and the Play app-signing key hash;
  3. owner review of the Facebook sections in `apps/app/store/{play/DATA_SAFETY,ios/APP_PRIVACY}.md`;
  4. right before merge, EAS production env: `EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS=line,facebook`, the APP_ID and the CLIENT_TOKEN.
  
  Then build and submit 1.0.12.

## Owner decisions open
- **#3667:** where a member's full name comes from. Every member cell needs one.
- **#3679:** dashboard money across countries: each country in its own currency, or converted to THB and marked "≈".
- **#3484:** how referral bonuses settle (a ledger design question).
- **#3507 open questions:** the kit picked one answer for each pill colour and listed it in `redesign/ui/statusTones.ts` and in PR #3961. Confirm or change them there.
- **IdCopy "copied" state:** the kit added a 1.5s tick and a screen-reader "Copied", which the card doesn't show. Keep or drop.
- **Tier benefits ladder** (from earlier): perks are display-only today.

## How to build a redesign page (the contract)
- **Spec:**
  - `docs/design/admin-redesign/guide/README.md`: voice, sentence case, data formats, money rules.
  - `page-patterns.md`, `status-language.md`, and the cards in `guide/components/`.
  - The boards in `docs/design/admin-redesign/canvas/project/<Page>*.dc.html`.
  - The tab notes in `canvas.json` `notes` (ids `p2` to `p8`, `s_p6`, `s_p8`).
- **Data formats:** `dd/mm/yyyy · hh:mm` (tables: date over time); money `1,290.00 THB`; IDs in mono with a copy button.
- **Code:**
  - New pages go in `apps/admin/src/redesign/<page>/`.
  - In the existing route's page, return early behind `isAdminDesignMixOn("<piece>")`. Pieces: `frame`, `withdraw`, `member`, `rewards`, `missing`, `brands`, `dashboard`, `fee` (`src/config/adminDesignMix.ts`).
  - Leave the old code untouched.
  - Reuse the old page's data hooks, API clients and permission checks.
- **Lint zone:** inside `src/redesign/`, only guide tokens (`ggc-*`) are allowed. Enforced by `node scripts/check-design-set.mjs src/redesign`, plus `check-control-system.mjs` and `check-dark-pairs.mjs`. Light only.
- **Kit:** `Button`, `IdCopy`, `MemberCell`, `DateTimeCell`, `StatusPill` (+`statusTones`), `SummaryFrames`, `DataTable`, `KeyValueList`, `ProgressSteps`, `NotesTimeline`, `ProofPhoto`, `FormField`, `FilterBar`, `RangeToggle`, `TickConfirm` (`records` mode is one-way; `unlocks` mode unlocks a final button), `ReviewCard`, `DetailPanel` + `DetailPanelDock`, `Notice`, `PageHeader`.
- **Reference pages:** `redesign/missing/` and `redesign/fee/`.

## Ship checklist (house rules)
- Branch from origin/main: `git switch -c <type>/<area>-<slug> --no-track origin/main`.
- **Tests:** admin uses vitest (`cd apps/admin && npx vitest run <files>`). Render tests need `// @vitest-environment happy-dom` and `cleanup()` in afterEach. The API uses jest: `cd apps/api && NODE_OPTIONS=--experimental-vm-modules npx jest <path> --runInBand`.
- **Before pushing:** `npx tsc --noEmit`, `npm run lint:ci` and `npx vitest run` in apps/admin; `npm exec -- knip --no-progress` at the root.
- **Push** an explicit SHA (zsh eats `$S:r`): `S=$(git rev-parse HEAD); git push origin "${S}:refs/heads/<branch>"`. The pre-push gate runs for 5 to 15 minutes. Never `--no-verify`.
- **PR (interim rule, 26 Nov 2026; revisit this line after probe 6):**
  - No `automerge` label until Fronk's Depot step and probe 6 are both done (`.depot/workflows/README.md`, "Secrets (Depot CI settings)").
  - Until then, open a Draft PR (`gh pr create --draft --base main --head <branch> ...`) and merge it through the Rule 30 routine (rule 30 in `.claude/skills/gogocash-founder-decisions/SKILL.md`: a PR merges once its reviews are clean and the full routine passes).
  - Automerge stays a feature; this line states only the interim rule. What the label does today: since #7077, `main`'s sweep at :07 and :37 squash-merges a labelled PR that passes its rules (`.depot/workflows/automerge.yml`).
  - Check the gate with `.claude/skills/gogocash-card-delivery/scripts/gate.sh <n>`. It counts only gate runs from the apps in `.depot/check-run-apps.json`, reads every run on the exact head, and prints an accepted run that failed or is still running. A run of that name from any other app does not count: any Depot job token can post one as app 219785. Read a failing job with `depot ci logs <job-id> --org rf185j2sr5`.
- **After merge:** `git worktree remove <path>`, `git branch -D <branch>`. GitHub usually deletes the remote branch itself.

## Gotchas found this session
- **The API route inventory spec conflicts often.** `apps/api/src/audit/api-route-inventory.spec.ts` pins route counts, so every API PR that adds or removes a route conflicts with every other. Merge origin/main right before pushing and set the counts to main's plus your delta.
  - Git can auto-merge to the wrong number when both sides wrote the same value (both wrote 639; the truth was 640). Always re-run the spec.
- **Flaky tests under load.** These fail only on a busy machine:
  - the `CustomerInboxPanel.stress` timeouts;
  - `SidebarContext` (fixed in #3961: assert inside one `waitFor`);
  - the RNW click right after `await findBy*` (settle with `await act(async () => {})`).
  
  If the gate fails, run the failing command directly; if it passes there, retry the push.
- **Parallel agents on one machine.** Heavy commands were serialised with `.../scratchpad/heavy-run.sh` (a mkdir lock). For a single developer in Cursor you don't need it.
- **The kit's `DetailPanel` and the sticky top bar.** It opens under the frame's top bar unless wrapped in `DetailPanelDock` (#3979).
- **Prettier class sorting** once removed the space before `sr-only` in a template string (found on the Fee page). Test classes, not just text.

## Earlier work in this session (already shipped or filed)
- **Merged and live:**
  - wallet withdrawal fee tiles (#3948);
  - score page motion (#3946);
  - haptics (#3950, #3952);
  - coupon Thai placeholder (#3944);
  - avatar security fix (#3939);
  - OTA to 1.0.11 with those features.
- **Admin 526 (23 Oct):** fixed with the Cloudflare configuration rule "admin: SSL Full (Railway)".
- **Lost-fix tickets from the 16 Oct reset:** #3936 (class-level `@RateLimit` ignored) and #3937 (blank email or phone writes `''`) are still open. Epic #3935 tracks the rest.
