# Cap mutant runner loops under 540 s and give long suites their own heavy1 draw

- Lesson: Pass the command start time into a mutant runner so it starts no new mutant past about 540 s and restores on `SIGTERM`, and give long suites (such as `src/admin src/audit` at ~200 s) their own `heavy1` invocation.
- Why: On `#7093`'s re-check, a unit draw waited 415 s behind another seat's quiet push gate, exceeded the 600 s Bash limit, and got backgrounded with an unexpected task output file.
- Source: #7093 (`notes/reviews/7093-867f13e.md`)
