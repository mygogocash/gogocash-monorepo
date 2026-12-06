---
name: gogocash-card-delivery
description: >
  Deliver many Project 17 cards on mygogocash/gogocash-monorepo in parallel:
  live check, claim, build as a Draft PR, fresh review, fix rounds, merge only
  on a passing review plus a green CI gate on the exact head, then record it
  on the card. Bundles the workflow templates and shell scripts that delivered about
  30 cards on 1 and 2 Nov 2026. Use when the founder says "work through the
  board", "develop the cards in view N", "parallel development", "merge when
  reviews pass", "credit reset" or "resume the agents", or when many card
  agents must be launched, recovered after a usage limit or reboot, or closed out.
---

# Card delivery: many cards in parallel

This skill is the pipeline around the per-card loop. It does not repeat it:

- claim lock, ticket status comment, `Part of #N`: `gogocash-solve-issue`;
- commit, push, PR body, merge on green, cleanup: `gogocash-ship-pr`;
- what is yours to decide, and how to batch questions: `gogocash-founder-decisions`;
- filing follow-up tickets: `gogocash-issue-style`.

Scripts and their usage lines: `scripts/README.md`. Evidence: 41 PRs and about
120 fresh reviews on 2 Nov 2026 (#5307).

## 0. Durable session folder

A reboot wipes `/private/tmp`, and with it the run map and any script a
resumable run needs. Work from a durable folder. Run this block from the
primary checkout; it is safe to run again, because it never overwrites
`env.sh`, the script copy or the run map once they exist:

```bash
S="$HOME/gogocash-pipeline/<session>"; mkdir -p "$S"
# env.sh sets the variables again in every later Bash call. The label is [a-z0-9._-], 50 chars max.
[ -s "$S/env.sh" ] || printf '%s\n' 'export CARD_CLAIM_LABEL="claimed:claude-<session>"' \
  'export CARD_SCRATCH="$HOME/gogocash-pipeline/<session>"' > "$S/env.sh"
. "$S/env.sh"
[ -e "$CARD_SCRATCH/closeout.sh" ] || cp -R .claude/skills/gogocash-card-delivery/scripts/. "$CARD_SCRATCH/"
[ -s "$CARD_SCRATCH/card-runs.tsv" ] || printf 'card\tkind\ttask\trun\tpr\tnote\n' > "$CARD_SCRATCH/card-runs.tsv"   # the run map
```

Exports do not last from one Claude Code Bash call to the next: start each
call that uses the scripts with `. ~/gogocash-pipeline/<session>/env.sh`.

Launch workflows from the copy, never from the checkout, where a pull changes
the bytes under a resumable run. To take a newer script from the checkout,
copy it in under a new name (`card-build-v2.js`) and record the version in the
run map. Log every launch in the run map (card, version and mode such as
`fix-v2 resume`, task id, run id, PR, note).

Cards in view N: read the view's filter, then list its Ready items.

```bash
GH_TOKEN="$(gh auth token --user KunanonJ)" gh api graphql -F o=mygogocash -F p=17 -F v=<N> --jq .data.organization.projectV2.view \
  -f query='query($o:String!,$p:Int!,$v:Int!){organization(login:$o){projectV2(number:$p){view(number:$v){name filter}}}}'
GH_TOKEN="$(gh auth token --user KunanonJ)" gh project item-list 17 --owner mygogocash --limit 200 --format json --query '<filter> status:Ready' \
  --jq '.items[] | [.content.number, .status, .content.title] | @tsv'
```

## 1. Card lifecycle

| Step | Who | How |
| --- | --- | --- |
| Live check | main session | `python3 card-check.py <n>...`. A board export from earlier is stale; check right before claiming. A multi-part card: `CARD_OWN_PRS=<pr>,...` lists this session's open PRs on it, which then do not make it TAKEN |
| Claim | main session | the claim label plus Status In progress (below), then check again |
| Build | `card-build.js` | live check again, test-first build, Draft PR, status comment, Status In review |
| Fresh review | workflow | Opus, rubric in section 3; with `reviewer: "auto"` the bot gate first (section 3a); report in `$CARD_SCRATCH/cards/<n>/` |
| Fix rounds | workflow | up to 2 in `card-build.js`; more with `card-fix.js`, capped at review round 6 (`maxRound`) |
| Merge | main session only | `closeout.sh`: our claim on the card, PASS on the reviewed head (with `--reviewer bots`, closeout runs `bots-verdict.mjs` itself and needs its PASS on that head, section 3a), `CI / CI gate` `completed success` on that head, merged with `--match-head-commit` |
| Close out | `closeout.sh` | card note once; Status In review, or Done and closed with `--close-card`; `awaiting-founder-proof` when a proof is pending; claim removed with the card's last open PR; branch and worktree cleanup |

Start a card only when its Status is Ready (or Backlog with a refined spec),
with no other `claimed:*` label, no assignee, no open PR naming it, and no
recent "working on it" comment. Otherwise skip it and say why.

```bash
R=mygogocash/gogocash-monorepo   # the default gh account cannot see the repo: pin KunanonJ
GH_TOKEN="$(gh auth token --user KunanonJ)" gh label create "$CARD_CLAIM_LABEL" --repo $R --color FBCA04 --force \
  --description "Card claim lock. Remove when the PR merges or the claim is abandoned."
GH_TOKEN="$(gh auth token --user KunanonJ)" gh issue edit <n> --repo $R --add-label "$CARD_CLAIM_LABEL"
GH_TOKEN="$(gh auth token --user KunanonJ)" gh project item-edit 17 --owner mygogocash \
  --url https://github.com/$R/issues/<n> --field Status --value "In progress"
python3 "$CARD_SCRATCH/card-check.py" <n>   # another claim appeared: remove only yours, skip
```

Launch, with absolute paths and `main` set to the primary checkout:
`Workflow({scriptPath: "<CARD_SCRATCH>/workflows/card-build.js", args: {card, title, main, sp: "<CARD_SCRATCH>", claimLabel, reviewer: "auto"}})`.
`reviewer: "auto"` follows the founder's decision of 1 Dec 2026 ("CR review: A": Opus
reviews only risky PRs; section 3a). Leave it out, or pass `"opus"`, for an Opus review
every round. For the next part of a multi-part card, add `ownPrs: [<this session's open PRs on it>]`.
Merge only under the founder's words for this run ("merge when reviews pass")
or a standing rule in `gogocash-founder-decisions`: P0 and P1 PRs, admin
redesign v2 PRs (R143) and skills PRs (R142) merge on a green `CI / CI gate`
plus a fresh review with no Critical, High or Medium finding (for a skills PR,
then one line to the founder on what was added). A PR the bot gate passed
(`reviewer: "bots"`) merges on the same green gate plus no open CodeRabbit
Critical or Major, Greptile P0 or P1 or Qodo "Action required" on its head
(founder decision, 1 Dec 2026). Otherwise stop at PASS and
report. Write the card note from this template (keep every line; the
proof check looks for the last one), then run
`closeout.sh --reviewer <reviewer> [--close-card] <pr> <card> <reviewedHead> <note> [<run>...]`,
where `<reviewer>` is the result's `reviewer` (`opus` or `bots`).

