# Leave the schema's TTL index out of a contract that fixes the clock

- Lesson: A contract with a fixed NOW must not run on a collection with a live TTL index; leave the schema's TTL index out of the contract's collection.
- Why: In the #7180 review, NOW plus the 90-day retention is 2027-02-26, after which the TTL monitor can delete rows mid-run.
- Source: #7180 (`notes/reviews/7180-caba37d.md`)
