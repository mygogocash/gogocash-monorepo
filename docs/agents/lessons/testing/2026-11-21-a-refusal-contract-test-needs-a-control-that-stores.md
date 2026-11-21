# A refusal test in a port contract needs a control that stores

- Lesson: A contract test that only asserts a write is refused ("a plan with no name rejects and stores nothing") passes against a stub whose methods all throw, so it proves nothing in the red run. In the same test, make the same call with the missing field put back and assert it is stored, and assert the refusal is not the broken store's own failure (`isStoreDownError` is false). Then every refusal test fails against the stub for a behaviour reason.
- Why: In the red run of the subscription plans contract, the four "refuses a plan with no name, description, price or billing cycle" tests passed against the throwing stub (5 of 34 passed). With the control, 33 of 34 failed, and the one left is the collection and index pin, which never calls the port.
- Source: #6853 (#6402 Part 22a)
