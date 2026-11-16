# A workflow agent does not wake for a monitor

- Lesson: Do not end a workflow subagent's turn while it is waiting on Monitor. The main session is re-invoked by Monitor. A workflow subagent is not.
- Why: On 29 Oct 2026 the #3107 fix agent backgrounded the admin suite, said it was waiting on Monitor, and ended its turn. The stage was journaled failed, and its finished test edit stayed uncommitted.
- Source: #3107
