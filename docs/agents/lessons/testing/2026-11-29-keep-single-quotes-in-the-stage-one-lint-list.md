# Keep single quotes in the Stage 1 lint list

- Lesson: Edit `MODULES_BEHIND_THE_LAYER` in the existing single-quoted style and scope Prettier to the changed TypeScript files. Run `audit:call-sites -- --totals` after changing the list.
- Why: The Stage 1 inventory extracts single-quoted entries from the lint script's source with a regular expression. The lint script can still run after a change to double quotes, while the inventory generator refuses an empty list.
- Source: #7299 (#6403 Part 3, PR B)
