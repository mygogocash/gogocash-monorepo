# Rerun a silent test:delivery-scripts failure directly before debugging

- Lesson: When the pre-push gate's `npm run test:delivery-scripts` fails under load without printing a failing test name, rerun `npm run test:delivery-scripts` directly and check whether a load-sensitive test or runner output hid the cause.
- Why: While building `#6697`, the pre-push gate failed once on `test:delivery-scripts` with no failing test name printed, while a direct rerun passed all 1,490 tests and the second push passed every gate.
- Source: #6697 (#6401 Part 5), coordinator notes, 17 Nov 2026
