# A customer read must not reach inTransaction

- Lesson: A method the customer progress GET calls must not contain `inTransaction(`. The GET-writer scan follows the call and flags the route. Keep the probe on the award path only.
- Why: The audience check called the session probe even when the customer route passed no session. The scan then flagged `QuestTaskProgressController.getCustomerProgress`.
- Source: #6403
