# Prove a Jest-log grep on real Jest output, not a hand-written log

- Lesson: Prove a Jest-log grep on real Jest output, not a hand-written log: run jest from the donor over a scratch project (it needs a package.json even with --config), output piped through tee with no TTY.
- Why: On #6724 real Jest prints a spec in the rootDir as "FAIL ./name.spec.ts" in the summary block, where my hand-written fixture had "FAIL name.spec.ts".
- Source: #6724 ([6724-6caf8b0])
