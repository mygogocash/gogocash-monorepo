# Keep an optional model's no-store branch as an undefined port answer

- Lesson: When a service's optional model (`@InjectModel(X) private readonly x?: Model<X>`, left out only by hand-built specs) moves behind a port, keep the adapter's model optional in the same place and have the port answer `undefined` for "this adapter has no such store", distinct from `null` for "none is stored". The service then keeps main's branch that reads nothing and logs nothing, and a stub port can drive each answer.
- Why: #6402 Part 11's Fee Structure read. Main skipped GoGoCash's share without a warning when a spec left FeeRate out, but warned "there is no Fee Structure" for an empty store. One answer for both would have added a warning to the spec-only path, which `dashboard.service.spec.ts` builds.
- Source: #6851 (#6402 Part 11, the dashboard money reads)
