# A recorded step that names its seed inserts copies

- Lesson: When a recorded step's call names the seed rows it starts from, insert copies (`seed.map((row) => ({ ...row }))`) in the step's prepare. Read the first recordings for an `_id` the seed never set before replaying them.
- Why: The driver's `insertMany` stamps a fresh `ObjectId` on every object it is given. The harness encodes the call after the step runs, so the generated id landed in four recordings and every replay failed on it.
- Source: #6398 Part 9b PR A (`apps/api/src/partner/chain/evm-chain-receipt-verifier.recorded.mongo.spec.ts`)
