# Have a competitor write an untouched field when the step overwrites its main field

- Lesson: When a concurrent competitor writes a field that the tested step then overwrites, have the competitor also write a field the step leaves alone (such as `revision: 2`), because snapshot diffs leave no trace of an overwritten write.
- Why: In #6866, legacy step 122 passed 159 of 159 even with its competitor disabled because the step overwrote the competitor's value.
- Source: #6866 (6866-7b09f53.md), 23 Nov 2026
