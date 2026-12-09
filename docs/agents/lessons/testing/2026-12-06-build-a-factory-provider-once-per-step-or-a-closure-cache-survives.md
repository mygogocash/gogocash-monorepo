# Build a factory provider once per recorded step, or a cache in its closure survives

- Lesson: When a recorded spec calls a module's `useFactory` provider to prove "each call reads again, no cache", build the provider once in the step and call that same returned function twice. If the spec calls `useFactory(...deps)` before every call, each call gets a fresh closure, so a mutant that caches the first row inside the factory's closure still sends two reads and the step passes.
- Why: In #6403 Part 9d, PR A the first version of `quest-referral-programme-p9d.recorded.mongo.spec.ts` built each provider inside its call helper. A mutant that kept the bonus switch row in a `let cached` inside `useFactory` passed all 22 steps. With one built instance per provider per step (a `Map` filled on first use), the same mutant, and the same cache in the friend-joined hook, failed step 22 (`each-provider-called-twice-reads-twice`). No recording changed.
- Source: #6403 Part 9d, PR A
