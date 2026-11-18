# In a fix-round re-check

- Lesson: In a fix-round re-check, run the first review's whole mutant list against the fixed specs (its runner, one clone, its throwaway probe copied in) and the mutants the fix targets against the OLD spec files in a second clone as the control: a fix to tests can silently lose an old kill, and each "survives before, killed now" is then measured, not copied from the PR body.
- Why: #6753 re-check: 131 runs in 29 minutes in one heavy1 hold, no kill lost, 9 improved (W1 to W3, W1x to W3x, S16, O02, O03).
- Source: #6753 ([6753-ce64683])
