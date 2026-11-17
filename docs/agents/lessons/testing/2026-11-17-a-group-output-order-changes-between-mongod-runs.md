# A $group's output order changes between mongod runs, so sort a list built from it before pinning a command

- Lesson: When a recorded command carries a list built from a `$group` result (the offer ids of a name read's `$in`, say), sort that list before comparing. MongoDB does not order `$group` output, and the order changed between two server processes on unchanged code. Prove "same commands" by capturing the old and the new service in one run and comparing the dumps with `cmp`.
- Why: The #6401 Part 6 commands spec recorded `$in: [101, 202, 77]` on the code before the move and failed on the moved code with `[202, 101, 77]`. A single run of scratch copies of the old services and the new adapter gave byte-identical dumps, so the move was not the cause.
- Source: #6401 Part 6 (`apps/api/src/ops-alert/ops-alert-part6.commands.mongo.spec.ts`)
