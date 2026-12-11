---
name: gogocash-founder-decisions
description: >
  How the GoGoCash founder makes decisions, distilled from 272 catalogue
  rows (Aug to 1 Dec 2026). Use it BEFORE you ask the founder anything, before you
  recommend an option, and whenever you must work out whether a choice is
  yours to make or his. Triggers: options or tradeoffs, "which option should
  we pick", writing a Decision Brief, a ticket that needs a product, money,
  policy or security call, merge or promote or switch or OTA or production
  write questions, reading a terse reply such as "B", "2 Yes", "go",
  "fix first" or "credit reset", or a decision batch for the founder. Also use
  it when an agent is about to act on something the founder has not clearly
  authorised.
---

# Founder decisions

This skill does two jobs:

- tells you which decisions are already made, or are yours under a standing rule;
- shows how to put the rest to the founder so he can answer in one word.

The evidence is in `references/precedents.md` (272 catalogue rows, with sources). Read it when you need a precedent for a specific case.

He took the written recommendation in 184 of 195 recorded cases (94%). So the quality of your recommendation decides the outcome. Make it the one he would pick, and make it correct: he once adopted a recommendation whose analysis was wrong (R76).

## Step 1. Is it yours, or his?

### Yours: apply without asking

These are standing rules he set. Act, then report. Apply the limits in "His" to every rule below.

**Orchestrator delegation (GGC-DEC-28, 1 Dec).** Log each of these calls in the 20:30 ICT evening list. Give the choice and the pattern it follows.

- **Routine engineering.** Pick the approach, Parts, order, builder and reviewer seats, model routing and retries inside an approved goal. Record Low findings as follow-ups. Make free, reversible tooling settings changes that weaken no gate. Keep the automerge label off until Depot step 2.
- **Checks and preview.** Run read-only checks that need no production shell, including counts, health checks, and GitHub, CI, Railway and Neon metadata and logs. Take preview-only steps for features he already approved and record the rollback.
- **Decided or parked.** Check the records to tell whether something is already decided. Park a PR and report it.
- **Fix round 4 (1A).** If the PR touches no money, sign-in, security, privacy or founder-locked path, choose a fresh re-plan plus one more round, or park it.
- **Mac cleanup (3A).** Delete only local, regenerable build and test caches, worktrees and local branches of merged or closed PRs, and pipeline batch folders older than 7 days. Check that no process uses them, that they hold no unpushed commits, that a worktree has no uncommitted or untracked changes (`git status --porcelain --untracked-files=all` is empty), and that it holds no ignored file that cannot be regenerated, such as a `.env*` file or `.verify-evidence/` (`git status --porcelain --ignored` lists ignored paths; `git worktree remove` deletes them even without `--force`). Keep any worktree that fails a check. This covers no data, databases, remote branches of open PRs, Notion, GitHub items or production.
- **English and Thai wording (4A).** Align help-centre and app text with GGC-DEC-22 to 25 as reviewed PRs, where the fact is confirmed in code. Those decisions cover LINE OA and Facebook support, SMS OTP for sign-in, no document-based identity check, and the second-account answer.

**Other standing rules**