```markdown
**Merged in #<pr>** (`@MERGE@`): <what merged, in one or two lines>.
- Live: <when it reaches preview and production, or "on main only">.
- Follow-ups (Lows): <each Low from the passing review, or "none">.
- Not done / needs a human: <the founder or device check still owed, or "nothing">.
```

- `reviewedHead` is required. The workflows return it only for a PASS (`null`
  with `final: FAIL`); a head that moved after the PASS needs another review.
  Any refusal after the guards puts the PR back to Draft; if that fails, the
  script says `IS STILL READY` and exits 7: run
  `GH_TOKEN="$(gh auth token --user KunanonJ)" gh pr ready <pr> --repo mygogocash/gogocash-monorepo --undo` at once.
- The PR must cite the card by the one rule `closeout.sh` and `card-check.py`
  share (`scripts/tests/citations.json` pins both): its body says
  `Part of #<card>` or a closing keyword (`Closes`, `Fixes` or
  `Resolves #<card>`), or its title ends with `(#<card>)`. A plain mention, a
  link or a branch name does not count.
- Cite with `Part of #<card>`. GitHub closes the card when the merged PR names
  it with a closing keyword (in its body, its title or a commit message, which
  the squash message carries) or links it under Development. `closeout.sh`
  refuses such a PR before marking it ready (exit 5), unless `--close-card` is
  passed, no proof is pending, no other open PR cites the card and the card
  has no `p0`, `cashback` or `ledger` label (any case; option B). If this
  PR's merge closes a card that must stay open anyway (the card's latest close
  event names this PR or its merge commit), the script reopens it and reports
  the step FAILED (exit 6). A card that someone else closed (a sibling PR's
  close-out, the founder after the proof, a board workflow) stays closed, and
  its Status and labels are left alone.
