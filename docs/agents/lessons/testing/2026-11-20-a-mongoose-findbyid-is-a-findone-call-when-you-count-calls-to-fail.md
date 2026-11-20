# A Mongoose findById is a findOne call when you count calls to fail or to hook

- Lesson: `Model.findById(id)` runs through `Model.findOne({ _id: id })`, so `failCalls(model, 'findOne', [1])` or a seam on the first `findOne` hits the route's id read, not the later `findOne` the step names. Count every `findById` before the `findOne` you mean (often `[2]`), or hook `findById` itself. Open each recording: a failure aimed at the wrong read answers 500 where the step name promises a logged, swallowed error.
- Why: In #6402 Part 36 the commission management steps "the read before the write fails and nothing is flagged" and "the flag reads the programme as the write finds it" first recorded a 500 and a broken query chain, because both hooked call 1 of `findOne`, which was `loadOffer`'s `findById`.
- Source: #6402 (Part 36)
