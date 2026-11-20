# A stray id in a populated Mixed path answers 500 for every read that meets it

- Lesson: `Subscription.user_id` is a Mixed path with a `ref`: a row that holds a text that is no ObjectId makes every `populate` that reaches it fail the whole read with 500 (head office list and detail), while a scoped admin's read leaves it out and answers. Keep such a row out of the base world and record it in steps that say so, or every "list" step answers 500 under a name that promises a list.
- Why: The first recording of the subscription list answered 500 for 5 steps named "list every subscription", "limit over 100" and "status active", because one seeded row held `not-an-id`. Part 22 moves these reads and must keep the answer, or change it on purpose.
- Source: #6402 Part 20
