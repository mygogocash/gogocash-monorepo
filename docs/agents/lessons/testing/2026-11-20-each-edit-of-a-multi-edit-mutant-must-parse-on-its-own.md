# Each edit of a multi-edit mutant must leave code that parses

- Lesson: The mutant session runner (`session.mjs`) parses the file after EVERY edit of a job, not only after the last, and marks the job INVALID at the first state that does not parse. An edit list that removes `async` before it removes the method's `await` is INVALID even though its final text parses. Order the edits so each one leaves valid code, or rewrite the method in one edit; a validator that parses only the final text misses this.
- Why: LK26 (the record-id read made a plain function) was INVALID in the first #6402 Part 6 sweep ("await isn't allowed in non-async function"); with the `await` removed in the same edit as `async`, it ran and failed its named test.
- Source: #6402 Part 6
