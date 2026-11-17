# A restart wipes the session scratchpad

- Lesson: Keep long-run scripts and logs in a durable cache directory, start long runs detached, and do not trust a half-finished install copy. Git refs and worktrees under the normal worktree root survive a restart.
- Why: On 11 Nov 2026 a restart cancelled background shells and emptied the session scratchpad, including scripts, gate logs, and a worktree stored inside it. A second restart killed a clone copy of node_modules halfway (634 of 1,275 directories), leaving a tree not safe to use.
- Source: #6655 (this PR), coordinator's notes, 11 Nov
