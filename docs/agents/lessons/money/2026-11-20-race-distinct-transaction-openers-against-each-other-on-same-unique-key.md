# Race distinct transaction openers against each other when they guard the same unique key

- Lesson: When a Part moves two transaction openers guarding the same unique key, write a race of each opener against the other (such as an enforced create against a rename to its name), not only each opener against itself.
- Why: On #6818, create/create and rename/rename were raced without create/rename; the reviewer's cross-opener race held 120 of 120 rounds and killed its guard drops.
- Source: #6818 (6818-06ae61f)
