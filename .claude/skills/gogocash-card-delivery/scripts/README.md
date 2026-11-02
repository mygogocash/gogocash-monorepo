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
| `gate.sh` | `gate.sh <pr>...`: the head sha and the `CI / CI gate` state on that exact head |
| `ship.sh` | `ship.sh <card> <worktree> <branch> [<path>...]`: commit with `$CARD_SCRATCH/<card>.commit`, knip, push `HEAD:refs/heads/<branch>` at most 3 times in total, confirm; no paths means push only. `<branch>` is the PR's branch: the worktree is on it, or on this card's fix branch `r<k>-fix-<card>` (pushed to the PR branch, no upstream set). Refuses main, preview, production, a fix-branch name as `<branch>`, and a tree with changes left |
| `push-coord.sh` | `push-coord.sh [--once] <run>...` in the background: for this session's runs only, releases agents stuck in a load wait whose push landed, and pushes the rest one at a time. Only branches already pushed once to their own name: it skips a build before its first push and every fix branch `r<k>-fix-<card>`; push those with `ship.sh` |
| `closeout.sh` | `closeout.sh [--close-card] <pr> <card> <reviewed-head> <note-file> [<run>...]`: main session only; merge on our claim, the PASS head and a green gate; card note once (`@MERGE@` becomes the merge sha); Status In review (Done and closed with `--close-card`), `awaiting-founder-proof` when a proof is pending; claim removed with the card's last open PR; branch and worktree cleanup. Exit 7: not merged and still ready |
| `workflows/card-build.js` | Workflow `args: {card, title, main, sp, claimLabel}`, plus `ownPrs` for the next part of a multi-part card: live check, build, Draft PR, fresh review, up to 2 fix rounds |
| `workflows/card-fix.js` | Workflow `args: {card, pr, round, report, findings, main, sp, claimLabel}`: fix, then re-review, 2 more rounds, never past review round `maxRound` (6); `round` is 2 or more, or 1 with `startWithReview: true`, which reviews first |
| `workflows/card-finish.js` | Workflow `args: {card, worktree, branch, state, main, sp, claimLabel}`: finish an interrupted build in its worktree, then review and fix |
| `tests/run-all.sh` | `tests/run-all.sh` (or `zsh tests/run-all.sh`): offline tests on throwaway repos with a stub gh, with the scripts started by bash and by zsh (git, jq, python3, node, zsh); run it after any script change |

A `<run>` is a workflow worktree prefix such as `wf_124b419f-dde`, or one exact
`agent-<id>` worktree. All three workflows also take `lenses` (for example
`["auth", "money"]` for sign-in and money PRs), `scripts`, `avoid`, `repo`,
`owner`, `project`, `ghUser`, `buildModel`, `fixModel`, `reviewModel` (each
`opus` by default) and `coAuthor`. They return `final` and, only for a PASS,
the full `reviewedHead` for `closeout.sh`. None of them merges or marks a PR
ready.
