# Read the node --test reporter in old Depot logs to infer Node major version

- Lesson: Check the `node --test` reporter format in an existing Depot log to determine which Node version a step without `setup-node` ran on: TAP output means Node 22 or older (the runner image's Node), whereas spec output means Node 23 or newer.
- Why: On `#6997`, the reporter format in an old log was sufficient to confirm a missing-`setup-node` gap (`#6969` N7) without re-running CI.
- Source: #6997 (`notes/reviews/6997-7ddf9ae.md`)
