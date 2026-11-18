# Build a re-check's stress spec from the PR's own spec text with exact-once edits and a parse check

- Lesson: Build a re-check's stress spec from the PR's own spec text with exact-once edits and a parse check, diff it against the real spec before running, and copy it out of the scratch clone before deleting the clone.
- Why: The #6690 r2 stress specs were no longer in their scratch copies, so r3 could neither rerun nor audit them and had to rebuild the harness.
- Source: #6690 ([6690-9c77909])
