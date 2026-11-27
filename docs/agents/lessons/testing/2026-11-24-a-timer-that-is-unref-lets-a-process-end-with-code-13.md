# A timer that is unref lets a process end with code 13

- Lesson: Do not call `unref()` on the timer that enforces a time limit while a top-level await is still pending. Test the limit in a process of its own and assert its exit code and its output.
- Why: With only an unref timer left, Node ends the process although a top-level await never settled, with exit code 13 and no line printed. Inside a test process the test runner keeps the process alive, so only a child process shows it on Node 20, 22 and 26.
- Source: the CI reviewer v2 build of 24 Nov 2026, the successor of #6969 (slice 2)