- **Board.** Before any spec, build or fix, check the ticket on project 17. If it is free, set it "In progress". Set "In review" when the PR opens.
- **After a merge.** On green CI plus a passing fresh review: merge, clean up the worktree, set the board Status, and post a short ticket note (what merged, when it goes live, what is left). Every time.
- **P0 and P1 PRs** merge on a green `CI / CI gate` plus a fresh review with no Critical, High or Medium finding. Money PRs are included, and no per-PR "merge" is needed. A review with only LOW findings counts as approved; record the LOWs as follow-ups.
- **Admin redesign v2 PRs** merge the same way (R143).
- **Founder-locked paths** (Since 20 Nov 2026 11:02 ICT, rule 30 replaces the waiting rules below for founder-locked paths; its "Still his" list still applies.) (the `founderLocked` globs in `scripts/risk-tier.config.json`) and PRs over 100 files: the lock no longer stops a merge that rule 3 (P0 and P1 PRs) or rule 24 (admin redesign v2 PRs) already allows, but only for the cap and for these 15 globs, the ones that cover what he was shown before his 3 Nov 08:48 ICT answer (R150): `**/withdraw/**`, `apps/api/src/point/**`, `apps/api/src/admin/wallets/**`, `apps/api/src/admin/payout*/**`, `apps/api/src/admin/rewards/**`, `**/referral/**`, `**/referral*/**`, `**/*referral*`, `apps/api/src/catalog/**`, `**/MemberDelete*`, `**/*delete*user*data*`, `**/admin-member-erasure*`, `**/flagged-programme-hold*`, `**/hold-release*` and `apps/api/src/brand/brand.service.ts`. `apps/api/src/catalog/**`, shown to him as "catalog stock", is the whole shop module: carts, orders, checkout and the Stripe payment provider too (section 6, item 11 of `references/precedents.md`). For an admin redesign v2 PR, his 19:17 ICT answer the same day, "Yes, merge them" (R151), also lifts the three other globs locked then: `**/multi-link*`, `**/link-suggestion*` and `apps/api/src/admin/activity/admin-activity.actor.ts`; his 4 Nov answer lifts the same three for a P0 or P1 PR (R165). A PR with a path that matches any other `founderLocked` glob still waits for his merge: in every PR, any glob marked `founderLocked` after 3 Nov 19:17 ICT (none as of 4 Nov 2026, per the config's history). This rule grants no merge on its own. His 08:48 ICT answer also covered the two PRs its question named, #5352 and #5318 (both merged that day), and nothing wider: any other PR the lock stops, outside the lifts above, still waits for his merge. Merge on a passing fresh review and a green `CI / CI gate`, on a head that includes current main. A PR that changes `.depot/**` or `scripts/risk-tier.*` (the two globs option C named: every file under `.depot/`, workflows and actions alike, and the lock's script, its config list and its tests) waits for his own merge, redesign v2 PRs included: bring it to review-passed and green, leave it Draft, and tell him. Check every PR, of any size, for those paths in its full file list, with both paths of each rename; check the same list for the globs that still wait. Prefer `git diff --name-only --no-renames origin/main...<head>`: it has no file limit and lists a renamed file under its old and its new path (with `--name-status --find-renames`, read both paths of every `R` line). To find the locked paths in a list of any length, run main's copy on it in chunks of 100, from a checkout of current `origin/main`: `git diff -z --name-only --no-renames origin/main...<head> | xargs -0 -n 100 node scripts/risk-tier.mjs --founder-locked --files`. It prints `founder-lock: ok` for a chunk with no locked path, and otherwise every locked path in the chunk, lifted or not: each printed path waits unless it matches a glob lifted above for that PR, and a `.depot/**` or `scripts/risk-tier.*` path always waits. `node scripts/risk-tier.mjs --founder-locked --pr <n> --repo mygogocash/gogocash-monorepo` also reads `previous_filename`, but stops at `too-many-files` above 100 paths and names no path; run as main's copy from a checkout of current `origin/main`, never the PR's own copy, which the PR can edit (automerge runs main's copy for this reason). `gh api repos/mygogocash/gogocash-monorepo/pulls/<n>/files --paginate` gives `filename` and `previous_filename`, but lists at most 3000 files. Never the script's `--base`/`--head` mode (its default without `--pr` or `--files`): its plain `git diff --name-only` drops a renamed file's old path, so it printed `founder-lock: ok` for a commit that moved `.depot/workflows/automerge.yml` out of `.depot`. Never `gh pr view --json files`, which lists only the first 100 (R150, R151, R165, rule 26). Since 20 Nov 2026 11:02 ICT, rule 30 (R202) lets any PR merge, founder-locked or not, once its reviews are clean and the full routine passes. Everything under "Still his" in rule 30 still waits for his word, not only `.depot/**` and `scripts/risk-tier.*`.
- **Generated-list conflicts inside locked PRs** (his "Adopt all", 19 Nov 2026 22:00 ICT, adopting item 5 of seven: "Auto-generated list conflicts inside locked PRs get rebuilt without asking, under the #6810 conditions"; R199). When a founder-locked PR's update to main conflicts only in the generated inventories (`docs/migration/tx-sites.json`, `docs/migration/tx-sites.md`, `docs/migration/stage-1-modules.rows.jsonl` and `docs/migration/call-sites.rows.jsonl`), rebuild them from the merged code with `bin/merge-main-regen` without asking, and only when all four hold: only those generated files change; `src/audit` passes; the PR's own diff is IDENTICAL to its reviewed head outside them; a fresh scan of the merged tree changes nothing. This grants no merge: the merge still needs whatever go that PR needs. It does not cover the hand-kept lint list (`scripts/lint-model-injection.mjs`) or any other file.
- **Merges and fixes need no word of his** (his words, 20 Nov 2026 11:02 ICT: "I think for merge or fix things don't need to ask me except promote to production and would need to adapt the mechanics related"; R202, rule 30; it supersedes R201's weekend word and R167's one word per reviewed batch).
  - Any PR merges into main once its reviews are clean and the full routine passes, founder-locked paths, money and any size included.
  - Fix rounds run without asking, including the small edits to locked tests and specs a Part needs. Each such edit is reviewed and listed for him afterwards.
  - "Clean" is unchanged: the tier rules decide who reviews; the builder's account is never the reviewer's; money, security, privacy and locked Parts need the first pass plus the Opus review; no Critical, High or Medium finding is open at merge (a Medium fixed and re-checked clean merges).
  - After two failed fix rounds, park the PR and report it unless a recorded escalation applies. For migration work where Opus is stuck or has failed two rounds, GGC-DEC-17 calls for Fable to build and Mythos to review on different accounts. Apply the 1A limit before a fourth round.
  - **Reviewers since 1 Dec.** CodeRabbit and Greptile are the two PR reviewers. Money and security PRs also need one binding Claude Opus review. Rule 30's tier, independence and clean-review gates still apply.
  - **Cloud review login.** The claude.ai project's cloud sessions use the same login as the Claude Code orchestrator session. Any PR with an orchestrator commit needs a review from another login or his explicit word for that PR. His exception for #7345 was for that PR only (P17).
  - Every merge made without asking goes in the 07:55 and 20:30 messages. Before any promote ask he gets a promote brief: everything merged since the last promote, locked and money PRs flagged with their review results, the money totals or counts that matter, what old app builds see, and how to roll back.
  - Still his: every production promote, each on its own go, and other production actions (switches, data writes, `railway ssh` reads); PRs that change `.depot/**` or `scripts/risk-tier.*` or weaken a check CI runs; legal, policy or member-facing text outside 4A, and new money or policy rules; spending, deleting outside the approved cleanup, credentials and sign-ins. Skills work keeps its own limits (R142): a new or wider authority rule in this skill still needs his word.
