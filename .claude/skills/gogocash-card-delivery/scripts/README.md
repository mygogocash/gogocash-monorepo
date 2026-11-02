# Card delivery scripts

Copy this folder to the durable session folder first (see `../SKILL.md`, step 0)
and run everything from the copy. Shared environment: `CARD_CLAIM_LABEL`
(`claimed:<session>`), `CARD_SCRATCH` (the durable folder), and the overridable
defaults `CARD_REPO=mygogocash/gogocash-monorepo`, `CARD_GH_USER=KunanonJ`,
`CARD_PROJECT=17`, `CARD_MAIN` (primary checkout). The gh token is passed to gh
calls only; `git push` uses gh's credential helper.

| Script | Usage |
| --- | --- |
| `card-check.py` | `python3 card-check.py <card>...`: live FREE or TAKEN check before a card starts; read only; exit 0 free, 1 taken, 2 error |
| `gate.sh` | `gate.sh <pr>...`: the head sha and the `CI / CI gate` state on that exact head |
| `ship.sh` | `ship.sh <card> <worktree> <branch> [<path>...]`: commit with `$CARD_SCRATCH/<card>.commit`, knip, push at most 3 times in total, confirm; refuses main, preview, production and a tree with changes left; no paths means push only |
| `push-coord.sh` | `push-coord.sh [--once] <run>...` in the background: for this session's runs only, releases agents stuck in a load wait whose push landed, and pushes the rest one at a time |
| `closeout.sh` | `closeout.sh [--close-card] <pr> <card> <reviewed-head> <note-file> [<run>...]`: main session only; merge on our claim, the reviewed head and a green gate, then the card note once (`@MERGE@` becomes the merge sha), unclaim, branch and worktree cleanup; Done and close only with `--close-card` |
| `workflows/card-build.js` | Workflow `args: {card, title, main, sp, claimLabel}`: live check, build, Draft PR, fresh review, up to 2 fix rounds |
| `workflows/card-fix.js` | Workflow `args: {card, pr, round, report, findings, main, sp, claimLabel}`: fix, then re-review, 2 more rounds; `startWithReview: true` reviews first |
| `workflows/card-finish.js` | Workflow `args: {card, worktree, branch, state, main, sp, claimLabel}`: finish an interrupted build in its worktree, then review and fix |
| `tests/run-all.sh` | `tests/run-all.sh`: offline tests on throwaway repos with a stub gh (git, jq, python3, node); run it after any script change |

A `<run>` is a workflow worktree prefix such as `wf_124b419f-dde`, or one exact
`agent-<id>` worktree. All three workflows also take `lenses` (for example
`["auth", "money"]` for sign-in and money PRs), `scripts`, `avoid`, `repo`,
`owner`, `project`, `ghUser`, `model` and `coAuthor`, and return `reviewedHead`
for `closeout.sh`. None of them merges or marks a PR ready.
