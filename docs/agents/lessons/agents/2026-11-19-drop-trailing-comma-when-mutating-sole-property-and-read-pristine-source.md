# Strip trailing commas when dropping a sole property and generate mutants from git show

- Lesson: Ensure mutant generators that drop the only property of an object literal also strip its trailing comma, generate mutants from a pristine `git show` source rather than an active sweep tree, and check `INVALID` counts before reading totals.
- Why: In `#6802`, leaving trailing commas broke parsing on 29 of 255 first-pass mutants, and reading from a tree under an active sweep produced 253 jobs instead of 255.
- Source: #6802 (6802-e834c88)
