# Diff test titles to explain a changed count

- Lesson: To explain a changed test count after a merge of main, diff the literal `test(` titles of the old and new heads. That separates added tests from renamed ones.
- Why: #7038 at `21a163b` went from 284 to 286 tests because #7041 added two, which the title diff showed.
- Source: #7038, #7041 (`notes/reviews/7038-21a163b-delta.md`)
