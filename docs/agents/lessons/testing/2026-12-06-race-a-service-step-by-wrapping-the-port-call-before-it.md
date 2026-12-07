# Race a service step on a real replica set by wrapping the port call before it

- Lesson: To test what a service does when another writer acts between two of its steps, spy on the adapter method of the earlier step with `mockImplementationOnce`. The spy calls the real method, then makes the racing write with a raw collection call, then returns the real answer. Do not stub the later read to return the raced answer: then the read under test never runs against the raced row.
- Why: in #6464 Part 10, PR B, the legacy Attach's put-back runs only when the Involve duplicate moves to another brand after the claim. Wrapping `claimProgram` to move the duplicate made the real `programsSplitFromInvolveDuplicate` find the split, and the real `restoreClaimedProgram` put the program back field for field. A stubbed split would have passed even if the second read had lost its brand projection.
- Source: #6464 Part 10, PR B (`apps/api/src/brand/brand-routes.service.mongo.spec.ts`)
