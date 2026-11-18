# Before an agent builds

- Lesson: Before an agent builds, lints, tests or runs knip on a fetched PR head, re-read the head SHA against the brief and run `node scripts/check-hidden-code.mjs --ref <sha>` from a clean main.
- Why: #6747's head was force-pushed with the #2785 loader two hours after the brief named a clean head; the brief only said to review a head that moved by a merge of main.
- Source: #6747 ([6747-906087d])
