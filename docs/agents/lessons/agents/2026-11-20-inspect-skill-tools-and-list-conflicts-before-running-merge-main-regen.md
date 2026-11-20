# Inspect named skill tools and list conflicts before running bin/merge-main-regen

- Lesson: Read any tool a skill rule names before invoking it: `bin/merge-main-regen` matches 11 generated files, stages lint-list appends, and pushes before `IDENTICAL` and fresh-scan checks, so under rule 27 run a no-commit merge to list conflicts first and run the tool only when every conflict is one of the four inventories.
- Why: Running `bin/merge-main-regen` blindly without checking conflicts first would push before verifying `IDENTICAL` and fresh-scan checks.
- Source: #6825 (6825-e4dc84f), coordinator notes, 20 Nov 2026
