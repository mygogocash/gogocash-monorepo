# A contracts change runs the full app suite in the gate

- Lesson: Run a packages/contracts ship detached and poll the log. The pre-push hook discards gate output and git exports no GIT_DIR to it, so retry the push once before investigating. Never skip the hook. A background watcher dies at its time limit while the detached ship lives on: check the process list before assuming the ship died.
- Why: On 30 Oct 2026 a packages/contracts change fanned the pre-push gate to every importing workspace, including the full mobile-app suite with coverage. #4377 and #4378 died at the 60-minute background limit in app tests (no branch pushed, no PR). The mobile test:coverage gate also failed twice on #4379 and passed on the third push, while two direct runs of the same command on the same commit passed (1,280 files, 13,653 tests). Slice 2 failed again in app tests after more than an hour at load about 16; the first retry at load about 7 passed.
- Source: #4377
