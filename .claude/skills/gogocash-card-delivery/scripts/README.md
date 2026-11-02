# Card delivery scripts

Copy this folder to the durable session folder first (see `../SKILL.md`, step 0)
and run everything from the copy. Shared environment: `CARD_CLAIM_LABEL`
(`claimed:<session>`), `CARD_SCRATCH` (the durable folder), and the overridable
defaults `CARD_REPO=mygogocash/gogocash-monorepo`, `CARD_GH_USER=KunanonJ`,
`CARD_PROJECT=17`, `CARD_MAIN` (primary checkout).

| Script | Usage |
| --- | --- |
| `card-check.py` | `python3 card-check.py <card>...`: live FREE or TAKEN check before a card starts; read only; exit 0 free, 1 taken, 2 error |
| `gate.sh` | `gate.sh <pr>...`: the head sha and the `CI / CI gate` state on that exact head |
| `ship.sh` | `ship.sh <card> <worktree> <branch> [<path>...]`: commit with `$CARD_SCRATCH/<card>.commit`, knip, push with at most 3 retries, confirm; no paths means push only |
| `push-coord.sh` | `push-coord.sh [--once]` in the background: releases agents stuck in a load wait whose push landed, and pushes the rest one at a time |
| `closeout.sh` | `closeout.sh <pr> <card> <run-prefix\|-> <note-file> [reviewed-head]`: main session only; merge on a green gate at the exact head, then the card note (`@MERGE@` becomes the merge sha), unclaim, Done, close, and branch and worktree cleanup |
| `workflows/card-build.js` | Workflow `args: {card, title, main, sp, claimLabel}`: live check, build, Draft PR, fresh review, up to 2 fix rounds |
| `workflows/card-fix.js` | Workflow `args: {card, pr, round, report, findings, main, sp, claimLabel}`: fix, then re-review, 2 more rounds; `startWithReview: true` reviews first |
| `workflows/card-finish.js` | Workflow `args: {card, worktree, branch, state, main, sp, claimLabel}`: finish an interrupted build in its worktree, then review and fix |

All three workflows also take `lenses` (for example `["auth", "money"]` for
sign-in and money PRs), `scripts`, `avoid`, `repo`, `owner`, `project`,
`ghUser`, `model` and `coAuthor`. None of them merges or marks a PR ready.
