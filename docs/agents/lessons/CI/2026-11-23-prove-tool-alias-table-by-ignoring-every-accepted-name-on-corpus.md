# Prove a linter alias table externally by ignoring every accepted name on a corpus

- Lesson: To prove a linter wrapper's alias table from outside, lint a single corpus that fires most enabled rules under an ignore of every name the tool accepts and flag any name that suppresses a finding of another rule.
- Why: In #6845 re-check 3, testing 78 names in 2 forms against a 60-statement corpus (46 of 50 rules) identified `require-timeout-settings` and `prefer-timestamptz`, the exact two aliases refused.
- Source: #6845 (6845-69ecc06-r4.md), 23 Nov 2026
