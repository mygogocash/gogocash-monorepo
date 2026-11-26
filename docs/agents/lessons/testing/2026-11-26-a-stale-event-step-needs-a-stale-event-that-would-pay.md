# A stale-event step needs a stale event that would pay

- Lesson: A step for a version or idempotency gate must seed the state in which the event the gate blocks would change money. A stale approval of a conversion that is still active moves nothing either way; a stale approval after the conversion was reversed would pay the award again under the next epoch.
- Why: On #6901 the high-water mutant (G04) changed only commands and rows in step 30 (the stale event carried a delta of 0). In step 30b, the same mutant pays a spend award of 80 points a second time.
- Source: #6901
