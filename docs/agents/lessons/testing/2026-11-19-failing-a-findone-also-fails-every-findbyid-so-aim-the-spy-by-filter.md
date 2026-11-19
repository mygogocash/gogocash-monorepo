# Failing a model's `findOne` also fails every `findById`, so aim the spy by the filter

- Lesson: Mongoose's `Model.findById(id)` calls `this.findOne({ _id: id })`, so a `jest.spyOn(model, 'findOne')` that fails "the nth call" counts the member lookup (a `findById`) as call 1 and the read you meant (a `findOne` with another filter) as call 2. Aim an injected failure with a `matches` function on the filter's shape (`'mycashback_linked_ids' in args[0]`), and read the recording's `failedCalls` list for the filter it names before trusting the step's name.
- Why: In #6402 Part 4b the first recording of "when the link owner read fails" failed the member lookup instead (its `failedCalls` entry showed `{ _id: ... }`, and the MyCashback account read never ran). Aiming by the filter made it fail the owner read, as its name says.
- Source: #6402 Part 4b (`member-activity.recorded.mongo.spec.ts`, step 802)
