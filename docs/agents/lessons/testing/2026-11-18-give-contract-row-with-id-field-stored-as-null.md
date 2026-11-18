# Give a contract a row with an id field stored as null

- Lesson: Give a contract a row with an id field stored as null, not only absent, wherever an adapter helper turns ids into text.
- Why: #6759: removing the null guard of asText made a null member id cross as the text "null" and all 394 specs stayed green.
- Source: #6759 ([6759-bc44f12])
