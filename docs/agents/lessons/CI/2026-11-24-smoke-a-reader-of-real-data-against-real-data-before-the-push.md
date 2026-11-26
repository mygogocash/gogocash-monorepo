# Smoke a reader of real data against real data before the push

- Lesson: Before the push of code that reads an external API, run it read-only against a sample of real objects and compare every stop with what the rule was meant to stop.
- Why: One read-only run of the reviewer against 19 real pull requests found a description cap of 64 KB that real descriptions exceed (#6963 is 65,814 bytes), after 187 fixture tests and 171 killed mutants had passed. Fixtures only hold the sizes their author thought of.
- Source: the CI reviewer v2 build of 24 Nov 2026, the successor of #6969 (slice 2)
