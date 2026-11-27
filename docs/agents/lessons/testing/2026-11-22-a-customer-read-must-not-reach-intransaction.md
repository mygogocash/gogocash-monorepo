# A customer read must not reach inTransaction

- Lesson: A method the customer progress GET calls must not contain `inTransaction(`: the GET-writer scan follows the call and flags the route. Do not call `inTransaction()` on the award path either (`docs/agents/lessons/api/2026-11-16-a-bridged-token-keeps-the-attempt-not-intransaction.md`): bridge the caller's session with `mongoTokenFor`, which reads the open attempt and refuses a session without one, and pass `null` where there is no session.
- Why: The audience check called the session probe even when the customer route passed no session, and the scan flagged `QuestTaskProgressController.getCustomerProgress`. The probe also failed open: a session with no open transaction was sent as no session, which is why the unit spec's stand-in session lost its session pins (#6921 fix round 1, L2).
- Source: #6921
