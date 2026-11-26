# Delete the scratch recording folder before running RECORD_RESPONSES=1

- Lesson: When re-recording a suite in a scratch copy as a check, delete its recording folder first before running with `RECORD_RESPONSES=1`.
- Why: `recordedResponses` writes only missing files (`flag: 'wx'`) and otherwise compares against existing ones, so `RECORD_RESPONSES=1` over non-empty folders is a plain replay whose empty `diff -r` proves nothing.
- Source: #6975 (`notes/reviews/6975-c99b1d4.md`)
