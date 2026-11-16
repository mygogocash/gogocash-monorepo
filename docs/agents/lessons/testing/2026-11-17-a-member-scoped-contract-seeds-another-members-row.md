# A member-scoped contract seeds another member's row

- Lesson: A contract for a member-scoped read or write must seed another member's matching row and assert that row is untouched or not returned. Otherwise a dropped member filter passes. A returned row must also be checked by its exact keys, so a bson value cannot cross the port.
- Why: #6677's deleteOne contract let a user_id-drop mutant through, and its page contract let a dropped _id strip through, because neither test held the other member's matching row or the exact keys.
- Source: #6677