- The same holds for any other ticket the PR names with a closing word (body,
  title or a commit message) or links under Development: GitHub closes it on
  merge, whatever card the PR cites (#6249 closed #5923 that way). Cite it with
  `Part of #<n>`. `closeout.sh` runs `close-guard.sh` on each such ticket and
  refuses the PR (exit 5, before it is marked ready, with the HOLD lines) when
  one is held or cannot be read, `--close-card` or not (#5494).
- Each `<run>` is a returned run's worktree prefix (`wf_124b419f-dde`) or one
  `agent-<id>`. Dirty, unpushed, locked or busy worktrees are kept.
- The card stays open by default with Status In review, as the board rule after
  every merge wants. Pass `--close-card` only when this PR finishes the card
  (the close table in `gogocash-solve-issue`). Either way the card stays open
  while another open PR cites the card. It also stays open, labelled
  `awaiting-founder-proof`, when the label is already there, or when this note
  or ANY comment on the card, whoever posted it and whenever, owes a founder
  or device check (a
  "Not done / needs a human:" line with anything but "nothing", or "awaiting
  founder/device", "device check", "Ticket stays open", "Still open on #N",
  "Still left on", "founder step", "Do not close" and the like; the full list
  is `proof_lines` in `closeout.sh`). No comment counts as settled:
  keeping a card open by mistake is cheap, closing it by mistake is not. The
  script prints each `proof owed:` line it found; once the check is done, a
  human closes the card. A close outside this script runs the same rule first:
  `close-guard.sh` (`gogocash-solve-issue`, step 6).
- A card labelled `p0`, `cashback` or `ledger` never closes from an agent, even
  with `--close-card`. It stays open, labelled `awaiting-founder-proof`, and the
  founder closes P0 and money tickets himself (founder decision 12 Nov 2026,
  option B, #5494).
- The claim stays while another open PR cites the card, and comes off with the
  last one. Every open PR is listed (GitHub search lags new PRs). When none of
  the PRs it names is this session's, remove the claim by hand.
- A partial failure exits 6; rerun the same command, and finished steps skip.
  A rerun after the merge also finishes the cleanup when another session has
  claimed the card since, without writing to the card. A rerun never reopens
  a card that someone else closed in the meantime.

## 2. Every PR is a Draft

cursor[bot] merges any green ready PR within minutes. On 1 Nov #5138 merged at
11:23Z, two minutes after its CI went green and before its fresh review came
back FAIL with 2 High findings; #5149 had to carry the fixes. A fresh review
gates every card PR, so each opens as a Draft (`--draft`), for the reason
`gogocash-ship-pr` keeps money, security and privacy PRs Draft. Only
`closeout.sh` marks it ready, right before it merges with `--match-head-commit`.

## 3. Fresh-review rubric

A separate agent that has not seen the build's reasoning, under the reviewer
rules (gh account prefix; no production, env, Railway or database access; no
merge, ready, push, label or board change; the avoid list; no load wait). It
writes `review-r<k>.md`, posts one PR comment, and returns the verdict and the
full head sha it reviewed.

- **Severity.** PASS means no Critical, High or Medium finding. Lows do not
  block; they are recorded on the card at close-out.
- **Live regression first** on protected or shared paths (withdraw, rewards,
  referral, auto-pick, sign-in, anything every request runs): what changes for
  a user who never touches the feature? #5196 added an unindexed `$or`/`$expr`
  scan to every account-deletion cancel; on #5139 a crafted 6 MiB body
  blocked the event loop for 200 ms.
- **Mutants.** Break each key guard and see a test go red; compare test counts
  with a clean run. Unpinned tests were the top finding (33 of 41 PRs).
- **Three time zones.** Run the touched test folders under `TZ=UTC`,
  `TZ=Asia/Bangkok` and `TZ=America/Los_Angeles`: CI runs in UTC, the Macs in
  Bangkok, and a negative offset catches other day-boundary bugs. #5186 and
  #5284 went red in CI under UTC.
- **CI gate on the head** (`gate.sh <pr>`). Red for a reason in the PR is High.
  A conflict with main is High, because CI never runs then (#5189). No run at
  all is High only once the head is 30 or more minutes old.
- **Two lenses for sign-in and money PRs**: pass `lenses: ["auth", "money"]`.
  Each round then runs one reviewer per lens. PASS needs every lens, and lenses
  that reviewed different heads stop the run for another review.
- **Sibling sites.** Most extra rounds came from fixing the one site named
  while its sibling failed next round. Fixers grep for the whole class.

The prompts also attack stale cache, races, mocks unlike the API, rounded
money, global-treated country roles and lost focus; per-page prevention lives
in `gogocash-admin-redesign-page`.

## 3a. Bot review gate (`reviewer: "auto"`)

Founder decision, 1 Dec 2026 ("CR review: A"): Opus reviews only risky PRs.
Any other PR may pass on CodeRabbit and Greptile plus the green CI gate.

- **Route**: `review-route.mjs --repo-dir <main> --ref origin/main --pr <n>`.
  Opus is the default. A PR goes to the bots only when every file is on the
  bots-only list (`BOTS_ONLY_GLOBS`: docs and markdown, tests, specs and
  their fixtures, the translation catalogs (`packages/i18n/messages/**` and
  JSON under `locales/`; the code in `apps/app/src/i18n/` fetches and stores
  data, so it goes to Opus), styles, images and fonts, the admin icons and the
  UI kit folders; no code file under `docs/` (`BOTS_ONLY_EXCLUDE_GLOBS`:
  js, mjs, cjs, ts, tsx, jsx, sh, py); from the public folders only images and fonts, so the
  service worker, app-link files, HTML shells and manifests go to Opus) and
  no check below fires. Kit files that show a secret,
  read the session, send a request, map a sign-in or money error, or show an
  amount (`KIT_OPUS_GLOBS`, by file and by name) still go to Opus, and so
  does kit or icon code whose added text sends a request, reads the session,
  stored data or the environment, writes raw HTML or builds code or a
  navigation, or spawns a process or loads a module (`KIT_LOGIC`:
  `document.write`, an iframe `srcDoc`, `new Function`, `window.open`,
  `Linking.openURL`, `location` assignments, `child_process`,
  `worker_threads`, `require(`, `import(`, a `node:` import), imports from
  outside a short UI allowlist (`KIT_IMPORT_PACKAGES`: react, react-dom,
  react-native and its svg and safe-area packages, motion, reanimated, the
  phosphor icons, tailwind-merge, clsx; plus files inside the kit folders by
  relative path or the `@/` or `@mobile/` alias, and style, image or font
  files; type-only imports count too, comments between `from` and the
  module string are skipped (`importSpecs`), a string ends only at its own
  quote, a module string with `?`, `#`, a backslash (a line continuation
  included), a quote, `$` or a line end is outside, so is a package path
  with `.` or `..`, and so
  is a kit file on `KIT_OPUS_GLOBS`;
  `kitImportsOutside`), names a
  test folder (`TEST_FOLDER_PATH`: `testing/`, `test-support/`,
  `__fixtures__/`, `__tests__/`, `lint-fixtures/`, which ride the list
  unread), or cannot be read. A test helper inside a kit folder is still read
  for `KIT_LOGIC` but may name other test folders, so a PR that changes only
  tests and plain helpers stays on the bots. Every SVG is read too, fail closed, since the admin build compiles
  SVGs into React components and an SVG opened on its own runs on the app's
  origin: it stays on the bots only when the text it adds uses plain drawing
  elements (`SVG_ELEMENTS`: `svg`, `g`, shapes, `defs`, `title`, `desc`,
  clip paths, masks, gradients, `stop`, `use` with a local `#id`) and known
  presentation or geometry attributes with no namespace prefix
  (`SVG_ATTRIBUTES`), with `url()` and `href` only to a local `#id`, no `=`
  inside a value (the added text may start inside a value an unchanged line
  opened), no character reference beyond XML's five, no markup in a comment,
  no `script:`, `data:` or non-local `url(` anywhere in the added text (a
  value-only added line has no `=` to read) and no more than 64 KB of it
  (`svgUnsafe`, linear on any input). Anything else, or an SVG that cannot be
  read, goes to Opus. Kit files that already import data, session,
  favourites or env code (the guide's `GuideShops`, `GuideServiceTile`,
  `useGuideFavoriteToggle`, and `designMixSamples`) are on
  `KIT_OPUS_GLOBS`, since a new call through an import they have adds no
  import line. Opus when any
  file is off that list, is founder-locked or risk tier high
  (`scripts/risk-tier.mjs`); matches a `.coderabbit.yaml` path rule that asks
  for the binding Claude Opus review; steers the reviewers, CI or agents
  (`.coderabbit.yaml`, Greptile config, `.github/**`, `.depot/**`,
  `.claude/**`, `.cursor/**`, agent hooks, `CLAUDE.md`, `AGENTS.md`,
  `CLAUDE.local.md`, `CONTRIBUTING.md` and `GEMINI.md` in any folder,
  `knowledge/**`, agent conventions in `docs/agents/`, and the founder-locked
  docs `.coderabbit.yaml` names: the signed money rule
  `docs/migration/money-rule.md` and `docs/legal/**`); is a
  migration, `.sql` or schema file, a migration script or in
  `apps/api/src/data-access/**`; or has a money, privacy or sign-in word in
  its path (`docs/` and `knowledge/`
  excepted). Bot findings whose prose names security, money, access
  control or abuse (rate limits, enumeration, denial of service) also go to
  Opus, whatever their severity. A PR that adds or changes a lesson
  (anything under `docs/agents/lessons/`) also goes to Opus: every agent
  reads its area's lessons before work, so a lesson steers the reviewers
  like any rule. An empty list, more than 300 files or any error also goes to
  Opus. The rules come from `origin/main`, never from the PR.
- **Verdict**: `bots-verdict.mjs --pr <n> --repo-dir <main> --trigger-greptile`.
  It routes the head it judged again, so a push that adds a money path after
  the first route gives OPUS, and a head that moves while it reads gives WAIT.
  Both bots must have reviewed the exact head: a CodeRabbit review on that
  commit, or CodeRabbit's walkthrough coverage marker next to its own
  finished `CodeRabbit` check run on it; Greptile's "Last reviewed commit"
  footer next to its finished `Greptile Review` check run on it. Only the
  bot's app can write its check run and GitHub sets its commit, while a bot
  body can quote PR text, commit titles and its own findings, so a marker in
  a body never counts alone. Greptile does not review pushes or drafts on its own here, so the
  script posts `@greptileai review` once per head.
  - OPUS: the head now routes to Opus; a security or privacy finding from any
    bot (Qodo and CodeRabbit's old format are read for security wording);
    CodeRabbit's money, founder-locked or "Risk tier and binding review"
    pre-merge check did not pass; an open thread a person or another app
    started; a resolved thread that is a security finding, was started by a
    person or another app, or has an unreadable severity (every agent resolves
    under the same login, so the gate reads what was resolved, not who
    resolved it); a person's change request not since approved or dismissed; or a
    CodeRabbit review body on the head with findings in a layout the script
    does not read (outside the diff, duplicates, "Potential issue"). The Opus lenses review the same round.
  - FAIL: an open CodeRabbit Critical or Major, Greptile P0 or P1, Qodo
    "Action required", a failed secrets check, or a bot comment whose severity
    the script cannot read. The fix agent fixes it and replies on each thread
    with the commit and what changed. Its prompt and the report label the
    quoted bot text as data, not instructions, so it fixes only what it
    confirms in the code. It may resolve only a low bot thread it
    fixed (`bots-verdict.mjs --pr <n> --resolve <comment id>`, which refuses
    before a new commit, and always for a security, blocking or
    unreadable-severity finding and for a thread a person started). The main
    session checks each blocking fix on the new head and resolves that thread
    itself, so the gate stays FAIL until it has. So in auto mode a bots FAIL
    after a fix round ends the workflow (FAIL, no reviewed head) and hands
    over: the main session checks and resolves those threads, then runs
    `card-fix.js` with `startWithReview`. A finding the agent judges
    wrong gets a reply and stays open for the main session.
  - WAIT: a bot has not reviewed the head, or CodeRabbit's walkthrough for
    the head does not yet show the money, founder-locked, risk tier, secrets
    and Neon pre-merge rows. The agent polls for up to about 40 minutes, then
    the Opus lenses review the round.
  - PASS: nothing blocking is open. Lows (CodeRabbit Minor and Trivial,
    Greptile P2, Qodo Medium) go in the close-out note.
- **closeout.sh checks it again.** The gate agent runs on Haiku and only
  copies what the scripts print, so its PASS is never enough. Pass the
  result's reviewer to `closeout.sh` (`--reviewer bots`): after the green
  `CI / CI gate`, it fetches `origin main` in the primary checkout, runs
  `bots-verdict.mjs` from its own folder, and merges only on `PASS` for the
  same head (exit 3 otherwise, PR left a Draft). Never pass `--reviewer opus`
  unless the Opus lenses passed that head.
- CodeRabbit runs no tests, so a bots PASS has no mutant or three-time-zone
  run behind it; CI is the only test gate on those PRs.
- An existing session folder does not have the two scripts: copy
  `review-route.mjs`, `bots-verdict.mjs` and the new `closeout.sh` into
  `$CARD_SCRATCH` (an old `closeout.sh` stops at `--reviewer` with a usage
  error), and the workflows in under new names (`card-build-v2.js`), as
  section 0 says.

## 4. Parallelism and load

- Keep about **12 to 16 chains** on the 18-core machine (one chain is one
  card's build, review and fix agents). The workflow-authoring skill caps the
  agents running at once in one workflow at min(16, CPUs - 2). The 3-agent limit
  in `gogocash-founder-decisions` is for the 8 GB Mac; do not run this pipeline
  there.
- **Models** are passed per stage: Opus reviews (the merge gate; with
  `reviewer: "auto"` only the PRs section 3a sends to Opus, and a Haiku agent
  runs the bot gate scripts, `botsModel`) and fixes (often money or sign-in
  paths). Builds default to Opus as feature work; pass
  `buildModel: "haiku"` for a mechanical card, as founder-decisions' "Haiku
  executes" asks.
- **Never wait for the load to drop.** With a dozen chains it never does, and
  agents that waited deadlocked. `gogocash-ship-pr` says the same since #5311,
  and every workflow prompt repeats it.
- **Agents push their own work**, at most 3 times in total, 2 minutes apart,
  and retry only when the gate fails on timeouts or flaky tests that pass
  alone (`gogocash-ship-pr` section 2). Then the agent stops and returns
  `pushed: false` with its commit sha and worktree path. Nothing pushes on an
  agent's behalf while it runs: a background push coordinator was tried and
  retired as unsafe.
- **After `pushed: false`** the main session pushes the commit from a clean
  tree, with the same 3-try limit, to the PR's branch
  (`GH_TOKEN="$(gh auth token --user KunanonJ)" gh pr view <pr> --repo mygogocash/gogocash-monorepo --json headRefName`):
  - a build, whose worktree is on the PR branch:
    `ship.sh <card> <worktree> <branch>` with no paths. It refuses main,
    preview, production and any `r<k>-fix-*` name.
  - a fix, whose worktree sits on `r<k>-fix-<card>`
    (`git worktree list | grep -- '-fix-<card>'`):
    `git -C <worktree> push origin HEAD:refs/heads/<PR branch>`. Never push the
    fix branch's own name, which makes a stray remote branch while the PR head
    stays where it was.

  Check that `gate.sh <pr>` shows the new head, then run `card-fix.js` with
  `startWithReview: true` and the next round.

## 5. Recovery

- **Usage limit ("credit reset", "resume the agents").** Resume one agent first
  and confirm it runs (a tool call lands, not another limit message), then the
  rest. Each resumed agent reads its own `git diff` before acting.
- **Reboot.** Source `~/gogocash-pipeline/<session>/env.sh` (step 0) and
  re-read the run map in `$CARD_SCRATCH`. A build that died with
  work in its worktree: `card-finish.js` with `worktree`, `branch` and a `state`
  paragraph from `git log`. A worktree with nothing in it: claim stays, launch
  `card-build.js` again.
- **`resumeFromRunId`** returns cached results only for the longest unchanged
  prefix of `agent()` calls; the first changed call and all after it run again.
  So never edit a script a resumable run still uses: copy it to
  `card-build-v2.js`, change the copy, and record the version in the run map.
- **A fix round stopped by a usage limit before its push.** Its worktree
  (`r<k>-fix-<card>`) still holds the work, often uncommitted. Do not start a
  new fix round in a fresh worktree; continue in place with a one-off copy of
  `card-fix.js` (call it `card-continue-fix.js`) that puts one agent first:
  1. a "continue" agent that works only in that worktree. Its prompt carries
     the state when it stopped (files changed, HEAD against the PR head) and
     the findings it was fixing. It re-orients (`git status`, `git diff`,
     `git diff --cached`,
     `GH_TOKEN="$(gh auth token --user KunanonJ)" gh pr view <pr> --repo mygogocash/gogocash-monorepo --json headRefName,headRefOid`,
     `git fetch origin pull/<pr>/head` and compare), merges the PR head first
     if someone pushed (never a force-push), keeps the earlier work where it is
     right, finishes each Critical, High and Medium finding RED then GREEN,
     verifies, commits `fix(<scope>): review round <k> findings (#<card>)`,
     pushes `HEAD:refs/heads/<PR branch>` and posts one fix comment;
  2. only when it returns `pushed: true`, the fresh review of round k + 1 and
     at most one more fix round, as in `card-fix.js`.
- **Workflow agents cannot be messaged.** Stop the workflow and relaunch.
- **Stuck in a load wait after its push landed** (`gate.sh` shows the new
  head): stop the workflow and run `card-fix.js` with `startWithReview: true`
  and `round` set to the next review round.

## 6. Conflicts

- The fix round merges `origin/main` when
  `GH_TOKEN="$(gh auth token --user KunanonJ)" gh pr view <pr> --repo mygogocash/gogocash-monorepo --json mergeable`
  says CONFLICTING (CI never runs on a conflicting PR), keeping both sides'
  intent. The prompts say so; do it by hand for a PR outside a workflow.
- Route-inventory counts: `apps/api/src/audit/api-route-inventory.spec.ts` pins
  route counts, so parallel server PRs conflict there. Set the count to main's
  number plus this PR's delta and re-run the spec; git can auto-merge the wrong
  number.

## 7. Cross-session rules

- Never remove or reuse another session's `claimed:*` label. `card-check.py`
  prints TAKEN for it; skip the card. `closeout.sh` refuses such a card, and
  its cleanup touches only the run prefixes you pass.
- Find live peer sessions with ListAgents where the harness offers it, and
  coordinate with SendMessage. Otherwise, and for sessions not listed, leave a
  dated note at the top of `~/gogocash-pipeline/queue.md`.
- A merge sweep (even under a blanket "if ci pass merge it") skips every Draft
  whose card carries another session's claim, and tells the owner instead. On
  2 Nov a sweep merged #5204 while its owner's review loop was still open; the
  next review found a Medium test gap, and #5271 had to follow.
- Merges stay in the main session. Workflow agents never merge or mark ready.

## 8. Follow-ups

- Record each passing review's Lows on the card in the close-out note, as
  follow-ups. File tickets for them only when the founder asks.
- Collect founder questions in `$CARD_SCRATCH/founder-questions-pending.md` and
  send one numbered batch with a default per item (`gogocash-founder-decisions`).
  After his answer: record each decision on its card, then file tickets, then
  build the follow-up PRs.
