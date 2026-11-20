# Never assert not.toContain digits over a JSON dump holding random ObjectIds

- Lesson: Do not assert `not.toContain('<digits>')` over a JSON dump containing random ObjectIds; use fixed ids or assert on the written date fields instead, and check sibling specs for the same pattern.
- Why: A random 24-hex ObjectId has 4 timestamp bytes plus random bytes and contains a four-digit string such as 2030 about 0.03% of the time; `campaign-recipient.mongo.adapter.spec.ts:184` failed CI on #6815 with a received id that held 2030, in a file the PR never touched.
- Source: #6815 (6815-3301f35-r2), coordinator notes, 19 Nov 2026
