# Grade JS missing-field checks by Mongoose schema defaults and whether any writer omits the field

- Lesson: Include JS reads of a looked-up row's fields in the missing-field class table and check whether any writer can leave them missing or null; remember Mongoose 9.11.4 fills `default: null` and `default: 0` on hydrate, making JS `?? 0` splits equivalent on Mongoose reads.
- Why: On #7091, four JS checks (PG1-PG4) were missing from the class table and dropping `?? 0` passed all 94 steps because Mongoose hydrated missing `session_version` as `0`.
- Source: #7091 (`notes/reviews/7091-f238bc6.md`)
