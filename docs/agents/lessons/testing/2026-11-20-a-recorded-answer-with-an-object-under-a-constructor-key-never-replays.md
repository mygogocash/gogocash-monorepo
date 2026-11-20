# A recorded answer with an object under a `constructor` key never replays

- Lesson: Jest's `toStrictEqual` checks types with `a.constructor === b.constructor` (`typeEquality` in `@jest/expect-utils` 30.5.2), and an own key named `constructor` hides the real one. When that key holds an object, the live answer and its parsed recording hold two different objects there, so every replay fails with "serializes to the same string". A number under the key, or `toEqual`, passes. A route that groups by stored text, where a status word can be `constructor`, cannot pin that group in a recording: pin it in a unit test that compares with `toEqual`, and record the route with other words.
- Why: #6405 Part 1, the partner re-read spec: a step whose month preview grouped a status stored as `constructor` failed every replay and was removed, so that group has no recorded step.
- Source: #6405 Part 1
