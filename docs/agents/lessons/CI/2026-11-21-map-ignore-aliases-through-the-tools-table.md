# Map ignore-directive aliases through the tool's own table

- Lesson: When a wrapper lists a tool's ignore directives, map each listed name through the tool's own alias table (Squawk's `Rule::expands_to`) or refuse aliases, and probe every alias with a neutralised control run.
- Why: On #6845, `-- squawk-ignore-file require-timeout-settings` made Squawk 2.72.0 drop require-lock-timeout and require-statement-timeout while the script listed only the alias and printed clean.
- Source: #6845 (Squawk aliases), 21 Nov 2026
