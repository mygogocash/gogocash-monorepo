# A command listener that throws fails the write

- Lesson: A `commandStarted` listener that throws becomes the error the write
  returns, and a Mongoose subdocument inside that command is circular
  (`__parentArray`). Walk the command with a seen-set, and catch inside the
  listener, or an account-link upsert answers `RangeError` and writes nothing.
- Why: The first PDPA recording of `linkConsentToUser` stored `RangeError`
  and no `findAndModify`. The summarizer recursed on the purpose
  subdocument. Inserts of plain objects were fine, so the failure looked like
  the link itself.
- Source: #6399 Part 3
