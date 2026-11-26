# A boolean-true rule needs a test with the key absent

- Lesson: A check written as `=== true` needs a test where the key is absent. A refactor to `!== false` still passes every case that only sets the key to true or to false.
- Why: #7033 mutation probe R4 survived that refactor because no test left the key out.
- Source: #7033 (`notes/reviews/7033-f591a66.md`)
