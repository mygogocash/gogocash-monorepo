# Find untyped constructions before changing a constructor

- Lesson: Before you change a service's constructor arity, search every spec for `Service as unknown as new (...args` and `Array.from({ length: N }`, not only `new Service(`. A cast construction passes `tsc` at any arity, and a filler array with index assignments (`positional[16] = media`) silently puts each stub in the wrong parameter.
- Why: Removing 18 model parameters from `OfferService` left eight specs building it through a cast. In the unit run only one failed (it passed `categoryIntegrity` by position). The two real-MongoDB specs that index the filler array (`offer-delete-transaction`, `offer-create-transaction`) skip without a server, so a stale index would have shown up only there.
- Source: #6463 Part 18, PR B
