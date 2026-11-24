# Set signal disposition and mask inside any shell test that sends signals

- Lesson: A shell test that sends a signal must reset that signal's disposition and mask itself, because `nohup` and some agent runners launch children with `SIGHUP` ignored or blocked and bash never traps a signal that was ignored on startup.
- Why: Candidate lesson listed under "Lessons learned" in #6881 for `scripts/orca` signal handling tests.
- Source: #6881 (inbox candidate), 22 Nov 2026
