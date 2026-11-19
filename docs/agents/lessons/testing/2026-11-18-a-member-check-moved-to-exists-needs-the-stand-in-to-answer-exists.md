# A hydrated findOne that moves to a port method sending `exists` leaves every spec that arranges the model with findOne answering 404

- Lesson: When `userModel.findOne({ _id })` becomes `UserReadPort.existsById`, the adapter asks the model `exists`. Every spec that stands in for the user model with `findOne: jest.fn().mockResolvedValue(user)` now meets `exists` answering nothing, and the route answers 404 "User not found". Change those arrangements to `exists`, leave the by-email lookup on `findOne`, and run the real-MongoDB specs that build the service by hand (`involve-mint-reservation.mongo.spec.ts` failed only there, 3 tests, and CI never runs it).
- Why: #6465 Part 5a, `createAffiliate`: 97 tests in `involve.service.spec.ts` and 3 in the reservation spec failed with one cause; the recorded commands differ in one key only (`projection: null` becomes `{ _id: 1 }`) in the 52 steps that reach the check.
- Source: #6465 (Part 5a)
