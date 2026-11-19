# Grep the whole document and rule synonyms when a decision changes a rule

- Lesson: When a decision changes a rule in a doc, grep the whole document for the rule words and their synonyms (`foreign model`, `owned model`, `named exception per`), not only the first matching step, before pushing.
- Why: In `#6792`, step 1 of `docs/migration/stage-1-replan.md` was updated to the cross-module rule while steps 2 and 9 still stated the old rule, which review caught as a Medium.
- Source: #6792, coordinator notes, 18 Nov 2026
