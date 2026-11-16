# A filtered latest needs a newer row under another key

- Lesson: A contract for a filtered latest read needs a newer row under another key, and a sort needs rows inserted in an order that is not the sorted order.
- Why: A dropped filter still returns the right row when every other key is older, and a dropped sort still matches when the rows were inserted already sorted. On MongoDB a unique sequence index can hide a missing sort as well, so the case has to disagree with that index order too.
- Source: #6651
