# Card delivery scripts

Copy this folder to the durable session folder first (see `../SKILL.md`, step 0)
and run everything from the copy. Shared environment: `CARD_CLAIM_LABEL`
(`claimed:<session>`), `CARD_SCRATCH` (the durable folder), and the overridable
defaults `CARD_REPO=mygogocash/gogocash-monorepo`, `CARD_GH_USER=KunanonJ`,
`CARD_PROJECT=17`, `CARD_MAIN` (primary checkout). The gh token is passed to gh
calls only; `git push` uses gh's credential helper. The shell scripts are bash;
started from zsh or sh, they hand themselves to bash.

| Script | Usage |
| --- | --- |
| `card-check.py` | `python3 card-check.py <card>...`: live FREE or TAKEN check before a card starts; read only; exit 0 free, 1 taken, 2 error. `CARD_OWN_PRS=5313,5315` lists this session's open PRs on a multi-part card, which then do not make it TAKEN |
| `gate.sh` | `gate.sh <pr>...`: the head sha and the `CI / CI gate` state on that exact head (`none` when it has not started). A failed gh call prints `ERROR` for that PR, never `none`, and the exit is 2 |
| `ship.sh` | `ship.sh <card> <worktree> <branch> [<path>...]`: commit with `$CARD_SCRATCH/<card>.commit`, knip, push `HEAD:refs/heads/<branch>` at most 3 times in total, confirm; no paths means push only. The worktree must be on `<branch>`, the PR's branch (a build's worktree). Refuses main, preview, production, any `r<k>-fix-*` name, and a tree with changes left. A fix agent's commit is pushed with `git -C <worktree> push origin HEAD:refs/heads/<PR branch>` instead (`../SKILL.md` section 4) |
| `closeout.sh` | `closeout.sh --reviewer opus\|bots [--close-card] <pr> <card> <reviewed-head> <note-file> [<run>...]`: main session only; merge on our claim, the PASS head and a green gate (with `--reviewer bots`, also on its own `bots-verdict.mjs` PASS for that head), never when the merge would close a card that must stay open (a closing keyword or Development link); card note once (`@MERGE@` becomes the merge sha); Status In review (Done and closed with `--close-card`), `awaiting-founder-proof` when a proof is pending; claim removed with the card's last open PR; branch and worktree cleanup. Exit 7: not merged and still ready |
| `close-guard.sh` | `close-guard.sh [--note <file>] <issue>...`: read only; run before any close that does not go through `closeout.sh` (`gogocash-solve-issue` step 6, a batch, a sweep). `OK` only when no person step is owed, the issue has no `p0`, `cashback` or `ledger` label in any case (option B: the founder closes P0 and money tickets himself), and the newest comment by a person (bots skipped) says "Not done / needs a human: nothing"; `HOLD` with each reason otherwise: the label `awaiting-founder-proof`, or a line in ANY comment or in the closing note that `closeout.sh`'s `proof_lines` prints (extracted from it at run time, so both apply one rule). A CLOSED issue with a HOLD is a reopen candidate. Exit 0 all OK, 1 a HOLD, 2 usage or a read error |
| `review-route.mjs` | `node review-route.mjs --repo-dir <checkout> [--ref <ref> \| --working-tree] (--pr <n> [--repo owner/name] \| --files <path>...)`: read only; prints `{"route":"opus"\|"bots","reasons":[...],"files":n}`. Opus by default: bots only when every file is on `BOTS_ONLY_GLOBS` (docs, tests and fixtures, copy, styles and images, the UI kit) and no other rule fires. Opus for founder-locked or high-tier paths, `.coderabbit.yaml` Opus path rules, review, CI or agent config, database migrations, `.sql` and schema files and the data-access layer, and money, privacy or sign-in words in a path; any error, no files or more than 300 also Opus. The rules come from `--ref`, `origin/main` by default, so a PR branch's checkout cannot steer its own route; only `--working-tree` reads them from the checkout, for a local check of a rule change. Exit 2 only for bad arguments |
| `bots-verdict.mjs` | `node bots-verdict.mjs --pr <n> --repo-dir <checkout> [--ref origin/main] [--repo owner/name] [--wait-minutes M] [--trigger-greptile] [--report <file.md>]`: reads CodeRabbit, Greptile and Qodo on the exact head, routes that head again with `review-route.mjs` (Opus route gives `OPUS`, a head that moved gives `WAIT`), and prints `{verdict, head, reasons, blocking, lows, notes}`, verdict `OPUS`, `FAIL`, `WAIT` or `PASS` (`../SKILL.md` section 3a). Its only write is one `@greptileai review` comment per head with `--trigger-greptile`. `--resolve <comment id>` resolves the review thread that starts with that comment, after a fix. Exit 2 for bad arguments or a failed GitHub read |
| `workflows/card-build.js` | Workflow `args: {card, title, main, sp, claimLabel}`, plus `ownPrs` for the next part of a multi-part card: live check, build, Draft PR, fresh review, up to 2 fix rounds |
| `workflows/card-fix.js` | Workflow `args: {card, pr, round, report, findings, main, sp, claimLabel}`: fix, then re-review, 2 more rounds, never past review round `maxRound` (6); `round` is 2 or more, or 1 with `startWithReview: true`, which reviews first |
| `workflows/card-finish.js` | Workflow `args: {card, worktree, branch, state, main, sp, claimLabel}`: finish an interrupted build in its worktree, then review and fix |
| `tests/run-all.sh` | `tests/run-all.sh` (or `zsh tests/run-all.sh`): offline tests on throwaway repos with a stub gh, with the scripts started by bash and by zsh (git, jq, python3, node; the zsh passes are skipped when zsh is missing), plus the `node --test` suites of `review-route.mjs` and `bots-verdict.mjs`; run it after any script change. From a copy outside the repo (the session folder), set `REPO_DIR` to the primary checkout: the route tests need its rules, and a run with none, or with any test skipped, fails. CI runs it in the `delivery scripts · guards` job. `tests/citations.json` is the one citation table both `closeout.sh` and `card-check.py` are tested against |

A `<run>` is a workflow worktree prefix such as `wf_124b419f-dde`, or one exact
`agent-<id>` worktree. All three workflows also take `lenses` (for example
`["auth", "money"]` for sign-in and money PRs), `scripts`, `avoid`, `repo`,
`owner`, `project`, `ghUser`, `buildModel`, `fixModel`, `reviewModel` (each
`opus` by default), `coAuthor`, `reviewer` (`opus` by default; `auto` asks the
bot gate first, `../SKILL.md` section 3a) and `botsModel` (`haiku`). They
return `final` and, only for a PASS, the full `reviewedHead` for `closeout.sh`
and the `reviewer` (`opus` or `bots`) that passed it. None of them merges or marks a PR
ready.
