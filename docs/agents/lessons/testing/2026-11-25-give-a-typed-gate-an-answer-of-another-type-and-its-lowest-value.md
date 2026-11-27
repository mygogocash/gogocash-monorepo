# Give a typed gate an answer of another type, and its lowest value

- Lesson: A gate on a collaborator's answer (`typeof value === 'boolean'`, `Number.isInteger(days) && days >= 1`) is pinned only by answers the collaborator's type forbids and by the boundary. Let the step's stub return any value, with the cast inside the stub. Send a truthy and a falsy non-boolean, a fraction, a numeric string, a negative number, and the lowest allowed value.
- Why: On #6918 the bonus provider only answered true or false or threw, and the window provider 30, 45 or 0. Removing the bonus gate and dropping `Number.isInteger` both passed all 93 tests. The schema would have cast `'true'` to true and `0` to false, and a saved false settles a friend's purchases for good.
- Source: #6918