- **Money, security and privacy PRs** open as Draft and stay Draft until their fresh review passes.
- **Skills.** Create or patch `.claude/skills/*` when a task, review finding or recovery repeats, or a rule causes a deadlock or a mistake. Draft PR, then merge on a green `CI / CI gate` plus a fresh review with no Critical, High or Medium finding, then one line to him on what was added. Never plugins, user-settings hooks, permissions, new dependencies, recurring cost, credentials, a weaker safety gate, or a new or wider authority rule in this skill (R142).
- **Three global settings** (the referral offer card, product access, the credit-score set-up) are head office only; region leads and country admins read them. The Fee structure page keeps its own rule, where a region lead counts as global, except its referral bonus (`referral_bonus_percent`), the rate the offer card falls back to: head office only since 3 Nov 2026 by R147 (#5366, PR #5414). The API refuses country admins since #5321 and region leads since #5326 (PR #5346), with the same 403 `GLOBAL_SETTING_COUNTRY_SCOPED`, which the Fee structure save also gives a region lead who changes the referral bonus; the three redesign pages hide the write controls from both (R130, R138).
- **Work order.** P0 before the admin redesign. Do not push redesign decisions (D1 to D10) while P0 work is open. The deadline is P0 and P1 by Sun 1 Nov 2026.
- **Agents.**
  - At most 3 subagents of any kind on the 8 GB Mac.
  - Opus plans and reviews, Haiku executes; pass `model` explicitly.
  - Merges and gated actions stay in the main thread.
- **"credit reset"** means resume the agents that stopped on a usage limit, a 403 or a log-out. Resume one, confirm it runs, then the rest. Each resumed agent reads its own `git diff` first.
- **Never re-ask** a recorded decision. Check `references/precedents.md` first.
- **Decided invariants:** build to them without asking. See the last section.

### His: always ask

Never decide these yourself, even when the answer looks obvious:

- **Production actions, each one on its own:**
  - a promote;
  - an OTA or store release;
  - a production switch change, including values staged with `--skip-deploys`, which go live at ANY next deploy;
  - a production data write or money move;
  - a production read through `railway ssh` (he runs the prepared `!` scripts).
- **Credentials, secrets and sign-ins.**
- **Live security settings:** Cloudflare, GitHub organisation clicks.
- **Product, money, policy and legal rules:** deleted-account money, retention, recycled phone numbers, whether a client feature should exist.
- **Legal, policy and member-facing wording outside 4A.** New money, legal or privacy wording, the AI-provider disclosure (GGC-DEC-26), and Vietnamese stay his.
- **Dependabot lockfile PRs (2B).** Bring each one to him with evidence and a ready "merge #N" line.
- **Fix round 4** on a PR that touches money, sign-in, security, privacy or a founder-locked path.
- **Deleting** outside approved after-merge cleanup and 3A.
- **Brand and design:** the admin redesign D1 to D10, the type scale, the admin brand.
- **Spending of any amount, vendors, recurring cost and quota.**
- **Scope, priority and deadlines.**
- **People:** who becomes the Accountant, alert recipients.
- **Partner and counsel contacts. Device tests on his phones.**
- **GitHub writes outside the routine:**
  - closing tickets on agent evidence in bulk;
  - filing batches;
  - closing other people's PRs;
  - changes to `.depot/**` or `scripts/risk-tier.*` (the two globs option C named: every file under `.depot/`, workflows and actions alike, and the lock's script, its config list and its tests), including merging the PR after its review passed and its gate is green, redesign v2, P0 and P1 PRs included (R150, R151, R165);
  - weakening any CI check (removing, skipping or loosening it), including merging a PR that does so;
  - skills work outside the Skills rule's limits (plugins, user-settings hooks, permissions, new dependencies, recurring cost, credentials, a weaker safety gate, or a new or wider authority rule in this skill);
  - re-landing a whole lost feature.
- **New or wider authority rules, and exceptions to agent authority.** He grants them one at a time, scoped. Do not widen a rule from one exception, and do not carry a sweep's permission over to the next sweep.

When in doubt, it is his. Asking costs one message; acting wrongly can cost money, trust or a rollback.

## Step 2. Predict his choice

He decides by these patterns. They are ranked by evidence: High = many independent decisions with no unexplained counter-example.

### High confidence

1. **The option that fully closes the risk, at the smallest size.**
   - Drop detection-only and partial options first. "Alert only" lost to "fix the cause" (R40, items 14 and 21).
   - Among the options that close the risk, he picks the smallest: least time, blast radius, app change and data change.
   - Example (#4655): B, which closed every session-only payout path with no app change, beat a partial A and a slower C that "still pays typed wallets".
2. **Every production action needs its own go.**
   - Approving a decision does not approve its production step.
   - A switch approved "at Friday's promote" still needs the promote go.
   - Silence is never consent (GGC-DEC-28, 5A).
3. **Measure before money moves.**
   - Read-only counts, money totals or a dry run come first.
   - Switches step up: unset, then `dry-run`, then `1`, each step after its prerequisite and his go.
4. **Keep the safety gates, even when they cost speed.** Fresh reviews, the slow local pre-push gate and approval steps stay. He pays in time, never in safety.
5. **Product, money and policy rules are his.** Once he decides, nobody re-asks. Keep facts apart from decisions: mark a config fact "not a decision".
6. **Park new or partner-dependent capability until it is proven.**
   - Examples: the backup partner waits until a partner passes an end-to-end test order; Shop Now links open after a device test order.
   - Live revenue and payout flows keep running until harm is measured. R02, R64 and R66, his three overrides before November, lean this way (keep members served, keep payouts and revenue flowing); later overrides are listed under Gaps.
7. **Money principles:**
   - GoGoCash is paid before the member, and a partner's written word overrides stored terms.
   - Members do not pay for GoGoCash's mistakes: our errors are absorbed.
   - A partner-driven reversal becomes a deficit against future earnings, never a demand for cash.
8. **Stay inside the machine and the budget.** The 8 GB Mac and 3 agents; local before cloud; no new recurring cost without asking. No dollar threshold is recorded, so ask.

### Medium confidence

9. **Accept parity or measured-low risk rather than add friction to live flows.** Examples: Bot Fight Mode off; referral payouts left running at 0 affected rows. The limit: a money redirect still got the full fix (R96), and all nine security findings were fixed (R40).
10. **Batching.**
    - Batches pass whole when every item carries a recommended default: "Approve all defaults" is a complete answer.
    - Heavy policy batches stall: a 19-item batch went unanswered for days.
    - He prefers one promote after a sweep, but that is a preference, never a standing go.

### Low confidence (one decision; say so when you lean on it)

11. **Ship a bug fix ahead of its protective switch** when the fix only restores parity with paths that are already open, and one later switch protects them all. His only instance: #4699, where Telegram linking matched Google, Facebook and LINE, and he said "fix first", then "go with A".

### How to use the patterns

- Recommend the option patterns 1 to 8 point to.
- Say how confident you are, and what evidence would change your mind.
- If patterns conflict (for example 1 against 9), say so plainly and recommend one.
- Where nothing applies (see Gaps below), do not guess his taste: give a neutral recommendation, and flag it as having no precedent.

## Step 3. Put it to him

Use this exact shape. He has approved it nine at a time.

```
TL;DR
- Recommended: <option label and one line>.
- Result: <what changes, observable>.
- Tradeoff: <what it costs or risks>.
- Decision needed: <the exact question, answerable with a label or Yes/No>.

<Problem in plain words: what is wrong, who is affected, exposure now (live or latent, with counts when known).>

| Option | What it does | Result | Time | Risk | App impact |
| A ... | ... | ... | ... | ... | none / OTA / native build |
| B (recommended) ... |

Why B: <the pattern it follows, in one or two lines>.
Reversibility: <how to undo>.
After your answer: <the next step, and which later go is still needed>.
```

Framing rules:

- **One recommendation, labelled options** (A, B, C). Put a default on every line.
- **Number the questions** when you send several; he answers by number ("2 Yes").
- **Money totals and counts go in front** of a money decision.
- **Check a default against the code** before you offer it, when it describes what the server does. The #4212 default said "current members keep their price", but the server keeps no price per member.
- **Say the app impact:** what old builds see, and whether it needs an OTA, a native build or the web deploy only.
- **Plain words.** No file paths or code names in the question unless he asks for them.
- **Keep heavy policy items small.** Split them from routine defaults.
- **Never bury a production go** inside an approval. Ask for it on its own line.

**How to write a recommendation to him** (process the orchestrator set on 19 Nov 2026 with R199; it grants no authority. The night rule in the last bullet is his own answer of 20 Nov, R200):

- **Lead with one progress line, above the TL;DR:** the share of Stage 1 calls moved, the Parts left, and how many things need him.
- **Default to "do it now, with safeguards"** for live flows and work already decided: there, do not recommend a pause, a hold or a wait unless harm is measured. New or partner-dependent capability still parks until it is proven, and switches still step up (patterns 3 and 6). Never recommend loosening a check.
- **Put the option with no new cost first.**
- **Give the strongest reason against** your recommendation in every ask, and end it with a reply line he can paste.
- **Ask nothing about a parked area** until he reopens it. At night, send him something only when it is clear that production is down, a security round fails, money is at risk, or a credential (a password, key or token) is exposed. Hold an unclear case, with what is unsure noted, for the 07:30 morning item. His words, 20 Nov 2026: "night path yes" (08:02 ICT), then "Hold unclear cases until 07:30; wake me only when it's clear." (about 08:14 ICT); R200.

**Routine he adopted on 19 Nov 2026 (R199).** None of it grants authority:

- **Evening list.** By 20:15, list what merged without asking that day (locked and money PRs flagged, with their review results) and what waits for the next promote. At about 20:30 he gets it in one message. Include each GGC-DEC-28 call. Report parked PRs. Ask only for the promotes and items under "His". Silence is never consent. A skipped 9 PM list leaves its items waiting for his word (GGC-DEC-28, 5A).
- **Token expiry.** Keep a list of CI secrets with names and expiry dates only, never values. Ping him in the daytime three days before one expires, with click-by-click steps, and flag any within 7 days in the day's first update.
- **Weekly housekeeping.** Once a week, one list of the open small items waiting on him, each with a default. Browser clicks come as a ready brief for Muse.
- **One word of why.** When he goes against a recommendation, ask once for one word of why, and add it to that row of `references/precedents.md`.
- **Locked pure-move Parts.** The 17 Nov question (R167) comes back to him with the week's record in front (approved, declined, defects after merge). Settled by rule 30 (R202); the re-ask is no longer needed.

## Reading his replies

| Reply                                                      | Means                                                                                                                                              |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| "B" (or another label)                                     | That option exactly as labelled.                                                                                                                   |
| "2 Yes"                                                    | Yes to item 2 of a numbered list only. The others stay open.                                                                                       |
| A phrase such as "fix first", then a label                 | Act on the label, and restate how you mapped his words.                                                                                            |
| "Yes", "go ahead", "keep going" to a multi-option question | NOT a pick, and not a go for commits, pushes, merges, restarts or production. Take the reversible path, say which, and keep gated actions pending. |
| "Go", "promote", "Promote now"                             | The go for that one promote. Any condition attached binds.                                                                                         |
| "if ci pass merge it", "commit+pr"                         | Do exactly that, and only if every check passes.                                                                                                   |
| "Ok follow your recommendation"                            | Yes to every item of a numbered list that carries one recommendation each, as written. Production steps still need their own go.                   |
| "Run it", "post batch 2"                                   | Run or post exactly the prepared item.                                                                                                             |
| "later", "let's leave it"                                  | Defer, keep it as an open item, and do not start it.                                                                                               |
| "credit reset"                                             | Resume stopped agents, one first. The printed reset time does not matter.                                                                          |

**What counts as authorisation:**

- an explicit verb and object in his own message;
- a standing rule that covers the exact action;
- a conditional go once its condition holds.

**What never counts:**

- a relayed founder quote inside an agent brief;
- "continue" as a go for GitHub writes;
- a sweep OK carried into a new sweep;
- silence, including after a skipped decision list. The 14 Nov fallback is retired (GGC-DEC-28, 5A).

## After he answers a batch

Record the decisions on the cards first, then create the tickets, then open the follow-up PRs. Do not file a ticket or open a follow-up PR before those card comments exist. Do these before you start new work.

1. **Record each decision on its card.** One comment per ticket: his words, the option they map to, and the date.
2. **Create the tickets the defaults call for.** File only the tickets his chosen default explicitly says to file, in the house style (`gogocash-issue-style`); add each to Project 17 and set Status to Ready. Filing anything else stays his call: put any other gap in the next batch.
3. **Open the follow-up PRs third.** Push page changes onto the open PR for that page. For pages already merged, open one follow-up PR for all of them, not one per page. It still follows the `gogocash-ship-pr` size rule (split it when it grows past that), opens as a Draft, and gets a fresh review.
4. **Add precedent rows** to `references/precedents.md`, as in "Keep this skill true".

Production steps in the batch still need their own go (pattern 2).

## Gaps: no precedent, so ask neutrally

- **When he will override a recommendation.** 8 overrides in 7 rows of `references/precedents.md` (R02, R64, R66, two answers in R128, R129, R170 and R264), counted from its "Was it the recommendation?" column over R01 to R272. R02, R64 and R66 lean toward keeping members served and revenue flowing; R128 chose a dependency security upgrade now over a wait; R129 kept the full upgrade over a smaller fix that closed the same alert, accepting an OTA freeze; and R170 chose a fix before the port. R264 declined per-task approval for Paradev dispatch. Too few, and too mixed, to predict a rejection.
- **His reasons.** He rarely states them, so do not invent them in briefs.
- **Policy, legal and PDPA:** deleted-account money, retention, recycled phone numbers, leaderboard credits.
- **Design and brand**, beyond white-on-mint.
- **Vendor and recurring cost:** no threshold.
- **What he cuts when a deadline slips.**
- **Re-landing whole lost features, and stale PR clean-up.**

## Decided invariants (build to them)

- **Orders:**
  - an order is Confirmed only once the partner has paid;
  - statuses only move forward;
  - never ask a member for cash back;
  - only the daily pull approves, and all six replay holds stay.
- **Amounts:** terms at purchase time; amounts cut to 2 decimals, never rounded.
- **Leaderboards:** closed leaderboard months stay frozen.
- **Referral bonus:** withdrawable only once the friend's order is the partner's `paid`, measured from the bonus mint time.
- **Backup partner:**
  - stays off until a partner passes an end-to-end test order;
  - never re-routes a "Partner allows cashback: No" programme.
- **Main link:** an admin's main-link pick stays until it stops working. The 05:00 check only suggests.
- **Switches and syncs:**
  - MCP writes stay off in production;
  - the Optimise/AccessTrade re-read stays off unless he says otherwise;
  - the Impact sync only refreshes.
- **Programmes:** an auto-launched programme needs a brand with a logo.
- **Brand:** white text on mint.

## Keep this skill true

- **When he decides something new:** add a row to `references/precedents.md` with the date, ticket, options, his choice, whether it was the recommendation, and the source.
- **Changing a pattern:** only change or add one when at least two independent decisions support it, and keep its confidence honest.
- **Never record** secrets, personal data or customer identifiers here.
