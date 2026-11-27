# Run a contract test when its folder changes

- Lesson: A contract test that reads a folder must run when that folder changes. If the folder is outside the filter of the job that runs the test, a pull request that breaks the pin merges green and the test turns red later on an unrelated push.
- Why: #7016's binding review found the pin's files outside the `workflows` job filter, so a skill-only pull request never started the test.
- Source: #7016 (`notes/reviews/7016-b870ba5.md`)
