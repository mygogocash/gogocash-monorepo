# Separate CI-run kills from real-Mongo-only kills in review reports

- Lesson: In a review report, mark each mutant kill as CI-run or real-Mongo-only (any killing spec outside `*.mongo.spec.ts` is CI-run), and list any privacy checks on logs, errors, or responses that live only in `test:mongo`.
- Why: In `#6663`, 10 of 45 kills—including all three that caught an identity value leaking into a log or error—died only in `user-small-services.recorded.mongo.spec.ts`, which CI skips.
- Source: #6663
