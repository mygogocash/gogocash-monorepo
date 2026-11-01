# Claim lock per card

A **card** is one GitHub issue. Two agents must not start the same card.
The lock is an open PR whose body contains the house line `Part of #<n>`, or
any issue label whose name starts with `claimed:`.

This convention does not change source/area classification, `solve:` ownership,
`Part of #<n>` wording, or any check, test, review, or protected-area rule.
Classification apply does not own `claimed:` labels and must not remove them.

## Label name

`claimed:<agent-or-session>`

- Prefix is exactly `claimed:` (lowercase).
- Suffix identifies the agent or session that holds the card. Use lowercase
  letters, digits, `.`, `_`, and `-` only.
- The full label name is at most 50 characters (GitHub's limit).
- One card has at most one `claimed:` label.
- Colour when creating the label: `FBCA04`.
- Description when creating the label: `Card claim lock. Remove when the PR merges or the claim is abandoned.`

Examples: `claimed:cursor-e278`, `claimed:bc-f180c150`.

Create the label in `mygogocash/gogocash-monorepo` the first time that suffix
is used, then add it to the issue. Do not pre-create a shared `claimed:agent`
label. Do not rename or delete another session's claim.

## Before starting

1. Search open PRs for the house line `Part of #<n>` (whole issue number, so
   `#501` does not match `#5011`). An open PR whose title references `(#<n>)`
   for this card is the same lock.
2. Read the issue labels. Any name that starts with `claimed:` is a lock.
3. If either exists, stop. Report the PR number and/or the label. Do not
   branch, edit, or open another PR.
4. If neither exists, add your `claimed:<agent-or-session>` label, then read
   the labels and open PRs again. If another claim or `Part of #<n>` PR
   appeared that is not yours, remove only your label and stop.

## When the lock comes off

Remove **your** label when:

- the PR that references the card merges, or
- you abandon the card (you stop without a PR, or the PR is closed without
  merging).

Keep the label while that PR is still open and you are still the author,
including while you wait on a founder decision you raised for this card.
If you hand the card back (`solve: human`, or you will not do the external
step), remove your label before you leave.

Do not remove a `claimed:` label that belongs to another session.

## Same card, no stack on an open PR

Do not open a new PR stacked on another open PR for the same card. Wait until
the base PR merges, then branch from `main`. Stacking across different cards
stays as described in [stacked PRs](../../knowledge/delivery/stacked-prs.md).
