# Seed the row a dropped predicate would return first

- Lesson: Seed the row a dropped filter clause would return first, and assert a non-duplicate insert error is not the in-flight duplicate class.
- Why: On #6891 the shared contract passed when merchant_id, user_id, detection_event_id, matched, or createdAt order was dropped, and when every insert error was mapped to the duplicate class, because the first stored row still matched the weakened query and store failures only asserted that something threw.
- Source: #6891
