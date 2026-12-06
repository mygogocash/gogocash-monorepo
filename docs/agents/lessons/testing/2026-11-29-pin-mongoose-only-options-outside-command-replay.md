# Pin Mongoose-only options outside command replay

- Lesson: Inspect the moved adapter or add a direct contract case for an option such as runValidators when the HTTP DTO already enforces the same rule.
- Why: Removing `runValidators: true` passed all 14 #7255 steps. The option never reaches the wire and the route rejects invalid hashes before the database call.
- Source: #7255
