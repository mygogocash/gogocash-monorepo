# Time out a crossed InjectModel mutant well above 300 seconds

- Lesson: Give a crossed-@InjectModel-token mutant job a kill timeout well above 300 seconds, or run the CI specs first: a recorded step that waits for another read's command sits until its own timeout.
- Why: On #6828, R09 and R10 took 164 seconds and 284 seconds of a 300 second job limit.
- Source: #6828 (rejectAtExec waits), 21 Nov 2026
