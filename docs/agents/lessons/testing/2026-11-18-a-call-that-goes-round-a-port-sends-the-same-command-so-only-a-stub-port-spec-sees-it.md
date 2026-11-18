# A call that goes round a port sends the same command, so only a stub-port spec whose models refuse it can see it

- Lesson: When a service call moves behind a port, a recording of the driver commands cannot tell the port from a caller that went back to the model: both send today's command. Prove "removing the port fails a test" with a CI-run spec that gives the service a stub port and stand-in models that throw on every moved call, and show the mutant that puts a call back on the model dies there (and, as expected, not in the recorded spec).
- Why: In #6468 Part 6 the mutants that put the claim, or the member read, back on the model passed the recorded spec on a real MongoDB (0 failures) and the contract on both stores, and died in the stub-port spec (25 failing tests for the claim, 9 for the member read).
- Source: #6468 Part 6 (`apps/api/src/support-inbox/support-inbox.line-ack.service.port.spec.ts`)
