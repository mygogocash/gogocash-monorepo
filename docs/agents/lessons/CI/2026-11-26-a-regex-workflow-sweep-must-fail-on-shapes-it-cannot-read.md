# A regex workflow sweep must fail on shapes it cannot read

- Lesson: A workflow sweep that parses YAML with regexes must fail on every shape it cannot read, jobs as well as triggers, and it must count `run:` keys at every indent. A step split at one fixed indent reads nothing from a job whose steps sit at another valid indent. Keep a whole-file text check next to the step-level one.
- Why: #7017's contract tests all passed on a push workflow whose 4-space job keys carried a combined action the regex never saw. #7034's sweep at one indent missed a job at another.
- Source: #7017, #7034 (`notes/reviews/7017-7ce4d59.md`, `notes/reviews/7034-108f2e1.md`)
