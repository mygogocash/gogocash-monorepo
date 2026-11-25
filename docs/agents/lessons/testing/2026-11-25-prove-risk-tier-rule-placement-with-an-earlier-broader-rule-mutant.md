# Prove risk-tier rule placement with a broader-rule-inserted-earlier mutant

- Lesson: List every risk-tier rule that matches a target path, and prove placement is pinned by inserting a broader rule earlier in the config as a mutant.
- Why: Moving a rule survives by construction whenever no other rule in the config matches the target path.
- Source: #6990 (`notes/reviews/6990-fa6d12a.md`)
