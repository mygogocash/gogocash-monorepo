# Stop a hung freeze-runner before the session ends

- Lesson: A `freeze-runner.mjs` process can outlive the session that started it and keep its parent as the init process. Record it, then stop it, before the session ends.
- Why: On 25 Nov an orphaned freeze-runner from #7009's branch was still running 13 hours later, with only closed local sockets. It was stopped with SIGTERM.
- Source: #7009 (`notes/lessons-inbox.md`)
