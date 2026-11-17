# A merged PR may not be on main after the 16 Oct reset

- Lesson: After origin/main was reset on 16 Oct 2026, check `git merge-base --is-ancestor <merge-sha> origin/main` before treating a merged PR as live. The old line is `origin/archive/main-pre-reset-2026-10-16`.
- Why: On 23 Oct the archive still held hundreds of commits that were not ancestors of main. #2897 looked fixed, `fontLaunchGate.ts` was gone, and production showed the Safari launch stall again until #3933 restored it.
- Source: #2897
