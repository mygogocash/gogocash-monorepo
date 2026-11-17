# Test cause-identity error rethrows with an unrelated DuplicateKeyError

- Lesson: When a fix narrows an error rethrow by `cause` identity, add two unit tests with a fake `run`: one rejecting with a `DuplicateKeyError` the writer did not cause (expect that error), and one wrapping the writer's error (expect the writer's error); a lookalike token triggers `mongoSessionOf` inside the writer's `try` with no database.
- Why: In `#6664` round 2, loosening the `cause` check to match any `DuplicateKeyError` survived all 51 unit and 16 real-Mongo tests because only the writer triggers duplicates in `run` today.
- Source: #6664 round 2
