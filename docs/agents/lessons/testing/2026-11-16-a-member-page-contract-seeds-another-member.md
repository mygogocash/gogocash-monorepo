# A member page contract seeds another member, and an insert stores an untrusted flag

- Lesson: A port contract for a member-scoped page has to seed another member's row and assert it is in neither the rows nor the total. An insert case has to store an untrusted flag, with the empty optional fields, and read that row back. A retention check has to run against a store with no retention mechanism and expect false: the MongoDB harness uses a collection that has no TTL index, and the fake omits that index from listIndexes.
- Why: On the member sign-in port, a page and a count that dropped the member filter, an insert that stored every IP as verified, and a retention check that always answered true all passed the contract. Only the service spec and the MongoDB recordings killed them, and a Postgres adapter will run the contract alone.
- Source: #6620 review F2 and F3 (`apps/api/src/member-sign-in/member-sign-in.port.contract.ts`)
