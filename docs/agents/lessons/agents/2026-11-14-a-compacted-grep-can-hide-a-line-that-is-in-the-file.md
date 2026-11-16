# A compacted grep can hide a line that is in the file

- Lesson: A grep piped through a compacting hook can print nothing for text that is in the file, as when `grep -n` of a sweep log showed no survivor while `grep -c` counted it and a Python read listed it.
- Why: When a number goes into a commit message, count with Python. A message said 35 mutants from memory when the harness had 33.
- Source: #6303
