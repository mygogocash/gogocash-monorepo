# Orca's account switch applies to the whole machine

- Lesson: `orca account select` changes the account for every new Orca launch on the machine. Switch one review at a time: select, launch, and confirm the new session's profile before switching again. Never use a login that T3 or the MacBook also uses.
- Why: A switch right after a launch can start the agent on the other account, and two tools on one login share one usage window.
- Source: #6655 (this PR), 16 Nov
