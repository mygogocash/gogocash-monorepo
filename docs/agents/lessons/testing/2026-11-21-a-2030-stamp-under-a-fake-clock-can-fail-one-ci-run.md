# A 2030 stamp under a fake clock can fail one CI run

- Lesson: Treat one CI failure of `campaign-outbox.mongo.adapter.spec.ts` "never reads the clock itself" as a flake to pin in the PR that fixes it: a 2030 date in the sent commands under the 2030 fake clock failed once and the same head passes locally.
- Why: On #6730 the run on b3bd7b45e3 failed once with a 2030 date in the sent commands, and the same head passes 3 of 3 locally, with main green.
- Source: #6730 (campaign-outbox clock), 21 Nov 2026
